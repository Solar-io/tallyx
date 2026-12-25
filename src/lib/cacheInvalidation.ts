/**
 * Cache Invalidation Utilities
 *
 * Provides targeted cache invalidation based on what actually changed in a task mutation,
 * replacing the "scorched earth" approach of invalidating all caches on every mutation.
 */

import type {
  TaskWithRelations,
  TaskChanges,
  InvalidationStrategy,
} from '@/types';
import { startOfDay, isToday, isBefore, addDays, isWithinInterval } from 'date-fns';

/**
 * Parse a YYYY-MM-DD date string as LOCAL midnight (not UTC midnight).
 * `new Date('2026-07-24')` creates a UTC-midnight Date, which in timezones
 * behind UTC (e.g. CDT) shifts to the previous calendar day and causes
 * `isToday()` to return false for a date that IS today. This mirrors the
 * `parseDateString` helper in `recurrence.ts`.
 */
function parseLocalDate(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/** A reminder is a Date from typed callers but an ISO string from the local copy and the API. */
const instant = (v: Date | string | null | undefined): number | null => (v ? new Date(v).getTime() : null);

/**
 * Analyzes what changed between two task states
 */
export function analyzeTaskChanges(
  previousTask: TaskWithRelations | undefined,
  newTask: TaskWithRelations
): TaskChanges {
  // If no previous data, assume everything changed (conservative approach)
  if (!previousTask) {
    return {
      categoryChanged: true,
      completionChanged: true,
      dueDateChanged: true,
      importanceChanged: true,
      reminderChanged: true,
      archiveChanged: true,
      priorityChanged: true,
      difficultyChanged: true,
      parentChanged: true,
      oldCategoryId: null,
      newCategoryId: newTask.categoryId,
      oldDueDate: null,
      newDueDate: newTask.dueDate,
      wasCompleted: false,
      isNowCompleted: newTask.isCompleted,
      wasImportant: false,
      isNowImportant: newTask.isImportant,
    };
  }

  return {
    categoryChanged: previousTask.categoryId !== newTask.categoryId,
    completionChanged: previousTask.isCompleted !== newTask.isCompleted,
    dueDateChanged: previousTask.dueDate !== newTask.dueDate,
    importanceChanged: previousTask.isImportant !== newTask.isImportant,
    reminderChanged: instant(previousTask.reminderAt) !== instant(newTask.reminderAt),
    archiveChanged: previousTask.isArchived !== newTask.isArchived,
    priorityChanged: previousTask.priority !== newTask.priority,
    difficultyChanged: previousTask.difficulty !== newTask.difficulty,
    parentChanged: previousTask.parentTaskId !== newTask.parentTaskId,
    oldCategoryId: previousTask.categoryId,
    newCategoryId: newTask.categoryId,
    oldDueDate: previousTask.dueDate,
    newDueDate: newTask.dueDate,
    wasCompleted: previousTask.isCompleted,
    isNowCompleted: newTask.isCompleted,
    wasImportant: previousTask.isImportant,
    isNowImportant: newTask.isImportant,
  };
}

/**
 * Determines which caches need to be invalidated based on changes
 */
export function determineInvalidationStrategy(
  changes: TaskChanges,
  task: TaskWithRelations
): InvalidationStrategy {
  const strategy: InvalidationStrategy = {
    invalidateDetail: true, // Always invalidate the task's own detail
    invalidateAllLists: false,
    invalidateCategories: [],
    invalidateViews: [],
    invalidateSubtasks: null,
  };

  // Archive changes affect everything - fall back to full invalidation
  if (changes.archiveChanged) {
    strategy.invalidateAllLists = true;
    return strategy;
  }

  // Category changes
  if (changes.categoryChanged) {
    if (changes.oldCategoryId) {
      strategy.invalidateCategories.push(changes.oldCategoryId);
    }
    if (changes.newCategoryId) {
      strategy.invalidateCategories.push(changes.newCategoryId);
    }
    // Also invalidate 'all' view since it shows category badges
    if (!strategy.invalidateViews.includes('all')) {
      strategy.invalidateViews.push('all');
    }
  }

  // Completion changes affect multiple views
  if (changes.completionChanged) {
    strategy.invalidateViews.push('completed');

    // If task has a due date, completion affects date views
    const dueDate = task.dueDate;
    if (dueDate) {
      const dueDateParsed = parseLocalDate(dueDate);
      const today = startOfDay(new Date());

      if (isToday(dueDateParsed)) {
        strategy.invalidateViews.push('today');
      }
      if (isBefore(dueDateParsed, today)) {
        strategy.invalidateViews.push('overdue');
      }
    }
  }

  // Due date changes
  if (changes.dueDateChanged) {
    // Invalidate views that the task might have moved into or out of
    strategy.invalidateViews.push('planned');

    // Check if old or new date affects today/overdue/next7days
    const today = startOfDay(new Date());
    const next7days = addDays(today, 7);

    if (changes.oldDueDate) {
      const oldDate = parseLocalDate(changes.oldDueDate);
      if (isToday(oldDate)) strategy.invalidateViews.push('today');
      if (isBefore(oldDate, today)) strategy.invalidateViews.push('overdue');
      if (isWithinInterval(oldDate, { start: today, end: next7days })) {
        strategy.invalidateViews.push('next7days');
      }
    }

    if (changes.newDueDate) {
      const newDate = parseLocalDate(changes.newDueDate);
      if (isToday(newDate) && !strategy.invalidateViews.includes('today')) {
        strategy.invalidateViews.push('today');
      }
      if (isBefore(newDate, today) && !strategy.invalidateViews.includes('overdue')) {
        strategy.invalidateViews.push('overdue');
      }
      if (isWithinInterval(newDate, { start: today, end: next7days }) &&
          !strategy.invalidateViews.includes('next7days')) {
        strategy.invalidateViews.push('next7days');
      }
    }
  }

  // Importance changes
  if (changes.importanceChanged) {
    strategy.invalidateViews.push('important');
  }

  // Reminder changes
  if (changes.reminderChanged) {
    strategy.invalidateViews.push('reminders');
  }

  // Subtask handling
  if (task.parentTaskId) {
    strategy.invalidateSubtasks = {
      parentId: task.parentTaskId,
      invalidateList: true,
      invalidateProgress: changes.completionChanged,
    };
  }

  // If no specific invalidations determined, just invalidate current view's 'all'
  if (strategy.invalidateViews.length === 0 &&
      strategy.invalidateCategories.length === 0 &&
      !strategy.invalidateAllLists) {
    // Minimal invalidation - just the 'all' view as a safety net
    strategy.invalidateViews.push('all');
  }

  return strategy;
}

/**
 * Helper to check if any meaningful changes occurred
 * (beyond simple title/notes updates that don't affect views)
 */
export function hasViewAffectingChanges(changes: TaskChanges): boolean {
  return (
    changes.categoryChanged ||
    changes.completionChanged ||
    changes.dueDateChanged ||
    changes.importanceChanged ||
    changes.reminderChanged ||
    changes.archiveChanged ||
    changes.parentChanged
  );
}
