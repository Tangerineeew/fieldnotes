import DOMPurify from 'dompurify';
import { Lexer, marked, type Token, type Tokens } from 'marked';
import { IMAGE_TAG, LINK_TEXT, PAGE, materializeReferences, type LinkText, type ReferenceLinks } from './markdown';

// Which lines of a note are a table, answered by the page itself: numbered comments go between the blocks through its own parser and
// sanitizer, and those a table then holds are the blocks it spans.

// `from` and `to` run from where the table's own text starts to the end of its last line. `text` is that text as the page reads it,
// without the indent and quote marks of what the table sits in.
export type NoteTable = { from: number; to: number; text: string; html: boolean };

// The point before the block `index` of `siblings`, on this line of the note.
type Mark = { siblings: Token[]; index: number; line: number };
const MARK = '\uE010';

const lineBreaks = (text: string) => text.split('\n').length - 1;
const hasTag = (block: Token) => block.raw.includes('<');
const blocksIn = (block: Token): Token[][] => block.type === 'blockquote' ? [block.tokens!]
  : block.type === 'list' ? (block as Tokens.List).items.map((item) => item.tokens) : [];
// A block with no tag or table in it has no bearing on where a table ends.
const bears = (block: Token): boolean => block.type === 'table' || hasTag(block) || blocksIn(block).some((inner) => inner.some(bears));

// The blocks with a mark on either side of each that bears on a table; what bears on none keeps only its outer element.
function markBlocks(siblings: Token[], line: number, marks: Mark[]): Token[] {
  const result: Token[] = []; let after = false;
  const mark = (index: number) => {
    const comment = `<!--${MARK}${marks.push({ siblings, index, line }) - 1}-->`;
    result.push({ type: 'html', raw: comment, text: comment, block: true, pre: false });
  };
  siblings.forEach((block, index) => {
    const bearing = bears(block); let at = line;
    if (bearing || after) mark(index);
    const inner = bearing ? blocksIn(block).map((blocks, item) => {
      const tokens = markBlocks(blocks, at, marks);
      if (block.type === 'list') at += lineBreaks((block as Tokens.List).items[item].raw);
      return tokens;
    }) : [];
    const items = inner.map((tokens, item) => ({ ...(block as Tokens.List).items?.[item], tokens }));
    result.push(inner.length || !hasTag(block) ? { ...block, tokens: inner[0] ?? [], items, header: [], rows: [] } as Token : block);
    line += lineBreaks(block.raw); after = bearing;
  });
  if (after) mark(siblings.length);
  return result;
}

// The marks around each table. The document is parsed apart from the page, so it loads and runs nothing and is never shown.
function tableMarks(html: string, marks: Mark[]) {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const markOf = (node: Node): Mark | undefined => marks[Number(node.nodeValue?.split(MARK)[1])];
  const nodes = function* () {
    const walker = page.createTreeWalker(page, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeName === 'TABLE' || markOf(node)) yield node;
  };
  // What a table may not hold is moved out in front of it, marks and all, and no longer says where it was written. Such a mark sits in
  // an element that ends before the table, which only shows until the sanitizer drops the element.
  const moved: Node[] = []; const passed: Node[] = [];
  for (const node of nodes()) {
    if (node.nodeName !== 'TABLE') passed.push(node);
    else while (!passed.at(-1)!.parentNode!.contains(node)) moved.push(passed.pop()!);
  }
  moved.forEach((mark) => (mark as Comment).remove());
  DOMPurify.sanitize(page.documentElement, { ...PAGE, ALLOWED_TAGS: [...PAGE.ALLOWED_TAGS, 'html', 'head', 'body', '#comment'],
    IN_PLACE: true });

  const found: { open: Mark; close?: Mark }[] = []; let open: Mark; let table: Node | undefined;
  for (const node of nodes()) {
    const inside = table?.contains(node); const mark = markOf(node);
    if (mark) {
      if (table && !inside) { found.at(-1)!.close = mark; table = undefined; }
      open = mark;
    } else if (!inside) {
      // Tables with no mark between them share a block, so they are drawn together.
      if (!table) found.push({ open: open! });
      table = node;
    }
  }
  return found;
}

export function tablesIn(source: string, references: ReferenceLinks = {}, linkText: LinkText = LINK_TEXT): NoteTable[] {
  // As the page prepares it, line for line.
  const read = materializeReferences(source.replace(IMAGE_TAG, (tag) => tag.replace(/[^\n]/g, '')), references, linkText, []);
  const lexer = new Lexer(); lexer.blockTokens(read, lexer.tokens);
  for (const { src, tokens } of lexer.inlineQueue) if (src.includes('<')) lexer.inlineTokens(src, tokens);
  const marks: Mark[] = []; const blocks = markBlocks(lexer.tokens, 0, marks);
  if (!marks.length) return [];
  const written = source.split('\n'); const readLines = read.split('\n'); const starts = [0];
  for (const line of written) starts.push(starts.at(-1)! + line.length + 1);
  return tableMarks(marked.parser(blocks), marks).flatMap(({ open, close }) => {
    // Unclosed, a table holds the rest of the note. After a checkbox, HTML is read as running text, which on its own it would not be.
    if (open.siblings !== close?.siblings || open.siblings[open.index - 1]?.type === 'checkbox') return [];
    const spanned = open.siblings.slice(open.index, close.index);
    const lines = spanned.map((block) => block.raw).join('').trimEnd().split('\n').map((line, index) => {
      const own = line.trim(); const at = open.line + index; const full = readLines[at]?.trimEnd() ?? '';
      const lead = full.length - own.length; const indent = line.slice(0, line.search(/\S|$/));
      // Past its lead a line is taken as written, before its links were filled in. An embed counts only at the very start of a
      // written line, where one after a lead is not.
      const text = own && (written[at] ?? '').slice(lead); const spaced = lead && text.startsWith('![[') ? indent || ' ' : indent;
      return { lead, text: `${spaced}${text}`, matches: full.endsWith(own) };
    });
    // The parser drops a line break where a quote runs on without its mark, which would put what follows a line too high.
    if (!lines.every(({ matches }) => matches)) return [];
    return { from: starts[open.line] + lines[0].lead, to: starts[open.line + lines.length] - 1,
      text: lines.map(({ text }) => text).join('\n'), html: spanned[0].type !== 'table' };
  });
}
