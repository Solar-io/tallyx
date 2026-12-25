import Dexie from 'dexie';
import { META_DB_NAME, DEVICE_DB_PREFIX, TallyxDeviceDb } from './db';
import { listLibraries } from './meta';
import { hasNoOwnTasks } from './samples';

/**
 * Where a browser keeps its tasks on a no-login server (TALLYX_AUTH=none). Normally the server.
 * The exception is a browser that already holds a device library with something in it (the web app
 * used to run in device mode against these servers): it stays on that library, so its tasks do not
 * vanish from view. Decided once per browser and remembered.
 */

export type NoLoginStore = 'server' | 'device';

export const NO_LOGIN_STORE_KEY = 'tallyx:noLoginStore';

/** Used when localStorage is unavailable or the library could not be read: lasts this page only. */
let memo: NoLoginStore | null = null;

export function readNoLoginStore(): NoLoginStore | null {
  try {
    const v = localStorage.getItem(NO_LOGIN_STORE_KEY);
    if (v === 'server' || v === 'device') return v;
  } catch {
    /* storage unavailable */
  }
  return memo;
}

async function holdsDeviceLibrary(): Promise<boolean> {
  if (!(await Dexie.exists(META_DB_NAME))) return false;
  for (const lib of await listLibraries()) {
    // Named or synced libraries were set up on purpose, even when empty.
    if (lib.name || lib.mailboxId || lib.joining) return true;
    if (!(await Dexie.exists(`${DEVICE_DB_PREFIX}${lib.libraryId}`))) continue;
    const db = new TallyxDeviceDb(lib.libraryId);
    try {
      if (!(await hasNoOwnTasks(db)) || (await db.categories.count()) + (await db.tags.count()) > 0) return true;
    } finally {
      db.close();
    }
  }
  return false;
}

export async function settleNoLoginStore(): Promise<NoLoginStore> {
  const known = readNoLoginStore();
  if (known) return known;
  let store: NoLoginStore;
  try {
    store = (await holdsDeviceLibrary()) ? 'device' : 'server';
  } catch {
    memo = 'device'; // cannot tell: keep showing this browser's library, and look again next load
    return memo;
  }
  memo = store;
  try {
    localStorage.setItem(NO_LOGIN_STORE_KEY, store);
  } catch {
    /* storage unavailable */
  }
  return store;
}

/** Test seam. */
export function resetNoLoginStoreMemo(): void {
  memo = null;
}
