// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskContextMenu } from '@/components/tasks/TaskContextMenu';
import { BulkActionsToolbar } from '@/components/tasks/BulkActionsToolbar';
import { TaskItem } from '@/components/tasks/TaskItem';
import { useUIStore } from '@/stores/uiStore';
import { taskKeys } from '@/hooks/useTasks';
import type { TaskWithRelations } from '@/types';

const mocks = vi.hoisted(() => ({ single: vi.fn(), mobile: false, toastError: vi.fn() }));
vi.mock('@/hooks/useTasks', async () => ({
  ...await vi.importActual<typeof import('@/hooks/useTasks')>('@/hooks/useTasks'),
  useTasksQuery: () => ({ data: { tasks: [] } }),
  useUpdateTask: () => ({ mutate: mocks.single }),
  useDeleteTask: () => ({ mutate: mocks.single }),
  useToggleTaskComplete: () => ({ mutate: mocks.single }),
  useToggleTaskImportant: () => ({ mutate: mocks.single }),
}));
vi.mock('@/hooks/useCategories', () => ({ useCategoriesQuery: () => ({ data: { categories: [] } }) }));
vi.mock('@/hooks/useTags', () => ({ useTagsQuery: () => ({ data: { tags: [] } }) }));
vi.mock('@/hooks/useSubtasks', () => ({
  useCreateSubtask: () => ({ mutate: vi.fn() }), useMoveTask: () => ({ mutate: vi.fn() }),
  useSubtasksQuery: () => ({ data: { subtasks: [] } }),
  useSubtaskProgress: () => ({ data: { completed: 0, total: 0 } }),
}));
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => mocks.mobile }));
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), isDragging: false }),
}));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));

let client: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;
const row = (id: string): TaskWithRelations => ({
  id, title: `Task ${id}`, parentTaskId: null, priority: 'none', difficulty: null,
  dueDate: null, duration: null, tags: [], attachments: [], category: null, recurrence: null,
  isCompleted: false, isImportant: false,
} as TaskWithRelations);

beforeEach(() => {
  useUIStore.setState(useUIStore.getInitialState(), true);
  mocks.single.mockReset();
  mocks.toastError.mockReset();
  mocks.mobile = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, affected: 2 }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); client.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount(children: React.ReactNode) {
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}
function select(ids: string[]) { act(() => useUIStore.getState().selectAllTasks(ids)); }
function openMenu(id = 'a') {
  mount(<TaskContextMenu task={row(id)}><div data-testid="row">Task row</div></TaskContextMenu>);
  fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 20, clientY: 20 });
}
async function openSubmenu(name: string) {
  const trigger = screen.getByRole('menuitem', { name });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowRight' });
}
async function expectBulk(action: string, payload?: Record<string, unknown>) {
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(fetchMock.mock.calls[0][0]).toBe('/api/tasks/bulk');
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(JSON.parse(init.body as string)).toEqual({ taskIds: ['a', 'b'], action, ...(payload && { payload }) });
  expect(mocks.single).not.toHaveBeenCalled();
}

describe('selection-aware context menu', () => {
  it('uses bulk mode only when the right-clicked task belongs to a selection of multiple tasks', async () => {
    select(['a', 'b']);
    openMenu();
    expect(screen.getByText('2 tasks selected')).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Mark Important' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Add Subtask' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Complete' }));
    await expectBulk('complete');
  });
  it.each([{ ids: [] }, { ids: ['a'] }, { ids: ['b', 'c'] }])('preserves the single-task menu for selection $ids', async ({ ids }) => {
    select(ids);
    openMenu();
    expect(screen.queryByText(/tasks selected/)).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark Complete' }));
    expect(mocks.single).toHaveBeenCalledWith('a');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('sets a date for the complete selection and refreshes lists and counts', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    select(['a', 'b']);
    openMenu();
    await openSubmenu('Due Date');
    const { format, addDays } = await import('date-fns');
    const tomorrow = format(addDays(new Date(), 1), 'yyyy-MM-dd');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Tomorrow' }));
    await expectBulk('setDueDate', { dueDate: tomorrow });
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: taskKeys.counts() }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskKeys.lists() });
    await waitFor(() => expect(useUIStore.getState().selectedTaskIds.size).toBe(0));
  });
  it('clears the complete selection’s date', async () => {
    select(['a', 'b']); openMenu(); await openSubmenu('Due Date');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove date' }));
    await expectBulk('setDueDate', { dueDate: null });
  });
  it('sets priority for the complete selection', async () => {
    select(['a', 'b']); openMenu(); await openSubmenu('Priority');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'High' }));
    await expectBulk('setPriority', { priority: 'high' });
  });
  it('deletes the complete selection, asking first when there is no local copy to undo from', async () => {
    select(['a', 'b']); openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await expectBulk('delete');
    expect(window.confirm).toHaveBeenCalledWith('Delete 2 tasks? This cannot be undone.');
  });
  it('retains selection and reports an unsuccessful action', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Date update failed' }), { status: 400 }));
    select(['a', 'b']); openMenu(); await openSubmenu('Due Date');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove date' }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Date update failed'));
    expect([...useUIStore.getState().selectedTaskIds]).toEqual(['a', 'b']);
  });
});

