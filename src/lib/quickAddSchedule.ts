import {
  addDays, addMonths, addWeeks, getDay, nextMonday, setDate, setHours, setMinutes,
  startOfDay, startOfMonth,
} from 'date-fns';
import type { RecurrencePattern } from '@/types';

/**
 * The "when" half of quick add: repeats, dates and a time after either of them.
 *
 * The rule throughout is that text which is not clearly a date stays in the title.
 */

export interface SchedulePhrase {
  type: 'recurrence' | 'dueDate' | 'reminder';
  start: number; // Position in the text that was searched
  end: number;
  label: string;
  /** The words also belong to the title: they give the date and stay where they are. */
  keep?: boolean;
}

export interface Schedule {
  dueDate?: Date;
  reminderAt?: Date;
  recurrence?: RecurrencePattern;
  phrases: SchedulePhrase[];
}

type Match = { start: number; end: number; label: string };
type DateMatch = Match & { date: Date; keep?: boolean };
type RepeatMatch = Match & { recurrence: RecurrencePattern };

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const WEEKDAY = `(?:${WEEKDAYS.join('|')})`;
/** Abbreviations are only read after "every": "sat" and "sun" are ordinary words elsewhere. */
const REPEAT_DAY = `(?:${WEEKDAYS.join('|')}|mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun)`;
const DAY_LIST = `${REPEAT_DAY}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*&\\s*)${REPEAT_DAY})*`;
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const YEAR = '(?:,?\\s+(20\\d\\d))?';
/** Words allowed in front of a date; they are removed from the title with it. */
const LEAD = `(?:\\b(on|by|due)\\s+)?(?:\\b(?:next\\s+)?${WEEKDAY},?\\s+)?`;
const NOT_INSIDE_BEFORE = '(?<![\\w/.\\-])';
const NOT_INSIDE_AFTER = "(?![\\w/%'’\\-]|[.:,]\\d)";

/** "every day", "every 2 weeks", "every other month", "every week on monday", "every mon and thu". */
const REPEAT = new RegExp(
  `\\bevery\\s+(?:(\\d{1,2}|other)\\s+)?(?:(day|month|year)s?|weeks?(?:\\s+on\\s+(${DAY_LIST}))?|(${DAY_LIST}))(?![\\w'’\\-])`,
  'i',
);

/** A time directly after a date: "3pm", "at 3:30 pm", "15:00". A bare "3" or "3:30" is not one. */
const TIME =
  /^,?\s+(?:at\s+)?(?:(1[0-2]|0?[1-9])(?::([0-5]\d))?\s?(am|pm)|([01]\d|2[0-3]):([0-5]\d))(?![\w:]|\s?[-–]\s?\d)/i;

/**
 * A time with no date ("call mum 6pm"): read only where it ends the text, apart from !, #, ^ and *
 * words that were not used. "watch 9pm news" and "5 - 6pm" stay titles.
 */
