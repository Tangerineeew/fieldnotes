import { EditorSelection, EditorState, Facet, RangeSetBuilder, StateEffect, StateField, Transaction, type Extension,
  type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, placeholder, type Command, type DecorationSet,
  type ViewUpdate } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { LanguageSupport, ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { Autolink } from '@lezer/markdown';
import type { SyntaxNode } from '@lezer/common';
import { CALLOUT_LINE, HEADING_LINK, IMAGE_BLOCKED, IMAGE_ERROR, REFERENCE_PATTERN, headingLabel, headingLineOf, headingsIn, isNoteId,
  linkLabel, linkText, noteHref, renderMarkdownInto, splitTarget, type ImageSources, type LinkText, type ReferenceLinks } from './markdown';
import { attachmentFiles } from './images';
import { bareAddress, isAddress, linkStyleOf, lookHint, previewKey, shortAddress, siteOf, type LinkPreview, type LinkStyle } from './links';
import { blockedNotice } from './blocked';
import { sharedText } from './share-text';
import { tablesIn, type NoteTable } from './tables';
import { isPdf, pdfView } from './pdf';
import { editorMenu, type MenuItem, type MenuSection, type MenuSource } from './editor-menu';
import { TREK_PREFIX, cardLines, isTrekTarget, trekChipHtml, trekRef, type TrekObject } from './trek-objects';
import { imagePattern } from '../shared/links.cjs';
import { maxContentBytes, maxContentChars } from '../shared/limits.json';
import type { Translate } from './i18n';


// `markdownLanguage` with the HTML in it parsed too. Only the language: the support around it also closes tags as they are typed.
// A bare address ends where the reading view ends it (see `bareAddress`).
const [bareLink] = Autolink.parseInline!;
const noteLanguage = markdown({ base: markdownLanguage, extensions: { parseInline: [{ ...bareLink, parse(cx, next, pos) {
  const at = pos - cx.offset; const rest = cx.text.slice(at);
  if (!/^(?:https?:\/\/|www\.)/.test(rest)) return bareLink.parse(cx, next, pos);
  return bareLink.parse(Object.create(cx, { text: { value: cx.text.slice(0, at) + bareAddress(rest) } }), next, pos);
} }] } }).language;

// Typora/MarkText-style live preview: the Markdown text is the only source of truth. Syntax marks are
// decorations that stay visible (dimmed) around the caret and are hidden everywhere else.
export type Assets = { imageSources: ImageSources; references: ReferenceLinks; text?: LinkText };
// `restricted`: some readers of the note being edited could not open this one. `headings` come only when asked for.
export type LinkTarget = { id: string; title: string; icon?: string | null; path?: string; restricted?: boolean; headings?: string[] };
export type TripPdf = { source: string; name: string; size: number };
// `collab` replaces local history with the shared document's own sync and undo manager.
// `onImageFiles` receives pasted or dropped images and PDFs, and `onPickImage` asks for one (`pdf` for a PDF); the caller uploads
// and calls `insertImage`. `tripPdfs` lists PDFs of the trip whose snapshot is being edited, and `onTripPdf` inserts one.
// `searchNotes` lists what `[[` may link to; `onLinked` hears each link the menu inserts, so it shows its title at once.
// `tripObjects` lists that trip's items, which `[[` also offers as cards; `onTrekObject` hears
// each card inserted. `onStyled` finds out about a page whose link was just given a look other than a plain link, and
// `onUntitled` hears when that brought no title.
export type LiveEditorOptions = { onChange: (markdown: string) => void; onOpenLink: (href: string) => void;
  onImageFiles?: (files: File[]) => void; searchNotes?: (query: string, headings?: boolean) => Promise<LinkTarget[]>;
  onLinked?: (target: LinkTarget) => void; tripPdfs?: () => TripPdf[]; onTripPdf?: (pdf: TripPdf) => void;
  tripObjects?: () => TrekObject[]; onTrekObject?: (card: TrekObject) => void;
  onStyled?: (url: string) => Promise<LinkPreview | null>; onUntitled?: () => void;
  onPickImage?: (pdf?: boolean) => void; t: Translate; labelledBy?: string; collab?: Extension[] };

export const setAssets = StateEffect.define<Assets>();
// How widgets that swallow their own clicks (embedded notes) follow a link on Mod-click.
const linkOpener = Facet.define<(href: string) => void, ((href: string) => void) | null>({ combine: (values) => values[0] ?? null });
// Co-editing keeps its own undo history, which would join a change to whatever came just before it; calling this ends that step.
export const undoBreak = Facet.define<() => void>();
const setFocus = StateEffect.define<boolean>();
const HEADING = /^ATXHeading([1-6])$/;
const INLINE_STYLES: Record<string, [string, string]> = {
  StrongEmphasis: ['fn-md-strong', 'EmphasisMark'], Emphasis: ['fn-md-em', 'EmphasisMark'],
  Strikethrough: ['fn-md-del', 'StrikethroughMark'], InlineCode: ['fn-md-code', 'CodeMark'],
};
const HTML_STYLES: Record<string, string> = { TagName: 'fn-md-html-tag', AttributeName: 'fn-md-html-attribute',
  AttributeValue: 'fn-md-html-value', UnquotedAttributeValue: 'fn-md-html-value', Comment: 'fn-md-mark' };

const assetsField = StateField.define<Assets>({
  create: () => ({ imageSources: {}, references: {} }),
  update: (value, tr) => tr.effects.reduce((current, effect) => effect.is(setAssets) ? effect.value : current, value),
});
const focusField = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((current, effect) => effect.is(setFocus) ? effect.value : current, value),
});


class ImageWidget extends WidgetType {
  constructor(readonly src: string | undefined, readonly alt: string, readonly source: string) { super(); }

  eq(other: ImageWidget) { return other.src === this.src && other.alt === this.alt && other.source === this.source; }

  toDOM() {
    // Only resolved data URLs are rendered; the raw source is never requested from the editor.
    if (isPdf(this.src)) {
      const frame = pdfView(this.src!, this.alt || 'PDF'); frame.classList.add('fn-md-pdf');
      return this.onOwnLine(frame);
    }
    if (this.src && /^data:image\//.test(this.src)) {
      const image = document.createElement('img');
      image.className = 'fn-md-image'; image.src = this.src; image.alt = this.alt;
      return this.onOwnLine(image);
    }
    if (this.src?.startsWith(IMAGE_BLOCKED)) {
      return this.onOwnLine(blockedNotice(document, this.src.slice(IMAGE_BLOCKED.length), this.source, true));
    }
    const chip = document.createElement('span');
    const failure = this.src?.startsWith(IMAGE_ERROR) ? this.src.slice(IMAGE_ERROR.length) : '';
    chip.className = failure ? 'fn-md-image-pending fn-md-image-error' : 'fn-md-image-pending';
    chip.textContent = failure ? `${this.alt || 'image'} · ${failure}` : this.alt || 'image';
    return chip;
  }

  private onOwnLine(content: HTMLElement) {
    const picture = document.createElement('span');
    picture.className = 'fn-md-picture'; picture.append(content);
    return picture;
  }
}


// An id link, or one with its own label, reads as just that text until the caret enters it. `pending` links are still being
// resolved; `locked` ones the reader cannot open, shown without the stored title.
class WikilinkWidget extends WidgetType {
  constructor(readonly text: string, readonly state: 'resolved' | 'pending' | 'locked', readonly hint = '') { super(); }

  eq(other: WikilinkWidget) { return other.text === this.text && other.state === this.state && other.hint === this.hint; }

  toDOM() {
    const link = document.createElement('span');
    link.className = `fn-md-link fn-md-wikilink${this.state === 'resolved' ? '' : ` fn-md-wikilink--${this.state}`}`;
    link.textContent = this.text;
    if (this.hint) link.title = this.hint;
    return link;
  }
}


// A trip item in running text, as the tag it reads as; its card opens on the rendered page, not while writing.
class TrekChipWidget extends WidgetType {
  constructor(readonly html: string) { super(); }

  eq(other: TrekChipWidget) { return other.html === this.html; }

  toDOM() {
    const range = document.createRange();
    const fragment = range.createContextualFragment(this.html);
    const chip = fragment.firstElementChild as HTMLElement;
    chip.removeAttribute('role'); chip.removeAttribute('tabindex');
    return chip;
  }
}


class BulletWidget extends WidgetType {
  eq() { return true; }

