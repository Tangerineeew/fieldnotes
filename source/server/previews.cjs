'use strict';

const { previewKey, siteOf } = require('../shared/links.cjs');
const { sniff } = require('./assets.cjs');
const { TIMEOUT_MS } = require('./fetch.cjs');
const { assetBatch, maxImageBytes } = require('../shared/limits.json');

const PAGE_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const JSON_TYPES = new Set(['application/json']);
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
  'image/x-icon', 'image/vnd.microsoft.icon']);
// Titles and pictures are announced in a page's head, so its start is all that is read.
const PAGE_BYTES = 512 * 1024;
const JSON_BYTES = 64 * 1024;
const COVER_BYTES = 256 * 1024;
const ICON_BYTES = 32 * 1024;
const TAG_CHARS = 4096;
const MAX_TAGS = 300;
// Everything kept about other websites together, next to the 128 MB for uploads and 32 MB for versions of the 256 MB TREK
// gives a plugin's database.
const STORED_BYTES = 16 * 1024 * 1024;
const UNUSED_GRACE_MS = 24 * 60 * 60 * 1000;
// A picture may change at the same address, as a webcam's does, so one shown after this long is asked for again.
const PICTURE_FRESH_MS = 60 * 60 * 1000;
// A picture arrives as base64. The first few of a batch go ahead alone: as many of the largest as the cache has room for.
const pictureChars = (bytes) => bytes * 4 / 3;
const AHEAD = Math.floor(STORED_BYTES / pictureChars(maxImageBytes));
// Texts are searched for links this many characters at a time, which TREK hands over well within the time it gives a query.
const SCAN_CHARS = 4 * 1024 * 1024;
const HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; Fieldnotes link preview)' };

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', copy: '©', reg: '®', trade: '™' };
const decodeEntities = (value) => value.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (match, decimal, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? match;
  const code = decimal ? Number(decimal) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
});
// Another site's words are kept as one plain line: no control or direction characters, nor the private-use ones a note's page
// marks its own places with.
const plain = (value, max) => {
  const line = String(value ?? '').replace(/[\p{Cc}\p{Co}\p{Cs}\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : line;
};

function decodePage(bytes, contentType) {
  const named = /charset=["']?([\w-]+)/i;
  const charset = named.exec(contentType)?.[1] || named.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1] || 'utf-8';
  try { return new TextDecoder(charset).decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

// What a page's head says of it. Tags are looked at one bounded slice at a time, so no page can make this slow.
function pageFields(html) {
  const meta = {}; const icons = []; let title = ''; let tags = 0;
  for (let at = html.indexOf('<'); at >= 0 && tags < MAX_TAGS; at = html.indexOf('<', at + 1)) {
    const kind = /^<(meta|link|title)(?=[\s/>])/i.exec(html.slice(at, at + 8))?.[1].toLowerCase();
    if (!kind) continue;
    tags += 1; const slice = html.slice(at, at + TAG_CHARS);
    if (kind === 'title') { title ||= /^<title[^>]*>([^<]*)/i.exec(slice)?.[1] || ''; continue; }
    const tag = /^<(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(slice)?.[0];
    if (!tag) continue;
    // A name is matched only from its start, or one long word would be tried from every letter.
    const attributes = Object.fromEntries([...tag.matchAll(/(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)]
      .map(([, name, double, single, bare]) => [name.toLowerCase(), decodeEntities(double ?? single ?? bare)]));
    if (kind === 'meta') meta[(attributes.property || attributes.name || '').toLowerCase()] ??= attributes.content;
    else if (attributes.href && /(?:^|\s)(?:apple-touch-)?icon(?:\s|$)/i.test(attributes.rel || '')
      && !/svg/i.test(`${attributes.type} ${attributes.href}`)) icons.push(attributes.href);
  }
  return { title: meta['og:title'] || meta['twitter:title'] || decodeEntities(title),
    description: meta['og:description'] || meta.description || meta['twitter:description'],
    image: meta['og:image:secure_url'] || meta['og:image'] || meta['twitter:image'], icon: icons[0] };
}

// Where a site tells about a video or a post to anyone who asks. Bilibili and Xiaohongshu have no such place that answers, so
// nothing is asked of them. `data` finds the answer in a page that carries it in a script.
const SOURCES = {
  youtube: ({ id }) => ({ url: `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(
    `https://www.youtube.com/watch?v=${id}`)}`,
    fields: ({ title }) => ({ title, image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` }) }),
  vimeo: ({ id }) => ({ url: `https://vimeo.com/api/oembed.json?width=480&url=${encodeURIComponent(`https://vimeo.com/${id}`)}`,
    fields: ({ title, thumbnail_url: image }) => ({ title, image }) }),
  douyin: ({ id }) => ({ url: `https://open.douyin.com/api/douyin/v1/video/get_iframe_by_video?video_id=${id}`,
    fields: ({ data }) => ({ title: data?.video_title }) }),
  // Its oEmbed gives neither. This address does, for videos and photo posts alike; the page is half a megabyte.
  tiktok: ({ id }) => ({ url: `https://www.tiktok.com/@/video/${id}`, maxBytes: 2 * PAGE_BYTES,
    data: /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]{0,200}>([^]*?)<\/script>/,
    fields: ({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: { desc, video } }, shareMeta } } }) =>
      ({ title: desc || shareMeta?.title, image: video?.zoomCover?.['480'] || video?.cover }) }),
};

// Other websites as notes show them: what a page says of itself, and pictures. All of it is a cache, kept in one table.
// `shownIn` gives the kept addresses a text shows, which decides both what readers get and what may go.
function createPreviews({ fail, fetchPublic, shownIn }) {
  // A picture counts only as what its bytes say it is.
  async function picture(address, maxBytes, signal) {
    const { bytes } = await fetchPublic(address, { accept: 'image/*', types: PICTURE_TYPES, maxBytes, headers: HEADERS, signal });
    const type = bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])) ? 'image/x-icon' : sniff(bytes);
    return type?.startsWith('image/') ? `data:${type};base64,${bytes.toString('base64')}` : fail(415, 'Unsupported image.');
  }

  async function siteFields(known, address, signal) {
    let found = known;
    if (!SOURCES[found.site]) return null;
    if (!found.id && found.video) {
      const { url } = await fetchPublic(address, { accept: '*/*', types: PAGE_TYPES, maxBytes: 0, headers: HEADERS, signal,
        until: (next) => { const at = siteOf(next.href); return at?.id || at?.video === false; } });
      found = siteOf(url.href);
    }
    const source = found?.id && SOURCES[found.site]?.(found);
    if (!source) return null;
    const { data, maxBytes = JSON_BYTES } = source;
    const { bytes } = await fetchPublic(source.url, { accept: data ? 'text/html' : 'application/json',
      types: data ? PAGE_TYPES : JSON_TYPES, maxBytes, headers: HEADERS, signal });
    const text = bytes.toString('utf8');
    return source.fields(JSON.parse(data ? data.exec(text)[1] : text));
  }

  // Everything about one address within one time limit, or null: a site that refuses or says nothing is ordinary. `blocked` names
  // the site an admin would have to allow for the title or the cover.
  async function look(address) {
    const signal = AbortSignal.timeout(TIMEOUT_MS); const known = siteOf(address); let blocked = null;
    const refused = (error) => { blocked ??= error.params?.host ?? null; return null; };
    try {
      let fields; let base = address;
      if (known) fields = await siteFields(known, address, signal);
      else {
        const page = await fetchPublic(address,
          { accept: 'text/html', types: PAGE_TYPES, maxBytes: PAGE_BYTES, cut: true, headers: HEADERS, signal });
        base = page.url.href; fields = pageFields(decodePage(page.bytes, page.contentType));
        fields.icon ||= '/favicon.ico';
      }
      if (!fields) return null;
      const shown = async (at, maxBytes) => (at ? picture(new URL(at, base).href, maxBytes, signal) : null);
      const [image, icon] = await Promise.all([shown(fields.image, COVER_BYTES).catch(refused),
        shown(fields.icon, ICON_BYTES).catch(() => null)]);
      const preview = { title: plain(fields.title, 200), description: plain(fields.description, 300), image, icon, blocked };
      return preview.title || preview.image ? preview : null;
    } catch (error) { refused(error); return blocked && { title: '', description: '', image: null, icon: null, blocked }; }
  }

  // Every kept address some note, snapshot or kept version shows.
  async function shownUrls(ctx) {
    const urls = new Set();
    for (const table of ['notes', 'trip_note_snapshots', 'note_versions']) {
      for (let from = 0, chars = SCAN_CHARS; chars >= SCAN_CHARS;) {
        const rows = await ctx.db.query(`SELECT at, content FROM (SELECT rowid AS at, content,
          SUM(length(content)) OVER (ORDER BY rowid) - length(content) AS ahead FROM ${table}
          WHERE rowid > ? AND instr(content, '](') > 0) WHERE ahead < ?`, from, SCAN_CHARS);
        for (const { content } of rows) for (const url of shownIn(content)) urls.add(url);
        chars = rows.reduce((total, { content }) => total + content.length, 0); from = rows.at(-1)?.at;
      }
    }
    return urls;
  }

  // Runs `clean`, whose failure costs nobody anything: what it would have removed goes the next time.
  const quietly = (clean) => clean().catch((error) => console.error('[Fieldnotes] preview cache:', error.stack));

  // Lets go of what nothing shows any more, checking all that is kept at once so the notes are read about once a day.
  const sweep = (ctx) => quietly(async () => {
    const before = new Date(Date.now() - UNUSED_GRACE_MS).toISOString();
    if (!(await ctx.db.query('SELECT 1 FROM link_previews WHERE checked_at < ? LIMIT 1', before)).length) return;
    const shown = JSON.stringify([...await shownUrls(ctx)]);
    await ctx.db.tx([
      { sql: 'DELETE FROM link_previews WHERE checked_at < ? AND url NOT IN (SELECT value FROM json_each(?))', args: [before, shown] },
      { sql: 'UPDATE link_previews SET checked_at = ? WHERE url IN (SELECT value FROM json_each(?))',
        args: [new Date().toISOString(), shown] },
    ]);
  });

  // Runs `erase`, which removes texts, and then lets go at once of what only they showed.
  async function forget(ctx, erase) {
    let before = new Set();
    await quietly(async () => { before = await shownUrls(ctx); });
    await erase();
    await quietly(async () => {
      const after = await shownUrls(ctx);
      await ctx.db.exec('DELETE FROM link_previews WHERE url IN (SELECT value FROM json_each(?))',
        JSON.stringify([...before].filter((url) => !after.has(url))));
    });
  }

  // Stores `found`, rows by address, in one write, and lets go of the oldest past the size limit: pictures first, since showing one
  // fetches it again, while a card waits for someone to ask. `retried` are pictures that could not be had again and stay as they are.
  async function store(ctx, found, retried = []) {
    const at = new Date().toISOString();
    const rows = [...found].map(([url, { title, description, image, icon, blocked }]) => [url, title, description, image, icon, blocked,
      Buffer.byteLength([url, title, description, image, icon].join('')), at, at]);
    await ctx.db.tx([
      ...(rows.length ? [{ sql: `INSERT OR REPLACE INTO link_previews (url, title, description, image, icon, blocked, bytes, fetched_at,
        checked_at) VALUES ${rows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`, args: rows.flat() }] : []),
      ...(retried.length ? [{ sql: 'UPDATE link_previews SET fetched_at = ? WHERE url IN (SELECT value FROM json_each(?))',
        args: [at, JSON.stringify(retried)] }] : []),
      { sql: `DELETE FROM link_previews WHERE url IN (SELECT url FROM (SELECT url,
          SUM(bytes) OVER (ORDER BY title = '', fetched_at DESC, url) AS kept FROM link_previews) WHERE kept > ?)`, args: [STORED_BYTES] },
    ]);
    await sweep(ctx);
  }

  // Reads as many as fit one answer; `rest` names those kept but left for the next.
  async function read(ctx, urls) {
    if (!urls.length) return { previews: {}, rest: [] };
    const rows = await ctx.db.query(`SELECT url, title, description, CASE WHEN later THEN NULL ELSE image END AS image,
      CASE WHEN later THEN NULL ELSE icon END AS icon, blocked, later FROM (SELECT *, COALESCE(SUM(bytes) OVER
        (ORDER BY url ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) >= ? AS later
        FROM link_previews WHERE url IN (SELECT value FROM json_each(?)))`, maxImageBytes, JSON.stringify(urls));
    return { previews: Object.fromEntries(rows.filter((row) => !row.later).map(({ url, later: _later, ...preview }) => [url, preview])),
      rest: rows.filter((row) => row.later).map((row) => row.url) };
  }

  // Goes out for one address and keeps what it finds; when that is nothing, what was kept before still answers.
  async function fetch(ctx, raw) {
    const url = previewKey(raw) || fail(400, 'Invalid value: {field}.', { field: 'link' });
    const found = await look(url);
    if (!found?.title && !found?.image) {
      const { previews: kept } = await read(ctx, [url]);
      if (!found || kept[url]?.title || kept[url]?.image) return kept;
    }
    await store(ctx, new Map([[url, found]]));
    return { [url]: found };
  }

  // The pictures from other websites a note shows, by source: `{ data }`, a data address, or `{ error }`, told since the note has
  // nothing else to show there. They are fetched side by side, `assetBatch` at a time, so a slow site holds up none of the others.
  // One not reached, because the data of the rest already fills `room` or time is up, is left out.
  async function pictures(ctx, sources, { room, signal = AbortSignal.timeout(TIMEOUT_MS) }) {
    const found = new Map(); const fetched = new Map(); const retried = []; let chars = 0;
    if (!sources.length) return found;
    const rows = await ctx.db.query(`SELECT url, image, fetched_at FROM link_previews
      WHERE image IS NOT NULL AND url IN (SELECT value FROM json_each(?))`, JSON.stringify(sources.map(previewKey)));
    const kept = new Map(rows.map((row) => [row.url, row]));
    const shows = (source, data) => { found.set(source, { data }); chars += data.length; };
    const load = async (source) => {
      const url = previewKey(source);
      try {
        const image = await picture(source, maxImageBytes, signal); shows(source, image);
        fetched.set(url, { title: '', description: '', image, icon: null, blocked: null });
      } catch (error) {
        if (!kept.has(url)) { found.set(source, { error }); return; }
        shows(source, kept.get(url).image); retried.push(url);
      }
    };
    const oldest = new Date(Date.now() - PICTURE_FRESH_MS).toISOString(); const due = [];
    for (const source of sources) {
      const row = kept.get(previewKey(source));
      if (row?.fetched_at > oldest) shows(source, row.image); else due.push(source);
    }
    for (let at = 0; at < due.length && chars < room && !signal.aborted; at += assetBatch) {
      const batch = due.slice(at, at + assetBatch);
      const loading = batch.splice(0, AHEAD).map(load);
      // Where the first few may fill the room, the others wait for one of them to tell how large these are.
      if (AHEAD * pictureChars(maxImageBytes) > room - chars) await Promise.race(loading);
      if (chars < room && !signal.aborted) loading.push(...batch.map(load));
      await Promise.all(loading);
    }
    // Kept or not, what arrived is shown.
    if (fetched.size || retried.length) await quietly(() => store(ctx, fetched, retried));
    return found;
  }

  return { read, fetch, forget, pictures };
}

module.exports = { createPreviews };
