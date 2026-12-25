/**
 * One fixture file per source, with the tasks each must produce written out by hand.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { decodeImportFile } from '@/lib/import/csv';
import { planImport, type Existing } from '@/lib/import/plan';
import { IMPORT_SOURCES, type ImportedTask, type SourceId } from '@/lib/import/sources';
import { extractPlainText } from '@/lib/notes';

const NOW = new Date('2026-12-23T12:00:00Z');
const EMPTY: Existing = { tasks: [], categories: [], tags: [] };

const fixture = (name: string) => decodeImportFile(new Uint8Array(readFileSync(path.join(__dirname, '../fixtures/import', name))));
const parse = (source: SourceId, name: string) => IMPORT_SOURCES.find((s) => s.id === source)!.parse(fixture(name), name, NOW);
const parseText = (source: SourceId, text: string, name = 'x.csv') => IMPORT_SOURCES.find((s) => s.id === source)!.parse(text, name, NOW);

/** Only the fields a row sets, so the expectations stay readable. */
function view(tasks: ImportedTask[]) {
  const titles = new Map(tasks.map((t) => [t.key, t.title]));
  return tasks.map((t) => Object.fromEntries(Object.entries({
    title: t.title,
    parent: t.parentKey ? titles.get(t.parentKey) : null,
    list: t.list.join(' / '),
    due: t.dueDate,
    time: t.dueTime,
    repeat: t.recurrence,
    priority: t.priority === 'none' ? null : t.priority,
    tags: t.tags.join(' | '),
    notes: t.notes,
    completed: t.completed || null,
  }).filter(([, v]) => v !== null && v !== '')));
}

describe('import sources', () => {
  it('Todoist: project from the file name, sections, labels, priority, comments, sub-tasks, worded dates', () => {
    const got = parse('todoist', 'Home Renovation [2301].csv');
    expect(view(got.tasks)).toEqual([
      { title: 'Order paint', list: 'Home Renovation', due: '2026-12-24', priority: 'high', tags: 'errands | home', notes: 'Two tins, matte\n\nAsk for "eggshell" finish' },
      { title: 'Pick the colour', parent: 'Order paint', list: 'Home Renovation' },
      // Imported on Wednesday 23 December 2026.
      { title: 'Water plants', list: 'Home Renovation', due: '2026-12-28', repeat: { pattern: 'weekly', interval: 1, weekDays: [1] } },
      { title: 'Fit the sink', list: 'Home Renovation / Kitchen', due: '2027-01-05', time: '14:30', priority: 'medium' },
      { title: 'Email bob@example.com', list: 'Home Renovation / Kitchen', due: '2027-02-01', priority: 'low' },
    ]);
    expect(got.warnings).toEqual(['Todoist does not export when a repeating task is next due: dates were counted from today (1)']);
  });

  it('TickTick: preamble, folders, tags, checklist items, time zones, completed sub-task, Inbox', () => {
    const got = parse('ticktick', 'TickTick-backup-2026-12-20.csv');
    expect(view(got.tasks)).toEqual([
      // 23:00 UTC on the 9th is midnight on the 10th in Amsterdam
      { title: 'Buy milk', list: 'Personal / Errands', due: '2027-01-10', priority: 'high', tags: 'food | weekly', notes: 'Semi-skimmed' },
      { title: 'Pack bag', list: 'Personal / Errands', priority: 'medium' },
      { title: 'Passport', parent: 'Pack bag', list: 'Personal / Errands', completed: true },
      { title: 'Charger', parent: 'Pack bag', list: 'Personal / Errands' },
      { title: 'Ship report', list: 'Work', due: '2027-01-12', time: '09:00', priority: 'low', repeat: { pattern: 'weekly', interval: 1 } },
      { title: 'Draft outline', parent: 'Ship report', list: 'Work', completed: true },
      { title: 'Call mum' },
    ]);
    expect(got.tasks[5].completedAt).toBe('2026-12-05T10:30:00.000Z');
    expect(got.tasks[0].createdAt).toBe('2026-12-01T09:00:00.000Z');
  });

  it('Microsoft To Do (Outlook CSV in Windows-1252): categories, month/day dates, completed', () => {
    const got = parse('mstodo', 'Shopping.CSV');
    expect(view(got.tasks)).toEqual([
      { title: 'Café supplies', list: 'Shopping', due: '2027-01-31', priority: 'high', tags: 'Red category | Errands', notes: 'Beans\r\nand filters' },
      { title: 'Renew passport', list: 'Shopping', due: '2027-02-01', completed: true },
      { title: 'Sort photos', list: 'Shopping', priority: 'low' },
    ]);
    expect(got.tasks[1].completedAt!.slice(0, 10)).toBe('2026-12-15');
    expect(got.warnings).toEqual([]);
  });

  it('generic CSV: semicolons, day.month dates, parent by id, unreadable date kept', () => {
    const got = parse('csv', 'generic.csv');
    expect(view(got.tasks)).toEqual([
      { title: 'Plan trip', list: 'Travel', due: '2027-02-03', time: '09:15', priority: 'high', tags: 'holiday | family', notes: 'Book early' },
      { title: 'Book flights', parent: 'Plan trip', list: 'Travel', priority: 'medium', completed: true },
      { title: 'Read book', notes: 'Due: someday' },
    ]);
  });

  it('says which dates were a guess', () => {
    const got = parseText('csv', 'title,due\nA,01/02/2027\n');
    expect(got.tasks[0].dueDate).toBe('2027-01-02');
    expect(got.warnings).toEqual(['Dates such as 01/02 were read as month/day: check them below']);
  });

  it.each([
    ['todoist', 'title\nA\n', 'This is not a Todoist CSV'],
    ['ticktick', 'title\nA\n', 'This is not a TickTick backup'],
    ['mstodo', 'title\nA\n', 'This is not an Outlook tasks CSV'],
    ['csv', 'foo,bar\n1,2\n', 'including "title"'],
    ['csv', 'title\n"never closed\n', 'never closed'],
  ] as const)('%s rejects a file that is not its own', (source, text, message) => {
    expect(() => parseText(source, text)).toThrow(message);
  });

  it('caps what an untrusted file can do', () => {
    expect(() => decodeImportFile(new Uint8Array(5 * 1024 * 1024 + 1))).toThrow('too large');
    expect(() => decodeImportFile(new Uint8Array([0x50, 0x4b, 3, 4]))).toThrow('zip');
    expect(() => parseText('csv', `title\n${'a\n'.repeat(20_001)}`)).toThrow('more than 20000 rows');
    expect(() => planImport('csv', [parseText('csv', `title\n${'a\n'.repeat(5_001)}`)], EMPTY, '', NOW)).toThrow('at most 5000');

    const long = parseText('csv', `title,notes,tags\n${'t'.repeat(900)},"${'x\n'.repeat(900)}",${'g'.repeat(90)}\n`);
    const { backup } = planImport('csv', [long], EMPTY, '', NOW);
    expect(String(backup.tasks[0].title)).toHaveLength(500);
    expect(String(backup.tags[0].name)).toHaveLength(50);
    expect((backup.tasks[0].notes as { root: { children: unknown[] } }).root.children).toHaveLength(500);
  });

  it('flattens parent loops and very deep nesting without losing a task', () => {
    const loop = planImport('csv', [parseText('csv', 'id,title,parent\n1,A,2\n2,B,1\n')], EMPTY, '', NOW);
    expect(loop.counts.tasks).toBe(2);
    expect(loop.backup.tasks.filter((t) => t.parentTaskId === null)).toHaveLength(1);
    const chain = Array.from({ length: 30 }, (_, i) => `${i},T${i},${i ? i - 1 : ''}`).reverse().join('\n');
    expect(planImport('csv', [parseText('csv', `id,title,parent\n${chain}\n`)], EMPTY, '', NOW).counts.tasks).toBe(30);
  });
});