  toDOM() {
    const bullet = document.createElement('span');
    bullet.className = 'fn-md-bullet'; bullet.textContent = '•';
    return bullet;
  }
}


class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean) { super(); }

  eq(other: TaskWidget) { return other.checked === this.checked; }

  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox'; box.className = 'fn-md-task'; box.checked = this.checked;
    box.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const pos = view.posAtDOM(box);
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: this.checked ? ' ' : 'x' } });
    });
    return box;
  }
}


class RuleWidget extends WidgetType {
  eq() { return true; }

  toDOM() {
    const rule = document.createElement('span');
    rule.className = 'fn-md-hr';
    return rule;
  }
}


// A table, a callout or an embedded note (`![[note]]` alone on its line), rendered while the caret is elsewhere. A click puts the
// caret there and reveals the source; Mod-click follows a link inside.
class BlockWidget extends WidgetType {
  constructor(readonly source: string, readonly assets: Assets, readonly className: string) { super(); }

  eq(other: BlockWidget) { return other.source === this.source && other.assets === this.assets && other.className === this.className; }

  toDOM(view: EditorView) {
    const wrapper = document.createElement('div');
    wrapper.className = this.className;
    this.render(wrapper);
    wrapper.addEventListener('mousedown', (event) => {
      event.preventDefault();
      if ((event.target as HTMLElement).closest('button')) return;
      const href = (event.target as HTMLElement).closest('a')?.getAttribute('href');
      if (href && (event.metaKey || event.ctrlKey)) { view.state.facet(linkOpener)?.(href); return; }
      view.dispatch({ selection: { anchor: view.posAtDOM(wrapper) } }); view.focus();
    });
    // The press has already followed the link; the browser would open its address in a tab of its own as well.
    wrapper.addEventListener('click', (event) => { if ((event.target as HTMLElement).closest('a')) event.preventDefault(); });
    return wrapper;
  }

  render(wrapper: HTMLElement) {
    renderMarkdownInto(wrapper, this.source, this.assets.imageSources, this.assets.references, this.assets.text);
  }
}


// A table as the page shows it. `lead` is what comes before it on its first line, so it is set in as far as its source; `above` is the
// text it follows in its list item or quote, whose first letter gives the side both start from, as on the page.
class TableWidget extends BlockWidget {
  constructor(source: string, assets: Assets, readonly lead: string, readonly above: string) {
    super(source, assets, `fn-md-table${lead.includes('>') ? ' fn-md-quote' : ''}`);
  }

  eq(other: TableWidget) { return super.eq(other) && other.lead === this.lead && other.above === this.above; }

  render(wrapper: HTMLElement) {
    const table = document.createElement('div'); super.render(table);
    if (this.above) {
      const lead = document.createElement('span'); const letter = document.createElement('span');
      lead.className = 'fn-md-table-lead'; lead.textContent = this.lead.replace(/> ?/g, '').replace(/[-*+](?=\s)/g, '•');
      letter.hidden = true; letter.textContent = /\p{L}/u.exec(this.above)?.[0] ?? '';
      wrapper.dir = 'auto'; wrapper.append(letter, lead);
    }
    wrapper.append(table);
  }
}


// A web link shown as a mention, or as a card on a line of its own. It follows only its own page's preview, so typing elsewhere,
// or another link's preview arriving, leaves it as drawn.
class LinkCardWidget extends BlockWidget {
  constructor(source: string, assets: Assets, readonly preview: LinkPreview | undefined) { super(source.trim(), assets, 'fn-md-embed'); }

  eq(other: LinkCardWidget) { return other.source === this.source && other.preview === this.preview; }
}


class MentionWidget extends WidgetType {
  constructor(readonly source: string, readonly references: ReferenceLinks, readonly preview: LinkPreview | undefined) { super(); }

  eq(other: MentionWidget) { return other.source === this.source && other.preview === this.preview; }

  toDOM() {
    const page = document.createElement('div'); renderMarkdownInto(page, this.source, {}, this.references);
    const mention = document.createElement('span'); mention.className = 'fn-md-mention';
    const link = page.querySelector('a');
    // It is text being edited here: a click puts the caret in it, and Tab does not stop at it.
    if (link) { link.tabIndex = -1; mention.append(page.querySelector('.fn-link-blocked, .fn-link-card, a')!); }
    else mention.textContent = this.source;
    return mention;
  }
}


// A look written before its address, `[]( "bookmark")`, says what it waits for.
class BlankLookWidget extends WidgetType {
  constructor(readonly style: LinkStyle) { super(); }

  eq(other: BlankLookWidget) { return other.style === this.style; }

  toDOM() {
    const hint = document.createElement('span');
    hint.className = 'fn-md-blank-look'; hint.textContent = lookHint(this.style);
    return hint;
  }
}


const hidden = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });
const rule = Decoration.replace({ widget: new RuleWidget() });
const markClass = (cls: string) => Decoration.mark({ class: cls });
const lineClass = (cls: string) => Decoration.line({ class: cls });

// Each line takes the direction of its own first letter, as the rendered note does, and CodeMirror measures every line by it.
const autoDirection = Decoration.line({ attributes: { dir: 'auto' } });
function lineDirections(view: EditorView) {
  const builder = new RangeSetBuilder<Decoration>(); const { doc } = view.state;
  for (let line = doc.lineAt(view.viewport.from); ; line = doc.line(line.number + 1)) {
    builder.add(line.from, line.from, autoDirection);
    if (line.to >= view.viewport.to || line.number === doc.lines) break;
  }
  return builder.finish();
}
const bidiLines: Extension = [EditorView.perLineTextDirection.of(true), ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = lineDirections(view); }
  update(update: ViewUpdate) { if (update.docChanged || update.viewportChanged) this.decorations = lineDirections(update.view); }
}, { decorations: (plugin) => plugin.decorations })];

// `embed` marks `![[…]]` standing alone on its line; `from` then includes the `!`.
function wikilinks(state: EditorState) {
  const text = state.doc.toString();
  return [...text.matchAll(REFERENCE_PATTERN)].map((match) => {
    const start = match.index!; const end = start + match[0].length; const line = state.doc.lineAt(start);
    const embed = text[start - 1] === '!' && start - 1 === line.from && !text.slice(end, line.to).trim();
    return { from: embed ? start - 1 : start, to: end, embed, target: match[1].trim(), label: match[2],
      pipe: match[2] === undefined ? -1 : start + 2 + match[1].length };
  });
}
// HTML that ends at a mark of its own, such as `-->`, rather than at a blank line: text typed under it stays outside.
const SELF_ENDING = /^<(?:[!?]|(?:script|pre|style|textarea)\b)/i;
const HTML_BLOCK = /^(?:HTML|Comment|ProcessingInstruction)Block$/;
// The page decides what is a table, so the editor never draws one the reader would not see.
const noteTables = (state: EditorState) => {
  const { references, text } = state.field(assetsField);
  return tablesIn(state.doc.toString(), references, text);
};
const tablesField = StateField.define<NoteTable[]>({
  create: (state) => noteTables(state),
  update: (tables, { docChanged, startState, state }) =>
    docChanged || startState.field(assetsField).references !== state.field(assetsField).references ? noteTables(state) : tables,
});
// Whether one of `blocks` covers a stretch; both come in order, so each answer starts from the last.
type Block = { from: number; to: number };
function covering(blocks: Block[]) {
  let at = 0;
  return ({ from, to }: Block) => {
    while (blocks[at]?.to < from) at += 1;
    return blocks[at]?.from <= from && blocks[at].to >= to;
  };
}
// A same-note heading link is always resolved; any other waits for its note.
const linkState = (assets: Assets, target: string) => {
  const { note } = splitTarget(target);
  return note ? assets.references[note] : { id: '', title: '' };
};

// The look a web link asks for in its title, read without its quotes.
const linkStyleIn = (state: EditorState, link: SyntaxNode) => {
  const title = link.getChild('LinkTitle');
  return title && linkStyleOf(state.sliceDoc(title.from + 1, title.to - 1));
};
// Where the page has room for a card: in the note's own text, on a `line` of its own, or in a list `item` with nothing else in it.
function cardRoom(state: EditorState, { from, to, parent }: SyntaxNode): 'line' | 'item' | null {
  const holder = /^(?:Paragraph|Task)$/.test(parent?.name ?? '') ? parent!.parent : null;
  if (holder?.name === 'Document') return 'line';
  if (holder?.name !== 'ListItem' || holder.lastChild!.from !== parent!.from
    || state.sliceDoc(parent!.from, parent!.to).replace(TASK_MARK, '').trim() !== state.sliceDoc(from, to)) return null;
  for (let above = holder.parent; above; above = above.parent) if (above.name === 'Blockquote') return null;
  return 'item';
}
// The looks in `text` still without an address, and where each stands.
const blankLooks = (text: string, start = 0) => [...text.matchAll(/\[\]\( "(mention|bookmark|embed)"\)/g)]
  .map(({ 0: { length }, 1: style, index }) => ({ from: start + index, to: start + index + length, style: style as LinkStyle }));
