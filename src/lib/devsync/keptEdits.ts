import {
  copyIdSync, encodeHlc, hlcDevice, isVisible, mergeChange,
  type Change, type Persisted, type RecordState,
} from './core';
import { AS_OF } from './asOf';
import { lostTexts } from './keepBoth';
import { CATEGORIES, SCHEMA, TAG_PREFIX, TAGS, TASKS } from './schema';
import type { Key } from './materialize';

/**
 * Delete against edit. A delete still wins on its own record, but what the deleting device had not
 * seen is not thrown away: it becomes a new record marked "(deleted, edit kept)", on every device.
 *
 * A delete writes `dx` on the record: the newest write of each device it had seen. A content
 * register newer than that was not seen. A delete made by an older app has no `dx`; only a write
 * later than the delete itself is then known to be unseen. A register stamped like `createdAt` is
 * part of creating the record, not an edit of it (two devices can create the same successor or copy).
 *
 * A subtask that is alive under a deleted task (added or moved there apart from the delete) is
 * hidden with it, so it is copied out too.
 *
 * The id comes from the record and the unseen writes, so every device makes the same copy, and one
 * that was deleted is not made again.
 *
 * Writes can arrive one at a time, so a copy can be made from only some of them. Each copy notes in
 * `kc` what it was made from. A later copy of the same record that holds everything an earlier one
 * did (or more) takes its place, and the earlier one is deleted, unless the user changed it. That
 * delete has seen nothing but the copy as made, so a change made to it meanwhile is kept as above.
 * A copy already covered by another, even a deleted one, is not made.
 *
 * The iPhone app has the same rule (`KeptEdits.swift`).
 *
 * What a completion makes by itself (the next copy of a repeating task and its subtasks) is not a
 * person's act on those records, and two devices make them under one id. So it is stamped in
 * "generated" time, below every real stamp (`generatedStamp`), and never counts as an edit:
 * - a delete, edit or archive by a person wins over it, whenever and wherever it is made, so a
 *   deleted next copy stays deleted when a device that had not seen it completes the task;
 * - of two generated writes the later one wins: the later completion, as before;
 * - un-completing takes back a still-generated copy in generated time too, so a completion made
 *   after that on another device still makes it;
 * - a device that already holds a person's delete of the copy and makes it again (completing
 *   again, Undo, restoring a backup) writes a real stamp, so it comes back.
 * An older app stamps its next copy with real time: that can still bring a deleted one back.
 */

export const KEPT_SUFFIX = ' (deleted, edit kept)';
export const SEEN = 'dx';
/** On a copy: the record it was made from, and how much of it (`Origin`). */
export const ORIGIN = 'kc';

const CONTENT: Record<string, readonly string[]> = {
  [TASKS]: ['title', 'notes', 'categoryId', 'priority', 'difficulty', 'duration', 'isImportant', 'reminderAt', 'due', 'series'],
  [CATEGORIES]: ['name', 'color', 'icon'],
  [TAGS]: ['name', 'color'],
};
const NAME: Record<string, string> = { [TASKS]: 'title', [CATEGORIES]: 'name', [TAGS]: 'name' };
/** A copy is a plain task: the deleted series does not start again. */
const NOT_COPIED = new Set([SEEN, ORIGIN, 'series', AS_OF]);
const ZERO = '0000000000000000-';
const MAX_CHAIN = 10_000;
/** No device has this id, so a delete stamped with it was made by nobody who could have seen a change. */
const NOBODY = '--------';

/**
 * `v`: the stamp of each content field the copy was made from. A copy of a text written apart has
 * `f` and `h` instead: the field, and the stamp of the version it holds.
 */
interface Origin { o: string; v?: Record<string, string>; f?: 'title' | 'notes'; h?: string }

/**
 * A time in seconds, from 2004 to 2106: as milliseconds it would be in January or February 1970, so no
 * real clock reads it. `ZERO`, the stamp of a kept copy, is below it.
 */
export const isGenerated = (hlc: string): boolean => hlc >= '000040000000' && hlc < '0001';

/** A stamp's time and counter, short of the last value they can hold. */
const COUNTABLE = /^(?!f{16})[0-9a-f]{16}-/;

