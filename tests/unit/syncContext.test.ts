/**
 * What a page that cannot run sync shows (D4 walkthrough finding): a plain-http address has no WebCrypto, and a
 * relay at a LAN address is refused by devsync, so neither may reach the retrying engine or a raw TypeError.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import Dexie from 'dexie';
import { syncContextProblem, SYNC_NEEDS_HTTPS } from '@/lib/devsync/syncContext';
import { turnOnRelay } from '@/lib/devsync/relay';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { createLibrary, removeLibrary } from '@/lib/localdb/device/meta';
import { RelayUrlError } from '@/lib/devsync/pairing';

describe('a page that cannot run sync says so, in words', () => {
  it('refuses sync on a plain-http page, where there is no WebCrypto', () => {
    expect(syncContextProblem({ isSecureContext: false, subtle: undefined })).toBe(SYNC_NEEDS_HTTPS);
    expect(syncContextProblem({ isSecureContext: false, subtle: {} })).toBe(SYNC_NEEDS_HTTPS);
  });

  it('refuses sync when the page reports a secure context but has no WebCrypto', () => {
    expect(syncContextProblem({ isSecureContext: true, subtle: undefined })).toBe(SYNC_NEEDS_HTTPS);
  });

  it('allows sync on https or localhost, where WebCrypto is there', () => {
    expect(syncContextProblem({ isSecureContext: true, subtle: {} })).toBeUndefined();
  });

  it('names https and localhost, not a raw error', () => {
    expect(SYNC_NEEDS_HTTPS).toMatch(/https/);
    expect(SYNC_NEEDS_HTTPS).toMatch(/localhost/);
    expect(SYNC_NEEDS_HTTPS).not.toMatch(/undefined|TypeError|importKey/);
  });
});

describe('a relay devsync would refuse is refused before anything is written', () => {
  const libs: string[] = [];
  afterEach(async () => {
    for (const id of libs.splice(0)) {
      await Dexie.delete(new TallyxDeviceDb(id).name);
      await removeLibrary(id);
    }
  });

  it('turning relay on at a LAN-address relay throws a RelayUrlError that says https, and writes no sync state', async () => {
    const lib = await createLibrary();
    libs.push(lib.libraryId);
    const db = new TallyxDeviceDb(lib.libraryId);
    try {
      await expect(turnOnRelay(db, { relayUrl: 'http://10.0.1.236:8080' }, { name: 'Home' }))
        .rejects.toThrow(RelayUrlError);
      await expect(turnOnRelay(db, { relayUrl: 'http://10.0.1.236:8080' }, { name: 'Home' }))
        .rejects.toThrow(/must use https/);
      expect(await db.ds.get('state')).toBeUndefined();
      expect(await db.ds.get('secret')).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
