import { translate, type Vars } from './i18n';
import { bodyLimitBytes, bodyPartChars } from '../shared/limits.json';


export type Invoke = <T>(path: string, options?: { method: string; body: unknown }) => Promise<T>;
export type Envelope = { error: string; status: number; template?: string; params?: Vars };

// `code` is the HTTP status (the collab session tells fatal from retryable by it); `template` is the English
// message, so callers can recognise a failure without depending on the translated text.
export class RequestError extends Error {
  constructor(message: string, readonly code: number, readonly template: string) { super(message); }
}

// TREK caps how often a plugin may call it, so a request refused while Fieldnotes (503) or the host (429) is busy succeeds once
// that budget refills: it is asked again after a growing pause.
export const PAUSES = [1000, 2000, 4000];
export const isBusy = (error: unknown) => error instanceof RequestError && (error.code === 503 || error.code === 429);
export async function whenIdle<T>(request: () => Promise<T>, pauses = PAUSES, onWait = () => {}): Promise<T> {
  for (const pause of pauses) {
    try { return await request(); }
    catch (error) {
      if (!isBusy(error)) throw error;
      onWait();
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return request();
}

// Requests that only read, or that leave the same thing however often they are sent, wait out a busy spell by themselves. Anything
// that would make a second folder or comment is not among them.
const REPEATABLE: Record<string, string[] | true> = { '/references': true, '/assets': true, '/previews': true, '/upload': true,
  '/trip-add': true, '/trip-intent': ['take'], '/folder': ['collaborators'],
  '/trip': ['list', 'folders', 'comments', 'backlinks', 'days', 'files', 'file', 'objects', 'deleted', 'reference', 'link_targets',
    'previews', 'assets', 'can_edit', 'links', 'take_note', 'snapshot_history', 'snapshot_version', 'upload', 'begin_note', 'begin_library',
    'open_note'] };
export function patient(invoke: Invoke, onWait?: () => void): Invoke {
  return <T,>(path: string, options?: { method: string; body: unknown }) => {
    const repeatable = !options || REPEATABLE[path];
    const again = Array.isArray(repeatable) ? repeatable.includes((options!.body as { action: string }).action) : repeatable;
    return again ? whenIdle(() => invoke<T>(path, options), PAUSES, onWait) : invoke<T>(path, options);
  };
}

// Base64 for bytes of any size: `String.fromCharCode` takes them in slices, since spreading a large array overflows the stack.
export function encodeBase64(bytes: Uint8Array) {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}
// `crypto.randomUUID` is missing where TREK is served over plain HTTP.
export function randomId() {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-4$3-8$4-$5');
}
export const decodeBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const isEnvelope = (value: unknown): value is Envelope => typeof value === 'object' && value !== null
  && typeof (value as Envelope).error === 'string' && typeof (value as Envelope).status === 'number';

// TREK's web page gives up on a request after 8 s, and TREK on a plugin after 30 s (5.3.1), so an answer still missing then was lost
// on its way. It counts as a failed request: waiting for it would keep a note from ever saving again.
const ANSWER_MS = 30000;
export function answered(invoke: Invoke): Invoke {
  return <T,>(path: string, options?: { method: string; body: unknown }) => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error()), ANSWER_MS);
    invoke<T>(path, options).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// TREK parses request bodies up to 100 KB, so a larger one goes ahead in parts: slices of its UTF-8 bytes in base64, then
// `{ parts_id }` in its place. A trip page sends everything through the companion's /trip route, and so its parts.
export function withParts(invoke: Invoke): Invoke {
  return async <T,>(path: string, options?: { method: string; body: unknown }) => {
    const bytes = options?.method === 'POST' ? new TextEncoder().encode(JSON.stringify(options.body)) : null;
    if (!bytes || bytes.length <= bodyLimitBytes) return invoke<T>(path, options);
    const encoded = encodeBase64(bytes); const id = randomId(); const parts = Math.ceil(encoded.length / bodyPartChars);
    for (let part = 0; part < parts; part += 1) {
      const slice = { id, part, parts, data: encoded.slice(part * bodyPartChars, (part + 1) * bodyPartChars) };
      const stored = await invoke<unknown>(path === '/trip' ? '/trip' : '/part', { method: 'POST',
        body: path === '/trip' ? { action: 'part', ...slice } : slice });
      if (isEnvelope(stored)) return stored as T;
    }
    return invoke<T>(path, { method: 'POST', body: { parts_id: id } });
  };
}

// A refusal in the reader's language. Server parameters that name a field or kind ("folder name", "image") are table keys themselves.
export function refusal({ error, template = error, params = {} }: Envelope, locale: string | undefined) {
  return translate(template, locale, template, Object.fromEntries(Object.entries(params)
    .map(([name, value]) => [name, typeof value === 'string' ? translate(value, locale) : value])));
}

// TREK's frame bridge turns a failed route into "Request failed with status code N" and drops its body, so the
// server sends expected failures as a 200 envelope; this raises them again, translated, with their status.
export function withErrors(invoke: Invoke, locale: () => string | undefined): Invoke {
  return async <T,>(path: string, options?: { method: string; body: unknown }) => {
    let result: unknown;
    try { result = await invoke<unknown>(path, options); }
    catch (error) {
      // Only the plugin's own refusals, in their envelope, are final. TREK's may be a 404 while a new version goes in, so apart from
      // "busy" they count as a lost connection, and what was typed is sent again.
      const status = Number((error as { code?: unknown }).code);
      const code = status === 429 || status === 503 ? status : 0;
      const template = code === 429 ? 'Too many requests. Wait a moment and try again.'
        : 'Request failed. Try again or check the plugin logs.';
      throw new RequestError(translate(template, locale()), code, template);
    }
    if (!isEnvelope(result)) return result as T;
    throw new RequestError(refusal(result, locale()), result.status, result.template || result.error);
  };
}
