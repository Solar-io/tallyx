/**
 * @vitest-environment jsdom
 */
/**
 * The mutation hooks with the network gone (OFFLINE_FIRST_WEB_PLAN Phase 4): an edit is written
 * to the local copy and the outbox, shows at once, and a failed send never rolls it back. The
 * optimistic-rollback layer used to restore the old value on any network error; with edits held
 * by the outbox that would silently throw the user's work away.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { createAppQueryClient } from '@/lib/queryClient';
import { LocalStore, type FeedPage } from '@/lib/localdb/store';
import { SyncEngine, setActiveEngine } from '@/lib/localdb/engine';
import { useTasksQuery, useUpdateTask, useToggleTaskComplete, useCreateTask, useDeleteTask } from '@/hooks/useTasks';
import { syncLabel } from '@/components/sync/SyncStatus';

const toastError = vi.fn();
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { error: (...a: unknown[]) => toastError(...a), success: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }),
}));

const T1 = { id: 'task-one-xx', rev: 1, userId: 'u1', title: 'Seed task', notes: null, categoryId: null, parentTaskId: null,
  dueDate: null, priority: 'none', difficulty: null, duration: null, isCompleted: false, isArchived: false, isImportant: false,
  reminderAt: null, sortOrder: 1000, createdAt: '2026-01-01T00:00:00.000Z', tagIds: [] as string[] };

const seedFeed = async (): Promise<FeedPage> => ({ userId: 'u1', rev: 1, more: false, tasks: [T1], categories: [], tags: [], deleted: [] });

let n = 0;
afterEach(() => { onlineManager.setOnline(true); setActiveEngine(null); toastError.mockClear(); vi.unstubAllGlobals(); });

async function mount() {
  // The app's real client, with React Query told the browser is offline (it pauses work by default).
  const qc = createAppQueryClient();
  onlineManager.setOnline(false);
  const store = new LocalStore(`hooks-${Date.now()}-${n++}`, seedFeed);
  const send = vi.fn(async () => { throw new TypeError('Failed to fetch'); }); // the network is gone
  const engine = new SyncEngine(store, () => { void qc.invalidateQueries(); }, { send });
  engine.start();
  await engine.kick('manual');
  setActiveEngine(engine);
  // A REST call must never be the way a write is made while the local copy is ready.
  const rest = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
  vi.stubGlobal('fetch', rest);
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(
    () => ({
      list: useTasksQuery({ view: 'all' }),
      done: useTasksQuery({ view: 'completed' }),
      update: useUpdateTask(),
      toggle: useToggleTaskComplete(),
      create: useCreateTask(),
      del: useDeleteTask(),
    }),
    { wrapper },
  );
  await waitFor(() => expect(hook.result.current.list.data?.tasks.map((t) => t.title)).toEqual(['Seed task']));
  return { hook, store, engine, send, rest };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('hooks with the network off', () => {
  it('an edit shows at once and is NOT rolled back when the send fails', async () => {
    const { hook, store, engine, send, rest } = await mount();
    await act(async () => { await hook.result.current.update.mutateAsync({ id: T1.id, data: { title: 'Edited offline' } }); });
    await waitFor(() => expect(hook.result.current.list.data?.tasks[0].title).toBe('Edited offline'));

    await sleep(900); // longer than the replay debounce: the failed send has happened
    expect(send).toHaveBeenCalled();
    expect(hook.result.current.list.data?.tasks[0].title).toBe('Edited offline'); // not rolled back
    expect(hook.result.current.update.isError).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
    expect(await store.pendingCount()).toBe(1);
    expect(rest).not.toHaveBeenCalled();
    engine.stop();
  });

  it('completing moves the task to Completed and stays there while the send keeps failing', async () => {
    const { hook, store, engine } = await mount();
    await act(async () => { await hook.result.current.toggle.mutateAsync(T1.id); });
    await waitFor(() => expect(hook.result.current.list.data?.tasks).toHaveLength(0));
    await waitFor(() => expect(hook.result.current.done.data?.tasks.map((t) => t.title)).toEqual(['Seed task']));
    await sleep(900);
    expect(hook.result.current.done.data?.tasks.map((t) => t.title)).toEqual(['Seed task']);
    expect(toastError).not.toHaveBeenCalled();
    expect(await store.pendingCount()).toBe(1);
    engine.stop();
  });

  it('create and delete work offline and survive the failed send', async () => {
    const { hook, store, engine } = await mount();
    let created: { task: { id: string } } | undefined;
    await act(async () => { created = (await hook.result.current.create.mutateAsync({ title: 'Made offline' })) as never; });
    expect(created!.task.id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    await waitFor(() => expect(hook.result.current.list.data?.tasks.map((t) => t.title).sort()).toEqual(['Made offline', 'Seed task']));
    await act(async () => { await hook.result.current.del.mutateAsync(T1.id); });
    await waitFor(() => expect(hook.result.current.list.data?.tasks.map((t) => t.title)).toEqual(['Made offline']));
    await sleep(900);
    expect(hook.result.current.list.data?.tasks.map((t) => t.title)).toEqual(['Made offline']);
    expect(await store.pendingCount()).toBe(2);
    engine.stop();
  });
});

describe('the status indicator text', () => {
  const s = (state: string, pending: number) => syncLabel({ state: state as never, failures: 0, pending });
  it('says synced, N pending and offline', () => {
    expect(s('idle', 0).text).toBe('Synced');
    expect(s('idle', 3).text).toBe('3 pending');
    expect(s('offline', 0).text).toBe('Offline');
    expect(s('offline', 2).text).toBe('Offline · 2 pending');
    expect(s('signed-out', 1).text).toBe('Sign in to sync · 1 pending');
    expect(s('error', 1)).toMatchObject({ text: 'Sync problem · 1 pending', retry: true });
  });
});
