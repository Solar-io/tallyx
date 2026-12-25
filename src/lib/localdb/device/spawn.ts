import { createId } from '@paralleldrive/cuid2';
import type { RecurrencePattern } from '@/types';
import { calculateNextDueDate } from '@/lib/recurrence';
import { decideSuccessor, isPristineSuccessor, successorId, type SuccessorSource } from '@/lib/recurrence/successor';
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

/** Every row of the instance's series; for a legacy row with no series id, recurring rows with its title. */
async function seriesRows(db: TallyxLocalDb, before: Row): Promise<Row[]> {
  const all = db.tasks.filter((t) => (before.seriesId
    ? t.seriesId === before.seriesId
    : t.userId === before.userId && t.title === before.title && t.recurrence != null));
  return (await all.toArray()) as Row[];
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
  const row: LocalTask = {
    id, rev: 0, userId: f.userId,
    title: f.title, notes: (f.notes as string | null) ?? null,
    categoryId: f.categoryId, parentTaskId: f.parentTaskId,
    dueDate: f.dueDate, dueTime: f.dueTime, reminderAt: f.reminderAt?.toISOString() ?? null, duration: f.duration,
    priority: f.priority, difficulty: f.difficulty,
    isImportant: f.isImportant, isCompleted: false, completedAt: null,
    isArchived: false, archivedAt: null,
    recurrence: f.recurrence, seriesId: f.seriesId ?? `ser_${createId()}`, seriesEndedAt: null,
    sortOrder: max + 1000,
    subtaskSettings: null,
    createdAt: now, updatedAt: now,
    tagIds: [],
  };
  await db.tasks.put(row);
  // Completing again after an un-complete is a new user action: the old retraction no longer stands.
  await db.tombstones.delete(id);
  return row;
}

/**
 * Un-complete: remove the successor this completion created, only if the user has not touched it
 * (the server's rule), and leave a tombstone for its id. `before` is the COMPLETED row.
 */
export async function retractSuccessorLocal(db: TallyxDeviceDb, before: Row, now: string): Promise<boolean> {
  if (!before.recurrence || !before.seriesId) return false;
  const next = calculateNextDueDate(before.dueDate, new Date(before.completedAt ?? now), before.recurrence as RecurrencePattern);
  if (!next) return false;

  const wanted = successorId(before.seriesId, next);
  const rows = await seriesRows(db, before);
  const candidate = rows.find((r) => r.id === wanted && !r.isCompleted && !r.isArchived)
    ?? rows.find((r) => r.dueDate === next && !r.isCompleted && !r.isArchived);
  if (!candidate) return false;
  if (!isPristineSuccessor(asSource(before), asSource(candidate), candidate.tagIds.length > 0)) return false;

  await db.tasks.delete(candidate.id);
  await db.tombstones.put({ id: candidate.id, entity: 'task', reason: 'retract', seriesId: before.seriesId, deletedAt: now });
  return true;
}
