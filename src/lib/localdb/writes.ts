import { createId } from '@paralleldrive/cuid2';
import { getActiveEngine, type BackendKind, type SyncEngine } from './engine';
import type { LocalStore } from './store';
import type { Op } from './outbox';
import { getTask } from './views';
import { commitDeviceOps } from './device/commit';
import { DEVICE_USER_ID, type TallyxDeviceDb } from './device/db';
import { extractPlainText } from '@/lib/notes';
import { CONFLICT_SUFFIX } from '@/lib/devsync/keepBoth';

/**
 * What the mutation hooks call (OFFLINE_FIRST_WEB_PLAN Phase 4). Each function turns one UI
 * action into outbox ops with absolute values, applies them to the local copy and returns the
 * same response shape the REST endpoint used to, so hooks and components do not change.
 *
 * Before the first full pull has finished there is no complete local copy to write into;
 * `getWriteContext` then returns null and the hooks use the REST endpoints as before.
 */

export interface WriteContext {
  store: LocalStore;
  engine: SyncEngine;
}

/** The active store when it is ready for writes, else null (callers fall back to REST). */
export async function getWriteContext(): Promise<WriteContext | null> {
  const engine = getActiveEngine();
  if (!engine || engine.status.state === 'mismatch') return null;
  try {
    if (!(await engine.store.isReady())) return null;
  } catch {
    return null; // IndexedDB unavailable or broken
  }
  return { store: engine.store, engine };
}

/**
 * The write backends behind `commit` (OSS_DEVICE_FIRST_PLAN 5.1).
 *  - `server`: apply to the local copy and queue the op for the server, which alone creates
 *    recurrence successors. Nothing here spawns anything.
 *  - `device`: apply straight to the device library, including the device-side successor spawn
 *    and retraction. Nothing is queued: there is no server.
 */
interface WriteBackend {
  commit(store: LocalStore, ops: Op[]): Promise<void>;
}

const serverBackend: WriteBackend = {
  commit: (store, ops) => store.enqueue(ops),
};

const deviceBackend: WriteBackend = {
  commit: (store, ops) => commitDeviceOps(store.db as TallyxDeviceDb, ops, DEVICE_USER_ID),
};

const BACKENDS: Record<BackendKind, WriteBackend> = {
  server: serverBackend,
  device: deviceBackend,
};

/** Apply ops to the local copy (and, in server mode, queue them), then re-render and schedule the replay. */
export async function commit(ctx: WriteContext, ops: Op[]): Promise<void> {
  if (ops.length === 0) return;
  await BACKENDS[ctx.engine.backend].commit(ctx.store, ops);
  ctx.engine.localWrite();
}

/**
 * The REST fallback used before the local copy is ready: perform the write, then wait (bounded)
 * for a pull so the copy has it before the caller re-reads. Never fails the write.
 */
export async function restThenPull<T>(rest: () => Promise<T>): Promise<T> {
  const result = await rest();
  const engine = getActiveEngine();
  if (engine) {
    await Promise.race([engine.kick('write'), new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
  }
  return result;
}

export class LocalNotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = 'LocalNotFoundError';
  }
}

const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T;
const nowIso = () => new Date().toISOString();

async function taskRow(ctx: WriteContext, id: string) {
  const snap = await ctx.store.snapshot();
  const row = snap?.tasks.find((t) => t.id === id);
  if (!row) throw new LocalNotFoundError('Task');
  return row;
}

