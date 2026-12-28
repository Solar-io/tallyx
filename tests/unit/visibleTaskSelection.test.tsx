// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYOUT_PRESETS } from '@/lib/layout';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';
import { useTaskListData } from '@/hooks/useTaskListData';
import { TaskControls } from '@/components/tasks/TaskControls';
import { selectedVisibleTaskIds } from '@/lib/taskSelection';
import type { TaskWithRelations } from '@/types';

const query = vi.hoisted(() => ({ tasks: [] as TaskWithRelations[], isLoading: false }));
vi.mock('@/hooks/useTasks', () => ({ useTasksQuery: () => ({ data: { tasks: query.tasks }, isLoading: query.isLoading }) }));
vi.mock('@/hooks/useCurrentDate', () => ({ useCurrentDate: () => '2026-10-03' }));

function task(id: string, overrides: Partial<TaskWithRelations> = {}): TaskWithRelations {
  return { id, parentTaskId: null, priority: 'none', difficulty: null, dueDate: null, duration: null, ...overrides } as TaskWithRelations;
}

beforeEach(() => {
  useUIStore.setState(useUIStore.getInitialState(), true);
  useLayoutStore.setState({ layout: LAYOUT_PRESETS.full }); // the simple layout has no select-all
  query.tasks = [];
  query.isLoading = false;
});
afterEach(cleanup);

describe('visible task selection', () => {
  it('excludes subtasks hidden by the All view', () => {
    query.tasks = [task('parent'), task('child', { parentTaskId: 'parent', dueDate: '2026-10-03' })];
    const { result } = renderHook(() => useTaskListData());
    expect(result.current.visibleTaskIds).toEqual(['parent']);
  });

  it('includes only dated subtasks in Planned and excludes collapsed groups', () => {
    useUIStore.getState().setCurrentView('planned');
    useUIStore.getState().setViewGrouping('planned', 'priority');
    query.tasks = [task('hidden', { priority: 'high' }), task('parent'),
      task('dated-child', { parentTaskId: 'parent', dueDate: '2026-10-03' }),
      task('undated-child', { parentTaskId: 'parent' })];
    useUIStore.getState().toggleGroup('High');
    const { result } = renderHook(() => useTaskListData());
    expect(result.current.visibleTaskIds).toEqual(['parent', 'dated-child']);
  });

  it.each(['today', 'reminders'] as const)('orders subtasks among the tasks in %s, not after them', (view) => {
    useUIStore.getState().setCurrentView(view);
    // as the query returns them: root tasks, then subtasks
    query.tasks = [
      task('later', { dueDate: '2026-10-03', reminderAt: '2026-10-05T09:00:00.000Z' as never }),
      task('urgent-child', { parentTaskId: 'later', priority: 'high', dueDate: '2026-10-03', reminderAt: '2026-10-04T09:00:00.000Z' as never }),
    ];
    const { result } = renderHook(() => useTaskListData());
    expect(result.current.visibleTaskIds).toEqual(['urgent-child', 'later']);
  });

  it.each([['today', 'Important first'], ['reminders', 'Reminder time'], ['all', 'Manual']] as const)(
    'names the default order of %s "%s"', (view, label) => {
      useUIStore.getState().setCurrentView(view);
      render(<TaskControls visibleTaskIds={[]} total={0} onSelectAll={() => {}} />);
      expect(screen.getByText(label, { exact: false })).toBeTruthy();
    });

  it('uses category-only query results with no grouping', () => {
    useUIStore.getState().setSelectedCategoryId('list', ['child-list']);
    useUIStore.getState().setSearchQuery('sysmon');
    query.tasks = [task('match')];
    const { result } = renderHook(() => useTaskListData());
    expect(result.current.visibleTaskIds).toEqual(['match']);
    expect(result.current.groupedTasks.map((group) => group.label)).toEqual(['All tasks']);
  });

  it.each(['view', 'category', 'search'] as const)('clears selection synchronously on %s changes', (change) => {
    useUIStore.getState().selectAllTasks(['hidden']);
    if (change === 'view') useUIStore.getState().setCurrentView('today');
    if (change === 'category') useUIStore.getState().setSelectedCategoryId('another-list');
    if (change === 'search') useUIStore.getState().setSearchQuery('sysmon');
    expect([...useUIStore.getState().selectedTaskIds]).toEqual([]);
    expect(useUIStore.getState().isMultiSelectMode).toBe(false);
  });

  it('intersects bulk action IDs with visible rows, preserving display order', () => {
    expect(selectedVisibleTaskIds(['match-2', 'match-1'], new Set(['hidden', 'match-1', 'match-2'])))
      .toEqual(['match-2', 'match-1']);
  });

  it('shows none/some/all states, selects the whole visible set and clears on the next click', () => {
    render(<TaskControls visibleTaskIds={['a', 'b']} total={2} onSelectAll={() => useUIStore.getState().selectAllTasks(['a', 'b'])} />);
    const control = screen.getByRole('checkbox', { name: 'Select all (2)' });
    expect(control.getAttribute('aria-checked')).toBe('false');
    act(() => useUIStore.getState().toggleTaskSelection('a'));
    expect(control.getAttribute('aria-checked')).toBe('mixed');
    fireEvent.click(control);
    expect([...useUIStore.getState().selectedTaskIds]).toEqual(['a', 'b']);
    expect(control.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(control);
    expect([...useUIStore.getState().selectedTaskIds]).toEqual([]);
    expect(control.getAttribute('aria-checked')).toBe('false');
  });

  it('disables select-all when no tasks are displayed', () => {
    render(<TaskControls visibleTaskIds={[]} total={0} onSelectAll={() => {}} />);
    const control = screen.getByRole('checkbox', { name: 'Select all (0)' });
    expect(control.hasAttribute('disabled')).toBe(true);
    expect(control.getAttribute('aria-checked')).toBe('false');
  });
});