const TASK_MARK = /^\[[ xX]\]\s+/;
const LIST_MARK = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;

function buildDecorations(state: EditorState): DecorationSet {
  const focused = state.field(focusField); const assets = state.field(assetsField);
  const tree = ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);
  const ranges: Range<Decoration>[] = [];
  const touches = (from: number, to: number) => focused && state.selection.ranges.some((range) => range.from <= to && range.to >= from);
  const lineOf = (pos: number) => state.doc.lineAt(pos);
  const onActiveLine = (pos: number) => { const line = lineOf(pos); return touches(line.from, line.to); };
  const addLines = (from: number, to: number, cls: string) => {
    for (let n = lineOf(from).number; n <= lineOf(to).number; n += 1) ranges.push(lineClass(cls).range(state.doc.line(n).from));
  };
  // A mark is either dimmed (active) or hidden together with the single space that follows it.
  const syntaxMark = (from: number, to: number, active: boolean, withSpace = false) => {
    if (active) ranges.push(markClass('fn-md-mark').range(from, to));
    else ranges.push(hidden.range(from, withSpace && state.sliceDoc(to, to + 1) === ' ' ? to + 1 : to));
  };
  const children = (node: SyntaxNode, name: string) => {
    const found: SyntaxNode[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) if (child.name === name) found.push(child);
    return found;
  };

  const tables = state.field(tablesField); const inTable = covering(tables); const html: Block[] = [];
  tree.iterate({ enter: ({ name, from, to }) => {
    if (inTable({ from, to })) return false;
    if (HTML_BLOCK.test(name)) html.push({ from, to });
  } });
  const drawn = [...tables, ...html].sort((a, b) => a.from - b.from);
  const inDrawn = covering(drawn); const links = wikilinks(state).filter((link) => !inDrawn(link));
  const embedBlock = (from: number, to: number) =>
    Decoration.replace({ widget: new BlockWidget(state.sliceDoc(from, to), assets, 'fn-md-embed'), block: true }).range(from, to);
  // Trip items on adjacent lines render as their one box until the caret enters any of them; then each line is its own again.
  const trekLines = new Set(links.filter((link) => link.embed && isTrekTarget(link.target)).map((link) => lineOf(link.from).number));
  const grouped = new Set<number>();
  for (const first of [...trekLines].sort((a, b) => a - b)) {
    if (grouped.has(first) || trekLines.has(first - 1)) continue;
    let last = first;
    while (trekLines.has(last + 1)) last += 1;
    const from = state.doc.line(first).from; const to = state.doc.line(last).to;
    if (last === first || touches(from, to)) continue;
    ranges.push(embedBlock(from, to));
    for (let line = first; line <= last; line += 1) grouped.add(line);
  }
  for (const link of links) {
    if (link.embed && grouped.has(lineOf(link.from).number)) continue;
    const active = touches(link.from, link.to); const resolved = linkState(assets, link.target);
    const note = splitTarget(link.target).note;
    if (link.embed && !onActiveLine(link.from)) {
      const line = lineOf(link.from); ranges.push(embedBlock(line.from, line.to));
      continue;
    }
    const start = link.embed ? link.from + 1 : link.from;
    if (!active && (link.pipe >= 0 || isNoteId(note) || !note)) {
      const trek = resolved && 'trek' in resolved ? resolved.trek : undefined;
      const widget = isTrekTarget(note) ? new TrekChipWidget(trekChipHtml(trekRef(note), link.label, trek))
        : resolved?.unavailable && isNoteId(note) && assets.text
        ? new WikilinkWidget(assets.text.unavailable, 'locked', assets.text.hint)
        : new WikilinkWidget(linkLabel(link.target, link.label, resolved?.title),
          resolved && !resolved.unavailable ? 'resolved' : 'pending');
      ranges.push(Decoration.replace({ widget }).range(start, link.to)); continue;
    }
    // While editing, the target before `|` dims like the brackets, and the label reads as the link.
    syntaxMark(link.from, link.pipe >= 0 ? link.pipe + 1 : start + 2, active); syntaxMark(link.to - 2, link.to, active);
    ranges.push(markClass('fn-md-link fn-md-wikilink').range(link.pipe >= 0 ? link.pipe + 1 : start + 2, link.to - 2));
  }
  const inWikilink = (from: number, to: number) => links.some((link) => from >= link.from && to <= link.to);

  // Text typed on the blank line under a table or an HTML block joins it, so while the caret is there the line is part of it.
  const typedEnd = (to: number) => {
    const end = lineOf(to).to; const under = lineOf(Math.min(end + 1, state.doc.length));
    return /^[\s>]*$/.test(under.text) && touches(under.from, under.to) ? under.to : end;
  };
  const addCodeLines = (from: number, to: number, cls = 'fn-md-codeblock') => {
    addLines(from, to, cls);
    ranges.push(lineClass('fn-md-codeblock-first').range(lineOf(from).from), lineClass('fn-md-codeblock-last').range(lineOf(to).from));
  };
  const addHtmlSource = (from: number, to: number) => {
    addCodeLines(from, to, 'fn-md-codeblock fn-md-html');
    tree.iterate({ from, to, enter: ({ name, node }) => {
      if (name !== 'HTMLTag' && !HTML_BLOCK.test(name)) return;
      node.enter(node.from, 1)?.cursor().iterate((part) => {
        if (HTML_STYLES[part.name]) ranges.push(markClass(HTML_STYLES[part.name]).range(part.from, part.to));
      });
    } });
  };
  for (const { from, to } of html) addHtmlSource(from, SELF_ENDING.test(state.sliceDoc(from, to)) ? to : typedEnd(to));
  for (const table of tables) {
    const { from } = table; const start = lineOf(from).from; const end = typedEnd(table.to);
    if (!touches(start, end)) {
      let holder: SyntaxNode | null = tree.resolveInner(from, 1);
      while (holder && !/^(?:ListItem|Blockquote)$/.test(holder.name)) holder = holder.parent;
      const widget = new TableWidget(table.text, assets, state.sliceDoc(start, from), state.sliceDoc(holder?.from ?? from, from));
      ranges.push(Decoration.replace({ widget, block: true }).range(start, table.to));
    } else if (table.html) addHtmlSource(from, end); else addLines(from, end, 'fn-md-table-source');
  }

  const isDrawn = covering(drawn);
  tree.iterate({ enter: ({ name, node, from, to }) => {
    if (isDrawn({ from, to })) return false;
    const heading = HEADING.exec(name);
    if (heading) {
      ranges.push(lineClass(`fn-md-h fn-md-h${heading[1]}`).range(lineOf(from).from));
      for (const mark of children(node, 'HeaderMark')) syntaxMark(mark.from, mark.to, onActiveLine(from), true);
      return;
    }
    if (INLINE_STYLES[name]) {
      const [cls, markName] = INLINE_STYLES[name]; const active = touches(from, to);
      ranges.push(markClass(cls).range(from, to));
      for (const mark of children(node, markName)) syntaxMark(mark.from, mark.to, active);
      return name !== 'InlineCode';
    }
    switch (name) {
      case 'Link': case 'Autolink': {
        if (inWikilink(from, to)) return false;
        const [blank] = blankLooks(state.sliceDoc(from, to));
        if (blank) {
          ranges.push(Decoration.replace({ widget: new BlankLookWidget(blank.style), blank }).range(from, to)); return false;
        }
        const active = touches(from, to); const marks = children(node, 'LinkMark');
        const url = node.getChild('URL');
        const style = linkStyleIn(state, node); const key = style && url && previewKey(state.sliceDoc(url.from, url.to));
        if (style && key && !node.getChild('Image')) {
          const found = assets.references[key]; const preview = found && 'preview' in found ? found.preview : undefined;
          const line = lineOf(from); const room = style === 'mention' ? null : cardRoom(state, node);
          if (room === 'line' && line.text.trim() === state.sliceDoc(from, to)) {
            if (!onActiveLine(from)) {
              const widget = new LinkCardWidget(line.text, assets, preview);
              ranges.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
              return false;
            }
          } else if (room === 'item' ? !onActiveLine(from) : !active) {
            const source = room === 'item' ? state.sliceDoc(from, to)
              : `${state.sliceDoc(from, node.getChild('LinkTitle')!.from)}"mention")`;
            ranges.push(Decoration.replace({ widget: new MentionWidget(source, assets.references, preview) }).range(from, to));
            return false;
          }
        }
        if (name === 'Autolink' || marks.length < 2) {
          ranges.push(markClass('fn-md-link').range(from, to));
          marks.forEach((mark) => syntaxMark(mark.from, mark.to, active)); return false; }
        // `[](…)` has no text yet, and an empty mark is an error.
        if (marks[1].from > marks[0].to) ranges.push(markClass('fn-md-link').range(marks[0].to, marks[1].from));
        syntaxMark(marks[0].from, marks[0].to, active); syntaxMark(marks[1].from, to, active);
        tree.iterate({ from: marks[0].to, to: marks[1].from, enter: (part) => {
          if (part.name === 'Escape') syntaxMark(part.from, part.from + 1, active); } });
        if (active && url) ranges.push(markClass('fn-md-url').range(url.from, url.to));
        return false;
      }
      case 'Image': {
        // The parser reads the brackets of `![[…]]` as an image.
        if (inWikilink(from + 1, to)) return false;
        const url = node.getChild('URL'); const marks = children(node, 'LinkMark');
        const source = url ? state.sliceDoc(url.from, url.to) : '';
        const alt = marks.length > 1 ? state.sliceDoc(marks[0].to, marks[1].from) : '';
        const widget = new ImageWidget(assets.imageSources[source], alt, source);
        if (touches(from, to)) {
          ranges.push(markClass('fn-md-mark').range(from, to), Decoration.widget({ widget, side: 1 }).range(to));
        } else ranges.push(Decoration.replace({ widget }).range(from, to));
        return false;
      }
      case 'Blockquote': {
        const start = lineOf(from).from; const end = lineOf(to).to;
        if (CALLOUT_LINE.test(state.sliceDoc(start, lineOf(from).to)) && !touches(start, end)) {
          ranges.push(Decoration.replace({ widget: new BlockWidget(state.sliceDoc(start, end), assets, 'fn-md-callout'), block: true })
            .range(start, end));
          return false;
        }
        addLines(from, to, 'fn-md-quote');
        return;
      }
      case 'QuoteMark':
        syntaxMark(from, to, onActiveLine(from), true);
        return;
      case 'ListMark': {
        if (node.parent?.parent?.name === 'OrderedList') { ranges.push(markClass('fn-md-list-number').range(from, to)); return; }
        const active = touches(from, to + 1);
        // A task item shows only its checkbox; a plain item swaps `-` for a bullet.
        if (node.parent?.getChild('Task')) syntaxMark(from, to, active, true);
        else if (!active) ranges.push(bullet.range(from, to));
        return;
      }
      case 'TaskMarker':
        if (touches(from, to)) ranges.push(markClass('fn-md-mark').range(from, to));
        else ranges.push(Decoration.replace({ widget: new TaskWidget(/x/i.test(state.sliceDoc(from, to))) }).range(from, to));
        return;
      case 'FencedCode': case 'CodeBlock': {
        const active = touches(from, to);
        addCodeLines(from, to);
        for (const mark of children(node, 'CodeMark')) syntaxMark(mark.from, mark.to, active);
        const info = node.getChild('CodeInfo');
        if (info) ranges.push(markClass('fn-md-code-info').range(info.from, info.to));
        return false;
      }
      case 'HorizontalRule':
        if (!onActiveLine(from)) ranges.push(rule.range(from, to));
        return false;
      case 'HTMLTag':
        ranges.push(markClass('fn-md-mark').range(from, to));
        return false;
      case 'Escape':
        if (!inWikilink(from, to)) syntaxMark(from, from + 1, touches(from, to));
        return false;
    }
  } });
  return Decoration.set(ranges, true);
}

