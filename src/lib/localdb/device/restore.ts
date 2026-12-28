import { createId } from '@paralleldrive/cuid2';
import type { BackupFile } from '@/lib/backup/snapshot';
import type { LocalCategory, LocalTag, LocalTask } from '../db';
import { DEVICE_USER_ID, type TallyxDeviceDb } from './db';
import { isUntouchedSample } from './samples';
import { AS_RESTORED, restoredValues } from '@/lib/devsync/asOf';
import { commitSynced } from '@/lib/devsync/localWrite';
import { isSyncedLibrary } from '@/lib/devsync/store';

/**
 * Restore a JSON backup into a device library. Same contract as the server restore
 * (src/lib/backup/restoreServer.ts), applied straight to the local database:
 *
 *  - only rows the library does not have are inserted; an id that already exists is left exactly
 *    as it is, so restoring the same file twice changes nothing the second time. The one exception
 *    is an example task still as it was written (a new library seeds them): it takes the file's state;
 *  - nothing is ever deleted;
 *  - a row keeps the file's `updatedAt`: restoring is not an edit, so it must not beat a later change
 *    made elsewhere when two libraries are joined (`devsync/bring.ts`);
 *  - an open recurring row whose series already has an open instance is skipped and counted, so a
 *    restore cannot double-generate a series;
 *  - a subtask whose parent is neither in the file nor in the library is skipped and counted.
 *
 * (restoreServer.ts is not imported: it opens the server database, which must never reach a
 * browser bundle.)
 */

export interface DeviceRestoreResult {
  inserted: { categories: number; tags: number; tasks: number };
  skipped: {
    existing: { categories: number; tags: number; tasks: number };
    invalid: number;
    recurrenceConflicts: number;
    orphanedSubtasks: number;
  };
}

type Row = Record<string, unknown>;
const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean => v === true || v === 1 || v === 'true';
const iso = (v: unknown): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const ymd = (v: unknown): string | null => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};
const json = (v: unknown): unknown => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return v;
};

/** Notes are rich-text JSON; the iPhone v1 snapshot stored plain text, which becomes one paragraph. */
function notesFrom(v: unknown): unknown {
  if (v === null || v === undefined || v === '') return null;
  if (isObj(v)) return v;
  if (typeof v === 'string') {
    try { const parsed = JSON.parse(v); if (isObj(parsed)) return parsed; } catch { /* plain text */ }
    return {
      root: {
        type: 'root', version: 1, direction: 'ltr', format: '', indent: 0,
        children: [{ type: 'paragraph', version: 1, direction: 'ltr', format: '', indent: 0,
          children: [{ type: 'text', version: 1, detail: 0, format: 0, mode: 'normal', style: '', text: v }] }],
      },
    };
  }
  return null;
}

/** A file's time, capped at now: one written by a wrong clock must not win every later merge. */
const notAfter = (at: string | null, now: string): string => (at && Date.parse(at) < Date.parse(now) ? at : now);

const sameTask = (a: LocalTask, b: LocalTask): boolean =>
  (Object.keys(b) as Array<keyof LocalTask>).every((k) => k === 'rev' || k === 'updatedAt' || JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));

export async function restoreBackupLocal(db: TallyxDeviceDb, backup: BackupFile): Promise<DeviceRestoreResult> {
  let result!: DeviceRestoreResult;
  const body = async () => { result = await restoreRows(db, backup); };
  // A relay library stamps and queues every restored row, in the same transaction, like any other write.
  if (await isSyncedLibrary(db)) await commitSynced(db, body);
  else await db.transaction('rw', db.tasks, db.categories, db.tags, async () => { result = await restoreRows(db, backup, true); });
  return result;
}

