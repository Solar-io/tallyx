import { describe, it, expect, afterEach } from 'vitest';
import { calculateNextDueDate, describeRecurrence } from '@/lib/recurrence';
import type { RecurrencePattern } from '@/types';

// Format a Date using its LOCAL calendar components (matches
// calculateNextDueDate's parseDateString/formatLocalDate symmetry).
// Using toISOString() here would format in UTC while the Date objects
// below are built from local wall-clock arithmetic (new Date(), setDate(),
// setMonth(), etc.) — that mismatch shifts the computed string a day
// early/late in any timezone that isn't UTC itself, which is exactly the
// class of bug these tests exist to catch, not fall victim to.
function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Helper: generate a future date string offset from today
function futureDateStr(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return toLocalDateStr(d);
}

// Helper: generate a future Date object offset from today
function futureDate(daysFromNow: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d;
}

// Helper: add days to a date string and return YYYY-MM-DD
function addDaysToStr(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return toLocalDateStr(d);
}

describe('calculateNextDueDate', () => {
  it('calculates daily recurrence (every day)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 1,
    };
    const currentDueDate = futureDateStr(5); // 5 days from now
    const completionDate = futureDate(5);
    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    expect(result).toBe(addDaysToStr(currentDueDate, 1));
  });

  it('calculates daily recurrence (every 3 days)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 3,
    };
    const currentDueDate = futureDateStr(5);
    const completionDate = futureDate(5);
    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    expect(result).toBe(addDaysToStr(currentDueDate, 3));
  });

  it('calculates weekly recurrence (same day)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'weekly',
      interval: 1,
    };
    const currentDueDate = futureDateStr(5);
    const completionDate = futureDate(5);
    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    expect(result).toBe(addDaysToStr(currentDueDate, 7));
  });

  it('calculates weekly recurrence (specific weekdays Mon/Wed/Fri from Mon)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'weekly',
      interval: 1,
      weekDays: [1, 3, 5], // Mon, Wed, Fri
    };
    // Find the next Monday that is in the future
    const now = new Date();
    const daysUntilMon = (1 - now.getDay() + 7) % 7 || 7;
    const futureMon = new Date(now);
    futureMon.setDate(futureMon.getDate() + daysUntilMon + 7); // At least 1 week ahead
    const currentDueDate = toLocalDateStr(futureMon);
    const completionDate = new Date(futureMon);

    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    // Next occurrence from Monday should be Wednesday (2 days later)
    const expectedWed = new Date(futureMon);
    expectedWed.setDate(expectedWed.getDate() + 2);
    expect(result).toBe(toLocalDateStr(expectedWed));
  });

  it('calculates monthly recurrence (specific day 15)', () => {
    // Fixed far-future reference date (year 2099) so the "advance past
    // today" catch-up loop never triggers and the test is stable forever.
    // Previously this test derived its input and expected value from
    // `new Date()` + `.toISOString()`, which is doubly non-deterministic:
    // it flips depending on both the wall-clock day AND the local/UTC
    // timezone offset. Every value here is a hard-coded literal instead.
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 15,
    };
    const currentDueDate = '2099-04-15';
    const completionDate = new Date(2099, 3, 15, 12, 0, 0);

    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    expect(result).toBe('2099-05-15');
  });

  it('calculates monthly recurrence (last day of month)', () => {
    // Fixed far-future reference date (year 2099, not a leap year) —
    // see comment above on why this is now fully hard-coded.
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 'last',
    };
    const currentDueDate = '2099-01-31';
    const completionDate = new Date(2099, 0, 31, 12, 0, 0);

    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    expect(result).toBe('2099-02-28'); // last day of Feb 2099 (not a leap year)
  });

  it('calculates monthly recurrence (last day of month, leap year)', () => {
    // 2096 is a leap year — this is exactly the edge that was breaking
    // under the parse-local/format-UTC asymmetry (2096-02-29 vs 2096-02-28).
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 'last',
    };
    const currentDueDate = '2096-01-31';
    const completionDate = new Date(2096, 0, 31, 12, 0, 0);

    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    expect(result).toBe('2096-02-29'); // last day of Feb 2096 (leap year)
  });

  it('calculates yearly recurrence', () => {
    const pattern: RecurrencePattern = {
      pattern: 'yearly',
      interval: 1,
    };
    const currentDueDate = futureDateStr(30);
    const completionDate = futureDate(30);
    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    // Should be same date next year
    const base = new Date(currentDueDate + 'T00:00:00');
    base.setFullYear(base.getFullYear() + 1);
    expect(result).toBe(toLocalDateStr(base));
  });

  it('returns null if past end date', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 1,
      endDate: futureDateStr(5),
    };
    const currentDueDate = futureDateStr(5);
    const completionDate = futureDate(6); // Completed after end date
    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    expect(result).toBe(null);
  });

  it('bases next date on completion when baseOnCompletion is true', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 1,
      baseOnCompletion: true,
    };
    const currentDueDate = futureDateStr(5);
    const completionDate = futureDate(7); // Completed 2 days late
    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    // From completion date (7 days from now), not due date (5 days from now)
    expect(result).toBe(addDaysToStr(futureDateStr(7), 1));
  });

  it('bases next date on due date when baseOnCompletion is false (future dates)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 1,
      baseOnCompletion: false,
    };
    const currentDueDate = futureDateStr(5);
    const completionDate = futureDate(7); // Completed 2 days late
    const result = calculateNextDueDate(currentDueDate, completionDate, pattern);
    // From due date, 1 day after
    expect(result).toBe(addDaysToStr(currentDueDate, 1));
  });

  // Catch-up logic tests: overdue tasks should advance to today or later
  it('daily task overdue by 30 days catches up to today or later', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 1,
      baseOnCompletion: false,
    };
    // Due date 30 days ago
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const dueStr = toLocalDateStr(thirtyDaysAgo);
    const completionDate = new Date(); // Completed today

    const result = calculateNextDueDate(dueStr, completionDate, pattern);
    expect(result).not.toBeNull();

    const resultDate = new Date(result! + 'T00:00:00');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    expect(resultDate >= today).toBe(true);
  });

  it('weekly task overdue by 3 weeks catches up to today or later', () => {
    const pattern: RecurrencePattern = {
      pattern: 'weekly',
      interval: 1,
      baseOnCompletion: false,
    };
    // Due date 3 weeks ago
    const threeWeeksAgo = new Date();
    threeWeeksAgo.setDate(threeWeeksAgo.getDate() - 21);
    const dueStr = toLocalDateStr(threeWeeksAgo);
    const completionDate = new Date();

    const result = calculateNextDueDate(dueStr, completionDate, pattern);
    expect(result).not.toBeNull();

    const resultDate = new Date(result! + 'T00:00:00');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    expect(resultDate >= today).toBe(true);
  });

  it('monthly task overdue by 2 months catches up to today or later', () => {
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 15,
      baseOnCompletion: false,
    };
    // Due date 2 months ago
    const twoMonthsAgo = new Date();
    twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);
    twoMonthsAgo.setDate(15);
    const dueStr = toLocalDateStr(twoMonthsAgo);
    const completionDate = new Date();

    const result = calculateNextDueDate(dueStr, completionDate, pattern);
    expect(result).not.toBeNull();

    const resultDate = new Date(result! + 'T00:00:00');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    expect(resultDate >= today).toBe(true);
  });

  it('task already in the future is NOT affected by catch-up logic', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 1,
      baseOnCompletion: false,
    };
    // Due date is 10 days from now (safely in the future)
    const futureDue = futureDateStr(10);
    const completionDate = new Date();

    const result = calculateNextDueDate(futureDue, completionDate, pattern);
    expect(result).not.toBeNull();

    // Should be exactly 1 day after the future due date
    expect(result).toBe(addDaysToStr(futureDue, 1));
  });
});

