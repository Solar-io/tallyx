// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupManager, setActiveBackupManager } from '@/lib/backup/manager';
import { HEALTH_PREFIX, loadHealth, saveHealth } from '@/lib/backup/health';
import { BackupOverdueNotice, overdueText } from '@/components/backup/BackupOverdueNotice';
import type { LocalStore } from '@/lib/localdb/store';

/**
 * The "no successful backup for over a day" warning. The desktop backup commands are faked so
 * that the real manager, folder writer and record run against files kept in memory.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = new Date('2026-12-01T12:00:00Z').getTime();

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Disk {
  files: Map<string, string>;
  writes: number;
  /** Set to make the app's own folder fail, or only the copy to the second folder. */
  fail?: string;
  copyFails?: string;
  second: string | null;
}

function fakeDesktop(): Disk {
  const disk: Disk = { files: new Map(), writes: 0, second: null };
  const invoke = async (command: string, args: Record<string, string> = {}) => {
    if (command === 'backup_list') return [...disk.files.keys()];
    if (command === 'backup_read') return disk.files.get(args.name)!;
    if (command === 'backup_remove') { disk.files.delete(args.name); return; }
    if (command === 'backup_folder') return disk.second;
    if (command === 'backup_write') {
      if (disk.fail) throw new Error(disk.fail);
      disk.writes += 1;
      disk.files.set(args.name, args.text);
      return disk.second ? disk.copyFails ?? null : null;
    }
    throw new Error(`unexpected ${command}`);
  };
  window.__TAURI_INTERNALS__ = { invoke: invoke as never };
  return disk;
}

let tasks: Array<Record<string, unknown>> = [];
const MINE = { id: 't1', title: 'Milk' };

function manager(library = 'lib-a'): BackupManager {
  const store = { accountId: library, snapshot: async () => ({ tasks, categories: [], tags: [] }) } as unknown as LocalStore;
  const m = new BackupManager(store);
  made.push(m);
  return m;
}
let made: BackupManager[] = [];

/** Open the app: start the manager and let its first run finish. */
async function open(m = manager()): Promise<BackupManager> {
  await m.start();
  await vi.advanceTimersByTimeAsync(0);
  return m;
}

beforeEach(() => {
  // not setImmediate: the folder-handle database (fake-indexeddb) runs on it
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0);
  localStorage.clear();
  tasks = [MINE];
});

afterEach(() => {
  made.forEach((m) => m.stop());
  made = [];
  setActiveBackupManager(null);
  document.body.innerHTML = '';
  vi.useRealTimers();
  delete window.__TAURI_INTERNALS__;
  delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
});

