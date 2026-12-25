import { desktopLibraries, findRestorableBackup } from '@/lib/backup/desktopDir';
import type { BackupFile } from '@/lib/backup/snapshot';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { listLibraries } from '@/lib/localdb/device/meta';
import { hasNoOwnTasks } from '@/lib/localdb/device/samples';
import { isSyncedLibrary } from '@/lib/devsync/store';

export interface OfferStore { deviceDb: TallyxDeviceDb }

/**
 * The backup to offer, or null. Only when the app truly opened empty: its one library (a fresh one
 * after a lost database, or the same one with its tables gone) has no task, list or tag of the
 * user's own, and does not sync (a synced library gets its tasks from the other devices).
 */
export async function restorableFor({ deviceDb }: OfferStore): Promise<BackupFile | null> {
  if ((await listLibraries()).length !== 1 || (await isSyncedLibrary(deviceDb))) return null;
  if (!(await hasNoOwnTasks(deviceDb)) || (await deviceDb.categories.count()) + (await deviceDb.tags.count()) > 0) return null;
  return (await findRestorableBackup(await desktopLibraries()))?.backup ?? null;
}
