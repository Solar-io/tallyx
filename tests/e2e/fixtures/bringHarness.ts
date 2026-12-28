/** Run in a real browser by bring-browser.spec.ts: a browser closes a transaction the unit tests' database keeps open. */
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { DeviceStore } from '@/lib/localdb/device/store';
import { createLibrary } from '@/lib/localdb/device/meta';
import { commitDeviceOps } from '@/lib/localdb/device/commit';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import { buildBackup } from '@/lib/backup/snapshot';
import { bringTasks } from '@/lib/devsync/bring';
import { seedLibrary } from '@/lib/devsync/seed';
import { generateLibraryKey } from '@/lib/devsync/core';
import type { Op } from '@/lib/localdb/outbox';

async function withDb<T>(id: string, fn: (db: TallyxDeviceDb) => Promise<T>): Promise<T> {
  const db = new TallyxDeviceDb(id);
  try { return await fn(db); } finally { db.close(); }
}
async function library(): Promise<string> {
  const { libraryId } = await createLibrary({ name: 'L' });
  const store = new DeviceStore(libraryId);
  await store.init();
  store.db.close();
  return libraryId;
}
const sync = (id: string) => withDb(id, (db) => seedLibrary(db, { key: generateLibraryKey(), name: 'L' }));
const write = (id: string, ops: Op[]) => withDb(id, (db) => commitDeviceOps(db, ops, 'device'));
const notes = (text: string) => ({ root: { type: 'root', version: 1, direction: 'ltr', format: '', indent: 0, children: [{ type: 'paragraph', version: 1, direction: 'ltr', format: '', indent: 0, children: [{ type: 'text', version: 1, detail: 0, format: 0, mode: 'normal', style: '', text }] }] } });

/** A library holding `n` tasks: made directly, so that thousands take seconds. */
async function filled(n: number, title = (i: number) => `Task ${i}`): Promise<string> {
  const id = await library();
  await write(id, [{ kind: 'task.create', entityId: 'first', payload: { id: 'first', input: { title: 'First' } } } as Op]);
  await withDb(id, async (db) => {
    const row = (await db.tasks.get('first'))!;
    await db.tasks.bulkPut(Array.from({ length: n }, (_, i) => ({ ...row, id: `t${i}`, title: title(i), notes: notes(`n${i % 7}`) as never })));
  });
  return id;
}

/** What is in the library, and how many of its tasks would never be sent to another device. */
const state = (id: string) => withDb(id, async (db) => {
  const ids = (await db.tasks.toCollection().primaryKeys()) as string[];
  const synced = new Set((await db.ds_records.where('coll').equals('tasks').toArray()).map((r) => r.id));
  return { tasks: ids.length, unsent: ids.filter((i) => !synced.has(i)).length };
});

async function bringInto(from: string, to: string) {
  await bringTasks(from, to);
  await bringTasks(from, to);
  return state(to);
}

Object.assign(window, {
  async bringPlain(n: number) {
    const to = await library();
    await sync(to);
    return bringInto(await filled(n), to);
  },
  /** Every task is a conflict copy, which is the one kind of task Bring looks at twice. */
  async bringCopies(n: number) {
    const to = await library();
    await sync(to);
    const from = await filled(n, (i) => `Task ${i} (conflict copy)`);
    await sync(from);
    return bringInto(from, to);
  },
  /** Set up, and start bringing without waiting: the test closes the page under it. */
  async startBring(n: number) {
    const to = await library();
    await sync(to);
    const from = await filled(n);
    void bringTasks(from, to);
    return [from, to];
  },
  async retryBring([from, to]: [string, string]) {
    const found = await state(to);
    return { found, then: await bringInto(from, to) };
  },
  async restoreThenBring(n: number) {
    const source = await filled(n);
    const file = await withDb(source, async (db) => buildBackup({ tasks: (await db.tasks.toArray()) as never, categories: [], tags: [] }, new Date()));
    const before = await library();
    await withDb(before, (db) => restoreBackupLocal(db, file));
    await sync(before);
    const after = await library();
    await sync(after);
    await withDb(after, (db) => restoreBackupLocal(db, file));
    const to = await library();
    await sync(to);
    return { before: await state(before), after: await state(after), brought: await bringInto(before, to) };
  },
});
