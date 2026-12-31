// What apps copy when something is shared: a title, one address, and words of their own around them. Read by how those are worded
// and where they stand, not by site.
const EDGE = String.raw`[\s:：,，、|\-]|\p{Extended_Pictographic}|[\u200b-\u200d\ufe0f]`;
const AROUND: [RegExp, string][] = [
  [/^.*?复制打开[^，,]*[，,]\s*(?:看看)?/, ''],
  [/^.*?发布了一篇.*?快来看吧[！!]?/, ''],
  [/^\s*#在抖音，记录美好生活#/, ''],
  // A number before the brackets, and a code between two of the same emoji.
  [/^\s*\d{1,3}\s+(?=【)/, ''],
  [/(\p{Extended_Pictographic})\s*[A-Za-z0-9]{8,}\s*\1/gu, ''],
  [/\s+/g, ' '],
  [new RegExp(`^(?:${EDGE})+`, 'u'), ''],
  [new RegExp(`(?:\\s#|[.…]|${EDGE})+$`, 'u'), ''],
];
const SITE_ENDING = /\s*[-_|]\s*(?:小红书|哔哩哔哩|bilibili|抖音|TikTok)(?:\s*[-_|].*)?$/i;
const CODES = /[\x21-\x7e]*[@:/][\x21-\x7e]*/g;
const COPY_THIS = /^[^\p{L}\p{N}]*(?:把这段话)?(?:复制|this post is shared via)/iu;
const LONGEST = 80;
// No app shares more than this around an address, and the patterns above slow down with the square of the length.
const MOST = 2000;

const cleaned = (text: string) => AROUND.reduce((rest, [pattern, to]) => rest.replace(pattern, to), text);

function titleIn(text: string) {
  let title = cleaned(text);
  const inner = /^【(.*)】$/.exec(title)?.[1];
  // Brackets around everything hold the title; ones that only say whose work it is give way to the words after them.
  if (inner && !/[【】]/.test(inner.replace(/【[^【】]*】/g, ''))) title = inner;
  else title = title.replace(/^【[^【】]*作品】(?=.)/, '');
  title = cleaned(title.replace(SITE_ENDING, ''));
  return (title.match(/[\p{L}\p{N}]/gu)?.length ?? 0) > 1 ? title : null;
}

// The title in the text around one address (null when none is worth using), or nothing at all when this is writing rather than
// something shared: there something follows the address, if only a full stop, or it takes more than one short sentence to reach it.
export function sharedText(before: string, after: string): { title: string | null } | null {
  if (before.length + after.length > MOST) return null;
  const rest = after.replace(CODES, '').trim(); const copy = COPY_THIS.test(rest);
  if (!copy && rest && (before.trim() || /[\p{L}\p{N}]/u.test(rest))) return null;
  // A list item, quote or heading is the note's own.
  if (/^\s*(?:[-*+>]|#{1,6}|\d+[.)])\s/.test(before)) return null;
  const title = titleIn(before);
  if (copy || /复制打开/.test(before) || !before.trim()) return { title: title && title.slice(0, 200) };
  return title && title.length <= LONGEST && !/。|[.!?]\s/.test(title) ? { title } : null;
}
