'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useUIStore, SMART_VIEWS } from '@/stores/uiStore';
import { useCategoriesQuery } from '@/hooks/useCategories';
import { ListToolbar } from '@/components/tasks/ListToolbar';
import { TaskList } from '@/components/tasks/TaskList';
import { ArchivedList } from '@/components/tasks/ArchivedList';
import { QuickAddTask } from '@/components/tasks/QuickAddTask';
import { BulkActionsToolbar } from '@/components/tasks/BulkActionsToolbar';
import { KeyboardShortcutsDialog } from '@/components/keyboard/KeyboardShortcutsDialog';
import { CommandPalette } from '@/components/keyboard/CommandPalette';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useGlobalShortcuts } from '@/hooks/useGlobalShortcuts';
import { useTaskListData } from '@/hooks/useTaskListData';
import { selectedVisibleTaskIds } from '@/lib/taskSelection';
import { useCurrentDate } from '@/hooks/useCurrentDate';
import { ViewHeader } from './ViewHeader';

export function CenterPanel() {
  const {
    currentView,
    selectedCategoryId,
  } = useUIStore();
  const { data: categoriesData } = useCategoriesQuery();
  const [showShortcutsDialog, setShowShortcutsDialog] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const quickAddInputRef = useRef<HTMLInputElement>(null);

  // Kept for compatibility with existing keybindings (n, /, ?) — sidebar owns
  // the search input now, so `/` dispatches a window event that the sidebar
  // listens for.
  const keyboardHandlers = useMemo(
    () => ({
      onNewTask: () => quickAddInputRef.current?.focus(),
      onSearch: () => {
        window.dispatchEvent(new CustomEvent('tallyx:focus-search'));
      },
      onShowHelp: () => setShowShortcutsDialog(true),
    }),
    [],
  );
  useKeyboardShortcuts(keyboardHandlers);

  // New global shortcuts (space, n, /, esc) — gated for input focus.
  useGlobalShortcuts({
    onNewTask: () => quickAddInputRef.current?.focus(),
    onFocusSearch: () =>
      window.dispatchEvent(new CustomEvent('tallyx:focus-search')),
  });

  // ⌘K / Ctrl+K toggles command palette. Always active (does not fire shortcuts
  // when typing in inputs — here we don't need to gate, modifier keys + k are
  // an intentional global override).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Resolve header label
  let viewLabel = 'Tasks';
  let breadcrumb = 'workspace';
  if (selectedCategoryId && categoriesData?.flat) {
    const category = categoriesData.flat.find(
      (cat) => cat.id === selectedCategoryId,
    );
    viewLabel = category?.name || 'Tasks';
    breadcrumb = 'lists';
  } else if (currentView) {
    viewLabel =
      SMART_VIEWS.find((v) => v.id === currentView)?.label || 'Tasks';
    breadcrumb = 'views';
  }

  const taskList = useTaskListData();
  const selectedTaskIds = useUIStore((state) => state.selectedTaskIds);
  const selectAllTasks = useUIStore((state) => state.selectAllTasks);
  const { visibleTaskIds, countedTasks, hidden } = taskList;

  // Select all means every task in the list: where some are not drawn yet, draw them first.
  const [selectingAll, setSelectingAll] = useState<string | null>(null);
  const listName = `${currentView}/${selectedCategoryId}`;
  const selectAll = () => {
    if (hidden === 0) return selectAllTasks(visibleTaskIds);
    setSelectingAll(listName);
    useUIStore.setState({ listLimit: taskList.data!.pagination.total });
  };
  useEffect(() => {
    if (selectingAll === null) return;
    if (selectingAll !== listName) setSelectingAll(null);
    else if (hidden === 0) {
      selectAllTasks(visibleTaskIds);
      setSelectingAll(null);
    }
  }, [selectingAll, listName, hidden, visibleTaskIds, selectAllTasks]);

  // Drop selection whenever rows disappear (including collapsed groups/refetches).
  // The toolbar also intersects synchronously, before this effect can run.
  useEffect(() => {
    const visibleSelection = selectedVisibleTaskIds(visibleTaskIds, selectedTaskIds);
    if (visibleSelection.length !== selectedTaskIds.size) {
      selectAllTasks(visibleSelection);
    }
  }, [visibleTaskIds, selectedTaskIds, selectAllTasks]);

  const isArchivedView = !selectedCategoryId && currentView === 'archived';

  const stats = useMemo(() => {
    const list = countedTasks;
    const open = list.filter((t) => !t.isCompleted).length;
    const done = list.filter((t) => t.isCompleted).length;
    const important = list.filter(
      (t) => t.isImportant && !t.isCompleted,
    ).length;
    const overdue = list.filter((t) => {
      if (!t.dueDate || t.isCompleted) return false;
      const d = new Date(t.dueDate + 'T00:00:00');
      const now = new Date();
      now.setHours(0, 0, 0, 0);
      return d < now;
    }).length;
    return { open, done, important, overdue };
  }, [countedTasks]);

  // Subscribe to date rollover so the day in the header updates at midnight.
  useCurrentDate();

  return (
    <div className="flex flex-col h-full">
      <ViewHeader
        breadcrumb={breadcrumb}
        title={viewLabel}
        day={currentView === 'today' && !selectedCategoryId ? new Date() : undefined}
        counts={isArchivedView ? `${countedTasks.length} archived` : `${stats.open} open · ${stats.done} done`}
        onNewTask={isArchivedView ? undefined : () => quickAddInputRef.current?.focus()}
      />

      {isArchivedView ? (
        <div className="flex-1 overflow-y-auto px-4 md:px-8 py-2 pb-8 scrollbar-thin">
          <ArchivedList list={taskList} />
        </div>
      ) : (
        <>
          <ListToolbar visibleTaskIds={visibleTaskIds} total={countedTasks.length} onSelectAll={selectAll} stats={stats} />

          {/* Bulk Actions Toolbar */}
          <BulkActionsToolbar visibleTaskIds={visibleTaskIds} />

          {/* Quick Add Task */}
          <QuickAddTask inputRef={quickAddInputRef} />

          {/* Task List */}
          <div className="flex-1 overflow-y-auto px-4 md:px-8 pb-8 scrollbar-thin">
            <TaskList list={taskList} />
          </div>
        </>
      )}

      {/* Keyboard Shortcuts Dialog */}
      <KeyboardShortcutsDialog
        open={showShortcutsDialog}
        onOpenChange={setShowShortcutsDialog}
      />

      {/* Command palette */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onFocusNewTask={() => quickAddInputRef.current?.focus()}
      />

    </div>
  );
}
