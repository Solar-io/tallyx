// @vitest-environment jsdom
/** The Settings > Layout page itself: every control on it changes the saved layout and the preview. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayoutSettings } from '@/components/settings/LayoutSettings';
import { ImportSettings } from '@/components/settings/ImportSettings';
import { LAYOUT_PRESETS, matchPreset, type AboveId, type ColumnId } from '@/lib/layout';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';

const mocks = vi.hoisted(() => ({ applyImport: vi.fn(async () => 1) }));
vi.mock('@/hooks/useSubtasks', () => ({
  useCreateSubtask: () => ({ mutate: vi.fn() }), useMoveTask: () => ({ mutate: vi.fn() }),
  useSubtasksQuery: () => ({ data: { subtasks: [] } }), useSubtaskProgress: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useCategories', () => ({ useCategoriesQuery: () => ({ data: { categories: [] } }) }));
vi.mock('@/hooks/useTags', () => ({ useTagsQuery: () => ({ data: { tags: [] } }) }));
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => false }));
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), isDragging: false }),
}));
vi.mock('@/lib/import/run', () => ({
  previewImport: vi.fn(async () => ({
    backup: {}, sample: [], warnings: [],
    counts: { tasks: 1, subtasks: 0, completed: 0, repeating: 0, alreadyImported: 0, lists: 0, tags: 0 },
  })),
  applyImport: mocks.applyImport,
}));

let client: QueryClient;
const layout = () => useLayoutStore.getState().layout;
const preview = () => screen.getByTestId('layout-preview');
const toggle = (name: string) => screen.getByRole('checkbox', { name });
const page = () => render(
  <QueryClientProvider client={client}><LayoutSettings /><Toaster /></QueryClientProvider>,
);

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  useUIStore.setState(useUIStore.getInitialState(), true);
  useLayoutStore.setState({ layout: LAYOUT_PRESETS.simple });
  client = new QueryClient();
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });

it('one click switches between Simple and Full, and says which one is on', () => {
  page();
  const simple = screen.getByRole('button', { name: /^Simple/ });
  const full = screen.getByRole('button', { name: /^Full/ });
  expect(simple.getAttribute('aria-pressed')).toBe('true');
  expect(preview().querySelector('.task-head')).toBeNull();

  fireEvent.click(full);
  expect(matchPreset(layout())).toBe('full');
  expect(full.getAttribute('aria-pressed')).toBe('true');
  expect(simple.getAttribute('aria-pressed')).toBe('false');
  expect(preview().querySelector('.task-head')).not.toBeNull();

  fireEvent.click(simple);
  expect(matchPreset(layout())).toBe('simple');
});

it.each<[string, ColumnId]>([
  ['List', 'list'], ['Due date', 'due'], ['Due time', 'time'], ['Duration', 'duration'], ['Reminder', 'reminder'],
  ['Repeat', 'repeat'], ['Difficulty', 'difficulty'], ['Tags', 'tags'], ['Priority', 'priority'], ['Important', 'important'],
])('On each task: %s', (label, id) => {
  page();
  const before = layout().columns[id];
  expect(toggle(label).getAttribute('aria-checked')).toBe(String(before));
  fireEvent.click(toggle(label));
  expect(layout().columns).toEqual({ ...LAYOUT_PRESETS.simple.columns, [id]: !before });
  expect(toggle(label).getAttribute('aria-checked')).toBe(String(!before));
  expect(screen.queryByText(/You are using your own mix/)).not.toBeNull();
  fireEvent.click(toggle(label));
  expect(matchPreset(layout())).toBe('simple');
});

it.each<[string, AboveId]>([
  ['Breadcrumb', 'breadcrumb'], ['New task button', 'newTask'], ['Counts', 'counts'], ['Select all', 'selectAll'],
  ['Sort', 'sort'], ['Filter', 'filter'], ['Group', 'group'], ['Column headings', 'headings'],
])('Above the list: %s', (label, id) => {
  page();
  fireEvent.click(toggle(label));
  expect(layout().above).toEqual({ ...LAYOUT_PRESETS.simple.above, [id]: true });
  expect(toggle(label).getAttribute('aria-checked')).toBe('true');
});

it('Row height', () => {
  page();
  expect((screen.getByRole('radio', { name: 'Roomy' }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: 'Compact' }));
  expect(layout().rows).toBe('compact');
  expect(preview().querySelector('.is-roomy')).toBeNull();
});

describe('Task details', () => {
  it.each([
    ['Always open', 'always'], ['Hidden', 'hidden'],
  ])('%s', (label, mode) => {
    page();
    fireEvent.click(screen.getByRole('radio', { name: label }));
    expect(layout().details).toBe(mode);
    fireEvent.click(screen.getByRole('radio', { name: 'Open when I click a task' }));
    expect(layout().details).toBe('click');
  });

  it('choosing Hidden puts away the task that was open', () => {
    useUIStore.getState().selectParentTask('t1');
    expect(useUIStore.getState().detailPanelOpen).toBe(true);
    page();
    fireEvent.click(screen.getByRole('radio', { name: 'Hidden' }));
    expect(useUIStore.getState().detailPanelOpen).toBe(false);
  });
});

it('a preset picked over a hand-made mix can be undone', async () => {
  page();
  fireEvent.click(toggle('Tags'));
  fireEvent.click(toggle('Sort'));
  const mix = layout();
  fireEvent.click(screen.getByRole('button', { name: /^Full/ }));
  expect(matchPreset(layout())).toBe('full');
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(layout()).toEqual(mix);
});

