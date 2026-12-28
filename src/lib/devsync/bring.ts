import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { restoreRows } from '@/lib/localdb/device/restore';
import { isUntouchedSample, SAMPLE_PREFIX } from '@/lib/localdb/device/samples';
import type { LocalTask } from '@/lib/localdb/db';
import { buildBackup, type BackupRows } from '@/lib/backup/snapshot';
import { extractPlainText } from '@/lib/notes';
import { canonicalJson, copyIdSync, encodeHlc, isVisible, type RecordState } from './core';
import { AS_OF, asRestored } from './asOf';
import { noteCopies } from './bringNote';
import { commitSynced } from './localWrite';
import { CONFLICT_SUFFIX } from './keepBoth';
import { isGenerated, KEPT_SUFFIX } from './keptEdits';
import { SCHEMA, TASK_PLAIN, TASKS, tagRegister, TAG_PREFIX, valuesOf } from './schema';

/**
 * "Bring the tasks on this device too": copy the tasks of the library in use before a join into the
 * joined one. The old library is only read. Everything is written in one transaction through the
 * synced write path, so it reaches the other devices, and running it again changes nothing.
 *
 * What the joined library has never held is added (a restore). A task both hold is merged FIELD BY
 * FIELD, the later write winning (a library with no sync history stamps every field `updatedAt`), and:
 *  - notes are never lost: an empty note does not replace a written one, and of two different texts
 *    the other becomes a "(conflict copy)", unless the winner's history shows it was written over it;
 *  - a tick stays, unless the open copy was un-ticked after it was made;
 *  - a repeating series never gets a second open task;
 *  - a task deleted in the joined library stays deleted; what was written on it here and the delete
 *    did not have is kept as "(deleted, edit kept)";
 *  - a task deleted here is deleted there if nothing was done to it since and it holds no other note.
 *
 * The iPhone app has the same rule (`BringMerge.swift`).
 */

const GROUPS = SCHEMA.collections[TASKS]!.groups!;
/** Everything a person can change. `createdAt` and `updatedAt` follow from the rest. */
const REGISTERS = [...TASK_PLAIN.filter((n) => n !== 'createdAt' && n !== 'updatedAt'), ...Object.keys(GROUPS)];
/** What a task says, as opposed to where it sits and whether it is done: a change to it outlives a delete. */
const CONTENT = ['title', 'notes', 'categoryId', 'priority', 'difficulty', 'duration', 'isImportant', 'reminderAt', 'due'];

type Values = Record<string, unknown>;
type Records = Map<string, RecordState>;
interface Side { row: Values; rec: RecordState | undefined; stamp: (register: string) => string }

const textOf = (notes: unknown): string => extractPlainText(notes).trimEnd();
const members = (register: string): string[] => GROUPS[register] ?? [register];
const hasTag = (row: Values, register: string): boolean => ((row.tagIds as string[] | undefined) ?? []).includes(register.slice(TAG_PREFIX.length));
const differs = (register: string, a: Values, b: Values): boolean => {
  if (register.startsWith(TAG_PREFIX)) return hasTag(a, register) !== hasTag(b, register);
  if (register === 'notes') return textOf(a.notes) !== textOf(b.notes);
  return members(register).some((m) => canonicalJson(a[m] ?? null) !== canonicalJson(b[m] ?? null));
};
const tagRegisters = (...rows: Values[]): string[] => [...new Set(rows.flatMap((r) => ((r.tagIds as string[] | undefined) ?? []).map(tagRegister)))];

const hlcAt = (row: Values): string => {
  const ms = Date.parse(String(row.updatedAt ?? row.createdAt ?? ''));
  return encodeHlc(Number.isFinite(ms) && ms > 0 ? ms : 0, 0, '--------');
};

/**
 * A record's own stamps; with no sync history, the time the row was last changed. A value the record
 * was made with (restored from a file, say) is only as new as the row said it was then (`asOf.ts`).
 */
