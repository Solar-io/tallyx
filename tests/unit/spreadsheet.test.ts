/** The CSV for other apps: everything is in it, no cell runs as a formula, and Tallyx reads it back. */
import { describe, expect, it } from 'vitest';
import { buildTaskCsv, guardCell, unguardCell } from '@/lib/backup/spreadsheet';
import type { BackupRows } from '@/lib/backup/snapshot';
import { parseCsv } from '@/lib/import/csv';
import { planImport, type Existing } from '@/lib/import/plan';
import { IMPORT_SOURCES } from '@/lib/import/sources';
import { buildLexicalStateFromText, extractPlainText } from '@/lib/notes';

const NOW = new Date('2026-12-25T12:00:00');
const CREATED = new Date(2026, 11, 1, 9, 30).toISOString();

const task = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, title, categoryId: null, parentTaskId: null, notes: null, dueDate: null, dueTime: null, reminderAt: null,
  recurrence: null, priority: 'none', difficulty: null, duration: null, isImportant: false, isCompleted: false,
  completedAt: null, isArchived: false, sortOrder: 0, createdAt: CREATED, tagIds: [] as string[], ...extra,
});

const rows: BackupRows = {
  categories: [
    { id: 'home', name: 'Home', parentId: null, sortOrder: 1 },
    { id: 'garden', name: 'Garden / yard', parentId: 'home', sortOrder: 2 },
    { id: 'empty', name: 'Nothing yet', parentId: null, sortOrder: 3 },
  ],
  tags: [{ id: 'g1', name: 'phone; mobile' }, { id: 'g2', name: 'weekend' }, { id: 'g3', name: 'unused' }],
  tasks: [
    task('a', '=HYPERLINK("http://x","click")', {
      sortOrder: 1, categoryId: 'garden', dueDate: '2027-01-02', dueTime: '15:05', priority: 'high',
      notes: buildLexicalStateFromText('first, "quoted"\nsecond café'), tagIds: ['g1', 'g2'], isImportant: true,
      difficulty: 'hard', duration: 30, reminderAt: new Date(2027, 0, 2, 14, 0).toISOString(),
      recurrence: { pattern: 'weekly', interval: 2, weekDays: [1, 5] },
    }),
    task('b', 'Buy seeds', { sortOrder: 2, parentTaskId: 'a', isCompleted: true, completedAt: new Date(2026, 11, 20, 8, 0).toISOString() }),
    task('c', '-5 degrees', { sortOrder: 3, isArchived: true, notes: buildLexicalStateFromText('@home') }),
  ],
};

const cells = (csv: string) => {
  const [header, ...body] = parseCsv(csv);
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
};
const read = (csv: string) => IMPORT_SOURCES.find((s) => s.id === 'csv')!.parse(csv, 'tallyx-tasks.csv', NOW);
const NOTHING: Existing = { tasks: [], categories: [], tags: [] };

describe('the spreadsheet export', () => {
  const csv = buildTaskCsv(rows);

  it('starts with a byte-order mark and names its columns', () => {
    expect(csv.startsWith('\uFEFFTitle,List,Due date,Due time,Priority,Notes,Tags,Completed,')).toBe(true);
  });

  it('has a row for every task, and for a list and a tag that hold none', () => {
    const out = cells(csv);
    expect(out).toHaveLength(5);
    expect(out[0]).toMatchObject({
      Title: '\'=HYPERLINK("http://x","click")', List: 'Home / Garden \\/ yard', 'Due date': '2027-01-02',
      'Due time': '15:05', Priority: 'high', Notes: 'first, "quoted"\nsecond café', Tags: 'phone\\; mobile; weekend',
      Completed: 'no', Important: 'yes', Difficulty: 'hard', 'Duration (minutes)': '30', Reminder: '2027-01-02 14:00',
      Repeat: 'Every 2 weeks on Mon, Fri', Created: '2026-12-01 09:30',
    });
    expect(out[1]).toMatchObject({ Title: 'Buy seeds', Completed: 'yes', 'Completed on': '2026-12-20 08:00', Parent: '\'=HYPERLINK("http://x","click")', 'Parent ID': 'a' });
    expect(out[2]).toMatchObject({ Title: "'-5 degrees", Archived: 'yes', Notes: "'@home" });
    expect(out[3]).toMatchObject({ Title: '', List: 'Nothing yet' });
    expect(out[4]).toMatchObject({ Title: '', Tags: 'unused' });
  });

  it('no cell starts like a formula', () => {
    for (const row of parseCsv(csv)) for (const cell of row) expect(cell).not.toMatch(/^\s*[=+\-@]/);
  });

  it.each(['=1+1', '+1', '-1', '@x', '\t=1', '  =1', "'=already", "''-two", "it's", "'quoted'", 'plain'])(
    'guarding %j can be undone exactly', (value) => {
      expect(unguardCell(guardCell(value))).toBe(value);
    });

  it('imports into an empty library with everything it said', () => {
    const plan = planImport('csv', [read(csv)], NOTHING, '', NOW);
    const [parent, child, archived] = plan.backup.tasks as Array<Record<string, unknown>>;
    expect(plan.counts).toMatchObject({ tasks: 3, subtasks: 1, lists: 2, tags: 2 });
    expect(plan.backup.categories.map((c) => c.name)).toEqual(['Home', 'Garden / yard']);
    expect(plan.backup.tags.map((t) => t.name)).toEqual(['phone; mobile', 'weekend']);
    expect(parent).toMatchObject({
      title: '=HYPERLINK("http://x","click")', dueDate: '2027-01-02', dueTime: '15:05', priority: 'high',
      isImportant: true, difficulty: 'hard', duration: 30, reminderAt: new Date(2027, 0, 2, 14, 0).toISOString(),
      recurrence: { pattern: 'weekly', interval: 2, weekDays: [1, 5] }, createdAt: CREATED,
    });
    expect(extractPlainText(parent.notes)).toBe('first, "quoted"\nsecond café');
    expect(child).toMatchObject({ parentTaskId: parent.id, isCompleted: true, completedAt: new Date(2026, 11, 20, 8, 0).toISOString() });
    expect(archived).toMatchObject({ title: '-5 degrees', isArchived: true });
    expect(extractPlainText(archived.notes)).toBe('@home');
    expect(plan.warnings).toEqual([]);
  });

  it('adds nothing to the library it came from', () => {
    const plan = planImport('csv', [read(csv)], { tasks: rows.tasks, categories: rows.categories, tags: rows.tags }, '', NOW);
    expect(plan.counts).toMatchObject({ tasks: 0, alreadyImported: 3, lists: 0, tags: 0 });
  });

  it('a new subtask typed into the file hangs from the task that is still here', () => {
    const more = `${csv}Water them,,,,,,,no,,no,no,,,,,,,new,a,\r\n`;
    const plan = planImport('csv', [read(more)], { tasks: rows.tasks, categories: rows.categories, tags: rows.tags }, '', NOW);
    expect(plan.backup.tasks).toHaveLength(1);
    expect(plan.backup.tasks[0]).toMatchObject({ title: 'Water them', parentTaskId: 'a' });
  });

  it('leaves another app\'s apostrophes alone', () => {
    expect(read("title,notes\n'=x,'-y\n").tasks[0]).toMatchObject({ title: "'=x", notes: "'-y" });
  });
});
