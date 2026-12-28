import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { format } from 'date-fns';
import { parseQuickAdd, detectTokens } from '@/lib/quickAddParser';

// Wednesday 23 December 2026, mid-morning local time.
beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 23, 10, 0));
});
afterAll(() => {
  vi.useRealTimers();
});

function parse(input: string) {
  const r = parseQuickAdd(input, []);
  return {
    title: r.title,
    due: r.dueDate && format(r.dueDate, 'yyyy-MM-dd'),
    remind: r.reminderAt && format(r.reminderAt, 'yyyy-MM-dd HH:mm'),
    repeat: r.recurrence,
  };
}

describe('quick add dates', () => {
  it.each([
    ['Dentist dec 30', 'Dentist', '2026-12-30'],
    ['Dentist 30 dec', 'Dentist', '2026-12-30'],
    ['Dentist December 30th', 'Dentist', '2026-12-30'],
    ['Dentist on jan 5', 'Dentist', '2027-01-05'],
    ['dec 1 renew passport', 'renew passport', '2027-12-01'],
    ['Taxes apr 15, 2028', 'Taxes', '2028-04-15'],
    ['Party wednesday dec 30', 'Party', '2026-12-30'],
    ['Leap party feb 29', 'Leap party', '2028-02-29'],
    ['Dentist 1/15', 'Dentist', '2027-01-15'],
    ['Dentist 12/23', 'Dentist', '2026-12-23'],
    ['Dentist 1/15/28', 'Dentist', '2028-01-15'],
    ['Pay rent on 1/2', 'Pay rent', '2027-01-02'],
    ['Submit by 1/15 the form', 'Submit the form', '2027-01-15'],
    ['Call Bo in 3 days', 'Call Bo', '2026-12-26'],
    ['Call Bo in 2 weeks', 'Call Bo', '2027-01-06'],
    ['Call Bo on friday', 'Call Bo', '2026-12-25'],
  ])('%j is %j due %s', (input, title, due) => {
    expect(parse(input)).toEqual({ title, due, remind: undefined, repeat: undefined });
  });

  it.each([
    ['Call mom friday 3pm', 'Call mom', '2026-12-25', '2026-12-25 15:00'],
    ['Call mom friday at 3:30 PM', 'Call mom', '2026-12-25', '2026-12-25 15:30'],
    ['Lunch tomorrow 12pm', 'Lunch', '2026-12-24', '2026-12-24 12:00'],
    ['Flight dec 30 06:15', 'Flight', '2026-12-30', '2026-12-30 06:15'],
    ['Dentist 1/15 9am', 'Dentist', '2027-01-15', '2027-01-15 09:00'],
    ['Standup in 3 days at 15:00', 'Standup', '2026-12-26', '2026-12-26 15:00'],
  ])('%j sets the time', (input, title, due, remind) => {
    expect(parse(input)).toEqual({ title, due, remind, repeat: undefined });
  });

  it.each([
    ['Water plants every day', 'Water plants', '2026-12-23', { pattern: 'daily', interval: 1 }],
    ['Trash every monday', 'Trash', '2026-12-28', { pattern: 'weekly', interval: 1, weekDays: [1] }],
    ['Trash every wednesday', 'Trash', '2026-12-23', { pattern: 'weekly', interval: 1, weekDays: [3] }],
    ['Gym every mon and thu', 'Gym', '2026-12-24', { pattern: 'weekly', interval: 1, weekDays: [1, 4] }],
    ['Gym every week on friday', 'Gym', '2026-12-25', { pattern: 'weekly', interval: 1, weekDays: [5] }],
    ['Payroll every 2 weeks', 'Payroll', '2026-12-23', { pattern: 'weekly', interval: 2 }],
    ['Payroll every other friday', 'Payroll', '2026-12-25', { pattern: 'weekly', interval: 2, weekDays: [5] }],
    ['Rent every month', 'Rent', '2026-12-23', { pattern: 'monthly', interval: 1 }],
    ['Rent every month on the 31st', 'Rent', '2026-12-31', { pattern: 'monthly', interval: 1, monthDay: 31 }],
    ['Domain every year jan 5', 'Domain', '2027-01-05', { pattern: 'yearly', interval: 1 }],
  ])('%j repeats', (input, title, due, repeat) => {
    expect(parse(input)).toEqual({ title, due, remind: undefined, repeat });
  });

  it('takes a time after a repeat', () => {
    expect(parse('Standup every monday 9am')).toEqual({
      title: 'Standup',
      due: '2026-12-28',
      remind: '2026-12-28 09:00',
      repeat: { pattern: 'weekly', interval: 1, weekDays: [1] },
    });
  });

  it.each([
    'Buy 4*4 posts',
    'fix 1/2 inch pipe',
    'Add flour 3/4',
    'Watch the 1/15 scale model video',
    'Support is 24/7',
    'Order 13/45',
    'Read v1.2/15',
    'Party feb 30',
    'march 5 miles',
    'We may 3 times',
    'Watch 9pm news',
    'Buy 2 decaf',
    'Everyday carry review',
    'every 0 days',
  ])('leaves %j alone', (input) => {
    expect(parse(input)).toEqual({ title: input, due: undefined, remind: undefined, repeat: undefined });
  });

  it('keeps a bare hour after a date in the title', () => {
    expect(parse('tomorrow 3 eggs')).toEqual({ title: '3 eggs', due: '2026-12-24', remind: undefined, repeat: undefined });
  });

  it.each([
    'Read Friday Night Lights',
    'Watch Black Friday documentary',
    'Friday Night Lights rewatch',
    'Buy Sunday roast ingredients',
  ])('keeps the weekday in the title %j', (input) => {
    expect(parse(input)).toEqual({ title: input, due: undefined, remind: undefined, repeat: undefined });
    expect(detectTokens(input, [])).toEqual([]);
  });

  it.each([
    ['Book Today Show tickets', '2026-12-23'],
    ['Call mum tomorrow about taxes', '2026-12-24'],
    ['Watch Tomorrow Never Dies', '2026-12-24'],
    ['Today Show tickets', '2026-12-23'],
    ['Email Bo today re invoice', '2026-12-23'],
  ])('does not cut today or tomorrow out of the middle of %j', (input, due) => {
    expect(parse(input)).toEqual({ title: input, due, remind: undefined, repeat: undefined });
  });

  it.each(["Review today's numbers", 'Prep tomorrow’s standup'])('reads no date in %j', (input) => {
    expect(parse(input)).toEqual({ title: input, due: undefined, remind: undefined, repeat: undefined });
    expect(detectTokens(input, [])).toEqual([]);
  });

  it.each([
    ['tomorrow call Bo', 'call Bo', '2026-12-24'],
    ['Call Bo tomorrow.', 'Call Bo .', '2026-12-24'],
    ['File it by today please', 'File it by please', '2026-12-23'],
    ['Book Today Show tickets tomorrow', 'Book Today Show tickets', '2026-12-24'],
    ['Book Today Show tickets on friday', 'Book Today Show tickets', '2026-12-25'],
  ])('%j still takes the date out', (input, title, due) => {
    expect(parse(input)).toMatchObject({ title, due });
  });

  it.each([
    ['gym friday 7am', 'gym', '2026-12-25 07:00'],
    ['gym friday 7am with Bo', 'gym with Bo', '2026-12-25 07:00'],
    ['gym friday', 'gym', undefined],
    ['gym on friday with Bo', 'gym with Bo', undefined],
    ['Read Friday Night Lights on friday', 'Read Friday Night Lights', undefined],
  ])('%j still has a date', (input, title, remind) => {
    expect(parse(input)).toEqual({ title, due: '2026-12-25', remind, repeat: undefined });
  });

  it('still reads *30m as a duration', () => {
    expect(parseQuickAdd('Call *30m dec 30', [])).toMatchObject({ title: 'Call', duration: 30 });
  });

  it('keeps the @reminder time when both are typed', () => {
    expect(parse('Call @tomorrow 9am friday 3pm')).toMatchObject({
      title: 'Call 3pm',
      due: '2026-12-25',
      remind: '2026-12-24 09:00',
    });
  });

  it('detectTokens marks the same spans', () => {
    expect(detectTokens('Gym !h every monday 9am', []).map((t) => [t.type, t.raw])).toEqual([
      ['priority', '!h'],
      ['recurrence', 'every monday'],
      ['reminder', ' 9am'],
    ]);
  });
});

describe('a typed time fills the due time', () => {
  it('saves 15:00 for "friday 3pm"', () => {
    expect(parseQuickAdd('Call mom friday 3pm', []).dueTime).toBe('15:00');
  });
  it('saves none without a time', () => {
    expect(parseQuickAdd('Call mom friday', []).dueTime).toBeUndefined();
  });
});
