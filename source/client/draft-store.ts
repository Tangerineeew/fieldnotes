import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';


// TREK keeps at most 32 values of 1 KB for a plugin's tab. Two of them say where the reader was in each library.
const SLOTS = Array.from({ length: 30 }, (_, at) => `draft:${at}`);
const VALUE_BYTES = 1024;
type Part = [stamp: number, at: number, count: number, text: string];
type Session = { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void> };

// The one draft TREK keeps for the tab, packed and cut into parts small enough for it. TREK takes the messages in order, and may
// take the page away between two of them, so a new copy goes beside the last whole one while there is room for both.
export function draftStore<T>(session?: Session) {
  let stamp = 0; let held: string[] = [];
  async function read(): Promise<T | null> {
    if (!session) return null;
    const found = await Promise.all(SLOTS.map((slot) => session.get<Part>(slot).catch(() => undefined)));
    held = SLOTS.filter((_, slot) => found[slot]);
    // Newest copy first, each in reading order.
    const parts = found.filter((part) => part !== undefined).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    stamp = Math.max(stamp, parts[0]?.[0] ?? 0);
    const whole = parts.find(([copy, , count]) => parts.filter((part) => part[0] === copy).length === count)?.[0];
    if (!whole) return null;
    try {
      const packed = parts.filter((part) => part[0] === whole).map((part) => part[3]).join('');
      return JSON.parse(strFromU8(inflateSync(strToU8(atob(packed), true)))) as T;
    } catch { return null; }
  }
  // Whether the draft is kept, or nothing when a later call has already taken over. What does not fit leaves no older copy behind.
  async function keep(draft: T | null): Promise<boolean | undefined> {
    if (!session) return draft === null;
    const mine = stamp = Math.max(stamp + 1, Date.now()); const before = held;
    const packed = draft === null ? '' : btoa(strFromU8(deflateSync(strToU8(JSON.stringify(draft))), true));
    const size = VALUE_BYTES - JSON.stringify([mine, SLOTS.length, SLOTS.length, '']).length;
    const count = Math.ceil(packed.length / size); const fits = count <= SLOTS.length;
    const free = SLOTS.filter((slot) => !before.includes(slot));
    held = fits ? (count <= free.length ? free : SLOTS).slice(0, count) : [];
    const remove = (slots: string[]) => slots.map((slot) => session.remove(slot));
    try {
      await Promise.all([...held.map((slot, at) => session.set(slot, [mine, at, count, packed.slice(at * size, (at + 1) * size)])),
        ...remove(before.filter((slot) => !held.includes(slot)))]);
    } catch {
      if (mine !== stamp) return undefined;
      const left = held; held = [];
      await Promise.allSettled(remove(left)); return false;
    }
    return mine === stamp ? fits : undefined;
  }
  return { read, keep };
}
