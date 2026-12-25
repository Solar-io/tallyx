import { differenceInCalendarDays, format } from 'date-fns';
import { parseLocalDate } from '@/lib/utils';

/** "17:00" as "5pm", "09:30" as "9:30am". */
function shortTime(time24: string): string {
  const [h, minute] = time24.split(':');
  const hour = Number(h);
  return `${hour % 12 || 12}${minute === '00' ? '' : `:${minute}`}${hour >= 12 ? 'pm' : 'am'}`;
}

/**
 * A due date for the DUE column of the table. An overdue date is drawn in a pill as wide as the
 * column, which holds seven characters.
 */
export function dueShort(dueDate: string, now: Date = new Date()): string {
  const due = parseLocalDate(dueDate)!;
  const days = differenceInCalendarDays(due, now);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < 0 && days > -100) return `${-days}d ago`;
  if (days > 0 && days < 7) return format(due, 'EEE').toLowerCase();
  return format(due, 'MMM d').toLowerCase();
}

/** A due date the way a person says it, for lists without column headings: "Tomorrow 5pm". */
export function dueInWords(dueDate: string, dueTime: string | null, now: Date = new Date()): string {
  const due = parseLocalDate(dueDate)!;
  const days = differenceInCalendarDays(due, now);
  let day: string;
  if (days === 0) day = 'Today';
  else if (days === 1) day = 'Tomorrow';
  else if (days === -1) day = 'Yesterday';
  else if (days < 0 && days > -7) day = `${-days} days ago`;
  else if (days > 0 && days < 7) day = format(due, 'EEEE');
  else day = format(due, Math.abs(days) < 300 ? 'MMM d' : 'MMM d, yyyy');
  return dueTime ? `${day} ${shortTime(dueTime)}` : day;
}
