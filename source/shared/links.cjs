'use strict';

// The sites a link is known by, told by the exact host and the shape of the address, never by looking for a name in it. `short`
// matches an address that does not give the id away, most often one that only redirects; `video: false` is one that is no video.
const SHORT = /^\/[\w-]+\/?$/;
const SITES = [
  { site: 'youtube', hosts: ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'],
    id: ({ pathname, searchParams }) => pathname === '/watch' ? /^[\w-]{11}$/.exec(searchParams.get('v') || '')?.[0]
      : /^\/(?:shorts|live|embed)\/([\w-]{11})\/?$/.exec(pathname)?.[1] },
  { site: 'youtube', hosts: ['youtu.be'], id: ({ pathname }) => /^\/([\w-]{11})\/?$/.exec(pathname)?.[1] },
  { site: 'bilibili', hosts: ['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'],
    id: ({ pathname }) => /^\/video\/(BV[0-9A-Za-z]{10}|av\d{1,15})\/?$/i.exec(pathname)?.[1] },
  { site: 'bilibili', hosts: ['b23.tv'], short: SHORT },
  { site: 'vimeo', hosts: ['vimeo.com', 'www.vimeo.com'],
    id: ({ pathname }) => /^\/(?:channels\/[\w-]+\/)?(\d{6,12}(?:\/[0-9a-f]{6,20})?)\/?$/.exec(pathname)?.[1] },
  { site: 'vimeo', hosts: ['player.vimeo.com'], id: ({ pathname }) => /^\/video\/(\d{6,12})\/?$/.exec(pathname)?.[1] },
  { site: 'douyin', hosts: ['douyin.com', 'www.douyin.com', 'www.iesdouyin.com'],
    id: ({ pathname, searchParams }) => /^(?:\/share)?\/video\/(\d{10,25})\/?$/.exec(pathname)?.[1]
      || /^\d{10,25}$/.exec(searchParams.get('modal_id') || '')?.[0] },
  // A post of pictures, about which Douyin tells nothing.
  { site: 'douyin', hosts: ['douyin.com', 'www.douyin.com', 'www.iesdouyin.com'], video: false,
    short: /^(?:\/share)?\/note\/\d{10,25}\/?$/ },
  { site: 'douyin', hosts: ['v.douyin.com'], short: SHORT },
  { site: 'tiktok', hosts: ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'],
    id: ({ pathname }) => /^\/@[\w.-]+\/video\/(\d{10,25})\/?$/.exec(pathname)?.[1] },
  { site: 'tiktok', hosts: ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'], video: false,
    id: ({ pathname }) => /^\/@[\w.-]+\/photo\/(\d{10,25})\/?$/.exec(pathname)?.[1] },
  { site: 'tiktok', hosts: ['tiktok.com', 'www.tiktok.com'], short: /^\/t\/[\w-]+\/?$/ },
  { site: 'tiktok', hosts: ['vm.tiktok.com', 'vt.tiktok.com'], short: SHORT },
  { site: 'xiaohongshu', hosts: ['xiaohongshu.com', 'www.xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'www.rednote.com'],
    short: /^/, video: false },
];

function webAddress(raw) {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function siteOf(raw) {
  const url = webAddress(raw);
  if (!url || url.port) return null;
  for (const { site, hosts, id, short, video = true } of SITES) {
    if (!hosts.includes(url.hostname)) continue;
    const found = short ? null : id(url);
    if (found || short?.test(url.pathname)) return { site, id: found, video };
  }
  return null;
}

// What a link's preview is kept under: its address without the fragment, or null for anything but a web address.
function previewKey(raw) {
  const url = webAddress(raw);
  if (!url) return null;
  url.hash = '';
  return url.href;
}

// `[title](address "mention")`: the addresses a text asks to be shown as a mention, a bookmark or a video.
const STYLED_LINK = /\]\(<?(https?:\/\/[^\s<>]{1,2048})>?\s+["'(](?:mention|bookmark|embed)["')]\s*\)/gi;
const styledLinks = (content) =>
  [...new Set([...String(content).matchAll(STYLED_LINK)].map((match) => previewKey(match[1])).filter(Boolean))];

// `![alt](source "title")`, `[[target|label]]` and `[label](address)`. What each may hold stops where the next could begin, so a
// text of nothing but openings is read in one go instead of once from every opening.
const imagePattern = /!\[((?:(?!!\[)[^\]])*)\]\(((?:(?!\]\()[^)\s])+)(?:\s+["'](?:(?!\]\()[^)])*["'])?\)/g;
const wikilinkPattern = /\[\[((?:(?!\[\[)[^\]|\n])+)(?:\|((?:(?!\[\[)[^\]\n])*))?\]\]/g;
const linkPattern = /!?\[([^[\]]*)\]\((?:(?!\]\()[^)])*\)/g;

module.exports = { siteOf, previewKey, styledLinks, imagePattern, wikilinkPattern, linkPattern };
