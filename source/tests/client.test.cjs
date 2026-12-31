'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { build } = require('esbuild');
const { JSDOM } = require('jsdom');
const Y = require('yjs');
// How long Recently deleted keeps a note.
const KEPT_MS = 30 * 24 * 3600 * 1000;
let bundle;

before(async () => {
  const result = await build({ entryPoints: [path.join(__dirname, '../client/main.tsx')], bundle: true, write: false,
    outfile: 'app.js', format: 'iife', platform: 'browser', define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.woff2': 'empty' } });
  bundle = result.outputFiles.find((file) => file.path.endsWith('app.js')).text;
});

// Text as read: the first-strong isolates translations put around inserted names are invisible.
const visible = (text) => text.replace(/[\u2068\u2069]/g, '');

// The control a row labels with an inserted name, matched by the label as read.
const removal = (row, trip) => [...row.querySelectorAll('[aria-label]')]
  .find((item) => visible(item.getAttribute('aria-label')) === `Remove from ${trip}`);

async function until(check) {
  const end = Date.now() + 3000;
  while (Date.now() < end) { if (check()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
  assert.ok(check(), 'Expected UI state was not reached');
}

// The runner keeps every hook until the last test, so this one lets go of the window, whose compiled code would otherwise add up.
function closeAfter(t, held) { t.after(() => { held.dom.window.close(); held.dom = null; }); }

async function ui(t, options = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://trek.test/plugin-frame/fieldnotes/',
    ...(options.referrer ? { referrer: options.referrer } : {}),
  });
  closeAfter(t, { dom });
  const { window } = dom;
  // The pauses while Fieldnotes is busy pass at once, for a test of what comes after them.
  if (options.briefly) { const { setTimeout: real } = window;
    window.setTimeout = (run, ms, ...rest) => real(run, [1000, 2000, 4000].includes(ms) ? 1 : ms, ...rest); }
  // CodeMirror measures layout; jsdom has none, so report empty geometry.
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
  window.scrollTo = (_x, y) => calls.push({ scrolled: y });
  window.Range.prototype.getClientRects = () => []; window.Range.prototype.getBoundingClientRect = rect;
  window.ResizeObserver = class { constructor(run) { this.run = run; }
    observe() { this.run(); } disconnect() {} };
  const doc = window.document;
  const calls = [];
  const confirmations = [];
  let current = { id: '11111111-1111-1111-1111-111111111111', title: 'Japan tips', content: '# Bring an IC card',
    tags: ['Japan'], owner_id: 1, visibility: 'private', can_edit: true, version: 1, updated_at: '2026-09-21', ...options.note };
  let context = { tripId: options.trip ? '10' : null, userId: options.userId || 1, locale: options.locale || 'en', user: options.user,
    ...(options.viewport ? { viewport: options.viewport } : {}) };
  // In-memory /collab server backed by a real Yjs document, mirroring server/collab.cjs.
  let server = null; let serverSeq = 0; const queued = []; const toB64 = (bytes) => Buffer.from(bytes).toString('base64');
  const materialize = () => {
    const properties = [...server.getMap('properties').values()].sort((a, b) => a.position - b.position)
      .map(({ position, ...property }) => property);
    current = { ...current, title: server.getText('title').toString(), content: server.getText('content').toString(), properties,
      icon: server.getMap('meta').get('icon') ?? null, version: current.version + 1 };
  };
  function collab(body) {
    if (body.action === 'leave') return { left: true };
    // Like the server's respond(): an expected failure is a 200 envelope, because TREK's bridge drops error bodies.
    if (options.collabError) return { error: options.collabError.message, status: options.collabError.code };
    if (!server) {
      server = new Y.Doc();
      server.transact(() => {
        server.getText('title').insert(0, current.title); server.getText('content').insert(0, current.content);
        (current.properties || []).forEach((property, position) => server.getMap('properties').set(property.id, { ...property, position }));
        if (current.icon) server.getMap('meta').set('icon', current.icon);
      });
    }
    if (body.action === 'join') return { seq: serverSeq, state: toB64(Y.encodeStateAsUpdate(server)), updates: [],
      presence: options.peers || [], me: { name: 'Avery', color: '#8b5cf6' }, version: current.version };
    for (const update of body.updates) Y.applyUpdate(server, Buffer.from(update, 'base64'));
    if (body.updates.length) { serverSeq += 1; materialize(); }
    return { seq: serverSeq, updates: queued.splice(0), presence: options.peers || [] };
  }
  function remote(change) {
    const captured = []; const listener = (update) => captured.push(update);
    server.on('update', listener); change(server); server.off('update', listener);
    queued.push(toB64(Y.mergeUpdates(captured))); serverSeq += 1; materialize();
  }
  let onContext;
  window.trek = {
    context,
    onContext(callback) { onContext = callback; callback(context); return () => {}; },
    // A trip page's list brings the rest of the page along, each part as a test answers it on its own, but for those that fail; with
    // `older`, as from a Fieldnotes that knows of none.
    async invoke(sub, init) {
      calls.push({ sub, ...init }); const answer = await this.answer(sub, init);
      if (!init?.body?.page || !answer?.notes || options.older) return answer;
      const part = (action) => this.answer(sub, { ...init, body: { action, trip_id: init.body.trip_id } });
      const list = async (action) => { const found = await part(action);
        return found?.error ? undefined : Array.isArray(found) ? found : []; };
      const refused = (await part('can_edit'))?.error;
      return { folders: await list('folders'), days: await list('days'), deleted: await list('deleted'),
        can_edit: refused ? undefined : true, ...answer };
    },
    async answer(sub, init) {
      // Links are asked about a batch at a time, by the library and a trip page alike; a test answers for each, by `references`.
      const links = sub === '/references' || (sub === '/trip' && init.body.action === 'reference') ? init.body : null;
      if (links && options.references) return { rest: [], references: links.refs.map((ref) =>
        options.references(ref, links.embeds.includes(ref)) ?? { reference: ref, unavailable: true }) };
      if (options.invoke) { const result = await options.invoke(sub, init, doc); if (result !== undefined) return result; }
      if (sub === '/trip-intent') return null;
      if (sub.startsWith('/notes')) return { notes: [current], has_more: false };
      if (sub.startsWith('/note?')) return current;
      if (sub === '/trips') return [{ id: 10, title: 'Japan trip' }];
      if (sub.startsWith('/collaborators')) return { collaborators: [], candidates: [] };
      if (sub === '/collab') return collab(init.body);
      if (sub === '/save' || sub === '/trip-note') { current = { ...current, ...init.body, id: current.id,
        version: current.version + 1 }; return current; }
      // A trip page co-edits a snapshot through the companion's /trip route.
      if (sub === '/trip' && init.body.action === 'collab') return collab({ ...init.body, action: init.body.op });
      if (links) return { references: [], rest: [] };
      if (sub === '/assets' || (sub === '/trip' && init.body.action === 'assets')) return { images: [], rest: [] };
      if (sub === '/trip' && init.body.action === 'days') return [{ id: 101, date: '2026-10-01', title: 'Tokyo' }];
      if (sub === '/trip' && init.body.action === 'list') return { trip: { id: 10, title: 'Japan trip' },
        notes: [{ ...current, mode: 'live' }] };
      return { ok: true };
    },
    // A jump takes the page away at once, so what it leaves behind is what the server holds then.
    navigate(to) { calls.push({ navigate: to, stored: current.content }); },
    openExternal(url) { calls.push({ external: url }); },
  };
  // What TREK 5.3.1 keeps for the tab, for each account: 32 values of 1 KB per scope. Shared by pages given the same map.
  const kept = options.session; const scopeAt = (init) => `${context.userId} ${init?.scope || 'plugin'} `;
  if (kept) window.trek.session = {
    async get(key, init) { const value = kept.get(scopeAt(init) + key); return value === undefined ? undefined : JSON.parse(value); },
    async set(key, value, init) {
      const scope = scopeAt(init); const json = JSON.stringify(value);
      if (Buffer.byteLength(json) > 1024) throw new Error('SESSION_VALUE_TOO_LARGE');
      if (!kept.has(scope + key) && [...kept.keys()].filter((name) => name.startsWith(scope)).length >= 32) {
        throw new Error('SESSION_KEY_LIMIT');
      }
      kept.set(scope + key, json);
    },
    async remove(key, init) { kept.delete(scopeAt(init) + key); },
  };
  // The page asks in its own window: keep what it asked, and answer as `options.confirm` says.
  new window.MutationObserver(() => {
    const dialog = doc.querySelector('.fn-confirm:not([data-answered])');
    if (!dialog || dialog.closest('[inert]') || options.confirm === 'manual') return;
    dialog.setAttribute('data-answered', '');
    const [cancel, accept] = dialog.querySelectorAll('button');
    confirmations.push({ message: dialog.querySelector('.fn-confirm-message').textContent, confirmLabel: accept.textContent,
      danger: accept.classList.contains('trek-btn--danger') });
    setTimeout(() => (options.confirm === false ? cancel : accept).click());
  }).observe(doc.body, { childList: true, subtree: true });
  window.eval(bundle);
  await until(() => calls.some((call) => call.sub?.startsWith('/notes') || call.sub?.startsWith('/public')
    || call.sub === '/trip' && call.body?.action === 'list') || doc.querySelector('.fn-error'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await until(() => doc.querySelector('.fn-layout, .fn-finder-card')?.getAttribute('aria-busy') === 'false');
  // A button is named by its text, or by its label when it shows only an icon.
  const named = (label) => [...doc.querySelectorAll('button')].find((button) => button.textContent === label
    || (!button.textContent.trim() && button.getAttribute('aria-label') === label));
  function click(label) {
    const element = named(label);
    assert.ok(element, `Missing button: ${label}`); assert.equal(element.disabled, false); element.click();
  }
  function input(selector, value) {
    const node = doc.querySelector(selector); assert.ok(node, selector);
    const prototype = node.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, value);
    node.dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  function select(selector, value) {
    const node = doc.querySelector(selector); assert.ok(node, selector); node.value = value;
    node.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  // Opens a note the way a person would: its row is previewed first, and a second click opens it.
  async function open(title) {
    const pick = (selector) => [...doc.querySelectorAll(selector)].find((row) => !title || row.textContent.includes(title));
    await until(() => pick('.fn-finder-row[data-kind="note"]'));
    pick('.fn-finder-row[data-kind="note"]').click();
    await until(() => pick('.fn-finder-row[data-kind="note"][aria-current]'));
    pick('.fn-finder-row[data-kind="note"]').click();
    await until(() => doc.querySelector('.fn-layout-reader'));
  }
  // Right-clicks a Finder row by name, or the empty part of a column when given one.
  async function menu(target) {
    const node = typeof target === 'string'
      ? [...doc.querySelectorAll('.fn-finder-row')].find((row) => row.textContent.includes(target)) : target;
    assert.ok(node, `Missing Finder target: ${target}`);
    node.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
    await until(() => doc.querySelector('.fn-context-menu'));
    return [...doc.querySelectorAll('.fn-context-menu [role^="menuitem"]')];
  }
  // New notes start from the library's context menu, whose first item is "New Note" in every language.
  async function newNote() {
    (await menu(doc.querySelector('.fn-finder-column')))[0].click(); await until(() => doc.querySelector('#title'));
  }
  return { doc, window, calls, confirmations, click, input, select, remote, open, menu, newNote, collabDoc: () => server,
    note: () => current,
    changeContext(fields) { context = { ...context, ...fields }; onContext(context); } };
}

test('client creates a note through the declared route without client user identity', async (t) => {
  const app = await ui(t);
  await app.newNote();
  app.input('#title', '上海旅行'); app.input('#content', '## 交通\n准备交通卡');
  app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => app.doc.querySelector('.fn-toast').textContent === 'Saved.');
  const request = app.calls.find((call) => call.sub === '/save');
  assert.equal(request.body.title, '上海旅行'); assert.equal(request.body.content, '## 交通\n准备交通卡');
  assert.equal(request.body.tags, undefined); assert.equal(app.doc.querySelector('#tags'), null);
  assert.equal(request.body.user_id, undefined);
});

test('a new note started in a folder or from the toolbar leaves without asking until something is typed', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? [folder] : undefined });
  (await app.menu('Japan')).find((item) => item.textContent === 'New Note').click();
  await until(() => app.doc.querySelector('#title'));
  app.doc.querySelector('.fn-reader-back').click(); await until(() => app.doc.querySelector('.fn-finder-card'));
  app.doc.querySelector('.fn-finder-toolbar .fn-new-note').click(); await until(() => app.doc.querySelector('#title'));
  app.input('#title', 'Draft'); app.doc.querySelector('.fn-reader-back').click();
  await until(() => app.confirmations.length === 1);
  assert.equal(app.calls.some((call) => call.sub === '/save'), false);
});

test('Finder rows and empty space have their own context menus', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const listed = { id: '11111111-1111-1111-1111-111111111111', owner_id: 1, title: 'Kyoto', content: 'Temples', version: 1,
    updated_at: '2026-01-01T00:00:00Z' };
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? [folder] : sub.startsWith('/notes') ? { notes: [listed] }
    : sub.startsWith('/note?') ? listed : undefined });
  assert.equal(app.doc.querySelector('.fn-folder-menu-button'), null);
  const labels = (items) => items.map((item) => item.textContent.trim());

  assert.deepEqual(labels(await app.menu('Japan')), ['Open', 'New Note', 'New Folder', 'Move to…', 'Permissions', 'Delete']);
  assert.ok(app.doc.querySelector('.fn-finder-row.is-context')?.textContent.includes('Japan'));
  assert.equal(app.doc.activeElement, app.doc.querySelector('.fn-context-menu [role="menuitem"]'));
  app.doc.querySelector('.fn-context-menu').dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-context-menu'));

  assert.deepEqual(labels(await app.menu('Kyoto')), ['Open', 'Copy as Markdown', 'Edit', 'Sharing', 'Move to…', 'Delete Note']);
  await until(() => app.doc.querySelector('.fn-preview h2')?.textContent === 'Kyoto');
  app.doc.body.dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-context-menu'));

  const blank = await app.menu(column(app, 0));
  assert.deepEqual(labels(blank), ['New Note', 'New Folder', 'Import Markdown or ZIP…', 'Import a Folder…', 'Name', 'Date Modified',
    'Date Created']);
  assert.deepEqual(blank.filter((item) => item.getAttribute('aria-checked') === 'true').map((item) => item.textContent), ['Date Modified']);
  blank.find((item) => item.textContent.includes('New Folder')).click();
  await until(() => app.doc.querySelector('.fn-new-folder-popover #new-folder-label'));
});

test('a long path folds its middle into “…”, whose menu goes to the folders it hides, and search ends the toolbar', async (t) => {
  const names = ['Asia', 'Japan', 'Kansai', 'Kyoto'];
  const folders = names.map((name, at) => ({ id: `2222222${at}-2222-2222-2222-222222222222`, owner_id: 1, name, visibility: 'private',
    parent_id: at ? `2222222${at - 1}-2222-2222-2222-222222222222` : null, role: 'editor', public_path: false, can_manage: true }));
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? folders : undefined });
  const folderRow = (name) => [...app.doc.querySelectorAll('.fn-finder-row[data-kind="folder"]')].find((row) => row.textContent === name);
  for (const name of names) { await until(() => folderRow(name)); folderRow(name).click(); }
  await until(() => app.doc.querySelector('.fn-finder-crumb--more'));
  const crumbs = () => [...app.doc.querySelectorAll('.fn-finder-path .fn-finder-crumb')].map((crumb) => crumb.textContent);
  assert.deepEqual(crumbs(), ['All Notes', '…', 'Kansai', 'Kyoto']);
  app.doc.querySelector('.fn-finder-crumb--more').click();
  await until(() => app.doc.querySelector('.fn-context-menu'));
  const items = [...app.doc.querySelectorAll('.fn-context-menu [role="menuitem"]')];
  assert.deepEqual(items.map((item) => item.textContent), ['Asia', 'Japan']);
  items[1].click();
  await until(() => crumbs().join() === ['All Notes', 'Asia', 'Japan'].join());
  assert.equal(app.doc.querySelector('.fn-finder-toolbar').lastElementChild.classList.contains('fn-finder-search'), true);
});

test('Move to… chooses a folder in a small Finder, offers Move Here only where the note can go, and moves it there', async (t) => {
  const japan = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const shared = { ...japan, id: '33333333-3333-3333-3333-333333333333', name: 'Shared', role: 'viewer', can_manage: false };
  const listed = { id: '11111111-1111-1111-1111-111111111111', owner_id: 1, title: 'Kyoto', content: 'Temples', version: 1,
    updated_at: '2026-01-01T00:00:00Z' };
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? [japan, shared] : sub.startsWith('/notes') ? { notes: [listed] }
    : sub.startsWith('/note?') ? listed : undefined });
  (await app.menu('Kyoto')).find((item) => item.textContent === 'Move to…').click();
  await until(() => app.doc.querySelector('.fn-folder-picker'));
  assert.equal(visible(app.doc.querySelector('#move-title').textContent), 'Move “Kyoto”');
  const moveHere = () => [...app.doc.querySelectorAll('.fn-folder-picker button')].find((button) => button.textContent === 'Move Here');
  assert.equal(moveHere().disabled, true);
  [...app.doc.querySelectorAll('.fn-folder-picker .fn-finder-row')].find((row) => row.textContent.includes('Japan')).click();
  await until(() => moveHere()?.disabled === false);
  moveHere().click();
  await until(() => app.calls.some((call) => call.sub === '/folder' && call.body.action === 'move_note'));
  assert.equal(app.calls.find((call) => call.body?.action === 'move_note').body.folder_id, japan.id);
});

test('Command-click chooses several notes; their menu deletes them together and one Undo brings them all back', async (t) => {
  const notes = ['Kyoto', 'Osaka', 'Nara'].map((title, at) => ({ id: `1111111${at}-1111-1111-1111-111111111111`, owner_id: 1, title,
    content: title, version: 1, updated_at: '2026-01-01T00:00:00Z' }));
  const app = await ui(t, { invoke: (sub) => sub.startsWith('/notes') ? { notes } : undefined });
  const row = (title) => [...app.doc.querySelectorAll('.fn-finder-row')].find((item) => item.textContent.includes(title));
  row('Kyoto').click(); await until(() => row('Kyoto').getAttribute('aria-current'));
  row('Nara').dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, metaKey: true }));
  await until(() => app.doc.querySelectorAll('.fn-finder-row.is-selected').length === 2);
  assert.equal(visible(app.doc.querySelector('.fn-preview-selection h2').textContent), '2 Items');
  (await app.menu('Nara')).find((item) => item.textContent.startsWith('Delete')).click();
  await until(() => app.calls.filter((call) => call.sub === '/archive').length === 2);
  await until(() => app.doc.querySelector('.fn-toast-action'));
  app.doc.querySelector('.fn-toast-action').click();
  await until(() => app.calls.filter((call) => call.sub === '/deleted' && call.body.action === 'recover').length === 2);
});

test('a finger held on a Finder row opens its menu as a sheet and the tap that ends the press does nothing', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? [folder] : undefined });
  const row = [...app.doc.querySelectorAll('.fn-finder-row')].find((item) => item.textContent.includes('Japan'));
  const touch = (type) => {
    const event = new app.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 30, clientY: 30 });
    Object.defineProperty(event, 'pointerType', { value: 'touch' }); row.dispatchEvent(event);
  };
  touch('pointerdown');
  await until(() => app.doc.querySelector('.fn-menu-sheet'), 2000);
  assert.equal(app.doc.querySelector('.fn-menu-sheet-title').textContent, 'Japan');
  touch('pointerup'); row.click();
  assert.equal(row.getAttribute('aria-current'), null);
  app.doc.querySelector('.fn-menu-sheet-scrim').dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-menu-sheet'));
  row.click(); await until(() => row.getAttribute('aria-current') === 'true');
});

test('the tap that lifts a held finger never lands on the menu that rose under it', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? [folder] : undefined });
  const row = [...app.doc.querySelectorAll('.fn-finder-row')].find((item) => item.textContent.includes('Japan'));
  const event = new app.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 });
  Object.defineProperty(event, 'pointerType', { value: 'touch' }); row.dispatchEvent(event);
  await until(() => app.doc.querySelector('.fn-menu-sheet'));
  app.doc.dispatchEvent(new app.window.Event('pointerup', { bubbles: true }));
  app.doc.querySelector('.fn-menu-sheet [role^="menuitem"]').click();
  // Past the sheet's 200ms exit, so a menu that had taken the tap would be gone.
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(app.doc.querySelector('.fn-menu-sheet'));
  assert.equal(row.getAttribute('aria-current'), null);
});

test('on Android, where a held finger sends contextmenu, the tap that lifts it never lands on the menu either', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? [folder] : undefined });
  const row = [...app.doc.querySelectorAll('.fn-finder-row')].find((item) => item.textContent.includes('Japan'));
  const down = new app.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 });
  Object.defineProperty(down, 'pointerType', { value: 'touch' }); row.dispatchEvent(down);
  row.dispatchEvent(new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }));
  await until(() => app.doc.querySelector('.fn-menu-sheet'));
  app.doc.dispatchEvent(new app.window.Event('pointercancel', { bubbles: true }));
  app.doc.querySelector('.fn-menu-sheet [role^="menuitem"]').click();
  // Past the sheet's 200ms exit, so a menu that had taken the tap would be gone.
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(app.doc.querySelector('.fn-menu-sheet'));
});

test('the new folder popover closes on a press anywhere outside it', async (t) => {
  const app = await ui(t);
  await until(() => app.doc.querySelector('[aria-label="New Folder"]'));
  app.doc.querySelector('[aria-label="New Folder"]').click();
  await until(() => app.doc.querySelector('.fn-new-folder-popover'));
  app.doc.querySelector('.fn-new-folder-popover input').dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(app.doc.querySelector('.fn-new-folder-popover'));
  app.doc.body.dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-new-folder-popover'));
});

test('on a phone a new folder is named in a window, not a popover', async (t) => {
  const app = await ui(t);
  await until(() => app.doc.querySelector('[aria-label="New Folder"]'));
  app.window.matchMedia = (query) => ({ matches: /max-width: (700|860)px/.test(query), addEventListener() {}, removeEventListener() {} });
  app.doc.querySelector('[aria-label="New Folder"]').click();
  await until(() => app.doc.querySelector('.fn-new-folder-modal #new-folder-label'));
  assert.equal(app.doc.querySelector('.fn-new-folder-popover'), null);
  assert.equal(app.doc.querySelector('.fn-new-folder-modal h2').textContent, 'New Folder');
  await until(() => app.doc.activeElement?.id === 'new-folder-label');
  // A press inside the window is not a press outside a popover.
  app.doc.querySelector('#new-folder-label').dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(app.doc.querySelector('.fn-new-folder-modal'));
  // The icon is chosen in place, in the same form: its own Enter and Escape neither create the folder nor close the window.
  app.input('#new-folder-label', 'Kyoto');
  const icon = app.doc.querySelector('#new-folder-icon'); icon.click();
  await until(() => app.doc.querySelector('.fn-new-folder-modal .fn-icon-picker-panel'));
  assert.equal(app.doc.querySelector('.fn-new-folder-modal form form'), null);
  const key = (target, name) => target.dispatchEvent(
    new app.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  key(app.doc.querySelector('.fn-icon-picker-panel input:not([type="file"])'), 'Escape');
  await until(() => !app.doc.querySelector('.fn-icon-picker-panel'));
  assert.ok(app.doc.querySelector('.fn-new-folder-modal'));
  icon.click(); await until(() => app.doc.querySelector('.fn-icon-picker-panel'));
  app.doc.querySelector('#new-folder-label').dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(app.doc.querySelector('.fn-icon-picker-panel'), 'a press elsewhere in the form does not move it');
  app.input('.fn-icon-picker-custom input', '⛩️'); key(app.doc.querySelector('.fn-icon-picker-custom input'), 'Enter');
  await until(() => icon.textContent === '⛩️');
  assert.equal(app.calls.some((call) => call.body?.action === 'create'), false);
  app.click('Create Folder');
  await until(() => app.calls.some((call) => call.body?.action === 'create' && call.body.name === 'Kyoto' && call.body.icon === '⛩️'));
  await until(() => !app.doc.querySelector('.fn-new-folder-modal'));
});

// A finger dragged from (x0, y0) to (x1, y1) in a few moves, as touch events arrive.
function swipe(app, [x0, y0], [x1, y1], end = 'touchend') {
  const send = (type, x, y) => {
    const event = new app.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'touches', { value: type === end ? [] : [{ clientX: x, clientY: y }] });
    app.doc.dispatchEvent(event);
  };
  send('touchstart', x0, y0);
  for (let step = 1; step <= 6; step++) send('touchmove', x0 + (x1 - x0) * step / 6, y0 + (y1 - y0) * step / 6);
  send(end);
}

test('a swipe from the leading edge goes up a folder and out of a note, where the back control goes', async (t) => {
  const app = await ui(t, { locale: 'zh', invoke: (sub) => sub === '/folders' ? treeFolders : undefined });
  const crumbs = () => [...app.doc.querySelectorAll('.fn-finder-path .fn-finder-crumb')].map((crumb) => crumb.textContent);
  await until(() => finderItem(app, '日本'));
  finderItem(app, '日本').querySelector('.fn-finder-row').click();
  await until(() => crumbs().length === 2);
  swipe(app, [4, 300], [700, 310]);
  await until(() => crumbs().length === 1);
  await app.open('Japan tips');
  swipe(app, [4, 300], [700, 310]);
  await until(() => !app.doc.querySelector('.fn-layout-reader'));
  assert.equal(app.doc.querySelector('.fn-shell').style.transform, '');
});

test('a swipe that starts away from the edge, runs mostly up and down, or is cancelled is left alone', async (t) => {
  const app = await ui(t, { locale: 'zh', invoke: (sub) => sub === '/folders' ? treeFolders : undefined });
  const crumbs = () => [...app.doc.querySelectorAll('.fn-finder-path .fn-finder-crumb')].map((crumb) => crumb.textContent);
  await until(() => finderItem(app, '日本'));
  finderItem(app, '日本').querySelector('.fn-finder-row').click();
  await until(() => crumbs().length === 2);
  swipe(app, [120, 300], [800, 310]);
  swipe(app, [4, 300], [40, 600]);
  // The system taking the gesture midway springs the page back, however far it had gone.
  swipe(app, [4, 300], [700, 310], 'touchcancel');
  await new Promise((resolve) => setTimeout(resolve, 400));
  await until(() => app.doc.querySelector('.fn-shell').style.transform === ''); assert.equal(crumbs().length, 2);
});

const treeFolders = [
  { id: '33333333-3333-3333-3333-333333333331', owner_id: 1, parent_id: null, name: '日本', visibility: 'private', role: 'editor',
    public_path: false, can_manage: true },
  { id: '33333333-3333-3333-3333-333333333332', owner_id: 1, parent_id: null, name: '韩国', visibility: 'private', role: 'editor',
    public_path: false, can_manage: true },
  { id: '33333333-3333-3333-3333-333333333333', owner_id: 1, parent_id: '33333333-3333-3333-3333-333333333331', name: '交通',
    visibility: 'private', role: 'editor', public_path: false, can_manage: true },
];
function drag(app, type, node) {
  const event = new app.window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { setData() {}, effectAllowed: '', dropEffect: '' } });
  node.dispatchEvent(event); return event;
}
const column = (app, position) => app.doc.querySelector(`.fn-finder-column[data-column="${position}"]`);
const finderItem = (app, name) => [...app.doc.querySelectorAll('.fn-finder-item')].find((item) => item.textContent.includes(name));
const names = (node) => [...node.querySelectorAll('.fn-finder-row')].map((row) => row.textContent);

test('the column view lists top folders first, and a folder’s own subfolders in the next column', async (t) => {
  const app = await ui(t, { locale: 'zh', invoke: (sub) => sub === '/folders' ? treeFolders : undefined });
  await until(() => column(app, 0)?.querySelectorAll('.fn-finder-item').length === 2);
  // zh collation is pinyin-based: 韩国 (hán) sorts before 日本 (rì); 交通 lives inside 日本.
  assert.deepEqual(names(column(app, 0)).slice(0, 2), ['韩国', '日本']);
  finderItem(app, '日本').querySelector('.fn-finder-row').click();
  await until(() => column(app, 1));
  assert.deepEqual(names(column(app, 1)), ['交通']);
  assert.equal(finderItem(app, '日本').querySelector('.fn-finder-row').getAttribute('aria-current'), 'true');
  assert.deepEqual([...app.doc.querySelectorAll('.fn-finder-crumb')].map((crumb) => crumb.textContent), ['全部笔记', '日本']);
});

test('folders drag onto folders or the library root, never into their own subtree', async (t) => {
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? treeFolders : undefined });
  await until(() => finderItem(app, '日本'));
  finderItem(app, '日本').querySelector('.fn-finder-row').click(); await until(() => finderItem(app, '交通'));
  const japan = finderItem(app, '日本');
  drag(app, 'dragstart', japan.querySelector('.fn-finder-row'));
  await until(() => japan.classList.contains('is-dragging'));
  assert.equal(drag(app, 'dragover', finderItem(app, '交通')).defaultPrevented, false);
  const korea = finderItem(app, '韩国');
  assert.equal(drag(app, 'dragover', korea).defaultPrevented, true);
  await until(() => korea.classList.contains('is-drop-target'));
  drag(app, 'drop', korea);
  await until(() => app.calls.some((call) => call.body?.action === 'move'));
  assert.deepEqual({ ...app.calls.find((call) => call.body?.action === 'move').body }, { action: 'move', folder_id: treeFolders[0].id,
    parent_id: treeFolders[1].id });
  await until(() => app.doc.querySelector('.fn-finder-card').getAttribute('aria-busy') === 'false');
  // What moved stays chosen where it landed: the folder it went into opens.
  await until(() => finderItem(app, '韩国').querySelector('.fn-finder-row').getAttribute('aria-current') === 'true');
  finderItem(app, '日本').querySelector('.fn-finder-row').click(); await until(() => finderItem(app, '交通'));
  drag(app, 'dragstart', finderItem(app, '交通').querySelector('.fn-finder-row'));
  await until(() => finderItem(app, '交通').classList.contains('is-dragging'));
  const root = column(app, 0); drag(app, 'dragover', root); drag(app, 'drop', root);
  await until(() => app.calls.filter((call) => call.body?.action === 'move').length === 2);
  assert.equal(app.calls.filter((call) => call.body?.action === 'move')[1].body.parent_id, null);
});

test('the private library leaves out public folders, and a folder dragged onto the public tab moves there', async (t) => {
  const shown = { id: '33333333-3333-3333-3333-333333333334', owner_id: 1, parent_id: null, name: 'Shown', visibility: 'public',
    role: 'editor', public_path: true, can_manage: true };
  const app = await ui(t, { invoke: (sub) => sub === '/folders' ? [...treeFolders, shown] : undefined });
  await until(() => finderItem(app, '日本'));
  assert.equal(finderItem(app, 'Shown'), undefined);
  finderItem(app, '日本').querySelector('.fn-finder-row').click(); await until(() => finderItem(app, '交通'));
  drag(app, 'dragstart', finderItem(app, '交通').querySelector('.fn-finder-row'));
  await until(() => finderItem(app, '交通').classList.contains('is-dragging'));
  const [privateTab, publicTab] = app.doc.querySelectorAll('[role="tab"]');
  assert.equal(drag(app, 'dragover', privateTab).defaultPrevented, false);
  assert.equal(drag(app, 'dragover', publicTab).defaultPrevented, true);
  drag(app, 'drop', publicTab);
  await until(() => app.calls.some((call) => call.body?.action === 'visibility'));
  assert.match(visible(app.confirmations.at(-1).message), /The folders above it, 日本, become public too/);
  assert.deepEqual({ ...app.calls.find((call) => call.body?.action === 'visibility').body },
    { action: 'visibility', folder_id: treeFolders[2].id, visibility: 'public' });
});