describe('bulk toolbar due dates', () => {
  it('exposes the same presets, calendar and remove option without right-clicking', async () => {
    select(['a', 'b']);
    mount(<BulkActionsToolbar visibleTaskIds={['a', 'b']} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Due date' }), { key: 'Enter' });
    expect(await screen.findByRole('menuitem', { name: 'Today' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Tomorrow' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Next Week' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Pick a date...' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove date' }));
    await expectBulk('setDueDate', { dueDate: null });
  });
  it('sends the clicked calendar day as a local YYYY-MM-DD date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 3, 23, 30));
    select(['a', 'b']); openMenu(); await openSubmenu('Due Date');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pick a date...' }));
    expect(await screen.findByRole('dialog', { name: 'Set due date' })).toBeTruthy();
    const day = (await screen.findAllByRole('button')).find((button) => button.dataset.day === '10/10/2026')!;
    expect(day).toBeTruthy();
    fireEvent.click(day);
    await expectBulk('setDueDate', { dueDate: '2026-10-10' });
  });

  it('keeps the toolbar calendar mounted after its menu closes and submits a Sunday date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 3, 23, 30));
    select(['a', 'b']);
    mount(<BulkActionsToolbar visibleTaskIds={['a', 'b']} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Due date' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date...' }));
    expect(await screen.findByRole('dialog', { name: 'Set due date' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const day = screen.getAllByRole('button').find((button) => button.dataset.day === '10/11/2026')!;
    expect(day).toBeTruthy();
    fireEvent.click(day);
    await expectBulk('setDueDate', { dueDate: '2026-10-11' });
  });
});

describe('desktop row selection gestures', () => {
  it.each(['metaKey', 'ctrlKey'])('%s toggles a row without opening detail', (modifier) => {
    mount(<TaskItem task={row('a')} tasks={[row('a'), row('b')]} />);
    fireEvent.click(screen.getByText('Task a'), { [modifier]: true });
    expect([...useUIStore.getState().selectedTaskIds]).toEqual(['a']);
    expect(useUIStore.getState().editContext).toBeNull();
    fireEvent.click(screen.getByText('Task a'), { [modifier]: true });
    expect(useUIStore.getState().selectedTaskIds.size).toBe(0);
  });
  it('Shift-click extends the range in displayed order', () => {
    const rows = [row('a'), row('b'), row('c')];
    mount(<>{rows.map((task) => <TaskItem key={task.id} task={task} tasks={rows} />)}</>);
    fireEvent.click(screen.getByText('Task a'), { metaKey: true });
    fireEvent.click(screen.getByText('Task c'), { shiftKey: true });
    expect([...useUIStore.getState().selectedTaskIds]).toEqual(['a', 'b', 'c']);
    expect(useUIStore.getState().editContext).toBeNull();
  });
  it('plain click then Shift-click selects the whole range, both ends included', () => {
    const rows = [row('a'), row('b'), row('c'), row('d')];
    mount(<>{rows.map((task) => <TaskItem key={task.id} task={task} tasks={rows} />)}</>);
    fireEvent.click(screen.getByText('Task b'));
    expect(useUIStore.getState().selectedTaskIds.size).toBe(0);
    fireEvent.click(screen.getByText('Task d'), { shiftKey: true });
    expect([...useUIStore.getState().selectedTaskIds]).toEqual(['b', 'c', 'd']);
  });
  it('plain click still opens detail', () => {
    mount(<TaskItem task={row('a')} />);
    fireEvent.click(screen.getByText('Task a'));
    expect(useUIStore.getState().editContext).toEqual({ type: 'parent', taskId: 'a' });
    expect(useUIStore.getState().selectedTaskIds.size).toBe(0);
  });
  it('mobile taps still open detail and selection checkboxes still toggle', () => {
    mocks.mobile = true;
    select(['b']);
    mount(<TaskItem task={row('a')} />);
    fireEvent.click(screen.getByText('Task a'));
    expect(useUIStore.getState().editContext).toEqual({ type: 'parent', taskId: 'a' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Task a' }));
    expect([...useUIStore.getState().selectedTaskIds]).toEqual(['b', 'a']);
  });

  it('shift-click on a row does not start a browser text selection', () => {
    mount(<TaskItem task={row('a')} tasks={[row('a')]} />);
    const el = screen.getByText('Task a').closest('.task-row') as HTMLElement;
    // fireEvent returns false when preventDefault was called (mousedown default = start text selection)
    expect(fireEvent.mouseDown(el, { shiftKey: true })).toBe(false);
    expect(fireEvent.mouseDown(el)).toBe(true);
  });
});
