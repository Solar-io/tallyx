import { SESSION_MISMATCH } from '@/lib/auth/expectedUserHeader';
import type { LocalCategory, LocalTag, LocalTask, OutboxRow, TallyxLocalDb } from './db';

/**
 * Offline writes (OFFLINE_FIRST_WEB_PLAN Phase 4, 3.4).
 *
 * Every web write is an OP: an intent with ABSOLUTE values. It is applied to the local copy and
 * appended to the durable outbox in ONE Dexie transaction, so the UI shows it at once and a
 * reload (or a crash) can never lose it or half-apply it. The engine later replays the ops in
 * order against the existing REST endpoints.
 *
 *  - Ops are never toggles. Completion is `POST /complete {completed, completedAt}`, importance
 *    is a PATCH of `isImportant`, so a replay after a lost response lands in the same state.
 *  - Creates carry a client id, so a replay returns the row the first attempt made.
 *  - A PATCH carries only the fields the user changed, so two devices editing different fields
 *    of one task both survive (last write to arrive wins per field).
 *  - Recurrence successors are never made here: the server makes them when the completion lands,
 *    and the next pull brings them.
 */

export type OpKind =
  | 'task.create' | 'task.patch' | 'task.complete' | 'task.delete' | 'task.move' | 'task.reorder' | 'task.bulk'
  | 'category.create' | 'category.patch' | 'category.delete' | 'category.move' | 'category.reorder'
  | 'tag.create' | 'tag.patch' | 'tag.delete'
  /** Undo of a delete: put back exactly these rows (a JSON backup of them). Never overwrites. */
  | 'library.restore';

export interface Op {
  kind: OpKind;
  /** The entity the op is about: a task, category or tag id. */
  entityId: string;
  payload: Record<string, unknown>;
  /** Shown in "deleted elsewhere" notices. */
  label?: string;
}

export interface HttpRequest {
  method: 'POST' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface HttpResult {
  status: number;
  json?: unknown;
}

/** Sends one request. Rejects only when the network failed (no HTTP answer at all). */
export type Transport = (req: HttpRequest) => Promise<HttpResult>;

type Payload = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---------------------------------------------------------------------------------------------
// op -> HTTP request
// ---------------------------------------------------------------------------------------------

export function toRequest(row: Pick<OutboxRow, 'kind' | 'entityId' | 'payload'>): HttpRequest {
  const p = row.payload as Payload;
  const via = (p.via ?? 'web') as string;
  switch (row.kind as OpKind) {
    case 'task.create':
      return {
        method: 'POST',
        url: p.parentId ? `/api/tasks/${p.parentId}/subtasks` : '/api/tasks',
        body: { ...p.input, id: p.id },
      };
    case 'task.patch':
      return { method: 'PATCH', url: `/api/tasks/${p.id}`, headers: { 'X-Tallyx-Via': via }, body: p.fields };
    case 'task.complete':
      return {
        method: 'POST',
        url: `/api/tasks/${p.id}/complete`,
        headers: { 'X-Tallyx-Via': via },
        body: { completed: p.completed, ...(p.completed && p.completedAt ? { completedAt: p.completedAt } : {}) },
      };
    case 'library.restore':
      return { method: 'POST', url: '/api/restore/json', body: { backup: p.backup } };
    case 'task.delete':
      return { method: 'DELETE', url: `/api/tasks/${p.id}` };
    case 'task.move':
      return { method: 'PATCH', url: `/api/tasks/${p.id}/move`, body: { newParentId: p.newParentId } };
    case 'task.reorder':
      return { method: 'PATCH', url: `/api/tasks/${p.parentId}/subtasks/reorder`, body: { subtaskIds: p.ids } };
    case 'task.bulk':
      return { method: 'POST', url: '/api/tasks/bulk', body: { taskIds: [p.id], action: p.action, ...(p.payload ? { payload: p.payload } : {}) } };
    case 'category.create':
      return { method: 'POST', url: '/api/categories', body: { ...p.input, id: p.id } };
    case 'category.patch':
      return { method: 'PATCH', url: `/api/categories/${p.id}`, body: p.fields };
    case 'category.delete':
      return { method: 'DELETE', url: `/api/categories/${p.id}` };
    case 'category.move':
      return { method: 'POST', url: `/api/categories/${p.id}/move`, body: { parentId: p.parentId } };
    case 'category.reorder':
      return { method: 'POST', url: '/api/categories/reorder', body: { items: p.items } };
    case 'tag.create':
      return { method: 'POST', url: '/api/tags', body: { ...p.input, id: p.id } };
    case 'tag.patch':
      return { method: 'PATCH', url: `/api/tags/${p.id}`, body: p.fields };
    case 'tag.delete':
      return { method: 'DELETE', url: `/api/tags/${p.id}` };
    default:
      throw new Error(`Unknown outbox op: ${String(row.kind)}`);
  }
}

// ---------------------------------------------------------------------------------------------
// op -> local copy
// ---------------------------------------------------------------------------------------------

const nowIso = () => new Date().toISOString();

async function descendantTaskIds(db: TallyxLocalDb, id: string): Promise<string[]> {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const c of await db.tasks.where('parentTaskId').equals(cur).toArray()) {
      if (!seen.has(c.id)) { seen.add(c.id); out.push(c.id); stack.push(c.id); }
    }
  }
  return out;
}