test('sort menu requests the chosen order and remembers it', async (t) => {
  const app = await ui(t);
  app.doc.querySelector('.fn-sort-button').click();
  await until(() => app.doc.querySelector('.fn-sort-menu'));
  app.click('Name');
  await until(() => app.calls.some((call) => call.sub.includes('sort=name&order=asc')));
  assert.equal(JSON.parse(app.window.localStorage.getItem('fieldnotes:sort')).key, 'name');
  // The column view asks for every note at once rather than a page of them.
  assert.ok(!app.calls.find((call) => call.sub.includes('sort=name')).sub.includes('offset='));
});

test('a selected folder’s preview shows who can open it; its permissions window has icon and visibility field groups', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true, icon: 'data:image/png;base64,cG5n' };
  const robin = { user_id: 2, role: 'viewer', user: { id: 2, username: 'robin', display_name: 'Robin' } };
  const app = await ui(t, { invoke: (sub, init) => {
    if (sub === '/folders') return [folder];
    if (sub === '/folder' && init?.body?.action === 'collaborators') return { collaborators: [robin], candidates: [] };
    return undefined;
  } });
  finderItem(app, 'Japan').querySelector('.fn-finder-row').click();
  await until(() => app.doc.querySelector('.fn-preview-people li'));
  assert.match(app.doc.querySelector('.fn-preview-folder .fn-preview-meta').textContent, /Private folder · Owner/);
  assert.equal(app.doc.querySelector('.fn-preview-people li').textContent, 'RRobinViewer');
  assert.equal(app.doc.querySelector('.fn-preview-folder button'), null);
  // An uploaded icon is drawn wherever the folder is, never written out as its data.
  for (const place of ['.fn-finder-row[data-kind="folder"]', '.fn-preview-folder-glyph']) {
    assert.equal(app.doc.querySelector(`${place} img`)?.getAttribute('src'), folder.icon, place);
  }
  assert.doesNotMatch(app.doc.body.textContent, /data:image/);
  (await app.menu('Japan')).find((item) => item.textContent.includes('Permissions')).click();
  await until(() => app.doc.querySelector('.fn-modal'));
  const fields = app.doc.querySelectorAll('.fn-modal-folder-settings > .fn-setting-field');
  assert.equal(fields.length, 2);
  assert.equal(fields[0].querySelector('label').getAttribute('for'), 'modal-folder-icon');
  assert.equal(fields[1].querySelector('label').getAttribute('for'), 'modal-folder-visibility');
});

test('a trip shows placeholder rows, not its empty state, until the first list arrives', async (t) => {
  let pending;
  const app = await ui(t, { trip: true, invoke: async (sub, init, doc) => {
    if (sub !== '/trip' || init?.body?.action !== 'list' || pending) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 30));
    pending = { placeholders: doc.querySelectorAll('.fn-note-skeleton li').length, empty: Boolean(doc.querySelector('.fn-finder-empty')),
      status: doc.querySelector('.fn-toast').textContent };
    return undefined;
  } });
  assert.deepEqual(pending, { placeholders: 4, empty: false, status: '' });
  assert.equal(app.doc.querySelector('.fn-note-skeleton'), null);
  assert.ok(app.doc.querySelector('.fn-finder-row[data-kind="note"]'));
});

test('an empty trip says how to add a note, and its toolbar opens the library', async (t) => {
  const app = await ui(t, { trip: true, invoke: (sub, init) => sub === '/trip' && init?.body?.action === 'list'
    ? { trip: { id: 10, title: 'Japan trip' }, notes: [] } : undefined });
  assert.match(app.doc.querySelector('.fn-finder-empty').textContent, /Create a note here/);
  app.doc.querySelector('.fn-finder-toolbar [aria-label="Open Fieldnotes Library"]').click();
  await until(() => app.calls.some((call) => call.navigate === '/plugins/fieldnotes'));
});

test('Trip Fieldnotes starts a linked note in the trusted library editor', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Transport', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const app = await ui(t, { trip: true, invoke: (sub, init) => {
    if (sub === '/trip' && init?.body?.action === 'folders') return [folder];
    if (sub === '/trip' && init?.body?.action === 'list') return { trip: { id: 10, title: 'Japan trip' }, notes: [] };
    return undefined;
  } });
  [...app.doc.querySelectorAll('.fn-finder-row')].find((row) => row.textContent.includes('Transport')).click();
  await until(() => app.doc.querySelector('.fn-finder-crumb[aria-current]')?.textContent === 'Transport');
  app.doc.querySelector('.fn-finder-toolbar [aria-label="New Note for This Trip"]').click();
  await until(() => app.calls.some((call) => call.sub === '/trip' && call.body?.action === 'begin_note'));
  const request = app.calls.find((call) => call.sub === '/trip' && call.body?.action === 'begin_note');
  assert.equal(request.body.trip_folder_id, '22222222-2222-2222-2222-222222222222');
  await until(() => app.calls.some((call) => call.navigate === '/plugins/fieldnotes'));
});

test('trusted library editor atomically saves and returns a trip-created note', async (t) => {
  const app = await ui(t, { invoke: (sub) => sub === '/trip-intent'
    ? { tripId: 10, tripFolderId: '22222222-2222-2222-2222-222222222222', title: 'Japan trip' } : undefined });
  await until(() => app.doc.querySelector('.fn-trip-create-context'));
  assert.equal(app.doc.querySelector('#visibility'), null);
  app.input('#title', 'Airport transfer'); app.input('#content', 'Take the express train.');
  app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => app.calls.some((call) => call.sub === '/trip-note'));
  const request = app.calls.find((call) => call.sub === '/trip-note'); assert.match(request.body.new_id, /^[0-9a-f-]{36}$/);
  assert.equal(request.body.trip_id, 10);
  assert.equal(request.body.trip_folder_id, '22222222-2222-2222-2222-222222222222');
  assert.equal(request.body.title, 'Airport transfer');
  await until(() => app.calls.some((call) => call.navigate === '/trips/10?tab=plugin%3Afieldnotes-trip'));
});

// What is asked for while the other library is still on its way waits its turn, and is then about the library on screen.
for (const to of ['public', 'private']) test(`an action waiting for the ${to} library works in it`, async (t) => {
  const from = to === 'public' ? 'private' : 'public'; let hold = false; let arrive;
  // Each library answers with one note, named after it and what was searched for.
  const answer = (library, q) => ({ notes: [{ id: `44444444-4444-4444-4444-44444444444${library.length}`, title: `${library} ${q || 'all'}`,
    content: '', visibility: library, version: 1, updated_at: '2026-09-21' }], has_more: false });
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: from,
    role: 'editor', public_path: from === 'public', can_manage: true };
  const app = await ui(t, { invoke: (sub, init) => {
    if (sub === '/folders') return [folder];
    if (sub === '/folder') return { id: '55555555-5555-5555-5555-555555555555' };
    const [, bin] = /^\/deleted\?library=(.*)/.exec(sub) || [];
    if (bin) return [{ ...answer(`${bin} gone`).notes[0], deleted_at: '2026-09-21' }];
    const [, route, search] = /^\/(notes|public)\?(.*)/.exec(sub) || []; if (!route) return undefined;
    const found = answer(route === 'public' ? 'public' : 'private', new URLSearchParams(search).get('q'));
    return hold ? new Promise((resolve) => { arrive = () => { hold = false; resolve(found); }; }) : found;
  } });
  const tab = (library) => app.doc.querySelectorAll('[role="tab"]')[library === 'public' ? 1 : 0];
  const box = () => app.doc.querySelector('#search');
  const idle = () => until(() => app.doc.querySelector('.fn-layout-reader, .fn-finder-card')?.getAttribute('aria-busy') === 'false');
  const rows = () => [...app.doc.querySelectorAll('.fn-finder-row[data-kind="note"]')].map((row) => row.textContent);
  const submit = (form = '.fn-finder-search') => app.doc.querySelector(form)
    .dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  // Starts in the other library with a search of its own, taps this one's tab and, before its notes arrive, acts.
  const during = async (act, search = true) => {
    tab(from).click(); await until(() => rows()[0] === `${from} all`); await idle();
    if (search) { app.input('#search', 'Tokyo'); submit(); await until(() => rows()[0] === `${from} Tokyo`); }
    else app.doc.querySelector('.fn-finder-row[data-kind="folder"]').click();
    await idle();
    arrive = null; hold = true; tab(to).click(); await until(() => arrive); app.calls.length = 0;
    await act(); arrive(); await until(() => tab(to).getAttribute('aria-selected') === 'true' && !hold); await idle();
  };
  const asked = (route) => app.calls.filter((call) => call.sub?.startsWith(route)).map((call) => call.sub.split('&')[0]);
  const [here, there] = to === 'public' ? ['/public', '/notes'] : ['/notes', '/public'];
  await during(() => {}); assert.deepEqual([rows(), box().value], [[`${to} all`], '']);
  await during(() => { app.input('#search', 'Kyoto'); submit(); });
  assert.deepEqual([rows(), box().value, asked(here), asked(there)], [[`${to} Kyoto`], 'Kyoto', [`${here}?q=Kyoto`], []]);
  await during(() => app.click('Refresh')); assert.deepEqual([rows(), asked(there)], [[`${to} all`], []]);
  await during(async () => { app.click('Sort'); await until(() => app.doc.querySelector('.fn-sort-menu')); app.click('Name'); });
  assert.match(app.calls.findLast((call) => call.sub?.startsWith(here)).sub, /sort=name/);
  assert.deepEqual([rows(), asked(there)], [[`${to} all`], []]);
  // Each of several actions runs, in turn. A folder or an import goes to the library now open, not into the folder left behind.
  const made = () => app.calls.filter((call) => call.body?.action === 'create')
    .map(({ body }) => [body.name, body.visibility, body.parent_id]);
  await during(async () => {
    app.click('New Folder'); await until(() => app.doc.querySelector('#new-folder-label'));
    app.input('#new-folder-label', 'Kansai'); submit('.fn-folder-form'); submit('.fn-folder-form'); app.click('Refresh');
  }, false);
  assert.deepEqual(made(), [['Kansai', to, null]]); assert.equal(asked(here).length, 1);
  await during(() => {
    const picker = app.doc.querySelector('input[accept*=".md"]');
    Object.defineProperty(picker, 'files', { value: [new File(['# Tea'], 'Tea.md')] });
    picker.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  }, false);
  assert.deepEqual(made().map((entry) => entry.slice(1)), [[to, null]]);
  assert.equal(app.calls.find((call) => call.sub === '/save').body.visibility, to);
  await during(() => app.doc.querySelector('.fn-finder-bin button').click(), false);
  assert.match(app.doc.querySelector('[data-bin] .fn-finder-row').textContent, new RegExp(`^${to} gone`));
  // The last tab tapped is the one that opens, with what is typed after it and without a glimpse of the other.
  await during(() => {}); hold = true; arrive = null; tab(from).click(); await until(() => arrive); tab(to).click();
  app.input('#search', 'Kyoto'); submit();
  await until(() => tab(to).getAttribute('aria-selected') === 'true'); const seen = new Set();
  new app.window.MutationObserver(() => seen.add(rows()[0])).observe(app.doc.body, { childList: true, subtree: true, characterData: true });
  arrive(); await until(() => rows()[0] === `${to} Kyoto`); await idle();
  assert.deepEqual([box().value, seen.has(`${from} all`), tab(to).getAttribute('aria-selected')], ['Kyoto', false, 'true']);
  // So does a tab tapped while the page itself still loads.
  arrive = null; hold = true; app.changeContext({ userId: from.length }); await until(() => arrive);
  tab(to).click(); app.input('#search', 'Tokyo'); submit(); arrive(); await until(() => rows()[0] === `${to} Tokyo`); await idle();
  assert.deepEqual([box().value, tab(to).getAttribute('aria-selected')], ['Tokyo', 'true']);
  // A new note takes the library's visibility, and not the folder that was open in the one just left.
  await during(() => app.click('New Note'), false); await until(() => app.doc.querySelector('#title')); app.input('#title', 'Mine');
  app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => app.calls.some((call) => call.sub === '/save'));
  const { visibility, folder_id } = app.calls.find((call) => call.sub === '/save').body;
  assert.deepEqual([visibility, folder_id], [to, null]);
});

// `hold(route)` keeps the next answer from there back until the function it gives is called, with what to answer instead, if anything.
async function heldLibraries(t) {
  const held = new Map(); const listed = (visibility) => ({ notes: [{ id: `44444444-4444-4444-4444-44444444444${visibility.length}`,
    title: `${visibility} note`, content: '', owner_id: 1, visibility, version: 1, updated_at: '2026-09-21' }], has_more: false });
  const app = await ui(t, { session: new Map(), invoke: async (sub) => {
    const route = [...held.keys()].find((key) => sub.startsWith(key));
    const given = route && await new Promise((resolve) => { const set = held.get(route); held.delete(route); set(resolve); });
    return given ?? (sub.startsWith('/public') ? listed('public') : sub.startsWith('/notes') ? listed('private') : undefined);
  } });
  const hold = (route) => { const asked = new Promise((resolve) => held.set(route, resolve)); return asked; };
  const row = () => app.doc.querySelector('.fn-finder-row[data-kind="note"]')?.textContent;
  return { ...app, hold, row, tab: (library) => app.doc.querySelectorAll('[role="tab"]')[library === 'public' ? 1 : 0],
    shown: () => app.doc.querySelector('.fn-scope-switcher').dataset.scope,
    idle: () => until(() => app.doc.querySelector('.fn-finder-card')?.getAttribute('aria-busy') === 'false') };
}

test('a library tapped again while its preview is still read lets go of the choice', async (t) => {
  const app = await heldLibraries(t); const { tab, idle, row } = app;
  tab('public').click(); await until(() => row() === 'public note'); await idle();
  app.doc.querySelector('.fn-finder-row[data-kind="note"]').click();
  await until(() => app.doc.querySelector('.fn-preview h2')); await idle();
  tab('private').click(); await until(() => row() === 'private note'); await idle();
  const reading = app.hold('/note?'); tab('public').click(); const answer = await reading; tab('private').click(); tab('public').click();
  answer(); await idle(); assert.deepEqual([row(), app.shown()], ['public note', 'public']);
  // Moved to the private library from its sharing window, the note takes the page there.
  await app.open(); app.doc.querySelector('.fn-reader-share').click();
  await until(() => app.doc.querySelector('.fn-share-modal #visibility'));
  app.select('#visibility', 'private'); await until(() => app.calls.some((call) => call.sub === '/note-settings'));
  await until(() => app.doc.querySelector('.fn-layout-reader').getAttribute('aria-busy') === 'false');
  app.window.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-share-modal')); app.doc.querySelector('.fn-reader-back').click();
  await until(() => app.doc.querySelector('.fn-finder-card')); await idle();
  assert.deepEqual([row(), app.shown()], ['private note', 'private']);
});

test('a note started for a library that then cannot be read keeps its privacy', async (t) => {
  const app = await heldLibraries(t); const { tab, idle, row } = app;
  tab('public').click(); await until(() => row() === 'public note'); await idle();
  const asked = app.hold('/notes'); tab('private').click(); const answer = await asked; app.click('New Note');
  answer({ error: 'Down', status: 503 }); await until(() => app.doc.querySelector('#title')); app.input('#title', 'Mine');
  app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => app.calls.some((call) => call.sub === '/save'));
  assert.equal(app.calls.find((call) => call.sub === '/save').body.visibility, 'private');
});

test('switching library chooses the tab at the tap and slides the other library in once its notes arrive', async (t) => {
  let arrive;
  const kyoto = { id: '44444444-4444-4444-4444-444444444444', title: 'Kyoto eats', content: '', owner_id: 2, visibility: 'public',
    can_edit: false, version: 1, updated_at: '2026-09-21' };
  const app = await ui(t, { invoke: (sub) => sub.startsWith('/public')
    ? new Promise((resolve) => { arrive = () => resolve({ notes: [kyoto], has_more: false }); }) : undefined });
  const slides = [];
  app.window.HTMLElement.prototype.animate = function () { slides.push(this.textContent); return { cancel() {} }; };
  const tabs = () => app.doc.querySelectorAll('[role="tab"]');
  const shows = (title) => [...app.doc.querySelectorAll('.fn-finder-row')].some((row) => row.textContent.includes(title));
  tabs()[1].click();
  await until(() => tabs()[1].getAttribute('aria-selected') === 'true');
  assert.equal(app.doc.querySelector('.fn-scope-switcher').dataset.scope, 'public');
  assert.ok(shows('Japan tips'));
  assert.equal(tabs()[1].disabled, false);
  assert.deepEqual(slides, []);
  arrive();
  await until(() => shows('Kyoto eats'));
  assert.equal(slides.length, 1);
  assert.ok(slides[0].includes('Kyoto eats') && !slides[0].includes('Japan tips'));
});

test('a tap that comes while a note is still filling in is kept, and runs once it has', async (t) => {
  let arrive;
  const app = await holding(t, (route) => route.startsWith('/note?') && route.includes(PAIR[1].id)
    ? new Promise((resolve) => { arrive = () => resolve(PAIR[1]); }) : undefined);
  await app.open('Note1'); rowOf(app, 'Note2', '.fn-mini-finder').click(); await until(() => arrive);
  const back = app.doc.querySelector('.fn-reader-back');
  assert.equal(back.disabled, false);
  back.click(); back.click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(app.doc.querySelector('.fn-layout-reader'));
  arrive();
  await until(() => !app.doc.querySelector('.fn-layout-reader'));
});

test('reading around a note locks nothing', async (t) => {
  const late = { notes: [{ id: 'late', title: 'Late', snippet: '' }], mentions: [] };
  for (const [trip, asked, buttons] of [
    [false, ['/backlinks', '/collaborators', '/previews', 'trip links'], ['Edit', 'Sharing', 'Delete Note']],
    [true, ['trip backlinks', 'trip comments', 'trip previews'], ['Edit Snapshot', 'Version History', 'Remove from Trip']]]) {
    const answers = [];
    const app = await holding(t, (route) => asked.some((name) => route.startsWith(name))
      ? new Promise((resolve) => { answers.push(() => resolve(/comments/.test(route) ? [] : late)); }) : undefined,
    { trip, notes: PAIR.map((note) => ({ ...note, content: '[x](https://a.example.test/ "mention")', mode: 'snapshot' })) });
    await until(() => rowOf(app, 'Note1')); await app.open('Note1'); await until(() => answers.length >= 3);
    await new Promise((resolve) => setTimeout(resolve, 700));
    for (const name of buttons) assert.equal(button(app, name).disabled, false, name);
    assert.doesNotMatch(app.doc.body.textContent, /Working…/);
    // What comes once the reader has gone on to another note stays off its page.
    const first = answers.splice(0); await toBeside(app, 'Note2'); first.forEach((answer) => answer()); await settle();
    assert.equal(app.doc.querySelector('.fn-backlinks'), null);
    answers.forEach((answer) => answer()); await until(() => /Late/.test(app.doc.querySelector('.fn-backlinks')?.textContent));
  }
  // Links that fail once their note is gone say nothing, and so leave Undo in place.
  let fail; const app = await holding(t, (route) => route === '/references'
    ? new Promise((resolve) => { fail = () => resolve({ error: 'x', status: 400 }); }) : undefined,
  { notes: [{ ...PAIR[0], content: `[[${KYOTO}]]` }] });
  await app.open('Note1'); app.click('Delete Note'); const toast = () => app.doc.querySelector('.fn-toast')?.textContent;
  await until(() => /Undo/.test(toast())); fail(); await settle(); assert.match(toast(), /Undo/);
});

test('a note page keeps the note central with a small Finder beside it, shares in a window, and goes back to the note', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const app = await ui(t, { note: { folder_id: folder.id }, invoke: (sub) => {
    if (sub === '/folders') return [folder];
    if (sub.startsWith('/collaborators')) return { collaborators: [], candidates: [{ id: 2, display_name: 'Ari' }] };
  } });
  finderItem(app, 'Japan').querySelector('.fn-finder-row').click(); await app.open();
  const browser = app.doc.querySelector('.fn-note-browser');
  assert.equal(browser.hasAttribute('data-open'), true);
  assert.deepEqual([...browser.querySelectorAll('.fn-finder-crumb')].map((crumb) => crumb.textContent), ['All Notes', 'Japan']);
  assert.equal(browser.querySelector('.fn-finder-row[aria-current="page"]').textContent, 'Japan tips');
  browser.querySelector('[aria-label="Back to Parent Folder"]').click();
  await until(() => names(browser.querySelector('.fn-mini-finder-list')).join() === 'Japan');
  browser.querySelector('.fn-finder-row[data-kind="folder"]').click();
  await until(() => browser.querySelector('.fn-finder-row[aria-current="page"]'));
  app.doc.querySelector('[aria-label="Hide Notes"]').click();
  await until(() => !browser.hasAttribute('data-open'));
  assert.equal(JSON.parse(app.window.localStorage.getItem('fieldnotes:drawers')).tree, false);
  app.doc.querySelector('.fn-reader-share').click();
  await until(() => app.doc.querySelector('.fn-share-modal .fn-collaborator-list select'));
  assert.equal(app.doc.querySelector('.fn-share-modal [role="dialog"], .fn-share-modal').getAttribute('aria-modal'), 'true');
  assert.equal(app.doc.querySelector('.fn-share-modal .fn-collaborator-list select').value, 'none');
  assert.ok(app.doc.querySelector('.fn-share-modal #trip'));
  app.window.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-share-modal'));
  app.doc.querySelector('.fn-reader-back').click();
  await until(() => app.doc.querySelector('.fn-finder-row[data-kind="note"][aria-current="true"]'));
  assert.equal(app.doc.querySelector('.fn-preview h2').textContent, 'Japan tips');
  // The way up works from the moment it is on screen.
  new app.window.MutationObserver((_changes, observer) => {
    const up = app.doc.querySelector('.fn-note-browser [aria-label="Back to Parent Folder"]'); if (!up || up.disabled) return;
    observer.disconnect(); up.click();
  }).observe(app.doc.body, { childList: true, subtree: true });
  await app.open(); await until(() => names(app.doc.querySelector('.fn-mini-finder-list')).join() === 'Japan');
});

test('Escape asks before discarding unsaved folder permission changes', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const app = await ui(t, { confirm: false, invoke: (sub, init) => {
    if (sub === '/folders') return [folder];
    if (sub === '/folder' && init?.body?.action === 'collaborators') return {
      collaborators: [{ user_id: 2, role: 'editor', user: { id: 2, display_name: 'Ari' } }], candidates: [],
    };
    return undefined;
  } });
  (await app.menu('Japan')).find((item) => item.textContent.includes('Permissions')).click();
  await until(() => app.doc.querySelector('.fn-modal .fn-collaborator-list select'));
  const role = app.doc.querySelector('.fn-modal .fn-collaborator-list select');
  role.value = 'viewer'; role.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  app.window.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => app.confirmations.length === 1);
  assert.ok(app.doc.querySelector('.fn-modal'));
});

test('people are given, changed or denied access from one list and saved in one request', async (t) => {
  const app = await ui(t, { invoke: (sub) => sub.startsWith('/collaborators') ? {
    collaborators: [{ user_id: 4, role: 'editor', user: { id: 4, display_name: 'Cai' } }],
    candidates: [{ id: 2, display_name: 'Ari' }, { id: 3, display_name: 'Bea' }] } : undefined });
  await app.open(); app.doc.querySelector('.fn-reader-share').click();
  await until(() => app.doc.querySelectorAll('.fn-share-modal .fn-collaborator-list li').length === 3);
  const rows = [...app.doc.querySelectorAll('.fn-share-modal .fn-collaborator-list li')];
  assert.deepEqual(rows.map((row) => [row.textContent.match(/Cai|Ari|Bea/)[0], row.querySelector('select').value]),
    [['Cai', 'editor'], ['Ari', 'none'], ['Bea', 'none']]);
  const choose = (row, value) => { const select = row.querySelector('select'); select.value = value;
    select.dispatchEvent(new app.window.Event('change', { bubbles: true })); };
  choose(rows[0], 'none'); choose(rows[1], 'viewer'); choose(rows[2], 'editor');
  await until(() => /Unsaved changes: 3/.test(app.doc.querySelector('.fn-share-modal .fn-collaborator-bulk-actions').textContent));
  app.click('Save Changes');
  await until(() => app.calls.some((call) => call.sub === '/collaborator' && call.body?.action === 'bulk_roles'));
  const request = app.calls.find((call) => call.sub === '/collaborator' && call.body?.action === 'bulk_roles');
  assert.deepEqual(JSON.parse(JSON.stringify(request.body.changes)), [
    { user_id: 4, role: 'none' }, { user_id: 2, role: 'viewer' }, { user_id: 3, role: 'editor' },
  ]);
});

test('collaborator roles can be staged and saved together', async (t) => {
  const app = await ui(t, { invoke: (sub) => sub.startsWith('/collaborators')
    ? { collaborators: [{ user_id: 2, role: 'editor', user: { id: 2, display_name: 'Ari' } }], candidates: [] } : undefined });
  await app.open(); app.doc.querySelector('.fn-reader-share').click();
  await until(() => app.doc.querySelector('.fn-collaborators select'));
  app.select('.fn-collaborators select', 'viewer');
  assert.equal(app.calls.some((call) => call.sub === '/collaborator' && call.body?.action === 'bulk_roles'), false);
  app.click('Save Changes');
  await until(() => app.calls.some((call) => call.sub === '/collaborator' && call.body?.action === 'bulk_roles'));
  const request = app.calls.find((call) => call.sub === '/collaborator' && call.body?.action === 'bulk_roles');
  assert.equal(JSON.stringify(request.body.changes), JSON.stringify([{ user_id: 2, role: 'viewer' }]));
});

test('deleting a note asks nothing: it goes to Recently deleted, and Undo in the notice brings it back', async (t) => {
  const app = await ui(t, { confirm: 'manual' }); await app.open();
  app.click('Delete Note');
  await until(() => app.calls.some((call) => call.sub === '/archive'));
  assert.equal(app.doc.querySelector('.fn-confirm'), null);
  await until(() => app.doc.querySelector('.fn-toast-action'));
  await until(() => visible(app.doc.querySelector('.fn-toast').textContent) === 'Moved to Recently deleted.Undo');
  app.doc.querySelector('.fn-toast-action').click();
  await until(() => app.calls.some((call) => call.sub === '/deleted' && call.body.action === 'recover'));
});

test('an editor closes when its note is deleted, or its new note is discarded', async (t) => {
  let done; const app = await ui(t, { invoke: (sub) => sub === '/archive'
    ? new Promise((resolve) => { done = () => resolve({ archived: true }); }) : undefined });
  await app.open(); app.click('Delete Note'); app.click('Edit'); await until(() => done && app.doc.querySelector('.cm-content')); done();
  await until(() => app.doc.querySelector('.fn-finder-card')); assert.equal(app.doc.querySelector('#title'), null);
  await app.newNote(); app.input('#title', 'Fresh');
  app.window.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
  await until(() => app.doc.querySelector('.fn-palette-input')); app.input('.fn-palette-input', '>Recently');
  await until(() => app.doc.querySelectorAll('.fn-palette-row').length === 1);
  app.doc.querySelector('.fn-palette-input').dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => app.confirmations.length); await until(() => app.doc.querySelector('.fn-finder-card'));
  assert.equal(app.doc.querySelector('#title'), null);
});

test('a destructive confirmation asks in the plugin’s own window with no default button; Escape or ⌘. cancels it', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', owner_id: 1, parent_id: null, name: 'Japan', visibility: 'private',
    role: 'editor', public_path: false, can_manage: true };
  const app = await ui(t, { confirm: 'manual', invoke: (sub) => sub === '/folders' ? [folder] : undefined });
  (await app.menu('Japan')).find((item) => item.textContent === 'Delete').click();
  await until(() => app.doc.querySelector('.fn-confirm'));
  assert.equal(app.doc.querySelector('.fn-confirm').getAttribute('role'), 'alertdialog');
  assert.equal(app.doc.querySelector('#fn-confirm-title').textContent, 'Delete Folder');
  await until(() => app.doc.activeElement === app.doc.querySelector('.fn-confirm'));
  app.doc.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: '.', metaKey: true, bubbles: true }));
  await until(() => app.doc.querySelector('.fn-confirm')?.closest('[inert]') || !app.doc.querySelector('.fn-confirm'));
  assert.equal(app.calls.some((call) => call.sub === '/folder' && call.body.action === 'archive'), false);
});

test('reference and snapshot share confirmations are explicit and UI sends their mode', async (t) => {
  const app = await ui(t); await app.open(); app.doc.querySelector('.fn-reader-share').click();
  await until(() => app.doc.querySelector('#trip'));
  app.select('#trip', '10'); await until(() => app.doc.querySelectorAll('#day option').length === 2);
  await until(() => !app.doc.querySelector('fieldset').disabled);
  app.select('#day', '101'); app.select('#mode', 'snapshot'); app.click('Add to Trip');
  await until(() => app.calls.some((call) => call.sub === '/link'));
  const call = app.calls.find((item) => item.sub === '/link');
  assert.equal(call.body.mode, 'snapshot'); assert.equal(call.body.trip_id, 10); assert.equal(call.body.day_id, '101');
  assert.match(app.confirmations[0].message, /even if you delete the original or leave/);
});

test('canceling sharing never writes a link', async (t) => {
  const app = await ui(t, { confirm: false }); await app.open(); app.doc.querySelector('.fn-reader-share').click();
  await until(() => app.doc.querySelector('#trip')); app.select('#trip', '10');
  await until(() => !app.doc.querySelector('fieldset').disabled); app.click('Add to Trip');
  await until(() => app.confirmations.length === 1);
  assert.equal(app.calls.filter((call) => call.sub === '/link').length, 0);
});

// A trip page whose /trip route keeps one note's discussion in memory, like the server's comment actions.
async function tripUi(t, fields = {}, actions = {}, options = {}) {
  let comments = []; let seq = 0;
  let note = { id: '11111111-1111-1111-1111-111111111111', title: 'Japan tips', content: 'Buy an IC card. Keep a spare IC card.',
    owner_id: 1, version: 1, updated_at: '2026-09-21', mode: 'live', can_snapshot: true, ...fields };
  const app = await ui(t, { ...options, trip: true, note,
    invoke: (sub, init) => {
      const body = init?.body || {};
      if (sub !== '/trip') return undefined;
      if (actions[body.action]) return actions[body.action](body);
      if (body.action === 'list') return { trip: { id: 10, title: 'Japan trip' }, notes: [note] };
      if (body.action === 'comments') return comments;
      if (body.action === 'comment_add') {
        seq += 1;
        comments = [...comments, { id: `00000000-0000-4000-8000-00000000000${seq}`, parent_id: body.parent_id || null, author_id: 1,
          author: { id: 1, display_name: 'Avery', color: '#ec4899' },
          body: body.body, quote: body.quote || null, prefix: body.prefix || null,
          suffix: body.suffix || null, created_at: '2026-10-23T08:00:00Z', updated_at: '2026-10-23T08:00:00Z', resolved_at: null,
          resolved_by: null }];
        return comments;
      }
      if (body.action === 'snapshot_save') note = { ...note, title: body.title, content: body.content, version: note.version + 1 };
      if (body.action === 'snapshot_convert') note = { ...note, mode: 'snapshot' };
      if (['snapshot_save', 'snapshot_convert'].includes(body.action)) return note;
      return undefined;
    } });
  await app.open();
  await until(() => app.doc.querySelector('.fn-markdown')?.textContent.includes('IC card'));
  return app;
}
const button = (app, label) => app.doc.querySelector(`[aria-label="${label}"]`);

