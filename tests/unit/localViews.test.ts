import { describe, it, expect } from 'vitest';
import type { LocalCategory, LocalTag, LocalTask } from '@/lib/localdb/db';
import type { Snapshot } from '@/lib/localdb/store';
import { countTasks, listCategories, listSubtasks, listTags, listTasks, localDay, subtaskProgress } from '@/lib/localdb/views';

// Local-time constructor: 10:30 pm on 2026-11-16 in whatever zone the test runs in. In Central
// (UTC-6) the UTC date is already 2026-11-17, which is exactly the case the server gets wrong.
const NOW = new Date(2026, 10, 16, 22, 30);

let seq = 0;
function task(over: Partial<LocalTask> = {}): LocalTask {
  seq++;
  return {
    id: `t${seq}`, rev: seq, userId: 'u', title: `task ${seq}`, notes: null, categoryId: null, parentTaskId: null,
    dueDate: null, priority: 'none', difficulty: null, duration: null, isCompleted: false, isArchived: false,
    isImportant: false, reminderAt: null, sortOrder: seq, createdAt: '2026-01-01T00:00:00.000Z', tagIds: [], ...over,
  };
}
const cat = (id: string, parentId: string | null = null, sortOrder = 0): LocalCategory => ({ id, rev: 1, parentId, sortOrder, name: id });
const tag = (id: string): LocalTag => ({ id, rev: 1, name: id });
const snap = (tasks: LocalTask[], categories: LocalCategory[] = [], tags: LocalTag[] = []): Snapshot => ({ tasks, categories, tags });
const ids = (r: { tasks: Array<Record<string, unknown>> }) => r.tasks.map((t) => t.id);

describe('local views use the browser date', () => {
  it('localDay is the local calendar day, not the UTC one', () => {
    expect(localDay(NOW)).toBe('2026-11-16');
    expect(localDay(NOW, 1)).toBe('2026-11-17');
    expect(localDay(NOW, -1)).toBe('2026-11-15');
  });

  it('today / overdue / next7days split on the local date', () => {
    const s = snap([
      task({ id: 'today', dueDate: '2026-11-16' }),
      task({ id: 'yest', dueDate: '2026-11-15' }),
      task({ id: 'tomorrow', dueDate: '2026-11-17' }),
      task({ id: 'day7', dueDate: '2026-11-23' }),
      task({ id: 'day8', dueDate: '2026-11-24' }),
      task({ id: 'nodate' }),
      task({ id: 'doneToday', dueDate: '2026-11-16', isCompleted: true }),
    ]);
    expect(ids(listTasks(s, { view: 'today' }, NOW)).sort()).toEqual(['today']);
    expect(ids(listTasks(s, { view: 'overdue' }, NOW))).toEqual(['yest']);
    expect(ids(listTasks(s, { view: 'next7days' }, NOW)).sort()).toEqual(['day7', 'today', 'tomorrow']);
    expect(ids(listTasks(s, { view: 'planned' }, NOW))).toHaveLength(6);
    expect(ids(listTasks(s, { view: 'completed' }, NOW))).toEqual(['doneToday']);
  });
});

describe('filters and shape', () => {
  it('important / reminders / archived / search / tag / category filters', () => {
    const s = snap([
      task({ id: 'imp', isImportant: true, title: 'Pay Rent' }),
      task({ id: 'arch', isImportant: true, isArchived: true }),
      task({ id: 'rem', reminderAt: '2026-11-16T10:00:00.000Z', tagIds: ['g1'], categoryId: 'c2' }),
      task({ id: 'plain', categoryId: 'c1' }),
    ], [cat('c1'), cat('c2', 'c1')], [tag('g1')]);
    expect(ids(listTasks(s, { view: 'important' }, NOW))).toEqual(['imp']);
    expect(ids(listTasks(s, { view: 'reminders' }, NOW))).toEqual(['rem']);
    expect(ids(listTasks(s, { search: 'rent' }, NOW))).toEqual(['imp']);
    expect(ids(listTasks(s, { tagIds: ['g1'] }, NOW))).toEqual(['rem']);
    expect(ids(listTasks(s, { categoryIds: ['c1', 'c2'] }, NOW)).sort()).toEqual(['plain', 'rem']);
    expect(ids(listTasks(s, { isArchived: true }, NOW))).toEqual(['arch']);
  });

  it('rows carry the REST shape: category, tags, attachments, and no tagIds', () => {
    const s = snap([task({ id: 'x', categoryId: 'c1', tagIds: ['g1'] })], [cat('c1')], [tag('g1')]);
    const [row] = listTasks(s, { view: 'all' }, NOW).tasks as Array<Record<string, unknown>>;
    expect(row.category).toMatchObject({ id: 'c1' });
    expect(row.tags).toEqual([{ id: 'g1', rev: 1, name: 'g1' }]);
    expect(row.attachments).toEqual([]);
    expect('tagIds' in row).toBe(false);
  });

  it('lists roots only by default, roots plus subtasks with includeSubtasks, children by parentTaskId', () => {
    const s = snap([
      task({ id: 'p' }),
      task({ id: 's1', parentTaskId: 'p', sortOrder: 2 }),
      task({ id: 's2', parentTaskId: 'p', sortOrder: 1 }),
    ]);
    expect(ids(listTasks(s, {}, NOW))).toEqual(['p']);
    expect(ids(listTasks(s, { includeSubtasks: true }, NOW))).toEqual(['p', 's2', 's1']);
    expect(ids(listTasks(s, { parentTaskId: 'p' }, NOW))).toEqual(['s2', 's1']);
    expect(listSubtasks(s, 'p').subtasks.map((t) => t.id)).toEqual(['s2', 's1']);
    expect(listTasks(s, { includeSubtasks: true }, NOW).pagination).toEqual({ total: 3, limit: 500, offset: 0, hasMore: false });
  });
});

