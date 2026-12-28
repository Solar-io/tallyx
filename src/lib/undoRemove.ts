import { toast } from 'sonner';
import type { QueryClient } from '@tanstack/react-query';
import { buildBackup, RESTORE_URL, type BackupFile, type BackupRows } from '@/lib/backup/snapshot';
import { getActiveEngine, readLocal } from '@/lib/localdb/engine';
import { commit, getWriteContext, restThenPull } from '@/lib/localdb/writes';
import type { Op } from '@/lib/localdb/outbox';

/**
 * Undo for delete, archive and completing several tasks. A delete takes a copy of exactly the rows it is about to remove,
 * from the local copy; Undo writes them back with their own ids through the same write path as any
 * other change (device library, synced library or server outbox). The server takes them through the
 * insert-only JSON restore, so an Undo can never overwrite or duplicate a row.
 */

export interface Removed {
  rows: BackupFile;
  /** Tasks that a list delete took out of their list. */
  relink: Array<{ taskId: string; categoryId: string }>;
}

export const UNDO_MS = 10_000;

/** Tasks deleted here, with what their Undo would write back (null: that delete has no Undo). */
const deletedHere = new Map<string, Removed | null>();

export function noteDeleted(ids: string[], removed: Removed | null): void {
  for (const id of ids) deletedHere.set(id, removed);
  for (const t of removed?.rows.tasks ?? []) deletedHere.set(t.id, removed);
}

/** The delete failed: the tasks are still there, so their save errors are news again. */
export function forgetDeleted(ids: string[], removed: Removed | null): void {
  for (const id of ids) deletedHere.delete(id);
  for (const t of removed?.rows.tasks ?? []) deletedHere.delete(t.id);
}

/**
 * An editor can still save a task the user has just deleted (it saves as it closes). Puts the typed
 * text on the copy Undo writes back. True: the task was deleted here, so a failed save is no news.
 */
export function keepTypedForUndo(id: string, data: { title?: unknown; notes?: unknown }): boolean {
  const row = deletedHere.get(id)?.rows.tasks.find((t) => t.id === id);
  if (row && data.title !== undefined) row.title = data.title as string;
  if (row && data.notes !== undefined) row.notes = data.notes;
  return deletedHere.has(id) && Object.keys(data).every((k) => k === 'title' || k === 'notes');
}

/** The local copy, waiting briefly for the first pull of a browser new to a server. */
async function localRows(): Promise<BackupRows | null> {
  const first = await readLocal();
  if (first) return first;
  const engine = getActiveEngine();
  if (!engine) return null;
  await Promise.race([engine.kick('write'), new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
  return readLocal();
}

/** `ids` and every subtask under them (a delete takes the whole subtree). Null: no local copy yet. */
export async function captureTasks(ids: string[]): Promise<Removed | null> {
  const local = await localRows();
  if (!local) return null;
  const doomed = new Set(ids);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of local.tasks) {
      const parent = t.parentTaskId as string | null | undefined;
      if (parent && doomed.has(parent) && !doomed.has(t.id)) { doomed.add(t.id); grew = true; }
    }
  }
  const tasks = local.tasks.filter((t) => doomed.has(t.id));
  return { rows: buildBackup({ tasks, categories: [], tags: [] }, new Date()), relink: [] };
}

/** A list, its sublists, and which tasks were in them. */
export async function captureList(id: string): Promise<Removed | null> {
  const local = await localRows();
  if (!local) return null;
  const doomed = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of local.categories) {
      const parent = c.parentId as string | null | undefined;
      if (parent && doomed.has(parent) && !doomed.has(c.id)) { doomed.add(c.id); grew = true; }
    }
  }
  const relink = local.tasks
    .filter((t) => doomed.has(t.categoryId as string))
    .map((t) => ({ taskId: t.id, categoryId: t.categoryId as string }));
  const categories = local.categories.filter((c) => doomed.has(c.id));
  return { rows: buildBackup({ tasks: [], categories, tags: [] }, new Date()), relink };
}