test('a trip note reads as a library note does, with the trip’s actions beside its title', async (t) => {
  const app = await tripUi(t);
  assert.ok(app.doc.querySelector('.fn-layout-reader'));
  for (const label of ['Refresh', 'New Note for This Trip', 'Open Fieldnotes Library']) assert.equal(button(app, label), null, label);
  for (const label of ['Comments', 'Convert to Snapshot', 'Remove from Trip']) {
    assert.ok(app.doc.querySelector(`.fn-note-actions [aria-label="${label}"]`), label);
  }
  assert.equal(button(app, 'Edit Snapshot'), null);
  assert.equal(app.doc.body.textContent.includes('Copy excerpt'), false);
  assert.equal(app.doc.querySelector('.fn-reader-back').textContent, 'Japan trip');
  // The note browser and the comments open on either side of the note; without room for both, one gives way to the other.
  button(app, 'Comments').click(); await until(() => app.doc.querySelector('.fn-layout-reader[data-side]'));
  app.doc.querySelector('.fn-reader-bar button').click(); await until(() => app.doc.querySelector('.fn-layout-reader[data-tree]'));
  assert.equal(app.doc.querySelector('.fn-layout-reader[data-side]'), null);
  app.doc.querySelector('.fn-reader-back').click(); await until(() => app.doc.querySelector('.fn-finder-card'));
  assert.ok(button(app, 'Refresh'));
  assert.ok(app.doc.querySelector('.fn-finder-row[data-kind="note"][aria-current]'));
});

test('a trip note’s outline docks beside it, above the comments, and stays open while the reader jumps', async (t) => {
  const app = await tripUi(t, { content: '## Before\nBuy an IC card.\n\n## Arrival\nTake the train.' });
  const outline = () => app.doc.querySelector('.fn-note-actions [aria-label="Outline"]');
  await until(() => outline());
  outline().click(); await until(() => app.doc.querySelector('.fn-outline-dock[data-open]'));
  assert.equal(outline().getAttribute('aria-pressed'), 'true');
  assert.equal(app.doc.querySelector('.fn-outline-popover'), null);
  assert.ok(app.doc.querySelector('.fn-layout-reader[data-side]'));
  button(app, 'Comments').click(); await until(() => app.doc.querySelector('.fn-comment-panel[data-open]'));
  const side = app.doc.querySelector('.fn-side-panels');
  assert.deepEqual([...side.children].map((child) => child.className), ['fn-outline-dock', 'fn-comment-panel']);
  [...app.doc.querySelectorAll('.fn-outline-panel .fn-outline-item')].find((item) => item.textContent === 'Arrival').click();
  assert.ok(app.doc.querySelector('.fn-outline-dock[data-open]'));
  app.doc.querySelector('.fn-outline-panel [aria-label="Close"]').click();
  await until(() => !app.doc.querySelector('.fn-outline-dock[data-open]'));
  assert.ok(app.doc.querySelector('.fn-comment-panel[data-open]'));
});

test('on a trip, Finder menus offer what a trip editor can do with its notes and folders', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', parent_id: null, name: 'Transport', visibility: 'private',
    role: 'editor', public_path: true, can_manage: true };
  const listed = { id: '11111111-1111-1111-1111-111111111111', owner_id: 1, title: 'IC cards', content: 'Buy one', version: 1,
    updated_at: '2026-09-21', mode: 'live', can_snapshot: true };
  const gone = { id: '33333333-3333-3333-3333-333333333333', unavailable: true, mode: 'live', folder_id: null };
  let busy = true;
  const app = await ui(t, { trip: true, briefly: true, invoke: (sub, init) => {
    if (sub === '/trip' && init?.body?.action === 'folders') return [folder];
    if (sub === '/trip' && init?.body?.action === 'list') return { trip: { id: 10, title: 'Japan trip' }, notes: [listed, gone] };
    if (init?.body?.action === 'begin_library' && busy) { busy = false; return BUSY; }
    return undefined;
  } });
  const labels = (items) => items.map((item) => item.textContent.trim());
  assert.deepEqual(labels(await app.menu('IC cards')), ['Open', 'Copy as Markdown', 'Convert to Snapshot', 'Move to…', 'Remove from Trip']);
  app.doc.querySelector('.fn-context-menu').dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.deepEqual(labels(await app.menu('Reference unavailable')), ['Remove from Trip']);
  app.doc.querySelector('.fn-context-menu').dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const onFolder = await app.menu('Transport');
  assert.deepEqual(labels(onFolder), ['Open', 'New Note for This Trip', 'Add from Library…', 'New Folder', 'Move to…', 'Change Icon…',
    'Delete']);
  // A trip's folder has only an icon to set, so its choices are open at once and no sharing is asked for.
  onFolder.find((item) => item.textContent.includes('Change Icon…')).click();
  await until(() => app.doc.querySelector('.fn-modal .fn-icon-picker-panel'));
  assert.equal(app.doc.querySelector('.fn-modal select, .fn-modal #folder-members-title'), null);
  [...app.doc.querySelectorAll('.fn-icon-picker-grid button')].find((item) => item.textContent === '🗾').click();
  await until(() => app.calls.some((call) => call.sub === '/trip' && call.body.action === 'folder_icon' && call.body.icon === '🗾'));
  assert.equal(app.calls.some((call) => call.sub === '/folder'), false);
  app.doc.querySelector('.fn-modal-close').click(); await until(() => !app.doc.querySelector('.fn-modal'));
  const inColumn = await app.menu(app.doc.querySelector('.fn-finder-column'));
  assert.ok(labels(inColumn).every((label) => !label.startsWith('Import')));
  // Notes are chosen in the library, on its own page, for the folder the menu was opened in, once a busy spell is over.
  inColumn.find((item) => item.textContent.includes('Add from Library…')).click();
  await until(() => app.calls.some((call) => call.navigate === '/plugins/fieldnotes'));
  const { body } = app.calls.find((call) => call.body?.action === 'begin_library');
  assert.deepEqual([body.trip_id, body.trip_folder_id], [10, null]);
});

// The library page as a trip opens it to choose notes: `notes` are what it can offer, `add` answers each request to add them.
async function choosing(t, notes, add = (body) => ({ added: body.notes.map((item) => item.note_id), failed: [] })) {
  const app = await ui(t, { invoke: (sub, init) => {
    if (sub === '/trip-intent') return { tripId: 10, tripFolderId: 'f1', title: 'Japan trip', wants: 'library' };
    if (sub.startsWith('/trip-library')) return { notes: notes.filter((note) => note.title.toLowerCase().includes(
      new URLSearchParams(sub.split('?')[1]).get('q'))), has_more: false };
    return sub === '/trip-add' ? add(init.body) : undefined;
  } });
  await until(() => app.doc.querySelector('.fn-library-list'));
  const row = (title) => [...app.doc.querySelectorAll('.fn-library-list .fn-grant-option')]
    .find((item) => item.textContent.includes(title));
  return { ...app, row, tick: (title) => row(title).querySelector('input').click(),
    picker: () => app.doc.querySelector('.fn-library-picker'),
    submit: () => app.doc.querySelector('.fn-library-picker .trek-btn--primary'),
    sent: () => app.calls.filter((call) => call.sub === '/trip-add').map((call) => call.body) };
}
const offered = (id, title, fields = {}) => ({ id, title, icon: null, path: '', private: true, snapshot_only: false, in_trip: null,
  ...fields });

test('adding from the library asks once how, and always copies what others shared privately', async (t) => {
  const app = await choosing(t, [offered('a', 'Mine'), offered('b', 'Open', { private: false }),
    offered('c', 'Shared', { snapshot_only: true }),
    offered('d', 'Here', { in_trip: 'linked' })]);
  assert.equal(app.row('Here').querySelector('input').disabled, true);
  assert.equal(app.submit().disabled, true);
  app.tick('Open'); await until(() => app.doc.querySelector('.fn-library-modes'));
  // Neither way is chosen beforehand, and nothing can be added until one is.
  assert.equal(app.doc.querySelectorAll('.fn-library-modes input:checked').length, 0); assert.equal(app.submit().disabled, true);
  assert.doesNotMatch(app.picker().textContent, /Everyone on this trip/);
  app.tick('Mine'); app.tick('Shared');
  await until(() => /Everyone on this trip/.test(app.picker().textContent) && /Always added as snapshots/.test(app.picker().textContent));
  assert.equal(app.doc.querySelectorAll('.fn-library-modes').length, 1);
  // What was chosen stays in sight while searching for more.
  app.input('.fn-library-picker input[type="search"]', 'here'); await until(() => app.row('Here') && app.row('Mine'));
  app.doc.querySelector('.fn-library-modes input[value="live"]').click(); await until(() => !app.submit().disabled);
  app.submit().click(); await until(() => app.calls.some((call) => call.navigate?.startsWith('/trips/10?')));
  assert.deepEqual(JSON.parse(JSON.stringify(app.sent())), [{ trip_id: 10, trip_folder_id: 'f1',
    notes: [{ note_id: 'b', mode: 'live' }, { note_id: 'a', mode: 'live' }, { note_id: 'c', mode: 'snapshot' }] }]);
});

test('copy-only notes are not asked about, and failed ones stay chosen with the reason', async (t) => {
  const many = Array.from({ length: 11 }, (_, at) => offered(`n${at}`, `Note ${at}.`, { snapshot_only: true }));
  const app = await choosing(t, many, (body) => body.notes.length > 1 ? { added: body.notes.slice(1).map((item) => item.note_id),
    failed: [{ note_id: 'n0', error: 'Note not found.', status: 404, template: 'Note not found.', params: {} }] }
    : { error: 'You do not have permission to do this.', status: 403 });
  for (const note of many) { app.tick(note.title); await until(() => app.row(note.title).querySelector('input').checked); }
  assert.equal(app.doc.querySelector('.fn-library-modes'), null);
  assert.match(app.picker().textContent, /so the trip gets a copy/);
  app.submit().click(); await until(() => app.doc.querySelector('.fn-library-problem li'));
  // Sent ten at a time; a request refused whole counts against the notes in it alone.
  assert.deepEqual(app.sent().map((body) => body.notes.length), [10, 1]);
  assert.deepEqual([...app.doc.querySelectorAll('.fn-library-problem li')].map((item) => item.textContent),
    ['Note 0.: Note not found.', 'Note 10.: You do not have permission to do this.']);
  assert.match(app.doc.querySelector('.fn-library-problem').textContent, /Added: 9. Not added: 2./);
  assert.equal(app.calls.some((call) => call.navigate), false);
  assert.equal(app.submit().textContent, 'Add to Trip (2)');
  app.click('Done'); await until(() => app.calls.some((call) => call.navigate?.startsWith('/trips/10?')));
  // One that someone else added meanwhile can still be let go of.
  const list = [offered('a', 'Mine'), offered('b', 'Theirs')];
  const late = await choosing(t, list, () => { list.forEach((note) => { note.in_trip = 'linked'; });
    return { added: ['a'], failed: [{ note_id: 'b', error: 'This note is already in the trip.', status: 409 }] }; });
  late.tick('Mine'); await until(() => late.row('Mine').querySelector('input').checked); late.tick('Theirs');
  late.doc.querySelector('.fn-library-modes input').click(); await until(() => !late.submit().disabled); late.submit().click();
  await until(() => /Already in this trip/.test(late.row('Theirs').textContent)); late.tick('Theirs');
  await until(() => late.submit().disabled); assert.equal(late.row('Theirs').querySelector('input').disabled, true);
  // A search refused is asked again by its own button.
  let down = true; const stuck = await ui(t, { briefly: true, invoke: (sub) => sub === '/trip-intent' ? { tripId: 10, tripFolderId: null,
    title: 'Japan trip', wants: 'library' } : !sub.startsWith('/trip-library') ? undefined : down ? BUSY
      : { notes: list, has_more: false } });
  await until(() => stuck.doc.querySelector('.fn-library-problem button')); down = false;
  stuck.doc.querySelector('.fn-library-problem button').click(); await until(() => stuck.doc.querySelector('.fn-library-list li'));
  assert.equal(stuck.doc.querySelector('.fn-library-problem'), null);
});

test('a live reference becomes a snapshot only after confirmation', async (t) => {
  const app = await tripUi(t);
  button(app, 'Convert to Snapshot').click();
  await until(() => app.calls.some((call) => call.body?.action === 'snapshot_convert'));
  assert.match(app.confirmations.at(-1).message, /keeps its own copy/);
  await until(() => button(app, 'Edit Snapshot'));
  assert.equal(button(app, 'Convert to Snapshot'), null);
  // From the list, the preview beside it says so as well.
  const list = await tripUi(t); list.doc.querySelector('.fn-reader-back').click();
  const says = () => list.doc.querySelector('.fn-preview')?.textContent ?? '';
  await until(() => says().includes('Live'));
  (await list.menu('Japan tips')).find((item) => item.textContent.includes('Convert to Snapshot')).click();
  await until(() => says().includes('Snapshot')); assert.ok(!says().includes('Live'));
});

test('a trip page sends a private note’s owner to Fieldnotes, which asks before acting', async (t) => {
  const app = await tripUi(t, {}, { snapshot_convert: () => ({ staged: true }) });
  button(app, 'Convert to Snapshot').click();
  await until(() => app.calls.some((call) => call.navigate === '/plugins/fieldnotes'));
  assert.ok(button(app, 'Convert to Snapshot'), 'still live until confirmed there');
  // Only one can wait there, so several brought back at once are left to Recently Deleted.
  const several = await holding(t, (route) => route === 'trip deleted_recover' ? { staged: false } : undefined, { trip: true });
  await chooseBoth(several); several.click('Remove from Trip'); await undo(several);
  await until(() => /one at a time in Recently Deleted/.test(several.doc.querySelector('.fn-toast').textContent));
  assert.deepEqual(several.calls.filter((call) => call.navigate), []); assert.ok(several.doc.querySelector('[data-bin]'));
  assert.ok(several.calls.filter((call) => call.body?.action === 'deleted_recover').every((call) => call.body.stage === false));

  const back = (page) => page.calls.some((call) => call.navigate?.startsWith('/trips/10?'));
  const note = { id: '11111111-1111-1111-1111-111111111111', title: 'Tips' };
  for (const [wants, message, answer] of [['snapshot_convert', /^Tips · Japan trip\nConvert to a snapshot/, true],
    ['deleted_recover', /^Tips · Japan trip\nShare this note live/, true], ['snapshot_convert', /^Tips/, false]]) {
    const page = await ui(t, { confirm: answer, invoke: (sub) => sub === '/trip-intent'
      ? { tripId: 10, tripFolderId: null, title: 'Japan trip', wants, note } : undefined });
    await until(() => back(page));
    assert.match(page.confirmations[0].message, message);
    assert.deepEqual(page.calls.filter((call) => call.sub === '/trip').map((call) => ({ ...call.body })),
      answer ? [{ action: wants, trip_id: 10, note_id: note.id }] : []);
  }
  const refused = await ui(t, { invoke: (sub) => sub === '/trip-intent' ? { tripId: 10, tripFolderId: null, title: 'Japan trip',
    wants: 'deleted_recover', refused: { error: 'Only the author can share this note live again.', status: 403 } } : undefined });
  await until(() => /Only the author can share/.test(refused.doc.body.textContent));
  assert.deepEqual([refused.confirmations.length, back(refused)], [0, false]);
});

test('trip editors edit a snapshot live, saving as they type, and read its versions through the trip', async (t) => {
  const listing = { current: { edited_at: '2026-09-21T08:00:00Z', editors: [{ id: 1, name: 'Avery' }], title: 'Japan tips',
    length: 37 },
    versions: [{ id: 'v1', edited_at: '2026-09-20T08:00:00Z', editors: [{ id: 2, name: 'robin' }], title: 'Japan tips', icon: null,
      length: 9 }] };
  const app = await tripUi(t, { mode: 'snapshot', version: 7 }, { snapshot_history: () => listing,
    snapshot_version: () => ({ id: 'v1', edited_at: '2026-09-20T08:00:00Z', title: 'Japan tips', icon: null, properties: [],
      content: 'IC cards.' }) });
  assert.equal(button(app, 'Convert to Snapshot'), null);
  button(app, 'Edit Snapshot').click(); await until(() => app.doc.querySelector('#content-editor .cm-content'));
  assert.equal(app.doc.querySelector('#visibility'), null);
  assert.equal([...app.doc.querySelectorAll('button')].some((item) => /Save/.test(item.textContent)), false);
  app.input('#title', 'IC cards for this trip');
  const synced = () => app.calls.find((call) => call.body?.action === 'collab' && call.body.op === 'sync' && call.body.updates?.length);
  await until(synced);
  assert.equal(synced().body.trip_id, 10); assert.equal(synced().body.note_id, '11111111-1111-1111-1111-111111111111');
  assert.equal(app.calls.some((call) => call.sub === '/collab' || call.body?.action === 'snapshot_save'), false);
  app.doc.querySelector('.fn-reader-back').click(); await until(() => app.doc.querySelector('.fn-finder-card'));
  await app.open(); await until(() => button(app, 'Version History'));
  button(app, 'Version History').click(); await until(() => app.doc.querySelector('.fn-history-modal'));
  await until(() => app.calls.some((call) => call.body?.action === 'snapshot_history'));
  assert.equal(app.calls.some((call) => call.sub.startsWith('/history')), false);
});

test('a snapshot editor finds the trip’s PDFs in the slash menu; a library note never offers them', async (t) => {
  const ticket = { source: 'fieldnotes://trip-file/10/6', name: 'Shinkansen ticket.pdf', size: 30 };
  const app = await tripUi(t, { mode: 'snapshot' }, { files: () => [ticket],
    file: (body) => body.source === ticket.source ? { source: ticket.source, data_url: PDF_URL } : undefined });
  button(app, 'Edit Snapshot').click(); await until(() => app.doc.querySelector('#content-editor .cm-content'));
  await until(() => app.calls.some((call) => call.body?.action === 'files'));
  const content = app.doc.querySelector('#content-editor .cm-content');
  const view = app.doc.querySelector('#content-editor').liveEditorView;
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  type('\n'); type('/'); await until(() => app.doc.querySelector('.fn-editor-menu'));
  assert.ok([...app.doc.querySelectorAll('.fn-editor-menu-section')].some((node) => node.textContent === 'From this trip'));
  type('shink');
  await until(() => app.doc.querySelector('.fn-editor-menu .is-active .fn-editor-menu-title')?.textContent === ticket.name);
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => content.querySelector('figure.fn-md-pdf'));
  assert.equal(view.state.doc.toString(), `Buy an IC card. Keep a spare IC card.\n![${ticket.name}](${ticket.source})\n`);

  const library = await ui(t, { note: { content: 'Tokyo' } });
  const editor = await openEditor(library);
  editor.view.focus(); editor.view.dispatch({ changes: { from: 5, insert: '\n/' }, selection: { anchor: 7 }, userEvent: 'input.type' });
  await until(() => library.doc.querySelector('.fn-editor-menu'));
  assert.equal([...library.doc.querySelectorAll('.fn-editor-menu-section')].some((node) => node.textContent === 'From this trip'), false);
  assert.equal(library.calls.some((call) => call.body?.action === 'files'), false);
});

test('a snapshot shows its trip’s items as cards that open in the plan, and / or [[ inserts one on a line of its own', async (t) => {
  const inari = { ref: 'place/501', kind: 'place', name: 'Fushimi Inari', category: { name: 'Shrine', icon: '⛩️', color: '#8b5cf6' },
    day: { number: 1, date: '2027-03-02' }, time: '08:00', map: 'https://www.google.com/maps/search/?api=1&query=34.96,135.77',
    link: '/trips/10?tab=plan&place=501' };
  const flight = { ref: 'booking/39', kind: 'booking', name: 'TPE → NRT', type: 'flight', status: 'pending',
    start: '2027-03-02T10:00', end: '2027-03-02T13:05', number: 'ZZ123', carrier: 'Example Air', seat: '99Z', location: null, map: null,
    from: { name: 'Taipei Taoyuan', code: 'TPE', time: '10:00', date: '2027-03-02', zone: 'Asia/Taipei' },
    to: { name: 'Tokyo Narita', code: 'NRT', time: '13:05', date: '2027-03-02', zone: 'Asia/Tokyo' },
    day: { number: 1, date: '2027-03-02' }, link: '/trips/10?tab=plan&booking=39' };
  const content = 'Buy an IC card. Keep a spare IC card.\n![[trek:place/501|Fushimi Inari]]\n![[trek:day/7|Day two]]\n\n'
    + '![[trek:booking/39|TPE → NRT]]\n\n![[trek:file/6|Ticket]]\nSee [[trek:place/501|it]] early.';
  const ticket = { ref: 'file/6', kind: 'file', name: 'Ticket.pdf', type: 'application/pdf', size: 3_250_000, link: '/trips/10/files' };
  const app = await tripUi(t, { mode: 'snapshot', content }, { objects: (body) => ({ objects: body.refs
    ? [inari, flight, ticket].filter((card) => body.refs.includes(card.ref)) : [inari, flight, ticket] }) });
  const reader = app.doc.querySelector('.fn-markdown');
  const place = () => reader.querySelector('.fn-trek[data-kind="place"]');
  await until(() => place()?.querySelector('.fn-trek-name')?.textContent === 'Fushimi Inari');
  assert.equal(place().querySelector('.fn-trek-facts').textContent, 'Shrine · Day 1 · Tue, Mar 2 · 08:00');
  // A journey is timed by the clocks at either end: 10:00 in Taipei to 13:05 in Tokyo is two hours and five minutes.
  const journey = reader.querySelector('.fn-trek[data-kind="booking"]');
  assert.deepEqual([...journey.querySelectorAll('.fn-trek-code')].map((node) => node.textContent), ['TPE', 'NRT']);
  assert.equal(journey.querySelector('.fn-trek-duration').textContent, '2 h 5 min');
  assert.equal(journey.querySelector('.fn-trek-status').textContent, 'Not confirmed');
  assert.doesNotMatch(journey.textContent, /ABC123/);
  // Items on adjacent lines share one box; a blank line keeps the next one apart.
  const groups = reader.querySelectorAll('.fn-trek-group');
  assert.equal(groups.length, 1);
  assert.deepEqual([...groups[0].children].map((card) => card.dataset.kind), ['place', 'day']);
  assert.equal(journey.closest('.fn-trek-group'), null);
  // The trip no longer has day 7: the card keeps the name it was inserted with.
  assert.match(reader.querySelector('.fn-trek--missing').textContent, /Day two.*Removed from this trip/);
  place().querySelector('.fn-trek-map').click();
  assert.ok(app.calls.some((call) => call.external === inari.map));
  place().querySelector('.fn-trek-main').click();
  await until(() => app.calls.some((call) => call.navigate === '/trips/10?tab=plan&place=501'));
  // A file says what it is and how large, and opens the trip's files.
  const file = reader.querySelector('.fn-trek[data-kind="file"]');
  assert.deepEqual([file.querySelector('.fn-trek-name').textContent, file.querySelector('.fn-trek-facts').textContent],
    ['Ticket.pdf', 'PDF · 3.1 MB']);
  file.querySelector('.fn-trek-main').click(); await until(() => app.calls.some((call) => call.navigate === '/trips/10/files'));
  // In running text an item is a tag with its current name, and opens its card.
  const chip = reader.querySelector('.fn-trek-chip');
  assert.equal(chip.textContent, '⛩️Fushimi Inari');
  chip.click(); await until(() => app.doc.querySelector('.fn-trek-pop .fn-trek[data-kind="place"]'));
  app.doc.querySelector('.fn-trek-pop .fn-trek-main').click();
  await until(() => !app.doc.querySelector('.fn-trek-pop'));
  // On a phone the card is a sheet over a dimmed page, and the press on the dimmed page closes it without reaching the note.
  const matchMedia = app.window.matchMedia;
  app.window.matchMedia = (query) => ({ matches: /max-width: (700|860)px/.test(query), addEventListener() {}, removeEventListener() {} });
  chip.click(); await until(() => app.doc.querySelector('.fn-trek-pop--sheet > .fn-sheet-grabber'));
  const scrim = app.doc.querySelector('.fn-trek-scrim');
  scrim.dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
  assert.ok(app.doc.querySelector('.fn-trek-pop'));
  scrim.click();
  await until(() => !app.doc.querySelector('.fn-trek-pop, .fn-trek-scrim'));
  app.window.matchMedia = matchMedia;

  button(app, 'Edit Snapshot').click(); await until(() => app.doc.querySelector('#content-editor .cm-content'));
  await until(() => app.calls.some((call) => call.body?.action === 'objects' && !call.body.refs));
  const editor = app.doc.querySelector('#content-editor .cm-content');
  const view = app.doc.querySelector('#content-editor').liveEditorView;
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  const enter = () => editor.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  // The editor shows the adjacent pair as its one box while the caret is elsewhere, and each line again once it is in them.
  await until(() => editor.querySelectorAll('.fn-md-embed .fn-trek-group > .fn-trek').length === 2);
  view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 3 } });
  await until(() => !editor.querySelector('.fn-trek-group') && editor.querySelectorAll('.fn-md-embed .fn-trek').length === 3);
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  type('\n'); type('/'); await until(() => app.doc.querySelector('.fn-editor-menu'));
  type('trip');
  await until(() => app.doc.querySelector('.fn-editor-menu .is-active .fn-editor-menu-title')?.textContent === 'Trip Item');
  enter(); await until(() => app.doc.querySelector('.fn-editor-menu--link .fn-editor-menu-section')?.textContent === 'From this trip');
  type('nrt'); await until(() => app.doc.querySelector('.fn-editor-menu .is-active .fn-editor-menu-title')?.textContent === 'TPE → NRT');
  enter(); await until(() => view.state.doc.toString().endsWith('early.\n![[trek:booking/39|TPE → NRT]]'));
  // `[[` after text offers the trip's items below the notes; one chosen there goes on the next line.
  view.dispatch({ selection: { anchor: view.state.doc.line(1).to } });
  type(' [['); type('inari');
  await until(() => app.doc.querySelector('.fn-editor-menu .fn-editor-menu-title')?.textContent === 'Fushimi Inari');
  enter(); await until(() => view.state.doc.line(2).text === '![[trek:place/501|Fushimi Inari]]');
  assert.equal(view.state.doc.line(1).text, 'Buy an IC card. Keep a spare IC card. ');

  const library = await ui(t, { note: { content: 'Tokyo\n![[trek:place/501|Fushimi Inari]]' } });
  await library.open();
  await until(() => library.doc.querySelector('.fn-markdown .fn-trek--pending .fn-trek-name')?.textContent === 'Fushimi Inari');
  assert.equal(library.calls.some((call) => call.body?.action === 'objects'), false);
});

test('comments open in a side panel, for the whole note or a selected passage', async (t) => {
  const app = await tripUi(t);
  button(app, 'Comments').click(); await until(() => app.doc.querySelector('.fn-comment-panel'));
  assert.match(app.doc.querySelector('.fn-comment-empty').textContent, /Select text/);
  // On a phone only the body scrolls; the header and tabs stay above it.
  const body = app.doc.querySelector('.fn-comment-panel > .fn-comment-panel-header + .fn-comment-tabs + .fn-comment-panel-body');
  assert.ok(body.querySelector('.fn-comment-new'));
  app.input('.fn-comment-new textarea', 'Worth it for the airport train.'); app.click('Comment');
  await until(() => app.doc.querySelectorAll('.fn-comment-thread').length === 1);
  assert.equal(app.calls.find((call) => call.body?.action === 'comment_add').body.quote, undefined);
  // Selecting the second "IC card" quotes it with enough context to tell it from the first.
  const text = app.doc.querySelector('.fn-markdown p').firstChild; const at = text.data.lastIndexOf('IC card');
  const range = app.doc.createRange(); range.setStart(text, at); range.setEnd(text, at + 'IC card'.length);
  app.window.getSelection().removeAllRanges(); app.window.getSelection().addRange(range);
  app.doc.dispatchEvent(new app.window.Event('selectionchange'));
  await until(() => app.doc.querySelector('.fn-quote-button')); app.doc.querySelector('.fn-quote-button').click();
  await until(() => app.doc.querySelector('.fn-comment-new .fn-comment-quote'));
  app.input('.fn-comment-new textarea', 'Get the Suica one.'); app.click('Comment');
  await until(() => app.doc.querySelectorAll('.fn-comment-thread').length === 2);
  const quoted = app.calls.filter((call) => call.body?.action === 'comment_add')[1].body;
  assert.equal(quoted.quote, 'IC card'); assert.equal(quoted.prefix, 'Buy an IC card. Keep a spare '); assert.match(quoted.suffix, /^\./);
  assert.equal(button(app, 'Comments').querySelector('.fn-badge').textContent, '2');
  const avatar = app.doc.querySelector('.fn-comment-avatar');
  assert.equal(avatar.textContent, 'A'); assert.equal(avatar.style.getPropertyValue('--peer'), '#ec4899');
});

async function openEditor(app) { await app.open(); return enterEditor(app); }
async function enterEditor(app) {
  await until(() => app.doc.querySelector('[aria-label="Edit"]'));
  app.click('Edit'); await until(() => app.doc.querySelector('#content-editor .cm-content'));
  const content = app.doc.querySelector('#content-editor .cm-content');
  const view = app.doc.querySelector('#content-editor').liveEditorView; assert.ok(view, 'CodeMirror view is reachable');
  const caret = (text, offset = 0) => { view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(text) + offset } }); };
  return { content, view, caret };
}

const synced = (app) => app.calls.filter((call) => call.sub === '/collab' && call.body.action === 'sync'
  && call.body.updates.length).length;

// What each editing session asked for, in order. One that is over has said so once, as the last thing it asked.
function sessions(app, calls = app.calls) {
  const asked = {};
  for (const { body } of calls) {
    const op = body?.action === 'collab' ? body.op : body?.action;
    if (['join', 'sync', 'leave'].includes(op) && body.client_id) (asked[`${body.note_id} ${body.client_id}`] ??= []).push(op);
  }
  return Object.values(asked);
}
async function left(app, count = 1) {
  const over = () => sessions(app).filter((asked) => asked.at(-1) === 'leave');
  await until(() => over().length === count);
  assert.equal(sessions(app).length, count);
  assert.ok(over().every((asked) => asked.indexOf('leave') === asked.length - 1), JSON.stringify(over()));
}

test('live editor renders Markdown but reveals and edits its syntax at the caret', async (t) => {
  const app = await ui(t, { note: { content: '# Bring an IC card\n\nBring **cash** too.' } });
  const { content, view, caret } = await openEditor(app);
  assert.equal(content.querySelector('.fn-md-h1')?.textContent, 'Bring an IC card');
  assert.equal(content.textContent.includes('**'), false);
  caret('cash', 1);
  await until(() => content.textContent.includes('**cash**'));
  assert.equal(content.querySelector('.fn-md-h1').textContent, 'Bring an IC card');
  caret('Bring an', 0);
  await until(() => content.querySelector('.fn-md-h1').textContent === '# Bring an IC card');
  // An escape reads as the character it stands for until the caret is at it, or anywhere in the link it belongs to.
  const written = String.raw`A 5\* stay and **\~two** in [\[Kyoto\] a\_b](https://a.test/).`; const end = view.state.doc.length;
  view.dispatch({ changes: { from: end, insert: `\n\n${written}` } });
  const shows = (text) => until(() => content.lastElementChild.textContent === text);
  await shows('A 5* stay and ~two in [Kyoto] a_b.');
  caret('\\* stay'); await shows(String.raw`A 5\* stay and ~two in [Kyoto] a_b.`);
  caret('Kyoto'); await shows(String.raw`A 5* stay and ~two in [\[Kyoto\] a\_b](https://a.test/).`);
  caret('Bring an', 0); await shows('A 5* stay and ~two in [Kyoto] a_b.');
  view.dispatch({ changes: { from: end, to: view.state.doc.length } });
  view.dispatch({ changes: { from: 0, to: 2 } });
  await until(() => !content.querySelector('.fn-md-h1'));
  // Edits reach the shared document by themselves; there is no save round-trip any more.
  await until(() => app.note().content === 'Bring an IC card\n\nBring **cash** too.');
  assert.equal(app.calls.some((call) => call.sub === '/save'), false);
});

