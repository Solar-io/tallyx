import { describe, it, expect } from 'vitest';
import { listBackupNames, runBackup, type DirLike } from '@/lib/backup/folder';
import { backupFileName, KEEP_COUNT, type BackupRows } from '@/lib/backup/snapshot';

/** An in-memory directory with the handle API runBackup uses. */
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
  async removeEntry(name: string) {
    if (!this.files.delete(name)) throw new Error('NotFoundError');
  }
  async *entries(): AsyncGenerator<[string, { kind: string }]> {
    for (const name of [...this.files.keys()]) yield [name, { kind: 'file' }];
  }
}

const rows = (title = 'Buy milk', rev = 1, updatedAt = '2026-11-16T10:00:00.000Z'): BackupRows => ({
  tasks: [{ id: 't1', rev, title, updatedAt, tagIds: [] }],
  categories: [],
  tags: [],
});

const T0 = new Date(2026, 10, 16, 12, 0, 0);
const later = (secs: number) => new Date(T0.getTime() + secs * 1000);

describe('runBackup', () => {
  it('writes a dated snapshot and tallyx-live.json with the same content', async () => {
    const dir = new FakeDir();
    const r = await runBackup(dir, rows(), T0);
    expect(r.wrote).toBe(true);
    expect(r.name).toBe('tallyx-backup-2026-11-16-120000.json');
    expect([...dir.files.keys()].sort()).toEqual(['tallyx-backup-2026-11-16-120000.json', 'tallyx-live.json']);
    expect(dir.files.get('tallyx-live.json')).toBe(dir.files.get(r.name!));
    expect(JSON.parse(dir.files.get('tallyx-live.json')!).tasks[0].title).toBe('Buy milk');
  });

  it('writes nothing when only rev / updatedAt changed (the duplicate-every-sync bug)', async () => {
    const dir = new FakeDir();
    await runBackup(dir, rows(), T0);
    for (let i = 1; i <= 5; i++) {
      const r = await runBackup(dir, rows('Buy milk', 10 + i, `2026-11-17T00:00:0${i}.999Z`), later(i * 10));
      expect(r.wrote).toBe(false);
    }
    expect(dir.files.size).toBe(2);
  });

  it('writes again when the content changes', async () => {
    const dir = new FakeDir();
    await runBackup(dir, rows(), T0);
    const r = await runBackup(dir, rows('Buy oat milk', 2), later(60));
    expect(r.wrote).toBe(true);
    expect(dir.files.size).toBe(3);
    expect(JSON.parse(dir.files.get('tallyx-live.json')!).tasks[0].title).toBe('Buy oat milk');
  });

  it('judges "unchanged" against the file on disk, so a fresh session writes no duplicate', async () => {
    const dir = new FakeDir();
    await runBackup(dir, rows(), T0);
    // a new manager instance (reload / second tab) has no memory of the first write
    expect((await runBackup(dir, rows(), later(300))).wrote).toBe(false);
  });

  it('force writes even when nothing changed (safety copy before a restore)', async () => {
    const dir = new FakeDir();
    await runBackup(dir, rows(), T0);
    expect((await runBackup(dir, rows(), later(5), { force: true })).wrote).toBe(true);
    expect(dir.files.size).toBe(3);
  });

  it('replaces an unreadable live file with a fresh snapshot', async () => {
    const dir = new FakeDir();
    dir.files.set('tallyx-live.json', '{corrupt');
    expect((await runBackup(dir, rows(), T0)).wrote).toBe(true);
  });

  it('prunes to the newest 30 dated files, leaves live and foreign files alone', async () => {
    const dir = new FakeDir();
    dir.files.set('notes.txt', 'mine');
    dir.files.set('tallyx-backup-keep-me.json', 'not dated');
    for (let i = 0; i < 33; i++) await runBackup(dir, rows(`task ${i}`, i), later(i * 60));
    const dated = await listBackupNames(dir);
    expect(dated).toHaveLength(KEEP_COUNT);
    expect(dated[0]).toBe(backupFileName(later(32 * 60))); // newest survives
    expect(dated).not.toContain(backupFileName(T0)); // oldest gone
    expect(dir.files.has('tallyx-live.json')).toBe(true);
    expect(dir.files.get('notes.txt')).toBe('mine');
    expect(dir.files.has('tallyx-backup-keep-me.json')).toBe(true);
  });

  it('prunes snapshots older than 30 days on the next write', async () => {
    const dir = new FakeDir();
    const old = new Date(T0.getTime() - 40 * 86_400_000);
    await runBackup(dir, rows('old'), old);
    const r = await runBackup(dir, rows('new', 2), T0);
    expect(r.pruned).toEqual([backupFileName(old)]);
    expect(await listBackupNames(dir)).toEqual([backupFileName(T0)]);
  });

  it('keeps the fuller old backup when a lost database is followed by one new task', async () => {
    const dir = new FakeDir();
    const many = (n: number): BackupRows => ({
      tasks: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `task ${i}`, tagIds: [] })),
      categories: [],
      tags: [],
    });
    const old = new Date(T0.getTime() - 40 * 86_400_000);
    const older = new Date(T0.getTime() - 50 * 86_400_000);
    await runBackup(dir, many(49), older);
    await runBackup(dir, many(50), old);
    await runBackup(dir, many(1), T0);
    expect(await listBackupNames(dir)).toEqual([backupFileName(T0), backupFileName(old)]);
    // the count limit must not take it either
    for (let i = 1; i <= KEEP_COUNT + 2; i++) await runBackup(dir, many(1 + (i % 2)), later(i * 60));
    expect(await listBackupNames(dir)).toContain(backupFileName(old));
    // once a newer snapshot is as complete, the old one ages out
    await runBackup(dir, many(50), later(3600 * 2));
    expect(await listBackupNames(dir)).not.toContain(backupFileName(old));
  });
});
