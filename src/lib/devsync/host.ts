import { deriveKeys, generateLibraryKey } from './core';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { DEFAULT_LIBRARY_NAME, updateLibrary } from '@/lib/localdb/device/meta';
import type { LanHostControl } from '@/lib/desktop/lanHost';
import { announceRestart } from './announce';
import { isLocalHost } from './pairing';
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

export class WebAddressError extends Error {
  constructor() {
    super('A web address looks like https://tasks.example.com, with nothing after the host or port. Plain http works only for this computer or one on this network.');
    this.name = 'WebAddressError';
  }
}

/**
 * A browser origin (`scheme://host[:port]`) as the browser will send it, or a WebAddressError. Plain
 * http only for a loopback, private or `.local` host, as for a host address (`validateLanUrl`).
 */
export function webOrigin(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new WebAddressError();
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.search || u.hash
    || u.pathname !== '/' || !/^([a-z0-9._-]+|\[[0-9a-f:.]+\])$/.test(u.hostname)
    || (u.protocol === 'http:' && !isLocalHost(u.hostname))) throw new WebAddressError();
  return u.origin;
}

/**
 * The web pages allowed to sync with this computer's host. The engine restarts the listener with the
 * new list; turning hosting off and on keeps it.
 */
export async function setHostOrigins(db: TallyxDeviceDb, origins: string[]): Promise<void> {
  const host = await readLanHost(db);
  if (!host) return;
  await writeLanHost(db, { ...host, origins: [...new Set(origins.map(webOrigin))] });
  announceRestart(db.libraryId);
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
  const origins = before?.origins ?? [];
  const started = await control.start({ mailboxId: keys.mailboxId, authKey: keys.authKey, port: before?.port ?? 0, origins });
  if (!synced) {
    const name = o.name?.trim() || DEFAULT_LIBRARY_NAME;
    await seedLibrary(db, { key, name });
    await writeRelayUrl(db, null);
    await updateLibrary(db.libraryId, { mailboxId: keys.mailboxId, name });
  }
  await writeLanHost(db, {
    on: true, port: started.port, name: started.name,
    ...(before && before.port !== started.port ? { moved: true } : {}),
    ...(origins.length ? { origins } : {}),
  });
  await writeLanUrl(db, hostLoopbackUrl(started.port));
  announceRestart(db.libraryId);
}

export async function turnOffHosting(db: TallyxDeviceDb, control: LanHostControl): Promise<void> {
  const host = await readLanHost(db);
  if (!host) return;
  await control.stop();
  await writeLanHost(db, { on: false, port: host.port, name: host.name, ...(host.origins ? { origins: host.origins } : {}) });
  await writeLanUrl(db, undefined);
  announceRestart(db.libraryId);
}
