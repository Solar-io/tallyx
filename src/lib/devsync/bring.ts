import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import { isUntouchedSample, SAMPLE_PREFIX } from '@/lib/localdb/device/samples';
import { buildBackup, type BackupRows } from '@/lib/backup/snapshot';

/**
 * "Bring the tasks on this device too": copy the tasks of the library in use before a join into the
 * joined one. Insert-only (a restore), so it can run again after an interruption, and the old library
 * is left as it is.
 */
export async function bringTasks(fromId: string, toId: string): Promise<number> {
  const from = new TallyxDeviceDb(fromId);
  let rows: BackupRows;
  try {
    const [tasks, categories, tags] = await Promise.all([from.tasks.toArray(), from.categories.toArray(), from.tags.toArray()]);
    // Examples keep fixed ids, which the other library may use for its own: an edited one gets an id of its own.
    const own = tasks.filter((t) => !isUntouchedSample(t));
    const renamed = (id: string | null): string | null => (id?.startsWith(SAMPLE_PREFIX) ? `${id}_${fromId}` : id);
    rows = {
      tasks: own.map((t) => ({ ...t, id: renamed(t.id)!, parentTaskId: renamed(t.parentTaskId) })),
      categories: categories as unknown as BackupRows['categories'],
      tags: tags as unknown as BackupRows['tags'],
    };
  } finally {
    from.close();
  }
  const to = new TallyxDeviceDb(toId);
  try {
    return (await restoreBackupLocal(to, buildBackup(rows, new Date()))).inserted.tasks;
  } finally {
    to.close();
  }
}