function sideOf(row: Values, rec: RecordState | undefined): Side {
  const whole = hlcAt(row);
  const born = rec?.fields[AS_OF];
  const values = valuesOf(rec);
  // A record made again later (restored over a delete by an older app) has an `asOf` of its first life.
  const made = hlcAt(born && born[1] === rec?.alive?.[1] ? { ...values, updatedAt: born[0] } : values);
  const restored = rec ? undefined : asRestored(row);
  const stamp = (register: string): string => {
    if (!rec) return restored && !differs(register, row, restored) ? hlcAt(restored) : whole;
    const at = rec.fields[register]?.[1] ?? '';
    return at && at === rec.alive?.[1] && made < at ? made : at;
  };
  return { row, rec, stamp };
}

/** Un-ticked by a person at some time after the task was made. Without history nobody knows. */
const unticked = (s: Side): boolean => !s.row.isCompleted && !!s.rec?.alive && (s.rec.fields.completion?.[1] ?? '') > s.rec.alive[1];

/** Whether `winner` had the losing notes before it was changed (the version registers of `keepBoth.ts`). */
function hadSeen(winner: RecordState | undefined, loser: RecordState | undefined, text: string): boolean {
  for (const [name, [value, hlc]] of Object.entries(loser?.fields ?? {})) {
    if (!name.startsWith('nv.') || textOf((value as { t?: unknown } | null)?.t) !== text) continue;
    const device = name.slice(3);
    if ((winner?.fields[name]?.[1] ?? '') > hlc) return true;
    for (const [other, [v]] of Object.entries(winner?.fields ?? {})) {
      if (other.startsWith('nv.') && ((v as { s?: Record<string, string> } | null)?.s?.[device] ?? '') >= hlc) return true;
    }
  }
  return false;
}

const openRepeat = (t: Values): boolean => !!t.recurrence && !!t.seriesId && !t.isCompleted && !t.isArchived;

async function openInSeries(db: TallyxDeviceDb, seriesId: unknown, not: string): Promise<LocalTask | undefined> {
  return db.tasks.filter((t) => t.id !== not && t.seriesId === seriesId && !t.isCompleted && !t.isArchived).first();
}

/** A plain copy that says what `row` cannot: a second series or reminder would act twice. Made once, ever. */
async function keepCopy(db: TallyxDeviceDb, records: Records, id: string, row: Values): Promise<void> {
  if (records.has(id) || (await db.tasks.get(id))) return;
  await db.tasks.put({
    ...(row as unknown as LocalTask), id, rev: 0, reminderAt: null, recurrence: null, seriesId: null, seriesEndedAt: null,
  });
}

/** A title without the marks of the copies made of it. */
const baseTitle = (title: string): string => (title.endsWith(CONFLICT_SUFFIX) ? baseTitle(title.slice(0, -CONFLICT_SUFFIX.length)) : title);

/** Whether some conflict copy of a task called `title` already holds these notes, under whatever id. */
async function copyHeld(db: TallyxDeviceDb, title: unknown, notes: unknown): Promise<boolean> {
  const base = baseTitle(String(title));
  const text = textOf(notes);
  return !!(await db.tasks.filter((t) => t.title !== base && baseTitle(t.title) === base && textOf(t.notes) === text).first());
}

async function keepConflict(db: TallyxDeviceDb, records: Records, task: Values, title: unknown, notes: unknown, now: string): Promise<void> {
  if (await copyHeld(db, title, notes)) return;
  await keepCopy(db, records, copyIdSync(task.id as string, 'bring|' + textOf(notes)), {
    ...task, title: String(title) + CONFLICT_SUFFIX, notes, updatedAt: now,
  });
}

/** Put the notes of `from` on `onto` where it has none; where it has other ones, keep them beside it. */
async function keepNotes(db: TallyxDeviceDb, records: Records, onto: LocalTask, from: Side, now: string): Promise<void> {
  const text = textOf(from.row.notes);
  const have = textOf(onto.notes);
  if (!text || text === have) return;
  if (!have) await db.tasks.put({ ...onto, notes: from.row.notes as LocalTask['notes'], updatedAt: now });
  else if (!hadSeen(records.get(onto.id), from.rec, text)) {
    await keepConflict(db, records, onto as unknown as Values, from.row.title, from.row.notes, now);
  }
}

