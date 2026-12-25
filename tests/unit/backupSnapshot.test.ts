import { describe, it, expect } from 'vitest';
import {
  BackupFormatError,
  backupFileName,
  buildBackup,
  buildRestoreRequest,
  contentKey,
  parseBackup,
  parseBackupFileName,
  planPrune,
  sameContent,
  type BackupRows,
} from '@/lib/backup/snapshot';

const rows = (over: Partial<BackupRows> = {}): BackupRows => ({
  tasks: [
    { id: 'b', rev: 5, title: 'Second', updatedAt: '2026-11-16T10:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z', tagIds: ['t2', 't1'] },
    { id: 'a', rev: 4, title: 'First', updatedAt: '2026-11-16T10:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z', tagIds: [] },
  ],
  categories: [{ id: 'c1', rev: 2, name: 'Home', updatedAt: '2026-11-16T10:00:00.000Z' }],
  tags: [{ id: 't1', rev: 3, name: 'x' }, { id: 't2', rev: 3, name: 'y' }],
  ...over,
});

describe('buildBackup', () => {
  it('wraps rows with type, version, counts and sorted rows; links stay as tagIds', () => {
    const b = buildBackup(rows(), new Date('2026-11-16T12:00:00Z'));
    expect(b.type).toBe('tallyx-backup');
    expect(b.version).toBe(2);
    expect(b.counts).toEqual({ tasks: 2, categories: 1, tags: 2 });
    expect(b.tasks.map((t) => t.id)).toEqual(['a', 'b']);
    expect(b.tasks[1].tagIds).toEqual(['t1', 't2']);
    expect(b.capturedAt).toBe('2026-11-16T12:00:00.000Z');
  });
});

describe('contentKey / sameContent (dedupe)', () => {
  it('ignores rev, updatedAt and row order: sync churn is not a change', () => {
    const churned = rows();
    churned.tasks = churned.tasks.map((t) => ({ ...t, rev: 99, updatedAt: '2026-11-17T01:02:03.456Z' })).reverse();
    churned.categories = churned.categories.map((c) => ({ ...c, rev: 77, updatedAt: '2026-11-17T00:00:00.000Z' }));
    expect(contentKey(churned)).toBe(contentKey(rows()));
    expect(sameContent(churned, rows())).toBe(true);
  });

  it('sees a real change (title, a tag link, a deleted row)', () => {
    const base = contentKey(rows());
    const retitled = rows();
    retitled.tasks[0] = { ...retitled.tasks[0], title: 'Second!' };
    expect(contentKey(retitled)).not.toBe(base);
    const relinked = rows();
    relinked.tasks[0] = { ...relinked.tasks[0], tagIds: ['t1'] };
    expect(contentKey(relinked)).not.toBe(base);
    expect(contentKey(rows({ tags: [{ id: 't1', rev: 3, name: 'x' }] }))).not.toBe(base);
  });

  it('compares in encoded form: a Date in memory equals its ISO string on disk', () => {
    const inMemory = rows();
    inMemory.tasks[0] = { ...inMemory.tasks[0], reminderAt: new Date('2026-11-20T09:30:00.123Z') };
    const onDisk = rows();
    onDisk.tasks[0] = { ...onDisk.tasks[0], reminderAt: '2026-11-20T09:30:00.123Z' };
    expect(sameContent(inMemory, onDisk)).toBe(true);
  });
});

describe('file names', () => {
  it('round-trips a local time through the dated name', () => {
    const d = new Date(2026, 10, 16, 14, 30, 5);
    expect(backupFileName(d)).toBe('tallyx-backup-2026-11-16-143005.json');
    expect(parseBackupFileName('tallyx-backup-2026-11-16-143005.json')?.getTime()).toBe(d.getTime());
  });
  it('rejects anything that is not a dated snapshot', () => {
    for (const n of ['tallyx-live.json', 'tallyx-backup-2026-11-16.json', 'notes.txt', 'tallyx-backup-2026-11-16-143005.json.bak', 'my-tallyx-backup-2026-11-16-143005.json']) {
      expect(parseBackupFileName(n)).toBeNull();
    }
  });
});

describe('planPrune (retention)', () => {
  const now = new Date(2026, 10, 16, 12, 0, 0);
  const at = (daysAgo: number, mins = 0) => backupFileName(new Date(now.getTime() - daysAgo * 86_400_000 - mins * 60_000));

  it('keeps the newest 30 and deletes the rest', () => {
    const names = Array.from({ length: 35 }, (_, i) => at(0, i + 1)); // 35 files within the last hour
    const gone = planPrune(names, now);
    expect(gone).toHaveLength(5);
    expect(gone.sort()).toEqual(names.slice(30).sort()); // the five oldest
  });

  it('deletes files older than 30 days even when fewer than 30 exist', () => {
    const fresh = at(1);
    const stale = at(31);
    expect(planPrune([fresh, stale], now)).toEqual([stale]);
  });

  it('never deletes a file that does not match the dated pattern', () => {
    const names = ['tallyx-live.json', 'photo.jpg', 'tallyx-backup-old.json', at(40), at(0)];
    expect(planPrune(names, now)).toEqual([at(40)]);
  });

  it('always keeps the newest dated file, even when it is over 30 days old', () => {
    expect(planPrune([at(45), at(50)], now)).toEqual([at(50)]);
  });
});

describe('parseBackup', () => {
  const ok = JSON.stringify(buildBackup(rows(), new Date()));
  it('accepts v2 and the iPhone v1 shape', () => {
    expect(parseBackup(ok).tasks).toHaveLength(2);
    expect(parseBackup(JSON.stringify({ type: 'tallyx-backup', version: 1, tasks: [], categories: [], tags: [] })).version).toBe(1);
  });
  it('rejects other files, future versions and broken JSON', () => {
    expect(() => parseBackup('{nope')).toThrow(BackupFormatError);
    expect(() => parseBackup(JSON.stringify({ type: 'noet-backup', version: 1 }))).toThrow(BackupFormatError);
    expect(() => parseBackup(JSON.stringify({ type: 'tallyx-backup', version: 3, tasks: [], categories: [], tags: [] }))).toThrow(/Unsupported/);
    expect(() => parseBackup(JSON.stringify({ type: 'tallyx-backup', version: 2, tasks: [] }))).toThrow(BackupFormatError);
  });
});

describe('buildRestoreRequest', () => {
  it('is one JSON POST to /api/restore/json with the backup under "backup"', () => {
    const backup = buildBackup(rows(), new Date('2026-11-16T12:00:00Z'));
    const { url, init } = buildRestoreRequest(backup);
    expect(url).toBe('/api/restore/json');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    const body = JSON.parse(init.body as string);
    expect(Object.keys(body)).toEqual(['backup']);
    expect(body.backup.type).toBe('tallyx-backup');
    expect(body.backup.counts).toEqual({ tasks: 2, categories: 1, tags: 2 });
    expect(body).not.toHaveProperty('replaceExisting');
  });
});
