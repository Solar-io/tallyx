/**
 * One parser per source app, all producing the same plain task list. The formats, and how sure
 * we are of each, are in docs/IMPORTING.md. Pure: no browser or database APIs.
 */
import { detectDelimiter, ImportError, parseCsv, readRows, type Row } from './csv';
import { detectDayFirst, inZone, parseDate, parseInstant } from './dates';
import { repeatFromRRule, repeatFromWords } from './repeat';
import { splitNames, unguardCell } from '@/lib/backup/spreadsheet';
import { recurrenceSchema } from '@/lib/validators/task';
import type { RecurrencePattern } from '@/types';

export type SourceId = 'todoist' | 'ticktick' | 'mstodo' | 'csv';
export type Priority = 'high' | 'medium' | 'low' | 'none';

export interface ImportedTask {
  /** Unique within one parsed file; `parentKey` points at it. */
  key: string;
  parentKey: string | null;
  /** List path, outermost first (Todoist project/section, TickTick folder/list). Empty: no list. */
  list: string[];
  title: string;
  notes: string;
  dueDate: string | null;
  dueTime: string | null;
  /** Set only on open tasks. */
  recurrence: RecurrencePattern | null;
  /** ISO instant; set only on open tasks. */
  reminderAt: string | null;
  /** Minutes. */
  duration: number | null;
  priority: Priority;
  tags: string[];
  completed: boolean;
  completedAt: string | null;
  createdAt: string | null;
  /** The source's own id, only when it stays the same from one export to the next. */
  sourceId: string;
  /** Only from Tallyx's own CSV, which carries what other apps do not. */
  important?: boolean;
  archived?: boolean;
  difficulty?: 'easy' | 'medium' | 'hard' | null;
  /** The id the task had in Tallyx: one that is still here is not added again. */
  tallyxId?: string;
}

export interface ParsedImport {
  tasks: ImportedTask[];
  warnings: string[];
}

export interface ImportSource {
  id: SourceId;
  name: string;
  /** How to get the file out of that app. */
  howTo: string;
  parse(text: string, fileName: string, now: Date): ParsedImport;
}

/** Collects "N tasks had X" messages, one line per kind. */
function warnings() {
  const counts = new Map<string, number>();
  return {
    add: (message: string) => counts.set(message, (counts.get(message) ?? 0) + 1),
    list: () => [...counts].map(([message, n]) => `${message} (${n})`),
  };
}

const guessedOrder = (dayFirst: boolean) =>
  `Dates such as 01/02 were read as ${dayFirst ? 'day/month' : 'month/day'}: check them below`;

function blank(key: string, title: string): ImportedTask {
  return {
    key, parentKey: null, list: [], title, notes: '', dueDate: null, dueTime: null, recurrence: null,
    reminderAt: null,
    duration: null, priority: 'none',
    tags: [], completed: false, completedAt: null, createdAt: null, sourceId: '',
  };
}

