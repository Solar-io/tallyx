/**
 * The synced schema covers every field the write paths can set (so a new column cannot silently stay
 * out of sync), a restore into a relay library is queued like any write, the seed stamps are unique,
 * and a library without relay (and server mode) is untouched. No relay needed: Dexie on fake-indexeddb.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { createId } from '@paralleldrive/cuid2';
import { TallyxLocalDb } from '@/lib/localdb/db';
import { DeviceStore } from '@/lib/localdb/device/store';
import { commitDeviceOps } from '@/lib/localdb/device/commit';
import { DEVICE_USER_ID } from '@/lib/localdb/device/db';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import { buildBackup } from '@/lib/backup/snapshot';
import { generateLibraryKey, hlcDevice, hlcPhysical } from '@/lib/devsync/core';
import { seedLibrary, AlreadySyncedError } from '@/lib/devsync/seed';
import { EXCLUDED_KEYS, SYNCED_KEYS } from '@/lib/devsync/schema';
import { isSyncedLibrary, readStateRow } from '@/lib/devsync/store';
import { addTags, createCategory, createTag, createTask, patchTask, completeTask, deleteTask } from '../helpers/devsyncDevice';
import type { Op } from '@/lib/localdb/outbox';

async function freshStore(): Promise<DeviceStore> {
  const s = new DeviceStore(createId());
  await s.init();
  return s;
}

const RECUR = { pattern: 'daily', interval: 1, baseOnCompletion: true };
const FUTURE = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);

/** Every kind of write the UI makes, including a completion that spawns and an edit that settles a series. */
const SCENARIO: Op[][] = [
  [createTag('tg1', 'home'), createCategory('c1', 'Work'), createCategory('c2', 'Deep', 'c1')],
  [createTask('t1', { title: 'Full', notes: 'n', dueDate: FUTURE, dueTime: '09:30', reminderAt: FUTURE + 'T08:00:00.000Z', duration: 30, priority: 'high', difficulty: 'hard', isImportant: true, categoryId: 'c2', tagIds: ['tg1'], subtaskSettings: { x: 1 } })],
  [createTask('t2', { title: 'Child' })],
  [createTask('r1', { title: 'Recurring', recurrence: RECUR, dueDate: FUTURE })],
  [patchTask('t2', { parentTaskId: 't1' })],
  [{ kind: 'task.move', entityId: 't2', payload: { id: 't2', newParentId: null } } as Op],
  [{ kind: 'task.reorder', entityId: 't1', payload: { ids: ['t2', 't1'] } } as Op],
  [addTags('t2', ['tg1'])],
  [{ kind: 'task.bulk', entityId: 't2', payload: { id: 't2', action: 'archive', payload: {} } } as Op],
  [{ kind: 'task.bulk', entityId: 't1', payload: { id: 't1', action: 'setPriority', payload: { priority: 'low' } } } as Op],
  [completeTask('r1', true, new Date().toISOString())],
  [patchTask('t1', { recurrence: RECUR })],
  [patchTask('t1', { recurrence: null })],
  [completeTask('t1', true)],
  [{ kind: 'category.patch', entityId: 'c1', payload: { id: 'c1', fields: { name: 'Job', color: '#fff', icon: 'x' } } } as Op],
  [{ kind: 'tag.patch', entityId: 'tg1', payload: { id: 'tg1', fields: { name: 'house', color: '#000' } } } as Op],
];

