import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { RecurrencePattern } from '@/types';
import { calculateNextDueDate } from '@/lib/recurrence';
import { base32, sha256 } from './sha256';

/**
 * The shared, pure recurrence-successor rules (OSS_DEVICE_FIRST_PLAN 5.2). No database, no clock,
 * no I/O: callers pass the rows in.
 *
 *  - Server mode: `maybeSpawnSuccessor` (src/db/queries/tasks.ts) keeps its own guard queries and
 *    uses `successorFields` and `successorId` from here for what it creates.
 *  - Device mode: `decideSuccessor` makes the whole decision from the rows of the series, inside
 *    the device backend's Dexie transaction (src/lib/localdb/device/spawn.ts).
 *
 * tests/unit/recurrenceParity.test.ts runs the same fixtures through both paths.
 */

/** The fields of a completed instance the successor is derived from. */
export interface SuccessorSource {
  id: string;
  userId: string;
  title: string;
  notes: unknown;
  categoryId: string | null;
  parentTaskId: string | null;
  dueDate: string | null;
  dueTime: string | null;
  /** ISO string (device) or Date (server). */
  reminderAt?: string | Date | null;
  duration: number | null;
  priority: string | null;
  difficulty: string | null;
  isImportant: boolean;
  recurrence: unknown;
  seriesId: string | null;
  seriesEndedAt: unknown;
}

/** The slice of a sibling row the guards need. */
export interface SeriesRow {
  id: string;
  dueDate: string | null;
  isCompleted: boolean;
  isArchived: boolean;
}

export type SuccessorSkipReason =
  | 'no_recurrence' | 'series_ended' | 'end_date_passed' | 'no_next_date'
  | 'has_open_instance' | 'exists' | 'legacy_guard';

export type SuccessorFields<T extends SuccessorSource> = ReturnType<typeof successorFields<T>>;

export type SuccessorDecision<T extends SuccessorSource> =
  | { spawn: true; nextDueDate: string; fields: SuccessorFields<T>; id: string | undefined }
  | { spawn: false; reason: SuccessorSkipReason; nextDueDate?: string };

/** Id of the successor of the series instance due `nextDueDate`: occ_ + base32(sha256(seriesId|date))[0:24]. */
export function successorId(seriesId: string, nextDueDate: string): string {
  return `occ_${base32(sha256(`${seriesId}|${nextDueDate}`)).slice(0, 24)}`;
}

/**
 * The next instance's reminder: as many calendar days from its due date as this one's was from
 * its own, at the same wall-clock time in the runtime's time zone. With no due date to measure
 * from, it lands on the next due date itself.
 */
export function carryReminder(
  reminderAt: string | Date | null | undefined,
  dueDate: string | null,
  nextDueDate: string,
): Date | null {
  if (!reminderAt) return null;
  const at = new Date(reminderAt);
  if (Number.isNaN(at.getTime())) return null;
  return addDays(at, differenceInCalendarDays(parseISO(nextDueDate), dueDate ? parseISO(dueDate) : at));
}

/** Is the successor's reminder still the one the spawn gave it? (The server stores whole seconds.) */
export function hasCarriedReminder(before: SuccessorSource, successor: SuccessorSource): boolean {
  const second = (v: string | Date | null | undefined) => (v ? Math.floor(new Date(v).getTime() / 1000) : null);
  return second(successor.reminderAt) === second(carryReminder(before.reminderAt, before.dueDate, successor.dueDate ?? ''));
}

/**
 * What the successor row copies from its anchor. Identical to the list the server has always
 * passed to createTask; series identity is inherited (undefined for a legacy row, which makes
 * the server mint a new series).
 */