const join = (...parts: string[]) => parts.filter(Boolean).join('\n\n');
const splitTags = (value: string, separator: RegExp) =>
  value.split(separator).map((t) => t.trim().replace(/^#/, '')).filter(Boolean);

/** Find the header row holding all of `required` (some apps write a preamble first). */
function findHeader(rows: string[][], required: string[]): number {
  return rows.slice(0, 30).findIndex((r) => {
    const names = new Set(r.map((c) => c.trim().toLowerCase()));
    return required.every((n) => names.has(n.toLowerCase()));
  });
}

/** A list name from the file name, for files that hold one list each. */
function listFromFileName(fileName: string): string[] {
  const name = fileName
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/\s*(\[\w+\]|\(\d+\))\s*$/, '')
    .replace(/_/g, ' ')
    .trim();
  return !name || /^(inbox|tasks?|export(ed)?|todo|to ?do|backup)$/i.test(name) ? [] : [name];
}

/** Noon local: a completion day with no time must not slide into the day before or after. */
const completedOn = (day: string) => new Date(`${day}T12:00:00`).toISOString();

const TODOIST_PRIORITY: Record<string, Priority> = { '1': 'high', '2': 'medium', '3': 'low' };

function parseTodoist(text: string, fileName: string, now: Date): ParsedImport {
  const rows = parseCsv(text);
  const header = findHeader(rows, ['TYPE', 'CONTENT']);
  if (header < 0) throw new ImportError('This is not a Todoist CSV: it has no TYPE and CONTENT columns.');
  const body = readRows(rows, header);
  const project = listFromFileName(fileName);
  const { dayFirst } = detectDayFirst(body.map((r) => r('DATE')));
  const warn = warnings();
  const tasks: ImportedTask[] = [];
  let section = '';
  let stack: ImportedTask[] = []; // the latest task at each indent level
  body.forEach((row, i) => {
    const type = row('TYPE').toLowerCase();
    const content = row('CONTENT');
    if (type === 'section') {
      section = content;
      stack = [];
    } else if (type === 'note') {
      const above = tasks[tasks.length - 1];
      if (above) above.notes = join(above.notes, content);
    } else if (type === 'task' && content) {
      const tags: string[] = [];
      const title = content
        .replace(/(^|\s)@([^\s@]+)/g, (_all, space: string, tag: string) => { tags.push(tag); return space; })
        .replace(/\s+/g, ' ')
        .trim();
      const task = blank(`r${i}`, title || content);
      task.tags = title ? tags : [];
      task.list = section ? [...project, section] : project;
      task.priority = TODOIST_PRIORITY[row('PRIORITY')] ?? 'none';
      task.notes = row('DESCRIPTION');
      const dateText = row('DATE');
      const deadlineText = row('DEADLINE');
      const options = { dayFirst, defaultYear: now.getFullYear() };
      const date = dateText ? parseDate(dateText, options) : null;
      const deadline = deadlineText ? parseDate(deadlineText, options) : null;
      const lang = row('DATE_LANG').toLowerCase();
      const repeat = dateText && !date && (!lang || lang === 'en') ? repeatFromWords(dateText, now) : null;
      if (repeat) {
        warn.add('Todoist does not export when a repeating task is next due: dates were counted from today');
      } else if (dateText && !date) {
        task.notes = join(task.notes, `Date in Todoist: ${dateText}`);
        warn.add('Repeating or worded dates were kept in the notes');
      }
      task.recurrence = repeat?.recurrence ?? null;
      task.dueDate = repeat?.dueDate ?? date?.day ?? deadline?.day ?? null;
      task.dueTime = repeat ? repeat.dueTime : (date ?? deadline)?.time ?? null;
      const minutes = Number(row('DURATION'));
      if (row('DURATION_UNIT').toLowerCase() === 'minute' && Number.isInteger(minutes) && minutes > 0) task.duration = minutes;
      if (deadlineText && (date || repeat || !deadline)) task.notes = join(task.notes, `Deadline: ${deadlineText}`);
      const indent = Math.min(Math.max(Number.parseInt(row('INDENT'), 10) || 1, 1), stack.length + 1);
      task.parentKey = indent > 1 ? stack[indent - 2].key : null;
      stack = [...stack.slice(0, indent - 1), task];
      tasks.push(task);
    }
  });
  return { tasks, warnings: warn.list() };
}

const TICKTICK_PRIORITY: Record<string, Priority> = { '5': 'high', '3': 'medium', '1': 'low' };

/** `-PT30M`, `P0DT9H0M0S`: minutes from the task's date. Null when it is not such an offset. */
function triggerMinutes(trigger: string): number | null {
  const m = /^(?:TRIGGER:)?([+-])?P(?=T?\d)(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(trigger);
  if (!m) return null;
  const [weeks, days, hours, minutes, seconds] = m.slice(2).map((n) => Number(n ?? 0));
  const total = (weeks * 7 + days) * 1440 + hours * 60 + minutes + Math.round(seconds / 60);
  return m[1] === '-' ? -total : total;
}

/**
 * TickTick's `Reminder` column: one offset per line, counted from the start date, which for an
 * all-day task is that day's midnight. Counted on the clock in the task's zone and kept as that
 * clock time here, as the due time is. Tallyx holds one reminder: the first still to come, else
 * the first of all (a repeating task hands it on to the next one).
 */
function tickTickReminder(offsets: number[], anchor: number, zone: string, now: Date): string | null {
  const from = inZone(anchor, zone);
  const [y, m, d] = from.day.split('-').map(Number);
  const [hour, minute] = from.time.split(':').map(Number);
  const times = offsets
    .map((offset) => new Date(y, m - 1, d, hour, minute + offset))
    .filter((at) => !Number.isNaN(at.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());
  return (times.find((at) => at > now) ?? times[0])?.toISOString() ?? null;
}

/** Checklist items in `Content` start with ▫ (open) or ▪ (done). */
function splitChecklist(content: string) {
  const items: Array<{ title: string; done: boolean }> = [];
  const rest: string[] = [];
  for (const line of content.split(/\r\n|\r|\n|(?=[▫▪])/)) {
    const mark = line.trim()[0];
    if (mark === '▫' || mark === '▪') {
      const title = line.trim().slice(1).trim();
      if (title) items.push({ title, done: mark === '▪' });
    } else rest.push(line);
  }
  return { items, description: rest.join('\n').trim() };
}

function parseTickTick(text: string, _fileName: string, now: Date): ParsedImport {
  const rows = parseCsv(text);
  const header = findHeader(rows, ['List Name', 'Title', 'Status']);
  if (header < 0) {
    throw new ImportError('This is not a TickTick backup: it has no "List Name", "Title" and "Status" columns. If TickTick is in another language, switch it to English and generate the backup again.');
  }
  const warn = warnings();
  const tasks: ImportedTask[] = [];
  const keyById = new Map<string, string>();
  const parentIds = new Map<string, string>(); // task key -> TickTick parentId
  readRows(rows, header).forEach((row, i) => {
    const content = row('Content');
    const { items, description } = row('Is Check list').toUpperCase() === 'Y'
      ? splitChecklist(content)
      : { items: [], description: content };
    const title = row('Title');
    if (!title && !description && items.length === 0) return;
    const task = blank(`r${i}`, title || description.split('\n')[0] || 'Untitled task');
    const folder = row('Folder Name');
    const list = row('List Name');
    task.list = !folder && list.toLowerCase() === 'inbox' ? [] : [folder, list].filter(Boolean);
    task.notes = description;
    task.tags = splitTags(row('Tags'), /,/);
    task.priority = TICKTICK_PRIORITY[row('Priority')] ?? 'none';
    // Status 0 is open; 1 completed and 2 archived are done, as is -1 "won't do".
    task.completed = !['', '0'].includes(row('Status'));
    const done = parseInstant(row('Completed Time'));
    if (task.completed && done !== null) task.completedAt = new Date(done).toISOString();
    const created = parseInstant(row('Created Time'));
    if (created !== null) task.createdAt = new Date(created).toISOString();

    const start = parseInstant(row('Start Date'));
    const due = parseInstant(row('Due Date'));
    const when = due ?? start;
    if (when !== null) {
      const zone = row('Timezone');
      if (row('Is All Day').toLowerCase() === 'true') {
        // All-day is local midnight; a task spanning days ends at the midnight after its last day.
        task.dueDate = inZone(start !== null && when > start ? when - 1 : when, zone).day;
      } else {
        const at = inZone(when, zone);
        task.dueDate = at.day;
        task.dueTime = at.time;
      }
    }
    const reminders = row('Reminder').split(/[\s,]+/).filter(Boolean);
    const anchor = start ?? due;
    if (!task.completed && reminders.length && anchor !== null) {
      const offsets = reminders.map(triggerMinutes);
      if (offsets.includes(null)) warn.add('Reminders that could not be read were left out');
      task.reminderAt = tickTickReminder(offsets.filter((n) => n !== null), anchor, row('Timezone'), now);
      if (offsets.filter((n) => n !== null).length > 1) warn.add('Tallyx keeps one reminder per task; extra reminders were left out');
    }
    const rule = row('Repeat');
    if (rule) {
      const repeat = task.completed ? null : repeatFromRRule(rule, task.dueDate, now);
      if (repeat) {
        task.recurrence = repeat.recurrence;
        task.dueDate = repeat.dueDate;
      } else {
        task.notes = join(task.notes, `Repeats in TickTick: ${rule}`);
        if (!task.completed) warn.add('Repeat rules Tallyx cannot express were kept in the notes; set the repeat again in Tallyx');
      }
    }
    const id = row('taskId');
    if (id) keyById.set(id, task.key);
    const parent = row('parentId');
    if (parent) parentIds.set(task.key, parent);
    tasks.push(task);
    items.forEach((item, n) => {
      tasks.push({ ...blank(`${task.key}c${n}`, item.title), parentKey: task.key, list: task.list, completed: item.done });
    });
  });
  for (const task of tasks) {
    const parent = parentIds.get(task.key);
    if (parent) task.parentKey = keyById.get(parent) ?? null;
  }
  return { tasks, warnings: warn.list() };
}

function parseOutlookTasks(text: string, fileName: string): ParsedImport {
  const rows = parseCsv(text);
  const header = findHeader(rows, ['Subject', 'Due Date']);
  if (header < 0) {
    throw new ImportError('This is not an Outlook tasks CSV: it has no "Subject" and "Due Date" columns. Export from Outlook set to English.');
  }
  const body = readRows(rows, header);
  const { dayFirst, ambiguous } = detectDayFirst(body.flatMap((r) => [r('Due Date'), r('Start Date'), r('Date Completed')]));
  const warn = warnings();
  const list = listFromFileName(fileName);
  const tasks: ImportedTask[] = [];
  body.forEach((row, i) => {
    const title = row('Subject');
    if (!title) return;
    const task = blank(`r${i}`, title);
    task.list = list;
    task.notes = row('Notes');
    task.tags = splitTags(row('Categories'), /;/);
    const priority = row('Priority').toLowerCase(); // "Normal" is Outlook's default
    task.priority = priority === 'high' ? 'high' : priority === 'low' ? 'low' : 'none';
    const dueText = row('Due Date');
    const due = dueText ? parseDate(dueText, { dayFirst }) : null;
    if (dueText && !due && !/^(none|0\/0\/00)$/i.test(dueText)) warn.add('Due dates that could not be read were left empty');
    task.dueDate = due?.day ?? null;
    const doneDay = parseDate(row('Date Completed'), { dayFirst });
    task.completed = row('Status').toLowerCase() === 'completed' || /^(1|100%|1\.0+)$/.test(row('% Complete')) || doneDay !== null;
    if (task.completed && doneDay) task.completedAt = completedOn(doneDay.day);
    tasks.push(task);
  });
  const messages = warn.list();
  if (ambiguous) messages.push(guessedOrder(dayFirst));
  return { tasks, warnings: messages };
}

const GENERIC_PRIORITY: Record<string, Priority> = {
  high: 'high', '1': 'high', p1: 'high', medium: 'medium', '2': 'medium', p2: 'medium', low: 'low', '3': 'low', p3: 'low',
};
const YES = /^(true|yes|y|1|x|done|complete|completed|✓|✔)$/i;

export const GENERIC_HEADERS = 'title, list, due date, due time, priority, notes, tags, parent, completed, id';
const TITLE_COLUMNS = ['title', 'task', 'name', 'subject', 'content'];

/** "2026-12-25 09:30", local time, as Tallyx's CSV writes an instant. A spreadsheet may drop the time. */
function localInstant(text: string, dayFirst: boolean): string | null {
  if (!text) return null;
  const at = parseDate(text, { dayFirst });
  if (!at) return null;
  return new Date(`${at.day}T${at.time ?? '12:00'}:00`).toISOString();
}

/** What Tallyx's own CSV says beyond the columns any CSV may have. */
function readTallyxColumns(task: ImportedTask, row: Row, dayFirst: boolean, warn: ReturnType<typeof warnings>): void {
  task.tallyxId = row('id');
  task.list = splitNames(row('list'), '/');
  task.tags = splitNames(row('tags'), ';');
  task.important = YES.test(row('important'));
  task.archived = YES.test(row('archived'));
  const difficulty = row('difficulty').toLowerCase();
  task.difficulty = difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard' ? difficulty : null;
  const minutes = Number(row('duration (minutes)'));
  task.duration = Number.isInteger(minutes) && minutes > 0 ? minutes : null;
  task.createdAt = localInstant(row('created'), dayFirst);
  if (task.completed) task.completedAt = localInstant(row('completed on'), dayFirst);
  task.reminderAt = localInstant(row('reminder'), dayFirst);
  const rule = row('repeat rule');
  if (rule && !task.completed) {
    let parsed: unknown = null;
    try { parsed = JSON.parse(rule); } catch { /* edited by hand */ }
    const repeat = recurrenceSchema.safeParse(parsed);
    if (repeat.success) task.recurrence = repeat.data;
    else warn.add('Repeat rules that could not be read were left out');
  }
}

function parseGeneric(text: string): ParsedImport {
  const rows = parseCsv(text, detectDelimiter(text));
  const header = rows[0]?.map((c) => c.trim().toLowerCase()) ?? [];
  if (!TITLE_COLUMNS.some((t) => header.includes(t))) {
    throw new ImportError(`The first row must name the columns, including "title". Columns understood: ${GENERIC_HEADERS}.`);
  }
  // Tallyx's own export: its cells are guarded against spreadsheet formulas, and hold more.
  const ours = ['id', 'parent id', 'repeat rule'].every((c) => header.includes(c));
  const body = readRows(ours ? rows.map((cells) => cells.map(unguardCell)) : rows, 0);
  const { dayFirst, ambiguous } = detectDayFirst(body.map((r) => r('due date', 'due', 'date')));
  const warn = warnings();
  const tasks: ImportedTask[] = [];
  const keyByRef = new Map<string, string>(); // a row's id, else its title
  const parents = new Map<string, string>(); // task key -> what its parent column says
  body.forEach((row: Row, i) => {
    const title = row(...TITLE_COLUMNS);
    if (!title) return;
    const task = blank(`r${i}`, title);
    task.list = [row('list', 'project', 'category', 'folder')].filter(Boolean);
    task.notes = row('notes', 'note', 'description');
    task.tags = splitTags(row('tags', 'tag', 'labels'), /[,;]/);
    task.priority = GENERIC_PRIORITY[row('priority').toLowerCase()] ?? 'none';
    const dueText = row('due date', 'due', 'date');
    const due = dueText ? parseDate(dueText, { dayFirst }) : null;
    if (dueText && !due) {
      task.notes = join(task.notes, `Due: ${dueText}`);
      warn.add('Dates that could not be read were kept in the notes');
    }
    task.dueDate = due?.day ?? null;
    const time = /^(\d{1,2}):(\d{2})$/.exec(row('due time', 'time'));
    task.dueTime = due?.time
      ?? (due && time && +time[1] < 24 && +time[2] < 60 ? `${time[1].padStart(2, '0')}:${time[2]}` : null);
    task.completed = YES.test(row('completed', 'done', 'status'));
    task.sourceId = row('id');
    if (ours) readTallyxColumns(task, row, dayFirst, warn);
    if (task.sourceId) keyByRef.set(`id:${task.sourceId}`, task.key);
    if (!keyByRef.has(`title:${title}`)) keyByRef.set(`title:${title}`, task.key);
    // Titles repeat; ids do not.
    const parent = ours ? row('parent id') : row('parent', 'parent task', 'parent id');
    if (parent) parents.set(task.key, parent);
    tasks.push(task);
  });
  for (const task of tasks) {
    const parent = parents.get(task.key);
    if (parent) task.parentKey = keyByRef.get(`id:${parent}`) ?? keyByRef.get(`title:${parent}`) ?? null;
  }
  const messages = warn.list();
  if (ambiguous) messages.push(guessedOrder(dayFirst));
  return { tasks, warnings: messages };
}

export const IMPORT_SOURCES: ImportSource[] = [
  {
    id: 'todoist',
    name: 'Todoist',
    howTo: 'In Todoist, open a project and choose Export as CSV from its menu (or Settings > Backups and download one). Choose the backup .zip itself, or one or more CSV files: each file becomes a list named after it. Todoist leaves completed tasks out.',
    parse: parseTodoist,
  },
  {
    id: 'ticktick',
    name: 'TickTick',
    howTo: 'On ticktick.com, with the language set to English, open Settings > Backup > Generate Backup and choose the downloaded CSV.',
    parse: parseTickTick,
  },
  {
    id: 'mstodo',
    name: 'Microsoft To Do',
    howTo: 'Microsoft To Do cannot save a file itself, but it shares its tasks with Outlook. In classic Outlook for Windows choose File > Open & Export > Import/Export > Export to a file > Comma Separated Values, pick a task folder, then choose that CSV here. Each file becomes a list named after the file. Outlook leaves out the steps inside a task.',
    parse: parseOutlookTasks,
  },
  {
    id: 'csv',
    name: 'Other (CSV)',
    howTo: `Any CSV whose first row names the columns. Only "title" is required. Understood: ${GENERIC_HEADERS}.`,
    parse: parseGeneric,
  },
];
