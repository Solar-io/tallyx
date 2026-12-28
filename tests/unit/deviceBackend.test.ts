/**
 * Device (local-only) backend: a library with no server. Real Dexie on fake-indexeddb; expected
 * values are hardcoded facts, never derived from the code under test.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach, vi } from 'vitest';
import Dexie from 'dexie';
import { createId } from '@paralleldrive/cuid2';
import { DeviceStore } from '@/lib/localdb/device/store';
import { DeviceEngine } from '@/lib/localdb/device/engine';
import { getOrCreateActiveLibrary } from '@/lib/localdb/device/meta';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import { spawnSuccessorLocal } from '@/lib/localdb/device/spawn';
import { setActiveEngine, getActiveEngine } from '@/lib/localdb/engine';
import { createTaskLocal, toggleCompleteLocal, updateTaskLocal, getWriteContext, createCategoryLocal, createTagLocal } from '@/lib/localdb/writes';
import { successorId } from '@/lib/recurrence/successor';
import { clearLocalDataForSignOut } from '@/lib/localdb/signout';
import { QueryClient } from '@tanstack/react-query';
import { runBackup, listBackupNames, readBackupText, type DirLike } from '@/lib/backup/folder';
import { buildBackup, parseBackup, LIVE_NAME } from '@/lib/backup/snapshot';

const open: Array<{ store: DeviceStore; engine: DeviceEngine }> = [];

async function boot(libraryId = createId()) {
  const store = new DeviceStore(libraryId);
  await store.init();
  const engine = new DeviceEngine(store, () => {});
  engine.start();
  setActiveEngine(engine);
  open.push({ store, engine });
  const ctx = (await getWriteContext())!;
  return { store, engine, ctx, libraryId };
}

afterEach(() => {
  for (const o of open.splice(0)) { o.engine.stop(); o.store.db.close(); }
  setActiveEngine(null);
  vi.unstubAllGlobals();
});

const DAILY = { pattern: 'daily', interval: 1, baseOnCompletion: false };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const DAY = 86_400_000;
const today = ymd(new Date());
const tomorrow = ymd(new Date(Date.now() + DAY));

async function rows(store: DeviceStore) {
  store.invalidate();
  return (await store.snapshot())!.tasks;
}

class FakeDir implements DirLike {
  files = new Map<string, string>();
  async getFileHandle(name: string, opts: { create?: boolean } = {}) {
    if (!this.files.has(name)) {
      if (!opts.create) throw new Error('NotFoundError');
      this.files.set(name, '');
    }
    const files = this.files;
    return {
      getFile: async () => ({ text: async () => files.get(name) ?? '' }),
      createWritable: async () => {
        let buf = '';
        return { write: async (d: string) => { buf += d; }, close: async () => { files.set(name, buf); } };
      },
    };
  }
  async removeEntry(name: string) { this.files.delete(name); }
  async *entries(): AsyncGenerator<[string, { kind: string }]> {
    for (const name of [...this.files.keys()]) yield [name, { kind: 'file' }];
  }
}

describe('B1 criterion 1: a fresh profile opens a usable library and sends nothing', () => {
  it('creates a library, accepts writes, and makes zero network calls of any kind', async () => {
    const fetchSpy = vi.fn(() => { throw new Error('network used'); });
    const beacon = vi.fn();
    class NoXhr { constructor() { throw new Error('xhr used'); } }
    class NoWs { constructor() { throw new Error('ws used'); } }
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('XMLHttpRequest', NoXhr);
    vi.stubGlobal('WebSocket', NoWs);
    vi.stubGlobal('EventSource', NoWs);
    Object.defineProperty(globalThis.navigator ?? (globalThis as { navigator?: object }).navigator ?? {}, 'sendBeacon', { value: beacon, configurable: true });

    const lib = await getOrCreateActiveLibrary();
    const { store, engine, ctx } = await boot(lib.libraryId);
    expect(engine.backend).toBe('device');
    expect(await store.isReady()).toBe(true);
    expect(await rows(store)).toEqual([]); // empty but usable

    await createCategoryLocal(ctx, { name: 'Home' });
    await createTagLocal(ctx, { name: 'urgent' });
    const { task } = await createTaskLocal(ctx, { title: 'First task', dueDate: today });
    await updateTaskLocal(ctx, task.id, { priority: 'high' });
    await toggleCompleteLocal(ctx, task.id);
    await engine.kick('manual');

    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(beacon).toHaveBeenCalledTimes(0);
    expect((await rows(store)).map((t) => [t.title, t.priority, t.isCompleted])).toEqual([['First task', 'high', true]]);
    expect(await store.pendingCount()).toBe(0); // no outbox: nothing is waiting for a server
  });

  it('reuses the same library on the next visit', async () => {
    const a = await getOrCreateActiveLibrary();
    const b = await getOrCreateActiveLibrary();
    expect(b.libraryId).toBe(a.libraryId);
  });
});

describe('B1 criterion 2: survives reload, offline cold start; backups write to a folder and restore', () => {
  it('a reopened library holds everything, with the network down', async () => {
    const { store, ctx, libraryId } = await boot();
    await createTaskLocal(ctx, { title: 'Survives' });
    store.db.close();
    open.length = 0;
    setActiveEngine(null);

    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    const again = new DeviceStore(libraryId); // a reload: new objects over the same IndexedDB
    await again.init();
    open.push({ store: again, engine: new DeviceEngine(again, () => {}) });
    expect((await rows(again)).map((t) => t.title)).toEqual(['Survives']);
    expect(await Dexie.exists(`tallyx-lib-${libraryId}`)).toBe(true);
  });

  it('backs up to a folder and restores into a different, empty library', async () => {
    const a = await boot();
    const { category } = await createCategoryLocal(a.ctx, { name: 'Work' });
    const { tag } = await createTagLocal(a.ctx, { name: 'later' });
    const { task: parent } = await createTaskLocal(a.ctx, { title: 'Parent', categoryId: category.id, tagIds: [tag.id], dueDate: today });
    await createTaskLocal(a.ctx, { title: 'Child' }, parent.id);
    const { task: rec } = await createTaskLocal(a.ctx, { title: 'Daily', dueDate: today, recurrence: DAILY });

    const dir = new FakeDir();
    const snap = (await a.store.snapshot())!;
    const result = await runBackup(dir, { tasks: snap.tasks, categories: snap.categories, tags: snap.tags }, new Date());
    expect(result.wrote).toBe(true);
    expect(dir.files.has(LIVE_NAME)).toBe(true);
    expect(await listBackupNames(dir)).toHaveLength(1);

    const backup = parseBackup((await readBackupText(dir, LIVE_NAME))!);
    expect(backup.counts).toEqual({ tasks: 3, categories: 1, tags: 1 });

    const b = await boot();
    const r = await restoreBackupLocal(b.store.deviceDb, backup);
    expect(r.inserted).toEqual({ categories: 1, tags: 1, tasks: 3 });
    const restored = await rows(b.store);
    expect(restored.map((t) => t.title).sort()).toEqual(['Child', 'Daily', 'Parent']);
    expect(restored.find((t) => t.id === rec.id)!.seriesId).toBe(rec.seriesId);
    const p = restored.find((t) => t.id === parent.id)!;
    expect(p.tagIds).toEqual([tag.id]);
    expect(p.categoryId).toBe(category.id);
    expect(restored.find((t) => t.title === 'Child')!.parentTaskId).toBe(parent.id);

    // Restoring the same file again changes nothing.
    const again = await restoreBackupLocal(b.store.deviceDb, backup);
    expect(again.inserted).toEqual({ categories: 0, tags: 0, tasks: 0 });
    expect(again.skipped.existing.tasks).toBe(3);
    expect(buildBackup({ tasks: await rows(b.store), categories: [], tags: [] }, new Date()).counts.tasks).toBe(3);
  });

  it('a restore never double-generates an open recurring series', async () => {
    const a = await boot();
    const { task } = await createTaskLocal(a.ctx, { title: 'Series', dueDate: today, recurrence: DAILY });
    const snap = (await a.store.snapshot())!;
    const file = buildBackup({ tasks: snap.tasks, categories: [], tags: [] }, new Date());
    // A second open copy of the same series with a new id, as an older backup might hold.
    file.tasks.push({ ...snap.tasks[0], id: 'older-open-copy', dueDate: tomorrow });
    const r = await restoreBackupLocal(a.store.deviceDb, file);
    expect(r.skipped.recurrenceConflicts).toBe(1);
    expect((await rows(a.store)).filter((t) => t.seriesId === task.seriesId)).toHaveLength(1);
  });
});

describe('B1 criterion 3: device-side recurrence', () => {
  it('completing a recurring task creates exactly one successor with the deterministic id', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'Water plants', dueDate: today, recurrence: DAILY, priority: 'high' });
    expect(task.seriesId).toMatch(/^ser_/);

    await toggleCompleteLocal(ctx, task.id);
    const series = (await rows(store)).filter((t) => t.seriesId === task.seriesId);
    expect(series).toHaveLength(2);
    const next = series.find((t) => !t.isCompleted)!;
    expect(next.id).toBe(successorId(task.seriesId as string, tomorrow));
    expect(next.id).toMatch(/^occ_[a-z2-7]{24}$/);
    expect(next.dueDate).toBe(tomorrow);
    expect(next.title).toBe('Water plants');
    expect(next.priority).toBe('high');
  });

  it('un-complete removes the untouched successor and leaves a tombstone for its id', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'Undo me', dueDate: today, recurrence: DAILY });
    await toggleCompleteLocal(ctx, task.id);
    const id = successorId(task.seriesId as string, tomorrow);
    expect((await rows(store)).some((t) => t.id === id)).toBe(true);

    await toggleCompleteLocal(ctx, task.id); // un-complete
    expect((await rows(store)).filter((t) => t.seriesId === task.seriesId).map((t) => t.id)).toEqual([task.id]);
    expect(await store.deviceDb.tombstones.get(id)).toMatchObject({ id, entity: 'task', reason: 'retract', seriesId: task.seriesId });

    // Completing again is a new action: the successor is back and the tombstone is gone.
    await toggleCompleteLocal(ctx, task.id);
    expect((await rows(store)).some((t) => t.id === id)).toBe(true);
    expect(await store.deviceDb.tombstones.get(id)).toBeUndefined();
  });

  it('un-complete keeps a successor the user has edited', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'Keep edits', dueDate: today, recurrence: DAILY });
    await toggleCompleteLocal(ctx, task.id);
    const id = successorId(task.seriesId as string, tomorrow);
    await updateTaskLocal(ctx, id, { title: 'Edited by me' });
    await toggleCompleteLocal(ctx, task.id);
    expect((await rows(store)).find((t) => t.id === id)!.title).toBe('Edited by me');
    expect(await store.deviceDb.tombstones.get(id)).toBeUndefined();
  });

  it('completing the same instance twice (two replayed devices) still yields one successor', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'Replayed', dueDate: today, recurrence: DAILY });
    await toggleCompleteLocal(ctx, task.id);

    // The second device's completion arrives: the instance is rewound to open, as it was there,
    // and the completion is applied again.
    const completedAt = (await rows(store)).find((t) => t.id === task.id)!.completedAt as string;
    const before = { ...(await rows(store)).find((t) => t.id === task.id)!, isCompleted: false, completedAt: null };
    await store.deviceDb.transaction('rw', store.deviceDb.tasks, store.deviceDb.tombstones, async () => {
      // the second device also had to see the first successor gone before it made its own
      await spawnSuccessorLocal(store.deviceDb, before as never, completedAt, new Date().toISOString());
    });
    const series = (await rows(store)).filter((t) => t.seriesId === task.seriesId);
    expect(series.filter((t) => !t.isCompleted)).toHaveLength(1);
    expect(series).toHaveLength(2);

    // And with the successor removed first, both devices land on the same id.
    await store.deviceDb.tasks.delete(successorId(task.seriesId as string, tomorrow));
    await store.deviceDb.transaction('rw', store.deviceDb.tasks, store.deviceDb.tombstones, async () => {
      await spawnSuccessorLocal(store.deviceDb, before as never, completedAt, new Date().toISOString());
      await spawnSuccessorLocal(store.deviceDb, before as never, completedAt, new Date().toISOString());
    });
    expect((await rows(store)).filter((t) => t.seriesId === task.seriesId && !t.isCompleted).map((t) => t.id))
      .toEqual([successorId(task.seriesId as string, tomorrow)]);
  });

  it('a non-recurring task completes without a successor', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'Once', dueDate: today });
    await toggleCompleteLocal(ctx, task.id);
    expect(await rows(store)).toHaveLength(1);
  });
});

describe('device libraries survive a server sign-out', () => {
  it('clearLocalDataForSignOut deletes tallyx-<accountId> copies but not tallyx-lib-* or tallyx-meta', async () => {
    const { store, ctx, libraryId } = await boot();
    await createTaskLocal(ctx, { title: 'Mine' });
    await getOrCreateActiveLibrary();
    const server = new Dexie('tallyx-acct-signout-test');
    server.version(1).stores({ tasks: 'id' });
    await server.open();
    server.close();
    expect(await Dexie.exists('tallyx-acct-signout-test')).toBe(true);

    setActiveEngine(null); // the signed-out tab has no active engine
    await clearLocalDataForSignOut(new QueryClient(), { discardUnsynced: true });

    expect(await Dexie.exists('tallyx-acct-signout-test')).toBe(false);
    expect(await Dexie.exists('tallyx-meta')).toBe(true);
    store.invalidate();
    expect(await Dexie.exists(`tallyx-lib-${libraryId}`)).toBe(true);
    expect(getActiveEngine()).toBeNull();
  });
});

describe('device writes that set recurrence always leave the row in a series', () => {
  const OCC = /^occ_[a-z2-7]{24}$/;

  it('the detail editor adds recurrence to an existing task (a task.patch): series assigned, occ_ successor, un-complete retracts', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'Edited into a series', dueDate: today });
    expect(task.seriesId ?? null).toBeNull();

    await updateTaskLocal(ctx, task.id, { recurrence: DAILY }); // the op shape the panel sends
    const edited = (await rows(store)).find((t) => t.id === task.id)!;
    expect(edited.seriesId).toMatch(/^ser_/);

    await toggleCompleteLocal(ctx, task.id);
    const open = (await rows(store)).filter((t) => t.seriesId === edited.seriesId && !t.isCompleted);
    expect(open.map((t) => t.id)).toEqual([successorId(edited.seriesId as string, tomorrow)]);
    expect(open[0].id).toMatch(OCC);

    await toggleCompleteLocal(ctx, task.id); // un-complete
    expect((await rows(store)).filter((t) => t.seriesId === edited.seriesId).map((t) => t.id)).toEqual([task.id]);
    expect(await store.deviceDb.tombstones.get(open[0].id)).toMatchObject({ reason: 'retract' });
  });

  it('create with recurrence in the input (also what a duplicate sends) gets its own new series', async () => {
    const { store, ctx } = await boot();
    const { task: a } = await createTaskLocal(ctx, { title: 'Original', dueDate: today, recurrence: DAILY });
    const { task: copy } = await createTaskLocal(ctx, { title: 'Original (copy)', dueDate: today, recurrence: DAILY, seriesId: a.seriesId });
    const all = await rows(store);
    const sa = all.find((t) => t.id === a.id)!.seriesId;
    const sc = all.find((t) => t.id === copy.id)!.seriesId;
    expect(sa).toMatch(/^ser_/);
    expect(sc).toMatch(/^ser_/);
    expect(sc).not.toBe(sa); // a copy never joins the original's series
  });

  it('a patch that does not touch recurrence leaves the series alone; clearing recurrence ends it', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'Series', dueDate: today, recurrence: DAILY });
    const seriesId = task.seriesId;
    await updateTaskLocal(ctx, task.id, { priority: 'low' });
    expect((await rows(store)).find((t) => t.id === task.id)!.seriesId).toBe(seriesId);

    await updateTaskLocal(ctx, task.id, { recurrence: null });
    const ended = (await rows(store)).find((t) => t.id === task.id)!;
    expect(ended.seriesEndedAt).toEqual(expect.any(String));
    await toggleCompleteLocal(ctx, task.id);
    expect((await rows(store)).filter((t) => !t.isCompleted && t.id !== task.id)).toHaveLength(0);
  });

  it('a repeat cleared and then set again makes the next one', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'Again', dueDate: today, recurrence: DAILY });
    await updateTaskLocal(ctx, task.id, { recurrence: null });
    await updateTaskLocal(ctx, task.id, { recurrence: DAILY });
    expect((await rows(store)).find((t) => t.id === task.id)!.seriesEndedAt).toBeNull();
    await toggleCompleteLocal(ctx, task.id);
    expect((await rows(store)).filter((t) => !t.isCompleted && t.title === 'Again')).toHaveLength(1);
  });

  it('a restored recurring row with no series id gets one', async () => {
    const { store } = await boot();
    const file = buildBackup({
      tasks: [{ id: 'old-rec', title: 'Old backup recurring', dueDate: today, recurrence: DAILY, tagIds: [], createdAt: '2026-10-01T00:00:00.000Z' }],
      categories: [], tags: [],
    }, new Date());
    await restoreBackupLocal(store.deviceDb, file);
    expect((await rows(store)).find((t) => t.id === 'old-rec')!.seriesId).toMatch(/^ser_/);
  });
});