async function categoryDescendants(db: TallyxLocalDb, id: string): Promise<LocalCategory[]> {
  const out: LocalCategory[] = [];
  const seen = new Set<string>([id]);
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const c of await db.categories.where('parentId').equals(cur).toArray()) {
      if (!seen.has(c.id)) { seen.add(c.id); out.push(c); stack.push(c.id); }
    }
  }
  return out;
}

async function maxSortOrder(rows: { each(cb: (r: { sortOrder: number }) => void): Promise<unknown> }): Promise<number> {
  let max = 0;
  await rows.each((r) => { if (typeof r.sortOrder === 'number' && r.sortOrder > max) max = r.sortOrder; });
  return max;
}

/** Fields a PATCH may set, mapped onto the stored task row. */
function taskFieldPatch(fields: Payload, now: string): Partial<LocalTask> {
  const out: Payload = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (k === 'isCompleted' || k === 'completedAt') continue; // completion is its own op
    if (k === 'isArchived') { out.isArchived = !!v; out.archivedAt = v ? now : null; continue; }
    out[k] = v;
  }
  return out as Partial<LocalTask>;
}

async function applyComplete(db: TallyxLocalDb, p: Payload, now: string): Promise<void> {
  const t = await db.tasks.get(p.id);
  if (!t) return;
  const completed = !!p.completed;
  if (t.isCompleted === completed) return; // already there (also what a replay over a pulled row hits)
  const stamp = completed ? { isCompleted: true, completedAt: (p.completedAt as string | undefined) ?? now } : { isCompleted: false, completedAt: null };
  await db.tasks.put({ ...t, ...stamp, updatedAt: now });

  // The same parent/subtask rollups the server runs (toggleTaskComplete), so the list agrees
  // with itself until the next pull. Recurrence successors are NOT made here.
  const parentId = t.parentTaskId;
  if (parentId) {
    const parent = await db.tasks.get(parentId);
    const settings = parent?.subtaskSettings as { autoComplete?: boolean } | null | undefined;
    if (parent && settings?.autoComplete) {
      if (completed && !parent.isCompleted) {
        const siblings = await db.tasks.where('parentTaskId').equals(parentId).toArray();
        if (siblings.every((s) => s.id === t.id || s.isCompleted)) {
          await db.tasks.put({ ...parent, isCompleted: true, completedAt: stamp.completedAt as string, updatedAt: now });
        }
      } else if (!completed && parent.isCompleted) {
        await db.tasks.put({ ...parent, isCompleted: false, completedAt: null, updatedAt: now });
      }
    }
  } else if (completed) {
    const settings = t.subtaskSettings as { autoComplete?: boolean } | null | undefined;
    if (settings?.autoComplete !== false) {
      for (const c of await db.tasks.where('parentTaskId').equals(t.id).toArray()) {
        if (!c.isCompleted) await db.tasks.put({ ...c, isCompleted: true, completedAt: stamp.completedAt as string, updatedAt: now });
      }
    }
  }
}

