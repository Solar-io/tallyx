import { currentRelayUrl } from '@/lib/config/tallyxConfig';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { listLibraries } from '@/lib/localdb/device/meta';
import { deriveKeys } from '@/lib/devsync/core';
import { readPairingCode, sameUrl, type ReadPairingCode } from '@/lib/devsync/pairing';
import { transportChanges, type TransportChanges } from '@/lib/devsync/codeTransports';
import { getPairingCode } from '@/lib/devsync/relay';
import { effectiveRelay, readLanHost, readLanUrl } from '@/lib/devsync/store';

/**
 * Small glue between the Settings screens and the relay seams (src/lib/devsync). Nothing here
 * stores, logs or returns a library key; a recovery code only ever goes back to the caller.
 */

/** Open the library's own database for one action, and close it after. */
export async function withLibraryDb<T>(libraryId: string, fn: (db: TallyxDeviceDb) => Promise<T>): Promise<T> {
  const db = new TallyxDeviceDb(libraryId);
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** The relay a library talks to: its recorded one, else this app's configured relay. */
export const effectiveRelayUrl = effectiveRelay;

/** The recovery code to show for a library that syncs: it names the library's relay and local network host. */
export async function pairingCodeFor(db: TallyxDeviceDb, configRelay: string | undefined): Promise<string> {
  const relay = await effectiveRelayUrl(db, configRelay);
  if (!relay && !(await readLanHost(db)) && !(await readLanUrl(db))) throw new Error('This library has no sync service to pair through');
  return getPairingCode(db, relay ? { relayUrl: relay } : {});
}

/** "relay.example.org" (plus the port and path when they matter), for showing a relay to a person. */
export function relayLabel(url: string): string {
  try {
    const u = new URL(currentRelayUrl(url.replace(/\/+$/, '')));
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.host}${path}`;
  } catch {
    return url;
  }
}

export interface CheckedJoinCode {
  /** Absent for a LAN-only code on a device with no relay. */
  relayUrl?: string;
  /** The code's local network host (`http://host:port`), when it names one. */
  lanUrl?: string;
  /**
   * Set when the person must see the full address and continue before anything is written: a relay other
   * than the app's own, a local network host, or a change to a library's relay (B2's rule: never switch silently).
   */
  confirm?: TransportChanges;
  /** The code names a relay other than this app's own, or a local network host: bring tasks only if ticked. */
  foreign: boolean;
}

/**
 * Decode a typed, pasted or scanned code (throws JoinCodeError) and say what to confirm. A relay other than
 * the app's own, and any local network host, is confirmed every time; nothing about an earlier join is
 * remembered. A library already here also confirms a change from its own relay.
 */
export async function checkJoinCode(code: string, ownRelayUrl: string | undefined, hostUrl?: string): Promise<CheckedJoinCode> {
  const read = await readPairingCode(code, ownRelayUrl, hostUrl);
  const held = await libraryHolding(read.key);
  const changes = held ? await transportChangesIn(held, read, ownRelayUrl) : {};
  const otherRelay = read.relayUrl !== undefined && !(ownRelayUrl && sameUrl(ownRelayUrl, read.relayUrl)) ? read.relayUrl : undefined;
  const relayUrl = otherRelay ?? changes.relayUrl;
  const needed: TransportChanges = { ...(relayUrl ? { relayUrl } : {}), ...(read.lanUrl ? { lanUrl: read.lanUrl } : {}) };
  return {
    foreign: otherRelay !== undefined || read.lanUrl !== undefined,
    ...(read.relayUrl ? { relayUrl: read.relayUrl } : {}),
    ...(read.lanUrl ? { lanUrl: read.lanUrl } : {}),
    ...(needed.relayUrl || needed.lanUrl ? { confirm: needed } : {}),
  };
}

/** What a decoded code would change in a library already on this device (its own relay and host, not the app's). */
export async function transportChangesIn(libraryId: string, read: ReadPairingCode, ownRelayUrl: string | undefined): Promise<TransportChanges> {
  return withLibraryDb(libraryId, async (db) => {
    const inUse = await effectiveRelay(db, ownRelayUrl);
    return transportChanges({ relayUrl: inUse, lanUrl: await readLanUrl(db) }, read, inUse);
  });
}

/** The id of the library on this device that holds this key's mailbox (not one still joining), if there is one. */
async function libraryHolding(key: Uint8Array): Promise<string | undefined> {
  const { mailboxId } = await deriveKeys(key);
  return (await listLibraries()).find((l) => l.mailboxId === mailboxId && !l.joining)?.libraryId;
}
