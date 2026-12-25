/**
 * The example tasks: in a browser's very first library only, once, and never a second copy.
 */
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discardIfEmpty } from '@/lib/devsync/join';
import { META_DB_NAME } from '@/lib/localdb/device/db';
import { createLibrary, getOrCreateActiveLibrary, listLibraries, removeLibrary, type DeviceLibrary } from '@/lib/localdb/device/meta';
import { resetNoLoginStoreMemo, settleNoLoginStore } from '@/lib/localdb/device/noLogin';
import { DeviceStore } from '@/lib/localdb/device/store';

const stores: DeviceStore[] = [];
/** What the app does at boot (LocalSyncProvider). */
async function open(lib: DeviceLibrary): Promise<DeviceStore> {
  const store = new DeviceStore(lib.libraryId);
  stores.push(store);
  await store.init({ samples: (await listLibraries()).find((l) => l.libraryId === lib.libraryId)?.samples });
  return store;
}
const count = (s: DeviceStore) => s.deviceDb.tasks.count();

beforeEach(async () => { await Dexie.delete(META_DB_NAME); resetNoLoginStoreMemo(); });
afterEach(() => { for (const s of stores.splice(0)) s.db.close(); });

describe('sample tasks', () => {
  it('a browser’s first library starts with four, once, however often it is opened', async () => {
    const lib = await getOrCreateActiveLibrary();
    const store = await open(lib);
    expect(await count(store)).toBe(4);
    await open(await getOrCreateActiveLibrary());
    expect(await count(store)).toBe(4);
  });

  it('deleted examples stay deleted', async () => {
    const store = await open(await getOrCreateActiveLibrary());
    await store.deviceDb.tasks.clear();
    expect(await count(await open(await getOrCreateActiveLibrary()))).toBe(0);
  });

  it('a library that already existed gets none, even when empty', async () => {
    // The registry as an earlier version wrote it: no `samples` mark.
    const old = await createLibrary();
    expect(await count(await open(old))).toBe(0);
  });

  it('no later library gets them: not a joined one, nor one made after every library is removed', async () => {
    const first = await getOrCreateActiveLibrary();
    await open(first);
    expect(await count(await open(await createLibrary({ mailboxId: 'mb', joining: true })))).toBe(0);
    for (const l of await listLibraries()) await removeLibrary(l.libraryId);
    expect(await count(await open(await getOrCreateActiveLibrary()))).toBe(0);
  });

  it('a library holding only untouched examples counts as empty, so joining another one drops it', async () => {
    const lib = await getOrCreateActiveLibrary();
    (await open(lib)).db.close();
    expect(await discardIfEmpty(lib.libraryId)).toBe(true);
  });

  it('an edited example is the user’s own, and its library is kept', async () => {
    const lib = await getOrCreateActiveLibrary();
    const store = await open(lib);
    await store.deviceDb.tasks.update('sample_1', { title: 'Mine now', updatedAt: '2099-01-01T00:00:00.000Z' });
    store.db.close();
    expect(await discardIfEmpty(lib.libraryId)).toBe(false);
  });

  it('untouched examples alone do not keep a no-login server browser on its own library', async () => {
    (await open(await getOrCreateActiveLibrary())).db.close();
    expect(await settleNoLoginStore()).toBe('server');
  });
});