const BARE_TIME =
  /(?<![-–]\s?)(?:,?\s+at|,)?\s+(?:(1[0-2]|0?[1-9])(?::([0-5]\d))?\s?(am|pm)|([01]\d|2[0-3]):([0-5]\d))(?=(?:\s|[.,;!?]|[#!^*]\w+)*$)/i;

/** The next time the clock reads this: today, or tomorrow once it has passed. */
function findBareTime(text: string, now: Date): DateMatch | undefined {
  const m = BARE_TIME.exec(text);
  if (!m) return undefined;
  const [raw, hour12, minute12, meridiem, hour24, minute24] = m;
  const hours = meridiem
    ? (Number(hour12) % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0)
    : Number(hour24);
  const on = (day: Date) => setMinutes(setHours(day, hours), Number(minute12 ?? minute24 ?? 0));
  const today = on(startOfDay(now));
  const date = today > now ? today : on(addDays(startOfDay(now), 1));
  return { start: m.index, end: m.index + raw.length, label: raw.replace(/^,/, '').trim(), date };
}

function findRepeat(text: string, today: Date): (RepeatMatch & { date: Date }) | undefined {
  const m = REPEAT.exec(text);
  if (!m) return undefined;
  const [raw, count, unit, weekList, bareList] = m;
  const interval = count?.toLowerCase() === 'other' ? 2 : Number(count ?? 1);
  if (interval < 1) return undefined;

  const dayText = weekList ?? bareList;
  const weekDays = dayText
    ? [...new Set(
        dayText
          .toLowerCase()
          .match(new RegExp(REPEAT_DAY, 'g'))!
          .map((d) => WEEKDAYS.findIndex((w) => w.startsWith(d.slice(0, 3)))),
      )].sort((a, b) => a - b)
    : undefined;

  const units = { day: 'daily', month: 'monthly', year: 'yearly' } as const;
  const pattern = unit ? units[unit.toLowerCase() as keyof typeof units] : 'weekly';

  // The first occurrence: today, or for named weekdays the first one from today on.
  let date = today;
  if (weekDays) {
    while (!weekDays.includes(getDay(date))) date = addDays(date, 1);
  }

  return {
    start: m.index,
    end: m.index + raw.length,
    label: raw,
    date,
    recurrence: { pattern, interval, ...(weekDays && { weekDays }) },
  };
}

/** The soonest date with this month and day that is today or later (or in the year given). */
function calendarDate(month: number, day: number, year: number | undefined, today: Date): Date | undefined {
  // Eight years ahead covers the longest wait for a Feb 29.
  const years = year ? [year] : Array.from({ length: 9 }, (_, i) => today.getFullYear() + i);
  for (const y of years) {
    const date = new Date(y, month, day);
    if (date.getMonth() === month && date.getDate() === day && (year || date >= today)) return date;
  }
  return undefined;
}

/** Nothing but punctuation follows the date (and its time, if it has one). */
function endsText(text: string, end: number): boolean {
  const rest = text.slice(end);
  return /^[\s.,;!?]*$/.test(rest.slice(TIME.exec(rest)?.[0].length ?? 0));
}

/** "dec 30", "30 dec", "December 30th, 2027". */
function findMonthDay(text: string, today: Date): DateMatch | undefined {
  const monthFirst = `${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?`;
  const dayFirst = `(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}`;
  const pattern = new RegExp(
    `${LEAD}${NOT_INSIDE_BEFORE}(?:${monthFirst}|${dayFirst})${YEAR}${NOT_INSIDE_AFTER}`,
    'gi',
  );

  for (const m of text.matchAll(pattern)) {
    const [raw, lead, monthA, dayA, dayB, monthB, year] = m;
    const monthName = (monthA ?? monthB).toLowerCase();
    const end = m.index + raw.length;
    // "may" and "march" are also verbs ("march 5 miles"): they need "on"/"by"/"due" or to end the text.
    if ((monthName === 'may' || monthName === 'march') && !lead && !endsText(text, end)) continue;
    const date = calendarDate(
      MONTHS.indexOf(monthName.slice(0, 3)),
      Number(dayA ?? dayB),
      year ? Number(year) : undefined,
      today,
    );
    if (date) return { start: m.index, end, label: raw.trim(), date };
  }
  return undefined;
}

/** Fractions and sizes people type far more often than they type these dates. */
const COMMON_FRACTIONS = new Set(['1/2', '1/3', '2/3', '1/4', '3/4', '1/8', '3/8', '5/8', '7/8']);

/**
 * Month/day, US order: "1/15", "1/15/2027". Read as a date only after "on"/"by"/"due", or at the
 * end of the text when it is not a common fraction. So "fix 1/2 inch pipe" and "add 3/4" are titles.
 */
function findNumericDate(text: string, today: Date): DateMatch | undefined {
  const pattern = new RegExp(
    `${LEAD}${NOT_INSIDE_BEFORE}(\\d{1,2})/(\\d{1,2})(?:/(20\\d\\d|\\d\\d))?${NOT_INSIDE_AFTER}`,
    'gi',
  );

  for (const m of text.matchAll(pattern)) {
    const [raw, lead, month, day, year] = m;
    const end = m.index + raw.length;
    if (!lead && (!endsText(text, end) || (!year && COMMON_FRACTIONS.has(`${month}/${day}`)))) continue;
    if (Number(month) > 12) continue;
    const date = calendarDate(
      Number(month) - 1,
      Number(day),
      year ? Number(year.length === 2 ? `20${year}` : year) : undefined,
      today,
    );
    if (date) return { start: m.index, end, label: raw.trim(), date };
  }
  return undefined;
}

/** "in 3 days", "in 2 weeks". */
function findOffset(text: string, today: Date): DateMatch | undefined {
  const m = /\bin\s+(\d{1,3})\s+(day|week)s?(?![\w'’-])/i.exec(text);
  if (!m) return undefined;
  const add = m[2].toLowerCase() === 'day' ? addDays : addWeeks;
  return { start: m.index, end: m.index + m[0].length, label: m[0], date: add(today, Number(m[1])) };
}

/** today, tomorrow, weekday names, next week, next month. The first in this list wins. */
function findKeyword(text: string, today: Date): DateMatch | undefined {
  const upcoming = (weekday: number) => addDays(today, ((weekday - getDay(today) + 6) % 7) + 1);
  const keywords: [string, Date][] = [
    ['today', today],
    ['tomorrow', addDays(today, 1)],
    ...[1, 2, 3, 4, 5, 6, 0].map((d): [string, Date] => [WEEKDAYS[d], upcoming(d)]),
    ['next week', nextMonday(today)],
    ['next month', startOfMonth(addMonths(today, 1))],
  ];

  // "today"/"tomorrow" in the middle of a title, used only if nothing clearer is found.
  let inTitle: DateMatch | undefined;
  for (const [keyword, date] of keywords) {
    // "next friday" is the coming Friday: "next" goes with it.
    const next = WEEKDAYS.includes(keyword) ? '(?:\\bnext\\s+)?' : '';
    for (const m of text.matchAll(new RegExp(`(?:\\bon\\s+)?${next}\\b${keyword}\\b`, 'gi'))) {
      const end = m.index + m[0].length;
      if (WEEKDAYS.includes(keyword) && !readsAsDay(text, m.index, m[0], end)) continue;
      const label = keyword.replace(/\b\w/g, (c) => c.toUpperCase());
      const match = { start: m.index, end, label, date };
      if (keyword === 'today' || keyword === 'tomorrow') {
        // "today's numbers" is about a day, not due on it.
        if (/^['’]/.test(text.slice(end))) continue;
        // "tomorrow call Bo" opens with a date; "Today Show tickets" opens with a name.
        const opens = !text.slice(0, m.index).trim() && !/^\s+\p{Lu}/u.test(text.slice(end));
        if (!opens && !readsAsDay(text, m.index, m[0], end)) {
          inTitle ??= { ...match, keep: true };
          continue;
        }
      }
      return match;
    }
  }
  return inTitle;
}

/**
 * A weekday name is also part of many titles ("Friday Night Lights"). It is a date only after
 * "on"/"by"/"due", before a time, or at the end of the text.
 */
function readsAsDay(text: string, start: number, matched: string, end: number): boolean {
  return /^on\s/i.test(matched)
    || /\b(?:on|by|due)\s+$/i.test(text.slice(0, start))
    || TIME.test(text.slice(end))
    || endsText(text, end);
}

/**
 * Resolve a day-of-month (1-31) to the soonest date from today on whose day is n,
 * skipping past short months that lack it.
 */
function dayOfMonthDate(n: number, today: Date): Date | undefined {
  if (n < 1 || n > 31) return undefined;
  let candidate = n >= today.getDate() ? today : addMonths(today, 1);
  for (let i = 0; i < 12; i++) {
    const d = setDate(startOfMonth(candidate), n);
    if (d.getDate() === n && d >= today) return d;
    candidate = addMonths(candidate, 1);
  }
  return undefined;
}

/** "the 19th", "on the 1st". */
function findDayOfMonth(text: string, today: Date): DateMatch | undefined {
  const pattern = new RegExp(`\\b(?:on\\s+)?the\\s+(\\d{1,2})(st|nd|rd|th)?\\b${NOT_INSIDE_AFTER}`, 'gi');
  for (const m of text.matchAll(pattern)) {
    const date = dayOfMonthDate(Number(m[1]), today);
    if (date) {
      const label = `The ${Number(m[1])}${m[2]?.toLowerCase() ?? ''}`;
      return { start: m.index, end: m.index + m[0].length, label, date };
    }
  }
  return undefined;
}

function findTime(text: string, from: number, date: Date): DateMatch | undefined {
  const m = TIME.exec(text.slice(from));
  if (!m) return undefined;
  const [raw, hour12, minute12, meridiem, hour24, minute24] = m;
  const hours = meridiem
    ? (Number(hour12) % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0)
    : Number(hour24);
  const at = setMinutes(setHours(date, hours), Number(minute12 ?? minute24 ?? 0));
  return { start: from, end: from + raw.length, label: raw.trim(), date: at };
}

export function findSchedule(text: string, now: Date = new Date(), { bareTime = true } = {}): Schedule {
  const today = startOfDay(now);
  const repeat = findRepeat(text, today);

  // Hide the repeat from the date search, so its weekday is not read a second time.
  const rest = repeat
    ? text.slice(0, repeat.start) + ' '.repeat(repeat.end - repeat.start) + text.slice(repeat.end)
    : text;
  const date =
    findMonthDay(rest, today) ??
    findNumericDate(rest, today) ??
    findOffset(rest, today) ??
    findKeyword(rest, today) ??
    findDayOfMonth(rest, today);

  let dueDate = date?.date ?? repeat?.date;
  const phrases: SchedulePhrase[] = [];
  if (repeat) phrases.push({ type: 'recurrence', start: repeat.start, end: repeat.end, label: repeat.label });
  if (date) phrases.push({ type: 'dueDate', start: date.start, end: date.end, label: date.label, keep: date.keep });

  let time = dueDate
    ? (date && findTime(rest, date.end, dueDate)) || (repeat && findTime(rest, repeat.end, dueDate))
    : undefined;
  if (!dueDate && bareTime) {
    time = findBareTime(rest, now);
    if (time) dueDate = startOfDay(time.date);
  }
  if (time) phrases.push({ type: 'reminder', start: time.start, end: time.end, label: time.label });

  let recurrence = repeat?.recurrence;
  // A typed date fixes the day of a monthly repeat, so the 31st does not drift after February.
  if (recurrence?.pattern === 'monthly' && date) {
    recurrence = { ...recurrence, monthDay: date.date.getDate() };
  }

  return {
    dueDate,
    reminderAt: time?.date,
    recurrence,
    phrases: phrases.sort((a, b) => a.start - b.start),
  };
}