// Regression guard for a real timezone bug: calculateNextDueDate used to
// parse dates in LOCAL time (parseDateString builds `new Date(y, m-1, d)`,
// and date-fns math is local) but format the result with
// `nextDate.toISOString().split('T')[0]`, which renders in UTC. That
// parse-local/format-UTC asymmetry is a no-op in UTC-negative zones (e.g.
// America/Chicago, this deployment's primary timezone) but returns a date
// ONE DAY EARLY in any UTC-positive zone (e.g. Asia/Tokyo, UTC+9).
//
// Node's Date/Intl implementation re-reads `process.env.TZ` on every call
// (verified: changing it mid-process changes subsequent `new Date(...)`
// behavior without a restart), so these tests pin the timezone per-test
// and restore it afterward to avoid bleeding into other test files.
describe('calculateNextDueDate — timezone correctness (regression guard)', () => {
  const originalTZ = process.env.TZ;

  afterEach(() => {
    process.env.TZ = originalTZ;
  });

  it('monthly "last day" recurrence is correct under a UTC-positive timezone (Asia/Tokyo)', () => {
    process.env.TZ = 'Asia/Tokyo';
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 'last',
    };
    const result = calculateNextDueDate(
      '2027-01-31',
      new Date(2027, 0, 31, 12, 0, 0),
      pattern
    );
    // Under the old toISOString()-based formatting this returned
    // '2027-02-27' (one day early). Correct answer is the last day of
    // February 2027.
    expect(result).toBe('2027-02-28');
  });

  it('monthly "specific day" recurrence is correct under a UTC-positive timezone (Asia/Tokyo)', () => {
    process.env.TZ = 'Asia/Tokyo';
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 15,
    };
    const result = calculateNextDueDate(
      '2027-01-15',
      new Date(2027, 0, 15, 12, 0, 0),
      pattern
    );
    // Under the old toISOString()-based formatting this returned
    // '2027-02-14' (one day early).
    expect(result).toBe('2027-02-15');
  });

  it('daily recurrence across a month boundary is correct under a UTC-positive timezone (Asia/Tokyo)', () => {
    process.env.TZ = 'Asia/Tokyo';
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 1,
    };
    const result = calculateNextDueDate(
      '2027-06-30',
      new Date(2027, 5, 30, 12, 0, 0),
      pattern
    );
    // Under the old toISOString()-based formatting this returned
    // '2027-06-30' (one day early, i.e. unchanged).
    expect(result).toBe('2027-07-01');
  });

  it('the same fixed inputs are correct under America/Chicago (the primary deployment timezone)', () => {
    process.env.TZ = 'America/Chicago';
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 'last',
    };
    const result = calculateNextDueDate(
      '2027-01-31',
      new Date(2027, 0, 31, 12, 0, 0),
      pattern
    );
    expect(result).toBe('2027-02-28');
  });
});