/**
 * The stamp of what a completion makes or takes back: seconds where a real stamp has milliseconds,
 * so it is below all of them, with the milliseconds as the counter. Always above `over`.
 *
 * `over` is synced data: one that is not a stamp, or that nothing fits above, is ignored.
 */
export function generatedStamp(wall: number, device: string, over?: string): string {
  const h = encodeHlc(Math.floor(wall / 1000), wall % 1000, device);
  if (!over || !COUNTABLE.test(over) || h > over) return h;
  return `${(BigInt('0x' + over.slice(0, 16)) + 1n).toString(16).padStart(16, '0')}-${device}`;
}

/** The `dx` value for records about to be deleted together. */
export function seenBy(records: Array<RecordState | undefined>): Record<string, string> {
  const seen: Record<string, string> = {};
  const see = (h: string) => { const d = hlcDevice(h); if (!h.startsWith(ZERO) && !(seen[d]! >= h)) seen[d] = h; };
  for (const rec of records) {
    if (rec?.alive) see(rec.alive[1]);
    for (const [name, [, hlc]] of Object.entries(rec?.fields ?? {})) if (name !== SEEN) see(hlc);
  }
  return seen;
}

export const isDeletable = (coll: string): boolean => coll in CONTENT;

/** Whether the delete of `gone` was made without having seen the write stamped `hlc`. */
function unseen(gone: RecordState, hlc: string): boolean {
  const deleted = gone.alive![1];
  const by = hlcDevice(deleted);
  if (hlc.startsWith(ZERO) || hlcDevice(hlc) === by) return false;
  const marker = gone.fields[SEEN];
  if (marker && hlcDevice(marker[1]) === by && marker[1] > deleted) {
    return hlc > ((marker[0] as Record<string, string> | null)?.[hlcDevice(hlc)] ?? '');
  }
  return hlc > deleted;
}

const deletedRecord = (rec: RecordState | undefined): boolean => rec?.alive?.[0] === false;

const isContent = (coll: string, name: string): boolean =>
  CONTENT[coll]!.includes(name) || (coll === TASKS && name.startsWith(TAG_PREFIX));

const contentStamps = (coll: string, rec: RecordState): Record<string, string> =>
  Object.fromEntries(Object.entries(rec.fields).filter(([name]) => isContent(coll, name)).map(([name, [, hlc]]) => [name, hlc]));

/** The writes to a deleted record that its delete had not seen, oldest first. */
function unseenEdits(coll: string, rec: RecordState): string[] {
  const born = rec.fields.createdAt?.[1];
  const out = new Set<string>();
  for (const [name, [, hlc]] of Object.entries(rec.fields)) {
    if (isContent(coll, name) && !isGenerated(hlc) && hlc !== born && unseen(rec, hlc)) out.add(hlc);
  }
  return [...out].sort();
}

const originOf = (rec: RecordState | undefined): Origin | null => (rec?.fields[ORIGIN]?.[0] as Origin | undefined) ?? null;

type Copies = Array<[string, RecordState, Origin]>;
const copiesOf = (records: Record<string, RecordState>, of: string): Copies =>
  Object.entries(records).flatMap(([id, rec]) => (originOf(rec)?.o === of ? [[id, rec, originOf(rec)!] as Copies[number]] : []));

/** Whether a copy made from `a` holds everything one made from `b` does. */
const covers = (a: Record<string, string>, b: Record<string, string>): boolean =>
  Object.entries(b).every(([name, hlc]) => (a[name] ?? '') >= hlc);

/** Whether another copy of the same record takes the place of copy `id`. Of two equal ones the lower id stays. */
function replaced(records: Record<string, RecordState>, id: string): boolean {
  const mine = originOf(records[id]);
  if (!mine) return false;
  if (mine.f) {
    // A text kept apart is out of date once the device that wrote it has rewritten it.
    const version = records[mine.o]?.fields[(mine.f === 'title' ? 'tv.' : 'nv.') + hlcDevice(mine.h!)];
    return !!version && version[1] > mine.h!;
  }
  return copiesOf(records, mine.o).some(([other, , o]) =>
    other !== id && !!o.v && covers(o.v, mine.v!) && (!covers(mine.v!, o.v) || other < id));
}