const previewField = StateField.define<DecorationSet>({
  create: buildDecorations,
  update(value, tr: Transaction) {
    const rebuild = tr.docChanged || tr.selection || tr.effects.some((effect) => effect.is(setAssets) || effect.is(setFocus))
      || syntaxTree(tr.startState) !== syntaxTree(tr.state);
    return rebuild ? buildDecorations(tr.state) : value;
  },
  // A look waiting for its address is passed over and deleted as one.
  provide: (field) => [EditorView.decorations.from(field), EditorView.atomicRanges.of((view) =>
    view.state.field(field).update({ filter: (_from, _to, { spec }) => Boolean(spec.blank) }))],
});


function toggleInline(marker: string): Command {
  return (view) => {
    const { state } = view; const n = marker.length;
    view.dispatch(state.changeByRange((range) => {
      const wrapped = state.sliceDoc(range.from - n, range.from) === marker && state.sliceDoc(range.to, range.to + n) === marker;
      // `*` must not strip one star of an enclosing `**`.
      const insideBold = marker === '*' && state.sliceDoc(range.from - 2, range.from) === '**'
        && state.sliceDoc(range.from - 3, range.from) !== '***';
      if (wrapped && !insideBold) {
        return { changes: [{ from: range.from - n, to: range.from }, { from: range.to, to: range.to + n }],
          range: EditorSelection.range(range.from - n, range.to - n) };
      }
      return { changes: [{ from: range.from, insert: marker }, { from: range.to, insert: marker }],
        range: EditorSelection.range(range.from + n, range.to + n) };
    }));
    return true;
  };
}

// Turns each selected line into one block type, replacing any other block marker; applying the same type again clears it.
const BLOCK_MARKER = /^(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|>\s?\[![\w-]+\][+-]?\s*|>\s?|\d+\.\s+)/;
function setBlock(prefix: string): Command {
  return (view) => {
    const { state } = view; const changes = []; const seen = new Set<number>();
    for (const range of state.selection.ranges) {
      for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n += 1) {
        if (seen.has(n)) continue;
        seen.add(n); const line = state.doc.line(n); const current = BLOCK_MARKER.exec(line.text)?.[0] || '';
        changes.push({ from: line.from, to: line.from + current.length, insert: current === prefix ? '' : prefix });
      }
    }
    view.dispatch({ changes });
    return true;
  };
}

// Inserts block-level Markdown on its own line at the caret, replacing any selection; the caret lands `caret` characters into it,
// by default on the line after.
function insertBlock(view: EditorView, markdown: string, caret = markdown.length + 1) {
  const { from, to } = view.state.selection.main;
  const lead = from > view.state.doc.lineAt(from).from ? '\n' : '';
  view.dispatch({ changes: { from, to, insert: `${lead}${markdown}\n` }, selection: { anchor: from + lead.length + caret },
    scrollIntoView: true });
}

// Opens a paragraph around the selection; a `<div>` would be dropped on the page and run into its neighbour. HTML goes on to the
// next blank line, so text left on the line is kept out of it by one.
function insertHtml(view: EditorView) {
  const { from, to } = view.state.selection.main;
  const open = `<p>${view.state.sliceDoc(from, to)}`; const after = view.state.sliceDoc(to, view.state.doc.lineAt(to).to);
  insertBlock(view, `${open}</p>${after.trim() ? '\n' : ''}`, open.length);
}

const setHeading = (level: number) => setBlock(level ? `${'#'.repeat(level)} ` : '');

const insertLink: Command = (view) => {
  const { state } = view;
  view.dispatch(state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to); const insert = `[${text}](https://)`;
    const cursor = range.from + insert.length - 1;
    return { changes: { from: range.from, to: range.to, insert },
      range: text ? EditorSelection.cursor(cursor) : EditorSelection.cursor(range.from + 1) };
  }));
  return true;
};

