import { format, subDays } from 'date-fns';
import { describe, expect, it } from 'vitest';
import { dueInWords, dueShort } from '@/lib/dueInWords';

// A Thursday, late enough that counting in hours instead of calendar days would be a day off.
const NOW = new Date(2026, 11, 24, 22, 30);

describe('a due date in words', () => {
  it.each([
    ['2026-12-24', null, 'Today'],
    ['2026-12-24', '17:00', 'Today 5pm'],
    ['2026-12-25', '09:30', 'Tomorrow 9:30am'],
    ['2026-12-23', '15:00', 'Yesterday 3pm'],
    ['2026-12-25', '00:00', 'Tomorrow 12am'],
    ['2026-12-25', '12:15', 'Tomorrow 12:15pm'],
    ['2026-12-21', null, '3 days ago'],
    ['2026-12-18', null, '6 days ago'],
    ['2026-12-17', null, 'Dec 17'],
    ['2026-12-27', null, 'Sunday'],
    ['2026-12-30', null, 'Wednesday'],
    ['2026-12-31', null, 'Dec 31'],
    ['2027-01-02', null, 'Jan 2'],
    ['2027-12-24', null, 'Dec 24, 2027'],
    ['2025-06-01', null, 'Jun 1, 2025'],
  ])('%s %s is "%s"', (date, time, words) => {
    expect(dueInWords(date, time, NOW)).toBe(words);
  });
});

describe('a due date in the DUE column', () => {
  it.each([
    ['2026-12-24', 'today'],
    ['2026-12-25', 'tomorrow'],
    ['2026-12-27', 'sun'],
    ['2027-01-02', 'jan 2'],
    ['2026-12-23', '1d ago'],
    ['2026-12-22', '2d ago'],
    ['2026-09-16', '99d ago'],
    ['2026-09-15', 'sep 15'],
    ['2025-10-31', 'oct 31'],
  ])('%s is "%s"', (date, label) => {
    expect(dueShort(date, NOW)).toBe(label);
  });

  it('is never longer than the overdue pill has room for', () => {
    for (let n = 1; n <= 800; n++) {
      const date = format(subDays(NOW, n), 'yyyy-MM-dd');
      expect(dueShort(date, NOW).length, date).toBeLessThanOrEqual(7);
    }
  });
});