/** The copy of record `of` to put other things under, if it has one that is showing. */
function currentCopy(records: Record<string, RecordState>, of: string): string | null {
  return copiesOf(records, of).filter(([id, rec, o]) => o.v && isVisible(rec) && !replaced(records, id))
    .map(([id]) => id).sort()[0] ?? null;
}

/** Where a copy of something that was under `parent` belongs. */
const home = (tasks: Record<string, RecordState>, parent: unknown): string | null =>
  typeof parent !== 'string' || !parent ? null : isVisible(tasks[parent]) ? parent : currentCopy(tasks, parent);

/** Whether nothing but its place has been written on a copy since it was made. */
const untouched = (rec: RecordState): boolean =>
  Object.entries(rec.fields).every(([name, [, hlc]]) => name === 'parentTaskId' || hlc <= rec.alive![1]);

/** The next stamp after `h`, the same on every device. */
export function after(h: string): string {
  // `h` is synced data: one that is not a stamp counts as zero, and the last value stays where it is.
  const n = /^[0-9a-f]{16}/.test(h) ? BigInt('0x' + h.slice(0, 16)) : 0n;
  return `${(n < 0xffffffffffffffffn ? n + 1n : n).toString(16).padStart(16, '0')}-${NOBODY}`;
}

/** The nearest deleted task above `rec`, when `rec` was put under it without the delete knowing. */
function orphanedBy(tasks: Record<string, RecordState>, rec: RecordState): RecordState | null {
  let link = rec.fields.parentTaskId;
  const seen = new Set<string>();
  while (link && typeof link[0] === 'string' && link[0] && !seen.has(link[0]) && seen.size < MAX_CHAIN) {
    seen.add(link[0]);
    const parent: RecordState | undefined = tasks[link[0]];
    // A copy under a replaced copy is moved (`tidy`), not copied again.
    if (deletedRecord(parent)) return !(originOf(rec) && replaced(tasks, link[0])) && unseen(parent!, rec.fields.parentTaskId![1]) ? parent! : null;
    link = parent?.fields.parentTaskId;
  }
  return null;
}

/** The records in `keys`, plus the live tasks under a deleted task in `keys`. */
function candidates(p: Persisted, keys: Key[]): Key[] {
  const out = keys.filter(([coll]) => coll in CONTENT);
  const tasks = p.state.colls[TASKS] ?? {};
  const gone = out.filter(([coll, id]) => coll === TASKS && deletedRecord(tasks[id])).map(([, id]) => id);
  if (!gone.length) return out;
  const children = new Map<string, string[]>();
  for (const [id, rec] of Object.entries(tasks)) {
    const parent = rec.fields.parentTaskId?.[0];
    if (typeof parent !== 'string' || !parent) continue;
    children.set(parent, [...(children.get(parent) ?? []), id]);
  }
  const seen = new Set(gone);
  while (gone.length) {
    for (const id of children.get(gone.pop()!) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      gone.push(id);
      out.push([TASKS, id]);
    }
  }
  return out;
}

/** Delete the untouched copies that others replace, and move copies to where they now belong. */
function tidy(p: Persisted, coll: string, write: (change: Change) => void): void {
  const records = p.state.colls[coll] ?? {};
  const copies = Object.keys(records).filter((id) => originOf(records[id])).sort();
  const inUse = (copy: string) => coll === TASKS && Object.values(records).some((r) =>
    isVisible(r) && !originOf(r) && r.fields.parentTaskId?.[0] === copy);
  for (const id of copies) {
    const rec = records[id]!;
    if (!isVisible(rec) || !untouched(rec) || !replaced(records, id) || inUse(id)) continue;
    const gone = after(rec.alive![1]);
    write({ coll, id, alive: [false, gone], fields: { [SEEN]: [{}, after(gone)] } });
  }
  if (coll !== TASKS) return;
  for (const id of copies) {
    const rec = records[id]!;
    const link = rec.fields.parentTaskId;
    const source = records[originOf(rec)!.o];
    if (!isVisible(rec) || !link || !source) continue;
    const want = home(records, source.fields.parentTaskId?.[0]);
    const now = link[0] as string | null;
    if (now === want) continue;
    // Only from where a copy was put: never from where the user moved it.
    const asMade = link[1] <= rec.alive![1] && (!now || now === source.fields.parentTaskId?.[0]);
    const underReplaced = !!now && originOf(records[now])?.o === source.fields.parentTaskId?.[0] && replaced(records, now);
    if (asMade || underReplaced) write({ coll, id, fields: { parentTaskId: [want, after(link[1])] } });
  }
}

