/**
 * Plan rule 2: a library recorded as having no relay never goes to the app's relay, whatever asks,
 * and a library that syncs only over the local network is recorded so before the default applies.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateLibraryKey } from '@/lib/devsync/core';
import { DEFAULT_RELAY_URL } from '@/lib/config/tallyxConfig';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { DeviceStore } from '@/lib/localdb/device/store';
import { createLibrary, writeDeviceMeta } from '@/lib/localdb/device/meta';
import { recordRelayChoices } from '@/lib/devsync/relayChoice';
import { createPairingCode } from '@/lib/devsync/pairing';
import { beginJoin, runJoin } from '@/lib/devsync/join';
import { removeDevice } from '@/lib/devsync/rekey';
import { turnOnAgain } from '@/lib/devsync/relay';
import { writeGateToken } from '@/lib/devsync/gate';
import { RelayDeviceEngine } from '@/lib/devsync/engine';
import { freshPersisted, readLibraryKey, stateRowOf, writeLibraryKey, writeLanUrl, writeRelayUrl } from '@/lib/devsync/store';

const APP = DEFAULT_RELAY_URL;
const LAN = 'http://10.0.1.236:8765';

/** A synced library on this device, with whatever relay record `relay` says (undefined: none written). */
async function synced(relay: string | null | undefined): Promise<DeviceStore> {
  const lib = await createLibrary({});
  const store = new DeviceStore(lib.libraryId);
  await store.init();
  await writeLibraryKey(store.deviceDb, generateLibraryKey());
  await store.deviceDb.ds.put({ key: 'state', value: stateRowOf(freshPersisted('d'.repeat(32)), 1) });
  if (relay !== undefined) await writeRelayUrl(store.deviceDb, relay);
  return store;
}

/** Records every address asked for, and answers nothing. */
function spyFetch() {
  const urls: string[] = [];
  const headers: string[] = [];
  const fn = vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
    urls.push(String(url));
    headers.push(...Object.keys(init?.headers ?? {}));
    throw new TypeError('offline');
  });
  return { fn, urls, headers };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('a library with no relay stays off the app relay', () => {
  it('records "no relay" for an existing library when the file names none, and the file relay when it does', async () => {
    const lanOnly = await synced(undefined);
    await writeLanUrl(lanOnly.deviceDb, LAN);
    await writeDeviceMeta('relayChoiceRecorded', false);
    await recordRelayChoices(undefined);
    expect((await lanOnly.deviceDb.ds.get('relayUrl'))?.value).toBeNull();

    const own = await synced(undefined);
    await writeDeviceMeta('relayChoiceRecorded', false);
    await recordRelayChoices('https://relay.example.test');
    expect((await own.deviceDb.ds.get('relayUrl'))?.value).toBe('https://relay.example.test');
    expect((await lanOnly.deviceDb.ds.get('relayUrl'))?.value).toBeNull();
  });

  it('refuses to remove a lost device, changing nothing and asking no server', async () => {
    const store = await synced(null);
    const net = spyFetch();
    vi.stubGlobal('fetch', net.fn);
    const before = await readLibraryKey(store.deviceDb);
    await expect(removeDevice(store.deviceDb, { relayUrl: APP })).rejects.toThrow(/does not sync through an online service/);
    expect(net.urls).toEqual([]);
    expect(await readLibraryKey(store.deviceDb)).toEqual(before);
  });

  it('refuses to turn sync on again', async () => {
    const store = await synced(null);
    const net = spyFetch();
    vi.stubGlobal('fetch', net.fn);
    await expect(turnOnAgain(store.deviceDb, { relayUrl: APP })).rejects.toThrow(/does not sync through an online service/);
    expect(net.urls).toEqual([]);
  });

  it('never sends a token to a relay that did not issue it when turning sync on again', async () => {
    const store = await synced('https://other.example.test');
    await writeGateToken(store.deviceDb, 'secret-token', APP);
    const headers: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { headers?: Record<string, string> }) => {
      headers.push(...Object.values(init?.headers ?? {}));
      return new Response(JSON.stringify({ v: 1, requireGate: true }), { status: 200 });
    }));
    await expect(turnOnAgain(store.deviceDb, { relayUrl: APP })).rejects.toMatchObject({ name: 'SignInNeededError' });
    expect(headers).not.toContain('secret-token');
  });

  it("joining by an iPhone's network-only code downloads without the app relay", async () => {
    const code = await createPairingCode(generateLibraryKey(), undefined, LAN);
    const begun = await beginJoin(code, { ownRelayUrl: APP });
    const net = spyFetch();
    await expect(runJoin(begun.libraryId, { ownRelayUrl: APP, fetch: net.fn as never })).rejects.toMatchObject({ name: 'JoinIncompleteError' });
    expect(net.urls.length).toBeGreaterThan(0);
    expect(net.urls.filter((u) => u.startsWith(APP))).toEqual([]);
    const db = new TallyxDeviceDb(begun.libraryId);
    expect((await db.ds.get('relayUrl'))?.value).toBeNull();
    db.close();
  });

  it('stops, rather than using the app relay, when the record cannot be read', async () => {
    const store = await synced(null);
    const get = store.deviceDb.ds.get.bind(store.deviceDb.ds);
    vi.spyOn(store.deviceDb.ds, 'get').mockImplementation(((key: string) => (
      key === 'relayUrl' ? Promise.reject(new Error('unreadable')) : get(key)
    )) as never);
    const net = spyFetch();
    const engine = new RelayDeviceEngine(store, () => {}, { relayUrl: APP, fetch: net.fn as never });
    engine.start();
    await vi.waitFor(() => expect(engine.status.state).toBe('stopped'), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(net.urls).toEqual([]);
    expect(engine.status.lastError).toMatch(/could not be read/);
    engine.stop();
  });
});