async function applyBulk(db: TallyxLocalDb, p: Payload, now: string): Promise<void> {
  const t = await db.tasks.get(p.id);
  if (!t) return;
  const data = (p.payload ?? {}) as Payload;
  switch (p.action) {
    case 'archive': await db.tasks.put({ ...t, isArchived: true, archivedAt: now, updatedAt: now }); break;
    case 'setCategory': await db.tasks.put({ ...t, categoryId: data.categoryId || null, updatedAt: now }); break;
    case 'addTags': await db.tasks.put({ ...t, tagIds: [...new Set([...t.tagIds, ...((data.tagIds as string[]) ?? [])])], updatedAt: now }); break;
    case 'removeTags': {
      const drop = new Set((data.tagIds as string[]) ?? []);
      await db.tasks.put({ ...t, tagIds: t.tagIds.filter((id) => !drop.has(id)), updatedAt: now });
      break;
    }
    case 'setPriority': if (data.priority) await db.tasks.put({ ...t, priority: data.priority as string, updatedAt: now }); break;
    case 'setDifficulty': await db.tasks.put({ ...t, difficulty: (data.difficulty as string) || null, updatedAt: now }); break;
    case 'setDueDate': await db.tasks.put({ ...t, dueDate: (data.dueDate as string | null) ?? null, updatedAt: now }); break;
    default: break;
  }
}

interface Restorable {
  tasks: LocalTask[];
  categories: LocalCategory[];
  tags: LocalTag[];
}

/**
 * The same rules as the server's insert-only restore: a row that is already there stays as it is, a
 * subtask needs its parent, and a repeating series keeps one open instance.
 */
async function applyRestore(db: TallyxLocalDb, rows: Restorable): Promise<void> {
  for (const c of [...rows.categories].sort((a, b) => Number(a.depth ?? 0) - Number(b.depth ?? 0))) {
    if (!(await db.categories.get(c.id))) await db.categories.put({ ...c, rev: 0 });
  }
  for (const g of rows.tags) {
    if (!(await db.tags.get(g.id))) await db.tags.put({ ...g, rev: 0 });
  }
  const waiting = new Map(rows.tasks.map((t) => [t.id, t]));
  const place = async (t: LocalTask): Promise<void> => {
    waiting.delete(t.id);
    const parentId = t.parentTaskId as string | null;
    const parent = parentId ? waiting.get(parentId) : undefined;
    if (parent) await place(parent);
    if (await db.tasks.get(t.id)) return;
    if (parentId && !(await db.tasks.get(parentId))) return;
    if (t.recurrence && t.seriesId && !t.isCompleted && !t.isArchived
      && (await db.tasks.filter((r) => r.seriesId === t.seriesId && !r.isCompleted && !r.isArchived).first())) return;
    const categoryId = t.categoryId && (await db.categories.get(t.categoryId as string)) ? t.categoryId : null;
    const tagIds: string[] = [];
    for (const id of t.tagIds ?? []) if (await db.tags.get(id)) tagIds.push(id);
    await db.tasks.put({ ...t, rev: 0, categoryId, tagIds });
  };
  for (const t of [...waiting.values()]) if (waiting.has(t.id)) await place(t);
}

/**
 * Apply one op to the local copy. Idempotent and absolute: running it over a row the server has
 * already updated, or twice, leaves the same result. Runs inside the caller's transaction.
 */