/**
 * Add the missing copies for the records in `keys` to `p` (state and outbox), and return their keys.
 * A copy is stamped with the lowest time, so any real edit or delete of it wins.
 */
export function keepEdits(p: Persisted, keys: Key[]): Key[] {
  const added: Key[] = [];
  const touched = new Set<string>(); // collections where copies may now need tidying
  const write = (change: Change) => {
    if (!mergeChange(p.state, change, SCHEMA)) return;
    p.outbox.changes.push(change);
    added.push([change.coll, change.id]);
  };
  const depth = (id: string): number => {
    let n = 0;
    for (let cur = p.state.colls[TASKS]?.[id]?.fields.parentTaskId?.[0]; typeof cur === 'string' && cur && n < 100; n++) {
      cur = p.state.colls[TASKS]?.[cur]?.fields.parentTaskId?.[0];
    }
    return n;
  };
  // Parents first, so that a subtask's copy can sit under its parent's copy.
  for (const [coll, id] of candidates(p, keys).sort((a, b) => depth(a[1]) - depth(b[1]))) {
    const rec = p.state.colls[coll]?.[id];
    if (!rec) continue;
    if (originOf(rec) || deletedRecord(rec)) touched.add(coll);
    let writes: string[] = [];
    let seed = '';
    if (deletedRecord(rec)) {
      writes = unseenEdits(coll, rec);
      seed = 'gone|' + writes.join(',');
    } else if (coll === TASKS && isVisible(rec)) {
      const parent = orphanedBy(p.state.colls[TASKS]!, rec);
      if (parent) {
        // Its content is in the id, so that a change which arrives later makes a new copy.
        writes = [...new Set([...Object.values(contentStamps(coll, rec)), rec.fields.parentTaskId![1]])].sort();
        seed = 'orphan|' + writes.join(',');
      }
    }
    if (!writes.length) continue;
    touched.add(coll);

    // Texts written apart from each other are each kept, as for a task that still exists.
    const texts: Array<{ seed: string; values: Record<string, unknown>; origin: Origin }> =
      [{ seed, values: {}, origin: { o: id, v: contentStamps(coll, rec) } }];
    if (coll === TASKS && deletedRecord(rec)) {
      for (const field of ['title', 'notes'] as const) {
        for (const v of lostTexts(rec, field)) {
          if (unseen(rec, v.hlc)) texts.push({ seed: `gone|${field}|${v.hlc}`, values: { [field]: v.value }, origin: { o: id, f: field, h: v.hlc } });
        }
      }
    }

    const h0 = ZERO + hlcDevice(writes[writes.length - 1]!);
    for (const t of texts) {
      const copy = copyIdSync(id, t.seed);
      if (p.state.colls[coll]![copy]) continue;
      // Made from older news than a copy that exists, shown or deleted.
      if (t.origin.v && copiesOf(p.state.colls[coll]!, id).some(([, , o]) => o.v && covers(o.v, t.origin.v!))) continue;
      const change: Change = { coll, id: copy, alive: [true, h0], fields: {} };
      for (const [name, [value]] of Object.entries(rec.fields)) {
        if (NOT_COPIED.has(name) || name.startsWith('tv.') || name.startsWith('nv.')) continue;
        change.fields[name] = [value, h0];
      }
      for (const [name, value] of Object.entries(t.values)) change.fields[name] = [value, h0];
      const name = NAME[coll]!;
      const text = String(change.fields[name]?.[0] ?? '');
      change.fields[name] = [text.endsWith(KEPT_SUFFIX) ? text : text + KEPT_SUFFIX, h0];
      change.fields[ORIGIN] = [t.origin, h0];
      if (coll === TASKS) {
        const parent = rec.fields.parentTaskId?.[0];
        if (typeof parent === 'string' && parent && !isVisible(p.state.colls[TASKS]![parent])) {
          change.fields.parentTaskId = [home(p.state.colls[TASKS]!, parent), h0];
        }
      }
      write(change);
    }
  }
  for (const coll of touched) tidy(p, coll, write);
  return added;
}
