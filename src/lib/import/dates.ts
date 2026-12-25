/** Dates and times as other apps write them. Days are `YYYY-MM-DD`, times `HH:MM`. */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export interface ParsedDate { day: string; time: string | null }

export function validDay(y: number, m: number, d: number): string | null {
  if (y < 1970 || y > 2999) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function validTime(h: string | undefined, m: string | undefined, half?: string): string | null {
  if (h === undefined || m === undefined) return null;
  let hour = Number(h);
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half.toLowerCase() === 'pm' ? 12 : 0);
  }
  return hour < 24 && Number(m) < 60 ? `${String(hour).padStart(2, '0')}:${m}` : null;
}

const TIME = String.raw`(?:(?:[ T]|\s*@\s*|\s+at\s+)(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*([ap]m)?(?:Z|[+-]\d{2}:?\d{2})?)?`;
const ISO = new RegExp(`^(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})${TIME}$`, 'i');
const NUMERIC = new RegExp(`^(\\d{1,2})([./-])(\\d{1,2})\\2(\\d{4}|\\d{2})${TIME}$`, 'i');
const DAY_MONTH = new RegExp(`^(\\d{1,2}) ([a-z]{3,9})\\.?,?(?: (\\d{4}))?${TIME}$`, 'i');
const MONTH_DAY = new RegExp(`^([a-z]{3,9})\\.? (\\d{1,2}),?(?: (\\d{4}))?${TIME}$`, 'i');

/**
 * Whether numeric dates in a file put the day first. `12/01/2026` alone cannot say, so the
 * whole file is read: any first part over 12 means day first, any second part over 12 month
 * first. With neither, dots and dashes are day first (European) and slashes month first (US),
 * and `ambiguous` says it was a guess.
 */
export function detectDayFirst(values: string[]): { dayFirst: boolean; ambiguous: boolean } {
  let slash = false;
  let numeric = false;
  for (const value of values) {
    const m = NUMERIC.exec(value.trim());
    if (!m) continue;
    numeric = true;
    if (m[2] === '/') slash = true;
    if (Number(m[1]) > 12) return { dayFirst: true, ambiguous: false };
    if (Number(m[3]) > 12) return { dayFirst: false, ambiguous: false };
  }
  return { dayFirst: numeric && !slash, ambiguous: numeric };
}

const made = (day: string | null, time: string | null): ParsedDate | null => (day ? { day, time } : null);

/**
 * Null when the text is not a calendar date (natural language such as "every monday").
 * `defaultYear` completes "24 Dec". A UTC offset is ignored: the written day and time are kept.
 */
export function parseDate(value: string, opts: { dayFirst?: boolean; defaultYear?: number } = {}): ParsedDate | null {
  const text = value.trim();
  let m = ISO.exec(text);
  if (m) return made(validDay(+m[1], +m[2], +m[3]), validTime(m[4], m[5], m[6]));
  m = NUMERIC.exec(text);
  if (m) {
    const [a, b] = [+m[1], +m[3]];
    const year = m[4].length === 2 ? 2000 + +m[4] : +m[4];
    return made(validDay(year, opts.dayFirst ? b : a, opts.dayFirst ? a : b), validTime(m[5], m[6], m[7]));
  }
  const dm = DAY_MONTH.exec(text);
  m = dm ?? MONTH_DAY.exec(text);
  if (!m) return null;
  const [dayText, monthText] = dm ? [m[1], m[2]] : [m[2], m[1]];
  const month = MONTHS.indexOf(monthText.slice(0, 3).toLowerCase()) + 1;
  const year = m[3] ? +m[3] : opts.defaultYear;
  if (!month || year === undefined) return null;
  return made(validDay(year, month, +dayText), validTime(m[4], m[5], m[6]));
}

/** `2026-12-24T10:00:00+0000` (TickTick) as epoch milliseconds; a missing offset is UTC. */
export function parseInstant(value: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(value.trim());
  if (!m) return null;
  const offset = !m[3] || m[3] === 'Z' ? 'Z' : `${m[3].slice(0, 3)}:${m[3].slice(-2)}`;
  const ms = Date.parse(`${m[1]}T${m[2].length === 5 ? `${m[2]}:00` : m[2]}${offset}`);
  return Number.isNaN(ms) ? null : ms;
}

/** The calendar day and clock time of an instant in a time zone (the device's when unknown). */
export function inZone(ms: number, timeZone: string): { day: string; time: string } {
  const read = (zone: string | undefined) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return { day: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
  };
  try {
    return read(timeZone || undefined);
  } catch {
    return read(undefined); // not an IANA zone name
  }
}