/** The restore itself, for a caller that already holds the write transaction (`devsync/bring.ts`). */
export async function restoreRows(db: TallyxDeviceDb, backup: BackupFile, unsynced = false): Promise<DeviceRestoreResult> {
  const result: DeviceRestoreResult = {
    inserted: { categories: 0, tags: 0, tasks: 0 },
    skipped: { existing: { categories: 0, tags: 0, tasks: 0 }, invalid: 0, recurrenceConflicts: 0, orphanedSubtasks: 0 },
  };
  const now = new Date().toISOString();

  // ---- categories (parents first) ----
  const catRows = (backup.categories as unknown[]).filter((c): c is Row & { id: string } => isObj(c) && !!str(c.id) && !!str(c.name));
  result.skipped.invalid += backup.categories.length - catRows.length;
  const catById = new Map(catRows.map((c) => [c.id, c]));
  const placed = new Map<string, { depth: number; path: string } | null>();
  const placeCategory = async (id: string, stack: Set<string>): Promise<{ depth: number; path: string } | null> => {
    if (placed.has(id)) return placed.get(id) ?? null;
    const c = catById.get(id);
    if (!c) {
      const r = await db.categories.get(id);
      const p = r ? { depth: Number(r.depth ?? 0), path: String(r.path ?? '') } : null;
      placed.set(id, p);
      return p;
    }
    if (stack.has(id)) return null; // a parent cycle: the member that closes it becomes a root
    stack.add(id);
    const parentId = str(c.parentId);
    const parent = parentId ? await placeCategory(parentId, stack) : null;
    const existing = await db.categories.get(id);
    let p: { depth: number; path: string };
    if (existing) {
      result.skipped.existing.categories++;
      p = { depth: Number(existing.depth ?? 0), path: String(existing.path ?? '') };
    } else {
      p = { depth: parent ? parent.depth + 1 : 0, path: parent ? `${parent.path}/${parentId}` : '' };
      const row: LocalCategory = {
        id, rev: 0, userId: DEVICE_USER_ID,
        parentId: parent ? parentId : null,
        name: String(c.name), color: str(c.color) ?? '#6366f1', icon: str(c.icon),
        sortOrder: num(c.sortOrder) ?? 0, depth: p.depth, path: p.path,
        createdAt: iso(c.createdAt) ?? now, updatedAt: notAfter(iso(c.updatedAt), now),
      };
      await db.categories.put(row);
      result.inserted.categories++;
    }
    placed.set(id, p);
    return p;
  };
  for (const c of catRows) await placeCategory(c.id, new Set());

  // ---- tags ----
  const tagRows = (backup.tags as unknown[]).filter((t): t is Row & { id: string } => isObj(t) && !!str(t.id) && !!str(t.name));
  result.skipped.invalid += backup.tags.length - tagRows.length;
  for (const t of tagRows) {
    if (await db.tags.get(t.id)) { result.skipped.existing.tags++; continue; }
    const row: LocalTag = { id: t.id, rev: 0, userId: DEVICE_USER_ID, name: String(t.name), color: str(t.color) ?? '#10b981', createdAt: iso(t.createdAt) ?? now };
    await db.tags.put(row);
    result.inserted.tags++;
  }

  // ---- tasks (parents first) ----
  const taskRows = (backup.tasks as unknown[]).filter((t): t is Row & { id: string } => isObj(t) && !!str(t.id) && !!str(t.title));
  result.skipped.invalid += backup.tasks.length - taskRows.length;
  const taskById = new Map(taskRows.map((t) => [t.id, t]));
  const done = new Map<string, boolean>(); // id -> present in the library afterwards
  const categoryOk = async (v: unknown) => { const k = str(v); return k && (await db.categories.get(k)) ? k : null; };
  const place = async (id: string, stack: Set<string>): Promise<boolean> => {
    if (done.has(id)) return done.get(id)!;
    const t = taskById.get(id);
    if (!t) { const has = !!(await db.tasks.get(id)); done.set(id, has); return has; }
    if (stack.has(id)) return false;
    stack.add(id);
    const parentId = str(t.parentTaskId);
    if (parentId && !(await place(parentId, stack))) {
      result.skipped.orphanedSubtasks++;
      done.set(id, false);
      return false;
    }
    const here = await db.tasks.get(id);
    const sample = !!here && isUntouchedSample(here);
    const keep = () => { result.skipped.existing.tasks++; done.set(id, true); return true; };
    if (here && !sample) return keep();

    const completed = bool(t.isCompleted);
    const archived = bool(t.isArchived);
    const recurrence = json(t.recurrence);
    // A recurring row with no series (older backups, rows made before series identity) gets one.
    const seriesId = str(t.seriesId) ?? (recurrence ? `ser_${createId()}` : null);
    if (recurrence && seriesId && !completed && !archived) {
      const open = await db.tasks.filter((r) => r.id !== id && r.seriesId === seriesId && !r.isCompleted && !r.isArchived).first();
      if (open) { result.skipped.recurrenceConflicts++; done.set(id, !!here); return !!here; }
    }
    const priority = ['high', 'medium', 'low', 'none'].includes(String(t.priority)) ? String(t.priority) : 'none';
    const tagIds: string[] = [];
    for (const k of new Set(Array.isArray(t.tagIds) ? (t.tagIds as unknown[]).filter((x): x is string => typeof x === 'string') : [])) {
      if (await db.tags.get(k)) tagIds.push(k);
    }
    const row: LocalTask = {
      id, rev: 0, userId: DEVICE_USER_ID,
      categoryId: await categoryOk(t.categoryId),
      title: String(t.title), notes: notesFrom(t.notes) as string | null,
      dueDate: ymd(t.dueDate), dueTime: str(t.dueTime), reminderAt: iso(t.reminderAt), duration: num(t.duration),
      priority, difficulty: ['easy', 'medium', 'hard'].includes(String(t.difficulty)) ? String(t.difficulty) : null,
      isImportant: bool(t.isImportant), isCompleted: completed, completedAt: iso(t.completedAt),
      isArchived: archived, archivedAt: iso(t.archivedAt),
      recurrence, seriesId, seriesEndedAt: iso(t.seriesEndedAt),
      sortOrder: num(t.sortOrder) ?? 0, parentTaskId: parentId,
      subtaskSettings: json(t.subtaskSettings),
      createdAt: iso(t.createdAt) ?? now, updatedAt: notAfter(iso(t.updatedAt), now),
      tagIds,
    };
    if (sample) {
      // An example that was never changed in the file stays one here, so it is not counted as the user's.
      if (t.updatedAt === t.createdAt) row.updatedAt = row.createdAt;
      if (sameTask(here, row)) return keep();
    }
    // With no sync history, this is all that says later which values were changed after the restore.
    await db.tasks.put(unsynced ? { ...row, [AS_RESTORED]: restoredValues(row as unknown as Row) } as LocalTask : row);
    result.inserted.tasks++;
    done.set(id, true);
    return true;
  };
  for (const t of taskRows) await place(t.id, new Set());
  return result;
}
