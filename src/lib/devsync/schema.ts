import { isVisible, recordValues, type RecordState, type Schema, type State } from './core';
import { DEVICE_USER_ID } from '@/lib/localdb/device/db';

/**
 * The Tallyx sync schema (B2_DESIGN section 2): one constant, no `fork` and no `editRevives`, so
 * existence is delete-wins (plan 4.4). A register is one last-writer-wins field; a group is several
 * fields that always travel together (completion, archive, due, series).
 */

export const TASKS = 'tasks';
export const CATEGORIES = 'categories';
export const TAGS = 'tags';
export const LIBRARY = 'library';
/** One record per device, by its devsync device id: the name shown in the device list. */
export const DEVICES = 'devices';
/** The single record of the `library` collection: it holds the library's display name. */
export const LIBRARY_ID = 'library';

export const SCHEMA: Schema = {
  collections: {
    [TASKS]: {
      groups: {
        completion: ['isCompleted', 'completedAt'],
        archive: ['isArchived', 'archivedAt'],
        due: ['dueDate', 'dueTime'],
        series: ['recurrence', 'seriesId', 'seriesEndedAt'],
      },
    },
    [CATEGORIES]: {},
    [TAGS]: {},
    [LIBRARY]: {},
    [DEVICES]: {},
  },
};

const GROUP_MEMBERS = Object.values(SCHEMA.collections[TASKS]!.groups!).flat();

/** Plain task registers (those not in a group). Each tag membership is its own `tag.<id>` register. */
export const TASK_PLAIN = [
  'title', 'notes', 'categoryId', 'parentTaskId', 'priority', 'difficulty', 'duration', 'isImportant',
  'reminderAt', 'sortOrder', 'subtaskSettings', 'createdAt', 'updatedAt',
];
export const TASK_SYNCED: readonly string[] = [...TASK_PLAIN, ...GROUP_MEMBERS];
/** Row keys that are not synced: identity, the server's rev, the owner, and `tagIds` (derived from the tag registers). */
export const TASK_EXCLUDED: readonly string[] = ['id', 'rev', 'userId', 'tagIds'];

export const CATEGORY_SYNCED: readonly string[] = ['name', 'color', 'icon', 'parentId', 'sortOrder', 'createdAt', 'updatedAt'];
/** `depth` and `path` are recomputed from the parent chain when a category is materialised. */
export const CATEGORY_EXCLUDED: readonly string[] = ['id', 'rev', 'userId', 'depth', 'path'];

export const TAG_SYNCED: readonly string[] = ['name', 'color', 'createdAt'];
export const TAG_EXCLUDED: readonly string[] = ['id', 'rev', 'userId'];

export const SYNCED_KEYS: Record<string, readonly string[]> = {
  [TASKS]: TASK_SYNCED,
  [CATEGORIES]: CATEGORY_SYNCED,
  [TAGS]: TAG_SYNCED,
};
export const EXCLUDED_KEYS: Record<string, readonly string[]> = {
  [TASKS]: TASK_EXCLUDED,
  [CATEGORIES]: CATEGORY_EXCLUDED,
  [TAGS]: TAG_EXCLUDED,
};

export const TAG_PREFIX = 'tag.';
export const tagRegister = (tagId: string): string => TAG_PREFIX + tagId;

export type Row = Record<string, unknown>;

/** Read access to the records of a state, for normalisation. */
export interface StateReader {
  rec(coll: string, id: string): RecordState | undefined;
}

export function readerOf(state: State): StateReader {
  return {
    rec(coll, id) {
      const c = Object.prototype.hasOwnProperty.call(state.colls, coll) ? state.colls[coll] : undefined;
      return c && Object.prototype.hasOwnProperty.call(c, id) ? c[id] : undefined;
    },
  };
}

const nul = (v: unknown): unknown => (v === undefined ? null : v);

/**
 * A row as flat registers (group members by their own names; `buildChange` folds them into their
 * group). `tagIds` becomes one `tag.<id>: true` per tag. Never returns undefined (a change cannot carry it).
 */
export function rowToRegisters(coll: string, row: Row): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of SYNCED_KEYS[coll] ?? []) out[k] = nul(row[k]);
  if (coll === TASKS) {
    for (const t of (row.tagIds as string[] | undefined) ?? []) out[tagRegister(t)] = true;
  }
  return out;
}

const MAX_CHAIN = 10_000;

/**
 * The visible ancestors of a category from the topmost visible one down. A category whose parent is
 * not visible has none (it sits at the root); one that is in a parent cycle also has none (spec 5.5).
 */