test('each paragraph, list and editor line takes its own direction, while a title keeps the interface alignment', async (t) => {
  const app = await ui(t, { note: { content: '# Bring an IC card\n\nשלום עולם.\n\n- one\n- two' } });
  app.doc.querySelector('.fn-finder-row[data-kind="note"]').click();
  await until(() => app.doc.querySelector('.fn-preview .fn-markdown h1'));
  assert.equal(app.doc.querySelector('.fn-preview h2 > bdi').textContent, 'Japan tips');
  const blocks = [...app.doc.querySelectorAll('.fn-preview .fn-markdown :is(h1, p, ul, li)')];
  assert.deepEqual(blocks.map((block) => `${block.tagName}:${block.dir}`), ['H1:auto', 'P:auto', 'UL:auto', 'LI:', 'LI:']);
  const { content } = await openEditor(app);
  const lines = [...content.querySelectorAll('.cm-line')];
  assert.ok(lines.length >= 5);
  assert.equal(lines.every((line) => line.getAttribute('dir') === 'auto'), true);
});

test('notes gain typed properties that save with the note and render as a property panel', async (t) => {
  const app = await ui(t, { note: { properties: [{ id: 'fare', name: 'Fare', type: 'number', value: 170 }] } });
  await app.open(); await until(() => app.doc.querySelector('.fn-props'));
  assert.equal(app.doc.querySelector('.fn-prop-row dd').textContent, '170');
  assert.equal(app.doc.querySelector('.fn-workspace').textContent.includes('v1'), false);
  app.click('Edit'); await until(() => app.doc.querySelector('.fn-prop-editor'));
  app.click('+ Add Property'); await until(() => app.doc.querySelector('.fn-prop-menu'));
  app.click('Select');
  await until(() => app.doc.querySelector('.fn-prop-option-input'));
  assert.equal(app.doc.querySelector('.fn-prop-option-input').placeholder, 'Type an option, then press Enter');
  app.input('.fn-prop-option-input', 'Doing');
  app.doc.querySelector('.fn-prop-option-input').dispatchEvent(new app.window.KeyboardEvent('keydown',
    { key: 'Enter', bubbles: true, cancelable: true }));
  await until(() => app.doc.querySelector('.fn-prop-option.is-selected'));
  await until(() => app.note().properties.length === 2);
  const [fare, status] = app.note().properties;
  assert.equal(fare.value, 170); assert.equal(status.type, 'select'); assert.equal(status.value, status.options[0].id);
  assert.equal(status.options[0].name, 'Doing');
  // There is no "Done": opening the note again from the note browser leaves the editor, saved.
  app.doc.querySelector('.fn-note-browser .fn-finder-row[aria-current]').click();
  await until(() => app.doc.querySelector('.fn-props .fn-prop-chip')?.textContent === 'Doing');
  await until(() => app.doc.querySelector('.fn-toast[data-show]')?.textContent === 'All changes saved');
  await left(app);
});

test('live editor formatting shortcuts and task checkboxes rewrite the Markdown source', async (t) => {
  const app = await ui(t, { note: { content: 'Pack light\n\n- [ ] Buy Suica' } });
  const { content, view } = await openEditor(app);
  view.focus(); view.dispatch({ selection: { anchor: 5, head: 10 } });
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }));
  await until(() => view.state.doc.toString().startsWith('Pack **light**'));
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: '2', ctrlKey: true, bubbles: true, cancelable: true }));
  await until(() => view.state.doc.toString().startsWith('## Pack **light**'));
  view.contentDOM.blur(); await until(() => content.querySelector('.fn-md-task'));
  content.querySelector('.fn-md-task').dispatchEvent(new app.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await until(() => app.note().content === '## Pack **light**\n\n- [x] Buy Suica');
});

test('co-editing shows other editors and merges their changes into the open editor', async (t) => {
  const peers = [{ client_id: 42, user_id: 2, name: 'Robin', color: '#ec4899', cursor: null }];
  const app = await ui(t, { note: { title: 'Japan tips', content: 'Suica' }, peers });
  const { view } = await openEditor(app);
  // Others appear as named cursors in the text; there is no presence bar, and autosave stays quiet until a save lands.
  assert.equal(app.doc.querySelector('.fn-collab-bar'), null);
  assert.equal(app.doc.querySelector('.fn-toast').hasAttribute('data-show'), false);
  app.remote((doc) => { doc.getText('content').insert(0, 'Buy '); doc.getText('title').insert(10, ' 2026'); });
  await until(() => view.state.doc.toString() === 'Buy Suica');
  await until(() => app.doc.querySelector('#title').value === 'Japan tips 2026');
  view.dispatch({ changes: { from: view.state.doc.length, insert: ' today' } });
  await until(() => synced(app) > 0 && app.note().content === 'Buy Suica today');
  await until(() => app.doc.querySelector('.fn-toast[data-show]')?.textContent === 'All changes saved');
});

test('rapid typing is merged into at most one sync per second to respect the shared host quota', async (t) => {
  const app = await ui(t, { note: { content: '' } });
  const { view } = await openEditor(app);
  const started = Date.now();
  for (let i = 0; i < 30; i += 1) { view.dispatch({ changes: { from: view.state.doc.length, insert: 'x' } });
    await new Promise((resolve) => setTimeout(resolve, 50)); }
  await until(() => app.note().content === 'x'.repeat(30));
  const elapsed = (Date.now() - started) / 1000;
  assert.ok(synced(app) <= Math.ceil(elapsed) + 1, `${synced(app)} syncs in ${elapsed.toFixed(1)}s`);
});

test('the preview reads a note the list sends without its text, and shows its icon, dates and text before it is opened', async (t) => {
  const app = await ui(t, { note: { created_at: '2025-03-01T08:00:00Z', updated_at: new Date().toISOString(), icon: '🚃' } });
  const row = app.doc.querySelector('.fn-finder-row[data-kind="note"]');
  assert.equal(row.querySelector('.fn-note-icon').textContent, '🚃');
  row.click(); await until(() => app.doc.querySelector('.fn-preview .fn-markdown h1'));
  assert.match(app.doc.querySelector('.fn-preview-meta').textContent, /^Modified Today \d.* · Created Mar 1, 2025$/);
  assert.equal(app.doc.querySelector('.fn-preview .fn-markdown h1').textContent, 'Bring an IC card');
  assert.equal(app.calls.filter((call) => call.sub.startsWith('/note?')).length, 1);
  row.click(); await until(() => app.doc.querySelector('.fn-layout-reader'));
});

test('an emoji icon chosen while co-editing reaches the note and heads its page', async (t) => {
  const app = await ui(t);
  await openEditor(app);
  app.click('+ Add Icon'); await until(() => app.doc.querySelector('.fn-icon-picker-panel'));
  [...app.doc.querySelectorAll('.fn-icon-picker-grid button')].find((button) => button.textContent === '🗾').click();
  await until(() => app.note().icon === '🗾');
  app.doc.querySelector('.fn-note-browser .fn-finder-row[aria-current]').click();
  await until(() => app.doc.querySelector('.fn-note-hero')?.textContent === '🗾');
});

test('an editor opened while Fieldnotes is busy waits for it', async (t) => {
  const refusals = [{ error: 'Busy', status: 503 }];
  const app = await ui(t, { invoke: (sub, init) => init?.body?.action === 'join' ? refusals.pop() : undefined });
  await app.open(); await enterEditor(app); assert.equal(refusals.length, 0);
});

test('an editor closed before it has joined leaves only once the join is answered', async (t) => {
  let answer; const other = { id: KYOTO, title: 'Kyoto', content: 'Tea', tags: [], owner_id: 1, visibility: 'private', can_edit: true,
    version: 1, updated_at: '2026-09-20' };
  const app = await ui(t, { invoke: (sub, init) => sub.startsWith('/notes')
    ? { notes: [{ ...other, id: '11111111-1111-1111-1111-111111111111', title: 'Japan tips' }, other], has_more: false }
    : sub === `/note?id=${KYOTO}` ? other
    : init?.body?.action === 'join' && !answer ? new Promise((resolve) => { answer = resolve; }) : undefined });
  await app.open('Japan tips'); app.click('Edit'); await until(() => answer);
  app.doc.querySelector('.fn-reader-back').click(); await until(() => app.doc.querySelector('.fn-finder-card'));
  await new Promise((resolve) => setTimeout(resolve, 30)); assert.deepEqual(sessions(app), [['join']]);
  answer({ error: 'Down', status: 500 }); await left(app);
  // Edited again, it is a session of its own, which going on to another note ends with its last words stored.
  await app.open('Japan tips'); const { view } = await enterEditor(app);
  view.dispatch({ changes: { from: 0, insert: 'typed ' }, userEvent: 'input.type' });
  [...app.doc.querySelectorAll('.fn-note-browser .fn-finder-row')].find((row) => row.textContent.includes('Kyoto')).click();
  await until(() => app.doc.querySelector('.fn-layout-reader .fn-markdown')?.textContent.includes('Tea')); await left(app, 2);
  assert.match(app.note().content, /^typed /); assert.deepEqual(sessions(app)[1].slice(-2), ['sync', 'leave']);
});

test('a rejected collaboration update stops the session and offers to rejoin', async (t) => {
  const app = await ui(t, { collabError: { code: 403, message: 'Edit permission required.' } });
  await app.open();
  await until(() => app.doc.querySelector('[aria-label="Edit"]'));
  app.click('Edit');
  await until(() => app.doc.querySelector('.fn-collab-failure'));
  assert.match(app.doc.querySelector('.fn-collab-failure').textContent, /Edit permission required/);
  assert.ok([...app.doc.querySelectorAll('button')].some((button) => button.textContent === 'Rejoin'));
  // Closing the editor asks about what was refused while it is still on the page, and Cancel keeps it there.
  const refused = await editingToLeave(t, 'library', { confirm: 'manual' }); refused.state.down = 403; refused.type(' precious');
  const answer = async (label) => { await until(() => refused.doc.querySelector('.fn-presence:not([data-leaving]) .fn-confirm'));
    [...refused.doc.querySelectorAll('.fn-confirm button')].find((item) => item.textContent === label).click();
    await until(() => !refused.doc.querySelector('.fn-presence:not([data-leaving]) .fn-confirm')); };
  await until(() => refused.doc.querySelector('.fn-collab-failure')); refused.click('Close Editor'); await answer('Cancel');
  await settle(); assert.match(refused.doc.querySelector('.fn-collab-failure textarea').value, / precious$/);
  refused.click('Close Editor'); await answer('Discard'); await until(() => refused.doc.querySelector('.fn-detail-header h2'));
  assert.ok(!refused.doc.querySelector('.fn-presence:not([data-leaving]) .fn-confirm'), 'asked once');
  // A failure of TREK's own, which has no plugin to ask while a new version goes in, ends nothing: what is typed meanwhile is stored.
  const swapped = await editingToLeave(t, 'library');
  swapped.state.sent = Promise.reject({ code: 404 }); swapped.state.sent.catch(() => {});
  swapped.type(' meanwhile'); await until(() => synced(swapped)); await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(!swapped.doc.querySelector('.fn-collab-failure'));
  swapped.state.sent = null; swapped.window.dispatchEvent(new swapped.window.Event('blur'));
  await until(() => /meanwhile$/.test(swapped.note().content));
});

const KYOTO = '22222222-2222-4222-8222-222222222222';
// Every link leads to one note, whose text comes only with an embed.
const linkToKyoto = (title, content) => (reference, embed) => ({ reference, id: KYOTO, title, ...(embed ? { content } : {}) });

// Blocks as written, what the page and the editor both draw of each - the rows of its table and the text of its last cell, or nothing -
// and the text it stands under. The editor leaves an unclosed table as source, though the page gives it the rest of the note.
const ROWS = '<table>\n<tr><td>JR</td></tr>\n\n<tr><td>170</td></tr>\n</table>';
const indented = (indent, text) => text.replace(/^(?=.)/gm, indent);
const BLOCKS = {
  Markdown: ['| Line | Yen |\n|---|---|\n| JR | 170 |', [2, '170']],
  quoted: ['> | Line | Yen |\n> |---|---|\n> | JR | 170 |', [2, '170']],
  linked: [`| [[${KYOTO}|a]] | Yen |\n|---|---|\n| JR | 170 |`, [2, '170']],
  HTML: ['<table>\n<tr><td>JR</td><td>170</td></tr>\n</table>', [1, '170']],
  'blank-lined HTML': [ROWS, [2, '170']],
  'nested HTML': ['<table><tr><td><table><tr><td>JR</td></tr></table>\n\n</td><td>170</td></tr></table>', [2, '170']],
  'code-holding HTML': ['<table><tr><td>\n\n`</table>`\n\n</td><td>170</td></tr></table>', [1, '170']],
  'tag-quoting HTML': [ROWS.replace('>', ' title="</table>">'), [2, '170']],
  'wrapped HTML': [`<div>\n${ROWS}\n</div>`, [2, '170']],
  'HTML in a paragraph': [`<p>${ROWS}</p>`, [2, '170']],
  'quoted HTML': [ROWS.replace(/^/gm, '> '), [2, '170']],
  'moving HTML': [ROWS.replace('\n', '\n<div>\n\n</div>\n'), [2, '170']],
  'unclosed HTML': ['<table>\n<tr><td>170</td></tr>', null],
  'reopened HTML': ['<table>\n\n<table>\n\n<p>\n\n<tr><td>170</td></tr>', null],
  'textarea HTML': [`<textarea>\n\n${ROWS}\n\n</textarea>`, null],
  'video HTML': [`<video>\n\n${ROWS}\n\n</video>`, null],
  'list-escaping HTML': ['- <table>\n\n<tr><td>170</td></tr></table>', null],
  'to-do HTML': [`- [ ] ${indented('  ', ROWS).trim()}`, null],
  'run-on quoted Markdown': ['- Fares\n> <td>\n| Yen |\n|---|\n| 170 |\n\nMore', null],
  'HTML div': ['<div align="center">\n![[Kyoto]]\n170\n</div>', null],
  'listed Markdown': [indented('  ', '| Line | Yen |\n|---|---|\n| JR | 170 |'), [2, '170'], '- Fares\n\n'],
  'deeply listed Markdown': [indented('    ', '| Yen |\n|---|\n| 170 |'), [2, '170'], '- Fares\n  - Trains\n\n'],
  'listed HTML': [indented('  ', ROWS), [2, '170'], '- Fares\n\n'],
  'tab-listed HTML': [indented('\t', ROWS), [2, '170'], '- Fares\n\n'],
  'listed HTML in a quote': [indented('    ', ROWS).replace(/^/gm, '> '), [2, '170'], '> - Fares\n>   - Trains\n>\n'],
};
const tablesOf = (root) => [...root.querySelectorAll('table')].filter((table) => !table.parentElement.closest('table'));
for (const [kind, [source, drawn, above = 'Fares\n\n']] of Object.entries(BLOCKS)) {
  test(`the editor draws the tables the page reads: ${kind}`, async (t) => {
    const app = await ui(t, { note: { content: `${above}${source}\n\nEnd` }, references: linkToKyoto('Kyoto') });
    await app.open(); await until(() => app.doc.querySelector('.fn-markdown')?.textContent.includes('End'));
    if (drawn) await until(() => app.doc.querySelector('.fn-markdown td'));
    const read = tablesOf(app.doc.querySelector('.fn-markdown')).map((table) => table.outerHTML);
    const { content, caret } = await enterEditor(app);
    if (drawn) await until(() => content.querySelector('.fn-md-table'));
    const shown = tablesOf(content);
    assert.deepEqual(shown.map((table) => table.outerHTML), drawn ? read : []);
    assert.deepEqual(shown.map((table) => [table.querySelectorAll('tr').length, [...table.querySelectorAll('td')].at(-1).textContent]),
      drawn ? [drawn] : []);
    // Set in as far as its source, from the side its own list item reads from.
    const [, quote, indent] = /^((?:> )*)(\s*)/.exec(source); const table = content.querySelector('.fn-md-table');
    assert.equal(Boolean(table), Boolean(drawn));
    assert.equal(table?.querySelector('.fn-md-table-lead')?.textContent ?? '', drawn ? indent : '');
    assert.equal(table?.matches('.fn-md-quote') ?? false, Boolean(drawn && quote));
    assert.equal(table?.dir ?? '', drawn && (quote || indent) ? 'auto' : '');
    assert.equal(table?.querySelector('[hidden]')?.textContent ?? '', /.*- (.)/s.exec(above)?.[1] ?? '');
    caret(source.trim(), 3); await until(() => !content.querySelector('.fn-md-table'));
  });
}
for (const [kind, [source, drawn, above]] of Object.entries(BLOCKS)) {
  // Only what is written as one stretch.
  if (above || (!drawn && source.includes('\n\n'))) continue;
  test(`an edited block stays source through its next line: ${kind}`, async (t) => {
    const app = await ui(t, { note: { content: `Fares\n\n${source}\n\nEnd` } });
    const { content, view, caret } = await openEditor(app);
    const shown = () => content.querySelector('.fn-md-table');
    // The lines shown as one stretch of source.
    const html = kind.includes('HTML'); const written = source.split('\n').length;
    const boxed = () => {
      const lines = [...content.children].map((line) => line.matches(html ? '.fn-md-html' : '.fn-md-table-source'));
      return lines.slice(lines.indexOf(true), lines.lastIndexOf(true) + 1).every(Boolean) ? lines.filter(Boolean).length : 'broken up';
    };
    const press = (key, init) => content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true,
      ...init }));
    const type = (insert, userEvent) => view.dispatch({ ...view.state.replaceSelection(insert), userEvent });
    assert.equal(Boolean(shown()), Boolean(drawn), 'before the caret enters');
    assert.equal(boxed(), drawn ? 0 : written, 'before the caret enters');
    caret(source, source.length); await until(() => !shown()); assert.equal(boxed(), written, 'in the last row');
    assert.equal(content.querySelectorAll('.fn-md-codeblock-first').length, Number(html));
    assert.equal(content.querySelectorAll('.fn-md-html-tag').length > 0, html);
    for (const [step, act, added] of [['on the line under it', () => press('Enter'), 1],
      ['composing there', () => type('你', 'input.type.compose'), 1], ['typing on', () => type('|', 'input.type'), 1],
      ['under the new row', () => press('Enter'), 2]]) {
      act(); assert.equal(Boolean(shown()), false, step); assert.equal(boxed(), written + added, step);
    }
    press('Enter'); assert.equal(Boolean(shown()), Boolean(drawn), 'past the blank line');
    press('z', { ctrlKey: true }); assert.equal(view.state.doc.toString(), `Fares\n\n${source}\n\nEnd`);
    assert.equal(Boolean(shown()), false, 'undone, back in the last row');
    press('y', { ctrlKey: true }); assert.match(view.state.doc.toString(), /你\|/);
    caret('Fares'); assert.equal(Boolean(shown()), Boolean(drawn), 'after leaving');
    caret(source, 3); assert.equal(Boolean(shown()), false, 'back inside');
  });
}

test('live editor puts nothing active on the page', async (t) => {
  const app = await ui(t, { note: { content: '![map](https://evil.test/map.png)\n\n<table><tr><td>JR<img src="https://evil.test/pixel" '
    + 'onerror="window.pwned=1"><script>window.pwned=1</script></td></tr></table>\n\n<svg onload="window.pwned=1">' } });
  await app.open(); const entered = [];
  new app.window.MutationObserver((changes) => changes.forEach(({ addedNodes }) => addedNodes.forEach((node) => {
    const walker = app.doc.createTreeWalker(node, app.window.NodeFilter.SHOW_ALL);
    do if (walker.currentNode.nodeType === 8 || walker.currentNode.matches?.('script, svg[onload], [onerror], img[src^="https://"]')) {
      entered.push(walker.currentNode.nodeName);
    } while (walker.nextNode());
  }))).observe(app.doc.body, { childList: true, subtree: true });
  const { content, view } = await enterEditor(app);
  assert.equal(content.querySelector('.fn-md-image-pending')?.textContent, 'map');
  assert.equal(content.querySelector('.fn-md-table td').textContent, 'JR');
  view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\n<table><tr><td>170</td></tr></table>' } });
  await until(() => content.querySelectorAll('.fn-md-table').length === 2);
  assert.deepEqual(entered, []); assert.equal(app.window.pwned, undefined);
});

test('Markdown strips active content and keeps image requests behind resolved resources', async (t) => {
  const content = '# Heading\n\n**Safe**\n\n<script>window.pwned=1</script><iframe src="https://evil.test"></iframe>\n\n' +
    '<img src="https://evil.test/pixel" onerror="window.pwned=1">\n\n![photo](https://evil.test/photo.jpg)\n\n' +
    '[bad](javascript:alert(1))\n\n[good](https://example.com)';
  const app = await ui(t, { note: { content } }); await app.open();
  await until(() => app.doc.querySelector('.fn-markdown img'));
  const article = app.doc.querySelector('.fn-markdown');
  assert.equal(article.querySelectorAll('script,iframe,[onerror],[style]').length, 0);
  assert.equal(article.querySelectorAll('img[src^="https://"]').length, 0);
  assert.equal(article.querySelector('img')?.getAttribute('src').startsWith('data:image/'), true);
  assert.equal(article.querySelectorAll('a[href^="javascript:"]').length, 0); assert.equal(app.window.pwned, undefined);
  assert.equal(article.querySelector('strong').textContent, 'Safe');
  article.querySelector('a[href="https://example.com"]').click();
  assert.equal(app.calls.find((call) => call.external).external, 'https://example.com/');
});

test('a table cell keeps only its spans and alignment', async (t) => {
  const app = await ui(t, { note: { title: '周末去月亮图书馆借书', content: '## 周末去纸船镇赶集\n\n## 纸船镇 Check In和领取借书卡\n\n'
    + '<table><tr><td colspan="2" rowspan="3" align="center" style="color:red" onclick="window.pwned=1">JR</td></tr></table>\n\n'
    + '| 纸船之旅（スターダスト予約） |\n|--:|\n| 170 |\n| 2099-01-01 09:30 |\n| 09:30<br>10:30<br>11:30 |\n'
    + '| 每次活动两小时，在“**故事角**”画一只猫 |\n| 会飞的图书馆两日故事集(MOON月亮) |\n'
    + '| ムーンライブラリーの一日券（Moon Pass） |\n| Storytelling downstairs |\n| ![Castle](data:image/png;base64,AA==) |' },
  invoke: (sub) => sub.startsWith('/history') ? { current: { edited_at: '2026-09-21T08:00:00Z', editors: [] }, versions: [] }
    : undefined });
  await app.open(); await until(() => app.doc.querySelector('.fn-markdown td'));
  const cells = (root) => [...app.doc.querySelectorAll(`${root} td`)]
    .map((cell) => [...cell.attributes].map(({ name, value }) => `${name}=${value}`).sort());
  // Only a longer text may wrap, and only a picture asks for room; a date, or times on lines of their own, stay as they are.
  const long = ['align=right', 'class=fn-long'];
  const kept = [['align=center', 'colspan=2', 'rowspan=3'], ['align=right'], ['align=right'], ['align=right'],
    long, long, long, long, ['align=right', 'style=--fn-picture: 24px;']];
  // Where a line may end: between words, with a mark or a single letter staying beside its word. What is in braces keeps to one line.
  const lines = { h2: ['周末去|纸船镇|赶集', '纸船镇 {Check In}和|领取|借书卡'], th: ['纸船之旅|（{スターダスト}|予約）'],
    td: ['每次|活动两|小时，在|“故事角”画|一只猫', '会飞的|图书馆两日|故事集|({MOON}|月亮)',
      '{ムーンライブラリー}の|一日券|（{Moon Pass}）'] };
  const marked = (cell) => cell.innerHTML.replaceAll('<wbr>', '|')
    .replace(/<span class="fn-phrase">(.*?)<\/span>/g, '{$1}').replace(/<[^>]+>/g, '');
  Object.defineProperty(app.window.HTMLImageElement.prototype, 'naturalWidth', { get: () => 24 });
  // The page and the editor draw a table under the same class, so its styles are the same in both.
  const check = (root) => {
    app.doc.querySelector(`${root} td img`).dispatchEvent(new app.window.Event('load')); assert.deepEqual(cells(root), kept);
    for (const [tag, texts] of Object.entries(lines)) {
      const shown = [...app.doc.querySelectorAll(`${root} ${tag}`)].map((node) => marked(node));
      if (shown.length) assert.deepEqual(shown.filter((text) => text.includes('|')), texts, tag);
    }
  };
  check('.fn-markdown.fn-rendered');
  // The windows about a note mark its title as its page does.
  app.click('Version History'); await until(() => app.doc.querySelector('.fn-modal-header'));
  for (const title of ['.fn-detail-header h2', '.fn-modal-header h2 > span:last-child', '.fn-history-title']) {
    assert.equal(marked(app.doc.querySelector(title)), '周末去|月亮|图书馆|借书', title);
  }
  app.doc.querySelector('.fn-modal-close').click(); await until(() => !app.doc.querySelector('.fn-modal-header'));
  app.click('Edit'); await until(() => app.doc.querySelector('.fn-md-table'));
  check('.fn-md-table > .fn-rendered');
});

test('keyboard reaches only tables that scroll', async (t) => {
  const app = await ui(t, { note: { content: '| Day |\n|--|\n| 1 |\n\n| Day | Place |\n|--|--|\n| 1 | Castle |' } });
  // jsdom lays nothing out: the table of two columns stands for one wider than the page.
  Object.defineProperty(app.window.HTMLTableElement.prototype, 'scrollWidth', { get() { return this.rows[0].cells.length; } });
  await app.open(); await until(() => app.doc.querySelector('.fn-markdown td'));
  assert.deepEqual([...app.doc.querySelectorAll('.fn-markdown table')].map((table) => table.getAttribute('tabindex')), [null, '0']);
});

test('client resolves wikilinks and opens the referenced note without exposing its source URL', async (t) => {
  const app = await ui(t, {
    note: { content: 'Read [[Japan tips]] next.' },
    references: (reference) => ({ reference, id: '11111111-1111-1111-1111-111111111111', title: 'Japan tips' }),
  });
  await app.open(); await until(() => app.doc.querySelector('.fn-markdown a[href^="fieldnotes://note/"]'));
  assert.equal(app.doc.querySelector('.fn-markdown a').textContent, 'Japan tips');
  const read = () => app.calls.filter((call) => call.sub.startsWith('/note?')).length; const before = read();
  app.doc.querySelector('.fn-markdown a').click(); await until(() => read() > before);
});

test('an id link shows the note’s current title, and neither title nor id when the reader cannot open it', async (t) => {
  const gone = '33333333-3333-4333-8333-333333333333';
  const app = await ui(t, {
    note: { content: `Read [[${KYOTO}|Kyoto draft]] and [[${gone}|Secret plan]].` },
    references: (reference) => reference === KYOTO ? linkToKyoto('Kyoto in autumn')(reference) : undefined,
  });
  await app.open();
  await until(() => app.doc.querySelector('.fn-markdown a[href="#fieldnotes-unavailable"]'));
  const article = app.doc.querySelector('.fn-markdown');
  assert.equal(article.querySelector('a[href^="fieldnotes://note/"]').textContent, 'Kyoto in autumn');
  const locked = article.querySelector('a[href="#fieldnotes-unavailable"]');
  assert.equal(locked.textContent, 'Note you can’t open');
  assert.equal(locked.getAttribute('title'), 'You don’t have access to this note, or it was deleted.');
  assert.doesNotMatch(article.textContent, /Secret plan/); assert.doesNotMatch(article.textContent, new RegExp(gone));
  const calls = app.calls.length; locked.click();
  assert.equal(app.calls.slice(calls).some((call) => call.sub?.startsWith('/note?')), false);
});

test('linking a note some readers cannot open says who, and its owner can share it with them after confirming', async (t) => {
  const gap = { target: { id: KYOTO, title: 'Kyoto in autumn' }, can_share: true, public: false, hidden_trips: 1,
    people: [{ user: { id: 2, username: 'robin' }, grantable: true }, { user: { id: 4, username: 'mei' }, grantable: false }],
    trips: [{ id: 30, title: 'Taipei' }] };
  const app = await ui(t, { note: { content: 'Tokyo' }, invoke: (sub, init) => {
    if (sub.startsWith('/link-targets')) return { notes: [{ id: KYOTO, title: 'Kyoto in autumn', path: '', restricted: true }] };
    if (sub.startsWith('/link-access')) return { links: sub.includes(KYOTO) ? [gap] : [] };
    if (sub === '/link-grant') return { links: [] };
  } });
  const { content, view } = await openEditor(app);
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  type(' [['); type('Kyo');
  await until(() => app.doc.querySelector('.fn-editor-menu--link .fn-editor-menu-description')?.textContent
    === 'Some readers can’t open it');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => app.doc.querySelector('.fn-link-gap'));
  const notice = visible(app.doc.querySelector('.fn-link-gap').textContent);
  assert.match(notice, /Not everyone who reads this note can open “Kyoto in autumn”/);
  assert.match(notice, /Readers: robin and mei/); assert.match(notice, /Trips: Taipei/); assert.match(notice, /Other trips: 1/);
  assert.match(notice, /these readers need another way in: mei/);
  app.click('Let Them View…');
  await until(() => app.doc.querySelector('[role="dialog"][aria-labelledby="link-grant-title"]'));
  const dialog = app.doc.querySelector('[aria-labelledby="link-grant-title"]');
  assert.deepEqual([...dialog.querySelectorAll('.fn-grant-option')].map((row) => [row.querySelector('input').checked,
    row.children[1].textContent]), [[true, 'robin'], [true, 'Taipei']]);
  dialog.querySelectorAll('.fn-grant-option input')[1].click();
  app.click('Grant Access');
  await until(() => app.calls.some((call) => call.sub === '/link-grant'));
  assert.deepEqual(JSON.parse(JSON.stringify(app.calls.find((call) => call.sub === '/link-grant').body)),
    { note_id: '11111111-1111-1111-1111-111111111111', target_id: KYOTO, user_ids: [2], trip_ids: [] });
  await until(() => !app.doc.querySelector('.fn-link-gap') && !app.doc.querySelector('[aria-labelledby="link-grant-title"]'));
  await until(() => visible(app.doc.querySelector('[role="status"]').textContent) === 'Shared “Kyoto in autumn”.');
});

test('someone who does not own the linked note is told who can share it, with nothing to press', async (t) => {
  const gap = { target: { id: KYOTO, title: 'Kyoto in autumn' }, can_share: false, public: true, hidden_trips: 0, people: [], trips: [] };
  const app = await ui(t, { note: { content: `See [[${KYOTO}|Kyoto in autumn]]` }, references: linkToKyoto('Kyoto in autumn'),
    invoke: (sub) => sub.startsWith('/link-access') ? { links: [gap] } : undefined });
  await openEditor(app);
  await until(() => app.doc.querySelector('.fn-link-gap'));
  const notice = app.doc.querySelector('.fn-link-gap');
  assert.match(visible(notice.textContent), /This note is public; “Kyoto in autumn” is not\./);
  assert.match(visible(notice.textContent), /Only the owner of “Kyoto in autumn” can share it\./);
  assert.equal([...notice.querySelectorAll('button')].some((button) => button.textContent === 'Let Them View…'), false);
  notice.querySelector('[aria-label="Close"]').click();
  await until(() => !app.doc.querySelector('.fn-link-gap'));
});

test('typing [[ searches notes and links the chosen one by id, titled at once', async (t) => {
  const app = await ui(t, { note: { content: 'Tokyo' }, invoke: (sub) => sub.startsWith('/link-targets')
    ? { notes: [{ id: KYOTO, title: 'Kyoto [autumn]', icon: '🍁', path: 'Japan' }] } : undefined });
  const { content, view } = await openEditor(app);
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  type(' see '); type('['); type('[');
  await until(() => app.doc.querySelector('.fn-editor-menu--link .fn-editor-menu-title'));
  type('Kyo');
  await until(() => app.calls.some((call) => call.sub === '/link-targets?q=Kyo&exclude=11111111-1111-1111-1111-111111111111'));
  assert.equal(app.doc.querySelector('.fn-editor-menu--link .fn-editor-menu-description').textContent, 'Japan');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-editor-menu'));
  assert.equal(view.state.doc.toString(), `Tokyo see [[${KYOTO}|Kyoto autumn]]`);
  view.dispatch({ selection: { anchor: 0 } });
  await until(() => content.querySelector('.fn-md-wikilink')?.textContent === 'Kyoto [autumn]');
  assert.equal(content.querySelector('.fn-md-wikilink--missing'), null);
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(app.calls.some((call) => call.sub.startsWith('/reference')), false);
});

