/**
 * Turns parsed tasks into a backup-shaped set of NEW rows, which the existing restore paths
 * write (device: `restoreBackupLocal`, server: POST /api/restore/json). Those only insert rows
 * whose id is missing, so an import can never overwrite or delete anything.
 *
 * Ids are derived from what identifies a task in the source (not from its dates or completion),
 * so importing the same file again produces the same ids and every task is recognised.
 */
import { BACKUP_TYPE, BACKUP_VERSION, type BackupFile } from '@/lib/backup/snapshot';
import { buildLexicalStateFromText } from '@/lib/notes';
import { ImportError } from './csv';
import type { ImportedTask, ParsedImport, SourceId } from './sources';

export const MAX_IMPORT_TASKS = 5_000;
/** The server's request body limit is 10 MB. */
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const MAX = { title: 500, list: 100, tag: 50, tagsPerTask: 20, notes: 20_000, noteLines: 500, depth: 8 };

const COLORS = ['#4a7fb5', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#14b8a6'];

/** What is already there, read from the local copy. */
export interface Existing {
  tasks: Array<{ id: string; sortOrder?: unknown; seriesId?: unknown }>;
  categories: Array<{ id: string; parentId?: unknown; name?: unknown; sortOrder?: unknown }>;
  tags: Array<{ id: string; name?: unknown }>;
}

export interface ImportPlan {
  /** Only what is missing. */
  backup: BackupFile;
  counts: {
    tasks: number;
    subtasks: number;
    completed: number;
    repeating: number;
    alreadyImported: number;
    lists: number;
    tags: number;
  };
  sample: Array<{ title: string; list: string; dueDate: string | null; completed: boolean }>;
  warnings: string[];
}

/** cyrb53, a small non-cryptographic hash. (crypto.subtle is missing on plain-HTTP LAN addresses.) */
function hash(text: string, seed: number): string {
  let a = 0xdeadbeef ^ seed;
  let b = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, '0');
}

/** "🏡 Home" and "🏡Home" are one list: ignore spacing after an emoji and its presentation mark. */
const looseName = (name: string) =>
  name.toLowerCase().replace(/\uFE0F/g, '').replace(/(\p{Extended_Pictographic})\s+/gu, '$1');

const makeId = (...parts: unknown[]) => {
  const text = JSON.stringify(parts);
  return `im${hash(text, 1)}${hash(text, 2)}`;
};

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function notesState(text: string) {
  if (!text.trim()) return null;
  const lines = cut(text, MAX.notes).replace(/\r\n?/g, '\n').split('\n');
  const kept = lines.length > MAX.noteLines
    ? [...lines.slice(0, MAX.noteLines - 1), lines.slice(MAX.noteLines - 1).join(' ')]
    : lines;
  return buildLexicalStateFromText(kept.join('\n'));
}

interface Placed { id: string; depth: number; categoryId: string | null }

/** Each file words its warnings "message (count)": one line per message, counts added. */
function addUp(warnings: string[]): string[] {
  const totals = new Map<string, number>();
  for (const warning of warnings) {
    const [, message, count] = /^(.*?)(?: \((\d+)\))?$/.exec(warning)!;
    totals.set(message, (totals.get(message) ?? 0) + Number(count ?? 0));
  }
  return [...totals].map(([message, n]) => (n ? `${message} (${n})` : message));
}

/**
 * `owner` keeps two server accounts that import one file from getting the same ids (pass the
 * account id; '' for a device library, so synced devices agree with each other).
 */