describe('sorting mirrors the server order', () => {
  const s = snap([
    task({ id: 'a', title: 'b', priority: 'low', dueDate: '2026-11-20', sortOrder: 1, duration: 30 }),
    task({ id: 'b', title: 'a', priority: 'high', dueDate: null, sortOrder: 2, duration: null }),
    task({ id: 'c', title: 'c', priority: 'medium', dueDate: '2026-11-18', sortOrder: 3, duration: 10 }),
    task({ id: 'd', title: 'd', priority: 'high', dueDate: '2026-11-19', sortOrder: 4, duration: 20 }),
  ]);
  it('manual order by default', () => expect(ids(listTasks(s, {}, NOW))).toEqual(['a', 'b', 'c', 'd']));
  it('priority asc with sortOrder tiebreak', () => expect(ids(listTasks(s, { sortBy: 'priority' }, NOW))).toEqual(['b', 'd', 'c', 'a']));
  it('priority then dueDate secondary', () => expect(ids(listTasks(s, { sortBy: 'priority', sortBy2: 'dueDate' }, NOW))).toEqual(['b', 'd', 'c', 'a']));
  it('dueDate asc puts no-date first, desc puts it last (SQLite NULL ordering)', () => {
    expect(ids(listTasks(s, { sortBy: 'dueDate' }, NOW))).toEqual(['b', 'c', 'd', 'a']);
    expect(ids(listTasks(s, { sortBy: 'dueDate', sortOrder: 'desc' }, NOW))).toEqual(['a', 'd', 'c', 'b']);
  });
  it('duration keeps unset last in both directions', () => {
    expect(ids(listTasks(s, { sortBy: 'duration' }, NOW))).toEqual(['c', 'd', 'a', 'b']);
    expect(ids(listTasks(s, { sortBy: 'duration', sortOrder: 'desc' }, NOW))).toEqual(['a', 'd', 'c', 'b']);
  });
  it('title is case-sensitive binary order', () => {
    const mixed = snap([task({ id: 'u', title: 'apple' }), task({ id: 'l', title: 'Zebra' })]);
    expect(ids(listTasks(mixed, { sortBy: 'title' }, NOW))).toEqual(['l', 'u']);
  });
});

describe('counts, categories, tags, progress', () => {
  const s = snap([
    task({ id: 'r1', dueDate: '2026-11-16', categoryId: 'c2', isImportant: true }),
    task({ id: 'r2', dueDate: '2026-11-15', categoryId: 'c1' }),
    task({ id: 'r3', isCompleted: true, categoryId: 'c1' }),
    task({ id: 'sub', parentTaskId: 'r1', categoryId: 'c2', tagIds: ['g1'] }),
    task({ id: 'arch', isArchived: true, dueDate: '2026-11-16' }),
  ], [cat('c1', null, 2), cat('c2', 'c1', 1), cat('c3', null, 0)], [tag('g1'), tag('g2')]);

  it('view counts are root, non-archived tasks only', () => {
    expect(countTasks(s, undefined, undefined, NOW)).toEqual({ today: 1, important: 1, planned: 2, reminders: 0, all: 2 });
    expect(countTasks(s, ['overdue', 'completed', 'next7days'], undefined, NOW)).toEqual({ overdue: 1, completed: 1, next7days: 1 });
  });

  it('category counts include descendants and subtasks, but not completed or archived', () => {
    expect(countTasks(s, [], ['c1', 'c2', 'c3'], NOW)).toEqual({ c1: 3, c2: 2, c3: 0 });
  });

  it('category tree nests children and orders by sortOrder', () => {
    const { categories, flat } = listCategories(s);
    expect(flat.map((c) => c.id)).toEqual(['c3', 'c2', 'c1']);
    expect((categories as Array<{ id: string; children: Array<{ id: string }> }>).map((c) => c.id)).toEqual(['c3', 'c1']);
    expect((categories as Array<{ id: string; children: Array<{ id: string }> }>)[1].children.map((c) => c.id)).toEqual(['c2']);
  });

  it('tag task counts come from task links', () => {
    expect(listTags(s).tags.map((g) => [g.id, g.taskCount])).toEqual([['g1', 1], ['g2', 0]]);
  });

  it('subtask progress counts every nested descendant', () => {
    const t = snap([
      task({ id: 'p' }), task({ id: 'a', parentTaskId: 'p', isCompleted: true }),
      task({ id: 'b', parentTaskId: 'p' }), task({ id: 'b1', parentTaskId: 'b', isCompleted: true }),
    ]);
    expect(subtaskProgress(t, 'p').progress).toEqual({ total: 3, completed: 2, percentage: 67 });
  });
});

it('a row says how many subtasks it has, at every level, and nothing when it has none', () => {
  const s = snap([
    task({ id: 'trip' }),
    task({ id: 'flights', parentTaskId: 'trip', isCompleted: true }),
    task({ id: 'hotel', parentTaskId: 'trip' }),
    task({ id: 'room', parentTaskId: 'hotel' }),
    task({ id: 'plain' }),
  ]);
  const counts = (rows: Array<Record<string, unknown>>) => Object.fromEntries(rows.map((r) => [r.id, r.subtaskCounts]));
  expect(counts(listTasks(s, {}, NOW).tasks)).toEqual({ trip: { total: 2, completed: 1 }, plain: undefined });
  expect(counts(listSubtasks(s, 'trip').subtasks)).toEqual({ flights: undefined, hotel: { total: 1, completed: 0 } });
});
