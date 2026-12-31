export type Site = 'youtube' | 'bilibili' | 'vimeo' | 'douyin' | 'tiktok' | 'xiaohongshu';
export function siteOf(raw: string): { site: Site; id: string | null; video: boolean } | null;
export function previewKey(raw: string): string | null;
export function styledLinks(content: string): string[];
export const imagePattern: RegExp;
export const wikilinkPattern: RegExp;
export const linkPattern: RegExp;
