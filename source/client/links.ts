import type { Translate } from './i18n';
import type { ReferenceLinks } from './markdown';
import { cardHead } from './trek-objects';
import { iconElement } from './icons';
import { blockedNotice } from './blocked';
import { previewKey, siteOf, type Site } from '../shared/links.cjs';

export { previewKey, siteOf, styledLinks } from '../shared/links.cjs';

// How a web link asks to be shown, written as its title: `[Guide](https://… "bookmark")`. Elsewhere it stays an ordinary link.
// With `plain` after it, nothing is ever read from its page.
export type LinkStyle = 'mention' | 'bookmark' | 'embed';
export const linkStyleOf = (title: string | null | undefined) =>
  (/^(mention|bookmark|embed)(?: plain)?$/.exec(title || '')?.[1] as LinkStyle | undefined) ?? null;
// What the server keeps about a page; any of it may be missing, and all of it often is. `blocked` is a site not allowed yet.
export type LinkPreview = { title: string; description: string; image: string | null; icon: string | null; blocked: string | null };

let t: Translate = (en) => en;
export function setLinkText(translate: Translate) { t = translate; }

const SITE_NAMES: Record<Site, () => string> = { youtube: () => 'YouTube', vimeo: () => 'Vimeo', tiktok: () => 'TikTok',
  bilibili: () => t('Bilibili', '哔哩哔哩'), douyin: () => t('Douyin', '抖音'),
  xiaohongshu: () => t('Xiaohongshu', '小红书') };
const PLAY = 'M8.5 6.2v11.6a.6.6 0 0 0 .9.5l9.2-5.8a.6.6 0 0 0 0-1L9.4 5.7a.6.6 0 0 0-.9.5z';
export const WEB = 'M20 12a8 8 0 1 1-16 0a8 8 0 1 1 16 0z M4 12h16 '
  + 'M12 4c2.4 2.3 3.4 5 3.4 8s-1 5.7-3.4 8c-2.4-2.3-3.4-5-3.4-8s1-5.7 3.4-8z';

// An address as something to read: no protocol, no query, not too long.
export function shortAddress(href: string) {
  const { hostname, pathname } = new URL(href);
  const address = `${hostname.replace(/^www\./, '')}${pathname === '/' ? '' : pathname}`;
  return address.length > 60 ? `${address.slice(0, 59)}…` : address;
}
// What a look still without its address asks for, as its menu entry does.
export const lookHint = (style: LinkStyle) => (style === 'mention'
  ? t('Paste an address; it reads as icon and title', '粘贴网址，在句子里显示图标和标题')
  : t('Paste an address; it shows as a card', '粘贴网址，显示为卡片'));
export const isAddress = (text: string) => /^https?:\/\//i.test(text);

// The address `text` starts with, for one standing by itself. Chinese puts no space after it, so its punctuation ends the address too.
// A path already in Chinese, such as an encyclopedia's, may hold some, so there only the marks at its very end fall off.
const MARKS = '，。！？；：、…～（）【】《》〈〉「」『』“”‘’';
const BARE = new RegExp(`^[\\x21-\\x3b\\x3d-\\x7e]*(?=[${MARKS}])|^(?:[${MARKS}]*[^\\s<${MARKS}])*`);
export const bareAddress = (text: string) => BARE.exec(text)![0];

function part(doc: Document, className: string, ...content: (Node | string)[]) {
  const span = doc.createElement('span'); span.className = className; span.append(...content);
  return span;
}
function picture(doc: Document, className: string, src: string) {
  const image = doc.createElement('img'); image.className = className; image.src = src; image.alt = '';
  return image;
}

