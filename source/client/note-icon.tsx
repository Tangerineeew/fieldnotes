import { useRef, useState } from 'react';
import { Icon } from './icons';
import { useDismiss } from './popover';
import type { Translate } from './i18n';
import { maxIconChars } from '../shared/limits.json';


const SUGGESTED = ['📝', '💡', '📍', '🗺️', '🧳', '✈️', '🚃', '🚄', '🚌', '🚕', '⛴️', '🏨',
  '🍜', '🍣', '☕', '🗾', '🏯', '⛩️', '🗻', '🌸', '🎫', '💴', '🛂', '📶'];
const IMAGE_SIZE = 128;
const isImage = (icon: string) => icon.startsWith('data:image/');
// The first user-perceived character, so a flag or ZWJ emoji is never cut in half.
export const firstGrapheme = (text: string) => new Intl.Segmenter().segment(text)[Symbol.iterator]().next().value?.segment ?? '';

export function NoteIcon({ icon, className = '' }: { icon?: string | null; className?: string }) {
  if (!icon) return null;
  return isImage(icon) ? <img className={`fn-note-icon fn-note-icon--image ${className}`} src={icon} alt="" aria-hidden="true" />
    : <span className={`fn-note-icon ${className}`} aria-hidden="true">{icon}</span>;
}

// Center-crops to a square and re-encodes small, so an uploaded photo fits the server's limit of 150,000 characters.
async function iconFromFile(file: File): Promise<string> {
  const source = await new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file); const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unsupported')); };
    image.src = url;
  });
  for (const [size, quality] of [[IMAGE_SIZE, 0.86], [96, 0.75], [64, 0.7]] as const) {
    const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
    const side = Math.min(source.naturalWidth, source.naturalHeight);
    canvas.getContext('2d')!.drawImage(source, (source.naturalWidth - side) / 2, (source.naturalHeight - side) / 2,
      side, side, 0, 0, size, size);
    const encoded = canvas.toDataURL('image/webp', quality);
    const icon = encoded.startsWith('data:image/webp') ? encoded : canvas.toDataURL('image/jpeg', quality);
    if (icon.length <= maxIconChars) return icon;
  }
  throw new Error('too-large');
}

// A note's icon stands above its title and opens the panel over the page. A folder's sits in a form as a field, `id` naming it, and
// opens the panel between the fields, where a window's edge cannot cut it off.
export function IconPicker({ icon, onChange, t, folder = false, id, startOpen = false }: {
  icon: string | null; onChange: (icon: string | null) => void; t: Translate; folder?: boolean; id?: string; startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const label = folder ? t('Icon', '图标') : t('Note icon', '笔记图标');
  const [custom, setCustom] = useState('');
  const [problem, setProblem] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // A folder's panel takes room in its form: closing on a press elsewhere would move the button being pressed from under it.
  useDismiss(open && !folder, root, () => setOpen(false), trigger);
  const choose = (next: string | null) => { onChange(next); setOpen(false); setCustom(''); setProblem(''); };
  async function upload(chosen: File | undefined) {
    if (!chosen) return;
    try { choose(await iconFromFile(chosen)); } catch (error) {
      setProblem(error instanceof Error && error.message === 'too-large' ? t('Image is too large to use as an icon.', '图片太大，无法用作图标。')
        : t('Unsupported image.', '不支持这种图片。'));
    }
    if (file.current) file.current.value = '';
  }
  function applyCustom() {
    // Mirrors the server rule, so a rejected icon never reaches a live co-editing session.
    if (/[<>]/.test(custom)) setProblem(t('Icons cannot contain < or >.', '图标不能包含 < 或 >。'));
    else if (custom.trim()) choose(custom.trim());
  }
  // Escape closes the panel alone, not the window or popover it is in.
  return <div className={`fn-icon-picker${folder ? ' fn-icon-picker--folder' : ''}`} ref={root} onKeyDown={(event) => {
    if (open && event.key === 'Escape') { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
    <button ref={trigger} type="button" id={id} className={`fn-icon-picker-trigger${icon ? ' has-icon' : ''}`}
      aria-label={icon || folder ? label : undefined}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      {icon ? <NoteIcon icon={icon} className={folder ? '' : 'fn-note-icon--large'} />
        : folder ? <Icon name="folder" /> : <span className="fn-icon-picker-placeholder">{t('+ Add Icon', '+ 添加图标')}</span>}
    </button>
    {open && <div className="fn-icon-picker-panel" role="dialog" aria-label={label}>
      <div className="fn-icon-picker-grid">{SUGGESTED.map((emoji) =>
        <button key={emoji} type="button" aria-label={emoji} onClick={() => choose(emoji)}>{emoji}</button>)}</div>
      {/* Not a form: the picker often sits in one, which Enter here must not send. */}
      <div className="fn-icon-picker-custom">
        <input className="trek-input" maxLength={16} value={custom} placeholder={t('Any emoji', '任意 emoji')}
          aria-label={t('Custom emoji', '自定义 emoji')} onChange={(event) => setCustom(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); applyCustom(); } }} />
        <button type="button" className="trek-btn trek-btn--secondary" disabled={!custom.trim()} onClick={applyCustom}>
          {t('Use', '使用')}</button>
      </div>
      <div className="trek-cluster fn-icon-picker-actions">
        <button type="button" className="trek-btn trek-btn--ghost"
          onClick={() => file.current?.click()}>{t('Upload Image', '上传图片')}</button>
        {icon && <button type="button" className="trek-btn trek-btn--ghost" onClick={() => choose(null)}>{t('Remove', '移除')}</button>}
      </div>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif"
        hidden onChange={(event) => void upload(event.target.files?.[0])} />
      {problem && <p className="fn-icon-picker-problem" role="alert">{problem}</p>}
    </div>}
  </div>;
}
