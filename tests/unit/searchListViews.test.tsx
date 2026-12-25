/**
 * @vitest-environment jsdom
 */
/**
 * Search in the list views, over a device library: the real hook, store and views. Subtasks
 * must be found, and a search with no hit must say so rather than claim there are no tasks.
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createId } from '@paralleldrive/cuid2';
import { createAppQueryClient } from '@/lib/queryClient';
import { setActiveEngine } from '@/lib/localdb/engine';
import { DeviceEngine } from '@/lib/localdb/device/engine';
import { DeviceStore } from '@/lib/localdb/device/store';
import { createCategoryLocal, createTaskLocal, getWriteContext } from '@/lib/localdb/writes';
import { useTaskListData } from '@/hooks/useTaskListData';
import { useUIStore } from '@/stores/uiStore';
import { EmptyState } from '@/components/tasks/EmptyState';

const open: Array<{ store: DeviceStore; engine: DeviceEngine }> = [];
afterEach(() => {
  cleanup();
  for (const o of open.splice(0)) { o.engine.stop(); o.store.db.close(); }
  setActiveEngine(null);
  useUIStore.setState({ searchQuery: '', selectedCategoryId: null, selectedCategoryChildIds: [], currentView: 'all' });
});

/** A list holding "Plan trip", with a subtask added as the app adds one (no list of its own). */
async function seed() {
  const store = new DeviceStore(createId());
  await store.init();
  const engine = new DeviceEngine(store, () => {});
  engine.start();
  setActiveEngine(engine);
  open.push({ store, engine });
  const ctx = (await getWriteContext())!;
  const list = (await createCategoryLocal(ctx, { name: 'Travel' })).category as unknown as { id: string };
  const parent = (await createTaskLocal(ctx, { title: 'Plan trip', categoryId: list.id })).task as unknown as { id: string };
  await createTaskLocal(ctx, { title: 'Book flights', notes: 'compare fares first' }, parent.id);
  return list.id;
}

async function titles(expected: string[]) {
  const client = createAppQueryClient();
  const hook = renderHook(() => useTaskListData(), {
    wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children),
  });
  await waitFor(() => {
    expect(hook.result.current.data).toBeDefined();
    expect(hook.result.current.visibleTasks.map((t) => t.title).sort()).toEqual(expected);
  });
}

describe('search in list views', () => {
  it.each(['Book', 'fares'])('All tasks finds a subtask by "%s"', async (query) => {
    await seed();
    useUIStore.setState({ currentView: 'all', searchQuery: query });
    await titles(['Book flights']);
  });

  it.each(['Book', 'fares'])('a list finds a subtask of its task by "%s"', async (query) => {
    const listId = await seed();
    useUIStore.setState({ selectedCategoryId: listId, searchQuery: query });
    await titles(['Book flights']);
  });

  it('without a search the list and All tasks still show only the parent', async () => {
    const listId = await seed();
    useUIStore.setState({ currentView: 'all' });
    await titles(['Plan trip']);
    useUIStore.setState({ selectedCategoryId: listId });
    await titles(['Plan trip']);
  });

  it('says nothing matched, with no first-task prompt or import link', () => {
    useUIStore.setState({ currentView: 'all', searchQuery: 'zzz' });
    render(createElement(EmptyState));
    expect(screen.getByText('No matches')).toBeTruthy();
    expect(screen.getByText(/Nothing here matches “zzz”/)).toBeTruthy();
    expect(screen.queryByText('No tasks yet')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