describe('when a day has passed without a backup', () => {
  it('warns after 24 hours of failures, with the last good time, and clears after a success', async () => {
    const disk = fakeDesktop();
    const m = await open();
    expect(loadHealth('lib-a')).toEqual({ okAt: T0 });

    disk.fail = 'disk full';
    tasks = [MINE, { id: 't2', title: 'Eggs' }];
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(m.state.overdue).toBeUndefined();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(m.state.overdue).toEqual({ lastOkAt: T0 });

    disk.fail = undefined;
    await m.run(true);
    expect(m.state.overdue).toBeUndefined();
  });

  it('stays quiet in an open, idle app for days: an unchanged backup is confirmed, not rewritten', async () => {
    const disk = fakeDesktop();
    const m = await open();
    const writes = disk.writes;
    await vi.advanceTimersByTimeAsync(3 * DAY);
    expect(disk.writes).toBe(writes);
    expect(m.state.overdue).toBeUndefined();
    expect(loadHealth('lib-a')).toEqual({ okAt: T0 + 3 * DAY });
  });

  it('tries the backup first when the app was closed for days', async () => {
    fakeDesktop();
    (await open()).stop();
    vi.setSystemTime(T0 + 5 * DAY);
    tasks = [MINE, { id: 't2', title: 'Eggs' }];
    const seen: unknown[] = [];
    const m = manager();
    m.subscribe(() => seen.push(m.state.overdue));
    await open(m);
    expect(seen.filter(Boolean)).toEqual([]);
    expect(loadHealth('lib-a')).toEqual({ okAt: T0 + 5 * DAY });
  });

  it('warns on open when the app was closed for days and the backup still fails', async () => {
    const disk = fakeDesktop();
    (await open()).stop();
    vi.setSystemTime(T0 + 5 * DAY);
    disk.fail = 'disk full';
    tasks = [MINE, { id: 't2', title: 'Eggs' }];
    expect((await open()).state.overdue).toEqual({ lastOkAt: T0 });
  });

  it('never warns for an empty library or one holding only the examples', async () => {
    const disk = fakeDesktop();
    disk.fail = 'disk full';
    tasks = [{ id: 'sample_1', title: 'Try', createdAt: 'a', updatedAt: 'a' }];
    const m = await open();
    await vi.advanceTimersByTimeAsync(3 * DAY);
    expect(m.state.overdue).toBeUndefined();
  });

  it('gives a new library a day from its first task, then says it was never backed up', async () => {
    const disk = fakeDesktop();
    disk.fail = 'disk full';
    tasks = [];
    const m = await open();
    await vi.advanceTimersByTimeAsync(3 * DAY);
    tasks = [MINE];
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(m.state.overdue).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(m.state.overdue).toEqual({ lastOkAt: undefined });
  });

  it('takes the newest snapshot as the last good one when there is no record yet', async () => {
    const disk = fakeDesktop();
    disk.files.set('tallyx-backup-2026-11-20-100000.json', '{}');
    disk.fail = 'disk full';
    expect((await open()).state.overdue).toEqual({ lastOkAt: new Date(2026, 10, 20, 10, 0, 0).getTime() });
  });

  it('does not count a backup whose copy to the second folder failed, even when nothing changes', async () => {
    const disk = fakeDesktop();
    disk.second = '/Volumes/x';
    (await open()).stop();
    disk.copyFails = 'the second backup folder is not available';
    vi.setSystemTime(T0 + 2 * DAY);
    const m = await open();
    expect(m.state.overdue).toEqual({ lastOkAt: T0 });
    expect(m.state.lastError).toBe('The copy to your second folder failed: the second backup folder is not available. The copy on this computer was saved.');
    // One story, not "no backup" next to "saved".
    expect(overdueText(m.state)).toBe(`Your second folder has had no copy for over a day. The last one reached it on ${new Date(T0).toLocaleString()}. ${m.state.lastError}`);

    disk.copyFails = undefined;
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(m.state.overdue).toBeUndefined();
    expect(m.state.lastError).toBeUndefined();
  });

  it('keeps the record apart for each library', async () => {
    fakeDesktop();
    saveHealth('lib-old', { okAt: T0 - 9 * DAY });
    await open(manager('lib-new'));
    expect(loadHealth('lib-new')).toEqual({ okAt: T0 });
    expect(localStorage.getItem(`${HEALTH_PREFIX}lib-old`)).toBe(JSON.stringify({ okAt: T0 - 9 * DAY }));
  });

  it('warns a browser that never chose a backup folder, after a day', async () => {
    (window as { showDirectoryPicker?: unknown }).showDirectoryPicker = () => {};
    const m = await open();
    expect(m.state.mode).toBe('none');
    await vi.advanceTimersByTimeAsync(25 * HOUR);
    expect(m.state.overdue).toEqual({ lastOkAt: undefined });
  });
});

describe('the warning on screen', () => {
  let root: Root;
  const mount = async (m: BackupManager) => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    setActiveBackupManager(m);
    await act(async () => { root.render(createElement(BackupOverdueNotice)); });
  };
  const notice = () => document.querySelector('[data-testid="backup-overdue-notice"]');
  const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name || b.ariaLabel === name)!;
  const click = (name: string) => act(async () => { button(name).click(); await vi.advanceTimersByTimeAsync(0); });

  afterEach(async () => { await act(async () => root.unmount()); });

  it('says when and why, backs up on one click and goes away', async () => {
    const disk = fakeDesktop();
    (await open()).stop();
    vi.setSystemTime(T0 + 2 * DAY);
    disk.fail = 'disk full';
    tasks = [MINE, { id: 't2', title: 'Eggs' }];
    await mount(await open());
    expect(notice()?.textContent).toContain(`The last good one was ${new Date(T0).toLocaleString()}.`);
    expect(notice()?.textContent).toContain('choose the backup folder again');
    expect(notice()?.querySelector('a')?.getAttribute('href')).toBe('/settings/backup');

    disk.fail = undefined;
    await click('Back up now');
    expect(notice()).toBeNull();
  });

  it('with no folder chosen says automatic backup is off, also after a download', async () => {
    (window as { showDirectoryPicker?: unknown }).showDirectoryPicker = () => {};
    URL.createObjectURL = () => 'blob:x';
    URL.revokeObjectURL = () => {};
    const m = await open();
    await vi.advanceTimersByTimeAsync(25 * HOUR);
    await mount(m);
    await act(async () => { expect(await m.download()).toBe(true); await vi.advanceTimersByTimeAsync(0); });
    expect(notice()?.querySelector('p')?.textContent).toBe('Automatic backup is off. No backup folder is chosen.');
  });

  it('comes back after being dismissed when the window is next shown', async () => {
    const disk = fakeDesktop();
    saveHealth('lib-a', { okAt: T0 - 2 * DAY });
    disk.fail = 'disk full';
    await mount(await open());
    await click('Dismiss backup warning');
    expect(notice()).toBeNull();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0); });
    expect(notice()).not.toBeNull();
  });
});
