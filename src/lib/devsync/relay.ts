import {
  RelayClient, applyLocalWrite, deriveKeys, generateLibraryKey, reviveState, type FetchLike, type RecordState,
} from './core';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { DEFAULT_LIBRARY_NAME, updateLibrary } from '@/lib/localdb/device/meta';
import { LIBRARY, LIBRARY_ID, SCHEMA } from './schema';
import { createPairingCode, validateRelayUrl } from './pairing';
import { seedLibrary } from './seed';
import {
  effectiveRelay, hostAddress, isSyncedLibrary, persistedOf, readLanHost, readLanUrl, readLibraryKey, readStateRow, requireRelay, stateRowOf, syncTables, writeRelayUrl,
  readChosenRelayUrl, writeChosenRelayUrl,
} from './store';
import { readGateToken, relayInfo, registerMailbox, writeGateToken, SignInNeededError } from './gate';
import { listDevices, removeListedDevice } from './devices';
import { txLockName, withLock } from './locks';
import { desktopLanHost } from '@/lib/desktop/lanHost';

/**
 * The relay lifecycle for one device library, as plain functions the settings UI calls
 * (B2_DESIGN sections 3 and 4). None of them renders anything.
 *
 *   turnOnRelay      key, seed, record the mailbox; returns the recovery code to show
 *   getPairingCode   the recovery code of a library that already syncs (show only on request)
 *   renameLibrary    a synced edit of the library name
 *   turnOffRelay     stop syncing on this device: removes the key, the sync state and the records; tasks stay
 *   deleteRelayCopy  the separate, confirmed action: DELETE the mailbox on the relay (other devices lose it)
 */

export interface RelayConfig {
  /** `config.relay.url`. */
  relayUrl: string;
}

export async function turnOnRelay(
  db: TallyxDeviceDb, cfg: RelayConfig, o: { name?: string; token?: string } = {},
): Promise<{ code: string }> {
  const relayUrl = validateRelayUrl(cfg.relayUrl);
  const key = generateLibraryKey();
  const keys = await deriveKeys(key);
  const name = o.name?.trim() || DEFAULT_LIBRARY_NAME;
  await seedLibrary(db, { key, name });
  await writeRelayUrl(db, relayUrl);
  if (o.token) await writeGateToken(db, o.token, relayUrl);
  await updateLibrary(db.libraryId, { mailboxId: keys.mailboxId, name });
  return { code: await createPairingCode(key, relayUrl) };
}

/**
 * Sync again after the relay forgot this library (every device away for its retention time): a new
 * key and a fresh copy from this device's tasks. The other devices pair with the code returned.
 * The token is checked before anything here changes, and is only the one this relay issued: a fresh
 * sign-in is stored first (writeGateToken), never handed in.
 */
export async function turnOnAgain(db: TallyxDeviceDb, cfg: RelayConfig): Promise<{ code: string }> {
  const relayUrl = validateRelayUrl(await requireRelay(db, cfg.relayUrl));
  const token = await readGateToken(db, relayUrl);
  if ((await relayInfo(relayUrl)).requireGate && !token) throw new SignInNeededError();
  const name = await libraryName(db);
  const probe = generateLibraryKey();
  // Ask the relay with a throwaway key, so a refused token is found while the old sync state is whole.
  await registerMailbox(relayUrl, probe, token);
  await new RelayClient({ baseUrl: relayUrl, keys: await deriveKeys(probe) }).deleteMailbox().catch(() => {});
  const chosen = await readChosenRelayUrl(db);
  await turnOffRelay(db);
  const result = await turnOnRelay(db, { relayUrl }, { name, token });
  if (chosen) await writeChosenRelayUrl(db, chosen);
  return result;
}

/**
 * Take this device off the relay's list before it stops syncing, so the others do not wait for it.
 * Best effort: offline, the relay drops it after its retention time.
 */
