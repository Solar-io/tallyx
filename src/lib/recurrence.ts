import { addDays, addWeeks, addMonths, addYears, setDate, lastDayOfMonth, getDay } from 'date-fns';
import type { RecurrencePattern } from '@/types';

/**
 * Parse YYYY-MM-DD string to Date object at local midnight
 */
function parseDateString(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Format a Date object as YYYY-MM-DD using its LOCAL calendar components.
 * This mirrors parseDateString's local-midnight construction so that
 * parsing and formatting stay symmetric. Using toISOString() here would
 * format in UTC while parseDateString/date-fns operate in local time,
 * which shifts the result a day early in any UTC-positive timezone.
 */
function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Calculate the next due date based on recurrence pattern
 * @param currentDueDate - Current task due date (YYYY-MM-DD) or null
 * @param completionDate - When the task was completed (Date object)
 * @param pattern - The recurrence pattern
 * @returns Next due date as YYYY-MM-DD string, or null if series ended
 */
export function calculateNextDueDate(
  currentDueDate: string | null,
  completionDate: Date,
  pattern: RecurrencePattern,
  nowOverride?: Date
): string | null {
  // Check if series has ended
  if (pattern.endDate) {
    const endDate = parseDateString(pattern.endDate);
    if (completionDate > endDate) {
      return null; // Series ended
    }
  }

  // Determine base date
  const baseDate = pattern.baseOnCompletion || !currentDueDate
    ? completionDate
    : parseDateString(currentDueDate);

  let nextDate: Date;

  switch (pattern.pattern) {
    case 'daily':
      nextDate = addDays(baseDate, pattern.interval);
      break;

    case 'weekly':
      if (pattern.weekDays && pattern.weekDays.length > 0) {
        // Find next matching weekday
        nextDate = findNextWeekday(baseDate, pattern.weekDays, pattern.interval);
      } else {
        // Simple weekly - same day next week
        nextDate = addWeeks(baseDate, pattern.interval);
      }
      break;

    case 'monthly':
      if (pattern.monthDay === 'last') {
        // Last day of month
        nextDate = lastDayOfMonth(addMonths(baseDate, pattern.interval));
      } else if (pattern.monthDay) {
        // Specific day of month
        const tempDate = addMonths(baseDate, pattern.interval);
        const maxDay = lastDayOfMonth(tempDate).getDate();
        const targetDay = Math.min(pattern.monthDay, maxDay);
        // Set to beginning of month first, then add days
        nextDate = setDate(tempDate, 1);
        nextDate = setDate(nextDate, targetDay);
      } else {
        // Same day number as original
        nextDate = addMonths(baseDate, pattern.interval);
      }
      break;

    case 'yearly':
      nextDate = addYears(baseDate, pattern.interval);
      break;

    default:
      return null;
  }

  // If next occurrence is in the past, advance forward until it's today or later.
  // Use the optional `nowOverride` parameter if provided (for deterministic testing),
  // otherwise fall back to the real wall clock.
  const now = nowOverride ?? new Date();
  now.setHours(0, 0, 0, 0);
  let safetyCounter = 0;
  const MAX_ITERATIONS = 1000;

  while (nextDate < now && safetyCounter < MAX_ITERATIONS) {
    safetyCounter++;
    switch (pattern.pattern) {
      case 'daily':
        nextDate = addDays(nextDate, pattern.interval);
        break;
      case 'weekly':
        if (pattern.weekDays && pattern.weekDays.length > 0) {
          nextDate = findNextWeekday(nextDate, pattern.weekDays, pattern.interval);
        } else {
          nextDate = addWeeks(nextDate, pattern.interval);
        }
        break;
      case 'monthly':
        if (pattern.monthDay === 'last') {
          nextDate = lastDayOfMonth(addMonths(nextDate, pattern.interval));
        } else if (pattern.monthDay) {
          const tempDate = addMonths(nextDate, pattern.interval);
          const maxDay = lastDayOfMonth(tempDate).getDate();
          const targetDay = Math.min(pattern.monthDay, maxDay);
          nextDate = setDate(tempDate, 1);
          nextDate = setDate(nextDate, targetDay);
        } else {
          nextDate = addMonths(nextDate, pattern.interval);
        }
        break;
      case 'yearly':
        nextDate = addYears(nextDate, pattern.interval);
        break;
    }
  }

  // Check if next date is past end date
  if (pattern.endDate && nextDate > parseDateString(pattern.endDate)) {
    return null;
  }

  // Return as YYYY-MM-DD string
  return formatLocalDate(nextDate);
}

/**
 * Find the next occurrence of a weekday from the given set
 */
function findNextWeekday(
  baseDate: Date,
  weekDays: number[],
  interval: number
): Date {
  const sortedDays = [...weekDays].sort((a, b) => a - b);

  // Later in the same Sunday-to-Saturday week, else `interval` weeks on from this week.
  // (Measured from the base date: from a Saturday, "tomorrow" is already next week.)
  const day = getDay(baseDate);
  const later = sortedDays.find((d) => d > day);
  if (later !== undefined) return addDays(baseDate, later - day);
  return addDays(addWeeks(addDays(baseDate, -day), interval), sortedDays[0]);
}

/**
 * Generate human-readable description of recurrence pattern
 */
export function describeRecurrence(pattern: RecurrencePattern): string {
  const { interval } = pattern;

  switch (pattern.pattern) {
    case 'daily':
      return interval === 1 ? 'Every day' : `Every ${interval} days`;

    case 'weekly':
      if (pattern.weekDays && pattern.weekDays.length > 0) {
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const days = pattern.weekDays.map(d => dayNames[d]).join(', ');
        const weekPart = interval === 1 ? 'Every week' : `Every ${interval} weeks`;
        return `${weekPart} on ${days}`;
      }
      return interval === 1 ? 'Every week' : `Every ${interval} weeks`;

    case 'monthly':
      const monthPart = interval === 1 ? 'Every month' : `Every ${interval} months`;
      if (pattern.monthDay === 'last') {
        return `${monthPart} on the last day`;
      } else if (pattern.monthDay) {
        const suffix = getOrdinalSuffix(pattern.monthDay);
        return `${monthPart} on the ${pattern.monthDay}${suffix}`;
      }
      return monthPart;

    case 'yearly':
      return interval === 1 ? 'Every year' : `Every ${interval} years`;

    default:
      return 'Repeats';
  }
}

function getOrdinalSuffix(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}