// The link is written as `[[id|title]]`: the id keeps it working through renames, the title keeps the raw Markdown readable.
// A heading follows the id as `#heading`; with no target note it points into the note being edited.
const linkSafe = (value: string) => value.replace(/[[\]|\s]+/g, ' ').trim();
function insertNoteLink(view: EditorView, target: LinkTarget | null, heading = '') {
  const section = linkSafe(heading).replace(/#/g, ' ').trim();
  const insert = target ? `[[${target.id}${section ? `#${section}` : ''}|${headingLabel(linkSafe(target.title), section)}]]`
    : `[[#${section}]]`;
  const { from, to } = view.state.selection.main;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.complete' });
}

// Hand-typed `[[Title]]` links break when their note is renamed; this rewrites the ones that resolve to id links, as one
// ordinary edit, so co-editors receive it and Undo takes it back.
function titleLinks(state: EditorState) {
  const { references } = state.field(assetsField);
  return wikilinks(state).filter((link) => {
    const { note } = splitTarget(link.target);
    return note && !isNoteId(note) && references[note]?.id;
  });
}
function upgradeLinks(view: EditorView) {
  const { references } = view.state.field(assetsField);
  view.dispatch({ changes: titleLinks(view.state).map((link) => {
    const { note, heading } = splitTarget(link.target); const start = link.embed ? link.from + 1 : link.from;
    const label = linkSafe(link.label?.trim() || headingLabel(note.split('/').at(-1)!, heading));
    return { from: start, to: link.to, insert: `[[${references[note].id}${heading ? `#${heading}` : ''}|${label}]]` };
  }), userEvent: 'input.links' });
}

// The web link the caret is in or right after: a written link, or an address standing by itself. `card` tells whether it can be one:
// it is in the note's own text or alone in its list item, rather than in a quote, heading or table.
// Text shared from an app is replaced as a whole, so there `from` and `to` are its ends, and `shared` is the title found in it.
type WebLink = { from: number; to: number; url: string; label: string; style: LinkStyle | null; written: boolean; card: boolean;
  shared?: string | null };
function webLinkAt(state: EditorState, pos: number): WebLink | null {
  const tree = ensureSyntaxTree(state, pos, 100) || syntaxTree(state);
  for (const side of [-1, 1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side);
    const bare = (at: SyntaxNode) => at.name === 'URL' && !/^(?:Link|Autolink|Image)$/.test(at.parent!.name);
    while (node && node.name !== 'Link' && node.name !== 'Autolink' && !bare(node))
      node = node.parent;
    const address = node?.name === 'URL' ? node : node?.getChild('URL');
    if (!node || !address || node.getChild('Image')) continue;
    // In `[Guide]( "https://…")` the address was typed where a look's name goes; it is still what the link is about.
    const url = state.sliceDoc(address.from, address.to).replace(/^"(.*)"$/, '$1'); const marks = node.getChildren('LinkMark');
    if (!isAddress(url) || !previewKey(url)) continue;
    return { from: node.from, to: node.to, url, written: node.name === 'Link', style: linkStyleIn(state, node),
      label: node.name === 'Link' && marks.length > 1 ? state.sliceDoc(marks[0].to, marks[1].from) : '',
      card: Boolean(cardRoom(state, node)) };
  }
  return null;
}
// That link, or else the one the caret's line has nothing besides.
function lineLinkAt(state: EditorState, pos: number): WebLink | null {
  const line = state.doc.lineAt(pos); const at = line.text.search(/https?:/i);
  const link = webLinkAt(state, pos) ?? (at < 0 ? null : webLinkAt(state, line.from + at + 1)); if (!link) return null;
  const around = state.sliceDoc(line.from, link.from).replace(LIST_MARK, '') + state.sliceDoc(link.to, line.to);
  return (pos >= link.from && pos <= link.to) || !around.trim() ? link : null;
}

// The one address in text just pasted, which still stands right before the caret, when it is something an app shared.
function sharedLinkAt(state: EditorState, pasted: string): WebLink | null {
  const to = state.selection.main.head; const from = to - pasted.length;
  if (from < 0 || state.sliceDoc(from, to) !== pasted) return null;
  const link = webLinkAt(state, from + pasted.search(/https?:/i) + 1);
  if (!link || link.written || link.from < from || link.to > to) return null;
  const found = sharedText(state.sliceDoc(from, link.from), state.sliceDoc(link.to, to));
  return found && { ...link, from, to, shared: found.title };
}

// Leaves what a notice is about unread for good, in the text itself: a picture becomes a link to it, a card or mention keeps its
// written title and address. A table, callout or line of text may hold one address several times, so the one meant is as far along
// its text as its notice is among the notices drawn there; a picture the caret is in has its notice right after it.
function leaveUnloaded(view: EditorView, button: HTMLElement) {
  const { state } = view; const text = state.doc.toString(); const at = view.posAtDOM(button);
  const addressOf = (notice: HTMLElement) => `${Boolean(notice.closest('.fn-trek'))} ${notice.dataset.unload}`;
  const drawn = Array.from(view.contentDOM.querySelectorAll<HTMLElement>('[data-unload]'))
    .filter((other) => addressOf(other) === addressOf(button) && view.posAtDOM(other) === at);
  type Written = { from: number; to: number; insert: string };
  const written: Written[] = []; const address = button.dataset.unload!;
  if (button.closest('.fn-trek')) {
    for (const { 0: { length }, 1: alt, 2: source, index } of text.matchAll(imagePattern)) {
      if (source !== address) continue;
      const label = alt || shortAddress(source);
      written.push({ from: index, to: index + length, insert: text[index - 1] === '[' ? label : `[${label}](${source})` });
    }
  } else (ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state)).iterate({ enter: ({ name, node, from, to }) => {
    if (name !== 'Link' || !linkStyleIn(state, node) || node.getChild('Image')) return;
    const url = node.getChild('URL'); const title = node.getChild('LinkTitle')!;
    if (!url || previewKey(text.slice(url.from, url.to)) !== previewKey(address)) return;
    if (/ plain.$/.test(text.slice(title.from, title.to))) return;
    const labelEnd = node.getChildren('LinkMark')[1].from;
    const label = text.slice(from + 1, labelEnd) || shortAddress(text.slice(url.from, url.to));
    written.push({ from, to, insert: `[${label}${text.slice(labelEnd, title.to - 1)} plain${text.slice(title.to - 1, to)}` });
  } });
  const here: Written[] = [];
  state.field(previewField).between(at, at, (from, to, { spec }) => {
    if (spec.widget && from === at) here.push(...written.filter((item) => (to > at ? item.from >= at && item.to <= to : item.to === at)));
  });
  const meant = here[drawn.indexOf(button)];
  if (meant) view.dispatch({ changes: meant, userEvent: 'input.link' });
}

// Links waiting to hear about their page, kept in place while writing goes on around them.
type Waiting = { from: number; to: number };
const setWaiting = StateEffect.define<{ add?: Waiting; remove?: Waiting }>();
const waitingField = StateField.define<Waiting[]>({
  create: () => [],
  update(value, tr) {
    let next = value;
    if (tr.docChanged && next.length) {
      // The same objects move, since the look being fetched holds on to its own.
      for (const link of next) { link.from = tr.changes.mapPos(link.from, 1); link.to = tr.changes.mapPos(link.to, -1); }
      next = [...next];
    }
    for (const effect of tr.effects) {
      if (!effect.is(setWaiting)) continue;
      const { add, remove } = effect.value;
      next = [...next.filter((link) => link !== remove), ...(add ? [add] : [])];
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field, (links) => Decoration.set(links.filter(({ from, to }) => from < to)
    .map(({ from, to }) => markClass('fn-md-link-waiting').range(from, to)), true)),
});

// Gives the link at the caret another look. The page is asked about first, so its title comes in the same change and one Undo
// brings the plain link back; an answer to a link edited meanwhile is dropped.
// The title it is written with comes first, then the page's own, then the one in the text it was shared with, then its address.
async function restyle(view: EditorView, style: LinkStyle | null, options: LiveEditorOptions, link: WebLink | null) {
  if (!link) return;
  const { state } = view; const before = state.sliceDoc(link.from, link.to);
  // Choosing the look a link already has asks its page again only when it was told not to load.
  if (link.shared === undefined && link.style === style && !before.endsWith(' plain")')) return;
  const url = new URL(link.url).href.replace(/[()]/g, (char) => (char === '(' ? '%28' : '%29'));
  const titled = (title: string) => linkText(title).replace(/\|/g, '\\|');
  const named = link.label.trim() && !isAddress(link.label.trim()) && link.label !== titled(shortAddress(url));
  const endUndo = () => view.state.facet(undoBreak).forEach((end) => end());
  if (!style) {
    const insert = named ? `[${link.label}](${link.url})` : link.shared ? `[${titled(link.shared)}](${url})` : link.url;
    endUndo();
    view.dispatch({ changes: { from: link.from, to: link.to, insert }, userEvent: 'input.link', annotations: isolateHistory.of('full') });
    endUndo();
    return;
  }
  const place: Waiting = { from: link.from, to: link.to };
  view.dispatch({ effects: setWaiting.of({ add: place }) });
  const preview = await options.onStyled?.(url) ?? null;
  if (!view.dom.isConnected) return;
  const { from, to } = place; const { doc, selection: { main } } = view.state;
  if (doc.sliceString(from, to) !== before) { view.dispatch({ effects: setWaiting.of({ remove: place }) }); return; }
  const line = doc.lineAt(from); const card = style !== 'mention' && link.card;
  const found = preview?.title || link.shared; const label = named ? link.label : titled(found || shortAddress(url));
  const lead = card && doc.sliceString(line.from, from).replace(LIST_MARK, '').trim() ? '\n' : '';
  const rest = card ? doc.sliceString(to, line.to) : '';
  const resting = main.empty && main.head >= from && main.head <= (rest.trim() ? to : to + rest.length);
  // With nothing found out, the address stands in as the title of a mention and is selected, ready to be typed over. A card is
  // finished with, so the caret goes to the next line and the card shows.
  const open = resting && !card && !named && !found; const next = card && resting && !rest.trim() && line.to === doc.length;
  const written = `[${label}](${url} "${style}")`; const start = from + lead.length;
  const onward = rest.trim() || next ? 1 : line.to < doc.length ? rest.length + 1 : 0;
  const insert = `${lead}${written}${rest.trim() || next ? '\n' : ''}`;
  endUndo();
  view.dispatch({ changes: { from, to, insert }, effects: setWaiting.of({ remove: place }), userEvent: 'input.link',
    annotations: isolateHistory.of('full'),
    ...(open ? { selection: { anchor: start + 1, head: start + 1 + label.length } }
      : resting ? { selection: { anchor: start + written.length + (card ? onward : 0) } }
        : {}) });
  endUndo();
  if (open) options.onUntitled?.();
}

// A trip item's card stands on its own line: typed on an empty line it fills it, typed after text it goes on the next line.
function insertTrekCard(view: EditorView, card: TrekObject) {
  const embed = `![[${TREK_PREFIX}${card.ref}|${linkSafe(cardLines(card).name)}]]`;
  const { head } = view.state.selection.main; const line = view.state.doc.lineAt(head);
  const bang = view.state.sliceDoc(head - 1, head) === '!' ? 1 : 0;
  if (!(view.state.sliceDoc(line.from, head - bang) + view.state.sliceDoc(head, line.to)).trim()) {
    view.dispatch({ changes: { from: line.from, to: line.to, insert: embed }, selection: { anchor: line.from + embed.length },
      userEvent: 'input.complete' });
    return;
  }
  view.dispatch({ changes: [{ from: head - bang, to: head }, { from: line.to, insert: `\n${embed}` }],
    selection: { anchor: line.to - bang + 1 + embed.length }, userEvent: 'input.complete' });
}

// Moves the caret to a heading of this note and scrolls it to the top.
function revealHeadingIn(view: EditorView, heading: string) {
  const index = headingLineOf(view.state.doc.toString(), heading);
  if (index < 0) return;
  const line = view.state.doc.line(index + 1);
  view.dispatch({ selection: { anchor: line.to }, effects: EditorView.scrollIntoView(line.from, { y: 'start' }) });
  view.focus();
}

// After `#` the link menu lists headings: this note's for `[[#`, otherwise those of the notes matching what comes before it.
async function headingItems(options: LiveEditorOptions, view: EditorView, noteQuery: string, headingQuery: string,
  t: Translate): Promise<MenuItem[]> {
  const matches = (heading: string) => heading.toLocaleLowerCase().includes(headingQuery.trim().toLocaleLowerCase());
  if (!noteQuery.trim()) {
    return headingsIn(view.state.doc.toString()).filter(matches).slice(0, 20).map((heading) => ({ label: heading, icon: '#',
      description: t('In this note', '本篇笔记'), run: (target: EditorView) => insertNoteLink(target, null, heading) }));
  }
  const targets = await options.searchNotes!(noteQuery.trim(), true);
  return targets.slice(0, 3).flatMap((note) => (note.headings || []).filter(matches).map((heading): MenuItem => ({
    label: heading, icon: '#', description: note.title,
    run: (target) => { insertNoteLink(target, note, heading); options.onLinked?.(note); } }))).slice(0, 20);
}

function menuSource(options: LiveEditorOptions): MenuSource {
  const { t } = options;
  const run = (command: Command) => (view: EditorView) => { command(view); };
  const clipboard = (command: 'cut' | 'copy') => (view: EditorView) => { view.dom.ownerDocument.execCommand(command); };
  const media: MenuItem[] = [...(options.onPickImage ? [{ label: t('Image', '图片'),
    description: t('Upload from This Device', '从设备上传，压缩后保存'), hint: '⌘⇧I',
    icon: 'image', keywords: 'image picture photo upload tupian 图片 照片 上传', run: () => options.onPickImage!() },
  { label: 'PDF', description: t('Upload a PDF to read in place', '上传 PDF，在笔记里直接阅读'), icon: 'pdf',
    keywords: 'pdf document file upload attachment wenjian 文件 文档 附件 上传', run: () => options.onPickImage!(true) }] : []),
  { label: 'HTML', description: t('Text, lists and tables written in HTML', '用 HTML 写文字、列表和表格'), hint: '<p>', icon: 'code',
    keywords: 'html code source tag web daima 代码 源码 标签 网页', run: insertHtml }];
  // A snapshot may show the trip's own PDFs, such as tickets and bookings; up to eight show, typing narrows them.
  const tripPdfs = (): MenuItem[] => (options.onTripPdf && options.tripPdfs?.() || []).slice(0, 8).map((pdf) => ({
    label: pdf.name, description: t('Read this trip’s PDF in the note', '旅行里的 PDF，放进笔记里直接阅读'), icon: 'pdf',
    keywords: 'pdf trip file booking ticket xingcheng 行程 文件 预订 票', run: () => options.onTripPdf!(pdf) }));
  // The trip's items match on what their card shows, those named by the query first; with nothing typed, the days and stays
  // come first, as the trip runs.
  const tripItems = (query: string): MenuItem[] => {
    const needle = query.trim().toLocaleLowerCase();
    const score = (name: string, rest: string) => !needle ? 0 : name.startsWith(needle) ? 0 : name.includes(needle) ? 1
      : rest.includes(needle) ? 2 : -1;
    return (options.tripObjects?.() || []).map((card) => {
      const lines = cardLines(card);
      return { card, lines, score: score(lines.name.toLocaleLowerCase(), `${lines.facts} ${lines.detail}`.toLocaleLowerCase()) };
    }).filter((item) => item.score >= 0).sort((a, b) => a.score - b.score).slice(0, needle ? 12 : 8).map(({ card, lines }) => ({
      label: lines.name, description: lines.facts, icon: card.kind,
      run: (view: EditorView) => { insertTrekCard(view, card); options.onTrekObject?.(card); } }));
  };
  const tripSection = (query: string): MenuSection[] => {
    const items = tripItems(query);
    return items.length ? [{ label: t('From this trip', '来自这次旅行'), items }] : [];
  };
  const divider: MenuItem = { label: t('Divider', '分割线'),
    description: t('Separate sections visually', '在段落之间加一条分隔线'), hint: '---', icon: 'divider',
    keywords: 'divider rule hr fengexian 分割线 分隔线', run: (view) => insertBlock(view, '---') };
  // Typing `[[` opens the link menu; this entry does the same from the slash menu.
  const typeTrigger = (view: EditorView, trigger: string) => {
    const { head } = view.state.selection.main;
    view.dispatch({ changes: { from: head, insert: trigger }, selection: { anchor: head + trigger.length }, userEvent: 'input.type' });
  };
  // An embed or a trip item's card stands on its own line, so on a line with text its trigger starts a new one after it.
  const typeOnOwnLine = (view: EditorView, trigger: string) => {
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    if (line.text.trim()) view.dispatch({ selection: { anchor: line.to } });
    typeTrigger(view, `${line.text.trim() ? '\n' : ''}${trigger}`);
  };
  const noteLink: MenuItem[] = options.searchNotes ? [{ label: t('Link to Note', '链接到笔记'),
    description: t('Point to another note; renaming it keeps the link', '指向另一篇笔记，改名后链接依然有效'), hint: '[[',
    icon: 'note', keywords: 'link note wiki reference lianjie biji 链接 笔记 引用 双链', run: (view) => typeTrigger(view, '[[') },
  { label: t('Embed Note', '嵌入笔记'), description: t('Show another note, or one of its sections, here', '在这里显示另一篇笔记或其中一节'),
    hint: '![[', icon: 'embed', keywords: 'embed transclude note qianru 嵌入 笔记 引用', run: (view) => typeOnOwnLine(view, '![[') }] : [];
  // The looks a web link can take. `current` is the one it has; a card is offered only where a line can be its own.
  const linkLooks = (link: WebLink, pasted?: string): MenuItem[] => {
    const look = (style: LinkStyle | null, label: string, description: string, icon: string): MenuItem => ({ label, description, icon,
      hint: !pasted && link.style === style ? '✓' : undefined, run: (view) => void restyle(view, style, options,
        pasted ? sharedLinkAt(view.state, pasted) : lineLinkAt(view.state, view.state.selection.main.head)) });
    return [look(null, t('Link', '链接'), t('Plain address or text', '普通的网址或文字'), 'link'),
      look('mention', t('Mention', '提及'), t('Icon and title in the line', '在句子里显示图标和标题'), 'mention'),
      link.card ? look('bookmark', t('Bookmark', '书签'), t('A card with title and description', '带标题和简介的卡片'), 'bookmark')
        : { label: t('Bookmark (needs its own line)', '书签（需要单独一行）'), icon: 'bookmark', disabled: true },
      ...(link.card && siteOf(link.url)?.video ? [look('embed', t('Video', '视频'),
        t('A cover that opens in a new tab', '显示封面，点击在新标签页播放'), 'video')] : [])];
  };
  // An address already on the line takes the look. Without one, the look is written first and the address pasted into it.
  const typeLook = (view: EditorView, style: LinkStyle) => {
    const { state } = view; const { head } = state.selection.main; const line = state.doc.lineAt(head);
    const link = lineLinkAt(state, head); const blank = `[]( "${style}")`;
    if (link && (style === 'mention' || link.card) && (link.style !== style || head <= link.to)) {
      void restyle(view, style, options, link); return;
    }
    if (style === 'mention' || !line.text.replace(LIST_MARK, '').trim()) { typeTrigger(view, blank); return; }
    // Right under a list or a quote a line would still be part of it.
    typeOnOwnLine(view, LIST_MARK.test(line.text) || /^\s*>/.test(line.text) ? `\n${blank}` : blank);
  };
  const webLinks: MenuItem[] = options.onStyled ? [
    { label: t('Web Mention', '网页提及'), description: t('Paste an address; it reads as icon and title', '粘贴网址，在句子里显示图标和标题'), icon: 'mention',
      keywords: 'web link mention url wangye tiji 网页 链接 提及 网址', run: (view) => typeLook(view, 'mention') },
    { label: t('Web Bookmark', '网页书签'), description: t('Paste an address; it shows as a card', '粘贴网址，显示为卡片'), icon: 'bookmark',
      keywords: 'web link bookmark card url wangye shuqian 网页 链接 书签 卡片 网址', run: (view) => typeLook(view, 'bookmark') },
    { label: t('Video Link', '视频链接'), description: t('YouTube, Bilibili, Vimeo, Douyin or TikTok', 'YouTube、哔哩哔哩、Vimeo、抖音或 TikTok'),
      icon: 'video',
      keywords: 'video youtube bilibili vimeo douyin tiktok shipin 视频 链接 哔哩哔哩 抖音', run: (view) => typeLook(view, 'embed') }] : [];
  const blocks = (): MenuItem[] => [
    { label: t('Text', '文本'), description: t('Plain paragraph', '普通段落'), icon: 'T',
      keywords: 'text paragraph plain zhengwen 正文 段落', run: run(setBlock('')) },
    { label: t('Heading 1', '一级标题'), description: t('Big section heading', '大号章节标题'), hint: '#', icon: 'H1',
      keywords: 'h1 heading title biaoti 标题 一级标题', run: run(setBlock('# ')) },
    { label: t('Heading 2', '二级标题'), description: t('Medium section heading', '中号章节标题'), hint: '##', icon: 'H2',
      keywords: 'h2 heading biaoti 标题 二级标题', run: run(setBlock('## ')) },
    { label: t('Heading 3', '三级标题'), description: t('Small section heading', '小号章节标题'), hint: '###', icon: 'H3',
      keywords: 'h3 heading biaoti 标题 三级标题', run: run(setBlock('### ')) },
    { label: t('To-Do List', '待办清单'), description: t('Track tasks with checkboxes', '用复选框跟踪事项'),
      hint: '[ ]', icon: 'todo', keywords: 'todo task checkbox daiban 待办 清单 任务', run: run(setBlock('- [ ] ')) },
    { label: t('Bulleted List', '无序列表'), description: t('A simple bulleted list', '简单的项目符号列表'),
      hint: '-', icon: 'bullet', keywords: 'bullet list liebiao 列表 无序列表', run: run(setBlock('- ')) },
    { label: t('Quote', '引用'), description: t('Capture a quotation', '摘录一段引文'), hint: '>', icon: 'quote',
      keywords: 'quote blockquote yinyong 引用 引文', run: run(setBlock('> ')) },
    { label: t('Callout', '提示块'), description: t('A tinted box for tips and warnings', '用色块标出小贴士和注意事项'), hint: '> [!tip]',
      icon: 'callout', keywords: 'callout tip note warning admonition tishi 提示 小贴士 注意 警告', run: run(setBlock('> [!tip] ')) },
  ];
  // `![[trek:` narrows the link menu to the trip's items, as this entry types it.
  const tripItem = (): MenuItem[] => options.tripObjects?.().length ? [{ label: t('Trip Item', '行程内容'),
    description: t('A card for a place, booking, day, stay or file', '地点、预订、日程、住宿或文件的卡片'), hint: '![[trek:',
    icon: 'place', keywords: 'trip place booking reservation day stay hotel file xingcheng wenjian 行程 地点 预订 日程 住宿 酒店 文件',
    run: (view) => typeOnOwnLine(view, `![[${TREK_PREFIX}`) }] : [];
  const fromTrip = (): MenuItem[] => [...tripItem(), ...tripPdfs()];
  return {
    slash: () => [
      { label: t('Media', '媒体'), items: media },
      ...(fromTrip().length ? [{ label: t('From this trip', '来自这次旅行'), items: fromTrip() }] : []),
      ...(noteLink.length + webLinks.length ? [{ label: t('Links', '链接'), items: [...noteLink, ...webLinks] }] : []),
      { label: t('Basic Blocks', '基础块'), items: [...blocks(), divider] },
    ],
    links: options.searchNotes && (async (query, view) => {
      if (query.startsWith(TREK_PREFIX)) return tripSection(query.slice(TREK_PREFIX.length));
      if (query.includes('#')) {
        return [{ items: await headingItems(options, view, query.slice(0, query.indexOf('#')), query.slice(query.indexOf('#') + 1), t) }];
      }
      const notes = (await options.searchNotes!(query)).map((target): MenuItem => ({
        label: target.title, icon: target.icon || 'note',
        description: [target.path, target.restricted && t('Some readers can’t open it', '部分读者无法查看')]
          .filter(Boolean).join(' · ') || undefined,
        run: (view) => { insertNoteLink(view, target); options.onLinked?.(target); },
      }));
      return [{ items: notes }, ...(query.trim() ? tripSection(query) : [])];
    }),
    // A pasted address stays a link; the menu under it offers the other looks. One pasted into a look written first takes it at once.
    // One pasted in what an app shares may take the place of all of it, with the title from there.
    paste: options.onStyled && ((view, pasted) => {
      const { state } = view; const { head } = state.selection.main; const link = webLinkAt(state, head);
      if (!link || link.to < head || link.from > head - pasted.length) {
        const shared = sharedLinkAt(state, pasted);
        return shared && [{ items: linkLooks(shared, pasted) }];
      }
      if (!link.written) return [{ items: linkLooks(link) }];
      if (link.style && !link.label) {
        const { style } = link; const from = link.from + 3;
        view.dispatch({ changes: [{ from: link.from, to: from }, { from: from + link.url.length, to: link.to }], userEvent: 'input.link' });
        void restyle(view, style, options, webLinkAt(view.state, view.state.selection.main.head));
      }
      return null;
    }),
    context: (view) => {
      const web = options.onStyled && lineLinkAt(view.state, view.state.selection.main.head);
      const selected = !view.state.selection.main.empty; const typed = titleLinks(view.state).length;
      return [
        ...(typed ? [{ label: t('Links', '链接'), items: [{ label: t('Keep {count} typed links working after renames',
          '让 {count} 个手打的链接在改名后依然有效', { count: typed }), icon: 'link', run: upgradeLinks }] }] : []),
        ...(web ? [{ label: t('Show Link As', '链接显示为'), items: linkLooks(web) }] : []),
        { layout: 'icons', label: t('Format', '格式'), items: [
          { label: t('Bold', '加粗'), hint: '⌘B', icon: 'B', run: run(toggleInline('**')) },
          { label: t('Italic', '斜体'), hint: '⌘I', icon: 'I', run: run(toggleInline('*')) },
          { label: t('Strikethrough', '删除线'), hint: '⌘⇧X', icon: 'S', run: run(toggleInline('~~')) },
          { label: t('Inline Code', '行内代码'), hint: '⌘E', icon: 'code', run: run(toggleInline('`')) },
          { label: t('Link', '链接'), hint: '⌘K', icon: 'link', run: run(insertLink) },
        ] },
        { label: t('Insert', '插入'), items: [...media, ...noteLink, ...webLinks, divider] },
        { layout: 'icons', label: t('Turn Into', '转换为'), items: blocks() },
        { items: [
          { label: t('Cut', '剪切'), hint: '⌘X', icon: 'cut', disabled: !selected, run: clipboard('cut') },
          { label: t('Copy', '复制'), hint: '⌘C', icon: 'copy', disabled: !selected, run: clipboard('copy') },
          // Scripts in the sandboxed frame cannot read the clipboard, so paste stays on the keyboard.
          { label: t('Paste', '粘贴'), hint: '⌘V', icon: 'paste', disabled: true },
        ] },
      ];
    },
    text: (kind) => kind === 'link' ? {
      empty: t('No matching notes', '没有匹配的笔记'), loading: t('Searching notes…', '正在查找笔记…'),
      footer: t('↑↓ to choose · ↵ to link · esc to close', '↑↓ 选择 · ↵ 链接 · esc 关闭') }
      : kind === 'paste' ? { empty: '', footer: t('↓ to choose · keep typing to leave it as pasted', '↓ 选择 · 继续输入则保持原样') }
      : { empty: t('No matching blocks', '没有匹配的块'),
        footer: t('↑↓ to choose · ↵ to insert · esc to close', '↑↓ 选择 · ↵ 插入 · esc 关闭') },
  };
}

const formattingKeymap = [
  { key: 'Mod-b', run: toggleInline('**') }, { key: 'Mod-i', run: toggleInline('*') }, { key: 'Mod-e', run: toggleInline('`') },
  { key: 'Mod-Shift-x', run: toggleInline('~~') }, { key: 'Mod-k', run: insertLink },
  ...[0, 1, 2, 3, 4, 5, 6].map((level) => ({ key: `Mod-${level}`, run: setHeading(level) })),
];

function linkAt(view: EditorView, pos: number) {
  const { state } = view;
  const wiki = wikilinks(state).find((link) => pos >= link.from && pos <= link.to);
  if (wiki) {
    const { note, heading } = splitTarget(wiki.target);
    if (!note) return `${HEADING_LINK}${encodeURIComponent(heading)}`;
    const target = state.field(assetsField).references[note];
    return target?.id ? noteHref(target.id, heading) : null;
  }
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === 'Link' || node.name === 'Autolink') {
      const url = node.getChild('URL');
      return url ? state.sliceDoc(url.from, url.to) : null;
    }
  }
  return null;
}

