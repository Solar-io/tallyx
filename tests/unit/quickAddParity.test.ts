/**
 * Web/Mac and iPhone quick add read the same text the same way: this file and
 * TallyxTests/QuickAddParserTests run the same hard-coded cases.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { format } from 'date-fns';
import { parseQuickAdd } from '@/lib/quickAddParser';
import type { Category } from '@/types';

const fixture = JSON.parse(readFileSync('tallyx-ios/TallyxTests/Fixtures/quick-add-parity.json', 'utf8')) as {
  lists: Category[];
  tags: Array<{ id: string; name: string }>;
  cases: Array<{ in: string; ignore?: string[] } & Record<string, unknown>>;
};

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 23, 10, 0));
});
afterAll(() => {
  vi.useRealTimers();
});

describe('quick add parity cases', () => {
  it('has the cases', () => {
    expect(fixture.cases).toHaveLength(54);
  });

  it.each(fixture.cases)('$in', ({ in: input, ignore, ...want }) => {
    const r = parseQuickAdd(input, fixture.lists, ignore ?? [], fixture.tags);
    const got = {
      title: r.title,
      due: r.dueDate && format(r.dueDate, 'yyyy-MM-dd'),
      remind: r.reminderAt && format(r.reminderAt, 'yyyy-MM-dd HH:mm'),
      dueTime: r.dueTime,
      repeat: r.recurrence,
      priority: r.priority,
      list: r.categoryId,
      tags: r.tagIds,
      duration: r.duration,
      difficulty: r.difficulty,
    };
    expect(JSON.parse(JSON.stringify(got))).toEqual(want);
  });
});
