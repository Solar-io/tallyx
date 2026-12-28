import { addDays, format, startOfDay } from 'date-fns';
import type { LocalCategory, LocalTag, LocalTask } from './db';
import type { Snapshot } from './store';
import { matchesSearch } from '@/lib/search';
import { LIST_PAGE } from '@/lib/listLimit';

/**
 * The server's task views, counts and category/tag lists, recomputed in memory from the local
 * copy (OFFLINE_FIRST_WEB_PLAN 3.2). Mirrors `getTasks`, `getTaskCountsByView`,
 * `getTaskCountsByCategory` and the sort in `src/lib/taskSort.ts`, with one deliberate
 * difference: "today" is the BROWSER's calendar date (the server uses UTC).
 */

export interface ViewFilters {
  view?: string;
  categoryId?: string;
  categoryIds?: string[];
  tagIds?: string[];
  priority?: string;
  difficulty?: string | null;
  search?: string;
  isCompleted?: boolean;
  isArchived?: boolean;
  dueDateFrom?: string;
  dueDateTo?: string;
  parentTaskId?: string | null;
  includeSubtasks?: boolean;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  sortBy2?: string;
  sortOrder2?: 'asc' | 'desc';
}

const DAY_FORMAT = 'yyyy-MM-dd';

export function localDay(now: Date, offsetDays = 0): string {
  return format(addDays(startOfDay(now), offsetDays), DAY_FORMAT);
}

/** Predicate for the preset views, on the browser's date. Unknown/absent view matches all. */
function viewMatches(view: string | undefined, t: LocalTask, now: Date): boolean {
  switch (view) {
    case 'today': return t.dueDate === localDay(now) && !t.isCompleted && !t.isArchived;
    case 'important': return t.isImportant && !t.isCompleted && !t.isArchived;
    case 'planned':
    case 'all': return !t.isCompleted && !t.isArchived;
    case 'next7days':
      return t.dueDate != null && t.dueDate >= localDay(now) && t.dueDate <= localDay(now, 7) && !t.isCompleted && !t.isArchived;
    case 'overdue': return t.dueDate != null && t.dueDate <= localDay(now, -1) && !t.isCompleted && !t.isArchived;
    case 'completed': return t.isCompleted && !t.isArchived;
    case 'archived': return t.isArchived;
    case 'reminders': return t.reminderAt != null && !t.isCompleted && !t.isArchived;
    default: return true;
  }
}

function matchesFilters(
  t: LocalTask, f: ViewFilters, now: Date, tagNames: Map<string, string>, listOf: (t: LocalTask) => string | null,
): boolean {
  if (!viewMatches(f.view, t, now)) return false;
  const catIds = f.categoryIds?.length ? f.categoryIds : f.categoryId ? [f.categoryId] : null;
  const categoryId = f.search ? listOf(t) : t.categoryId;
  if (catIds && (categoryId == null || !catIds.includes(categoryId))) return false;
  if (f.tagIds?.length && !f.tagIds.some((id) => t.tagIds.includes(id))) return false;
  if (f.priority && t.priority !== f.priority) return false;
  if (f.difficulty && t.difficulty !== f.difficulty) return false;
  if (f.isCompleted !== undefined && t.isCompleted !== f.isCompleted) return false;
  // The REST route defaults isArchived to false when it is not given (true for the archived view).
  if (t.isArchived !== (f.isArchived ?? f.view === 'archived')) return false;
  if (f.dueDateFrom && !(t.dueDate != null && t.dueDate >= f.dueDateFrom)) return false;
  if (f.dueDateTo && !(t.dueDate != null && t.dueDate <= f.dueDateTo)) return false;
  if (f.search && !matchesSearch(t, t.tagIds.map((id) => tagNames.get(id) ?? ''), f.search)) return false;
  return true;
}

/**
 * The list a search finds a task in: its own, else the nearest parent's (a subtask added in the
 * app has no list of its own).
 */
function inheritedList(tasks: LocalTask[]): (t: LocalTask) => string | null {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return (task) => {
    const seen = new Set<string>();
    let t: LocalTask | undefined = task;
    while (t && !t.categoryId && t.parentTaskId && !seen.has(t.id)) {
      seen.add(t.id);
      t = byId.get(t.parentTaskId);
    }
    return t?.categoryId ?? null;
  };
}

// ---- sort (mirrors src/lib/taskSort.ts) ----

const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2, none: 3 };
const DIFFICULTY_RANK: Record<string, number> = { easy: 0, medium: 1, hard: 2 };
const SECONDARY_FIELDS = ['dueDate', 'priority', 'difficulty', 'duration', 'createdAt', 'title'];

type Cmp = (a: LocalTask, b: LocalTask) => number;

const flaggedRank = (t: LocalTask) => (t.isImportant || t.priority === 'high' ? 0 : 1);
/** A stored time as a number: the text forms differ between writers ("Z", ".000Z"). */
const instant = (at: string | null | undefined) => (at == null ? null : new Date(at).getTime());