export function planImport(
  source: SourceId,
  parsed: ParsedImport[],
  existing: Existing,
  owner: string,
  now: Date,
): ImportPlan {
  const total = parsed.reduce((n, p) => n + p.tasks.length, 0);
  if (total === 0) throw new ImportError('No tasks were found in that file.');
  if (total > MAX_IMPORT_TASKS) throw new ImportError(`That is ${total} tasks. Import at most ${MAX_IMPORT_TASKS} at a time.`);

  const createdAt = now.toISOString();
  const maxOrder = (rows: Array<{ sortOrder?: unknown }>) => rows.reduce((m, r) => Math.max(m, Number(r.sortOrder) || 0), 0);
  let taskOrder = maxOrder(existing.tasks);
  let listOrder = maxOrder(existing.categories);
  const haveTask = new Set(existing.tasks.map((t) => t.id));
  const haveCategory = new Set(existing.categories.map((c) => c.id));
  const haveTag = new Set(existing.tags.map((t) => t.id));

  const listKey = (parentId: string | null, name: string) => JSON.stringify([parentId, name]);
  const listIds = new Map<string, string>(); // by exact (case-insensitive) name, and by loose name
  const rememberList = (parentId: string | null, name: string, id: string) => {
    listIds.set(listKey(parentId, name.toLowerCase()), id);
    listIds.set(listKey(parentId, looseName(name)), id);
  };
  existing.categories.forEach((c) => rememberList((c.parentId as string | null) ?? null, String(c.name), c.id));
  const haveSeries = new Set(existing.tasks.map((t) => t.seriesId));
  const tagIds = new Map(existing.tags.map((t) => [String(t.name).toLowerCase(), t.id]));
  const newLists = new Map<string, BackupFile['categories'][number]>();
  const newTags = new Map<string, BackupFile['tags'][number]>();

  /** The id of the list at `path`, planning whatever is missing along it. */
  const listFor = (path: string[]): string | null => {
    let parentId: string | null = null;
    for (const raw of path) {
      const name = cut(raw.trim(), MAX.list);
      if (!name) continue;
      let id: string | undefined = listIds.get(listKey(parentId, name.toLowerCase())) ?? listIds.get(listKey(parentId, looseName(name)));
      if (!id) {
        id = makeId(owner, 'list', parentId, name.toLowerCase());
        rememberList(parentId, name, id);
        // The id can exist under another name (renamed after an earlier import): then it is reused.
        if (!haveCategory.has(id)) {
          listOrder += 1000;
          newLists.set(id, { id, name, parentId, color: COLORS[newLists.size % COLORS.length], sortOrder: listOrder, createdAt });
        }
      }
      parentId = id;
    }
    return parentId;
  };

  const tagFor = (raw: string): string => {
    const name = cut(raw.trim(), MAX.tag);
    const key = name.toLowerCase();
    let id = tagIds.get(key);
    if (!id) {
      id = makeId(owner, 'tag', key);
      tagIds.set(key, id);
      if (!haveTag.has(id)) newTags.set(id, { id, name, color: COLORS[(newTags.size + 1) % COLORS.length], createdAt });
    }
    return id;
  };

  const rows: BackupFile['tasks'] = [];
  const sample: ImportPlan['sample'] = [];
  const counts = { tasks: 0, subtasks: 0, completed: 0, repeating: 0, alreadyImported: 0 };
  const usedLists = new Set<string>();
  const usedTags = new Set<string>();
  let pastReminders = 0;
  const seen = new Map<string, number>(); // identity -> how many identical tasks came before

  for (const file of parsed) {
    const byKey = new Map(file.tasks.map((t) => [t.key, t]));
    const placed = new Map<string, Placed>();
    const place = (task: ImportedTask, chain: Set<string>): Placed => {
      const done = placed.get(task.key);
      if (done) return done;
      chain.add(task.key);
      const above = task.parentKey ? byKey.get(task.parentKey) : undefined;
      // A parent loop, or nesting past the limit, makes the task a top-level one.
      let parent = above && !chain.has(above.key) && chain.size <= MAX.depth ? place(above, chain) : null;
      if (parent && parent.depth >= MAX.depth) parent = null;
      const again = placed.get(task.key);
      if (again) return again; // a parent loop already placed it

      const categoryId = parent ? parent.categoryId : listFor(task.list);
      const title = cut(task.title.trim(), MAX.title) || 'Untitled task';
      const identity = task.sourceId
        ? [source, 'id', task.sourceId]
        : [source, task.list.map((n) => n.toLowerCase()), parent?.id ?? null, title, task.createdAt];
      const identityKey = JSON.stringify(identity);
      const n = seen.get(identityKey) ?? 0;
      seen.set(identityKey, n + 1);
      const id = makeId(owner, identity, n);
      const result: Placed = { id, depth: parent ? parent.depth + 1 : 0, categoryId };
      placed.set(task.key, result);

      // The series outlives the imported row: its later instances count as already imported.
      const recurrence = task.completed ? null : task.recurrence;
      const seriesId = recurrence ? `ser_${id}` : null;
      // Tallyx's own CSV names the task it came from: its subtasks hang from that one.
      const original = task.tallyxId && haveTask.has(task.tallyxId) ? task.tallyxId : null;
      if (original) result.id = original;
      if (original || haveTask.has(id) || (seriesId && haveSeries.has(seriesId))) {
        counts.alreadyImported++;
        return result;
      }
      const ids = [...new Set(task.tags.filter((t) => t.trim()).map(tagFor))].slice(0, MAX.tagsPerTask);
      ids.forEach((t) => usedTags.add(t));
      for (let c = categoryId; c && newLists.has(c); c = newLists.get(c)!.parentId as string | null) usedLists.add(c);
      // A passed reminder on a one-off would only notify about old news (a device shows the last
      // day's on start-up). A repeating task keeps it: the next one's is measured from it.
      const passed = !recurrence && task.reminderAt !== null && Date.parse(task.reminderAt) <= now.getTime();
      if (passed) pastReminders++;
      taskOrder += 1000;
      rows.push({
        id, title, categoryId,
        parentTaskId: parent?.id ?? null,
        notes: notesState(task.notes),
        dueDate: task.dueDate,
        dueTime: task.dueDate ? task.dueTime : null,
        reminderAt: passed ? null : task.reminderAt,
        recurrence, seriesId,
        duration: task.duration,
        priority: task.priority,
        difficulty: task.difficulty ?? null,
        isImportant: task.important ?? false,
        isCompleted: task.completed,
        completedAt: task.completed ? (task.completedAt ?? createdAt) : null,
        isArchived: task.archived ?? false,
        archivedAt: task.archived ? createdAt : null,
        sortOrder: taskOrder,
        createdAt: task.createdAt ?? createdAt,
        tagIds: ids,
      });
      counts.tasks++;
      if (parent) counts.subtasks++;
      if (task.completed) counts.completed++;
      if (recurrence) counts.repeating++;
      if (sample.length < 5) {
        sample.push({ title, list: task.list.join(' / '), dueDate: task.dueDate, completed: task.completed });
      }
      return result;
    };
    for (const task of file.tasks) place(task, new Set());
  }

  // Only the lists and tags a new task needs: a repeat import must not bring back deleted ones.
  const categories = [...newLists.values()].filter((c) => usedLists.has(c.id));
  const tags = [...newTags.values()].filter((t) => usedTags.has(t.id));
  const backup: BackupFile = {
    type: BACKUP_TYPE,
    version: BACKUP_VERSION,
    capturedAt: createdAt,
    counts: { tasks: rows.length, categories: categories.length, tags: tags.length },
    tasks: rows,
    categories,
    tags,
  };
  if (new TextEncoder().encode(JSON.stringify(backup)).length > MAX_PAYLOAD_BYTES) {
    throw new ImportError('Those tasks hold too much text to import at once. Split the file and import the parts.');
  }
  return {
    backup,
    counts: { ...counts, lists: categories.length, tags: tags.length },
    sample,
    warnings: addUp([
      ...parsed.flatMap((p) => p.warnings),
      ...(pastReminders ? [`Reminders that had already passed were left out (${pastReminders})`] : []),
    ]),
  };
}