describe('planImport', () => {
  const plan = (existing: Existing = EMPTY, owner = '') =>
    planImport('ticktick', [parse('ticktick', 'TickTick-backup-2026-12-20.csv')], existing, owner, NOW);

  it('builds nested lists, tags and subtask links', () => {
    const { backup, counts } = plan();
    expect(counts).toEqual({ tasks: 7, subtasks: 3, completed: 2, repeating: 1, alreadyImported: 0, lists: 3, tags: 2 });
    const byName = new Map(backup.categories.map((c) => [c.name, c]));
    expect(byName.get('Errands')!.parentId).toBe(byName.get('Personal')!.id);
    const milk = backup.tasks.find((t) => t.title === 'Buy milk')!;
    expect(milk.categoryId).toBe(byName.get('Errands')!.id);
    expect(extractPlainText(milk.notes)).toBe('Semi-skimmed');
    const bag = backup.tasks.find((t) => t.title === 'Pack bag')!;
    expect(backup.tasks.find((t) => t.title === 'Passport')!.parentTaskId).toBe(bag.id);
  });

  it('recognises every task the second time, even after its due date and status changed', () => {
    const first = plan();
    const existing: Existing = { tasks: first.backup.tasks, categories: first.backup.categories, tags: first.backup.tags };
    expect(plan(existing).counts).toEqual({ tasks: 0, subtasks: 0, completed: 0, repeating: 0, alreadyImported: 7, lists: 0, tags: 0 });

    const moved = fixture('TickTick-backup-2026-12-20.csv').replaceAll('2027-01-12T14', '2027-03-01T14');
    const again = planImport('ticktick', [parseText('ticktick', moved)], existing, '', NOW);
    expect(again.counts.tasks).toBe(0);
  });

  it('keeps identical rows as separate tasks, and adds only the extra one later', () => {
    const two = planImport('csv', [parseText('csv', 'title\nStretch\nStretch\n')], EMPTY, '', NOW);
    expect(two.counts.tasks).toBe(2);
    const three = planImport('csv', [parseText('csv', 'title\nStretch\nStretch\nStretch\n')],
      { ...EMPTY, tasks: two.backup.tasks }, '', NOW);
    expect(three.counts).toMatchObject({ tasks: 1, alreadyImported: 2 });
  });

  it('reuses a list and tag that already have the name, and sorts after existing tasks', () => {
    const got = planImport('csv', [parseText('csv', 'title,list,tags\nA,work,URGENT\n')], {
      tasks: [{ id: 'old', sortOrder: 5000 }],
      categories: [{ id: 'cat-work', name: 'Work', parentId: null }],
      tags: [{ id: 'tag-urgent', name: 'urgent' }],
    }, '', NOW);
    expect(got.counts).toMatchObject({ tasks: 1, lists: 0, tags: 0 });
    expect(got.backup.tasks[0]).toMatchObject({ categoryId: 'cat-work', tagIds: ['tag-urgent'], sortOrder: 6000 });
  });

  it('gives two server accounts different ids for the same file', () => {
    const a = new Set(plan(EMPTY, 'user-a').backup.tasks.map((t) => t.id));
    expect(plan(EMPTY, 'user-b').backup.tasks.filter((t) => a.has(t.id))).toEqual([]);
  });
});