// Refuses typing or pasting past the server's content limits, which would otherwise end a co-editing session.
// Only user input is checked; remote collaborators' updates always apply so the shared document never forks.
const encoder = new TextEncoder();
const contentLimit = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(Transaction.userEvent) === undefined) return tr;
  const { length } = tr.newDoc;
  const tooLong = length > maxContentChars
    || (length * 3 > maxContentBytes && encoder.encode(tr.newDoc.toString()).length > maxContentBytes);
  return tooLong ? [] : tr;
});

// What is typed or pasted at a look waiting for its address, or over it, goes where the address belongs.
const fillLook = EditorState.transactionFilter.of((tr) => {
  const typed = tr.isUserEvent('input.type');
  if (!tr.docChanged || !(typed || tr.isUserEvent('input.paste'))) return tr;
  const { main } = tr.startState.selection; const line = tr.startState.doc.lineAt(main.from); let text = '';
  const blank = blankLooks(line.text, line.from).find(({ from, to }) => main.from >= from && main.to <= to);
  if (!blank) return tr;
  tr.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => { text += inserted.toString(); });
  const address = /^\s*(https?:\/\/\S+)\s*$/i.exec(text)?.[1]; const from = blank.from + '[]('.length;
  if (!address && !(typed && !tr.isUserEvent('input.type.compose') && main.empty && /^\S$/.test(text))) return tr;
  return { changes: { from, insert: address ?? text }, selection: { anchor: from + (address ?? text).length }, scrollIntoView: true,
    userEvent: address ? 'input.paste' : 'input.type' };
});