export function categoryChain(id: string, reader: StateReader): string[] {
  const chain: string[] = [];
  const seen = new Set<string>([id]);
  let cur = valuesOf(reader.rec(CATEGORIES, id)).parentId;
  for (let i = 0; typeof cur === 'string' && cur !== '' && i < MAX_CHAIN; i++) {
    if (seen.has(cur)) return []; // a cycle: every member is placed at the root
    if (!isVisible(reader.rec(CATEGORIES, cur))) break; // the chain starts under the last visible ancestor
    seen.add(cur);
    chain.unshift(cur);
    cur = valuesOf(reader.rec(CATEGORIES, cur)).parentId;
  }
  return chain;
}

/** The parent a category really sits under: its own parent when the chain is sound, else the root. */
export function effectiveCategoryParent(id: string, reader: StateReader): string | null {
  const chain = categoryChain(id, reader);
  return chain.length ? chain[chain.length - 1]! : null;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * The row a record's registers describe, with the defaults the op applier's `create` uses for a
 * register that is missing. `values` is `recordValues(rec, schema)`. Not normalised yet.
 * `fallbackIso` stands in for createdAt/updatedAt when the record has neither.
 */
export function registersToRow(coll: string, id: string, values: Record<string, unknown>, fallbackIso: string): Row {
  const base = { id, rev: 0, userId: DEVICE_USER_ID };
  if (coll === TASKS) {
    const tagIds = Object.keys(values).filter((k) => k.startsWith(TAG_PREFIX) && values[k] === true).map((k) => k.slice(TAG_PREFIX.length)).sort();
    const createdAt = str(values.createdAt) ?? fallbackIso;
    return {
      ...base,
      title: str(values.title) ?? '',
      notes: nul(values.notes),
      categoryId: str(values.categoryId),
      parentTaskId: str(values.parentTaskId),
      dueDate: str(values.dueDate), dueTime: str(values.dueTime),
      reminderAt: str(values.reminderAt), duration: typeof values.duration === 'number' ? values.duration : null,
      priority: str(values.priority) ?? 'none', difficulty: str(values.difficulty),
      isImportant: values.isImportant === true,
      isCompleted: values.isCompleted === true, completedAt: str(values.completedAt),
      isArchived: values.isArchived === true, archivedAt: str(values.archivedAt),
      recurrence: nul(values.recurrence), seriesId: str(values.seriesId), seriesEndedAt: str(values.seriesEndedAt),
      sortOrder: typeof values.sortOrder === 'number' ? values.sortOrder : 0,
      subtaskSettings: nul(values.subtaskSettings),
      createdAt, updatedAt: str(values.updatedAt) ?? createdAt,
      tagIds,
    };
  }
  if (coll === CATEGORIES) {
    const createdAt = str(values.createdAt) ?? fallbackIso;
    return {
      ...base,
      parentId: str(values.parentId), name: str(values.name) ?? '', color: str(values.color) ?? '#4a7fb5', icon: str(values.icon),
      sortOrder: typeof values.sortOrder === 'number' ? values.sortOrder : 0,
      depth: 0, path: '',
      createdAt, updatedAt: str(values.updatedAt) ?? createdAt,
    };
  }
  if (coll === TAGS) {
    return { ...base, name: str(values.name) ?? '', color: str(values.color) ?? '#10b981', createdAt: str(values.createdAt) ?? fallbackIso };
  }
  return base;
}

/** Plain values of a record (groups expanded), or {} for none. */
export function valuesOf(rec: RecordState | undefined): Record<string, unknown> {
  return rec ? recordValues(rec, SCHEMA.collections[TASKS]) : {};
}

/**
 * Plan 4.4 / spec 5.5: nothing a device materialises is ever written back. A category that is not
 * visible clears `categoryId`; a tag that is not visible leaves `tagIds`. (A hidden ancestor is a
 * materialiser matter: the task is not materialised at all.)
 */
export function normalize(coll: string, row: Row, reader: StateReader): Row {
  if (coll === CATEGORIES) return { ...row, parentId: effectiveCategoryParent(row.id as string, reader) };
  if (coll !== TASKS) return row;
  const out = { ...row };
  const cat = out.categoryId as string | null;
  if (cat && !isVisible(reader.rec(CATEGORIES, cat))) out.categoryId = null;
  out.tagIds = ((out.tagIds as string[]) ?? []).filter((t) => isVisible(reader.rec(TAGS, t)));
  return out;
}
