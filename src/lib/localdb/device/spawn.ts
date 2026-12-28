import { createId } from '@paralleldrive/cuid2';
import type { RecurrencePattern } from '@/types';
import { calculateNextDueDate } from '@/lib/recurrence';
import {
  areCarriedSubtasksPristine, carriedSubtasks, completedWith, decideSuccessor, isPristineSuccessor, successorId,
  type SubtaskSource, type SuccessorSource,
} from '@/lib/recurrence/successor';
import type { LocalTask, TallyxLocalDb } from '../db';
import type { TallyxDeviceDb } from './db';

/**
 * The DEVICE spawner: the device that completes a recurring task creates its successor
 * (OSS_DEVICE_FIRST_PLAN 3 and 5.2). In server mode the server is the only writer of successors;
 * nothing under src/lib/localdb imports this file except `./commit.ts`, which only the `device`
 * write backend reaches. That is the structural rule: there is no flag in here to flip.
 *
 * Both functions run inside the caller's Dexie transaction (tasks, tombstones).
 */

const asSource = (t: LocalTask): SuccessorSource => t as unknown as SuccessorSource;

type Row = LocalTask & { seriesId?: string | null; completedAt?: string | null };

/** The copy still has exactly the tags the spawn gave it. */
const sameTags = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((t) => b.includes(t));

/** Every row of the instance's series; for a legacy row with no series id, recurring rows with its title. */
async function seriesRows(db: TallyxLocalDb, before: Row): Promise<Row[]> {
  const all = db.tasks.filter((t) => (before.seriesId
    ? t.seriesId === before.seriesId
    : t.userId === before.userId && t.title === before.title && t.recurrence != null));
  return (await all.toArray()) as Row[];
}

type Subtask = LocalTask & SubtaskSource;

/** Every task under `id`, at any depth. */
async function descendants(db: TallyxLocalDb, id: string): Promise<Subtask[]> {
  const out: Subtask[] = [];
  const seen = new Set([id]);
  const queue = [id];
  for (let n = 0; n < queue.length; n++) {
    for (const c of await db.tasks.where('parentTaskId').equals(queue[n]).toArray()) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      queue.push(c.id);
      out.push(c as Subtask);
    }
  }
  return out;
}

/** The next copy gets the same subtasks, unticked. */
async function carrySubtasks(db: TallyxDeviceDb, before: Row, successor: Row, completedAtIso: string, now: string, made?: Set<string>): Promise<void> {
  const rows = await descendants(db, before.id);
  for (const c of carriedSubtasks(before, rows, successor.dueDate as string, new Date(completedAtIso), successor.id)) {
    if (await db.tasks.get(c.id)) continue;
    await db.tasks.put({
      ...c.source, id: c.id, rev: 0, parentTaskId: c.parentTaskId,
      dueDate: c.dueDate, reminderAt: c.reminderAt?.toISOString() ?? null,
      isCompleted: false, completedAt: null, createdAt: now, updatedAt: now,
      tagIds: [...(c.source.tagIds ?? [])],
    } as LocalTask);
    await db.tombstones.delete(c.id);
    made?.add(c.id);
  }
}

/**
 * A finished repeating task keeps no open subtasks: the next copy has its own. With no next copy,
 * the task's `autoComplete: false` setting still leaves them as they are.
 */
export async function closeSubtasksLocal(db: TallyxDeviceDb, before: Row, completedAt: string, spawned: boolean, now: string): Promise<void> {
  if (!before.recurrence) return;
  if (!spawned && (before.subtaskSettings as { autoComplete?: boolean } | null)?.autoComplete === false) return;
  for (const sub of await descendants(db, before.id)) {
    if (!sub.isCompleted) await db.tasks.update(sub.id, { isCompleted: true, completedAt, updatedAt: now } as Partial<LocalTask>);
  }
}

/** Undo of that: reopen the subtasks that were ticked by this completion, and only those. */
export async function reopenSubtasksLocal(db: TallyxDeviceDb, before: Row, now: string): Promise<void> {
  if (!before.recurrence) return;
  for (const sub of await descendants(db, before.id)) {
    if (!completedWith(sub as Row, before.completedAt)) continue;
    await db.tasks.update(sub.id, { isCompleted: false, completedAt: null, updatedAt: now } as Partial<LocalTask>);
  }
}