// Turns a rendered link into a mention (icon and title in the line) or a card, the same card a trip item has. The text its writer
// gave it is its title; a page's own title only stands in for an address, and until there is one a card goes by its site's name.
function dress(anchor: HTMLAnchorElement, style: LinkStyle, card: boolean, preview: LinkPreview | undefined): HTMLElement {
  const doc = anchor.ownerDocument; const href = anchor.getAttribute('href')!; const known = siteOf(href);
  const text = anchor.textContent!.trim();
  const short = shortAddress(href); const name = known ? SITE_NAMES[known.site]() : new URL(href).hostname.replace(/^www\./, '');
  const title = text && !isAddress(text) && text !== short ? text : preview?.title || (card ? name : short);
  const site = title !== name ? name : short !== name ? short : '';
  const watch = style === 'embed' && known?.video; const cover = card && preview?.image;
  const icon = preview?.icon && !(card && watch && !cover) ? picture(doc, 'fn-link-icon', preview.icon)
    : iconElement(doc, known?.video ? PLAY : WEB, card ? 'fn-trek-svg' : 'fn-link-icon fn-link-icon--line');
  anchor.title = href; anchor.setAttribute('aria-label', [title, site, t('Opens in a new tab', '在新标签页打开')].filter(Boolean).join(', '));
  if (!card) {
    anchor.className = 'fn-link-mention'; anchor.replaceChildren(icon, Object.assign(doc.createElement('bdi'), { textContent: title }));
    return anchor;
  }
  anchor.className = 'fn-trek-main';
  anchor.innerHTML = cardHead('', title, [site, !watch && preview?.description].filter(Boolean).join(' · '));
  anchor.querySelector('.fn-trek-tile')!.append(icon);
  if (cover) anchor.append(part(doc, 'fn-link-cover', picture(doc, '', cover), ...(watch ? [iconElement(doc, PLAY, 'fn-trek-svg')] : [])));
  const box = part(doc, `fn-trek fn-link-card${cover ? ' fn-link-card--cover' : ''}`); anchor.replaceWith(box); box.append(anchor);
  return box;
}

// Alone on its line in a paragraph of the note itself: what comes before ends a line and what comes after starts one. A list item
// with nothing else in it is such a line too.
function alone(anchor: HTMLAnchorElement, root: HTMLElement) {
  const block = anchor.parentElement!; const item = block.closest('li');
  if (item) return /^(?:LI|P)$/.test(block.tagName) && !item.closest('blockquote') && item.children.length === 1
    && item.textContent!.trim() === anchor.textContent!.trim();
  if (block.tagName !== 'P' || (block.parentElement !== root && !block.parentElement!.matches('.fn-embed-body'))) return false;
  const edge = (node: Node | null, line: RegExp) => !node || node.nodeName === 'BR' || (node.nodeType === 3 && line.test(node.nodeValue!));
  return edge(anchor.previousSibling, /\n[ \t]*$/) && edge(anchor.nextSibling, /^[ \t]*\n/);
}

// A bookmark or video in running text, a quote or a table reads as a mention: only a line of its own has room for a card.
export function mountLinks(root: HTMLElement, references: ReferenceLinks) {
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[title]')).flatMap((anchor) => {
    const style = linkStyleOf(anchor.title); const key = previewKey(anchor.getAttribute('href') || '');
    if (!style || !key || anchor.querySelector('img, .fn-pdf-slot')) return [];
    const found = anchor.title.endsWith(' plain') ? undefined : references[key];
    return [{ anchor, style, card: style !== 'mention' && alone(anchor, root),
      preview: found && 'preview' in found ? found.preview : undefined }];
  });
  for (const { anchor, style, card, preview } of links) {
    // A card takes a line of its own, so the break after it would only add an empty one.
    if (card && anchor.nextSibling?.nodeName === 'BR') anchor.nextSibling.remove();
    const shown = dress(anchor, style, card, preview);
    if (!preview?.blocked) continue;
    const both = part(anchor.ownerDocument, 'fn-link-blocked'); shown.replaceWith(both);
    both.append(shown, blockedNotice(anchor.ownerDocument, preview.blocked, anchor.href));
  }
}