/** Whether task `id` is `from` or one of its ancestors, so putting `id` under `from` would make a loop. */
async function isUnder(db: TallyxDeviceDb, from: string, id: string): Promise<boolean> {
  const seen = new Set<string>();
  let up: string | null | undefined = from;
  while (up && up !== id && !seen.has(up)) { seen.add(up); up = (await db.tasks.get(up))?.parentTaskId; }
  return up === id;
}

/** Both libraries hold the task. Returns a parent it moved under here that the other has yet to receive. */
async function merge(db: TallyxDeviceDb, records: Records, mine: Side, here: LocalTask, now: string): Promise<string | undefined> {
  const theirs = sideOf(here as unknown as Values, records.get(here.id));
  const out: Values = { ...(here as unknown as Values) };
  const tags = new Set(here.tagIds ?? []);
  let waiting: string | undefined;
  let conflict: { title: unknown; notes: unknown } | undefined;

  for (const register of [...REGISTERS, ...tagRegisters(mine.row, theirs.row)]) {
    if (!differs(register, mine.row, theirs.row)) continue;
    let take = mine.stamp(register) > theirs.stamp(register);
    if (register === 'completion' && !!mine.row.isCompleted !== !!theirs.row.isCompleted) {
      const open = mine.row.isCompleted ? theirs : mine;
      if (!unticked(open)) take = !!mine.row.isCompleted;
    }
    if (register === 'notes') {
      const [a, b] = [textOf(mine.row.notes), textOf(theirs.row.notes)];
      if (!a || !b) take = !b;
      else {
        const [winner, loser] = take ? [mine, theirs] : [theirs, mine];
        if (!hadSeen(winner.rec, loser.rec, textOf(loser.row.notes))) conflict = { title: loser.row.title, notes: loser.row.notes };
      }
    }
    if (!take) continue;
    if (register.startsWith(TAG_PREFIX)) {
      const tag = register.slice(TAG_PREFIX.length);
      if (!hasTag(mine.row, register)) tags.delete(tag);
      else if (await db.tags.get(tag)) tags.add(tag);
      continue;
    }
    if (register === 'categoryId' && mine.row.categoryId && !(await db.categories.get(mine.row.categoryId as string))) continue;
    if (register === 'parentTaskId' && mine.row.parentTaskId) {
      const parent = mine.row.parentTaskId as string;
      if (await isUnder(db, parent, here.id)) continue;
      if (!(await db.tasks.get(parent))) { waiting = parent; continue; }
    }
    for (const m of members(register)) out[m] = mine.row[m] ?? null;
  }
  out.tagIds = [...tags].sort();

  // Re-opening the task must not give its series a second open one.
  if (openRepeat(out) && !openRepeat(here as unknown as Values) && (await openInSeries(db, out.seriesId, here.id))) {
    for (const m of [...members('completion'), ...members('archive')]) out[m] = (here as unknown as Values)[m];
  }

  if (conflict) await keepConflict(db, records, out, conflict.title, conflict.notes, now);
  const changed = [...REGISTERS, ...tagRegisters(out, theirs.row)].some((r) => differs(r, out, theirs.row));
  if (changed) await db.tasks.put({ ...(out as unknown as LocalTask), updatedAt: now });
  return waiting;
}

