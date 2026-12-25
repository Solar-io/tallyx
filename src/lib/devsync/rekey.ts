import { b64urlDecode, b64urlEncode, deriveKeys, emptyState, generateLibraryKey, normaliseEndpoint, reset, type Retiring } from './core';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { updateLibrary } from '@/lib/localdb/device/meta';
import { announceRestart } from './announce';
import { createPairingCode, readPairingCode, validateRelayUrl } from './pairing';
import { writeCodeTransports } from './codeTransports';
import { txLockName, withLock } from './locks';
import {
  persistedOf, readLanUrl, readLibraryKey, readStateRow, requireRelay, stateRowOf, syncTables, writeLibraryKey,
} from './store';
import { readGateToken, registerMailbox } from './gate';

/**
 * Key rotation and re-pairing on a web device (D4_DESIGN section 2.2, spec 3.2). Both only change the
 * stored key and the sync bookkeeping, in one transaction under the library's lock, and then tell the
 * leader tab to restart its sync. The engine does the rest: it registers the new mailbox, pushes the
 * whole state to it, takes a snapshot and, for a removal, deletes the old mailbox.
 */

/**
 * "Remove a lost device" (rotation, initiating device). A new key and a new mailbox; the old mailbox
 * is recorded in `retiring` and deleted once the new one holds the snapshot. Returns the code that the
 * devices which stay must enter (they cannot be handed the new key any other way; spec 3.2).
 *
 * The new mailbox is registered BEFORE the key changes: a relay that asks for an emailed-code
 * token (SignInNeededError) or cannot be reached leaves this device exactly as it was.
 *
 * A library with a local network host is refused: the host keeps the old mailbox and only the device
 * that hosts it can remove that copy (D3). The web device cannot register a mailbox on a host (spec 8.12).
 */
export async function removeDevice(db: TallyxDeviceDb, cfg: { relayUrl: string }): Promise<{ code: string }> {
  if (await readLanUrl(db)) {
    throw new Error('Turn off Local network on this device first. The local network host keeps the old copy, so it has to be removed from the device that hosts it.');
  }
  const oldKey = await readLibraryKey(db);
  if (!oldKey) throw new Error('This library does not sync by relay');
  const relayUrl = validateRelayUrl(await requireRelay(db, cfg.relayUrl));
  const oldKeys = await deriveKeys(oldKey);
  // The new key is kept until the change is made: if the relay created its mailbox but this device never
  // heard back, the next try asks for that same mailbox. The relay allows only one over the library limit.
  const pending = (await db.ds.get('nextKey'))?.value;
  const newKey = typeof pending === 'string' ? b64urlDecode(pending) : generateLibraryKey();
  await db.ds.put({ key: 'nextKey', value: b64urlEncode(newKey) });
  const newKeys = await deriveKeys(newKey);
  await registerMailbox(relayUrl, newKey, await readGateToken(db, relayUrl), undefined, oldKeys);

  await withLock(txLockName(db.libraryId), () => db.transaction('rw', syncTables(db), async () => {
    const row = await readStateRow(db);
    if (!row) throw new Error('This library does not sync by relay');
    // The records stay where they are; a rotation changes no record, only the key and the transports.
    const p = persistedOf(row, emptyState());
    // The endpoint binds the old authKey to this relay: devsync sends it nowhere else (spec 3.2).
    const retiring: Retiring = {
      transport: 'relay', mailboxId: oldKeys.mailboxId, authKey: oldKeys.authKey, endpoint: normaliseEndpoint(relayUrl),
    };
    p.retiring = [...(p.retiring ?? []), retiring];
    reset(p);
    p.transports.relay ??= { cursor: null, repush: true };
    // One transaction: the retiring entry, the reset and the new key land together or not at all.
    await db.ds.put({ key: 'state', value: stateRowOf(p, row.version + 1) });
    await writeLibraryKey(db, newKey);
    await db.ds.delete('nextKey');
  }));
  await updateLibrary(db.libraryId, { mailboxId: newKeys.mailboxId });
  announceRestart(db.libraryId);
  return { code: await createPairingCode(newKey, relayUrl) };
}

/**
 * "Pair again" (re-pair in place, a kept device): the relay no longer has this device's mailbox, or the
 * library was rotated elsewhere. The device takes the key from the code, resets its sync position and
 * keeps its records and any edits it had not pushed (reset sends the whole state again).
 */
export async function repairLibrary(
  db: TallyxDeviceDb,
  code: string,
  ownRelayUrl: string | undefined,
  o: { confirmChange?: boolean } = {},
): Promise<void> {
  const read = await readPairingCode(code, ownRelayUrl);
  const newKeys = await deriveKeys(read.key);
  const oldKey = await readLibraryKey(db);
  if (!oldKey) throw new Error('This library does not sync by relay');
  if ((await deriveKeys(oldKey)).mailboxId === newKeys.mailboxId) {
    throw new Error('This code is for the library this device already uses');
  }

  await withLock(txLockName(db.libraryId), () => db.transaction('rw', syncTables(db), async () => {
    const row = await readStateRow(db);
    if (!row) throw new Error('This library does not sync by relay');
    const p = persistedOf(row, emptyState());
    reset(p);
    p.transports.relay ??= { cursor: null, repush: true };
    await db.ds.put({ key: 'state', value: stateRowOf(p, row.version + 1) });
    // A code adds or replaces the hosts it names; a relay that differs needs the person's confirmation first.
    await writeCodeTransports(db, read, { ownRelayUrl, existing: true, confirmChange: o.confirmChange === true });
    await writeLibraryKey(db, read.key);
  }));
  await updateLibrary(db.libraryId, { mailboxId: newKeys.mailboxId });
  announceRestart(db.libraryId);
}
