// @vitest-environment jsdom
/**
 * The task row carries data-pri-row (the hook globals.css tints) on both the desktop grid row and
 * the phone row, only while the task is open and not selected.
 */
import { act, cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskItem } from '@/components/tasks/TaskItem';
import { useUIStore } from '@/stores/uiStore';
import type { TaskWithRelations } from '@/types';

const mocks = vi.hoisted(() => ({ mobile: false }));
vi.mock('@/hooks/useTasks', async () => ({
  ...await vi.importActual<typeof import('@/hooks/useTasks')>('@/hooks/useTasks'),
  useUpdateTask: () => ({ mutate: vi.fn() }),
  useToggleTaskComplete: () => ({ mutate: vi.fn() }),
  useToggleTaskImportant: () => ({ mutate: vi.fn() }),
  useDeleteTask: () => ({ mutate: vi.fn() }),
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

let client: QueryClient;

function task(over: Partial<TaskWithRelations>): TaskWithRelations {
  return {
    id: 't1', title: 'Renew car registration', parentTaskId: null, priority: 'high', difficulty: null,
    dueDate: null, duration: null, tags: [], attachments: [], category: null, recurrence: null,
    isCompleted: false, isImportant: false, ...over,
  } as TaskWithRelations;
}

/** The row element: the one that holds the title (desktop .task-row, or the phone row div). */
function rowFor(container: HTMLElement): HTMLElement {
  const title = [...container.querySelectorAll('span,div')].find((e) => e.textContent === 'Renew car registration')!;
  return (mocks.mobile ? title.closest('.group') : title.closest('.task-row')) as HTMLElement;
}

function mount(t: TaskWithRelations) {
  const { container } = render(
    <QueryClientProvider client={client}><TaskItem task={t} tasks={[t]} /></QueryClientProvider>,
  );
  return rowFor(container);
}

beforeEach(() => {
  useUIStore.setState(useUIStore.getInitialState(), true);
  client = new QueryClient();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });

describe.each([
  ['desktop', false],
  ['phone', true],
])('%s row', (_name, mobile) => {
  beforeEach(() => { mocks.mobile = mobile; });

  it.each(['high', 'medium', 'low'] as const)('an open %s task is marked for shading', (priority) => {
    const row = mount(task({ priority }));
    expect(row).not.toBeNull();
    expect(row.getAttribute('data-pri-row')).toBe(priority);
  });

  it('a task with no priority is not', () => {
    expect(mount(task({ priority: 'none' })).hasAttribute('data-pri-row')).toBe(false);
  });

  it('a finished task is not, even at high priority', () => {
    expect(mount(task({ isCompleted: true })).hasAttribute('data-pri-row')).toBe(false);
  });

  it('the selected task is not (the selection colour shows instead)', () => {
    act(() => useUIStore.getState().setEditContext({ type: 'parent', taskId: 't1' }));
    expect(mount(task({})).hasAttribute('data-pri-row')).toBe(false);
  });

  it('a multi-selected task is not', () => {
    act(() => useUIStore.getState().selectAllTasks(['t1']));
    expect(mount(task({})).hasAttribute('data-pri-row')).toBe(false);
  });
});
