import { useRef, useLayoutEffect } from 'react';


const FULL_WIDTH = /[\u2e80-\uffff]/g;
// Two characters a line may end between; beside any other mark the browser knows for itself.
const APART = /^[\p{L}\p{N}\p{Pe}\p{Pf}][\p{L}\p{N}\p{Ps}\p{Pi}]$/u;
// What reads as one word though a space or the dictionary parts it: a run of katakana, and Latin words in a row.
const COMPOUND = /([\u30a1-\u30fa\u30fc-\u30fe]+|[\p{sc=Latin}\d][^\u2e80-\u{10ffff}\p{Ps}\p{Pe}\p{Pi}\p{Pf},;:!?|\n]*[\p{sc=Latin}\d])/gu;
const dictionary = new Intl.Segmenter(undefined, { granularity: 'word' });

// What stays on one line: up to nine full-width letters, or twice as many others.
export const isShort = (text: string) => text.replace(FULL_WIDTH, '$&$&').length <= 18;

// Chinese and Japanese put no space between words, so a browser ends a line anywhere in them. Here a line ends only between two words:
// a mark or a single letter stays with the word before it, an opening mark with the one after, and a short compound is one word.
// Which of those places a line ends at is the browser's to choose (see the styles).
export function keepWords(element: HTMLElement) {
  const page = element.ownerDocument;
  const walker = page.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const text = nodes.map((node) => node.data).join('');
  if (text.search(FULL_WIDTH) < 0) return;

  const inside = new Set<number>();
  for (const { 0: compound, index } of text.matchAll(COMPOUND)) {
    if (isShort(compound)) for (let at = 1; at < compound.length; at += 1) inside.add(index + at);
  }
  const ends = new Set<number>();
  for (const { segment, index, isWordLike } of dictionary.segment(text)) {
    const single = isWordLike && segment.length === 1;
    if (!single && !inside.has(index) && APART.test(text.slice(index - 1, index + 1))) ends.add(index);
  }

  let at = 0;
  for (const node of nodes) {
    const shown: (Node | string)[] = [];
    let from = at;
    for (const stop = at + node.length; at < stop; at += 1) {
      if (!ends.has(at)) continue;
      shown.push(...phrases(page, text.slice(from, at)), page.createElement('wbr'));
      from = at;
    }
    node.replaceWith(...shown, ...phrases(page, text.slice(from, at)));
  }
}

function phrases(page: Document, text: string) {
  return text.split(COMPOUND).map((part, at) => {
    if (at % 2 === 0 || !isShort(part)) return part;
    const phrase = page.createElement('span');
    phrase.className = 'fn-phrase';
    phrase.textContent = part;
    return phrase;
  });
}

// The same for a title drawn by React.
export function Words({ text }: { text: string }) {
  const title = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    title.current!.textContent = text;
    keepWords(title.current!);
  }, [text]);
  return <span ref={title} />;
}
