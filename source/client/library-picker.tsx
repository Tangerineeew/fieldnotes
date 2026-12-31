import { useEffect, useRef, useState } from 'react';
import { Icon, IconButton } from './icons';
import { noteGlyph } from './finder';
import type { Translate } from './i18n';


export type LibraryNote = {
  id: string; title: string; icon?: string | null; path: string; private: boolean; snapshot_only: boolean;
  in_trip: 'linked' | 'deleted' | null
};
export type Addition = { note_id: string; mode: 'live' | 'snapshot' };
export type AddResult = { added: string[]; failed: { note_id: string; reason: string }[] };

// Chooses notes from the library for a trip. How they are added is asked once for all of them, every time and with no answer
// filled in; a note others shared privately can only be copied, so it is never part of the question. What could not be added
// stays chosen, with the reason.
export function LibraryPicker({ findNotes, onAdd, onClose, t }: {
  findNotes: (query: string) => Promise<{ notes: LibraryNote[]; has_more: boolean }>;
  onAdd: (additions: Addition[]) => Promise<AddResult>; onClose: () => void; t: Translate;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ notes: LibraryNote[]; has_more: boolean } | null>(null);
  const [problem, setProblem] = useState('');
  const [chosen, setChosen] = useState<LibraryNote[]>([]);
  const [mode, setMode] = useState<Addition['mode'] | null>(null);
  const [result, setResult] = useState<(AddResult & { titles: Map<string, string> }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const needle = query.trim();
  const added = result?.added.length ?? 0;
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => void findNotes(needle).then((next) => { if (alive) { setFound(next); setProblem(''); } },
      (error) => { if (alive) setProblem(error instanceof Error ? error.message : String(error)); }), needle ? 200 : 0);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [needle, added, attempt]);
  const isChosen = (note: LibraryNote, list = chosen) => list.some((item) => item.id === note.id);
  const toggle = (note: LibraryNote) => setChosen((list) => isChosen(note, list) ? list.filter((item) => item.id !== note.id)
    : [...list, note]);
  // Notes chosen in an earlier search stay in sight above what this one finds.
  const rows = [...chosen.filter((note) => !found?.notes.some((item) => item.id === note.id)), ...(found?.notes ?? [])];
  const copies = chosen.filter((note) => note.snapshot_only).length;
  const asks = chosen.length > copies;
  async function add() {
    setBusy(true);
    const next = await onAdd(chosen.map((note) => ({ note_id: note.id, mode: note.snapshot_only ? 'snapshot' : mode! })));
    setBusy(false);
    setResult((last) => ({ added: [...(last?.added ?? []), ...next.added], failed: next.failed,
      titles: new Map(chosen.map((note) => [note.id, note.title])) }));
    setChosen(chosen.filter((note) => next.failed.some((item) => item.note_id === note.id)));
  }
  return <form className="fn-library-picker" onSubmit={(event) => { event.preventDefault(); void add(); }}>
    <div className="fn-search fn-finder-search">
      <Icon name="search" />
      <input ref={field} className="trek-input" type="search" dir="auto" maxLength={120} value={query}
        aria-label={t('Search all notes', '搜索全部笔记')} placeholder={t('Search all notes', '搜索全部笔记')} onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }} />
      {query && <IconButton label={t('Clear Search', '清除搜索')} icon="close" className="fn-search-clear"
        onClick={() => { setQuery(''); field.current?.focus(); }} />}
    </div>
    <p className="fn-field-hint">{found?.has_more ? t('Showing the first {count}. Search to narrow them down.',
      '只显示前 {count} 篇，可以搜索来缩小范围。', { count: found.notes.length })
      : t('Searching also finds notes others have made public.', '搜索时也会找到别人公开的笔记。')}</p>
    {problem && <p className="fn-library-problem" role="alert">{problem}{' '}
      <button type="button" className="fn-text-button" onClick={() => { setProblem(''); setAttempt((count) => count + 1); }}>
        {t('Retry', '重试')}</button></p>}
    {rows.length > 0 ? <ul className="fn-grant-list fn-library-list">{rows.map((note) => <li key={note.id}>
      <label className="fn-grant-option">
        <input type="checkbox" checked={isChosen(note)} disabled={busy || (Boolean(note.in_trip) && !isChosen(note))}
          onChange={() => toggle(note)} />
        <span className="fn-library-note">{noteGlyph(note, 'fn-note-icon--inline')}<bdi>{note.title}</bdi>
          {note.path && <span className="trek-muted" dir="auto">{note.path}</span>}</span>
        <span className="trek-muted">{note.in_trip === 'linked' ? t('Already in this trip', '已在旅行中')
          : note.in_trip === 'deleted' ? t('In the trip’s Recently Deleted', '在旅行的“最近删除”里')
            : note.snapshot_only ? t('Snapshot only', '只能做快照') : ''}</span>
      </label></li>)}</ul>
      : !problem && <p className="trek-muted" role="status">{found ? t('No matching notes', '没有匹配的笔记')
        : t('Searching notes…', '正在查找笔记…')}</p>}
    {asks && <fieldset className="fn-library-modes" disabled={busy}>
      <legend>{t('How should they be added?', '用哪种方式添加？')}</legend>
      {([['live', t('Live reference', '实时引用'), t('Follows the original: later edits to it show in the trip too.',
        '跟着原笔记走：之后修改原笔记，旅行里也会更新。')],
      ['snapshot', t('Snapshot', '快照'), t('A separate copy for the trip: later edits to one leave the other as it is.',
        '单独复制一份给旅行：之后两边各改各的，互不影响。')]] as const).map(([value, name, meaning]) => <label key={value}
        className="fn-grant-option">
        <input type="radio" name="library-mode" value={value} checked={mode === value} onChange={() => setMode(value)} />
        <span><strong>{name}</strong><small>{meaning}</small></span></label>)}
    </fieldset>}
    {result && result.failed.length > 0 && <div className="fn-library-problem" role="alert">
      <p>{t('Added: {added}. Not added: {failed}.', '已添加 {added} 篇，没有添加 {failed} 篇。',
        { added, failed: result.failed.length })}</p>
      <ul>{result.failed.map((item) => <li key={item.note_id}><bdi>{result.titles.get(item.note_id)}</bdi>: {item.reason}</li>)}</ul>
    </div>}
    {/* What adding does with these notes, and the buttons, stay in sight however long the window is. */}
    <div className="fn-library-footer">
      {copies > 0 && <p className="fn-grant-warning">{asks
        ? t('Always added as snapshots, because others shared them with you privately: {count}',
          '别人私下共享给你的笔记始终按快照添加：{count} 篇', { count: copies })
        : t('Others shared these with you privately, so the trip gets a copy. Later edits to the originals will not show in it.',
          '这些笔记是别人私下共享给你的，所以会复制一份到旅行；原笔记之后的修改不会出现在旅行里。')}</p>}
      {chosen.some((note) => note.private) && <p className="fn-grant-warning"><strong>{t(
        'Everyone on this trip will be able to read the private notes you add.', '你添加的私人笔记，旅行成员都能看到。')}</strong></p>}
      <div className="trek-cluster fn-grant-actions">
        <button type="button" className="trek-btn trek-btn--ghost" onClick={onClose}>
          {added ? t('Done', '完成') : t('Cancel', '取消')}</button>
        <button className="trek-btn trek-btn--primary" disabled={busy || !chosen.length || (asks && !mode)}>
          {t('Add to Trip', '添加到旅行')}{chosen.length > 0 && ` (${chosen.length})`}</button>
      </div>
    </div>
  </form>;
}
