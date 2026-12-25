import Dexie from 'dexie';
import { setActiveBackupManager, getActiveBackupManager } from '@/lib/backup/manager';
import { getActiveEngine, setActiveEngine } from '@/lib/localdb/engine';
import { DEVICE_DB_PREFIX, META_DB_NAME } from '@/lib/localdb/device/db';
import { createLibrary, getActiveLibraryId, setActiveLibrary, updateLibrary } from '@/lib/localdb/device/meta';
import { logEvent } from '@/lib/log/appLog';
import { LAYOUT_KEY } from '@/stores/layoutStore';

/**
 * "Start clean": a way out when the app on this device is in a bad state.
 *
 *  - A device library is SET ASIDE, never deleted: a new empty library becomes the active one and
 *    the old one stays listed under Settings > Where your tasks live. Nothing is written into the
 *    old library, so no delete can ever sync to another device.
 *  - A server account's local copy is only a cache of the server, so it is removed and downloaded
 *    again. Deleting the database sends nothing. Edits it had not sent yet are lost, which the
 *    confirmation says (see countUnsyncedEdits).
 *  - View settings are reset. The layout stays as the person set it (unless what is stored cannot
 *    be read), and backups, note drafts and sign-in are left alone.
 */
export const PREFERENCE_KEYS = ['tallyx-ui', 'tallyx-theme'];

export async function accountDbNames(): Promise<string[]> {
  return (await Dexie.getDatabaseNames()).filter(
    (n) => n.startsWith('tallyx-') && !n.startsWith(DEVICE_DB_PREFIX) && n !== META_DB_NAME,
  );
}

async function setAsideLibrary(now: Date): Promise<void> {
  if (!(await Dexie.exists(META_DB_NAME))) return;
  try {
    const current = await getActiveLibraryId();
    if (!current) return;
    const fresh = await createLibrary();
    // Dropping the mailbox lets the same sync code be joined again as a new download,
    // instead of switching back to the library that was set aside.
    await updateLibrary(current, { name: `Set aside ${now.toLocaleString()}`, mailboxId: undefined });
    await setActiveLibrary(fresh.libraryId);
  } catch (error) {
    // The list of libraries itself is unreadable. Only that list is removed; the task databases stay.
    logEvent('open-failed', { error });
    await Dexie.delete(META_DB_NAME);
  }
}

/** The caller reloads the page afterwards. */
export async function startClean(now = new Date()): Promise<void> {
  logEvent('start-clean');
  getActiveEngine()?.stop();
  getActiveEngine()?.store.db.close();
  setActiveEngine(null);
  getActiveBackupManager()?.stop();
  setActiveBackupManager(null);
  await setAsideLibrary(now);
  for (const name of await accountDbNames()) {
    // A delete blocked by another open tab finishes when that tab closes.
    await Promise.race([Dexie.delete(name), new Promise<void>((r) => setTimeout(r, 3_000))]);
  }
  for (const key of PREFERENCE_KEYS) localStorage.removeItem(key);
  try {
    JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null');
  } catch {
    localStorage.removeItem(LAYOUT_KEY);
  }
}