async function taskResponse(ctx: WriteContext, id: string) {
  const snap = await ctx.store.snapshot();
  const hit = snap ? getTask(snap, id) : null;
  if (!hit) throw new LocalNotFoundError('Task');
  return hit as unknown as { task: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

// ---- tasks ----

export async function createTaskLocal(ctx: WriteContext, input: Record<string, unknown>, parentId?: string) {
  const id = createId();
  await commit(ctx, [{
    kind: 'task.create', entityId: id, label: String(input.title ?? ''),
    payload: { id, input: plain(input), ...(parentId ? { parentId } : {}) },
  }]);
  return taskResponse(ctx, id);
}

/** The title and note an editor's new value was typed over. */
export interface TypedOver {
  title?: string;
  notes?: string;
}

/**
 * The text that arrived from another device while an editor held unsaved typing. Saving puts the
 * typed text on the task, so this goes into a copy of it (the same rule as `devsync/keepBoth`).
 */
function arrivedCopy(row: Awaited<ReturnType<typeof taskRow>>, data: Record<string, unknown>, over: TypedOver): Op | null {
  const arrived = (field: keyof TypedOver, text: (v: unknown) => string): boolean => {
    if (over[field] === undefined || !(field in data)) return false;
    const here = text(row[field]);
    return here !== '' && here !== over[field] && here !== text(data[field]);
  };
  const title = arrived('title', (v) => String(v ?? '').trim());
  const notes = arrived('notes', (v) => extractPlainText(v).replace(/\s+$/, ''));
  if (!title && !notes) return null;
  const id = createId();
  const input = {
    title: `${title ? row.title : String(data.title ?? row.title)}${CONFLICT_SUFFIX}`,
    notes: notes ? row.notes : 'notes' in data ? data.notes : row.notes,
    categoryId: row.categoryId, parentTaskId: row.parentTaskId, tagIds: row.tagIds,
    priority: row.priority, difficulty: row.difficulty, duration: row.duration,
    isImportant: row.isImportant, dueDate: row.dueDate, dueTime: row.dueTime,
  };
  return { kind: 'task.create', entityId: id, label: input.title, payload: { id, input: plain(input) } };
}

export async function updateTaskLocal(ctx: WriteContext, id: string, data: Record<string, unknown>, via = 'web', over?: TypedOver) {
  const row = await taskRow(ctx, id);
  const { isCompleted, completedAt: _ignored, ...fields } = data;
  void _ignored;
  const ops: Op[] = [];
  const copy = over ? arrivedCopy(row, data, over) : null;
  if (copy) ops.push(copy);
  if (Object.keys(plain(fields) as object).length > 0) {
    ops.push({ kind: 'task.patch', entityId: id, label: row.title, payload: { id, fields: plain(fields), via } });
  }
  if (typeof isCompleted === 'boolean' && isCompleted !== row.isCompleted) {
    ops.push(completeOp(id, row.title, isCompleted, via));
  }
  await commit(ctx, ops);
  return taskResponse(ctx, id);
}

function completeOp(id: string, label: string, completed: boolean, via: string): Op {
  return {
    kind: 'task.complete', entityId: id, label,
    payload: { id, completed, ...(completed ? { completedAt: nowIso() } : {}), via },
  };
}

/** The checkbox: flips the LOCAL state and queues the absolute result (never a server toggle). */
export async function toggleCompleteLocal(ctx: WriteContext, id: string, via = 'web') {
  const row = await taskRow(ctx, id);
  await commit(ctx, [completeOp(id, row.title, !row.isCompleted, via)]);
  return taskResponse(ctx, id);
}

export async function toggleImportantLocal(ctx: WriteContext, id: string) {
  const row = await taskRow(ctx, id);
  await commit(ctx, [{ kind: 'task.patch', entityId: id, label: row.title, payload: { id, fields: { isImportant: !row.isImportant }, via: 'web' } }]);
  return taskResponse(ctx, id);
}

export async function deleteTaskLocal(ctx: WriteContext, id: string) {
  const snap = await ctx.store.snapshot();
  const row = snap?.tasks.find((t) => t.id === id);
  await commit(ctx, [{ kind: 'task.delete', entityId: id, label: row?.title, payload: { id } }]);
}

export async function moveTaskLocal(ctx: WriteContext, id: string, newParentId: string | null) {
  const row = await taskRow(ctx, id);
  await commit(ctx, [{ kind: 'task.move', entityId: id, label: row.title, payload: { id, newParentId } }]);
  return taskResponse(ctx, id);
}

export async function reorderSubtasksLocal(ctx: WriteContext, parentId: string, ids: string[]) {
  await commit(ctx, [{ kind: 'task.reorder', entityId: parentId, payload: { parentId, ids } }]);
  return { success: true };
}

/**
 * A bulk action becomes one op per task, so one missing task cannot fail the rest. Completion
 * and deletion use the absolute single-task ops; the other actions replay as one-task bulk calls
 * (the server keeps its archive and repeating-task rules for them).
 */
export async function bulkLocal(ctx: WriteContext, req: { taskIds: string[]; action: string; payload?: Record<string, unknown> }) {
  const snap = await ctx.store.snapshot();
  const ops: Op[] = [];
  for (const id of req.taskIds) {
    const row = snap?.tasks.find((t) => t.id === id);
    if (!row) continue;
    if (req.action === 'complete') {
      if (!row.isCompleted) ops.push(completeOp(id, row.title, true, 'bulk'));
    } else if (req.action === 'uncomplete') {
      if (row.isCompleted) ops.push(completeOp(id, row.title, false, 'bulk'));
    } else if (req.action === 'delete') {
      ops.push({ kind: 'task.delete', entityId: id, label: row.title, payload: { id } });
    } else {
      ops.push({ kind: 'task.bulk', entityId: id, label: row.title, payload: { id, action: req.action, payload: plain(req.payload ?? {}) } });
    }
  }
  await commit(ctx, ops);
  return { success: true, affected: req.taskIds.length };
}

// ---- categories ----

async function categoryResponse(ctx: WriteContext, id: string) {
  const snap = await ctx.store.snapshot();
  const category = snap?.categories.find((c) => c.id === id);
  if (!category) throw new LocalNotFoundError('List');
  return { category };
}

export async function createCategoryLocal(ctx: WriteContext, input: Record<string, unknown>) {
  const id = createId();
  await commit(ctx, [{ kind: 'category.create', entityId: id, label: String(input.name ?? ''), payload: { id, input: plain(input) } }]);
  return categoryResponse(ctx, id);
}

export async function updateCategoryLocal(ctx: WriteContext, id: string, fields: Record<string, unknown>) {
  const snap = await ctx.store.snapshot();
  const row = snap?.categories.find((c) => c.id === id);
  if (!row) throw new LocalNotFoundError('List');
  await commit(ctx, [{ kind: 'category.patch', entityId: id, label: String(row.name ?? ''), payload: { id, fields: plain(fields) } }]);
  return categoryResponse(ctx, id);
}

export async function deleteCategoryLocal(ctx: WriteContext, id: string) {
  const snap = await ctx.store.snapshot();
  const row = snap?.categories.find((c) => c.id === id);
  await commit(ctx, [{ kind: 'category.delete', entityId: id, label: row ? String(row.name ?? '') : undefined, payload: { id } }]);
}

export async function moveCategoryLocal(ctx: WriteContext, id: string, parentId: string | null) {
  const snap = await ctx.store.snapshot();
  const row = snap?.categories.find((c) => c.id === id);
  if (!row) throw new LocalNotFoundError('List');
  await commit(ctx, [{ kind: 'category.move', entityId: id, label: String(row.name ?? ''), payload: { id, parentId } }]);
  return categoryResponse(ctx, id);
}

export async function reorderCategoriesLocal(ctx: WriteContext, items: Array<{ id: string; sortOrder: number }>) {
  await commit(ctx, [{ kind: 'category.reorder', entityId: items[0]?.id ?? 'categories', payload: { items: plain(items) } }]);
  return { success: true, updated: items.length };
}

// ---- tags ----

async function tagResponse(ctx: WriteContext, id: string) {
  const snap = await ctx.store.snapshot();
  const tag = snap?.tags.find((g) => g.id === id);
  if (!tag) throw new LocalNotFoundError('Tag');
  return { tag };
}

export async function createTagLocal(ctx: WriteContext, input: Record<string, unknown>) {
  const id = createId();
  await commit(ctx, [{ kind: 'tag.create', entityId: id, label: String(input.name ?? ''), payload: { id, input: plain(input) } }]);
  return tagResponse(ctx, id);
}

export async function updateTagLocal(ctx: WriteContext, id: string, fields: Record<string, unknown>) {
  const snap = await ctx.store.snapshot();
  const row = snap?.tags.find((g) => g.id === id);
  if (!row) throw new LocalNotFoundError('Tag');
  await commit(ctx, [{ kind: 'tag.patch', entityId: id, label: String(row.name ?? ''), payload: { id, fields: plain(fields) } }]);
  return tagResponse(ctx, id);
}

export async function deleteTagLocal(ctx: WriteContext, id: string) {
  const snap = await ctx.store.snapshot();
  const row = snap?.tags.find((g) => g.id === id);
  await commit(ctx, [{ kind: 'tag.delete', entityId: id, label: row ? String(row.name ?? '') : undefined, payload: { id } }]);
}
