// @vitest-environment jsdom
/**
 * Completing several tasks at once offers Undo, and Undo puts back exactly what that action
 * completed. The real bulk hook over a real device library; expected values are hardcoded.
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createId } from '@paralleldrive/cuid2';
import type { ReactNode } from 'react';
import { useBulkTaskAction } from '@/hooks/useBulkTasks';
import { DeviceStore } from '@/lib/localdb/device/store';
import { DeviceEngine } from '@/lib/localdb/device/engine';
import { setActiveEngine } from '@/lib/localdb/engine';
import { createTaskLocal, getWriteContext, toggleCompleteLocal, type WriteContext } from '@/lib/localdb/writes';

const { toast } = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), success: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast }));

const open: Array<{ store: DeviceStore; engine: DeviceEngine }> = [];
afterEach(() => {
  cleanup();
  for (const o of open.splice(0)) { o.engine.stop(); o.store.db.close(); }
  setActiveEngine(null);
  toast.mockClear();
});

async function boot() {
  const store = new DeviceStore(createId());
  await store.init();
  const engine = new DeviceEngine(store, () => {});
  engine.start();
  setActiveEngine(engine);
  open.push({ store, engine });
  return { store, ctx: (await getWriteContext())! };
}

const add = async (ctx: WriteContext, input: Record<string, unknown>, parentId?: string) =>
  (await createTaskLocal(ctx, input, parentId)).task.id as string;

async function state(store: DeviceStore) {
  store.invalidate();
  return (await store.snapshot())!.tasks
    .map((t) => `${t.title}${t.dueDate ? ` ${t.dueDate}` : ''}: ${t.isCompleted ? 'done' : 'open'}`)
    .sort();
}

async function completeSeveral(ids: string[]) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useBulkTaskAction(), { wrapper });
  await act(async () => { await result.current.mutateAsync({ taskIds: ids, action: 'complete' }); });
}

/** Press the Undo button of the one message shown, and wait for the write. */
async function pressUndo() {
  expect(toast).toHaveBeenCalledTimes(1);
  const [message, options] = toast.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
  expect(options.action.label).toBe('Undo');
  await act(async () => { options.action.onClick(); });
  return message;
}

describe('completing several tasks offers Undo', () => {
  it('reopens what it completed, leaves earlier completions, and leaves no repeat behind', async () => {
    const { store, ctx } = await boot();
    const milk = await add(ctx, { title: 'Milk' });
    const old = await add(ctx, { title: 'Old' });
    await toggleCompleteLocal(ctx, old);
    const water = await add(ctx, { title: 'Water', dueDate: '2027-01-05', recurrence: { pattern: 'daily', interval: 1, baseOnCompletion: false } });

    await completeSeveral([milk, old, water]);
    expect(await state(store)).toEqual(['Milk: done', 'Old: done', 'Water 2027-01-05: done', 'Water 2027-01-06: open']);

    expect(await pressUndo()).toBe('Completed 2 tasks');
    await waitFor(async () => expect(await state(store)).toEqual(['Milk: open', 'Old: done', 'Water 2027-01-05: open']));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reopens the subtasks and parent that completing carried along, not ones done before', async () => {
    const { store, ctx } = await boot();
    const pack = await add(ctx, { title: 'Pack', dueDate: '2027-01-05', recurrence: { pattern: 'weekly', interval: 1, baseOnCompletion: false } });
    await add(ctx, { title: 'Socks' }, pack);
    const shoes = await add(ctx, { title: 'Shoes' }, pack);
    await toggleCompleteLocal(ctx, shoes);
    const trip = await add(ctx, { title: 'Trip' });
    await ctx.store.db.table('tasks').update(trip, { subtaskSettings: { autoComplete: true } });
    const book = await add(ctx, { title: 'Book' }, trip);

    await completeSeveral([pack, book]);
    expect(await state(store)).toEqual(
      ['Book: done', 'Pack 2027-01-05: done', 'Pack 2027-01-12: open', 'Shoes: done', 'Shoes: open', 'Socks: done', 'Socks: open', 'Trip: done']);

    expect(await pressUndo()).toBe('Completed 2 tasks');
    await waitFor(async () => expect(await state(store)).toEqual(
      ['Book: open', 'Pack 2027-01-05: open', 'Shoes: done', 'Socks: open', 'Trip: open']));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a subtask picked before its repeating parent still leaves one copy of the parent', async () => {
    const { store, ctx } = await boot();
    const pack = await add(ctx, { title: 'Pack', dueDate: '2027-01-05', recurrence: { pattern: 'weekly', interval: 1, baseOnCompletion: false } });
    await ctx.store.db.table('tasks').update(pack, { subtaskSettings: { autoComplete: true } });
    const socks = await add(ctx, { title: 'Socks' }, pack);
    const hat = await add(ctx, { title: 'Hat' }, pack);

    await completeSeveral([hat, pack, socks]);
    await pressUndo();
    await waitFor(async () => expect(await state(store)).toEqual(['Hat: open', 'Pack 2027-01-05: open', 'Socks: open']));
  });

  it('says nothing when every picked task was already done', async () => {
    const { ctx } = await boot();
    const old = await add(ctx, { title: 'Old' });
    await toggleCompleteLocal(ctx, old);
    await completeSeveral([old]);
    expect(toast).not.toHaveBeenCalled();
  });

  /** A repeating row from before every one got a series: restored or written by an older build. */
  const addSeriesless = async (ctx: WriteContext) => {
    const id = await add(ctx, { title: 'Water', dueDate: '2027-01-05', recurrence: { pattern: 'daily', interval: 1, baseOnCompletion: false } });
    await ctx.store.db.table('tasks').update(id, { seriesId: null });
    return id;
  };

  it('leaves no next copy of a repeating task that had no series yet', async () => {
    const { store, ctx } = await boot();
    const milk = await add(ctx, { title: 'Milk' });
    const water = await addSeriesless(ctx);

    await completeSeveral([milk, water]);
    expect(await state(store)).toEqual(['Milk: done', 'Water 2027-01-05: done', 'Water 2027-01-06: open']);

    await pressUndo();
    await waitFor(async () => expect(await state(store)).toEqual(['Milk: open', 'Water 2027-01-05: open']));
  });

  it('nor does undoing that one task alone, and completing it again makes one copy', async () => {
    const { store, ctx } = await boot();
    const water = await addSeriesless(ctx);
    await toggleCompleteLocal(ctx, water);
    await toggleCompleteLocal(ctx, water);
    expect(await state(store)).toEqual(['Water 2027-01-05: open']);
    await toggleCompleteLocal(ctx, water);
    expect(await state(store)).toEqual(['Water 2027-01-05: done', 'Water 2027-01-06: open']);
  });
});
