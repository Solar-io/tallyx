import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupManager } from '@/lib/backup/manager';
import { findRestorableBackup, desktopLibraries } from '@/lib/backup/desktopDir';
import { hasUserData, parseBackup } from '@/lib/backup/snapshot';
import { DeviceStore } from '@/lib/localdb/device/store';
import { getOrCreateActiveLibrary } from '@/lib/localdb/device/meta';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import { restorableFor } from '@/lib/desktop/offer';

/** The Rust side (backup.rs): files per library, kept in memory. */
function fakeDesktop() {
  const files = new Map<string, Map<string, string>>();
  const calls: string[] = [];
  const invoke = async (command: string, args: Record<string, string> = {}) => {
    calls.push(command);
    const { library, name, text } = args;
    if (command === 'backup_libraries') return [...files.keys()];
    if (command === 'backup_list') return [...(files.get(library)?.keys() ?? [])];
    if (command === 'backup_read') return files.get(library)!.get(name)!;
    if (command === 'backup_write') {
      if (!files.has(library)) files.set(library, new Map());
      files.get(library)!.set(name, text);
    }
    if (command === 'backup_remove') files.get(library)?.delete(name);
    return null;
  };
  (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: { invoke } };
  return { files, calls };
}

const wipe = async () => {
  for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!);
};

async function openLibrary() {
  const lib = await getOrCreateActiveLibrary();
  const store = new DeviceStore(lib.libraryId);
  await store.init({ samples: lib.samples });
  return store;
}

afterEach(async () => {
  delete (globalThis as Record<string, unknown>).window;
  await wipe();
});

const task = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, rev: 0, userId: 'device', title, notes: null, categoryId: null, parentTaskId: null, dueDate: null, dueTime: null,
  reminderAt: null, duration: null, priority: 'none', difficulty: null, isImportant: false, isCompleted: false,
  completedAt: null, isArchived: false, archivedAt: null, recurrence: null, seriesId: null, seriesEndedAt: null,
  sortOrder: 1, subtaskSettings: null, createdAt: '2026-12-23T10:00:00.000Z', updatedAt: '2026-12-23T10:00:00.000Z',
  tagIds: [], ...extra,
});

describe('desktop backups', () => {
  it('writes nothing for an empty library or untouched examples', async () => {
    const desk = fakeDesktop();
    const store = await openLibrary();
    const backups = new BackupManager(store);
    await backups.start();
    await vi.waitFor(() => expect(backups.state.running).toBe(false));
    await backups.run(true);
    expect(backups.state.mode).toBe('desktop');
    expect(desk.calls).not.toContain('backup_write');
    expect(await backups.safetySnapshot()).toBeNull();
    backups.stop();
    store.db.close();
  });

  it('in the browser too, an emptied library never overwrites the backup', async () => {
    const written: string[] = [];
    const folder = {
      getDirectoryHandle: async () => folder,
      getFileHandle: async (name: string) => ({
        getFile: async () => { throw new Error('NotFoundError'); },
        createWritable: async () => ({ write: async () => { written.push(name); }, close: async () => {} }),
      }),
      removeEntry: async () => {},
      entries: async function* () {},
    };
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => folder } });
    const store = await openLibrary();
    const backups = new BackupManager(store);
    await backups.start();
    await vi.waitFor(() => expect(backups.state.running).toBe(false));
    await backups.run(true);
    expect(backups.state.mode).toBe('opfs');
    expect(await backups.safetySnapshot()).toBeNull();
    expect(written).toEqual([]);
    backups.stop();
    store.db.close();
    vi.unstubAllGlobals();
  });

  it('after the database is deleted, offers the backup and restores every task', async () => {
    const desk = fakeDesktop();
    const first = await openLibrary();
    await first.deviceDb.tasks.bulkPut([
      task('t1', 'Milk'),
      task('t2', 'Done one', { isCompleted: true }),
      task('t3', 'Old one', { isArchived: true }),
      task('t4', 'Step', { parentTaskId: 't1' }),
    ]);
    const backups = new BackupManager(first);
    await backups.start();
    // start() has a run of its own in flight
    await vi.waitFor(() => expect([...desk.files.values()][0]?.size).toBe(2));
    backups.stop();
    expect(desk.files.size).toBe(1);
    const [oldLibrary] = [...desk.files.keys()];
    const saved = [...desk.files.get(oldLibrary)!.entries()];
    first.db.close();

    await wipe();
    const fresh = await openLibrary();
    expect(`lib-${fresh.libraryId}`).not.toBe(oldLibrary);
    // the new library's own manager must not add to, replace or prune the old backups
    const again = new BackupManager(fresh);
    await again.start();
    await vi.waitFor(() => expect(again.state.running).toBe(false));
    await again.run(true);
    again.stop();
    expect([...desk.files.get(oldLibrary)!.entries()]).toEqual(saved);

    const offer = await restorableFor(fresh);
    expect(offer).not.toBeNull();
    await restoreBackupLocal(fresh.deviceDb, offer!);
    const titles = (await fresh.deviceDb.tasks.toArray()).filter((t) => !t.id.startsWith('sample_')).map((t) => t.title).sort();
    expect(titles).toEqual(['Done one', 'Milk', 'Old one', 'Step']);
    // nothing to offer once the tasks are back
    expect(await restorableFor(fresh)).toBeNull();
    fresh.db.close();
  });

  it('offers the newest backup that holds something, skipping damaged and empty ones', async () => {
    const desk = fakeDesktop();
    const file = (title: string | null) => JSON.stringify({
      type: 'tallyx-backup', version: 2, capturedAt: '2026-12-23T10:00:00.000Z', categories: [], tags: [],
      tasks: title ? [task('t', title)] : [],
    });
    desk.files.set('lib-a', new Map([['tallyx-backup-2026-12-20-100000.json', file('older')]]));
    desk.files.set('lib-b', new Map([
      ['tallyx-backup-2026-12-21-100000.json', file('wanted')],
      ['tallyx-backup-2026-12-22-100000.json', file(null)],
      ['tallyx-backup-2026-12-23-100000.json', '{ half'],
    ]));
    const found = await findRestorableBackup(await desktopLibraries());
    expect(found?.name).toBe('tallyx-backup-2026-12-21-100000.json');
    expect(found?.backup.tasks[0].title).toBe('wanted');
  });

  it('counts a changed example, a list or a tag as the user’s own', () => {
    const sample = task('sample_1', 'Try');
    const none = { tasks: [sample], categories: [], tags: [] };
    expect(hasUserData(none)).toBe(false);
    expect(hasUserData({ ...none, tasks: [{ ...sample, updatedAt: '2026-12-24T00:00:00.000Z' }] })).toBe(true);
    expect(hasUserData({ ...none, categories: [{ id: 'c' }] })).toBe(true);
    expect(hasUserData({ ...none, tags: [{ id: 'g' }] })).toBe(true);
    expect(parseBackup(JSON.stringify({ type: 'tallyx-backup', version: 2, ...none })).tasks).toHaveLength(1);
  });
});