export function createLiveEditor(parent: HTMLElement, doc: string, options: LiveEditorOptions) {
  const external = StateEffect.define<null>();
  const follow = (target: EditorView, href: string) => {
    if (href.startsWith(HEADING_LINK)) revealHeadingIn(target, decodeURIComponent(href.slice(HEADING_LINK.length)));
    else options.onOpenLink(href);
  };
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, extensions: [
      options.collab || [history(), keymap.of(historyKeymap)], new LanguageSupport(noteLanguage), EditorView.lineWrapping, bidiLines,
      assetsField, focusField, tablesField, previewField, waitingField, contentLimit, fillLook, linkOpener.of((href) => follow(view, href)),
      editorMenu(menuSource(options)),
      placeholder(options.t('Type / for blocks and images, or paste and drop images here', '输入 / 插入图片和块，也可直接粘贴或拖入图片')),
      keymap.of([...formattingKeymap,
        ...(options.onPickImage ? [{ key: 'Mod-Shift-i', run: () => { options.onPickImage!(); return true; } }] : []),
        ...markdownKeymap, ...defaultKeymap, indentWithTab]),
      EditorView.focusChangeEffect.of((_state, focusing) => setFocus.of(focusing)),
      EditorView.contentAttributes.of({ 'aria-multiline': 'true',
        ...(options.labelledBy ? { 'aria-labelledby': options.labelledBy } : {}) }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !update.transactions.some((tr) => tr.effects.some((effect) => effect.is(external))))
          options.onChange(update.state.doc.toString());
      }),
      // Mod-click follows a link, as in Typora; a plain click places the caret and reveals the syntax.
      EditorView.domEventHandlers({ mousedown(event, target) {
        if (!(event.metaKey || event.ctrlKey)) return false;
        const pos = target.posAtCoords({ x: event.clientX, y: event.clientY });
        const href = pos === null ? null : linkAt(target, pos);
        if (!href) return false;
        event.preventDefault(); follow(target, href);
        return true;
      }, paste(event) {
        const files = attachmentFiles(event.clipboardData?.files);
        if (!files.length || !options.onImageFiles) return false;
        event.preventDefault(); options.onImageFiles(files);
        return true;
      }, drop(event, target) {
        const files = attachmentFiles(event.dataTransfer?.files);
        if (!files.length || !options.onImageFiles) return false;
        event.preventDefault();
        const pos = target.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos !== null) target.dispatch({ selection: { anchor: pos } });
        options.onImageFiles(files);
        return true;
      } }),
    ] }),
  });
  // The editor leaves what happens inside its widgets to them, so this listens on the page around it.
  view.dom.addEventListener('click', ({ target }) => {
    const button = (target as HTMLElement).closest<HTMLElement>('[data-unload]');
    if (button) leaveUnloaded(view, button);
  });
  // Read-only handle for integration tests and console debugging; jsdom cannot type into contenteditable.
  Object.defineProperty(parent, 'liveEditorView', { value: view, configurable: true });
  return {
    view,
    setValue(value: string) {
      if (value !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value },
        effects: external.of(null) });
    },
    setAssets(assets: Assets) { view.dispatch({ effects: setAssets.of(assets) }); },
    insertImage(markdown: string) { insertBlock(view, markdown); view.focus(); },
    destroy() { view.destroy(); },
  };
}

