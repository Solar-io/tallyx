import { createId } from '@paralleldrive/cuid2';
import { applyOpLocal, type Op } from '../outbox';
import type { LocalTask } from '../db';
import type { TallyxDeviceDb } from './db';
import { retractSuccessorLocal, spawnSuccessorLocal } from './spawn';
import { commitSynced } from '@/lib/devsync/localWrite';
import { isSyncedLibrary } from '@/lib/devsync/store';

/**
 * The `device` write backend's commit (OSS_DEVICE_FIRST_PLAN 5.1): apply the ops straight to the
 * library, in ONE Dexie transaction, with nothing queued for a server (there is none).
 *
 * On top of the shared op applier it does what the server does for a completion: creating a
 * recurring task gives it a series, completing one creates its successor, un-completing retracts
 * it. Only `writes.ts` reaches this, and only for an engine whose backend is `device`.
 *
 * A relay library (one with a `ds.state` row) runs the same body inside `commitSynced`, which in
 * the same transaction stamps field HLCs and `alive` registers for every row the body touched and
 * queues the changes for the relay (B2_DESIGN section 2). The spawn still happens only here, on
 * the device where the user acted; `src/lib/devsync` never imports it. A library with no `ds.state`
 * takes the unchanged device-only path.
 */
export async function commitDeviceOps(db: TallyxDeviceDb, ops: Op[], userId: string): Promise<void> {
  if (ops.length === 0) return;
  const body = async () => { await applyDeviceOps(db, ops, userId); };
  if (await isSyncedLibrary(db)) {
    await commitSynced(db, body);
    return;
  }
  await db.transaction('rw', db.tasks, db.categories, db.tags, db.tombstones, body);
}

async function applyDeviceOps(db: TallyxDeviceDb, ops: Op[], userId: string): Promise<void> {
  const now = new Date().toISOString();
  for (const op of ops) {
    if (op.kind === 'task.complete') {
      await completeWithSuccessor(db, op, userId, now);
      continue;
    }
    const before = op.kind === 'task.patch' ? await db.tasks.get(op.payload.id as string) : undefined;
    await applyOpLocal(db, op, userId, now);
    // Every write that can SET recurrence (create, duplicate = create, an edit in the detail
    // panel = patch) leaves the row in a series; clearing it ends the series, as on the server.
    if (op.kind === 'task.create' || op.kind === 'task.patch') await settleSeries(db, op.payload.id as string, before, now);
  }
}

/**
 * A recurring task belongs to a series (createTask mints `ser_<id>` on the server). Without one
 * the successor would get a random id and un-complete could not find it. Clearing the rule on a
 * row that had one is the explicit end-of-series signal.
 */
async function settleSeries(db: TallyxDeviceDb, id: string, before: LocalTask | undefined, now: string): Promise<void> {
  const t = await db.tasks.get(id);
  if (!t) return;
  if (t.recurrence && !t.seriesId) {
    await db.tasks.put({ ...t, seriesId: `ser_${createId()}` });
  } else if (!t.recurrence && before?.recurrence && !t.seriesEndedAt) {
    await db.tasks.put({ ...t, seriesEndedAt: now });
  }
}

async function completeWithSuccessor(db: TallyxDeviceDb, op: Op, userId: string, now: string): Promise<void> {
  const id = op.payload.id as string;
  const before = (await db.tasks.get(id)) as LocalTask | undefined;
  await applyOpLocal(db, op, userId, now);
  const after = (await db.tasks.get(id)) as LocalTask | undefined;
  if (!before || !after) return;
  if (!before.isCompleted && after.isCompleted) {
    await spawnSuccessorLocal(db, before, (after.completedAt as string | null) ?? now, now);
  } else if (before.isCompleted && !after.isCompleted) {
    await retractSuccessorLocal(db, before, now);
  }
}
