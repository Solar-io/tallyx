/**
 * A pairing code never switches a library's relay silently (D4_DESIGN section 5, B2's rule). For a
 * library this device already has, a code that names a different relay is refused until the person
 * confirmed it. No network: this is the write path (Dexie on fake-indexeddb) and the join guard.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import Dexie from 'dexie';
import { deriveKeys, encodePairing, generateLibraryKey } from '@/lib/devsync/core';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { createLibrary, listLibraries, removeLibrary } from '@/lib/localdb/device/meta';
import { beginJoin } from '@/lib/devsync/join';
import { readPairingCode, JoinCodeError } from '@/lib/devsync/pairing';
import { writeCodeTransports } from '@/lib/devsync/codeTransports';
import { readLanUrl, readRelayUrl, writeLanUrl, writeLibraryKey, writeRelayUrl } from '@/lib/devsync/store';

const OWN = 'https://relay.mine.example';
const OTHER = 'https://relay.other.example';
const LAN = 'http://192.168.1.20:8765';

const libs: string[] = [];
afterEach(async () => {
  for (const id of libs.splice(0)) {
    await Dexie.delete(new TallyxDeviceDb(id).name);
    await removeLibrary(id);
  }
});

/** A library this device already has: its key, its mailbox, and the relay it uses. */
async function existingLibrary(relayUrl: string | undefined): Promise<{ key: Uint8Array; libraryId: string }> {
  const key = generateLibraryKey();
  const { mailboxId } = await deriveKeys(key);
  const lib = await createLibrary({ mailboxId });
  libs.push(lib.libraryId);
  const db = new TallyxDeviceDb(lib.libraryId);
  try {
    await writeLibraryKey(db, key);
    if (relayUrl) await writeRelayUrl(db, relayUrl);
  } finally {
    db.close();
  }
  return { key, libraryId: lib.libraryId };
}

async function withDb<T>(libraryId: string, fn: (db: TallyxDeviceDb) => Promise<T>): Promise<T> {
  const db = new TallyxDeviceDb(libraryId);
  try { return await fn(db); } finally { db.close(); }
}

describe('a pairing code never switches the relay silently', () => {
  it('refuses a relay switch without confirmation and leaves the stored relay as it was', async () => {
    const { key, libraryId } = await existingLibrary(OWN);
    const code = await readPairingCode(await encodePairing({ key, relayUrl: OTHER }), OWN);
    await withDb(libraryId, async (db) => {
      await expect(writeCodeTransports(db, code, { ownRelayUrl: OWN, existing: true, confirmChange: false }))
        .rejects.toMatchObject({ name: 'JoinCodeError', reason: 'relay-change' });
      expect(await readRelayUrl(db)).toBe(OWN);
    });
  });

  it('writes the new relay once the person has confirmed it', async () => {
    const { key, libraryId } = await existingLibrary(OWN);
    const code = await readPairingCode(await encodePairing({ key, relayUrl: OTHER }), OWN);
    await withDb(libraryId, async (db) => {
      await writeCodeTransports(db, code, { ownRelayUrl: OWN, existing: true, confirmChange: true });
      expect(await readRelayUrl(db)).toBe(OTHER);
    });
  });

  it('a code naming the relay the library already uses needs no confirmation', async () => {
    const { key, libraryId } = await existingLibrary(OWN);
    const code = await readPairingCode(await encodePairing({ key, relayUrl: `${OWN}/` }), OWN);
    await withDb(libraryId, async (db) => {
      await writeCodeTransports(db, code, { ownRelayUrl: OWN, existing: true, confirmChange: false });
      expect(await readRelayUrl(db)).toBe(OWN);
    });
  });

  it('a new library takes the carried relay without asking (there is nothing to switch from)', async () => {
    const key = generateLibraryKey();
    const code = await readPairingCode(await encodePairing({ key, relayUrl: OTHER }), OWN);
    const lib = await createLibrary({ mailboxId: (await deriveKeys(key)).mailboxId, joining: true });
    libs.push(lib.libraryId);
    await withDb(lib.libraryId, async (db) => {
      await expect(writeCodeTransports(db, code, { ownRelayUrl: OWN, existing: false, confirmChange: false })).resolves.toBeUndefined();
      expect(await readRelayUrl(db)).toBe(OTHER);
    });
  });

  it('joining an existing library with another relay is refused until Continue, and then switches it', async () => {
    const { key, libraryId } = await existingLibrary(OWN);
    const code = await encodePairing({ key, relayUrl: OTHER });
    await expect(beginJoin(code, { ownRelayUrl: OWN })).rejects.toBeInstanceOf(JoinCodeError);
    await withDb(libraryId, async (db) => expect(await readRelayUrl(db)).toBe(OWN));

    const out = await beginJoin(code, { ownRelayUrl: OWN, confirmChange: true });
    expect(out).toEqual({ kind: 'existing', libraryId });
    await withDb(libraryId, async (db) => expect(await readRelayUrl(db)).toBe(OTHER));
  });

  it('a local network host added to a library already here is refused until Continue, then written and reported', async () => {
    const { key, libraryId } = await existingLibrary(OWN);
    const code = await encodePairing({ key, lan: '192.168.1.20:8765' });
    await expect(beginJoin(code, { ownRelayUrl: OWN })).rejects.toMatchObject({ name: 'JoinCodeError', reason: 'lan-change' });
    await withDb(libraryId, async (db) => {
      expect(await readLanUrl(db)).toBeUndefined();
      expect(await readRelayUrl(db)).toBe(OWN);
    });

    const out = await beginJoin(code, { ownRelayUrl: OWN, confirmChange: true });
    expect(out).toEqual({ kind: 'existing', libraryId, lanUrl: LAN });
    await withDb(libraryId, async (db) => {
      expect(await readLanUrl(db)).toBe(LAN);
      expect(await readRelayUrl(db)).toBe(OWN);
    });
    expect((await listLibraries()).filter((l) => l.libraryId === libraryId)).toHaveLength(1);
  });

  it('a local network host the library already has needs no confirmation', async () => {
    const { key, libraryId } = await existingLibrary(OWN);
    await withDb(libraryId, async (db) => writeLanUrl(db, LAN));
    const code = await readPairingCode(await encodePairing({ key, lan: '192.168.1.20:8765' }), OWN);
    await withDb(libraryId, async (db) => {
      await expect(writeCodeTransports(db, code, { ownRelayUrl: OWN, existing: true, confirmChange: false })).resolves.toBeUndefined();
      expect(await readLanUrl(db)).toBe(LAN);
    });
  });
});