/**
 * `before` is the instance as it was before completion; `completedAtIso` is its stored
 * completion time. Returns the created successor, or undefined when there is none (any skip
 * reason, or the deterministic successor already exists: a second device completing the same
 * instance lands on the same row).
 */
export async function spawnSuccessorLocal(
  db: TallyxDeviceDb,
  before: Row,
  completedAtIso: string,
  now: string,
  /** Collects the ids made here. */
  made?: Set<string>,
): Promise<LocalTask | undefined> {
  const rows = await seriesRows(db, before);
  const decision = decideSuccessor(asSource(before), new Date(completedAtIso), rows);
  if (!decision.spawn) return undefined;

  // The deterministic id, unless an (archived) row already holds it: then a fresh id, as the server does.
  const taken = decision.id ? await db.tasks.get(decision.id) : undefined;
  const id = decision.id && !taken ? decision.id : `task_${createId()}`;

  let max = 0;
  await db.tasks.each((t) => { if (typeof t.sortOrder === 'number' && t.sortOrder > max) max = t.sortOrder; });
  const f = decision.fields;
  // A row from before series identity joins the series its copy starts, or un-completing it could
  // not find the copy (see retractSuccessorLocal).
  const seriesId = f.seriesId ?? `ser_${createId()}`;
  if (!before.seriesId) await db.tasks.update(before.id, { seriesId });
  const row: LocalTask = {
    id, rev: 0, userId: f.userId,
    title: f.title, notes: (f.notes as string | null) ?? null,
    categoryId: f.categoryId, parentTaskId: f.parentTaskId,
    dueDate: f.dueDate, dueTime: f.dueTime, reminderAt: f.reminderAt?.toISOString() ?? null, duration: f.duration,
    priority: f.priority, difficulty: f.difficulty,
    isImportant: f.isImportant, isCompleted: false, completedAt: null,
    isArchived: false, archivedAt: null,
    recurrence: f.recurrence, seriesId, seriesEndedAt: null,
    sortOrder: max + 1000,
    subtaskSettings: null,
    createdAt: now, updatedAt: now,
    tagIds: [...(before.tagIds ?? [])],
  };
  await db.tasks.put(row);
  made?.add(id);
  // Completing again after an un-complete is a new user action: the old retraction no longer stands.
  await db.tombstones.delete(id);
  await carrySubtasks(db, before, row, completedAtIso, now, made);
  return row;
}

/**
 * Un-complete: remove the successor this completion created, only if the user has not touched it
 * (the server's rule), and leave a tombstone for its id. `before` is the COMPLETED row.
 */
export async function retractSuccessorLocal(
  db: TallyxDeviceDb,
  before: Row,
  now: string,
  /** Collects the ids taken back. */
  retracted?: Set<string>,
): Promise<boolean> {
  if (!before.recurrence || !before.seriesId) return false;
  const next = calculateNextDueDate(before.dueDate, new Date(before.completedAt ?? now), before.recurrence as RecurrencePattern);
  if (!next) return false;

  const wanted = successorId(before.seriesId, next);
  const rows = await seriesRows(db, before);
  const candidate = rows.find((r) => r.id === wanted && !r.isCompleted && !r.isArchived)
    ?? rows.find((r) => r.dueDate === next && !r.isCompleted && !r.isArchived);
  if (!candidate) return false;
  if (!isPristineSuccessor(asSource(before), asSource(candidate), !sameTags(before.tagIds, candidate.tagIds))) return false;

  const actual = await descendants(db, candidate.id);
  const carried = carriedSubtasks(before, await descendants(db, before.id), candidate.dueDate as string, new Date(before.completedAt ?? now), candidate.id);
  if (!areCarriedSubtasksPristine(carried, actual, (source, copy) => !sameTags((source as Row).tagIds, (copy as Row).tagIds))) return false;

  for (const id of [...actual.map((r) => r.id), candidate.id]) {
    await db.tasks.delete(id);
    retracted?.add(id);
    await db.tombstones.put({ id, entity: 'task', reason: 'retract', seriesId: before.seriesId, deletedAt: now });
  }
  return true;
}
