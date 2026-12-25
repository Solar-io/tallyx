import { addDays, differenceInCalendarDays, parseISO } from 'date-fns';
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
 * retraction uses: copied fields unchanged, no tags, nothing attached.)
 */
export function isPristineSuccessor(before: SuccessorSource, successor: SuccessorSource, hasTagsOrAttachments: boolean): boolean {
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
    && !hasTagsOrAttachments;
}
