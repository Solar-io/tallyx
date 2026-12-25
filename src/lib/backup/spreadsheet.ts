/**
 * The CSV for other apps: one row per task, readable in any spreadsheet, and readable again by
 * Settings > Import > Other (CSV) (src/lib/import/sources.ts). A list or tag with no task gets a
 * row of its own with an empty title, which the import skips. Pure: no browser or database APIs.
 */
import { format } from 'date-fns';
import { extractPlainText } from '@/lib/notes';
import { describeRecurrence } from '@/lib/recurrence';
import type { RecurrencePattern } from '@/types';
import type { BackupRows } from './snapshot';

export const TASK_CSV_COLUMNS = [
  'Title', 'List', 'Due date', 'Due time', 'Priority', 'Notes', 'Tags', 'Completed', 'Completed on',
  'Important', 'Archived', 'Difficulty', 'Duration (minutes)', 'Reminder', 'Repeat', 'Created',
  'Parent', 'ID', 'Parent ID', 'Repeat rule',
] as const;
type Column = (typeof TASK_CSV_COLUMNS)[number];

/**
 * A spreadsheet runs a cell that starts like a formula, even a quoted one, so those get a leading
 * apostrophe. A value that already looks guarded gets one more, so reading back is exact.
 */
const FORMULA = /^'*(?:\s*[=+\-@＝＋－＠]|[\t\r\n])/;
export const guardCell = (value: string) => (FORMULA.test(value) ? `'${value}` : value);
export const unguardCell = (value: string) => (value.startsWith("'") && FORMULA.test(value) ? value.slice(1) : value);

/** Several names in one cell: `separator` splits them, so one inside a name is escaped. */
export const joinNames = (names: string[], separator: '/' | ';') =>
  names.map((n) => n.replace(/\\/g, '\\\\').replaceAll(separator, `\\${separator}`)).join(separator === '/' ? ' / ' : '; ');

export function splitNames(cell: string, separator: '/' | ';'): string[] {
  const names = [''];
  for (let i = 0; i < cell.length; i++) {
    if (cell[i] === '\\' && (cell[i + 1] === '\\' || cell[i + 1] === separator)) names[names.length - 1] += cell[++i];
    // A list path is split only at " / ", so "and/or" typed into the cell stays one name.
    else if (cell[i] === separator && (separator === ';' || (cell[i - 1] === ' ' && cell[i + 1] === ' '))) names.push('');
    else names[names.length - 1] += cell[i];
  }
  return names.map((n) => n.trim()).filter(Boolean);
}

const quote = (value: string) => (/[",\r\n\t;]|^ | $/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** An instant as this device's clock reads it: a spreadsheet takes it for a date. */
function when(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : format(date, 'yyyy-MM-dd HH:mm');
}

export function buildTaskCsv(rows: BackupRows): string {
  const categories = new Map(rows.categories.map((c) => [c.id, c]));
  const tagNames = new Map(rows.tags.map((t) => [t.id, text(t.name)]));
  const tasks = new Map(rows.tasks.map((t) => [t.id, t]));

  const listPath = (id: unknown): string => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (let c = categories.get(text(id)); c && !seen.has(c.id); c = categories.get(text(c.parentId))) {
      seen.add(c.id);
      names.unshift(text(c.name));
    }
    return joinNames(names, '/');
  };

  const order = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || String(a.id).localeCompare(String(b.id));

  const usedLists = new Set<string>();
  const usedTags = new Set<string>();
  const out: Array<Partial<Record<Column, string>>> = [...rows.tasks].sort(order).map((t) => {
    const tagIds = ((t.tagIds as string[] | undefined) ?? []).filter((id) => tagNames.has(id));
    tagIds.forEach((id) => usedTags.add(id));
    // A list counts as written when its path is: its parents are in that path.
    for (let c = categories.get(text(t.categoryId)); c && !usedLists.has(c.id); c = categories.get(text(c.parentId))) usedLists.add(c.id);
    const recurrence = (t.recurrence || null) as RecurrencePattern | null;
    return {
      Title: text(t.title),
      List: listPath(t.categoryId),
      'Due date': text(t.dueDate).slice(0, 10),
      'Due time': text(t.dueTime),
      Priority: t.priority === 'none' ? '' : text(t.priority),
      Notes: extractPlainText(t.notes),
      Tags: joinNames(tagIds.map((id) => tagNames.get(id)!), ';'),
      Completed: t.isCompleted ? 'yes' : 'no',
      'Completed on': t.isCompleted ? when(t.completedAt) : '',
      Important: t.isImportant ? 'yes' : 'no',
      Archived: t.isArchived ? 'yes' : 'no',
      Difficulty: text(t.difficulty),
      'Duration (minutes)': t.duration ? String(t.duration) : '',
      Reminder: when(t.reminderAt),
      Repeat: recurrence ? describeRecurrence(recurrence) : '',
      Created: when(t.createdAt),
      Parent: text(tasks.get(text(t.parentTaskId))?.title),
      ID: t.id,
      'Parent ID': text(t.parentTaskId),
      'Repeat rule': recurrence ? JSON.stringify(recurrence) : '',
    };
  });

  for (const c of [...rows.categories].sort(order)) if (!usedLists.has(c.id)) out.push({ List: listPath(c.id) });
  for (const t of rows.tags) if (!usedTags.has(t.id)) out.push({ Tags: joinNames([text(t.name)], ';') });

  const lines = [TASK_CSV_COLUMNS.join(',')];
  for (const row of out) lines.push(TASK_CSV_COLUMNS.map((column) => quote(guardCell(row[column] ?? ''))).join(','));
  // The byte-order mark is how Excel knows the file is UTF-8.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export const taskCsvName = (now: Date) => `tallyx-tasks-${format(now, 'yyyy-MM-dd')}.csv`;
