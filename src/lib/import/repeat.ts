/**
 * Turns another app's repeat rule into a Tallyx one. Anything Tallyx cannot express exactly
 * returns null, and the importer then keeps the rule's text in the notes. Pure.
 */
import type { RecurrencePattern } from '@/types';

export interface ImportedRepeat {
  recurrence: RecurrencePattern;
  /** The first due date; null only when the source row already carries its own. */
  dueDate: string | null;
  dueTime: string | null;
}

const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const RRULE_KEYS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'WKST', 'UNTIL']);

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOf = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const plusDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monthLength = (year: number, month: number) => new Date(year, month + 1, 0).getDate();

/** The first date on or after `from` that the month day falls on. */
function nextMonthDay(from: Date, monthDay: number | 'last'): Date {
  for (let i = 0; ; i++) {
    const y = from.getFullYear();
    const m = from.getMonth() + i;
    const last = monthLength(y, m);
    const date = new Date(y, m, monthDay === 'last' ? last : Math.min(monthDay, last));
    if (date >= from) return date;
  }
}

const nextWeekday = (from: Date, days: number[]) => {
  let date = from;
  while (!days.includes(date.getDay())) date = plusDays(date, 1);
  return date;
};

/** An RFC 5545 rule, as TickTick writes it. `due` is the task's current due date, if it has one. */
export function repeatFromRRule(rule: string, due: string | null, now: Date): ImportedRepeat | null {
  const parts = new Map<string, string>();
  for (const part of rule.trim().replace(/^RRULE:/i, '').split(';').filter(Boolean)) {
    const [key, value] = part.toUpperCase().split('=');
    if (!RRULE_KEYS.has(key) || !value) return null;
    parts.set(key, value);
  }
  const interval = Number(parts.get('INTERVAL') ?? 1);
  if (!Number.isInteger(interval) || interval < 1) return null;
  const byDay = parts.get('BYDAY')?.split(',').map((d) => RRULE_DAYS.indexOf(d));
  if (byDay?.includes(-1)) return null; // "2TU" and the like
  const byMonthDay = parts.get('BYMONTHDAY');
  const byMonth = parts.get('BYMONTH');
  const today = dayOf(isoDay(now));
  let first = due ? dayOf(due) : today;
  let recurrence: RecurrencePattern;

  switch (parts.get('FREQ')) {
    case 'DAILY':
      if (byDay || byMonthDay || byMonth) return null;
      recurrence = { pattern: 'daily', interval };
      break;
    case 'WEEKLY': {
      if (byMonthDay || byMonth) return null;
      // Tallyx weeks start on Sunday, which changes which weeks a multi-week rule picks.
      if (byDay && interval > 1 && byDay.length > 1 && byDay.includes(0) && parts.get('WKST') !== 'SU') return null;
      recurrence = { pattern: 'weekly', interval, ...(byDay && { weekDays: [...byDay].sort() }) };
      if (!due && byDay) first = nextWeekday(today, byDay);
      break;
    }
    case 'MONTHLY': {
      if (byDay || byMonth) return null;
      const n = byMonthDay ? Number(byMonthDay) : first.getDate();
      const monthDay = n === -1 ? 'last' : n;
      if (monthDay !== 'last' && !(Number.isInteger(monthDay) && monthDay >= 1 && monthDay <= 31)) return null;
      recurrence = { pattern: 'monthly', interval, monthDay };
      if (!due) first = nextMonthDay(today, monthDay);
      break;
    }
    case 'YEARLY':
      // Tallyx repeats a year on from the due date, so the rule must name that same day.
      if (byDay) return null;
      if (byMonth || byMonthDay) {
        if (!due || Number(byMonth) !== first.getMonth() + 1 || Number(byMonthDay) !== first.getDate()) return null;
      }
      recurrence = { pattern: 'yearly', interval };
      break;
    default:
      return null;
  }

  const until = parts.get('UNTIL');
  if (until) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(until);
    if (!m) return null;
    recurrence.endDate = `${m[1]}-${m[2]}-${m[3]}`;
  }
  return { recurrence, dueDate: isoDay(first), dueTime: null };
}