test('with no matching note, Enter closes the link menu and keeps the typed text', async (t) => {
  const app = await ui(t, { note: { content: 'Tokyo' }, invoke: (sub) => sub.startsWith('/link-targets') ? { notes: [] } : undefined });
  const { content, view } = await openEditor(app);
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  type(' [['); type('Nara');
  await until(() => app.doc.querySelector('.fn-editor-menu-empty')?.textContent === 'No matching notes');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await until(() => !app.doc.querySelector('.fn-editor-menu'));
  assert.equal(view.state.doc.toString().startsWith('Tokyo [[Nara'), true);
});

test('a note lists the notes that link to it and opens one from there', async (t) => {
  const app = await ui(t, { invoke: (sub) => sub.startsWith('/backlinks')
    ? { notes: [{ id: KYOTO, title: 'Kyoto in autumn', icon: '🍁', snippet: 'Buy an IC card first: Japan tips' }] } : undefined });
  await app.open(); await until(() => app.doc.querySelector('.fn-backlinks'));
  assert.ok(app.calls.some((call) => call.sub === '/backlinks?note_id=11111111-1111-1111-1111-111111111111'));
  assert.equal(app.doc.querySelector('.fn-backlinks-count').textContent, '1');
  assert.equal(app.doc.querySelector('.fn-backlink-snippet').textContent, 'Buy an IC card first: Japan tips');
  app.doc.querySelector('.fn-backlink').click();
  await until(() => app.calls.some((call) => call.sub === `/note?id=${KYOTO}`));
});

test('on a trip page links resolve and open through the trip, among its notes', async (t) => {
  const kyoto = { id: KYOTO, title: 'Kyoto in autumn', content: 'Maples', version: 1, updated_at: '2026-09-21', mode: 'live' };
  const app = await ui(t, { trip: true, note: { content: `Then [[${KYOTO}|Kyoto]].` }, references: linkToKyoto('Kyoto in autumn'),
    invoke: (sub, init) => {
    const body = init?.body || {};
    if (sub === '/trip' && body.action === 'comments') return [];
    if (sub === '/trip' && body.action === 'list') return { trip: { id: 10, title: 'Japan trip' },
      notes: [{ ...app_note(), mode: 'live' }, kyoto] };
  } });
  function app_note() { return { id: '11111111-1111-1111-1111-111111111111', title: 'Japan tips', content: `Then [[${KYOTO}|Kyoto]].`,
    version: 1, updated_at: '2026-09-21', owner_id: 1 }; }
  await app.open(); await until(() => app.doc.querySelector('.fn-markdown a[href^="fieldnotes://note/"]'));
  assert.equal(app.calls.some((call) => call.sub.startsWith('/reference')), false);
  app.doc.querySelector('.fn-markdown a').click();
  await until(() => app.doc.querySelector('.fn-detail-header h2')?.textContent === 'Kyoto in autumn');
});

test('client renders a resolved internal image resource without loading its source URL', async (t) => {
  const source = 'fieldnotes://asset/dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const app = await ui(t, {
    note: { content: `![station](${source})` },
    invoke: (sub) => sub === '/assets' ? { images: [{ source, data_url: 'data:image/png;base64,cG5n' }], rest: [] } : undefined,
  });
  await app.open();
  await until(() => app.doc.querySelector('.fn-markdown img[src^="data:image/png"]'));
  assert.equal(app.doc.querySelector('.fn-markdown img').getAttribute('alt'), 'station');
  assert.equal(app.doc.querySelector('.fn-markdown img').getAttribute('src'), 'data:image/png;base64,cG5n');
});

test('an image picked in the editor uploads in parts, lands at the caret and renders before any save', async (t) => {
  const source = 'fieldnotes://asset/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let refusals = 1; const app = await ui(t, { briefly: true, note: { content: 'Station exit' },
    invoke: (sub) => sub !== '/upload' ? undefined : refusals-- > 0 ? BUSY : { source } });
  const { content, caret } = await openEditor(app);
  caret('Station exit', 'Station exit'.length);
  const picker = app.doc.querySelector('.fn-image-picker');
  const gif = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64');
  Object.defineProperty(picker, 'files', { value: [new app.window.File([gif], 'exit A3.gif', { type: 'image/gif' })] });
  picker.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await until(() => content.querySelector('.fn-md-picture > img.fn-md-image[src^="data:image/gif"]'));
  const upload = app.calls.find((call) => call.sub === '/upload');
  assert.deepEqual({ part: upload.body.part, parts: upload.body.parts, data: upload.body.data },
    { part: 0, parts: 1, data: gif.toString('base64') });
  await until(() => app.note().content === `Station exit\n![exit A3](${source})\n`);
});

const PDF_URL = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64')}`;

test('a PDF reads in its own frame, and pdf.js loads only once a note shows one', async (t) => {
  const source = 'fieldnotes://asset/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const app = await ui(t, { note: { content: `Tickets\n\n![Hotel booking.pdf](${source})` },
    invoke: (sub) => sub === '/assets' ? { images: [{ source, data_url: PDF_URL }], rest: [] } : undefined });
  assert.equal(app.doc.querySelector('script[src="pdf.js"]'), null);
  await app.open();
  await until(() => app.doc.querySelector('.fn-markdown figure.fn-pdf'));
  assert.equal(app.doc.querySelector('.fn-markdown .fn-pdf-name').textContent, 'Hotel booking.pdf');
  assert.equal(app.doc.querySelector('.fn-markdown img'), null);
  assert.equal(app.doc.querySelectorAll('script[src="pdf.js"]').length, 1);
});

test('a picture swallows the one break right after it', async (t) => {
  const picture = 'fieldnotes://asset/dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const pdf = 'fieldnotes://asset/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const left = { [`![a](${picture})<br>text`]: 0, [`![a](${picture}) <br>text`]: 0, [`![a](${picture})  \ntext`]: 0,
    [`[![a](${picture})](https://e.test)<br>text`]: 0, [`![a](${pdf})<br>text`]: 0, [`![a](${picture})<br><br>text`]: 1,
    [`| ![a](${picture})<br>text |\n|---|`]: 0, [`![a](${picture})\n\n<br>\n\ntext`]: 1, [`![a](${picture})text<br>text`]: 1,
    'text<br>text': 1 };
  // Each in a callout of its own, which the page and the editor both draw.
  const callouts = Object.keys(left).map((source) => `> [!note] a\n${source.replace(/^/gm, '> ')}`);
  const app = await ui(t, { note: { content: ['Fares', ...callouts].join('\n\n') }, invoke: (sub) => sub === '/assets' ? { rest: [],
    images: [{ source: picture, data_url: 'data:image/png;base64,cG5n' }, { source: pdf, data_url: PDF_URL }] } : undefined });
  await app.open(); await until(() => app.doc.querySelector('.fn-markdown .fn-pdf'));
  const breaks = (drawn) => [...app.doc.querySelectorAll(drawn)].map((callout) => callout.querySelectorAll('br').length);
  assert.deepEqual(breaks('.fn-markdown > blockquote'), Object.values(left));
  const { content } = await enterEditor(app); await until(() => content.querySelector('.fn-md-callout .fn-pdf'));
  assert.deepEqual(breaks('.fn-md-callout'), Object.values(left));
});

const SITE = 'https://site.example.test/guide'; const VIDEO = 'https://youtu.be/dQw4w9WgXcQ';
const NOTE = 'http://xhslink.com/o/aB3cD4eF5gH?xsec_token=CBmade_up-1=&author_share=1';
const found = (preview) => (sub, init) => sub === '/previews'
  ? { previews: Object.fromEntries(init.body.urls.flatMap((url) => (preview ? [[url, preview]] : []))) } : undefined;
const BARE = [['https://xhslink.com/o/aB3cD4eF5gH', '，复制本条信息'], ['https://a.test/x?b=1', '）。'], ['https://a.test/a_(b)', '。然后'],
  ['https://zh.wikipedia.org/wiki/京都市', ' 很漂亮'], ['https://zh.wikipedia.org/wiki/京都市', '。'],
  ['https://zh.wikipedia.org/wiki/你好，李焕英', ''], ['https://a.test/x', '. End'], ['https://a.test/y', '（见图）']];
// Text as apps copy it, and the title to take from it: null for none, undefined for writing that only has an address in it.
// The wording is each app's own; the posts, people and ids are made up.
const SHARES = [
  ['纸船怎么折｜纸船镇的第一场比赛 https://xhslink.cn/o/hG5fE4dC3bA 复制后直接打开【小红书】，笔记就在那里等你。',
    '纸船怎么折｜纸船镇的第一场比赛'],
  ['12 【月亮图书馆有没有会飞的书架不懂就问有问必答 万能的小红书 - 小明 | 小红书 - 你的生活兴趣社区】 😆 AbCdEf1234GhIjK 😆 '
    + 'https://www.xiaohongshu.com/discovery/item/6500000000000000000000a1?source=webshare&xsec_token=ABmade_up=&xsec_source=pc_share',
  '月亮图书馆有没有会飞的书架不懂就问有问必答 万能的小红书 - 小明'],
  ['故事角的椅子会讲笑话 因为它们也爱听故事 https://xhslink.com/o/kL6mN7pQ8rS 把这段话复制下来，打开【小红书】查看。',
    '故事角的椅子会讲笑话 因为它们也爱听故事'],
  ['小明 发布了一篇小红书笔记，快来看吧！ 😆 纸船镇集市上的9个摊位 😆 http://xhslink.com/abc123，复制本条信息，'
    + '打开【小红书】App查看精彩内容！', '纸船镇集市上的9个摊位'],
  ['1.23 复制打开抖音，看看【小明的作品】纸船 2.0 折法更新 https://v.douyin.com/aBcDe_FgHiJ/ a@B.cD 01/02 '
    + '复制此链接，打开Dou音搜索，直接观看视频！', '纸船 2.0 折法更新'],
  ['4.56 复制打开抖音，看看【小红讲猫语的作品】猫语常用词【喵】的用法，你知道吗？ # 猫语 # ... '
    + 'https://v.douyin.com/kLmNoPqRsTu/ e@F.gH IjK:/ :3pm 03/04', '猫语常用词【喵】的用法，你知道吗？ # 猫语'],
  ['#在抖音，记录美好生活#纸船镇的集市开张了 慢慢逛 每个摊位都有一只纸船  船上装满故事 都来听听吧！ '
    + 'https://v.douyin.com/AbCdEf/ 复制此链接，打开【抖音短视频】，直接观看视频！',
  '纸船镇的集市开张了 慢慢逛 每个摊位都有一只纸船 船上装满故事 都来听听吧！'],
  ['【【攻略】半小时学会折纸船-哔哩哔哩】 https://b23.tv/AbCdEf', '【攻略】半小时学会折纸船'],
  ['【《纸船镇》EP - 月亮图书馆】 https://www.bilibili.com/video/BV1Ab411c7De/?share_source=copy_web', '《纸船镇》EP - 月亮图书馆'],
  ['Check out this paper boat race! #craft https://vt.tiktok.com/ZSF123456/ This post is shared via TikTok Lite.',
    'Check out this paper boat race! #craft'],
  ['Check this out! https://vm.tiktok.com/ZM1/', 'Check this out!'],
  // Nothing worth a title, and Markdown in one.
  ['https://vm.tiktok.com/ZM1/ This post is shared via TikTok Lite.', null], ['👉 https://xhslink.com/o/1，复制本条信息', null],
  [`[Kyoto] *a_b* \`c\` ~~d~~ <e> | #纸船 ${SITE}`, '[Kyoto] *a_b* `c` ~~d~~ <e> | #纸船'],
  // Writing, lists, several lines or addresses, a written link and code are pasted as they are.
  [`昨天看了 ${SITE} 这个视频，周末想去`], [`先去故事角。再去集市，地图在 ${SITE}`], [`路线见（${SITE}）`],
  [`We went last week. The route is at ${SITE}`], [`今天的路线在 ${SITE}。`], [`${'从图书馆一路走到纸船码头，'.repeat(8)}路线在 ${SITE}`],
  [`- 纸船 ${SITE}`], [`纸船\n${SITE}`], [`纸船 ${SITE} ${VIDEO}`], [`纸船 [路线](${SITE})`], [`纸船 \`${SITE}\``],
];
const PREVIEW = { title: 'Fetched title', description: 'About it', image: 'data:image/png;base64,iVBORw0KGgo=', icon: null };

test('mentions, bookmarks and videos look the same read and edited; other links stay links', async (t) => {
  const lines = [`See [Guide](${SITE} "mention") first.`, `[Guide](${SITE} "bookmark")`, `[Walk](${VIDEO} "embed")`,
    `Before\n[Shop](${SITE} "embed")  \nAfter`, `[${SITE}](${SITE} "bookmark")`, `- [Listed](${SITE} "bookmark")`,
    `[Old](${SITE} "my title")`,
    `[Plain](${SITE})`, SITE, `[Kyoto](${NOTE} "bookmark")`,
    // Every line of its own holds a card, and so does a list item with nothing else in it.
    `[One](${SITE} "bookmark")\n[site.example.test/guide](${SITE} "bookmark")`,
    `See [Told](${SITE} "bookmark")`, `> [Quoted](${SITE} "bookmark")`,
    `* Item [Listed too](${SITE} "bookmark")`, `1. [Parent](${SITE} "bookmark")\n   - [Child](${SITE} "bookmark")`,
    `- [ ] [Task](${SITE} "bookmark")`,
    // Chinese punctuation right after an address is not in it, unless its path is Chinese as well.
    ...BARE.map(([address, after]) => `看${address}${after}`)];
  const app = await ui(t, { note: { content: lines.join('\n\n') }, invoke: found(PREVIEW) });
  await app.open();
  await until(() => app.doc.querySelector('.fn-link-card--cover'));
  const looks = (root) => [...root.querySelectorAll('.fn-link-mention, .fn-link-card')].map((link) => [link.className,
    (link.querySelector('a') ?? link).getAttribute('aria-label'), link.textContent, link.querySelectorAll('.fn-link-cover svg').length]);
  const read = looks(app.doc.querySelector('.fn-markdown'));
  const says = (title) => `${title}, site.example.test, Opens in a new tab`;
  const mention = (title) => ['fn-link-mention', says(title), title, 0];
  const card = (title) => ['fn-trek fn-link-card fn-link-card--cover', says(title), `${title}site.example.test · About it`, 0];
  assert.deepEqual(read, [['fn-link-mention', 'Guide, site.example.test, Opens in a new tab', 'Guide', 0],
    ['fn-trek fn-link-card fn-link-card--cover', 'Guide, site.example.test, Opens in a new tab', 'Guidesite.example.test · About it', 0],
    ['fn-trek fn-link-card fn-link-card--cover', 'Walk, YouTube, Opens in a new tab', 'WalkYouTube', 1],
    ['fn-trek fn-link-card fn-link-card--cover', 'Shop, site.example.test, Opens in a new tab', 'Shopsite.example.test · About it', 0],
    ['fn-trek fn-link-card fn-link-card--cover', 'Fetched title, site.example.test, Opens in a new tab',
      'Fetched titlesite.example.test · About it', 0],
    card('Listed'),
    ['fn-trek fn-link-card fn-link-card--cover', 'Kyoto, Xiaohongshu, Opens in a new tab', 'KyotoXiaohongshu · About it', 0],
    card('One'), card('Fetched title'), mention('Told'), mention('Quoted'), mention('Listed too'),
    mention('Parent'), card('Child'), card('Task')]);
  const plain = [...app.doc.querySelectorAll('.fn-markdown a:not([class^="fn-link"], .fn-trek-main)')];
  assert.deepEqual(plain.map((link) => [link.textContent, link.children.length]), [['Old', 0], ['Plain', 0], [SITE, 0],
    ...BARE.map(([address]) => [address, 0])]);
  assert.deepEqual(plain.slice(3).map((link) => link.href), BARE.map(([address]) => new URL(address).href));
  assert.equal(app.doc.querySelector('.fn-markdown iframe'), null);
  assert.equal(app.doc.querySelectorAll('.fn-markdown br').length, 0, 'a card leaves no empty line after it');
  // Reading asks only for what is kept.
  assert.equal(app.calls.filter((call) => call.sub === '/previews').some((call) => call.body.fetch), false);
  app.doc.querySelector(`.fn-markdown a[href="${VIDEO}"]`).click();
  await until(() => app.calls.some((call) => call.external === VIDEO));

  const { content, view, caret } = await enterEditor(app); caret('See');
  await until(() => content.querySelectorAll('.fn-link-card').length === 10);
  assert.deepEqual(looks(content), read);
  // The caret shows the source in place of the look, and leaving it brings the look back, the text untouched.
  for (const [line, text] of [[lines[1], '"bookmark"'], [lines[0], '"mention"'], [lines[2], '"embed"']]) {
    caret(line, line.indexOf('](')); await until(() => content.textContent.includes(text));
    assert.equal(looks(content).length, read.length - 1, text);
    caret(lines[7]); await until(() => looks(content).length === read.length);
  }
  assert.equal(view.state.doc.toString(), lines.join('\n\n'));
});

test('a pasted address stays a link until its menu gives it another look, undone in one step', async (t) => {
  const pasting = async (preview, content = 'Notes') => {
    const app = await ui(t, { note: { content }, invoke: typeof preview === 'function' ? preview : found(preview) });
    const editor = await openEditor(app); const { view } = editor;
    view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
    const put = (text, userEvent) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
      selection: { anchor: view.state.selection.main.head + text.length }, userEvent });
    const key = (name, init) => editor.content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: name, bubbles: true,
      cancelable: true, ...init }));
    const menu = () => [...app.doc.querySelectorAll('.fn-editor-menu-item')];
    const pick = (label) => menu().find((item) => item.querySelector('.fn-editor-menu-title').textContent === label).click();
    const paste = async (url) => { put(url, 'input.paste'); await until(() => menu().length); };
    return { ...app, ...editor, put, key, menu, pick, paste, text: () => view.state.doc.toString() };
  };
  const app = await pasting(PREVIEW); app.put('\n', 'input.type'); await app.paste(SITE);
  const titles = () => app.menu().map((item) => item.querySelector('.fn-editor-menu-title').textContent);
  assert.deepEqual(titles(), ['Link', 'Mention', 'Bookmark']);
  assert.equal(app.doc.querySelector('.fn-editor-menu .is-active'), null);
  const says = (at) => at.doc.querySelector('.fn-editor-menu-footer').textContent;
  const footer = '↓ to choose · keep typing to leave it as pasted';
  assert.equal(says(app), footer);
  assert.equal(app.text(), `Notes\n${SITE}`); assert.equal(app.calls.some((call) => call.body?.fetch), false);
  // Writing on, breaking the line and Esc each leave the link and close the menu.
  for (const [go, after] of [[() => app.put(' x', 'input.type'), ' x'], [() => app.key('Enter'), '\n'], [() => app.key('Escape'), '']]) {
    go(); await until(() => !app.menu().length);
    assert.equal(app.text(), `Notes\n${SITE}${after}`);
    app.view.dispatch({ changes: { from: 6, to: app.view.state.doc.length }, selection: { anchor: 6 } }); await app.paste(SITE);
  }
  app.pick('Bookmark'); await until(() => /bookmark/.test(app.text()));
  assert.equal(app.text(), `Notes\n[Fetched title](${SITE} "bookmark")\n`);
  assert.deepEqual({ ...app.calls.find((call) => call.body?.fetch).body, urls: null }, { note_id: app.note().id, urls: null, fetch: true });
  await until(() => app.content.querySelector('.fn-link-card'));
  app.key('z', { ctrlKey: true }); await until(() => app.text() === `Notes\n${SITE}`);
  // A title that comes back after its address was edited leaves what was typed alone.
  let answer; const edited = await pasting((sub, init) => init?.body?.fetch
    ? new Promise((resolve) => { answer = () => resolve(found(PREVIEW)(sub, init)); }) : undefined, 'See ');
  await edited.paste(SITE); edited.pick('Mention'); await until(() => answer);
  edited.view.dispatch({ changes: { from: edited.text().indexOf(SITE) + 10, insert: 'EDITED' } }); const typed = edited.text();
  answer(); await settle(); assert.equal(edited.text(), typed);

  const video = await pasting(null, ''); await video.paste(VIDEO);
  assert.deepEqual(video.menu().map((item) => item.querySelector('.fn-editor-menu-title').textContent),
    ['Link', 'Mention', 'Bookmark', 'Video']);
  // No title came back: a card shows at once under its site's name, and in a sentence the address stands in, selected to type over.
  video.pick('Video'); await until(() => video.content.querySelector('.fn-link-card'));
  assert.equal(video.text(), `[youtu.be/dQw4w9WgXcQ](${VIDEO} "embed")\n`);
  assert.equal(video.content.querySelector('.fn-link-card').textContent, 'YouTubeyoutu.be/dQw4w9WgXcQ');
  const named = await pasting(null, 'See '); await named.paste(VIDEO); named.pick('Mention');
  await until(() => /mention/.test(named.text()));
  const { from, to } = named.view.state.selection.main; assert.equal(named.view.state.sliceDoc(from, to), 'youtu.be/dQw4w9WgXcQ');
  await until(() => /No title came back/.test(named.doc.body.textContent));

  // A Xiaohongshu note may be a card but no video, and its address stays exactly as shared.
  const post = await pasting(null, ''); await post.paste(NOTE);
  assert.deepEqual(post.menu().map((item) => item.querySelector('.fn-editor-menu-title').textContent), ['Link', 'Mention', 'Bookmark']);
  post.pick('Bookmark'); await until(() => post.text() === `[xhslink.com/o/aB3cD4eF5gH](${NOTE} "bookmark")\n`);

  // What an app shares may give way to a card as a whole; Esc and writing on leave it, and one Undo brings it back.
  const shared = await pasting(null, ''); const { view } = shared; const pure = (text) => /https?:\S+?(?=，|\s|$)/.exec(text)[0];
  const clear = () => view.dispatch({ changes: { from: 0, to: view.state.doc.length }, selection: { anchor: 0 } });
  const escaped = (title) => title.replace(/[[\]*_`<>~|]/g, '\\$&');
  for (const [text, title] of SHARES) {
    clear(); shared.put(text, 'input.paste');
    if (title === undefined) {
      await new Promise((done) => setTimeout(done, 30)); assert.equal(shared.menu().length, 0, text); continue;
    }
    await until(() => shared.menu().length); assert.equal(shared.doc.querySelector('.fn-editor-menu kbd'), null);
    assert.equal(says(shared), footer);
    shared.key('Escape'); await until(() => !shared.menu().length); assert.equal(shared.text(), text);
    for (const [look, style] of [['Link', ''], ['Mention', ' "mention"'], ['Bookmark', ' "bookmark"']]) {
      clear(); await shared.paste(text); shared.pick(look); const url = pure(text);
      const label = title ? escaped(title) : style && `${new URL(url).host}${new URL(url).pathname}`;
      const written = label ? `[${label}](${url}${style})` : url;
      await until(() => shared.text().trim() === written || shared.text() !== text);
      assert.equal(shared.text().trim(), written, text);
      shared.key('z', { ctrlKey: true }); await until(() => shared.text() === text);
    }
  }
  for (const around of ['```\n', '<div>\n']) {
    clear(); shared.put(around, 'input.type'); shared.put(SHARES[0][0], 'input.paste');
    await new Promise((done) => setTimeout(done, 30)); assert.equal(shared.menu().length, 0, around);
  }
  // The editor ends an address where the reading view does.
  for (const [address, after] of BARE) {
    clear(); shared.put(after, 'input.type'); view.dispatch({ selection: { anchor: 0 } }); await shared.paste(address);
    shared.pick('Mention'); const url = new URL(address).href.replace('(', '%28').replace(')', '%29');
    await until(() => shared.text().endsWith(`](${url} "mention")${after}`));
  }
  // The page's own title comes first, and what stood before the paste stays.
  const both = await pasting(PREVIEW, 'See '); await both.paste(SHARES[0][0]); both.pick('Mention');
  await until(() => both.text() === `See [Fetched title](${pure(SHARES[0][0])} "mention")`);

  // Text around the address keeps a mention in its line; a look written first takes the address pasted into it.
  const inline = await pasting(PREVIEW, 'See '); await inline.paste(SITE); inline.pick('Mention');
  await until(() => inline.text() === `See [Fetched title](${SITE} "mention")`);
  const first = await pasting(PREVIEW, ''); first.put('/', 'input.type'); await until(() => first.menu().length);
  first.pick('Web Bookmark'); await until(() => first.text() === '[]( "bookmark")');
  first.put(SITE, 'input.paste'); await until(() => first.text().startsWith(`[Fetched title](${SITE} "bookmark")`));

  // Both menus turn an address already written into the look chosen, wherever the caret is on its line.
  const every = await pasting(PREVIEW, ''); const short = `${new URL(SITE).host}${new URL(SITE).pathname}`;
  const start = (content, at = content.length) => every.view.dispatch({
    changes: { from: 0, to: every.view.state.doc.length, insert: content }, selection: { anchor: at } });
  const slash = async () => { every.put(' ', 'input.type'); every.put('/', 'input.type'); await until(() => every.menu().length); };
  const context = async () => {
    every.view.posAtCoords = () => every.view.state.selection.main.head;
    every.content.dispatchEvent(new every.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    await until(() => every.menu().length);
  };
  const made = (title = 'Fetched title', look = 'bookmark') => `[${title}](${SITE} "${look}")`;
  for (const [content, menu, label, written, cards] of [
    [`<${SITE}>`, slash, 'Web Bookmark', made(), 1], [SITE, context, 'Web Bookmark', made(), 1],
    [`<${SITE}>`, context, 'Bookmark', made(), 1],
    [`Before\n${SITE}`, slash, 'Web Bookmark', `Before\n${made()}`, 1], [SITE, slash, 'Web Mention', made(undefined, 'mention'), 0],
    [`- <${SITE}>`, context, 'Bookmark', `- ${made()}`, 1], [`- [ ] <${SITE}>`, slash, 'Web Bookmark', `- [ ] ${made()}`, 1],
    [`[Mine](${SITE})`, slash, 'Web Bookmark', made('Mine'), 1], [`[${short}](${SITE} "mention")`, context, 'Bookmark', made(), 1],
    // An address typed over the look's name, where a title belongs, is still the address.
    [`[Mine]( "${SITE}")`, context, 'Bookmark', made('Mine'), 1],
    // Where no card fits, a new one starts below in the note's own text.
    [`- At ${SITE}`, slash, 'Web Bookmark', `- At ${SITE} \n\n[]( "bookmark")`, 0],
    [`> ${SITE}`, slash, 'Web Bookmark', `> ${SITE} \n\n[]( "bookmark")`, 0],
    ['- ', slash, 'Web Bookmark', '-  []( "bookmark")', 0], ['Kyoto', slash, 'Web Bookmark', 'Kyoto \n[]( "bookmark")', 0]]) {
    start(content); await menu(); every.pick(label);
    await until(() => every.text().trimEnd() === written || every.text().includes('Fetched'));
    assert.equal(every.text().trimEnd(), written, `${content} ${label}`);
    assert.equal(every.content.querySelectorAll('.fn-link-card').length, cards, `${content} ${label}`);
  }
  for (const content of [`> ${SITE}`, `# ${SITE}`, `- At ${SITE}`]) {
    start(content); await context();
    const full = every.menu().find((item) => item.textContent === 'Bookmark (needs its own line)');
    assert.equal(full?.disabled, true, content);
  }
  // A look still waiting for its address says so, goes in one Backspace, and takes the address pasted on either side of it or over it.
  const blank = '[]( "bookmark")';
  for (const [anchor, head] of [[0, 0], [blank.length, blank.length], [0, blank.length], [4, 4], [5, 13]]) {
    start(blank); every.view.dispatch({ selection: { anchor, head } });
    assert.equal(every.content.textContent, 'Paste an address; it shows as a card');
    every.view.dispatch(every.view.state.replaceSelection(SITE), { userEvent: 'input.paste' });
    await until(() => every.text().trimEnd() === made()); assert.equal(every.content.querySelectorAll('.fn-link-card').length, 1);
  }
  start(blank); every.key('Backspace'); assert.equal(every.text(), '');
  start(blank); every.put('h', 'input.type'); assert.equal(every.text(), '[](h "bookmark")');
});

test('a long run of marks beside an address is read at once', async (t) => {
  const from = performance.now(); const app = await ui(t, { note: { content: `https://a.test/中${'，'.repeat(60000)}x` } });
  await app.open(); await until(() => app.doc.querySelector('.fn-markdown a'));
  const { content, view } = await enterEditor(app); assert.ok(content);
  const line = `Kyoto${'-'.repeat(60000)}x ${SITE}`;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: line }, userEvent: 'input.paste' });
  await new Promise((done) => setTimeout(done, 30)); assert.equal(app.doc.querySelector('.fn-editor-menu'), null);
  assert.ok(performance.now() - from < 3000);
});

test('a PDF picked from the slash menu uploads as it is and shows in the editor', async (t) => {
  const source = 'fieldnotes://asset/cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const app = await ui(t, { note: { content: 'Bookings' }, invoke: (sub) => sub === '/upload' ? { source } : undefined });
  const { content, view } = await openEditor(app);
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  const picker = app.doc.querySelector('.fn-image-picker'); let asked = '';
  picker.click = () => { asked = picker.accept; };
  type('\n'); type('/'); await until(() => app.doc.querySelector('.fn-editor-menu')); type('pdf');
  await until(() => app.doc.querySelector('.fn-editor-menu .is-active .fn-editor-menu-title')?.textContent === 'PDF');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(asked, 'application/pdf');
  const bytes = Buffer.from('%PDF-1.4\n%%EOF\n');
  Object.defineProperty(picker, 'files', { value: [new app.window.File([bytes], 'Hotel booking.pdf', { type: 'application/pdf' })] });
  picker.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await until(() => content.querySelector('.fn-md-picture > figure.fn-md-pdf'));
  assert.equal(app.calls.find((call) => call.sub === '/upload').body.data, bytes.toString('base64'));
  await until(() => app.note().content === `Bookings\n![Hotel booking.pdf](${source})\n`);
});

// Every way to another page of TREK from a note being edited, on a trip's snapshot or in the library.
const PLAN = '/trips/10?tab=plan&place=501'; const INARI = { ref: 'place/501', kind: 'place', name: 'Fushimi Inari', link: PLAN };
const LINKED = `[Plan](fieldnotes://trek${PLAN})\n\nEnd`;
const modClick = (app, node) => node.dispatchEvent(new app.window.MouseEvent('mousedown', { bubbles: true, cancelable: true,
  ctrlKey: true }));
// jsdom has no layout, so the editor is told which character the pointer is on.
function followLink(app) {
  const view = app.doc.querySelector('#content-editor').liveEditorView;
  view.posAtCoords = () => view.state.doc.toString().indexOf('Plan') + 1;
  modClick(app, view.contentDOM);
}
const commanded = (name) => async (app) => {
  app.doc.body.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
  await until(() => app.doc.querySelector('.fn-palette-list'));
  [...app.doc.querySelectorAll('.fn-palette-list [role="option"]')].find((item) => item.textContent.includes(name)).click();
};
const JUMPS = [['trip', 'a trip item’s card', PLAN, (app) => {
  const card = app.doc.querySelector('.cm-content .fn-trek-main'); modClick(app, card);
  // The browser must not open the address as well.
  assert.equal(card.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })), false);
}],
  ['trip', 'a link', PLAN, followLink], ['trip', 'Add from Library', '/plugins/fieldnotes', commanded('Add from Library')],
  ['trip', 'New Note for This Trip', '/plugins/fieldnotes', commanded('New Note for This Trip')],
  ['library', 'a link', PLAN, followLink]];