/** SQLite order: NULL is smaller than any value, and text/ints compare in binary order. */
function cmpValue(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function termFor(field: string, dir: 'asc' | 'desc'): Cmp[] {
  const sign = dir === 'desc' ? -1 : 1;
  switch (field) {
    case 'duration':
      // NULLs last in both directions, then the value.
      return [(a, b) => Number(a.duration == null) - Number(b.duration == null), (a, b) => sign * cmpValue(a.duration, b.duration)];
    case 'priority':
      return [(a, b) => sign * ((PRIORITY_RANK[a.priority ?? ''] ?? 3) - (PRIORITY_RANK[b.priority ?? ''] ?? 3))];
    case 'difficulty':
      return [
        (a, b) => Number(a.difficulty == null) - Number(b.difficulty == null),
        (a, b) => sign * ((DIFFICULTY_RANK[a.difficulty ?? ''] ?? 3) - (DIFFICULTY_RANK[b.difficulty ?? ''] ?? 3)),
      ];
    case 'dueDate': return [(a, b) => sign * cmpValue(a.dueDate, b.dueDate)];
    case 'createdAt': return [(a, b) => sign * cmpValue(a.createdAt, b.createdAt)];
    case 'title': return [(a, b) => sign * cmpValue(a.title, b.title)];
    default: return [(a, b) => sign * cmpValue(a.sortOrder, b.sortOrder)];
  }
}

export function buildComparator(f: ViewFilters): Cmp {
  const primary = f.sortBy ?? 'sortOrder';
  const dir = f.sortOrder ?? 'asc';
  // Three views have their own default order (see `buildTaskOrderBy`).
  const own = primary === 'sortOrder' ? f.view : undefined;
  const sign = dir === 'desc' ? -1 : 1;
  const terms: Cmp[] =
    own === 'completed'
      ? [
          (a, b) => Number(a.completedAt == null) - Number(b.completedAt == null),
          (a, b) => -sign * cmpValue(a.completedAt, b.completedAt),
          ...termFor('sortOrder', 'asc'),
        ]
      : own === 'reminders'
        ? [(a, b) => sign * cmpValue(instant(a.reminderAt), instant(b.reminderAt)), ...termFor('sortOrder', 'asc')]
        : own === 'today'
          ? [(a, b) => sign * (flaggedRank(a) - flaggedRank(b)), ...termFor('priority', dir), ...termFor('sortOrder', 'asc')]
          : termFor(primary, dir);
  const second = f.sortBy2;
  if (primary !== 'sortOrder' && second && second !== 'none' && second !== primary && SECONDARY_FIELDS.includes(second)) {
    terms.push(...termFor(second, f.sortOrder2 ?? 'asc'));
  }
  if (primary !== 'sortOrder') terms.push((a, b) => cmpValue(a.sortOrder, b.sortOrder));
  terms.push((a, b) => cmpValue(a.createdAt, b.createdAt) || cmpValue(a.id, b.id));
  return (a, b) => {
    for (const t of terms) {
      const c = t(a, b);
      if (c !== 0) return c;
    }
    return 0;
  };
}

// ---- relations ----

export function withRelations(t: LocalTask, snap: Snapshot): Record<string, unknown> {
  const cat = t.categoryId ? snap.categories.find((c) => c.id === t.categoryId) ?? null : null;
  const tags = t.tagIds.map((id) => snap.tags.find((g) => g.id === id)).filter((g): g is LocalTag => !!g);
  return { ...stripLocal(t), category: cat, tags, attachments: [] };
}

/** The feed adds `tagIds` to task rows; REST rows do not have it. */
function stripLocal(t: LocalTask): Record<string, unknown> {
  const { tagIds: _tagIds, ...rest } = t;
  void _tagIds;
  return rest;
}

// ---- lists ----

/** Adds `subtaskCounts` to the rows that have subtasks, so a list can offer to open them. */
function toRows(tasks: LocalTask[], snap: Snapshot): Record<string, unknown>[] {
  const counts = new Map<string, { total: number; completed: number }>();
  for (const { parentTaskId, isCompleted } of snap.tasks) {
    if (parentTaskId == null) continue;
    const c = counts.get(parentTaskId) ?? { total: 0, completed: 0 };
    counts.set(parentTaskId, { total: c.total + 1, completed: c.completed + (isCompleted ? 1 : 0) });
  }
  return tasks.map((t) => {
    const subtaskCounts = counts.get(t.id);
    return { ...withRelations(t, snap), ...(subtaskCounts && { subtaskCounts }) };
  });
}

export function listTasks(snap: Snapshot, filters: ViewFilters, now: Date, limit = LIST_PAGE) {
  const cmp = buildComparator(filters);
  const tagNames = new Map(snap.tags.map((g) => [g.id, String(g.name ?? '')]));
  const listOf = inheritedList(snap.tasks);
  const matched = snap.tasks.filter((t) => matchesFilters(t, filters, now, tagNames, listOf));
  const roots = matched.filter((t) => t.parentTaskId == null).sort(cmp);
  const subs = matched.filter((t) => t.parentTaskId != null);

  let rows: LocalTask[];
  let total: number;
  if (filters.parentTaskId !== undefined) {
    rows = matched.filter((t) => (filters.parentTaskId === null ? t.parentTaskId == null : t.parentTaskId === filters.parentTaskId)).sort(cmp);
    total = rows.length;
    rows = rows.slice(0, limit);
  } else if (filters.includeSubtasks) {
    total = roots.length + subs.length;
    rows = [...roots.slice(0, limit), ...subs.sort(cmp)];
  } else {
    total = roots.length;
    rows = roots.slice(0, limit);
  }
  return {
    tasks: toRows(rows, snap),
    pagination: { total, limit, offset: 0, hasMore: total > limit },
  };
}

export function getTask(snap: Snapshot, id: string) {
  const t = snap.tasks.find((x) => x.id === id);
  return t ? { task: withRelations(t, snap) } : null;
}

export function listSubtasks(snap: Snapshot, parentId: string) {
  const subs = snap.tasks.filter((t) => t.parentTaskId === parentId).sort((a, b) => cmpValue(a.sortOrder, b.sortOrder) || cmpValue(a.createdAt, b.createdAt) || cmpValue(a.id, b.id));
  return { subtasks: toRows(subs, snap) };
}

export function subtaskProgress(snap: Snapshot, parentId: string) {
  const byParent = new Map<string, LocalTask[]>();
  for (const t of snap.tasks) {
    if (t.parentTaskId) {
      const list = byParent.get(t.parentTaskId) ?? [];
      list.push(t);
      byParent.set(t.parentTaskId, list);
    }
  }
  let total = 0;
  let completed = 0;
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const c of byParent.get(id) ?? []) {
      total++;
      if (c.isCompleted) completed++;
      walk(c.id);
    }
  };
  walk(parentId);
  return { progress: { total, completed, percentage: total > 0 ? Math.round((completed / total) * 100) : 0 } };
}