const WEEKDAY = /^(sun|mon|tue|wed|thu|fri|sat)(?:s|day|sday|nesday|rs|rsday|urday)?$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = /^(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|ember|ober)?$/;
const UNITS = { day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' } as const;

function weekdayList(text: string): number[] | null {
  const days = text.split(/\s*(?:,|&|\band\b)\s*|\s+/).filter(Boolean)
    .map((word) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(WEEKDAY.exec(word)?.[1] ?? ''));
  return days.length && !days.includes(-1) ? [...new Set(days)].sort() : null;
}

/** "7pm", "4:30 pm", "17:00" as HH:MM. */
function clock(text: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text);
  if (!m || (!m[2] && !m[3])) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (m[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (m[3] === 'pm' ? 12 : 0);
  }
  return hour < 24 && minute < 60 ? `${pad(hour)}:${pad(minute)}` : null;
}

/**
 * A repeating date as Todoist words it in English ("every other sat", "every 3 months",
 * "every day at 4pm"). The export has no next date, so it is the first match from `now`.
 */
export function repeatFromWords(words: string, now: Date): ImportedRepeat | null {
  let text = words.trim().toLowerCase().replace(/\s+/g, ' ');
  let dueTime: string | null = null;
  const at = /^(.*?) (?:at|@) (.+)$/.exec(text);
  if (at) {
    dueTime = clock(at[2]);
    if (!dueTime) return null;
    text = at[1];
  }
  const shorthand: Record<string, string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year', annually: 'year' };
  const every = /^every(!)? (.+)$/.exec(text);
  const rest = every ? every[2] : shorthand[text];
  if (!rest) return null;
  const fromCompletion = !!every?.[1];

  // Today counts, unless its time has already gone by.
  let from = dayOf(isoDay(now));
  if (dueTime && dueTime <= `${pad(now.getHours())}:${pad(now.getMinutes())}`) from = plusDays(from, 1);

  const count = /^(?:(other) |(\d{1,3}) )?(.+)$/.exec(rest)!;
  const interval = count[1] ? 2 : Number(count[2] ?? 1);
  const what = count[3];
  if (interval < 1) return null;

  const done = (recurrence: RecurrencePattern, first: Date): ImportedRepeat => ({
    recurrence: fromCompletion ? { ...recurrence, baseOnCompletion: true } : recurrence,
    dueDate: isoDay(first),
    dueTime,
  });
  // "every december 23", "every 23 dec": before the count, or "4 jul" would read as every 4th July
  const date = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?$/.exec(rest) ?? /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)$/.exec(rest);
  if (date) {
    const [name, number] = /^\d/.test(date[1]) ? [date[2], date[1]] : [date[1], date[2]];
    const month = MONTHS.indexOf(MONTH.exec(name)?.[1].slice(0, 3) ?? '');
    const day = Number(number);
    if (month >= 0) {
      if (day < 1 || day > monthLength(2025, month)) return null; // 29 Feb stays a note
      let year = from.getFullYear();
      if (new Date(year, month, day) < from) year++;
      return done({ pattern: 'yearly', interval: 1 }, new Date(year, month, day));
    }
  }

  const monthly = (monthDay: number | 'last') => {
    const first = nextMonthDay(from, monthDay);
    // "every!" counts from the completion day, so it is not pinned to a day of the month.
    return done({ pattern: 'monthly', interval, ...(!fromCompletion && { monthDay }) }, first);
  };

  const unit = /^(day|week|month|year)s?$/.exec(what)?.[1] as keyof typeof UNITS | undefined;
  if (unit === 'month') return monthly(from.getDate());
  if (unit) return done({ pattern: UNITS[unit], interval }, from);

  if (what === 'weekday' || what === 'workday') {
    const days = [1, 2, 3, 4, 5];
    return interval === 1 ? done({ pattern: 'weekly', interval, weekDays: days }, nextWeekday(from, days)) : null;
  }
  const days = weekdayList(what);
  if (days) {
    if (interval > 1 && days.length > 1) return null;
    return done({ pattern: 'weekly', interval, weekDays: days }, nextWeekday(from, days));
  }

  // "every 15th", "every month on the 15th", "every last day"
  const ofMonth = /^(?:months? on )?(?:the )?(?:(\d{1,2})(?:st|nd|rd|th)|(last day)(?: of (?:the )?month)?)$/.exec(what);
  if (ofMonth) {
    const day = ofMonth[2] ? 'last' as const : Number(ofMonth[1]);
    return fromCompletion || (day !== 'last' && (day < 1 || day > 31)) ? null : monthly(day);
  }

  return null;
}