export async function applyOpLocal(db: TallyxLocalDb, op: { kind: string; payload: Record<string, unknown> }, userId: string, now = nowIso()): Promise<void> {
  const p = op.payload as Payload;
  switch (op.kind as OpKind) {
    case 'task.create': {
      if (await db.tasks.get(p.id)) return; // the server's copy (or an earlier apply) is already here
      const i = (p.input ?? {}) as Payload;
      const order = (await maxSortOrder(db.tasks.toCollection())) + 1000;
      const row: LocalTask = {
        id: p.id, rev: 0, userId,
        categoryId: i.categoryId ?? null,
        title: String(i.title ?? '').trim(),
        notes: i.notes ?? null,
        dueDate: i.dueDate ?? null, dueTime: i.dueTime ?? null,
        reminderAt: i.reminderAt ?? null, duration: i.duration ?? null,
        priority: i.priority ?? 'none', difficulty: i.difficulty ?? null,
        isImportant: !!i.isImportant, isCompleted: false, completedAt: null,
        isArchived: false, archivedAt: null,
        recurrence: i.recurrence ?? null, seriesId: null, seriesEndedAt: null,
        sortOrder: order,
        parentTaskId: (p.parentId as string | null | undefined) ?? i.parentTaskId ?? null,
        subtaskSettings: i.subtaskSettings ?? null,
        createdAt: now, updatedAt: now,
        tagIds: [...((i.tagIds as string[] | undefined) ?? [])],
      };
      await db.tasks.put(row);
      return;
    }
    case 'task.patch': {
      const t = await db.tasks.get(p.id);
      if (!t) return;
      await db.tasks.put({ ...t, ...taskFieldPatch((p.fields ?? {}) as Payload, now), updatedAt: now });
      return;
    }
    case 'task.complete':
      return applyComplete(db, p, now);
    case 'library.restore':
      return applyRestore(db, p.backup as unknown as Restorable);
    case 'task.delete': {
      const ids = [p.id as string, ...(await descendantTaskIds(db, p.id))];
      await db.tasks.bulkDelete(ids);
      return;
    }
    case 'task.move': {
      const t = await db.tasks.get(p.id);
      if (t) await db.tasks.put({ ...t, parentTaskId: (p.newParentId as string | null) ?? null, updatedAt: now });
      return;
    }
    case 'task.reorder': {
      const ids = p.ids as string[];
      const rows = (await db.tasks.bulkGet(ids)).filter((r): r is LocalTask => !!r);
      const base = rows.length ? Math.min(...rows.map((r) => r.sortOrder)) : 0;
      await db.tasks.bulkPut(rows.map((r) => ({ ...r, sortOrder: base + ids.indexOf(r.id) * 1000, updatedAt: now })));
      return;
    }
    case 'task.bulk':
      return applyBulk(db, p, now);

    case 'category.create': {
      if (await db.categories.get(p.id)) return;
      const i = (p.input ?? {}) as Payload;
      const parent = i.parentId ? await db.categories.get(i.parentId) : undefined;
      const siblings = db.categories.where('parentId').equals(i.parentId ?? '');
      const sortOrder = (i.parentId ? await maxSortOrder(siblings) : await maxSortOrder(db.categories.filter((c) => c.parentId == null))) + 1000;
      const row: LocalCategory = {
        id: p.id, rev: 0, userId,
        parentId: i.parentId ?? null,
        name: String(i.name ?? '').trim(),
        color: i.color ?? '#4a7fb5',
        icon: i.icon ?? null,
        sortOrder,
        depth: parent ? (parent.depth as number) + 1 : 0,
        path: parent ? `${parent.path as string}/${parent.id}` : '',
        createdAt: now, updatedAt: now,
      };
      await db.categories.put(row);
      return;
    }
    case 'category.patch': {
      const c = await db.categories.get(p.id);
      if (c) await db.categories.put({ ...c, ...stripUndefined(p.fields), updatedAt: now });
      return;
    }
    case 'category.delete': {
      const doomed = [p.id as string, ...(await categoryDescendants(db, p.id)).map((c) => c.id)];
      await db.categories.bulkDelete(doomed);
      // Tasks keep existing; their category reference is cleared (ON DELETE SET NULL).
      const set = new Set(doomed);
      await db.tasks.filter((t) => t.categoryId != null && set.has(t.categoryId)).modify({ categoryId: null });
      return;
    }
    case 'category.move': {
      const c = await db.categories.get(p.id);
      if (!c) return;
      const newParent = p.parentId ? await db.categories.get(p.parentId) : undefined;
      if (p.parentId && !newParent) return; // the target is gone
      const depth = newParent ? (newParent.depth as number) + 1 : 0;
      const path = newParent ? `${newParent.path as string}/${newParent.id}` : '';
      const oldPrefix = `${c.path as string}/${c.id}`;
      const newPrefix = `${path}/${c.id}`;
      const delta = depth - (c.depth as number);
      for (const d of await categoryDescendants(db, c.id)) {
        await db.categories.put({ ...d, path: (d.path as string).replace(oldPrefix, newPrefix), depth: (d.depth as number) + delta, updatedAt: now });
      }
      await db.categories.put({ ...c, parentId: (p.parentId as string | null) ?? null, depth, path, updatedAt: now });
      return;
    }
    case 'category.reorder': {
      for (const item of p.items as Array<{ id: string; sortOrder: number }>) {
        const c = await db.categories.get(item.id);
        if (c) await db.categories.put({ ...c, sortOrder: item.sortOrder, updatedAt: now });
      }
      return;
    }

    case 'tag.create': {
      if (await db.tags.get(p.id)) return;
      const i = (p.input ?? {}) as Payload;
      const row: LocalTag = { id: p.id, rev: 0, userId, name: String(i.name ?? '').trim(), color: i.color ?? '#10b981', createdAt: now };
      await db.tags.put(row);
      return;
    }
    case 'tag.patch': {
      const g = await db.tags.get(p.id);
      if (g) await db.tags.put({ ...g, ...stripUndefined(p.fields) });
      return;
    }
    case 'tag.delete': {
      await db.tags.delete(p.id);
      await db.tasks.filter((t) => t.tagIds.includes(p.id)).modify((t) => { t.tagIds = t.tagIds.filter((x) => x !== p.id); });
      return;
    }
    default:
      return;
  }
}