describe('schema coverage', () => {
  it('a relay library ends a run of writes holding the same tasks as a plain library (a task given a new parent is kept)', async () => {
    const plain = await freshStore();
    const synced = await freshStore();
    await seedLibrary(synced.deviceDb, { key: generateLibraryKey(), name: 'L' });
    const shape = async (st: DeviceStore) => (await st.deviceDb.tasks.toArray())
      .map((t) => [t.title, t.isCompleted, t.isArchived, t.parentTaskId ? 'child' : 'root', t.priority, t.tagIds.length].join('|')).sort();
    for (const ops of SCENARIO) {
      await commitDeviceOps(plain.deviceDb, ops, DEVICE_USER_ID);
      await commitDeviceOps(synced.deviceDb, ops, DEVICE_USER_ID);
      expect(await shape(synced)).toEqual(await shape(plain));
    }
    expect((await synced.deviceDb.tasks.toArray()).map((t) => t.title).sort()).toEqual(['Child', 'Full', 'Recurring', 'Recurring']);
    plain.db.close();
    synced.db.close();
  });

  it('every key on every row the write paths produce is either synced or deliberately excluded', async () => {
    const store = await freshStore();
    const db = store.deviceDb;
    await seedLibrary(db, { key: generateLibraryKey(), name: 'L' });
    for (const [i, ops] of SCENARIO.entries()) {
      try { await commitDeviceOps(db, ops, DEVICE_USER_ID); } catch (e) { throw new Error(`scenario step ${i}: ${String(e)}`); }
    }

    const tasks = await db.tasks.toArray();
    expect(tasks.length).toBe(4); // t1, t2, r1 and the successor of r1
    expect(tasks.some((t) => t.id !== 't1' && t.id !== 't2' && t.id !== 'r1' && t.seriesId)).toBe(true); // a spawned successor is in the sample
    const sets: Array<[string, Array<Record<string, unknown>>]> = [
      ['tasks', tasks as never], ['categories', (await db.categories.toArray()) as never], ['tags', (await db.tags.toArray()) as never],
    ];
    const uncovered: string[] = [];
    for (const [coll, rows] of sets) {
      expect(rows.length).toBeGreaterThan(0);
      const known = new Set([...SYNCED_KEYS[coll]!, ...EXCLUDED_KEYS[coll]!]);
      for (const row of rows) for (const k of Object.keys(row)) if (!known.has(k)) uncovered.push(`${coll}.${k}`);
    }
    expect([...new Set(uncovered)]).toEqual([]);
    // and the synced/excluded sets do not overlap
    for (const coll of Object.keys(SYNCED_KEYS)) {
      expect(SYNCED_KEYS[coll]!.filter((k) => EXCLUDED_KEYS[coll]!.includes(k))).toEqual([]);
    }
    store.db.close();
  });

  it('a restore into a relay library queues every restored row for the relay', async () => {
    const src = await freshStore();
    await commitDeviceOps(src.deviceDb, [createTag('rt1', 'old'), createTask('rk1', { title: 'From backup', tagIds: ['rt1'] })], DEVICE_USER_ID);
    const snap = (await src.snapshot())!;
    const backup = buildBackup({ tasks: snap.tasks, categories: snap.categories, tags: snap.tags }, new Date());
    src.db.close();

    const dest = await freshStore();
    await seedLibrary(dest.deviceDb, { key: generateLibraryKey(), name: 'L' });
    const before = (await readStateRow(dest.deviceDb))!.outbox.changes.length;
    const r = await restoreBackupLocal(dest.deviceDb, backup);
    expect(r.inserted).toEqual({ categories: 0, tags: 1, tasks: 1 });
    const state = (await readStateRow(dest.deviceDb))!;
    expect(state.outbox.changes.length).toBeGreaterThan(before);
    const ids = (await dest.deviceDb.ds_records.toArray()).map((x) => `${x.coll}/${x.id}`).sort();
    expect(ids).toEqual(['library/library', 'tags/rt1', 'tasks/rk1']);
    dest.db.close();
  });
});

describe('seed stamps', () => {
  it('each seeded record carries the stamp (its updatedAt ms, a per-millisecond counter, this device), and none repeat', async () => {
    const store = await freshStore();
    const db = store.deviceDb;
    const at = '2026-03-04T05:06:07.123Z';
    for (let i = 0; i < 4; i++) {
      await db.tasks.put({ id: `s${i}`, rev: 0, userId: DEVICE_USER_ID, title: `T${i}`, priority: 'none', isImportant: false, isCompleted: false, isArchived: false, sortOrder: i, createdAt: at, updatedAt: at, tagIds: [] } as never);
    }
    const { device, seeded } = await seedLibrary(db, { key: generateLibraryKey(), name: 'L', now: () => Date.parse(at) + 1000 });
    expect(seeded).toBe(4);
    const changes = (await readStateRow(db))!.outbox.changes;
    const stamps = changes.map((c) => c.alive![1]);
    expect(stamps.length).toBe(5); // 4 tasks + the library record
    expect(new Set(stamps).size).toBe(5);
    const taskStamps = changes.filter((c) => c.coll === 'tasks').map((c) => c.alive![1]);
    expect(taskStamps.length).toBe(4);
    for (const h of taskStamps) {
      expect(hlcPhysical(h)).toBe(Date.parse(at));
      expect(hlcDevice(h)).toBe(device);
    }
    // a second seed is refused
    await expect(seedLibrary(db, { key: generateLibraryKey(), name: 'L' })).rejects.toBeInstanceOf(AlreadySyncedError);
    store.db.close();
  });
});

describe('modes that do not sync', () => {
  it('a device library with no relay writes with no devsync state at all', async () => {
    const store = await freshStore();
    const db = store.deviceDb;
    await commitDeviceOps(db, [createTask('p1', { title: 'Plain' }), deleteTask('p1')], DEVICE_USER_ID);
    expect(await isSyncedLibrary(db)).toBe(false);
    expect(await db.ds.count()).toBe(0);
    expect(await db.ds_records.count()).toBe(0);
    store.db.close();
  });

  it('server mode\'s database has no devsync tables, so its backend cannot stamp or sync', () => {
    const db = new TallyxLocalDb('server-mode-check');
    const names = db.tables.map((t) => t.name);
    expect(names).not.toContain('ds');
    expect(names).not.toContain('ds_records');
    db.close();
  });
});
