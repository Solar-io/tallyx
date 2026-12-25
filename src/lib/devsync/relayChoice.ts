import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { listLibraries, readDeviceMeta, writeDeviceMeta } from '@/lib/localdb/device/meta';
import { isSyncedLibrary, writeRelayUrl } from './store';

/**
 * Once, on the first run of a version that offers a relay by itself: write down what each synced
 * library on this device uses now. A library with no recorded relay used the one in
 * tallyx-config.json, or, when the file named none, no relay at all (it syncs over the local
 * network only). Without this, the built-in relay would become the second kind's relay.
 */
const DONE = 'relayChoiceRecorded';

export async function recordRelayChoices(fileRelayUrl: string | undefined): Promise<void> {
  if (typeof indexedDB === 'undefined' || (await readDeviceMeta<boolean>(DONE))) return;
  for (const lib of await listLibraries()) {
    const db = new TallyxDeviceDb(lib.libraryId);
    try {
      if ((await isSyncedLibrary(db)) && (await db.ds.get('relayUrl')) === undefined) {
        await writeRelayUrl(db, fileRelayUrl ?? null);
      }
    } finally {
      db.close();
    }
  }
  await writeDeviceMeta(DONE, true);
}