function stripUndefined(o: unknown): Payload {
  const out: Payload = {};
  for (const [k, v] of Object.entries((o ?? {}) as Payload)) if (v !== undefined) out[k] = v;
  return out;
}

// ---------------------------------------------------------------------------------------------
// queue
// ---------------------------------------------------------------------------------------------

/**
 * Apply `ops` to the local copy and append them to the outbox in ONE transaction. Either both
 * happen or neither, so a crash can leave neither a queued op with no visible effect nor a
 * visible edit that will never be sent. No coalescing: ordered replay of absolute ops is
 * correct without it, and merging into an op that is mid-send would lose the merged fields.
 */
export async function enqueueOps(db: TallyxLocalDb, ops: Op[], userId: string): Promise<void> {
  await db.transaction('rw', db.tasks, db.categories, db.tags, db.outbox, async () => {
    const now = nowIso();
    for (const op of ops) {
      await applyOpLocal(db, op, userId, now);
      await db.outbox.add({
        kind: op.kind, entityId: op.entityId, payload: op.payload, label: op.label,
        createdAt: Date.now(), attempts: 0,
      });
    }
  });
}

/**
 * Re-apply every pending op on top of the rows a pull just wrote, so the user's view is always
 * "server state plus my unsent edits" and a pull can never undo them. Call it inside the same
 * transaction that applied the page.
 */
export async function reapplyPending(db: TallyxLocalDb, userId: string): Promise<void> {
  const rows = await db.outbox.orderBy('seq').toArray();
  for (const r of rows) await applyOpLocal(db, r, userId);
}

export async function pendingCount(db: TallyxLocalDb): Promise<number> {
  return db.outbox.count();
}

// ---------------------------------------------------------------------------------------------
// replay
// ---------------------------------------------------------------------------------------------

export interface DropNotice {
  row: OutboxRow;
  status: number;
  /** The task/category/tag was deleted elsewhere (HTTP 404), as opposed to refused (4xx). */
  gone: boolean;
}