export function successorFields<T extends SuccessorSource>(before: T, nextDueDate: string) {
  return {
    userId: before.userId,
    title: before.title,
    notes: before.notes as T['notes'],
    categoryId: before.categoryId,
    parentTaskId: before.parentTaskId,
    dueDate: nextDueDate,
    dueTime: before.dueTime,
    reminderAt: carryReminder(before.reminderAt, before.dueDate, nextDueDate),
    duration: before.duration,
    priority: before.priority as T['priority'],
    difficulty: before.difficulty as T['difficulty'],
    isImportant: before.isImportant,
    recurrence: before.recurrence as T['recurrence'],
    seriesId: (before.seriesId ?? undefined) as string | undefined,
  };
}

/**
 * Completed instance in, successor out (or the reason there is none). `rows` are every row of
 * the instance's series (or, for a legacy row with no series id, every recurring row with the
 * same title); the caller scopes them. The order of the guards is the server's.
 */
export function decideSuccessor<T extends SuccessorSource>(
  before: T,
  completedAt: Date,
  rows: SeriesRow[],
): SuccessorDecision<T> {
  if (!before.recurrence) return { spawn: false, reason: 'no_recurrence' };
  if (before.seriesEndedAt) return { spawn: false, reason: 'series_ended' };

  const recurrence = before.recurrence as RecurrencePattern;
  let nextDueDate = calculateNextDueDate(before.dueDate, completedAt, recurrence);
  if (!nextDueDate) return { spawn: false, reason: recurrence.endDate ? 'end_date_passed' : 'no_next_date' };

  // One open instance per series: an older overdue copy still open means no further copy.
  if (before.seriesId && rows.some((r) => r.id !== before.id && !r.isCompleted && !r.isArchived)) {
    return { spawn: false, reason: 'has_open_instance', nextDueDate };
  }

  const at = (date: string) => rows.find((r) => r.dueDate === date && !r.isArchived);
  let existing = at(nextDueDate);

  // The next date holds a COMPLETED copy and nothing else is open: step forward to the first
  // date the series has not visited, so it never ends with zero open copies.
  if (existing && before.seriesId) {
    for (let i = 0; i < 366 && nextDueDate; i++) {
      const occupied = at(nextDueDate);
      if (!occupied) { existing = undefined; break; }
      if (!occupied.isCompleted) break;
      const after: string | null = calculateNextDueDate(nextDueDate, completedAt, recurrence);
      if (!after || after <= nextDueDate) break;
      nextDueDate = after;
    }
  }
  if (existing) return { spawn: false, reason: before.seriesId ? 'exists' : 'legacy_guard', nextDueDate };

  return {
    spawn: true,
    nextDueDate,
    fields: successorFields(before, nextDueDate),
    id: before.seriesId ? successorId(before.seriesId, nextDueDate) : undefined,
  };
}

/**
 * Has the user left the successor exactly as the spawn made it? (Same content test the server's
 * retraction uses: copied fields and tags unchanged, nothing attached.)
 */
export function isPristineSuccessor(before: SuccessorSource, successor: SuccessorSource, tagsChangedOrAttached: boolean): boolean {
  return successor.title === before.title
    && successor.categoryId === before.categoryId
    && successor.parentTaskId === before.parentTaskId
    && successor.dueTime === before.dueTime
    && successor.duration === before.duration
    && successor.priority === before.priority
    && successor.difficulty === before.difficulty
    && successor.isImportant === before.isImportant
    && JSON.stringify(successor.notes ?? null) === JSON.stringify(before.notes ?? null)
    && hasCarriedReminder(before, successor)
    && !tagsChangedOrAttached;
}

/** A task under a repeating one, as it stands on the finished copy. */
export interface SubtaskSource {
  id: string;
  parentTaskId: string | null;
  title: string;
  notes: unknown;
  categoryId: string | null;
  dueDate: string | null;
  dueTime: string | null;
  reminderAt?: string | Date | null;
  duration: number | null;
  priority: string | null;
  difficulty: string | null;
  isImportant: boolean;
  isCompleted: boolean;
  isArchived: boolean;
  recurrence: unknown;
  seriesId: string | null;
  sortOrder: number;
}