async function editingToLeave(t, where, options = {}) {
  const state = { down: 0, sent: null };
  const sync = () => state.sent ?? (state.down ? { error: 'Down', status: state.down } : undefined);
  const app = where === 'trip' ? await tripUi(t, { mode: 'snapshot', content: `IC card\n\n![[trek:place/501|Fushimi Inari]]\n\n${LINKED}` },
    { objects: () => ({ objects: [INARI] }), collab: (body) => body.op === 'sync' ? sync() : undefined }, options)
    : await ui(t, { ...options, note: { content: LINKED }, invoke: (sub, init) => init?.body?.action === 'sync' ? sync() : undefined });
  if (where === 'trip') button(app, 'Edit Snapshot').click(); else { await app.open(); app.click('Edit'); }
  await until(() => app.doc.querySelector(where === 'trip' ? '.cm-content .fn-trek-main' : '.cm-content'));
  const view = app.doc.querySelector('#content-editor').liveEditorView;
  const type = (text) => view.dispatch({ changes: { from: view.state.doc.length, insert: text },
    selection: { anchor: view.state.doc.length + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  return { ...app, view, type, state, jumps: () => app.calls.filter((call) => call.navigate) };
}

test('every jump to another page of TREK waits until the last words typed are stored', async (t) => {
  for (const [where, name, to, go] of JUMPS) {
    const app = await editingToLeave(t, where); app.type(' last words'); await go(app);
    await until(() => app.jumps().length);
    assert.equal(app.jumps()[0].navigate, to, `${where}: ${name}`);
    assert.match(app.jumps()[0].stored, /End last words$/, `${where}: ${name}`);
    // TREK takes the page away with the jump, so the others are told before it.
    const [asked] = sessions(app, app.calls.slice(0, app.calls.indexOf(app.jumps()[0])));
    assert.deepEqual(asked.slice(-2), ['sync', 'leave'], `${where}: ${name}`);
  }
});

test('typing during a save is stored too when the note closes', async (t) => {
  const app = await editingToLeave(t, 'library'); let arrive;
  app.state.sent = new Promise((resolve) => { arrive = resolve; }); app.type(' first'); await until(() => synced(app));
  app.type(' last'); app.changeContext({ tripId: '10' });
  await until(() => !app.doc.querySelector('.cm-content')); app.state.sent = null; arrive();
  await until(() => /End first last$/.test(app.note().content)); await left(app);
  // Going back to the library, whatever is typed until the editor closes.
  const back = await editingToLeave(t, 'library'); back.type(' first'); back.doc.querySelector('.fn-reader-back').click();
  const typing = back.window.setInterval(() => { if (back.view.dom.isConnected) back.type('.'); }, 0);
  await until(() => !back.doc.querySelector('.cm-content')); back.window.clearInterval(typing);
  const typed = back.view.state.doc.toString(); assert.match(typed, /first\.+$/); await until(() => back.note().content === typed);
  await left(back);
  // A new note's first save takes along what is typed, or put in by an upload, before its answer.
  for (const route of ['/save', '/trip-note']) {
    let answer; const app = await ui(t, { invoke: (sub, init) => sub === '/trip-intent' && route === '/trip-note' ? toTrip(10)(sub)
      : sub !== route || answer ? undefined
        : new Promise((resolve) => { answer = () => resolve({ ...app.note(), ...init.body, id: init.body.new_id }); }) });
    if (route === '/save') await app.newNote(); else await until(() => app.doc.querySelector('.fn-trip-create-context'));
    app.input('#title', 'Fresh'); app.input('#content', 'first');
    app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => answer); const { liveEditorView: view } = app.doc.querySelector('#content-editor');
    view.dispatch({ changes: { from: view.state.doc.length, insert: ' last' }, userEvent: 'input.type' }); answer();
    await until(() => route === '/save' ? !app.doc.querySelector('.cm-content') : app.calls.some((call) => call.navigate));
    const sent = app.calls.filter((call) => call.sub === route).map(({ body }) => body);
    assert.deepEqual(sent.map((body) => body.content), ['first', 'first last']); assert.equal(sent[0].new_id, sent[1].new_id);
  }
  // What could not be stored is asked about once, and is not called saved.
  const down = await editingToLeave(t, 'library', { briefly: true }); down.state.down = 503; down.type(' lost');
  down.doc.querySelector('.fn-reader-back').click(); await until(() => !down.doc.querySelector('.cm-content'));
  assert.equal(down.confirmations.length, 1); assert.doesNotMatch(down.doc.querySelector('.fn-toast').textContent, /saved/);
  await left(down);
});

test('typing is stored once the pointer, the focus or the reader leaves the page', async (t) => {
  const app = await editingToLeave(t, 'library'); const { document } = app.window; let visible = 'visible';
  Object.defineProperty(document, 'visibilityState', { get: () => visible });
  for (const [words, leave] of [[' pointer', () => document.documentElement.dispatchEvent(new app.window.Event('mouseleave'))],
    [' focus', () => app.window.dispatchEvent(new app.window.Event('blur'))],
    [' reader', () => { visible = 'hidden'; document.dispatchEvent(new app.window.Event('visibilitychange')); }]]) {
    const before = synced(app); app.type(words); leave();
    // Not a moment later, as the page may be gone by then.
    assert.equal(synced(app), before + 1, words); await until(() => app.note().content.endsWith(words));
  }
});

test('a jump waits while the note cannot be stored, unless its writer discards the changes', async (t) => {
  for (const [down, confirm] of [[503, false], [403, false], ['no answer', false], [503, true]]) {
    const app = await editingToLeave(t, 'library', { confirm, briefly: down === 503 }); app.state.down = down;
    if (down === 'no answer') {
      const { setTimeout: real } = app.window; app.window.setTimeout = (run, ms) => real(run, ms === 30000 ? 50 : ms);
      app.state.sent = new Promise(() => {});
    }
    app.type(' last words'); followLink(app);
    await until(() => app.confirmations.length);
    assert.match(app.confirmations[0].message, /could not be saved. Leave without them/);
    if (confirm) { await until(() => app.jumps().length); continue; }
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(app.jumps(), []); assert.match(app.view.state.doc.toString(), /End last words$/);
    if (down === 403) continue;
    app.state.down = 0; app.state.sent = null; followLink(app); await until(() => app.jumps().length);
    assert.match(app.jumps()[0].stored, /End last words$/);
  }
  // A busy spell is called that, not a lost connection; a short one is waited out without asking anything.
  const slow = await editingToLeave(t, 'library'); slow.state.down = 503; slow.type(' x');
  await until(() => slow.doc.querySelector('.fn-toast[data-show]')?.textContent === 'Fieldnotes is busy — retrying…');
  const brief = await editingToLeave(t, 'library', { briefly: true }); let refusals = 2;
  Object.defineProperty(brief.state, 'down', { get: () => (refusals-- > 0 ? 503 : 0) });
  brief.type(' in time'); followLink(brief); await until(() => brief.jumps().length);
  assert.match(brief.jumps()[0].stored, /End in time$/); assert.deepEqual(brief.confirmations, []);
  // A new note is offered its first save; without it, or when that fails, it stays.
  for (const [confirm, title, jumps] of [[true, 'Fresh', 1], [false, 'Fresh', 0], [true, 'Refused', 0]]) {
    const app = await ui(t, { confirm, invoke: (sub, init) => sub === '/save' && init.body.title === 'Refused'
      ? { error: 'Refused', status: 400 } : undefined });
    await app.newNote(); app.input('#title', title);
    const view = app.doc.querySelector('#content-editor').liveEditorView;
    view.dispatch({ changes: { from: 0, insert: LINKED }, userEvent: 'input.type' });
    followLink(app); await until(() => app.confirmations.length);
    assert.match(app.confirmations[0].message, /Save this new note before leaving/);
    const saves = () => app.calls.filter((call) => call.sub === '/save').length; await until(() => saves() === (confirm ? 1 : 0));
    await (jumps ? until(() => app.calls.some((call) => call.navigate === PLAN)) : new Promise((resolve) => setTimeout(resolve, 40)));
    assert.deepEqual([app.calls.filter((call) => call.navigate).length, saves()], [jumps, confirm ? 1 : 0]);
    if (!jumps) assert.match(view.state.doc.toString(), /End$/);
  }
});

test('coming back reopens the note at its place, and TREK keeps no saved text', async (t) => {
  const session = new Map(); const visit = (options = {}) => ui(t, { session, ...options });
  const first = await visit(); await first.open(); await until(() => first.doc.querySelector('.fn-markdown h1'));
  Object.defineProperty(first.window, 'scrollY', { value: 640.4 }); first.window.dispatchEvent(new first.window.Event('scroll'));
  await until(() => JSON.parse(session.get('1 plugin place:private') || '{}').y === 640);
  assert.deepEqual(Object.keys(JSON.parse(session.get('1 plugin place:private'))), ['folder', 'preview', 'note', 'y', 'at']);
  first.click('Edit'); await until(() => first.doc.querySelector('.cm-content'));
  first.doc.querySelector('#content-editor').liveEditorView.dispatch({ changes: { from: 0, insert: 'typed ' }, userEvent: 'input.type' });
  await until(() => synced(first)); assert.deepEqual([...session.keys()], ['1 plugin place:private']);
  const second = await visit(); await until(() => second.doc.querySelector('.fn-layout-reader .fn-markdown h1'));
  await until(() => second.calls.some((call) => call.scrolled === 640));
  // A page a trip sent someone to is for that; the note left earlier stays closed.
  const sent = await visit({ invoke: (sub) => sub === '/trip-intent'
    ? { tripId: 10, tripFolderId: null, title: 'Japan trip' } : undefined });
  await until(() => sent.doc.querySelector('.fn-trip-create-context'));
  assert.equal(sent.calls.some((call) => call.sub?.startsWith('/note?')), false);
  // Going back to the list is remembered as well.
  second.doc.querySelector('.fn-reader-back').click();
  await until(() => JSON.parse(session.get('1 plugin place:private')).note === null);
  const third = await visit(); assert.equal(third.doc.querySelector('.fn-layout-reader'), null);

  // A trip's page remembers its own note, apart from the library's.
  const note = (await tripUi(t, {}, {}, { session })).note();
  await until(() => JSON.parse(session.get('1 trip place') || '{}').note === note.id);
  const again = await ui(t, { trip: true, session, note, invoke: (sub, init) => sub !== '/trip' ? undefined
    : init.body.action === 'take_note' ? new Promise((resolve) => setTimeout(resolve, 30, null))
      : init.body.action === 'list' ? { trip: { id: 10, title: 'Japan trip' }, notes: [note] } : [] });
  await until(() => again.doc.querySelector('.fn-layout-reader .fn-markdown')?.textContent.includes('IC card'));
});

const FOLDER = { id: '22222222-2222-2222-2222-222222222222', name: 'Kyoto', parent_id: null, role: 'editor', can_manage: true };
const OSAKA = { ...FOLDER, id: 'shared', name: 'Osaka', visibility: 'public', public_path: true };
const toTrip = (id) => (sub) => sub === '/trip-intent' ? { tripId: id, tripFolderId: null, title: `Trip ${id}` } : undefined;
// Library visits in one tab: a note is written in one, and the next finds what TREK kept.
function tab(t) {
  const session = new Map(); const kept = () => [...session.keys()].filter((key) => key.includes(' draft:'));
  const visit = ({ invoke = () => undefined, ...options } = {}) => ui(t, { session, ...options, invoke: async (sub, init) =>
    await invoke(sub, init) ?? (sub === '/folders' ? [FOLDER, OSAKA]
      : sub === '/trips' ? [10, 11].map((id) => ({ id, title: `Trip ${id}` }))
        : sub.startsWith('/public') ? { notes: [], has_more: false } : undefined) });
  const write = async (app, title, content) => {
    app.input('#title', title); app.input('#content', content); await until(() => kept().length);
  };
  const restored = async (options) => {
    const app = await visit(options); await until(() => app.doc.querySelector('#title')?.value); return app;
  };
  const typed = (app) => [app.doc.querySelector('#title').value, app.doc.querySelector('#content').value];
  const submit = async (app) => {
    app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => app.calls.some((call) => ['/save', '/trip-note'].includes(call.sub)));
    return app.calls.find((call) => ['/save', '/trip-note'].includes(call.sub)).body;
  };
  return { session, kept, visit, write, restored, typed, submit };
}
const noise = (length) => Array.from({ length }, (_, at) => String.fromCharCode(0x4e00 + (at * 7919 + at * at * 31) % 20000)).join('');

test('an unsaved new note comes back as it was, until saved or discarded', async (t) => {
  const down = (sub) => sub === '/save' ? { error: 'Down', status: 503 } : undefined;
  for (const [library, folder, visibility] of [['Private Library', 'Kyoto', 'private'], ['Public Library', 'Osaka', 'public']]) {
    const { kept, visit, write, restored, typed, submit } = tab(t); const text = `## Plan\n${noise(3000)} “quoted” 🗾`;
    const first = await visit({ invoke: down });
    const shown = (app) => app.doc.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? library;
    if (visibility === 'public') {
      first.doc.querySelectorAll('[role="tab"]')[1].click();
      await until(() => first.doc.querySelector('.fn-finder-card[aria-busy="false"]')?.getAttribute('aria-label') === library);
    }
    (await first.menu(folder)).find((item) => item.textContent.includes('New Note')).click();
    await until(() => first.doc.querySelector('#title'));
    // An untouched one is nothing to keep, in either library.
    await new Promise((resolve) => setTimeout(resolve, 20)); assert.deepEqual(kept(), []);
    await write(first, 'Fresh', text); const refused = await submit(first);
    const app = await restored(); assert.deepEqual(typed(app), ['Fresh', text]);
    assert.equal(shown(app), library);
    await until(() => app.doc.querySelector('.fn-toast').textContent === 'Your unsaved new note is back.');
    assert.equal(app.calls.some((call) => call.sub === '/save'), false);
    const body = await submit(app); assert.ok(JSON.stringify(body) === JSON.stringify(refused), 'saved as first sent, under the same id');
    assert.deepEqual([body.folder_id, body.visibility], [visibility === 'public' ? 'shared' : FOLDER.id, visibility]);
    await until(() => app.doc.querySelector('.fn-toast').textContent === 'Saved.'); assert.deepEqual(kept(), []);
  }
  const { kept, visit, write, restored, typed, submit } = tab(t);
  const app = await visit(); await app.newNote(); await write(app, 'Fresh', 'text');
  app.click('Cancel'); await until(() => !app.doc.querySelector('#title')); assert.deepEqual(kept(), []);
  // Saved, though the page was gone before the answer came: the note itself opens.
  await app.newNote(); await write(app, 'Fresh', 'text'); const { new_id: id } = await submit(await restored({ invoke: down }));
  // What was typed after that save is newer than the note, and still unsaved.
  const newer = await restored({ note: { id, title: 'Fresh', content: 'te' } }); assert.deepEqual(typed(newer), ['Fresh', 'text']);
  const saved = await visit({ note: { id, title: 'Fresh', content: 'text' } });
  await until(() => saved.doc.querySelector('.fn-layout-reader .fn-markdown')); await until(() => !kept().length);
  // Its uploads are read back; a picture from another website, which only a saved note may have fetched, is not called broken.
  const [mine, theirs] = ['fieldnotes://asset/66666666-6666-4666-8666-666666666666', 'https://photos.example.test/a.png'];
  const other = await visit(); await other.newNote(); await write(other, 'Fresh', `![a](${mine}) ![b](${theirs})`);
  const back = await restored(); await until(() => back.calls.some((call) => call.sub === '/assets'));
  assert.deepEqual(back.calls.filter((call) => call.sub === '/assets').flatMap((call) => call.body.sources), [mine]);
});

test('an unsaved note stays with its trip and its account', async (t) => {
  const { session, kept, visit, write, restored, typed, submit } = tab(t);
  const trip = (app) => app.doc.querySelector('.fn-trip-create-context span')?.textContent;
  const first = await visit({ invoke: toTrip(10) }); await until(() => trip(first)); await write(first, 'Fresh', 'text');
  for (const options of [{}, { invoke: toTrip(10) }, { invoke: toTrip(11), confirm: false }]) {
    const app = await restored(options); assert.deepEqual([trip(app), ...typed(app)], ['Trip 10', 'Fresh', 'text']);
    assert.equal(app.confirmations.length, options.confirm === false ? 1 : 0);
  }
  // Lists that could not be read say nothing about its trip, folder or library: it stays as kept until they are.
  const second = tab(t); const written = await second.visit();
  written.doc.querySelectorAll('[role="tab"]')[1].click();
  await until(() => written.doc.querySelector('.fn-finder-card[aria-busy="false"]')?.getAttribute('aria-label') === 'Public Library');
  (await written.menu('Osaka')).find((item) => item.textContent.includes('New Note')).click();
  await until(() => written.doc.querySelector('#title')); await second.write(written, 'Fresh', 'text');
  for (const [place, routes, expected] of [[{ visit, submit }, ['/trips', '/folders', '/notes'], { trip_id: 10 }],
    [second, ['/trips', '/folders', '/public'], { folder_id: 'shared', visibility: 'public' }]]) {
    for (const route of routes) {
      let down = true; const app = await place.visit({ confirm: false, briefly: true, invoke: (sub) =>
        (down && sub.split('?')[0] === route) || ['/save', '/trip-note'].includes(sub) ? { error: 'Down', status: 503 } : undefined });
      const opened = () => app.doc.querySelector('#title');
      const settled = async () => { await new Promise((resolve) => setTimeout(resolve, 30));
        await until(() => (opened() || app.doc.querySelector('.fn-error')) && !app.doc.querySelector('.fn-confirm')); };
      await settled(); assert.equal(opened(), null, route);
      assert.equal(app.doc.querySelector('[role="tab"][aria-selected="true"]').textContent, 'Private Library', route);
      // Asked for again, it comes back whole, though not before what it needs can be read.
      app.doc.querySelector('.fn-new-note').click(); await settled(); down = false;
      if (!opened()) app.doc.querySelector('.fn-new-note').click();
      await until(() => opened()?.value === 'Fresh'); const body = await place.submit(app);
      assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, body[key]])), expected, route);
    }
  }
  // Another account in the same tab, whether the page is opened again or stays up.
  const other = await visit({ userId: 2 }); const stays = await restored(); stays.changeContext({ userId: 2 });
  for (const app of [other, stays]) {
    await until(() => !app.doc.querySelector('#title')); await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(app.doc.querySelector('#title'), null); await app.newNote(); assert.equal(trip(app), undefined);
  }
  assert.ok(kept().every((key) => key.startsWith('1 '))); assert.equal([...session.keys()].some((key) => /^2 .*draft/.test(key)), false);
  const next = await visit({ invoke: toTrip(11) }); await until(() => trip(next) === 'Trip 11');
  assert.match(visible(next.confirmations[0].message), /“Fresh” is not saved yet/);
  assert.deepEqual(typed(next), ['', '']); assert.deepEqual(kept(), []);
  await write(next, 'Second', 'text'); assert.equal((await submit(await restored())).trip_id, 11);
  await until(() => !kept().length);
  // A trip's folder that is gone leaves the note at the trip's top, and its links show their cards again.
  const placed = tab(t); const inFolder = await placed.visit({ invoke: (sub) => sub === '/trip-intent'
    ? { tripId: 10, tripFolderId: 'gone', title: 'Trip 10' } : undefined });
  await until(() => trip(inFolder)); await placed.write(inFolder, 'Fresh', `[Guide](${SITE} "bookmark")`);
  const moved = await placed.restored({ invoke: (sub, init) => init?.body?.action === 'folders' ? [] : undefined });
  await until(() => moved.calls.some((call) => call.sub === '/previews' && call.body.fetch));
  assert.equal((await placed.submit(moved)).trip_folder_id, null);
  // A trip that is gone leaves the text as a note of the library.
  const last = await visit({ invoke: toTrip(10) }); await until(() => trip(last)); await write(last, 'Third', 'text');
  const gone = await restored({ invoke: (sub) => sub === '/trips' ? [] : undefined }); assert.equal(trip(gone), undefined);
  assert.equal((await submit(gone)).title, 'Third'); assert.ok(gone.calls.some((call) => call.sub === '/save'));
});

test('a new note that cannot be kept says so and still saves', async (t) => {
  const { session, kept, visit, write, restored, typed, submit } = tab(t);
  const warned = (app) => /can’t be kept while you are away/.test(app.doc.querySelector('.fn-draft-unkept')?.textContent);
  const app = await visit(); await app.newNote(); await write(app, 'Fresh', 'short'); assert.equal(warned(app), false);
  app.input('#content', noise(40000)); await until(() => warned(app) && !kept().length);
  app.input('#content', 'short again'); await until(() => !warned(app)); assert.ok(kept().length);
  app.window.trek.session.set = async () => { throw new Error('SESSION_STORAGE_ERROR'); };
  app.input('#content', 'refused'); await until(() => warned(app) && !kept().length);
  assert.equal((await submit(app)).content, 'refused');
  const old = await ui(t); await old.newNote(); old.input('#title', 'Fresh'); await until(() => warned(old));
  // TREK takes the page away between two messages: the last whole copy is the one that comes back.
  session.clear(); const cut = await visit(); await cut.newNote(); await write(cut, 'Fresh', noise(3000));
  await new Promise((resolve) => setTimeout(resolve, 30)); const { trek } = cut.window; const { set } = trek.session; let left = 2;
  trek.session.set = async (...args) => { if (left) { left -= 1; await set(...args); } }; trek.session.remove = async () => {};
  cut.input('#content', noise(3500)); await until(() => !left);
  assert.deepEqual(typed(await restored()), ['Fresh', noise(3000)]);
});

test('typing / opens a filterable block menu that rewrites the line from the keyboard', async (t) => {
  const app = await ui(t, { note: { content: 'Tokyo' } });
  const { content, view } = await openEditor(app);
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  type('\n'); type('/');
  await until(() => app.doc.querySelector('.fn-editor-menu'));
  const labels = () => [...app.doc.querySelectorAll('.fn-editor-menu-title')].map((node) => node.textContent);
  assert.equal(labels()[0], 'Image');
  assert.deepEqual([...app.doc.querySelectorAll('.fn-editor-menu-section')].map((node) => node.textContent),
    ['Media', 'Links', 'Basic Blocks']);
  type('zz');
  await until(() => app.doc.querySelector('.fn-editor-menu-empty')?.textContent === 'No matching blocks');
  view.dispatch({ changes: { from: view.state.selection.main.head - 2, to: view.state.selection.main.head } });
  type('quo');
  await until(() => labels().join() === 'Quote');
  assert.equal(app.doc.querySelector('.fn-editor-menu-title mark').textContent, 'Quo');
  view.dispatch({ changes: { from: view.state.selection.main.head - 3, to: view.state.selection.main.head } });
  type('he');
  await until(() => labels().join() === 'Heading 1,Heading 2,Heading 3');
  view.dispatch({ changes: { from: view.state.selection.main.head - 2, to: view.state.selection.main.head } });
  type('quo');
  await until(() => labels().join() === 'Quote');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-editor-menu'));
  assert.equal(view.state.doc.toString(), 'Tokyo\n> ');
  type(' x'); assert.equal(app.doc.querySelector('.fn-editor-menu'), null);
});