export interface PushResult {
  sent: number;
  dropped: number;
  /** `auth`: a 401/403 holds the whole outbox. `retry`: a network error or 5xx; back off. */
  blocked?: 'auth' | 'account' | 'retry';
  /** With `blocked: 'retry'`: no response arrived at all (the network, not the server). */
  network?: boolean;
  error?: string;
  /** The local copy may now disagree with the server (a dropped op, a skipped bulk move). */
  needsResync: boolean;
}

export interface PushHooks {
  onDropped?: (n: DropNotice) => void;
  /** Called after a 2xx with the parsed body, e.g. to report skipped repeating tasks. */
  onSent?: (row: OutboxRow, json: unknown) => void;
}

const DEFINITIVE = new Set([400, 404, 409, 410, 413, 422]);

/**
 * Send the outbox in order, one op at a time, removing each only after the server answered.
 * An op the server refuses for good (404 gone, 400/409/410/422) is dropped with a notice; the
 * ops behind it still go. A retryable failure (network, 5xx, 429) stops the loop, so order is
 * kept, and leaves the op queued. A replay is safe: ids, absolute completion and PATCH make
 * every op idempotent.
 */
export async function pushOutbox(db: TallyxLocalDb, send: Transport, hooks: PushHooks = {}): Promise<PushResult> {
  const result: PushResult = { sent: 0, dropped: 0, needsResync: false };
  for (let guard = 0; guard < 100000; guard++) {
    const row = await db.outbox.orderBy('seq').first();
    if (!row) return result;

    let res: HttpResult;
    try {
      res = await send(toRequest(row));
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await db.outbox.update(row.seq!, { attempts: row.attempts + 1, lastError: error });
      return { ...result, blocked: 'retry', error, network: true };
    }

    const s = res.status;
    // The server refused because the session is another account. Keep the op and everything
    // behind it: it is not a refusal of the change itself.
    if (s === 409 && (res.json as { error?: string } | undefined)?.error === SESSION_MISMATCH) {
      return { ...result, blocked: 'account', error: 'Signed in as a different account' };
    }
    if (s >= 200 && s < 300) {
      await db.outbox.delete(row.seq!);
      result.sent++;
      hooks.onSent?.(row, res.json);
      const skipped = (res.json as { skipped?: unknown[] } | undefined)?.skipped;
      if (row.kind === 'task.bulk' && Array.isArray(skipped) && skipped.length) result.needsResync = true;
      continue;
    }
    if (s === 401 || s === 403) return { ...result, blocked: 'auth', error: `HTTP ${s}` };

    if (s === 404 && (row.kind === 'task.delete' || row.kind === 'category.delete' || row.kind === 'tag.delete')) {
      await db.outbox.delete(row.seq!); // already gone: the delete is done
      result.sent++;
      continue;
    }
    if (DEFINITIVE.has(s)) {
      await dropOp(db, row);
      result.dropped++;
      result.needsResync = true;
      hooks.onDropped?.({ row, status: s, gone: s === 404 });
      continue;
    }
    // 408, 429, 5xx and anything unexpected: retry later, keep order.
    const error = `HTTP ${s}`;
    await db.outbox.update(row.seq!, { attempts: row.attempts + 1, lastError: error });
    return { ...result, blocked: 'retry', error };
  }
  return result;
}

/** Remove a refused op, and the local row a refused create left that the server never had. */
async function dropOp(db: TallyxLocalDb, row: OutboxRow): Promise<void> {
  await db.transaction('rw', db.tasks, db.categories, db.tags, db.outbox, async () => {
    await db.outbox.delete(row.seq!);
    const id = row.entityId;
    if (row.kind === 'task.create') {
      const t = await db.tasks.get(id);
      if (t && t.rev === 0) await db.tasks.delete(id);
    } else if (row.kind === 'category.create') {
      const c = await db.categories.get(id);
      if (c && c.rev === 0) await db.categories.delete(id);
    } else if (row.kind === 'tag.create') {
      const g = await db.tags.get(id);
      if (g && g.rev === 0) await db.tags.delete(id);
    }
  });
}
