/**
 * The v2 backup of a relay library must not carry the library key or the recovery code (B2_DESIGN
 * section 4). Real Dexie on fake-indexeddb, the real relay turn-on path (turnOnRelay), the device
 * store's snapshot, and buildBackup: the same rows the Download backup and folder backups serialize.
 * Expected encodings are computed from the key bytes the device really stored, not from the code under test.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import { createId } from '@paralleldrive/cuid2';
import { DeviceStore } from '@/lib/localdb/device/store';
import { DeviceEngine } from '@/lib/localdb/device/engine';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { setActiveEngine } from '@/lib/localdb/engine';
import { createTaskLocal, getWriteContext } from '@/lib/localdb/writes';
import { turnOnRelay, getPairingCode } from '@/lib/devsync/relay';
import { readLibraryKey } from '@/lib/devsync/store';
import { buildBackup, parseBackup } from '@/lib/backup/snapshot';

const open: Array<{ store: DeviceStore; engine: DeviceEngine }> = [];

afterEach(() => {
  for (const o of open.splice(0)) { o.engine.stop(); o.store.db.close(); }
  setActiveEngine(null);
});

async function bootDevice() {
  const store = new DeviceStore(createId());
  await store.init();
  const engine = new DeviceEngine(store, () => {});
  engine.start();
  setActiveEngine(engine);
  open.push({ store, engine });
  return { store, ctx: (await getWriteContext())! };
}

const RELAY = 'https://relay.example.test';

describe('v2 backup of a relay library carries no key and no recovery code', () => {
  it('the serialized backup has the tasks, and neither the key nor the code in any encoding', async () => {
    const { store, ctx } = await bootDevice();
    await createTaskLocal(ctx, { title: 'Pay the water bill' });
    await createTaskLocal(ctx, { title: 'Water the ferns' });

    // DeviceStore builds a TallyxDeviceDb; its type is wider than the local-store alias.
    const db = store.db as unknown as TallyxDeviceDb;
    const { code } = await turnOnRelay(db, { relayUrl: RELAY }, { name: 'Household' });
    const key = (await readLibraryKey(db))!;
    expect(key.byteLength).toBe(32);

    // The same snapshot path the Download backup and folder backups use.
    store.invalidate();
    const snap = (await store.snapshot())!;
    const json = JSON.stringify(buildBackup({ tasks: snap.tasks, categories: snap.categories, tags: snap.tags }, new Date()));

    // Positive control: the backup really holds the tasks, so the absence checks below mean something.
    const parsed = parseBackup(json);
    expect(parsed.version).toBe(2);
    expect(parsed.tasks.map((t) => t.title).sort()).toEqual(['Pay the water bill', 'Water the ferns']);

    const b64 = Buffer.from(key).toString('base64');
    const b64url = Buffer.from(key).toString('base64url');
    const hex = Buffer.from(key).toString('hex');
    expect(json).not.toContain(b64);
    expect(json).not.toContain(b64url);
    expect(json).not.toContain(hex);
    const bare = code.replace(/[\s-]/g, '');
    expect(json.replace(/[\s-]/g, '')).not.toContain(bare);
    expect(json).not.toContain(code);
    // The code is also not derivable from the library's own pairing output appearing in the backup.
    expect(json).not.toContain((await getPairingCode(db, { relayUrl: RELAY })).slice(0, 40));
  });
});