// Each way in, with what is selected in the note, and the text and caret (|) it leaves.
for (const [from, content, selected, written] of [
  ['slash', 'Fares\n', '', 'Fares\n<p>|</p>\n'],
  ['slash', 'Fares ', '', 'Fares \n<p>|</p>\n'],
  ['right-click', 'Fares', '', 'Fares\n<p>|</p>\n'],
  ['right-click', 'See JR 170 below', 'JR 170', 'See \n<p>JR 170|</p>\n\n below'],
]) {
  test(`HTML is written from the ${from} menu: ${JSON.stringify(content)}`, async (t) => {
    const app = await ui(t, { note: { content } }); const editor = await openEditor(app); const { view } = editor;
    const start = selected ? content.indexOf(selected) : content.length; view.focus();
    view.dispatch({ selection: { anchor: start, head: start + selected.length } });
    const titled = () => [...app.doc.querySelectorAll('.fn-editor-menu button, .fn-editor-menu .is-active')]
      .find((item) => item.querySelector('.fn-editor-menu-title')?.textContent === 'HTML');
    if (from === 'slash') {
      const type = (text) => view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.type' });
      type('/'); await until(titled); type('html'); await until(() => titled()?.matches('.is-active'));
      editor.content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    } else {
      view.posAtCoords = () => start; // jsdom has no layout to place the pointer in.
      editor.content.dispatchEvent(new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      await until(titled); titled().click();
    }
    const { head, empty } = view.state.selection.main; const text = view.state.doc.toString();
    assert.equal(`${text.slice(0, head)}|${text.slice(head)}`, written); assert.ok(empty);
    assert.equal([...editor.content.querySelectorAll('.fn-md-html')].map((line) => line.textContent).join('\n').trim(),
      written.split('\n').find((line) => line.startsWith('<p>')).replace('|', ''));
    await until(() => app.note().content === text);
    editor.content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    assert.doesNotMatch(view.state.doc.toString(), /<p>/, 'undone in one step');
  });
}

test('right-click opens the editor menu; its image item asks for a file and Escape closes it', async (t) => {
  const app = await ui(t, { note: { content: 'Tokyo' } });
  const { content } = await openEditor(app);
  let picked = 0; app.doc.querySelector('.fn-image-picker').click = () => { picked += 1; };
  content.dispatchEvent(new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  await until(() => app.doc.querySelector('.fn-editor-menu'));
  const item = (label) => [...app.doc.querySelectorAll('.fn-editor-menu button')]
    .find((button) => (button.getAttribute('aria-label') || button.querySelector('.fn-editor-menu-title')?.textContent) === label);
  assert.equal(item('Paste').disabled, true); assert.equal(item('Copy').disabled, true);
  item('Heading 2').click();
  await until(() => app.note().content === '## Tokyo');
  content.dispatchEvent(new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  await until(() => app.doc.querySelector('.fn-editor-menu'));
  item('Image').click();
  assert.equal(picked, 1); assert.equal(app.doc.querySelector('.fn-editor-menu'), null);
  content.dispatchEvent(new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await until(() => app.doc.querySelector('.fn-editor-menu'));
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-editor-menu'));
  const native = new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, shiftKey: true });
  content.dispatchEvent(native);
  assert.equal(native.defaultPrevented, false); assert.equal(app.doc.querySelector('.fn-editor-menu'), null);
});

test('an image a co-editor inserts is fetched and shown without reopening the note', async (t) => {
  const source = 'fieldnotes://asset/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const peers = [{ client_id: 42, user_id: 2, name: 'Robin', color: '#ec4899', cursor: null }];
  const app = await ui(t, { note: { content: 'Map' }, peers,
    invoke: (sub) => sub === '/assets' ? { images: [{ source, data_url: 'data:image/png;base64,cG5n' }], rest: [] } : undefined });
  const { content, view } = await openEditor(app);
  app.remote((doc) => doc.getText('content').insert(3, `\n![map](${source})`));
  await until(() => view.state.doc.toString().includes(source));
  await until(() => content.querySelector('img.fn-md-image[src^="data:image/png"]'));
  assert.equal(app.calls.filter((call) => call.sub.startsWith('/asset')).length, 1);
});

test('a picture’s late answer for a note left behind never replaces the one on screen', async (t) => {
  const source = 'https://photos.example.test/a.png'; const asked = [];
  const notes = ['First', 'Second'].map((title, at) => ({ id: `7777777${at}-7777-4777-8777-777777777777`, title, owner_id: 1,
    visibility: 'private', version: 1, updated_at: '2026-09-21', content: `![p](${source})` }));
  const app = await ui(t, { invoke: (sub) => sub.startsWith('/notes') ? { notes, has_more: false }
    : sub.startsWith('/note?') ? notes.find((note) => sub.includes(note.id))
      : sub === '/assets' ? new Promise((resolve) => asked.push((image) => resolve({ images: [{ source, ...image }], rest: [] })))
        : undefined });
  for (const title of ['First', 'Second']) {
    const row = () => [...app.doc.querySelectorAll('.fn-finder-row')].find((item) => item.textContent.includes(title));
    const before = asked.length; await until(row); row().click(); await until(() => asked.length > before);
  }
  const shown = () => app.doc.querySelector('.fn-preview img')?.src;
  asked[1]({ data_url: 'data:image/png;base64,AAAA' }); await until(() => shown() === 'data:image/png;base64,AAAA');
  asked[0]({ error: 'Down', status: 502 }); await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(shown(), 'data:image/png;base64,AAAA');
});

test('a note full of images loads them in batches, and a batch refused while Fieldnotes is busy is asked again', async (t) => {
  const sources = Array.from({ length: 10 }, (_, index) => `fieldnotes://asset/${String(index).repeat(8)}-0000-4000-8000-000000000000`);
  let asked = 0;
  const app = await ui(t, { note: { content: sources.map((source, index) => `![photo ${index}](${source})`).join('\n\n') },
    invoke: (sub, init) => {
      if (sub !== '/assets') return undefined;
      // The preview takes two batches; the first batch of the opened note finds Fieldnotes busy.
      if ((asked += 1) === 3) return { error: 'Fieldnotes is busy. Try again in a moment.', status: 503 };
      return { images: init.body.sources.map((source) => ({ source, data_url: 'data:image/png;base64,cG5n' })), rest: [] };
    } });
  await app.open();
  await until(() => app.doc.querySelectorAll('.fn-markdown img[src^="data:image/png"]').length === 10);
  const batches = app.calls.filter((call) => call.sub === "/assets").map((call) => call.body.sources.length);
  assert.deepEqual(batches, [8, 2, 8, 8, 2]);
});

test('an image pasted while another action is still running is uploaded, not dropped', async (t) => {
  const source = 'fieldnotes://asset/cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let release; let hang = false;
  const app = await ui(t, { note: { content: 'Station exit' }, invoke: async (sub) => {
    if (sub === '/upload') return { source };
    // Once the editor is open, reopening the note from the note browser hangs, keeping an action running.
    if (sub.startsWith('/note?') && hang) await new Promise((resolve) => { release = resolve; });
  } });
  const { content } = await openEditor(app); hang = true;
  app.doc.querySelector('.fn-mini-finder .fn-finder-row[aria-current="page"]').click();
  await until(() => typeof release === 'function');
  const picker = app.doc.querySelector('.fn-image-picker');
  const gif = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64');
  Object.defineProperty(picker, 'files', { value: [new app.window.File([gif], 'exit.gif', { type: 'image/gif' })] });
  picker.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await until(() => content.querySelector('img.fn-md-image[src^="data:image/gif"]'));
  release();
});

test('a site not allowed yet is named in place, with what each person can do', async (t) => {
  const picture = 'https://images.example.test/view.jpg'; const down = 'https://images.example.test/down.jpg';
  const content = `![view](${picture})\n\n![down](${down})\n\n[Guide](${SITE} "bookmark")\n\nSee [it](${SITE} "mention").\n\nEnd`;
  const waiting = (isAdmin, fields = {}) => { const state = { allowed: false };
    return ui(t, { confirm: 'manual', user: { isAdmin }, note: { content, ...fields }, invoke: (sub, init) => {
      if (sub === '/previews') return found(state.allowed ? PREVIEW : { title: '', description: '', image: null, icon: null,
        blocked: 'site.example.test' })(sub, init);
      if (sub !== '/assets') return undefined;
      return { rest: [], images: init.body.sources.map((source) => source === down
        ? { source, error: 'Image could not be loaded.', status: 502 } : state.allowed ? { source, data_url: PREVIEW.image }
          : { source, error: 'x', status: 403, params: { host: '*.example.test' } }) };
    } }).then(async (app) => { await app.open(); await until(() => app.doc.querySelectorAll('.fn-markdown .fn-blocked').length === 3);
      const parts = '.fn-trek-name, :scope > span:first-child:not(.fn-trek-main), .fn-trek-facts > *';
      return { ...app, state, says: (root) => [...app.doc.querySelectorAll(`${root} .fn-blocked`)].map((notice) =>
        [...notice.querySelectorAll(parts)].filter((part) => root !== '.fn-markdown' || !part.dataset.unload)
          .map((part) => visible(part.textContent))) }; }); };
  const [images, site] = ['*.example.test is not allowed yet', 'site.example.test is not allowed yet'];
  const ask = 'Ask an admin to allow it';
  // The card and the mention still show their title and address; one that fails for another reason offers nothing to allow.
  const reader = await waiting(false, { can_edit: false, owner_id: 2 });
  assert.deepEqual(reader.says('.fn-markdown'), [[images, ask, 'Retry'], [site, ask], [site, ask]]);
  assert.equal(reader.doc.querySelector('.fn-link-blocked > .fn-link-card').textContent, 'Guidesite.example.test');
  assert.match(reader.doc.querySelector('.fn-markdown em').textContent, /image could not be loaded/);

  const app = await waiting(true); const press = (root, label, at = 0) =>
    [...app.doc.querySelectorAll(`${root} .fn-blocked button`)].filter((button) => button.textContent === label)[at].click();
  assert.deepEqual(app.says('.fn-markdown'), [[images, 'Allow…', 'Retry'], ...Array(2).fill([site, 'Allow…', 'Retry'])]);
  let copied = ''; app.doc.execCommand = () => { copied = app.doc.querySelector('body > textarea[readonly]').value; return true; };
  const { execCommand } = app.doc; app.doc.execCommand = () => false; press('.fn-markdown', 'Allow…');
  await until(() => app.doc.querySelector('.fn-confirm')); app.doc.querySelectorAll('.fn-confirm button')[1].click();
  await until(() => /Couldn’t copy/.test(app.doc.querySelector('.fn-error')?.textContent));
  assert.equal(app.calls.some((call) => call.navigate), false, 'nothing copied, so the page stays');
  app.doc.execCommand = execCommand;
  // What Allow… does is said before it does it, and Cancel does none of it.
  const asked = () => app.doc.querySelector('.fn-presence:not([data-leaving]) .fn-confirm');
  const answer = (at) => { asked().querySelectorAll('button')[at].click(); return until(() => !asked()); };
  press('.fn-markdown', 'Allow…'); await until(asked);
  assert.equal(visible(asked().textContent), `${images}Copies *.example.test and opens Admin → Plugins, to add it to Fieldnotes’ allowed`
    + ' hosts.CancelCopy and Open');
  await answer(0); assert.deepEqual([copied, app.calls.some((call) => call.navigate)], ['', false]);
  press('.fn-markdown', 'Allow…'); await until(asked); await answer(1);
  await until(() => app.calls.some((call) => call.navigate === '/admin?tab=plugins')); assert.equal(copied, '*.example.test');

  const { content: editor, view, caret } = await enterEditor(app); caret('End');
  await until(() => editor.querySelectorAll('.fn-blocked').length === 3);
  const link = '[Guide]'; press('.cm-content', 'Don’t Load');
  await until(() => view.state.doc.toString().startsWith(`[view](${picture})\n`));
  press('.cm-content', 'Don’t Load'); await until(() => view.state.doc.toString().includes(`${link}(${SITE} "bookmark plain")`));
  await until(() => editor.querySelectorAll('.fn-blocked').length === 1);
  assert.equal(editor.querySelector('.fn-md-embed .fn-link-card').textContent, 'Guidesite.example.test');
  app.state.allowed = true; press('.cm-content', 'Retry');
  await until(() => !editor.querySelector('.fn-blocked'));
  assert.deepEqual(app.calls.filter((call) => call.body?.fetch).map((call) => call.body.urls[0]), [SITE]);
  assert.equal(editor.querySelector('.fn-link-card--cover'), null, 'a card left plain stays so');
  // Choosing the look it has loads it after all.
  caret(link, 3); view.posAtCoords = () => view.state.doc.toString().indexOf(link) + 3;
  editor.dispatchEvent(new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  const choose = async (label) => { const item = () => [...app.doc.querySelectorAll('.fn-editor-menu-item')].find((row) =>
    row.querySelector('.fn-editor-menu-title').textContent === label); await until(item); item().click(); };
  await choose('Bookmark'); await until(() => view.state.doc.toString().includes(`${link}(${SITE} "bookmark")`));

  // A picture added since the note was opened: Retry asks for it, and Don't Load finds it with the caret at its end.
  const added = `![new](${picture}?new)`; app.state.allowed = false;
  view.dispatch({ changes: { from: 0, insert: `${added}\n\n` }, selection: { anchor: view.state.doc.length } });
  await until(() => editor.querySelector('.fn-blocked')); app.state.allowed = true; press('.cm-content', 'Retry');
  await until(() => editor.querySelector('.fn-md-image')); app.state.allowed = false;
  view.dispatch({ changes: { from: added.length, insert: `\n\n${added.replace('?new', '?other')}` } }); caret('?other', 7);
  await until(() => editor.querySelector('.fn-blocked')); press('.cm-content', 'Don’t Load');
  await until(() => view.state.doc.toString().includes(`\n\n[new](${picture}?other)`));
});

test('server conflicts stay visible and preserve the unsaved draft', async (t) => {
  const app = await ui(t, { invoke: (sub) => {
    if (sub === '/save') return { error: 'This note changed. Reload before saving.', status: 409 };
  } });
  await app.newNote();
  app.input('#title', 'Unsaved');
  app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => app.doc.querySelector('[role="alert"]'));
  assert.match(app.doc.querySelector('[role="alert"]').textContent, /changed/);
  assert.equal(app.doc.querySelector('#title').value, 'Unsaved');
});

test('a save repeated after a lost answer keeps its id, even beside a slow website', async (t) => {
  let lost = true; const photo = '![slow](https://slow.example.test/a.png)';
  const app = await ui(t, { invoke: (sub) => sub === '/assets' ? new Promise(() => {})
    : sub === '/save' && lost ? Promise.reject(new Error('No answer')) : undefined });
  const save = () => app.doc.querySelector('#title').closest('form')
    .dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  const ids = () => app.calls.filter((call) => call.sub === '/save').map((call) => call.body.new_id);
  for (const title of ['First', 'Second']) {
    lost = title === 'First'; await app.newNote(); app.input('#title', title); app.input('#content', photo); save();
    if (lost) {
      await until(() => app.doc.querySelector('[role="alert"]') && !app.doc.querySelector('fieldset').disabled); lost = false; save();
    }
    await until(() => /Saved/.test(app.doc.querySelector('.fn-toast').textContent));
    assert.ok(app.calls.some((call) => call.sub === '/assets'));
    app.doc.querySelector('.fn-reader-back').click(); await until(() => app.doc.querySelector('.fn-finder-card[aria-busy="false"]'));
  }
  const [first, again, second] = ids(); assert.match(first, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(first, again); assert.notEqual(second, first);
});

test('server failures are shown in the reader language, with translated parameters', async (t) => {
  const app = await ui(t, { locale: 'de', invoke: (sub) => sub === '/save'
    ? { error: 'Invalid value: title.', status: 400, template: 'Invalid value: {field}.', params: { field: 'title' } } : undefined });
  await app.newNote();
  app.input('#title', 'Entwurf');
  app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => app.doc.querySelector('[role="alert"]'));
  assert.equal(visible(app.doc.querySelector('[role="alert"]').textContent), 'Ungültiger Wert: Titel.');
});

test('host locale and theme context changes do not discard an in-progress draft', async (t) => {
  const app = await ui(t); await app.newNote();
  app.input('#title', 'Keep my draft'); app.changeContext({ locale: 'zh-CN', theme: 'dark' });
  await until(() => app.doc.documentElement.lang === 'zh-CN');
  assert.equal(app.doc.querySelector('#title').value, 'Keep my draft');
  assert.ok([...app.doc.querySelectorAll('button')].some((button) => button.textContent === '保存笔记'));
});

test('supported TREK locales translate the main editor actions', async (t) => {
  const app = await ui(t, { locale: 'de' }); await app.newNote(); await until(() => app.doc.querySelector('#content-editor'));
  assert.ok([...app.doc.querySelectorAll('button')].some((button) => button.textContent === 'Notiz speichern'));
  app.changeContext({ locale: 'zh-TW' }); await until(() => app.doc.documentElement.lang === 'zh-TW');
  assert.ok([...app.doc.querySelectorAll('button')].some((button) => button.textContent === '儲存筆記'));
  // TREK sends BCP-47 tags; Greek arrives as el-GR although TREK's own code for it is 'gr'.
  for (const [locale, save] of [['ja-JP', 'ノートを保存'], ['el-GR', 'Αποθήκευση σημείωσης']]) {
    app.changeContext({ locale }); await until(() => app.doc.documentElement.lang === locale);
    assert.ok([...app.doc.querySelectorAll('button')].some((button) => button.textContent === save), locale);
  }
});

test('the note page keeps the way back above the note, sharing beside edit, and visibility inside the sharing window', async (t) => {
  const app = await ui(t, { invoke: (sub, init) => sub === '/note-settings'
    ? { ...app.note(), visibility: init.body.visibility } : undefined });
  await app.open();
  assert.ok(app.doc.querySelector('.fn-reader-column > .fn-reader-back'));
  assert.equal(app.doc.querySelector('.fn-reader-bar .fn-reader-back, .fn-note-browser h2'), null);
  const actions = [...app.doc.querySelectorAll('.fn-note-actions button')].map((button) => button.getAttribute('aria-label'));
  assert.deepEqual(actions, ['Edit', 'Sharing', 'Version History', 'Delete Note']);
  app.doc.querySelector('.fn-note-actions .fn-reader-share').click();
  await until(() => app.doc.querySelector('.fn-share-modal #visibility'));
  app.select('.fn-share-modal #visibility', 'public');
  await until(() => app.calls.some((call) => call.sub === '/note-settings' && call.body?.visibility === 'public'));
});

test('the editor writes on the page: properties fold away and live counts float at the bottom', async (t) => {
  const app = await ui(t, { note: { content: 'Suica 几乎 [[11111111-1111-1111-1111-111111111111|Kyoto]]',
    properties: [{ id: 'fare', name: 'Fare', type: 'number', value: 170 }] } });
  const { view } = await openEditor(app);
  assert.equal([...app.doc.querySelectorAll('.trek-label')].some((label) => /^(Title|Markdown|Properties)$/.test(label.textContent)),
    false);
  const stats = () => visible(app.doc.querySelector('.fn-writing-stats').textContent);
  assert.match(stats(), /^Words: 4Characters: 14$/);
  view.dispatch({ changes: { from: view.state.doc.length, insert: ' 末班车' } });
  await until(() => /Words: 7/.test(stats()));
  const fold = app.doc.querySelector('.fn-prop-section-heading button');
  fold.click(); await until(() => app.doc.querySelector('#note-properties').hasAttribute('inert'));
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.equal(app.window.localStorage.getItem('fieldnotes:properties-collapsed'), '1');
  fold.click(); await until(() => !app.doc.querySelector('#note-properties').hasAttribute('inert'));
});

test('a link can reach a heading, here or in another note, and an embed shows that note’s section in place', async (t) => {
  const kyoto = { id: KYOTO, title: 'Kyoto in autumn',
    content: '# Kyoto\n## Getting there\nTake the JR.\n## Food\nYudofu near *Nanzen-ji*.',
    version: 1, updated_at: '2026-09-21', owner_id: 1, can_edit: true };
  const app = await ui(t, {
    note: { content: `# Bring an IC card\nSee [[${KYOTO}#Getting there|Kyoto › Getting there]] and [[#Bring an IC card]].\n\n`
      + `![[${KYOTO}#Food|Kyoto › Food]]\n\nAfter.` },
    references: linkToKyoto(kyoto.title, kyoto.content), invoke: (sub) => sub === `/note?id=${KYOTO}` ? kyoto : undefined,
  });
  await app.open(); await until(() => app.doc.querySelector('.fn-embed .fn-embed-body'));
  const article = app.doc.querySelector('.fn-markdown');
  const embed = article.querySelector('.fn-embed');
  assert.equal(embed.querySelector('.fn-embed-title').textContent, 'Kyoto in autumn');
  assert.equal(embed.querySelector('.fn-embed-body').textContent.replace(/\s+/g, ' ').trim(), 'Food Yudofu near Nanzen-ji.');
  assert.equal(embed.querySelector('em').textContent, 'Nanzen-ji');
  assert.equal(article.lastElementChild.textContent, 'After.');
  const [toKyoto, here] = article.querySelectorAll(':scope > p a');
  assert.equal(toKyoto.textContent, 'Kyoto in autumn › Getting there');
  assert.equal(here.textContent, 'Bring an IC card');
  here.click(); assert.ok(article.querySelector('h1').classList.contains('fn-heading-reached'));
  toKyoto.click();
  await until(() => app.doc.querySelector('.fn-markdown h2.fn-heading-reached')?.textContent === 'Getting there');
});

test('after # the link menu offers headings, and the chosen one is linked by note id and heading', async (t) => {
  const app = await ui(t, { note: { content: '# Plan\n## Trains\nTokyo' }, invoke: (sub) => sub.startsWith('/link-targets')
    ? { notes: [{ id: KYOTO, title: 'Kyoto', headings: ['Kyoto', 'Getting there', 'Food'] }] } : undefined });
  const { content, view } = await openEditor(app);
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  type(' [['); await until(() => app.doc.querySelector('.fn-editor-menu--link'));
  type('Kyo#get');
  await until(() => app.calls.some((call) => call.sub === '/link-targets?q=Kyo&exclude=11111111-1111-1111-1111-111111111111&headings=1'));
  await until(() => app.doc.querySelector('.fn-editor-menu--link .fn-editor-menu-title')?.textContent === 'Getting there');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-editor-menu'));
  assert.equal(view.state.doc.toString(), `# Plan\n## Trains\nTokyo [[${KYOTO}#Getting there|Kyoto › Getting there]]`);
  type(' [['); await until(() => app.doc.querySelector('.fn-editor-menu--link'));
  type('#tr');
  await until(() => app.doc.querySelector('.fn-editor-menu--link .fn-editor-menu-title')?.textContent === 'Trains');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => view.state.doc.toString().endsWith(' [[#Trains]]'));
});

test('typed title links become id links in one undoable edit, offered only when there are some', async (t) => {
  const app = await ui(t, { note: { content: 'See [[Kyoto#Food]] and [[Kyoto|the city]].' },
    references: linkToKyoto('Kyoto') });
  const { content, view } = await openEditor(app);
  await until(() => content.querySelector('.fn-md-wikilink'));
  content.dispatchEvent(new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  const item = () => [...app.doc.querySelectorAll('.fn-editor-menu button')]
    .find((button) => button.getAttribute('aria-label') === 'Keep 2 typed links working after renames'
      || button.textContent === 'Keep 2 typed links working after renames');
  await until(item); item().click();
  assert.equal(view.state.doc.toString(), `See [[${KYOTO}#Food|Kyoto › Food]] and [[${KYOTO}|the city]].`);
  content.dispatchEvent(new app.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  await until(() => app.doc.querySelector('.fn-editor-menu'));
  assert.equal([...app.doc.querySelectorAll('.fn-editor-menu-section')].some((section) => section.textContent === 'Links'), false);
});

test('unlinked mentions stay folded under the backlinks, and linking them lists the note as linked', async (t) => {
  let linked = false;
  const mention = { id: KYOTO, title: 'Kyoto in autumn', icon: null, snippet: 'Buy Japan tips first', can_link: true };
  const app = await ui(t, { invoke: (sub, init) => {
    if (sub.startsWith('/backlinks')) return linked ? { notes: [{ ...mention, can_link: undefined }], mentions: [] }
      : { notes: [], mentions: [mention, { ...mention, id: '44444444-4444-4444-8444-444444444444', title: 'Read only', can_link: false }] };
    if (sub === '/link-mentions') { linked = true; assert.deepEqual({ ...init.body },
      { note_id: KYOTO, target_id: '11111111-1111-1111-1111-111111111111' }); return { linked: 1 }; }
  } });
  await app.open(); await until(() => app.doc.querySelector('.fn-mentions'));
  const toggle = app.doc.querySelector('.fn-mentions button[aria-expanded]');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false'); assert.ok(app.doc.querySelector('#fn-mentions-list').hasAttribute('inert'));
  toggle.click(); await until(() => !app.doc.querySelector('#fn-mentions-list').hasAttribute('inert'));
  assert.equal(app.doc.querySelectorAll('.fn-mention-link').length, 1);
  app.doc.querySelector('.fn-mention-link').click();
  await until(() => !app.doc.querySelector('.fn-mentions')
    && app.doc.querySelector('.fn-backlink-title')?.textContent === 'Kyoto in autumn');
  // The note's name is isolated, so a right-to-left title keeps its punctuation inside the sentence.
  await until(() => app.doc.querySelector('[role="status"]').textContent === 'Linked the mentions in “\u2068Kyoto in autumn\u2069”.');
});

test('the history window reads an earlier version and restores it', async (t) => {
  const listing = { current: { edited_at: new Date().toISOString(), editors: [{ id: 1, name: 'Avery' }], title: 'Japan tips',
    length: 18 },
    versions: [{ id: 'v1', edited_at: new Date(Date.now() - 3600000).toISOString(), editors: [{ id: 2, name: 'robin' }],
      title: 'Japan notes', length: 12 },
    { id: 'v0', edited_at: '2026-01-02T08:00:00.000Z', editors: [], title: 'Japan tips', length: 4 }] };
  const app = await ui(t, { invoke: (sub, init) => {
    if (sub.startsWith('/history')) return listing;
    if (sub.startsWith('/version')) return { id: 'v1', edited_at: listing.versions[0].edited_at, title: 'Japan notes', icon: null,
      properties: [], content: '## Older\nPaper tickets.' };
    if (sub === '/restore') return { ...app.note(), title: 'Japan notes', content: '## Older\nPaper tickets.', version: 2 };
  } });
  await app.open();
  app.doc.querySelector('.fn-note-actions [aria-label="Version History"]').click();
  await until(() => app.doc.querySelectorAll('.fn-history-entry').length === 3);
  const entries = [...app.doc.querySelectorAll('.fn-history-entry')];
  assert.match(entries[0].textContent, /^Current version/); assert.match(entries[1].textContent, /Japan notes · robin/);
  assert.equal(app.doc.querySelector('.fn-history-reader .fn-history-title').textContent, 'Japan tips');
  assert.equal([...app.doc.querySelectorAll('.fn-history-reader button')]
    .some((button) => button.textContent === 'Restore This Version'), false);
  entries[1].click();
  await until(() => app.doc.querySelector('.fn-history-reader h2.fn-history-title')?.textContent === 'Japan notes');
  await until(() => app.doc.querySelector('.fn-history-reader .fn-markdown h2')?.textContent === 'Older');
  app.click('Restore This Version');
  await until(() => app.calls.some((call) => call.sub === '/restore'));
  assert.deepEqual({ ...app.calls.find((call) => call.sub === '/restore').body },
    { note_id: '11111111-1111-1111-1111-111111111111', version_id: 'v1', version: 1 });
  await until(() => app.doc.querySelector('.fn-detail-header h2')?.textContent === 'Japan notes');
  await until(() => /^Restored the version from /.test(app.doc.querySelector('[role="status"]').textContent));
});

test('a body past TREK’s 100 KB limit goes ahead in parts and arrives whole', async (t) => {
  const app = await ui(t);
  await app.newNote();
  const long = '长'.repeat(40000);
  app.input('#title', 'Long read'); app.input('#content', long);
  app.doc.querySelector('#title').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => app.calls.some((call) => call.sub === '/save'));
  const parts = app.calls.filter((call) => call.sub === '/part');
  assert.ok(parts.length > 1);
  const save = app.calls.find((call) => call.sub === '/save');
  assert.deepEqual(Object.keys(save.body), ['parts_id']);
  assert.ok(parts.every((call, index) => call.body.id === save.body.parts_id && call.body.parts === parts.length
    && call.body.part === index));
  const body = JSON.parse(Buffer.from(parts.map((call) => call.body.data).join(''), 'base64').toString('utf8'));
  assert.equal(body.content, long);
});

test('the editor shows an embedded note in place until the caret reaches its line, and / can start one', async (t) => {
  const app = await ui(t, { note: { content: `Intro\n![[${KYOTO}]]\nOutro` },
    references: linkToKyoto('Kyoto', 'Maples in **November**.'),
    invoke: (sub) => sub.startsWith('/link-targets') ? { notes: [{ id: KYOTO, title: 'Kyoto' }] } : undefined });
  const { content, view, caret } = await openEditor(app);
  await until(() => content.querySelector('.fn-md-embed .fn-embed-body strong')?.textContent === 'November');
  caret('![['); await until(() => !content.querySelector('.fn-md-embed'));
  assert.equal(content.querySelectorAll('.fn-md-image-pending').length, 0);
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  type('\n'); type('/'); await until(() => app.doc.querySelector('.fn-editor-menu--slash'));
  type('embed'); await until(() => app.doc.querySelector('.fn-editor-menu .is-active .fn-editor-menu-title')?.textContent === 'Embed Note');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => app.doc.querySelector('.fn-editor-menu--link .fn-editor-menu-title')?.textContent === 'Kyoto');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => view.state.doc.toString().endsWith(`Outro\n![[${KYOTO}|Kyoto]]`));
});

test('linking a note that is also embedded keeps the embed showing its text', async (t) => {
  const app = await ui(t, { note: { content: `Intro\n![[${KYOTO}]]\nOutro` },
    references: linkToKyoto('Kyoto', 'Maples in **November**.'),
    invoke: (sub) => sub.startsWith('/link-targets') ? { notes: [{ id: KYOTO, title: 'Kyoto' }] } : undefined });
  const { content, view } = await openEditor(app);
  await until(() => content.querySelector('.fn-md-embed strong')?.textContent === 'November');
  const type = (text) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: 'input.type' });
  view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } });
  type(' [['); await until(() => app.doc.querySelector('.fn-editor-menu--link .fn-editor-menu-title')?.textContent === 'Kyoto');
  content.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => view.state.doc.toString().endsWith(`[[${KYOTO}|Kyoto]]`));
  view.dispatch({ selection: { anchor: 0 } });
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(content.querySelector('.fn-md-embed strong')?.textContent, 'November');
});

test('a callout reads as a tinted box with its kind’s title, and a folding one opens from its title', async (t) => {
  const app = await ui(t, { note: { content: '> [!tip]\n> Buy a Suica.\n\n> [!warning]- Cash only\n> Bring yen for the bus.' } });
  await app.open();
  await until(() => app.doc.querySelector('.fn-markdown blockquote[data-callout="warning"]'));
  const tip = app.doc.querySelector('.fn-markdown blockquote[data-callout="tip"]');
  assert.equal(tip.querySelector('[data-callout-title]').textContent, 'Tip');
  assert.equal(tip.textContent.includes('[!tip]'), false);
  const warning = app.doc.querySelector('blockquote[data-callout="warning"]'); const title = warning.querySelector('[data-callout-title]');
  assert.equal(title.textContent, 'Cash only'); assert.equal(warning.dataset.fold, 'closed');
  assert.equal(title.getAttribute('aria-expanded'), 'false');
  title.click();
  assert.equal(warning.dataset.fold, 'open'); assert.equal(title.getAttribute('aria-expanded'), 'true');
});

test('the outline lists a note’s headings and closes once one is chosen', async (t) => {
  const app = await ui(t, { note: { content: '# Arrival\nLand at Haneda.\n## [Keikyu](https://x.test) line\nTo Shinagawa.' } });
  await app.open();
  await until(() => button(app, 'Outline'));
  button(app, 'Outline').click();
  await until(() => app.doc.querySelector('.fn-outline-popover'));
  const items = [...app.doc.querySelectorAll('.fn-outline-item')];
  assert.deepEqual(items.map((item) => item.textContent), ['Arrival', 'Keikyu line']);
  assert.equal(items[1].dataset.level, '1');
  items[1].click();
  await until(() => !app.doc.querySelector('.fn-outline-popover'));
});

test('on a phone the outline is a sheet over a dimmed note, kept open by presses inside it and closed by the dimmed page',
  async (t) => {
  const app = await ui(t, { note: { content: '# Arrival\nLand at Haneda.\n## Keikyu line\nTo Shinagawa.' } });
  await app.open();
  await until(() => button(app, 'Outline'));
  app.window.matchMedia = (query) => ({ matches: /max-width: (700|860)px/.test(query), addEventListener() {}, removeEventListener() {} });
  button(app, 'Outline').click();
  await until(() => app.doc.querySelector('.fn-outline-layer'));
  const layer = app.doc.querySelector('.fn-outline-layer');
  assert.equal(layer.parentElement, app.doc.body);
  assert.equal(layer.querySelector('.fn-outline-sheet-title').textContent, 'Outline');
  // Only the headings scroll, so the title stays put above them.
  assert.equal(layer.querySelector('.fn-outline-sheet-items .fn-outline-sheet-title'), null);
  assert.ok(layer.querySelector('.fn-outline-sheet-items .fn-outline-item'));
  layer.querySelector('.fn-outline-item').dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(app.doc.querySelector('.fn-outline-layer'));
  layer.querySelector('.fn-outline-scrim').click();
  await until(() => !app.doc.querySelector('.fn-outline-layer'));
});

test('⌘O offers the notes opened last, finds a note, ⌘K runs a command, and Escape closes the switcher', async (t) => {
  const app = await ui(t, { invoke: (sub) => sub.startsWith('/link-targets')
    ? { notes: [{ id: '22222222-2222-2222-2222-222222222222', title: 'Osaka eats', path: 'Food' }] } : undefined });
  await app.open();
  const press = (key, init = {}) => app.window.dispatchEvent(new app.window.KeyboardEvent('keydown', { key, bubbles: true, ...init }));
  press('o', { metaKey: true });
  await until(() => app.doc.querySelector('.fn-palette-row'));
  assert.deepEqual([...app.doc.querySelectorAll('.fn-palette-label')].map((node) => node.textContent), ['Japan tips', 'Clear Recent']);
  app.input('.fn-palette-input', 'o');
  await until(() => app.doc.querySelector('.fn-palette-label')?.textContent === 'Osaka eats');
  assert.equal(app.doc.querySelector('.fn-palette-detail').textContent, 'Food');
  const input = app.doc.querySelector('.fn-palette-input');
  input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !app.doc.querySelector('.fn-palette'));
  press('k', { ctrlKey: true });
  await until(() => app.doc.querySelector('.fn-palette-input')?.value === '>');
  const labels = [...app.doc.querySelectorAll('.fn-palette-label')].map((node) => node.textContent);
  assert.ok(labels.includes('Edit') && labels.includes('Version History'), labels.join());
  app.input('.fn-palette-input', '>edit');
  await until(() => app.doc.querySelectorAll('.fn-palette-row').length === 1);
  app.doc.querySelector('.fn-palette-input').dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => app.doc.querySelector('#content-editor .cm-content'));
  assert.equal(app.doc.querySelector('.fn-palette'), null);
});

test('an Obsidian vault imports with its folders, properties, links between notes and files', async () => {
  // The name conflict is the request error the app raises for it, so the importer can tell it from any other failure.
  const { outputFiles: [built] } = await build({ stdin: { contents: "export * from './importer'; export { RequestError } from './api';",
    resolveDir: path.join(__dirname, '../client'), loader: 'ts' }, bundle: true, write: false, format: 'cjs', platform: 'node' });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.text)(module, module.exports, require);
  const { entriesOf, importNotes, RequestError } = module.exports;
  const { zipSync, strToU8 } = require('fflate');
  const zip = zipSync({
    'Vault/Kyoto.md': strToU8('---\ntags: [temple, autumn]\nvisited: 2027-03-02\nsite: https://kyoto.travel\nrating: 5\n'
      + 'aliases:\n  - Miyako\n---\nEat in [[Osaka#Food|Osaka]], see [[Trips/Osaka]].\n![[map.png]]\n![tea](img/tea.jpg)\n![[Osaka]]\n'),
    'Vault/Trips/Osaka.md': strToU8('# Food\nTakoyaki. Back to [[Kyoto]] or [[Nowhere]].'),
    'Vault/attachments/map.png': new Uint8Array([1]), 'Vault/img/tea.jpg': new Uint8Array([2]),
    'Vault/.obsidian/app.json': strToU8('{}'),
  });
  const { name, entries } = await entriesOf([new File([zip], 'Vault.zip')]);
  assert.equal(name, 'Vault');
  assert.deepEqual(entries.map((entry) => entry.path).sort(), ['Kyoto.md', 'Trips/Osaka.md', 'attachments/map.png', 'img/tea.jpg']);
  const folders = []; const notes = []; const writes = new Map(); const uploads = [];
  const result = await importNotes(entries, name, 'parent', {
    folder: async (folderName, parentId) => {
      if (folderName === 'Vault') throw new RequestError('Exists', 409, 'A folder with this name already exists here.');
      folders.push([folderName, parentId]); return `folder-${folders.length}`;
    },
    note: async (fields) => { notes.push(fields); writes.set(fields.title, fields.content); },
    upload: async (file) => { uploads.push([file.name, file.type]); return `fieldnotes://asset/${file.name}`; },
    progress: () => {},
  });
  assert.deepEqual(result, { notes: 2, skipped: [] });
  assert.deepEqual(folders, [['Vault 2', 'parent'], ['Trips', 'folder-1']]);
  const kyoto = notes.find((note) => note.title === 'Kyoto');
  assert.deepEqual(kyoto.properties.map((property) => [property.name, property.type]),
    [['tags', 'multi_select'], ['visited', 'date'], ['site', 'url'], ['rating', 'number']]);
  assert.deepEqual(kyoto.properties[0].options.map((option) => option.name), ['temple', 'autumn']);
  // Each is saved once, whole, under the id the others already point at.
  const [osaka, kyotoId] = ['Osaka', 'Kyoto'].map((title) => notes.find((note) => note.title === title).new_id);
  assert.equal(writes.get('Kyoto'), `Eat in [[${osaka}#Food|Osaka]], see [[${osaka}|Osaka]].\n![map.png](fieldnotes://asset/map.png)\n`
    + `![tea](fieldnotes://asset/tea.jpg)\n![[${osaka}|Osaka]]\n`);
  assert.equal(writes.get('Osaka'), `# Food\nTakoyaki. Back to [[${kyotoId}|Kyoto]] or [[Nowhere]].`);
  assert.deepEqual(uploads.sort(), [['map.png', 'image/png'], ['tea.jpg', 'image/jpeg']]);
});

test('an import keeps a file it could not bring as its name and says so', async () => {
  const { outputFiles: [built] } = await build({ entryPoints: [path.join(__dirname, '../client/importer.ts')], bundle: true,
    write: false, format: 'cjs', platform: 'node' });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.text)(module, module.exports, require);
  const entries = [{ path: 'Trip.md', blob: new Blob(['![[ticket.pdf]] ![[clip.mp4]] ![[gone.png]]']) },
    { path: 'ticket.pdf', blob: new Blob(['%PDF-1.4']) }];
  let written = '';
  const result = await module.exports.importNotes(entries, 'Vault', null, {
    folder: async () => 'folder', note: async ({ content }) => { written = content; },
    upload: async () => { throw new Error('too-large-pdf'); },
    progress: () => {},
  });
  assert.equal(written, 'ticket.pdf clip.mp4 gone.png');
  assert.deepEqual(result.skipped.sort(), ['Trip.md › clip.mp4', 'Trip.md › gone.png', 'ticket.pdf']);
});

