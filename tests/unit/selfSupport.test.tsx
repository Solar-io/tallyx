/**
 * @vitest-environment jsdom
 *
 * The log, the failure messages, the sync notice, start clean and the recovery screen.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import Dexie from 'dexie';
import { RecoveryScreen } from '@/components/help/RecoveryScreen';
import { syncProblem } from '@/components/sync/syncProblem';
import { logEvent, logText, readLog, LOG_KEY, MAX_LOG } from '@/lib/log/appLog';
import { createAppQueryClient } from '@/lib/queryClient';
import { problemText } from '@/lib/problemText';
import { startClean } from '@/lib/reset/startClean';
import { getOrCreateActiveLibrary, getActiveLibraryId, listLibraries, updateLibrary } from '@/lib/localdb/device/meta';
import { DeviceStore } from '@/lib/localdb/device/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => localStorage.clear());
afterEach(async () => {
  for (const name of await Dexie.getDatabaseNames()) await Dexie.delete(name);
  document.body.innerHTML = '';
});

describe('the app log', () => {
  it('keeps no message, name or stack text that could hold a task, key or code', () => {
    const error = new Error('Buy a ring for Robin; key sk-SECRET123; code ABCD-EFGH');
    error.name = 'Robin';
    error.stack = 'Error: Buy a ring\n at https://host.example/secret-path.js:1:2';
    logEvent('save-failed', { error, status: 500 });

    const text = logText(['header']) + localStorage.getItem(LOG_KEY);
    for (const secret of ['Robin', 'ring', 'SECRET123', 'ABCD', 'host.example']) expect(text).not.toContain(secret);
    expect(text).toContain('A change could not be saved (Error, status 500)');
  });

  it('keeps the last entries only, and ignores what it did not write', () => {
    for (let i = 0; i < MAX_LOG + 5; i++) logEvent('sync-failed', { count: i });
    expect(readLog()).toHaveLength(MAX_LOG);
    expect(readLog()[0].count).toBe(5);
    localStorage.setItem(LOG_KEY, 'not json');
    expect(readLog()).toEqual([]);
  });

  it('records a failed save from any mutation', async () => {
    const client = createAppQueryClient();
    const mutation = client.getMutationCache().build(client, {
      retry: 0,
      mutationFn: async () => { throw new TypeError('secret title'); },
      onError: () => {},
    });
    await mutation.execute(undefined).catch(() => {});
    expect(readLog().map((e) => [e.event, e.name])).toEqual([['save-failed', 'TypeError']]);
  });
});

describe('problemText', () => {
  it('says what to do and never repeats the error', () => {
    expect(problemText(new Error('UNIQUE constraint failed: tasks.title'))).toBe(
      'Your change was not saved. Try again. If it keeps happening, reload Tallyx, or save a log under Settings > Help.',
    );
    expect(problemText(new TypeError('Failed to fetch'))).toContain('Check your connection');
    expect(problemText(Object.assign(new Error('x'), { name: 'QuotaExceededError' }))).toContain('out of storage');
  });
});

describe('syncProblem', () => {
  const status = (state: 'error' | 'signed-out' | 'idle', failures = 0) => ({ state, failures, pending: 0 });

  it('speaks up for a lasting failure and says what to do', () => {
    expect(syncProblem(status('idle'), null)).toBeNull();
    expect(syncProblem(status('error', 1), null)).toBeNull();
    expect(syncProblem(status('error', 3), null)).toMatchObject({ retry: true, text: expect.stringContaining('press Retry') });
    expect(syncProblem(status('signed-out'), null)?.text).toContain('Sign in again');
    expect(syncProblem(status('idle'), { tag: 'Stopped', tone: 'bad', retry: true, short: '', text: 'Sync stopped' })?.text)
      .toBe('Sync stopped. Check your connection, then press Retry. Your changes are kept on this device.');
  });
});

describe('start clean', () => {
  it('sets the device library aside untouched, so nothing can sync as a delete', async () => {
    const lib = await getOrCreateActiveLibrary();
    await updateLibrary(lib.libraryId, { mailboxId: 'mailbox-1' });
    const store = new DeviceStore(lib.libraryId);
    await store.init();
    await store.deviceDb.tasks.put({ id: 't1', title: 'Keep me' } as never);
    store.db.close();
    const cache = new Dexie('tallyx-account-1');
    cache.version(1).stores({ tasks: 'id' });
    await cache.open();
    cache.close();
    localStorage.setItem('tallyx-ui', '{}');

    await startClean();

    const active = await getActiveLibraryId();
    expect(active).not.toBe(lib.libraryId);
    const libs = await listLibraries();
    expect(libs.map((l) => l.libraryId)).toEqual([lib.libraryId, active]);
    expect(libs[0].name).toMatch(/^Set aside /);
    expect(libs[0].mailboxId).toBeUndefined();
    expect(libs[1].samples).toBeUndefined();

    const kept = new DeviceStore(lib.libraryId);
    expect((await kept.deviceDb.tasks.toArray()).map((t) => t.title)).toEqual(['Keep me']);
    expect(await kept.deviceDb.tombstones.count()).toBe(0);
    expect(await kept.deviceDb.ds.count()).toBe(0);
    kept.db.close();
    expect(await Dexie.exists('tallyx-account-1')).toBe(false);
    expect(localStorage.getItem('tallyx-ui')).toBeNull();
  });
});

describe('the recovery screen', () => {
  it('asks before starting clean, offers a backup, and shows no error text', async () => {
    await getOrCreateActiveLibrary();
    const before = await getActiveLibraryId();
    const retry = vi.fn();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(createElement(RecoveryScreen, { error: new Error('secret title'), retry })));
    const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;

    expect(host.textContent).toContain('Tallyx stopped working');
    expect(host.textContent).not.toContain('secret title');
    expect(readLog().map((e) => e.event)).toEqual(['screen-crashed']);

    await act(async () => button('Start clean…').click());
    expect(host.textContent).toContain('Save a backup first.');
    expect(host.textContent).toContain('Your other devices keep all their tasks.');
    expect(button('Save backup')).toBeDefined();
    await act(async () => button('Cancel').click());
    expect(await getActiveLibraryId()).toBe(before);

    await act(async () => button('Try again').click());
    expect(retry).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });
});
