/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import Dexie from 'dexie';
import { LocalStore, type FeedPage } from '@/lib/localdb/store';
import { SyncEngine, getActiveEngine, setActiveEngine } from '@/lib/localdb/engine';
import { clearLocalDataForSignOut } from '@/lib/localdb/signout';

let currentUser: { id: string } | null = null;
vi.mock('@/hooks/useCurrentUser', () => ({ useAccount: () => ({ accountId: currentUser?.id ?? null }) }));
import { LocalSyncProvider } from '@/components/providers/LocalSyncProvider';

const oneTaskFeed = (userId: string) => async (): Promise<FeedPage> => ({
  userId, rev: 1, more: false, tasks: [{ id: 't1', rev: 1, tagIds: [], userId }], categories: [], tags: [], deleted: [],
});

beforeEach(() => {
  setActiveEngine(null);
  currentUser = null;
});

describe('clearLocalDataForSignOut', () => {
  it('stops the engine, deletes tallyx-<accountId> and clears the query cache', async () => {
    const fetchPage = vi.fn(oneTaskFeed('u1'));
    const store = new LocalStore('acct-signout', fetchPage);
    const engine = new SyncEngine(store);
    engine.start();
    await engine.kick('manual');
    setActiveEngine(engine);
    expect(await Dexie.exists('tallyx-acct-signout')).toBe(true);

    const qc = new QueryClient();
    qc.setQueryData(['tasks'], [{ id: 't1' }]);
    await clearLocalDataForSignOut(qc);

    expect(await Dexie.exists('tallyx-acct-signout')).toBe(false);
    expect(qc.getQueryData(['tasks'])).toBeUndefined();
    expect(getActiveEngine()).toBeNull();
    const before = fetchPage.mock.calls.length;
    await engine.kick('manual'); // stopped
    expect(fetchPage.mock.calls.length).toBe(before);
  });
});

describe('clearLocalDataForSignOut without an active engine', () => {
  it('still deletes every tallyx-* database, and keeps the backup-folder link database', async () => {
    for (const name of ['tallyx-orphan-A', 'tallyx-orphan-B']) {
      const d = new Dexie(name);
      d.version(1).stores({ tasks: 'id' });
      await d.open();
      await d.table('tasks').put({ id: 't1' });
      d.close();
    }
    const link = new Dexie('txbackup-folder');
    link.version(1).stores({ handles: '' });
    await link.open();
    link.close();
    expect(getActiveEngine()).toBeNull();

    const qc = new QueryClient();
    qc.setQueryData(['tasks'], [{ id: 't1' }]);
    await clearLocalDataForSignOut(qc);

    expect(await Dexie.exists('tallyx-orphan-A')).toBe(false);
    expect(await Dexie.exists('tallyx-orphan-B')).toBe(false);
    expect(await Dexie.exists('txbackup-folder')).toBe(true);
    expect(qc.getQueryData(['tasks'])).toBeUndefined();
  });
});

describe('LocalSyncProvider account switch', () => {
  it('clears the query cache when the account changes, not on first sign-in or re-render', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const qc = new QueryClient();
    const tree = () => createElement(QueryClientProvider, { client: qc }, createElement(LocalSyncProvider));
    const root = createRoot(document.createElement('div'));
    const renderTree = async () => { await act(async () => { root.render(tree()); }); };

    currentUser = { id: 'acct-A' };
    await renderTree();
    qc.setQueryData(['tasks'], [{ id: 'A-row' }]);
    await renderTree();
    expect(qc.getQueryData(['tasks'])).toEqual([{ id: 'A-row' }]);

    currentUser = null; // expired session: cache and copy stay
    await renderTree();
    expect(qc.getQueryData(['tasks'])).toEqual([{ id: 'A-row' }]);

    currentUser = { id: 'acct-B' };
    await renderTree();
    expect(qc.getQueryData(['tasks'])).toBeUndefined();
    await act(async () => { root.unmount(); });
  });
});
