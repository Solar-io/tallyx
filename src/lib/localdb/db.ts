import Dexie, { type Table } from 'dexie';

/**
 * Local IndexedDB copy of one signed-in user's tasks, categories and tags
 * (OFFLINE_FIRST_WEB_PLAN 3.1). One database per account: `tallyx-<accountId>`, so two people
 * signing in on one browser never share rows.
 *
 * Rows are stored exactly as the change feed (GET /api/sync) sends them: the server row shape
 * plus `rev`, with dates as ISO strings. Tasks also carry `tagIds`.
 */

export interface LocalTask {
  id: string;
  rev: number;
  userId: string;
  title: string;
  notes: string | null;
  categoryId: string | null;
  parentTaskId: string | null;
  dueDate: string | null;
  priority: string | null;
  difficulty: string | null;
  duration: number | null;
  isCompleted: boolean;
  isArchived: boolean;
  isImportant: boolean;
  reminderAt: string | null;
  sortOrder: number;
  createdAt: string;
  tagIds: string[];
  [key: string]: unknown;
}

export interface LocalCategory {
  id: string;
  rev: number;
  parentId: string | null;
  sortOrder: number;
  [key: string]: unknown;
}

export interface LocalTag {
  id: string;
  rev: number;
  [key: string]: unknown;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

/**
 * One queued write (OFFLINE_FIRST_WEB_PLAN 3.4). `payload` is the intent with ABSOLUTE values
 * (never a toggle), so replaying it any number of times lands in the same state. `seq` is the
 * replay order.
 */
export interface OutboxRow {
  seq?: number;
  kind: string;
  /** The entity the op is about (a task id, category id or tag id), for display and overlay. */
  entityId: string;
  payload: Record<string, unknown>;
  /** Human-readable name of what the op is about, for "deleted elsewhere" notices. */
  label?: string;
  createdAt: number;
  /** Failed send attempts so far (network errors and 5xx). */
  attempts: number;
  lastError?: string;
}

export class TallyxLocalDb extends Dexie {
  tasks!: Table<LocalTask, string>;
  categories!: Table<LocalCategory, string>;
  tags!: Table<LocalTag, string>;
  meta!: Table<MetaRow, string>;
  outbox!: Table<OutboxRow, number>;

  constructor(accountId: string) {
    super(`tallyx-${accountId}`);
    this.version(1).stores({
      tasks: 'id, rev, parentTaskId, categoryId, dueDate',
      categories: 'id, rev, parentId',
      tags: 'id, rev',
      meta: 'key',
    });
    // v2 (Phase 4): the durable outbox of unsynced writes. Existing tables are untouched.
    this.version(2).stores({
      outbox: '++seq, entityId',
    });
  }
}
