import { deriveKeys, generateLibraryKey } from './core';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { DEFAULT_LIBRARY_NAME, updateLibrary } from '@/lib/localdb/device/meta';
import type { LanHostControl } from '@/lib/desktop/lanHost';
import { announceRestart } from './announce';
import { seedLibrary } from './seed';
import {
  hostLoopbackUrl, isSyncedLibrary, readLanHost, readLanUrl, readLibraryKey, writeLanHost, writeLanUrl, writeRelayUrl,
} from './store';

/**
 * "Sync through this Mac": this computer is the library's local network host (devsync spec 8.12),
 * and also one of its clients, over loopback. Turning it on for a library that does not sync yet
 * makes a key and no relay (LAN only, as when joining an iPhone's code); a library that syncs
 * through a relay keeps doing so and gains the host. Turning it off keeps the key and the port, so
 * turning it on again brings the paired devices back without a new code.
 */

export class OtherHostError extends Error {
  constructor() {
    super('This library already syncs through another device on your network. Only one device hosts a library.');
    this.name = 'OtherHostError';
  }
}

/** Returns once the host is listening; the caller then tells the app its library changed. */
export async function turnOnHosting(db: TallyxDeviceDb, control: LanHostControl, o: { name?: string } = {}): Promise<void> {
  const before = await readLanHost(db);
  if (!before && (await readLanUrl(db))) throw new OtherHostError();
  const synced = await isSyncedLibrary(db);
  const key = synced ? await readLibraryKey(db) : generateLibraryKey();
  if (!key) throw new Error('The sync key of this library could not be read');
  const keys = await deriveKeys(key);
  // First the listener: if it cannot start, nothing about the library changes.
  const started = await control.start({ mailboxId: keys.mailboxId, authKey: keys.authKey, port: before?.port ?? 0 });
  if (!synced) {
    const name = o.name?.trim() || DEFAULT_LIBRARY_NAME;
    await seedLibrary(db, { key, name });
    await writeRelayUrl(db, null);
    await updateLibrary(db.libraryId, { mailboxId: keys.mailboxId, name });
  }
  await writeLanHost(db, {
    on: true, port: started.port, name: started.name,
    ...(before && before.port !== started.port ? { moved: true } : {}),
  });
  await writeLanUrl(db, hostLoopbackUrl(started.port));
  announceRestart(db.libraryId);
}

export async function turnOffHosting(db: TallyxDeviceDb, control: LanHostControl): Promise<void> {
  const host = await readLanHost(db);
  if (!host) return;
  await control.stop();
  await writeLanHost(db, { on: false, port: host.port, name: host.name });
  await writeLanUrl(db, undefined);
  announceRestart(db.libraryId);
}