describe('describeRecurrence', () => {
  it('describes daily recurrence (every day)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 1,
    };
    expect(describeRecurrence(pattern)).toBe('Every day');
  });

  it('describes daily recurrence (every 3 days)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'daily',
      interval: 3,
    };
    expect(describeRecurrence(pattern)).toBe('Every 3 days');
  });

  it('describes weekly recurrence', () => {
    const pattern: RecurrencePattern = {
      pattern: 'weekly',
      interval: 1,
    };
    expect(describeRecurrence(pattern)).toBe('Every week');
  });

  it('describes weekly recurrence with specific days', () => {
    const pattern: RecurrencePattern = {
      pattern: 'weekly',
      interval: 1,
      weekDays: [1, 3, 5], // Mon, Wed, Fri
    };
    expect(describeRecurrence(pattern)).toBe('Every week on Mon, Wed, Fri');
  });

  it('describes monthly recurrence (specific day)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 15,
    };
    expect(describeRecurrence(pattern)).toBe('Every month on the 15th');
  });

  it('describes monthly recurrence (last day)', () => {
    const pattern: RecurrencePattern = {
      pattern: 'monthly',
      interval: 1,
      monthDay: 'last',
    };
    expect(describeRecurrence(pattern)).toBe('Every month on the last day');
  });

  it('describes yearly recurrence', () => {
    const pattern: RecurrencePattern = {
      pattern: 'yearly',
      interval: 1,
    };
    expect(describeRecurrence(pattern)).toBe('Every year');
  });

  it('describes every 2 years', () => {
    const pattern: RecurrencePattern = {
      pattern: 'yearly',
      interval: 2,
    };
    expect(describeRecurrence(pattern)).toBe('Every 2 years');
  });
});