export interface CarriedSubtask<T extends SubtaskSource> {
  source: T;
  id: string;
  parentTaskId: string;
  dueDate: string | null;
  reminderAt: Date | null;
}

/**
 * The subtasks the next copy gets: every one under the finished copy, at any depth, parents
 * first. Dates and reminders move by as many days as the task itself did. The id follows from the
 * new parent and the source, so two devices completing the same task make the same rows. Of a
 * repeating subtask's copies only the latest is carried. Nothing here depends on what is ticked,
 * so the same answer comes back after the completion (retraction needs that).
 */
export function carriedSubtasks<T extends SubtaskSource>(
  before: { id: string; dueDate: string | null },
  rows: T[],
  nextDueDate: string,
  completedAt: Date,
  successorParentId: string,
): CarriedSubtask<T>[] {
  const days = differenceInCalendarDays(parseISO(nextDueDate), before.dueDate ? parseISO(before.dueDate) : completedAt);
  const out: CarriedSubtask<T>[] = [];
  const queue: Array<[string, string]> = [[before.id, successorParentId]];
  const seen = new Set([before.id]);
  for (let n = 0; n < queue.length; n++) {
    const [from, to] = queue[n];
    const series = new Set<string>();
    const latestFirst = rows
      .filter((r) => r.parentTaskId === from && !r.isArchived && !seen.has(r.id))
      .sort((a, b) => (b.dueDate ?? '').localeCompare(a.dueDate ?? '') || a.id.localeCompare(b.id));
    const kept = latestFirst.filter((r) => {
      if (!r.seriesId) return true;
      if (series.has(r.seriesId)) return false;
      series.add(r.seriesId);
      return true;
    });
    for (const source of kept.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))) {
      const id = successorId(to, source.id);
      const reminder = source.reminderAt ? new Date(source.reminderAt) : null;
      out.push({
        source,
        id,
        parentTaskId: to,
        dueDate: source.dueDate ? format(addDays(parseISO(source.dueDate), days), 'yyyy-MM-dd') : null,
        reminderAt: reminder ? addDays(reminder, days) : null,
      });
      seen.add(source.id);
      queue.push([source.id, id]);
    }
  }
  return out;
}

/**
 * Are the subtasks under the successor exactly the ones the spawn made, none ticked or edited?
 * `tagsChanged` compares a copy's tags (and, on the server, attachments) with its source's.
 */
export function areCarriedSubtasksPristine<T extends SubtaskSource>(
  carried: CarriedSubtask<T>[],
  actual: T[],
  tagsChanged: (source: T, copy: T) => boolean,
): boolean {
  if (actual.length !== carried.length) return false;
  const second = (v: string | Date | null | undefined) => (v ? Math.floor(new Date(v).getTime() / 1000) : null);
  return carried.every((c) => {
    const copy = actual.find((r) => r.id === c.id);
    const s = c.source;
    return !!copy && !copy.isCompleted && !copy.isArchived
      && copy.parentTaskId === c.parentTaskId
      && copy.title === s.title
      && copy.categoryId === s.categoryId
      && copy.dueDate === c.dueDate
      && copy.dueTime === s.dueTime
      && second(copy.reminderAt) === second(c.reminderAt)
      && copy.duration === s.duration
      && copy.priority === s.priority
      && copy.difficulty === s.difficulty
      && copy.isImportant === s.isImportant
      && JSON.stringify(copy.notes ?? null) === JSON.stringify(s.notes ?? null)
      && !tagsChanged(s, copy);
  });
}

/** Was this subtask ticked by the completion of its parent (same instant), so undoing it reopens it? */
export function completedWith(
  subtask: { isCompleted: boolean; completedAt?: string | Date | null },
  parentCompletedAt: string | Date | null | undefined,
): boolean {
  if (!subtask.isCompleted || !subtask.completedAt || !parentCompletedAt) return false;
  return new Date(subtask.completedAt).getTime() === new Date(parentCompletedAt).getTime();
}