test('a note copies as Markdown that imports back: properties as front matter, id links as titles', async () => {
  const load = async (file) => {
    const { outputFiles: [built] } = await build({ entryPoints: [path.join(__dirname, `../client/${file}`)], bundle: true,
      write: false, format: 'cjs', platform: 'node' });
    const module = { exports: {} };
    new Function('module', 'exports', 'require', built.text)(module, module.exports, require);
    return module.exports;
  };
  const { noteMarkdown } = await load('exporter.ts'); const { frontMatter, propertiesFromFields } = await load('importer.ts');
  const id = '22222222-2222-2222-2222-222222222222';
  const markdown = noteMarkdown({ content: `See [[${id}|Osaka]], [[${id}#Food|Osaka › Food]] and [[${id}|that city]].\n![[${id}|Osaka]]`
    + '\n![[trek:place/501|Fushimi Inari]]',
    properties: [
      { id: 'a', name: 'tags', type: 'multi_select', value: ['o1'],
        options: [{ id: 'o1', name: 'food', color: 0 }, { id: 'o2', name: 'x', color: 1 }] },
      { id: 'b', name: 'visited', type: 'date', value: '2027-03-02' }, { id: 'c', name: 'rating', type: 'number', value: 5 },
      { id: 'd', name: 'note', type: 'text', value: 'true: or not' }, { id: 'e', name: 'edited', type: 'last_edited', value: null },
    ] }, { [id]: 'Osaka' });
  assert.equal(markdown, '---\ntags: [food]\nvisited: "2027-03-02"\nrating: 5\nnote: "true: or not"\n---\n'
    + 'See [[Osaka]], [[Osaka#Food]] and [[Osaka|that city]].\n![[Osaka]]\nFushimi Inari');
  const { fields, body } = frontMatter(markdown);
  assert.deepEqual(propertiesFromFields(fields).map((property) => [property.name, property.type, property.type === 'multi_select'
    ? property.options.map((option) => option.name) : property.value]),
    [['tags', 'multi_select', ['food']], ['visited', 'date', '2027-03-02'], ['rating', 'number', 5], ['note', 'text', 'true: or not']]);
  assert.match(body, /^See \[\[Osaka\]\]/);
});

test('each library keeps its own Recently deleted', async (t) => {
  const gone = { id: '33333333-3333-4333-8333-333333333334', title: 'Public plan', icon: null, deleted_at: new Date().toISOString(),
    purge_at: new Date(Date.now() + KEPT_MS).toISOString() };
  const app = await ui(t, { invoke: (sub) => sub === '/deleted?library=public' ? [gone]
    : sub.startsWith('/deleted?library=') ? [] : sub.startsWith('/public') ? { notes: [], has_more: false } : undefined });
  const binRow = () => app.doc.querySelector('.fn-finder-column[data-column="0"] .fn-finder-bin .fn-finder-row');
  assert.equal(binRow(), null);
  app.doc.querySelectorAll('[role="tab"]')[1].click();
  await until(() => binRow());
  binRow().click();
  await until(() => app.doc.querySelector('[data-bin] .fn-finder-row')?.textContent.includes('Public plan'));
});

test('Recently deleted sits at the foot of the library while it holds a note, and recovers it or deletes it permanently', async (t) => {
  const gone = { id: '33333333-3333-4333-8333-333333333333', title: 'Old plan', icon: null, deleted_at: new Date().toISOString(),
    purge_at: new Date(Date.now() + KEPT_MS).toISOString() };
  let bin = [gone];
  const app = await ui(t, { invoke: (sub, init) => {
    if (sub === '/deleted' && init?.method === 'POST') {
      bin = []; return init.body.action === 'recover' ? { ...gone } : { deleted: true };
    }
    if (sub === '/deleted?library=private') return bin;
    if (sub.startsWith('/deleted?id=')) return { ...gone, content: '# Kept text', properties: [], updated_at: gone.deleted_at };
  } });
  const binRow = () => app.doc.querySelector('.fn-finder-column[data-column="0"] .fn-finder-bin .fn-finder-row');
  const row = () => app.doc.querySelector('[data-bin] .fn-finder-row');
  assert.equal(app.doc.querySelectorAll('.fn-scope-tab').length, 2);
  await until(() => binRow()); binRow().click(); await until(() => row()?.textContent.includes('Old plan'));
  assert.equal(binRow().getAttribute('aria-current'), 'true');
  assert.equal(app.doc.querySelector('.fn-finder-crumb[aria-current="location"]').textContent, 'Recently Deleted');
  assert.match(app.doc.querySelector('.fn-finder-preview .fn-preview-empty').textContent, /30 days/);
  row().click(); await until(() => app.doc.querySelector('.fn-finder-preview .fn-markdown h1')?.textContent === 'Kept text');
  const meta = visible(app.doc.querySelector('.fn-finder-preview .fn-preview-meta').textContent);
  assert.match(meta, /^Deleted Today .*Deleted permanently on /);
  app.click('Recover');
  await until(() => app.calls.some((call) => call.sub === '/deleted' && call.body?.action === 'recover' && call.body.id === gone.id));
  await until(() => app.doc.querySelector('[data-bin] .fn-finder-empty')?.textContent === 'No deleted notes');

  bin = [gone];
  app.doc.querySelector('.fn-finder-toolbar .fn-refresh').click(); await until(() => row());
  assert.deepEqual((await app.menu('Old plan')).map((item) => item.textContent), ['Recover', 'Delete Permanently']);
  [...app.doc.querySelectorAll('.fn-context-menu [role="menuitem"]')].at(-1).click();
  await until(() => app.calls.some((call) => call.sub === '/deleted' && call.body?.action === 'delete'));
  assert.match(visible(app.confirmations.at(-1).message), /Delete “Old plan” permanently/);
  await until(() => !row());
  // Once empty and left, it steps out of the library.
  app.doc.querySelector('.fn-finder-crumb').click(); await until(() => !binRow());
});

test('a trip holding a snapshot of the note can only be opened from the library, not removed', async (t) => {
  const app = await ui(t, { invoke: (sub, init) => {
    if (sub === '/trip' && init.body.action === 'links') {
      return [{ id: 10, title: 'Japan trip', mode: 'live' }, { id: 20, title: 'Korea', mode: 'snapshot' }];
    }
  } });
  await app.open();
  app.doc.querySelector('.fn-reader-share').click(); await until(() => app.doc.querySelector('.fn-linked-trip-list'));
  const rows = [...app.doc.querySelectorAll('.fn-linked-trip-list li')];
  assert.equal(removal(rows[0], 'Japan trip') !== undefined, true);
  assert.equal(removal(rows[1], 'Korea'), undefined);
  assert.match(rows[1].textContent, /Snapshot/);
  removal(rows[0], 'Japan trip').click();
  await until(() => app.calls.some((call) => call.sub === '/trip' && call.body?.action === 'unlink'));
  assert.equal(JSON.stringify(app.calls.find((call) => call.body?.action === 'unlink').body),
    JSON.stringify({ action: 'unlink', trip_id: 10, note_id: app.note().id, mode: 'live' }));
  // Opening leads to the trip's own page of notes, which asks for the note chosen here.
  await until(() => !app.doc.querySelector('.fn-linked-trip-open').disabled);
  app.doc.querySelectorAll('.fn-linked-trip-open')[1].click(); await until(() => app.calls.some((call) => call.navigate));
  assert.equal(app.calls.find((call) => call.navigate).navigate, '/trips/20?tab=plugin%3Afieldnotes-trip');
  assert.equal(app.calls.find((call) => call.body?.action === 'open_note').body.note_id, app.note().id);
  const answers = { list: { trip: { id: 20, title: 'Korea' }, notes: [app.note()] }, take_note: { note_id: app.note().id } };
  const trip = await ui(t, { trip: true, invoke: (sub, init) => sub === '/trip' ? answers[init.body.action] ?? [] : undefined });
  await until(() => trip.doc.querySelector('.fn-layout-reader .fn-markdown h1'));
});

test('a trip keeps what its editors remove in its own Recently deleted, and brings it back', async (t) => {
  const now = new Date().toISOString(); const end = new Date(Date.now() + KEPT_MS).toISOString();
  const copy = { id: '44444444-4444-4444-8444-444444444444', title: 'Kyoto copy', mode: 'snapshot', deleted_at: now, purge_at: end };
  const gone = { id: '55555555-5555-4555-8555-555555555555', title: null, mode: 'live', unavailable: true, deleted_at: now, purge_at: end };
  let bin = [copy, gone];
  const app = await ui(t, { trip: true, invoke: (sub, init) => {
    const action = init?.body?.action;
    if (sub !== '/trip') return undefined;
    if (action === 'deleted' && init.body.note_id) return { ...copy, content: '# Temples', properties: [], updated_at: now };
    if (action === 'deleted') return bin;
    if (action === 'deleted_recover') { bin = [gone]; return { ...copy, mode: 'snapshot' }; }
  } });
  const binRow = () => app.doc.querySelector('.fn-finder-bin .fn-finder-row');
  await until(() => binRow()); binRow().click();
  await until(() => app.doc.querySelectorAll('[data-bin] .fn-finder-row').length === 2);
  assert.deepEqual([...app.doc.querySelectorAll('[data-bin] .fn-finder-row')].map((row) => row.textContent),
    ['Kyoto copy', 'Reference unavailable']);
  assert.match(app.doc.querySelector('.fn-finder-preview .fn-preview-empty').textContent, /removed from this trip/);
  app.doc.querySelector('[data-bin] .fn-finder-row').click();
  await until(() => app.doc.querySelector('.fn-finder-preview .fn-markdown h1')?.textContent === 'Temples');
  assert.match(visible(app.doc.querySelector('.fn-finder-preview .fn-preview-meta').textContent), /^Removed Today /);
  assert.match(app.doc.querySelector('.fn-finder-preview .fn-note-mode').textContent, /Snapshot/);
  app.click('Recover');
  await until(() => app.calls.some((call) => call.body?.action === 'deleted_recover' && call.body.trip_id === 10
    && call.body.note_id === copy.id));
  await until(() => app.doc.querySelectorAll('[data-bin] .fn-finder-row').length === 1);
});

const BUSY = { error: 'Fieldnotes is busy. Try again in a moment.', status: 503 };
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
const PAIR = [1, 2].map((n) => ({ id: `7777777${n}-7777-4777-8777-777777777777`, title: `Note${n}`, owner_id: 1, visibility: 'private',
  version: 1, can_edit: true, updated_at: '2026-09-21', mode: 'live', content: `body ${n}` }));
// A library, or with `trip` a trip, of these notes; `answer` comes first.
const holding = (t, answer = () => undefined, { notes = PAIR, ...options } = {}) => ui(t, { briefly: true, ...options, notes,
  invoke: (sub, init, doc) => { const action = sub === '/trip' ? init.body.action : null;
    return answer(action ? `trip ${action}` : sub, init?.body, doc) ?? (sub.startsWith('/notes') ? { notes, has_more: false }
      : sub.startsWith('/note?') ? notes.find((note) => sub.includes(note.id))
        : action === 'list' ? { trip: { id: 10, title: 'Japan trip' }, notes }
          : ['folders', 'deleted', 'comments'].includes(action) ? [] : undefined); } });
const rowOf = (app, title, within = '') => [...app.doc.querySelectorAll(`${within} .fn-finder-row`)]
  .find((row) => row.textContent.includes(title));
async function chooseBoth(app) {
  await until(() => rowOf(app, 'Note2')); rowOf(app, 'Note1').click(); await until(() => rowOf(app, 'Note1').hasAttribute('aria-current'));
  rowOf(app, 'Note2').dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, metaKey: true }));
  await until(() => app.doc.querySelector('.fn-preview-selection'));
}
async function toBeside(app, title) {
  rowOf(app, title, '.fn-mini-finder').click(); await until(() => app.doc.querySelector('.fn-detail-header h2')?.textContent === title);
}
const undo = async (app) => { await until(() => app.doc.querySelector('.fn-toast[data-show] .fn-toast-action'));
  app.doc.querySelector('.fn-toast-action').click(); };
const alerted = (app) => visible(app.doc.querySelector('.fn-error')?.textContent ?? '');

test('Don’t Load changes only its own', async (t) => {
  const picture = 'https://images.example.test/a.png'; const image = `![mine](${picture})`; const look = `[Look](${SITE} "mention")`;
  const table = (...cells) => `Top\n\n| A | B |\n| --- | --- |\n| ${cells.join(' | ')} |\n\nEnd`;
  const plain = look.replace('mention', 'mention plain'); const unread = `[mine](${picture})`;
  for (const [content, at, after] of [
    [table(`[Plain](${SITE})`, look), 0, table(`[Plain](${SITE})`, plain)], [table(look, look), 1, table(look, plain)],
    [`${table(look)}\n\n${table(look)}`, 1, `${table(look)}\n\n${table(plain)}`],
    [table(`\`${look}\``, look), 0, table(`\`${look}\``, plain)], [table(image, image), 1, table(image, unread)],
    [`Top\n\n> [!tip] Look\n> ${look} and ${look}\n\nEnd`, 1, `Top\n\n> [!tip] Look\n> ${look} and ${plain}\n\nEnd`],
    // Nothing in an embedded note is written here, so its notice offers no such choice.
    [`Top\n\n![[${KYOTO}]]\n\n${image}\n\nEnd`, 0, `Top\n\n![[${KYOTO}]]\n\n${unread}\n\nEnd`]]) {
    const app = await ui(t, { note: { content }, references: linkToKyoto('Kyoto', `![theirs](${picture})`), invoke: (sub, init) =>
      sub === '/assets' ? { rest: [], images: init.body.sources.map((source) => ({ source, error: 'x', status: 403,
        params: { host: 'images.example.test' } })) }
        : found({ title: '', description: '', image: null, icon: null, blocked: 'site.example.test' })(sub, init) });
    const { view, caret, content: editor } = await openEditor(app); caret('End');
    const embedded = content.includes('[[') ? 1 : 0; const looks = [...content.matchAll(/!\[mine|"mention"(?!\)`)/g)].length;
    await until(() => editor.querySelectorAll('.fn-blocked').length === looks + embedded);
    assert.equal(editor.querySelectorAll('[data-unload]').length, looks);
    editor.querySelectorAll('[data-unload]')[at].click(); assert.equal(view.state.doc.toString(), after);
  }
});

test('nothing stays from another note', async (t) => {
  const down = new Set(); const mei = { user_id: 5, role: 'editor', user: { id: 5, display_name: 'Mei' } };
  const app = await holding(t, (route, body) => {
    const id = body?.note_id ?? new URLSearchParams(route.split('?')[1]).get('note_id'); const name = route.split('?')[0];
    if (down.has(name)) return BUSY;
    if (name === '/collaborators') return { collaborators: id === PAIR[0].id ? [mei] : [], candidates: [{ id: 6, display_name: 'Ari' }] };
    if (name === '/backlinks') return { notes: id === PAIR[0].id ? [{ id: KYOTO, title: 'Kyoto', snippet: 'x' }] : [], mentions: [] };
    if (name === 'trip links') return id === PAIR[0].id ? [{ id: 10, title: 'Autumn trip', mode: 'live' }] : [];
    if (name === '/save') return { ...PAIR[1], ...body, id: body.new_id };
  });
  const modal = () => app.doc.querySelector('.fn-presence:not([data-leaving]) .fn-share-modal');
  const backlinks = () => app.doc.querySelector('.fn-backlinks');
  const retry = (root) => [...root.querySelectorAll('.fn-unread button')].forEach((button) => button.click());
  await app.open('Note1'); await until(() => /Kyoto/.test(backlinks()?.textContent));
  // What could not be read is said and asked for again, not shown as nothing, nor as the last note's.
  ['/collaborators', '/backlinks', 'trip links'].forEach((name) => down.add(name)); await toBeside(app, 'Note2');
  await until(() => /could not be read/.test(backlinks()?.textContent)); assert.doesNotMatch(backlinks().textContent, /Kyoto/);
  await until(() => app.doc.querySelector('.fn-layout').getAttribute('aria-busy') === 'false');
  app.click('Sharing'); await until(() => modal()?.querySelectorAll('.fn-unread').length === 2);
  assert.doesNotMatch(modal().textContent, /Mei|Autumn trip|No people available/);
  assert.equal(modal().querySelector('.fn-collaborator-list'), null);
  down.clear(); retry(modal()); retry(backlinks());
  await until(() => /Ari/.test(modal().textContent) && !app.doc.querySelector('.fn-unread')); assert.equal(backlinks(), null);
  modal().querySelector('.fn-modal-close').click(); await until(() => !modal());
  // A new note saved after reading one has none of its links or trips either.
  await toBeside(app, 'Note1'); await until(() => backlinks());
  app.doc.body.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
  await until(() => app.doc.querySelector('.fn-palette-list [role="option"]'));
  app.doc.querySelector('.fn-palette-list [role="option"]').click(); await until(() => app.doc.querySelector('#title'));
  app.input('#title', 'Fresh'); app.click('Save Note');
  await until(() => app.doc.querySelector('.fn-detail-header h2')?.textContent === 'Fresh');
  assert.equal(backlinks(), null); app.click('Sharing'); await until(() => modal());
  assert.doesNotMatch(modal().textContent, /Mei|Autumn trip/);
});

test('late comments stay with their note', async (t) => {
  let answer; let hold = false; const said = (id) => [{ id: `0000000${id[7]}-0000-4000-8000-000000000001`, parent_id: null, author_id: 1,
    author: { id: 1, display_name: 'Avery' }, body: `about ${id[7]}`, quote: null, created_at: '2026-10-23T08:00:00Z',
    updated_at: '2026-10-23T08:00:00Z', resolved_at: null }];
  const app = await holding(t, (route, body) => route !== 'trip comments' ? undefined
    : hold && body.note_id === PAIR[0].id ? new Promise((resolve) => { answer = () => resolve(said(body.note_id)); })
      : said(body.note_id), { trip: true });
  const { setInterval: real } = app.window; app.window.setInterval = (run, ms) => real(run, ms === 30000 ? 30 : ms);
  await app.open('Note1'); hold = true; await until(() => answer); app.window.setInterval = real;
  await toBeside(app, 'Note2'); await until(() => /about 2/.test(app.doc.querySelector('.fn-side-panels').textContent));
  answer(); await settle(); assert.doesNotMatch(app.doc.querySelector('.fn-side-panels').textContent, /about 1/);
  // A comment that could not be sent leaves those still being read to arrive.
  let arrive; const slow = await holding(t, (route, body) => route === 'trip comment_add' ? { error: 'No.', status: 403 }
    : route === 'trip comments' ? new Promise((resolve) => { arrive = () => resolve(said(body.note_id)); }) : undefined, { trip: true });
  await slow.open('Note1'); await until(() => arrive); const panel = slow.doc.querySelector('.fn-side-panels');
  slow.input('.fn-side-panels textarea', 'Hello'); panel.querySelector('textarea').closest('form')
    .dispatchEvent(new slow.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => /No\./.test(alerted(slow))); arrive(); await until(() => /about 1/.test(panel.textContent));
});

test('Retry asks for what holds it', async (t) => {
  const picture = 'https://images.example.test/a.png'; let allowed = false; let down = true;
  const old = `![old](${picture}?old) [[${KYOTO}|name then]]`;
  const version = { id: 'v1', edited_at: '2026-09-20T08:00:00Z', editors: [], title: 'Note1' };
  const app = await holding(t, (route, body) => {
    if (route.startsWith('/history')) return { current: version, versions: [version] };
    if (route.startsWith('/version')) return { ...version, properties: [], icon: null, content: old };
    if (route === '/references') return down ? BUSY : { references: [{ reference: KYOTO, id: KYOTO, title: 'Kyoto' }], rest: [] };
    return route === '/assets' ? { rest: [], images: body.sources.map((source) => allowed ? { source, data_url: PREVIEW.image }
      : { source, error: 'x', status: 403, params: { host: 'images.example.test' } }) } : undefined;
  }, { notes: [{ ...PAIR[0], content: `![p](${picture})` }] });
  const pressed = async (root, address) => {
    const retry = () => app.doc.querySelector(`${root} [data-unload="${address}"]`)?.previousSibling;
    await until(retry); allowed = true; assert.equal(retry().textContent, 'Retry'); retry().click();
    await until(() => app.doc.querySelector(`${root} .fn-markdown img[src^="data:"]`)); allowed = false; };
  await until(() => rowOf(app, 'Note1')); rowOf(app, 'Note1').click(); await pressed('.fn-preview', picture);
  assert.equal(app.calls.some((call) => call.sub === '/previews'), false);
  await app.open('Note1'); app.click('Version History'); await until(() => app.doc.querySelectorAll('.fn-history-entry').length === 2);
  app.doc.querySelectorAll('.fn-history-entry')[1].click(); await pressed('.fn-history-reader', `${picture}?old`);
  assert.equal(app.calls.filter((call) => call.sub === '/assets').at(-1).body.version_id, 'v1');
  down = false; await undo(app); await until(() => app.doc.querySelector('.fn-history-reader .fn-markdown a')?.textContent === 'Kyoto');
});

test('Refresh finishes a first load', async (t) => {
  const refreshed = async (route, answer, options) => { let down = true;
    const app = await holding(t, (asked, body) => down && asked === route ? BUSY : answer?.(asked, body), options);
    if (route === 'trip list') await until(() => /busy — retrying/.test(app.doc.querySelector('.fn-toast')?.textContent));
    await until(() => /busy/.test(alerted(app))); await settle();
    if (/can_edit|days|folders/.test(route)) assert.ok(rowOf(app, 'Note2'), route);
    down = false; app.click('Refresh'); return app; };
  // Whatever else fails, the notes a trip lists are shown.
  for (const route of ['trip list', 'trip take_note', 'trip can_edit', 'trip days', 'trip folders']) {
    const app = await refreshed(route, undefined, { trip: true });
    await until(() => button(app, 'Add from Library…')); await until(() => rowOf(app, 'Note2')); assert.equal(alerted(app), '');
  }
  // What a trip staged is taken last, so it is still there when the rest can be read.
  let staged = { tripId: 10, tripFolderId: null, title: 'Japan trip', wants: 'library' };
  const sent = await refreshed('/trips', (route) => { if (route !== '/trip-intent') return undefined;
    const taken = staged; staged = null; return taken; });
  await until(() => sent.doc.querySelector('.fn-library-picker'));
  const session = new Map(); const first = await ui(t, { session }); await first.newNote(); first.input('#title', 'Kept words');
  await until(() => [...session.keys()].some((key) => /draft/.test(key)));
  const back = await refreshed('/trips', undefined, { session });
  await until(() => back.doc.querySelector('#title')?.value === 'Kept words');
});

test('a trip page works with an older Fieldnotes', async (t) => {
  const folder = { id: '22222222-2222-2222-2222-222222222222', parent_id: null, name: 'Kansai', visibility: 'private', role: 'editor',
    can_manage: true };
  const removed = { id: '33333333-3333-4333-8333-333333333333', title: 'Removed', mode: 'live', deleted_at: '2026-12-30T08:00:00Z',
    purge_at: '2027-01-29T08:00:00Z' };
  for (const [older, edits] of [[true, true], [true, false], [false, true]]) {
    const app = await holding(t, (route) => route === 'trip folders' ? [folder] : route === 'trip deleted' && edits ? [removed]
      : route === 'trip can_edit' && !edits ? { error: 'No.', status: 403 } : undefined, { trip: true, older });
    await until(() => rowOf(app, 'Kansai')); assert.equal(alerted(app), '');
    assert.equal(Boolean(button(app, 'Add from Library…')), edits);
    assert.equal(/Recently deleted/i.test(app.doc.querySelector('.fn-finder-card').textContent), edits);
    // Searching reads the notes alone.
    const from = app.calls.length; app.input('#search', 'Note');
    app.doc.querySelector('#search').closest('form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => /Results for/.test(app.doc.body.textContent)); await settle();
    const asked = app.calls.slice(from).filter((call) => call.sub === '/trip').map((call) => [call.body.action, Boolean(call.body.page)]);
    assert.deepEqual(asked, [['list', false]]); assert.ok(button(app, 'Clear Search'));
  }
});

test('links are asked for together', async (t) => {
  const ids = Array.from({ length: 140 }, (_, at) => `${10000000 + at}-1111-4111-8111-111111111111`);
  for (const trip of [false, true]) {
    let down = true; const app = await holding(t, (route, body) => {
      if (route !== '/references' && route !== 'trip reference') return undefined;
      // An answer takes as many as it has room for and leaves the rest to be asked for again.
      return down ? BUSY : { references: body.refs.slice(0, 60).map((reference) => ({ reference, id: reference, title: 'Current' })),
        rest: body.refs.slice(60) };
    }, { trip, notes: [{ ...PAIR[0], content: ids.map((id) => `[[${id}|old name]]`).join('\n\n') }] });
    const asked = () => app.calls.filter((call) => call.sub === '/references' || call.body?.action === 'reference').length;
    await until(() => rowOf(app, 'Note1')); rowOf(app, 'Note1').click();
    await until(() => /Some links could not be read/.test(app.doc.querySelector('.fn-toast[data-show]')?.textContent));
    assert.equal(asked(), 4); down = false; await undo(app);
    await until(() => app.doc.querySelectorAll('.fn-preview a[href^="fieldnotes://"]').length === ids.length);
    assert.equal(app.doc.querySelector('.fn-preview a').textContent, 'Current'); assert.equal(asked(), 7);
  }
});

test('a batch says where it stopped', async (t) => {
  const folder = { id: 'f1', owner_id: 1, parent_id: null, name: 'Osaka', visibility: 'private', role: 'editor', public_path: false,
    can_manage: true };
  for (const [name, trip] of [['delete', false], ['delete', true], ['move', false]]) {
    const done = new Set(); let down = true; let brief = true; const left = PAIR.map((note) => ({ ...note }));
    const app = await holding(t, (route, body) => {
      if (route === '/folders') return [folder];
      if (route === '/notes' || route.startsWith('/notes?')) return { notes: left.filter((note) => !done.has(note.id) || name === 'move') };
      if (route === 'trip list') return { trip: { id: 10, title: 'Japan trip' }, notes: left.filter((note) => !done.has(note.id)) };
      if (!['/archive', 'trip unlink', '/folder'].includes(route) || body.action === 'collaborators') return undefined;
      const id = body.note_id ?? body.id; if (id === PAIR[1].id && down) return BUSY;
      if (brief) { brief = false; return BUSY; }
      done.add(id); if (name === 'move') left.find((note) => note.id === id).folder_id = 'f1'; return { ok: true };
    }, { trip });
    await chooseBoth(app);
    if (name === 'delete') app.click(trip ? 'Remove from Trip' : 'Delete');
    else {
      const data = { setData() {}, setDragImage() {} };
      const drag = (node, type) => { const event = new app.window.Event(type, { bubbles: true, cancelable: true });
        event.dataTransfer = data; node.dispatchEvent(event); };
      drag(rowOf(app, 'Note1'), 'dragstart'); await settle(20); drag(rowOf(app, 'Osaka'), 'dragover'); drag(rowOf(app, 'Osaka'), 'drop');
    }
    await until(() => /Not finished: Note2\. Fieldnotes is busy/.test(alerted(app))); assert.deepEqual([...done], [PAIR[0].id]);
    if (name === 'move') { await until(() => app.doc.querySelector('.fn-toast')?.textContent.includes('Moved to folder.')); continue; }
    await until(() => !rowOf(app, 'Note1') && rowOf(app, 'Note2'));
    // The note left over is tried again as it now stands, and Undo brings back the one that went.
    await undo(app); await until(() => app.calls.some((call) => ['recover', 'deleted_recover'].includes(call.body?.action)));
    assert.deepEqual(app.calls.filter((call) => /recover/.test(call.body?.action))
      .map((call) => call.body.id ?? call.body.note_id), [PAIR[0].id]);
  }
});

test('imports wait out a busy spell', async (t) => {
  const made = []; const saved = new Map(); const refused = new Set();
  const app = await holding(t, (route, body) => {
    if (route === '/folders') return made;
    const once = (key) => !refused.has(key) && refused.add(key);
    if (route === '/folder') {
      if (made.some((folder) => folder.name === body.name && folder.parent_id === body.parent_id)) return { error: 'Exists', status: 409 };
      const folder = { id: `f${made.length}`, owner_id: 1, parent_id: body.parent_id, name: body.name, visibility: 'private',
        role: 'editor' };
      made.push(folder); return once(body.name) ? BUSY : folder;
    }
    if (route !== '/save') return undefined;
    // Refused after it was stored, as a busy spell may come at any point.
    saved.set(body.new_id, body); return once(body.title) ? BUSY : { ...PAIR[0], ...body, id: body.new_id };
  });
  const input = app.doc.querySelector('input[webkitdirectory]') ?? app.doc.querySelectorAll('input[type="file"]')[1];
  const file = (path, text) => { const made = new app.window.File([text], path.split('/').at(-1));
    Object.defineProperty(made, 'webkitRelativePath', { value: path }); made.text = async () => text; return made; };
  Object.defineProperty(input, 'files', { value: [file('Vault/One.md', 'See [[Two]]'), file('Vault/Sub/Two.md', 'Tea')] });
  input.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await until(() => /Imported 2 notes/.test(visible(app.doc.querySelector('.fn-toast')?.textContent ?? '')));
  assert.equal(alerted(app), ''); assert.deepEqual(made.map((folder) => [folder.name, folder.parent_id]), [['Vault', null], ['Sub', 'f0']]);
  const [one, two] = ['One', 'Two'].map((title) => [...saved.values()].find((note) => note.title === title));
  assert.equal(saved.size, 2); assert.deepEqual([one.content, two.content], [`See [[${two.new_id}|Two]]`, 'Tea']);
});

test('a refused read stops nothing else', async (t) => {
  // Recently Deleted cannot be read, and the other library's notes show all the same.
  let down = false; const library = await holding(t, (route) => route.startsWith('/deleted') && down ? BUSY
    : route.startsWith('/public') ? { notes: [{ ...PAIR[1], title: 'Shared', visibility: 'public' }], has_more: false } : undefined);
  down = true; library.click('Public Library'); await until(() => rowOf(library, 'Shared'));
  assert.equal(library.doc.querySelector('[role="tab"][aria-selected="true"]').textContent, 'Public Library');
  // A card not read the first time is asked for again as writing goes on.
  let lost = true; const app = await ui(t, { note: { content: `[G](${SITE} "bookmark")\n\nEnd` }, invoke: (sub, init) =>
    sub !== '/previews' ? undefined : lost ? Promise.reject(new Error('lost')) : found(PREVIEW)(sub, init) });
  const { view, content } = await openEditor(app); await settle(); lost = false;
  view.dispatch({ changes: { from: view.state.doc.length, insert: ' more' }, userEvent: 'input.type' });
  await until(() => content.querySelector('.fn-link-card')?.textContent.includes(PREVIEW.description));
});

test('a small Finder follows its note', async (t) => {
  const [japan, busan] = ['Japan', 'Busan'].map((name, at) => ({ id: `f${at}`, owner_id: 1, parent_id: null, name, visibility: 'private',
    role: 'editor', public_path: false, can_manage: true }));
  const app = await holding(t, (route) => route === '/folders' ? [japan, busan] : undefined, { references: linkToKyoto('Other'),
    notes: [{ ...PAIR[0], folder_id: japan.id, content: `[[${KYOTO}|Other]]` },
      { ...PAIR[1], id: KYOTO, title: 'Other', folder_id: busan.id }] });
  await until(() => rowOf(app, 'Japan')); rowOf(app, 'Japan').click(); await app.open('Note1');
  app.doc.querySelector('.fn-note-browser [aria-label="Back to Parent Folder"]').click();
  await until(() => rowOf(app, 'Busan', '.fn-mini-finder')); await until(() => app.doc.querySelector('.fn-markdown a'));
  app.doc.querySelector('.fn-markdown a').click();
  await until(() => rowOf(app, 'Other', '.fn-mini-finder')?.getAttribute('aria-current') === 'page');
});

test('a phone’s plugin page keeps clear of TREK’s chrome itself only on a host older than 5.1.4', async (t) => {
  const phone = { surface: 'plugin-page', formFactor: 'phone' };
  for (const [trek, legacy] of [['5.1.3', true], ['5.0.0-pre.1', true], ['5.1.4', false], ['5.2.0', false], [null, false]]) {
    const app = await ui(t, { viewport: phone, invoke: (sub) => (sub === '/host' ? { trek } : undefined) });
    await until(() => app.calls.some((call) => call.sub === '/host'));
    if (!legacy) await new Promise((resolve) => setTimeout(resolve, 20));
    await until(() => app.doc.documentElement.hasAttribute('data-legacy-host') === legacy);
  }
  // Only the phone's plugin page asks: a desktop page and a trip tab never run under TREK's chrome.
  for (const viewport of [{ surface: 'plugin-page', formFactor: 'desktop' }, { surface: 'trip-tab', formFactor: 'phone' }]) {
    const app = await ui(t, { viewport, trip: viewport.surface === 'trip-tab' });
    assert.ok(!app.calls.some((call) => call.sub === '/host'));
  }
});
