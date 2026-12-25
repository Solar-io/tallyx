import Dexie from 'dexie';
import { getActiveBackupManager } from '@/lib/backup/manager';
import { backupFileName, buildBackup, type BackupRows } from '@/lib/backup/snapshot';
import { getActiveLibraryId } from '@/lib/localdb/device/meta';
import { DEVICE_DB_PREFIX, META_DB_NAME } from '@/lib/localdb/device/db';
import { DeviceStore } from '@/lib/localdb/device/store';
import { LocalStore, type FeedPage } from '@/lib/localdb/store';
import { saveTextFile } from '@/lib/saveFile';
import { accountDbNames } from './startClean';

async function rowsOf(store: LocalStore): Promise<BackupRows | null> {
  try {
    const snap = await store.snapshot();
    return snap ? { tasks: snap.tasks, categories: snap.categories, tags: snap.tags } : null;
  } finally {
    store.db.close();
  }
}

/** The tasks stored on this device, read without the running app (it may be the thing that broke). */
async function storedRows(): Promise<BackupRows[]> {
  const out: BackupRows[] = [];
  if (await Dexie.exists(META_DB_NAME)) {
    const id = await getActiveLibraryId();
    if (id && (await Dexie.exists(`${DEVICE_DB_PREFIX}${id}`))) {
      const rows = await rowsOf(new DeviceStore(id));
      if (rows) out.push(rows);
    }
  }
  const noFeed = async (): Promise<FeedPage> => { throw new Error('offline read'); };
  for (const name of await accountDbNames()) {
    const rows = await rowsOf(new LocalStore(name.slice('tallyx-'.length), noFeed));
    if (rows) out.push(rows);
  }
  return out;
}

/** Save a backup file of what is on this device. False when there is nothing to save. */
export async function backupNow(): Promise<boolean> {
  const manager = getActiveBackupManager();
  if (manager) return manager.download();
  const all = await storedRows();
  if (all.length === 0) return false;
  const rows: BackupRows = {
    tasks: all.flatMap((r) => r.tasks),
    categories: all.flatMap((r) => r.categories),
    tags: all.flatMap((r) => r.tags),
  };
  const now = new Date();
  saveTextFile(backupFileName(now), JSON.stringify(buildBackup(rows, now)), 'application/json');
  return true;
}