// ---- counts ----

function descendantIds(categories: LocalCategory[], id: string): string[] {
  const out: string[] = [];
  const stack = [id];
  const seen = new Set<string>([id]);
  while (stack.length) {
    const cur = stack.pop()!;
    for (const c of categories) {
      if (c.parentId === cur && !seen.has(c.id)) {
        seen.add(c.id);
        out.push(c.id);
        stack.push(c.id);
      }
    }
  }
  return out;
}

const DEFAULT_COUNT_VIEWS = ['today', 'important', 'planned', 'reminders', 'all'];

export function countTasks(snap: Snapshot, viewIds: string[] | undefined, categoryIds: string[] | undefined, now: Date): Record<string, number> {
  const counts: Record<string, number> = {};
  const views = viewIds ?? DEFAULT_COUNT_VIEWS;
  // View counts: root, non-archived tasks only (matches the list a view shows).
  const roots = snap.tasks.filter((t) => t.parentTaskId == null && !t.isArchived);
  const today = localDay(now);
  const in7 = localDay(now, 7);
  const yesterday = localDay(now, -1);
  const rules: Record<string, (t: LocalTask) => boolean> = {
    today: (t) => t.dueDate === today && !t.isCompleted,
    important: (t) => t.isImportant && !t.isCompleted,
    planned: (t) => !t.isCompleted,
    reminders: (t) => t.reminderAt != null && !t.isCompleted,
    all: (t) => !t.isCompleted,
    next7days: (t) => t.dueDate != null && t.dueDate >= today && t.dueDate <= in7 && !t.isCompleted,
    overdue: (t) => t.dueDate != null && t.dueDate <= yesterday && !t.isCompleted,
    completed: (t) => t.isCompleted,
  };
  for (const v of views) {
    const rule = rules[v];
    if (rule) counts[v] = roots.filter(rule).length;
  }
  // Category counts: the category plus all descendants, subtasks included.
  for (const cid of categoryIds ?? []) {
    const ids = new Set([cid, ...descendantIds(snap.categories, cid)]);
    counts[cid] = snap.tasks.filter((t) => t.categoryId != null && ids.has(t.categoryId) && !t.isCompleted && !t.isArchived).length;
  }
  return counts;
}

// ---- categories and tags ----

export function listCategories(snap: Snapshot) {
  const flat = [...snap.categories].sort((a, b) => cmpValue(a.sortOrder, b.sortOrder));
  const nodes = new Map<string, LocalCategory & { children: unknown[] }>();
  for (const c of flat) nodes.set(c.id, { ...c, children: [] });
  const roots: unknown[] = [];
  for (const c of flat) {
    const node = nodes.get(c.id)!;
    if (c.parentId) nodes.get(c.parentId)?.children.push(node);
    else roots.push(node);
  }
  return { categories: roots, flat };
}

export function listTags(snap: Snapshot) {
  const counts = new Map<string, number>();
  for (const t of snap.tasks) for (const id of t.tagIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  return { tags: snap.tags.map((g) => ({ ...g, taskCount: counts.get(g.id) ?? 0 })) };
}