export async function restoreRemoved({ rows, relink }: Removed): Promise<void> {
  // Back again: a save that fails from here on is a real failure.
  for (const t of rows.tasks) deletedHere.delete(t.id);
  const ctx = await getWriteContext();
  if (ctx) {
    const snap = await ctx.store.snapshot();
    const ops: Op[] = [{ kind: 'library.restore', entityId: (rows.tasks[0] ?? rows.categories[0]).id, payload: { backup: JSON.parse(JSON.stringify(rows)) } }];
    for (const { taskId, categoryId } of relink) {
      const now = snap?.tasks.find((t) => t.id === taskId);
      // Gone since, or put in another list since: leave it alone.
      if (!now || (now.categoryId && now.categoryId !== categoryId)) continue;
      ops.push({ kind: 'task.patch', entityId: taskId, payload: { id: taskId, fields: { categoryId }, via: 'web' } });
    }
    await commit(ctx, ops);
    return;
  }
  await restThenPull(async () => {
    const send = async (url: string, method: string, body: unknown) => {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error('The server refused');
    };
    await send(RESTORE_URL, 'POST', { backup: rows });
    for (const { taskId, categoryId } of relink) await send(`/api/tasks/${taskId}`, 'PATCH', { categoryId });
  });
}

/** The message after a delete or an archive, with its Undo button. */
export function offerUndo(queryClient: QueryClient, message: string, undo: () => Promise<void>): void {
  toast(message, {
    duration: UNDO_MS,
    action: {
      label: 'Undo',
      onClick: () => {
        undo()
          .catch((error: unknown) => {
            console.error('Undo failed:', error);
            toast.error('Could not undo', { description: error instanceof Error ? error.message : undefined });
          })
          // Lists, counts, subtask progress and sidebar all change; an Undo is rare enough to refetch them all.
          .finally(() => void queryClient.invalidateQueries());
      },
    },
  });
}

/** "Deleted “x”", "Deleted “x” and 2 subtasks", "Deleted 3 tasks". */
export function deletedMessage(removed: Removed, picked: number): string {
  const { tasks } = removed.rows;
  if (picked !== 1) return `Deleted ${tasks.length} tasks`;
  const ids = new Set(tasks.map((t) => t.id));
  const top = tasks.find((t) => !ids.has(t.parentTaskId as string)) ?? tasks[0];
  const under = tasks.length - 1;
  return `Deleted “${String(top?.title ?? 'task')}”${under ? ` and ${under} subtask${under === 1 ? '' : 's'}` : ''}`;
}

/** Which of `ids` an archive is about to change, so Undo leaves earlier archives alone. */
export async function toBeArchived(ids: string[]): Promise<string[]> {
  const local = await readLocal();
  if (!local) return ids;
  const already = new Set(local.tasks.filter((t) => t.isArchived).map((t) => t.id));
  return ids.filter((id) => !already.has(id));
}

/**
 * What completing `ids` is about to change: `picked` of them are open, and `ids` is every open
 * task it may complete (those, their subtasks, and a parent its last subtask finishes), so Undo
 * leaves earlier completions alone. Parents come first: reopening a subtask reopens its parent by
 * itself, and then a repeating parent would keep its next copy. Null: no local copy yet.
 */
export async function toBeCompleted(ids: string[]): Promise<{ picked: number; ids: string[] } | null> {
  const local = await localRows();
  if (!local) return null;
  const picked = new Set(ids);
  const parents = new Set(local.tasks.filter((t) => picked.has(t.id)).map((t) => t.parentTaskId));
  const open = local.tasks.filter((t) => !t.isCompleted);
  const touched = open.filter((t) => picked.has(t.id) || picked.has(t.parentTaskId as string) || parents.has(t.id));
  touched.sort((a, b) => Number(!!a.parentTaskId) - Number(!!b.parentTaskId));
  return { picked: open.filter((t) => picked.has(t.id)).length, ids: touched.map((t) => t.id) };
}

export async function unarchiveTasks(ids: string[]): Promise<void> {
  const ctx = await getWriteContext();
  if (ctx) {
    await commit(ctx, ids.map((id): Op => ({ kind: 'task.patch', entityId: id, payload: { id, fields: { isArchived: false }, via: 'web' } })));
    return;
  }
  await restThenPull(async () => {
    for (const id of ids) {
      const res = await fetch(`/api/tasks/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isArchived: false }),
      });
      if (!res.ok) throw new Error('The server refused');
    }
  });
}