export async function leaveRelay(db: TallyxDeviceDb, cfg: RelayConfig): Promise<void> {
  try {
    const relayUrl = await effectiveRelay(db, cfg.relayUrl);
    if (!relayUrl) return;
    const self = (await listDevices(db, relayUrl)).find((d) => d.self);
    if (self) await removeListedDevice(db, relayUrl, self.device);
  } catch {
    // unreachable, or a relay that keeps no device list
  }
}

/** The recovery code for a library that syncs. `cfg` is this device's own relay config. */
export async function getPairingCode(db: TallyxDeviceDb, cfg: Partial<RelayConfig>): Promise<string> {
  const key = await readLibraryKey(db);
  if (!key) throw new Error('This library does not sync by relay');
  // A hosting computer's own stored address is loopback: the code carries the one others can reach.
  const host = await readLanHost(db);
  return createPairingCode(key, cfg.relayUrl, host ? hostAddress(host) : await readLanUrl(db));
}

export async function isRelayOn(db: TallyxDeviceDb): Promise<boolean> {
  return isSyncedLibrary(db);
}

/** The library's name as the synced `library` record last set it, or the default. */
export async function libraryName(db: TallyxDeviceDb): Promise<string> {
  const v = (await db.ds.get('libraryName'))?.value;
  return typeof v === 'string' && v ? v : DEFAULT_LIBRARY_NAME;
}

/** A synced edit of the library name (one HLC tick, queued for the relay). Resolves once committed. */
export async function renameLibrary(db: TallyxDeviceDb, name: string, now: () => number = Date.now): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('A library needs a name');
  await withLock(txLockName(db.libraryId), () => db.transaction('rw', syncTables(db), async () => {
    const row = await readStateRow(db);
    if (!row) throw new Error('This library does not sync by relay');
    const rec = (await db.ds_records.get([LIBRARY, LIBRARY_ID]))?.rec;
    const colls: Record<string, Record<string, RecordState>> = rec ? { [LIBRARY]: { [LIBRARY_ID]: rec } } : {};
    const p = persistedOf(row, reviveState({ v: 1, colls }));
    const op = rec?.alive?.[0] === true
      ? { type: 'edit' as const, coll: LIBRARY, id: LIBRARY_ID, fields: { name: trimmed } }
      : { type: 'create' as const, coll: LIBRARY, id: LIBRARY_ID, fields: { name: trimmed } };
    applyLocalWrite(p, SCHEMA, [op], now());
    await db.ds.put({ key: 'state', value: stateRowOf(p, row.version + 1) });
    await db.ds_records.put({ coll: LIBRARY, id: LIBRARY_ID, rec: p.state.colls[LIBRARY]![LIBRARY_ID]! });
    await db.ds.put({ key: 'libraryName', value: trimmed });
  }));
  await updateLibrary(db.libraryId, { name: trimmed });
}

/**
 * Stop syncing this library on this device. The key, the sync state and the records go; every task,
 * category and tag stays as it is. The relay's copy is not touched (see `deleteRelayCopy`).
 * The caller stops the engine first.
 */
export async function turnOffRelay(db: TallyxDeviceDb): Promise<void> {
  const key = (await readLanHost(db)) && (await readLibraryKey(db));
  if (key) await desktopLanHost()?.remove((await deriveKeys(key)).mailboxId).catch(() => {});
  await withLock(txLockName(db.libraryId), () => db.transaction('rw', [db.ds, db.ds_records], async () => {
    await db.ds.clear();
    await db.ds_records.clear();
  }));
  await updateLibrary(db.libraryId, { mailboxId: undefined });
}

/**
 * Delete this library's mailbox on the relay (signed DELETE). Other devices that still sync it will
 * see "the relay no longer has this library". Returns the HTTP status (200 or 404 both mean gone).
 */
export async function deleteRelayCopy(db: TallyxDeviceDb, cfg: RelayConfig, fetchImpl?: FetchLike): Promise<number> {
  const key = await readLibraryKey(db);
  if (!key) throw new Error('This library does not sync by relay');
  const keys = await deriveKeys(key);
  const client = new RelayClient({ baseUrl: validateRelayUrl(cfg.relayUrl), keys, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  return (await client.deleteMailbox()).status;
}