/** Tasks this device deleted and the joined library has not touched since. */
async function deleteGone(db: TallyxDeviceDb, records: Records, source: Records): Promise<void> {
  const gone = new Set<string>();
  for (const [id, rec] of source) {
    const here = await db.tasks.get(id);
    const theirs = records.get(id);
    if (!here || !theirs || rec.alive?.[0] !== false || isGenerated(rec.alive[1])) continue;
    const deleted = rec.alive[1];
    const touched = [...REGISTERS.filter((r) => r !== 'sortOrder' && r !== 'parentTaskId'), ...tagRegisters(here as unknown as Values)]
      .some((r) => sideOf(here as unknown as Values, theirs).stamp(r) > deleted);
    const notes = textOf(here.notes);
    if (!touched && (!notes || notes === textOf(valuesOf(rec).notes))) gone.add(id);
  }
  // A task with a subtask that stays has to stay too, or the subtask would be hidden with it.
  for (let again = true; again;) {
    again = false;
    for (const id of gone) {
      if ((await db.tasks.where('parentTaskId').equals(id).toArray()).some((c) => !gone.has(c.id))) { gone.delete(id); again = true; }
    }
  }
  await db.tasks.bulkDelete([...gone]);
}

export async function bringTasks(fromId: string, toId: string): Promise<number> {
  const from = new TallyxDeviceDb(fromId);
  let rows: BackupRows;
  let history: Records;
  try {
    const [tasks, categories, tags, records] = await Promise.all([
      from.tasks.toArray(), from.categories.toArray(), from.tags.toArray(), from.ds_records.where('coll').equals(TASKS).toArray(),
    ]);
    history = new Map(records.map((r) => [r.id, r.rec]));
    rows = {
      tasks: tasks.filter((t) => !isUntouchedSample(t)),
      categories: categories as unknown as BackupRows['categories'],
      tags: tags as unknown as BackupRows['tags'],
    };
  } finally {
    from.close();
  }

  const to = new TallyxDeviceDb(toId);
  let inserted = 0;
  try {
    await commitSynced(to, async () => {
      const now = new Date().toISOString();
      const before = new Set(await to.tasks.toCollection().primaryKeys());
      const theirs = await to.ds_records.toArray();
      const dead = new Set(theirs.filter((r) => !isVisible(r.rec)).map((r) => r.id));
      const records: Records = new Map(theirs.filter((r) => r.coll === TASKS).map((r) => [r.id, r.rec]));
      // Lists and tags first: the tasks refer to them. A deleted one is not made again.
      const alive = <T>(list: T[]) => list.filter((x) => !dead.has((x as { id: string }).id));
      await restoreRows(to, buildBackup({ tasks: [], categories: alive(rows.categories), tags: alive(rows.tags) }, new Date()));

      // Examples have fixed ids, which the other library may use for its own: unless it is the very same
      // task (made at the same moment), an edited one gets an id of its own.
      const renamed = (id: string | null): string | null => {
        if (!id?.startsWith(SAMPLE_PREFIX)) return id;
        const made = valuesOf(records.get(id)).createdAt;
        return made && made === valuesOf(history.get(id)).createdAt ? id : `${id}_${fromId}`;
      };
      const mine = new Map<string, Side>();
      const source: Records = new Map();
      for (const [id, rec] of history) source.set(renamed(id)!, rec);
      const byId = new Map((rows.tasks as unknown as LocalTask[]).map((t) => {
        const task = { ...t, id: renamed(t.id)!, parentTaskId: renamed(t.parentTaskId) };
        mine.set(task.id, sideOf(task as unknown as Values, history.get(t.id)));
        return [task.id, task];
      }));
      // Parents before their subtasks.
      const depth = (t: LocalTask): number => {
        let n = 0;
        for (let p = t.parentTaskId; p && n < byId.size; n++) p = byId.get(p)?.parentTaskId ?? null;
        return n;
      };
      const added: LocalTask[] = [];
      const moves: Array<[string, string]> = [];
      /** Tasks of this device that the joined library has deleted, and the copy that stands for each. */
      const deleted = new Map<string, string | null>();
      for (const task of [...byId.values()].sort((a, b) => depth(a) - depth(b))) {
        const side = mine.get(task.id)!;
        const here = await to.tasks.get(task.id);
        if (here) {
          const parent = await merge(to, records, side, here, now);
          if (parent) moves.push([task.id, parent]);
          continue;
        }
        const rec = records.get(task.id);
        // Taken back by un-ticking, not deleted by a person: it can be added again.
        const removed = !!rec?.alive && !(rec.alive[0] === false && isGenerated(rec.alive[1]));
        const orphan = !rec && !!task.parentTaskId && deleted.has(task.parentTaskId);
        if (!removed && !orphan) { added.push(task); continue; }
        const at = rec?.alive?.[1] ?? '';
        const old = valuesOf(rec);
        const was = { ...old, tagIds: Object.keys(old).filter((k) => k.startsWith(TAG_PREFIX) && old[k] === true).map((k) => k.slice(TAG_PREFIX.length)) };
        const kept = orphan || [...CONTENT, ...tagRegisters(side.row, was)].some((r) =>
          differs(r, side.row, was) && (side.stamp(r) > at || (r === 'notes' && !!textOf(side.row.notes) && !hadSeen(rec, side.rec, textOf(side.row.notes)))));
        const copy = copyIdSync(task.id, `bring-gone|${task.title}|${textOf(task.notes)}`);
        deleted.set(task.id, kept ? copy : null);
        if (!kept) continue;
        const parent = task.parentTaskId;
        await keepCopy(to, records, copy, {
          ...(task as unknown as Values), title: task.title + KEPT_SUFFIX, updatedAt: now,
          parentTaskId: parent && (await to.tasks.get(parent)) ? parent : (parent && deleted.get(parent)) || null,
          categoryId: task.categoryId && (await to.categories.get(task.categoryId as string)) ? task.categoryId : null,
        });
      }

      await deleteGone(to, records, source);

      // The series already has its open task here, so this one is not added: its notes still are, and
      // so are subtasks the open one does not have.
      const standIn = new Map<string, string>();
      const fresh: LocalTask[] = [];
      // The other library's own conflict copy may say what a task or a copy here already says. Only one
      // nobody has touched since it was made: a date, star or tag put on it is the person's.
      // (Asked first, and without `await`: a browser closes the transaction under an await that reads
      // nothing, and what follows is then saved without being queued to sync.)
      const couldBeSaid = (task: LocalTask): boolean => {
        const rec = mine.get(task.id)!.rec;
        if (!rec || Object.values(rec.fields).some(([, at]) => at !== rec.alive?.[1])) return false;
        return baseTitle(task.title) !== task.title && !!textOf(task.notes) && !rows.tasks.some((t) => (t as unknown as LocalTask).parentTaskId === task.id);
      };
      const saidAlready = async (task: LocalTask): Promise<boolean> => {
        const [base, text] = [baseTitle(task.title), textOf(task.notes)];
        const same = (t: LocalTask) => baseTitle(t.title) === base && textOf(t.notes) === text && (t.isCompleted || !task.isCompleted);
        return fresh.some(same) || !!(await to.tasks.filter(same).first());
      };
      for (let task of added) {
        if (couldBeSaid(task) && (await saidAlready(task))) continue;
        const parent = task.parentTaskId ? standIn.get(task.parentTaskId) : undefined;
        const other = parent
          ? await to.tasks.where('parentTaskId').equals(parent).filter((c) => c.title === task.title).first()
          : openRepeat(task as unknown as Values) ? await openInSeries(to, task.seriesId, task.id) : undefined;
        if (other) {
          standIn.set(task.id, other.id);
          await keepNotes(to, records, other, mine.get(task.id)!, now);
          continue;
        }
        if (parent) task = { ...task, parentTaskId: parent };
        fresh.push(task);
      }
      inserted = (await restoreRows(to, buildBackup({ tasks: fresh, categories: [], tags: [] }, new Date()))).inserted.tasks;
      for (const [id, parentTaskId] of moves) {
        // Checked again here: the new parent and the other moves were not there when the move was noted.
        if ((await to.tasks.get(parentTaskId)) && !(await isUnder(to, parentTaskId, id))) await to.tasks.update(id, { parentTaskId, updatedAt: now });
      }
      await noteCopies(to, (await to.tasks.toArray()).filter((t) => !before.has(t.id)));
    });
    return inserted;
  } finally {
    to.close();
  }
}
