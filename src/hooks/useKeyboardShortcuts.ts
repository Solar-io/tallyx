'use client';

import { useEffect, useCallback, useState, useRef } from 'react';
import { useUIStore } from '@/stores/uiStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useListFilter } from '@/hooks/useListFilter';
import { applyListFilter } from '@/lib/listFilter';
import {
  useToggleTaskComplete,
  useToggleTaskImportant,
  useUpdateTask,
  useDeleteTask,
  useTasksQuery,
} from '@/hooks/useTasks';

interface ShortcutHandlers {
  onNewTask?: () => void;
  onSearch?: () => void;
  onShowHelp?: () => void;
}

export function useKeyboardShortcuts(handlers: ShortcutHandlers = {}) {
  const {
    editContext,
    selectParentTask,
    highlightTask,
    setEditContext,
    clearEditContext,
    setCurrentView,
    toggleSidebar,
    detailPanelOpen,
    closeDetailPanel,
    currentView,
    getViewSettings,
    listLimit,
  } = useUIStore();

  // Details hidden: moving through the list only marks rows, and Enter opens one.
  const detailsHidden = useLayoutStore((s) => s.layout.details === 'hidden');

  const toggleComplete = useToggleTaskComplete();
  const toggleImportant = useToggleTaskImportant();
  const updateTask = useUpdateTask();
  const deleteTask = useDeleteTask();

  // Build filters from current view settings (not deprecated global filters)
  const settings = getViewSettings(currentView);
  const filters = {
    view: currentView,
    ...(settings.filters || {}),
    sortBy: settings.sortBy,
    sortOrder: settings.sortOrder,
    sortBy2: settings.sortBy2,
    sortOrder2: settings.sortOrder2,
    includeSubtasks: currentView !== 'all',
    limit: listLimit,
  };

  const { data: tasksData } = useTasksQuery(filters);
  const listFilter = useListFilter();

  // Key sequence tracking for multi-key shortcuts
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const pendingKeyTimeout = useRef<NodeJS.Timeout | null>(null);

  // Clear pending key after timeout
  const clearPendingKey = useCallback(() => {
    if (pendingKeyTimeout.current) {
      clearTimeout(pendingKeyTimeout.current);
    }
    setPendingKey(null);
  }, []);

  // Set pending key with timeout
  const setPendingKeyWithTimeout = useCallback((key: string) => {
    clearPendingKey();
    setPendingKey(key);
    pendingKeyTimeout.current = setTimeout(clearPendingKey, 1500);
  }, [clearPendingKey]);

  // Get selected task from data
  const getSelectedTask = useCallback(() => {
    if (!editContext || !tasksData?.tasks) return null;
    return tasksData.tasks.find((t) => t.id === editContext.taskId) || null;
  }, [editContext, tasksData?.tasks]);

  // Navigate to adjacent task
  const navigateTask = useCallback((direction: 'prev' | 'next') => {
    const tasks = applyListFilter(tasksData?.tasks ?? [], listFilter);
    if (tasks.length === 0) return;

    const currentIndex = editContext
      ? tasks.findIndex((t) => t.id === editContext.taskId)
      : -1;

    let newIndex: number;
    if (direction === 'next') {
      newIndex = currentIndex < tasks.length - 1 ? currentIndex + 1 : 0;
    } else {
      newIndex = currentIndex > 0 ? currentIndex - 1 : tasks.length - 1;
    }

    const { id } = tasks[newIndex];
    if (detailsHidden) highlightTask({ type: 'parent', taskId: id });
    else selectParentTask(id);
  }, [tasksData?.tasks, listFilter, editContext, selectParentTask, highlightTask, detailsHidden]);

  // Main keyboard handler
  const handleKeyDown = useCallback((event: KeyboardEvent) => {
    // Ignore if focus is in an input, textarea, or contenteditable
    const target = event.target as HTMLElement;
    const isInputFocused =
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.isContentEditable ||
      target.closest('[role="dialog"]') !== null;

    // Allow Escape in any context
    if (event.key === 'Escape') {
      // Selected tasks go first. Not when the key is closing a menu or a dialog.
      const { selectedTaskIds, isMultiSelectMode, clearTaskSelection } = useUIStore.getState();
      if ((selectedTaskIds.size > 0 || isMultiSelectMode) && !event.defaultPrevented
        && !target.closest?.('[role="dialog"], [role="menu"], [role="listbox"]')) {
        clearTaskSelection();
      } else if (detailPanelOpen) {
        closeDetailPanel();
      } else if (editContext) {
        clearEditContext();
      }
      clearPendingKey();
      return;
    }

    // Skip all other shortcuts if input is focused
    if (isInputFocused) return;

    // ⌘C, ⌘A, ⌘I and the Ctrl versions belong to the browser and the system, never to a task.
    if (event.metaKey || event.ctrlKey) return;

    const key = event.key.toLowerCase();
    const selectedTask = getSelectedTask();

    // Handle pending key sequences
    if (pendingKey === 'g') {
      // Go to... shortcuts
      switch (key) {
        case 'h':
          setCurrentView('all');
          break;
        case 't':
          setCurrentView('today');
          break;
        case 'i':
          setCurrentView('important');
          break;
        case 'p':
          setCurrentView('planned');
          break;
      }
      clearPendingKey();
      event.preventDefault();
      return;
    }

    if (pendingKey === 'p' && selectedTask) {
      // Priority shortcuts
      let priority: 'high' | 'medium' | 'low' | 'none' | null = null;
      switch (key) {
        case '1':
          priority = 'high';
          break;
        case '2':
          priority = 'medium';
          break;
        case '3':
          priority = 'low';
          break;
        case '0':
          priority = 'none';
          break;
      }
      if (priority !== null) {
        updateTask.mutate({ id: selectedTask.id, data: { priority } });
      }
      clearPendingKey();
      event.preventDefault();
      return;
    }

    if (pendingKey === 'd' && selectedTask) {
      // Difficulty shortcuts
      let difficulty: 'easy' | 'medium' | 'hard' | null = null;
      let shouldClear = false;
      switch (key) {
        case 'e':
          difficulty = 'easy';
          break;
        case 'm':
          difficulty = 'medium';
          break;
        case 'h':
          difficulty = 'hard';
          break;
        case '0':
          shouldClear = true;
          break;
      }
      if (difficulty !== null || shouldClear) {
        updateTask.mutate({ id: selectedTask.id, data: { difficulty } });
      }
      clearPendingKey();
      event.preventDefault();
      return;
    }

    // Single-key shortcuts
    switch (key) {
      // Global shortcuts
      case 'n':
        event.preventDefault();
        handlers.onNewTask?.();
        break;
      case '/':
        event.preventDefault();
        handlers.onSearch?.();
        break;
      case '?':
        event.preventDefault();
        handlers.onShowHelp?.();
        break;
      case '[':
        event.preventDefault();
        toggleSidebar();
        break;

      // Sequence starters
      case 'g':
        event.preventDefault();
        setPendingKeyWithTimeout('g');
        break;
      case 'p':
        if (selectedTask) {
          event.preventDefault();
          setPendingKeyWithTimeout('p');
        }
        break;
      case 'd':
        if (selectedTask) {
          event.preventDefault();
          setPendingKeyWithTimeout('d');
        }
        break;

      // Task shortcuts (require selected task)
      case 'c':
        if (selectedTask) {
          event.preventDefault();
          toggleComplete.mutate(selectedTask.id);
        }
        break;
      case 'i':
        if (selectedTask) {
          event.preventDefault();
          toggleImportant.mutate(selectedTask.id);
        }
        break;
      case 'a':
        if (selectedTask) {
          event.preventDefault();
          updateTask.mutate({ id: selectedTask.id, data: { isArchived: true } });
        }
        break;
      case 'e':
      case 'enter':
        // Enter on a focused control presses that control.
        if (editContext && !target.closest('button, a[href], [role="button"], [role="checkbox"], [role="switch"]')) {
          event.preventDefault();
          // Already open beside the list, unless Layout keeps the details hidden.
          if (detailsHidden) setEditContext(editContext);
        }
        break;
      case 'delete':
      case 'backspace':
        if (selectedTask) {
          event.preventDefault();
          deleteTask.mutate(selectedTask.id);
          clearEditContext();
        }
        break;

      // Navigation
      case 'j':
      case 'arrowdown':
        event.preventDefault();
        navigateTask('next');
        break;
      case 'k':
      case 'arrowup':
        event.preventDefault();
        navigateTask('prev');
        break;
    }
  }, [
    detailPanelOpen,
    closeDetailPanel,
    editContext,
    setEditContext,
    detailsHidden,
    clearEditContext,
    pendingKey,
    clearPendingKey,
    setPendingKeyWithTimeout,
    getSelectedTask,
    setCurrentView,
    toggleSidebar,
    toggleComplete,
    toggleImportant,
    updateTask,
    deleteTask,
    navigateTask,
    handlers,
  ]);

  // Attach event listener
  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (pendingKeyTimeout.current) {
        clearTimeout(pendingKeyTimeout.current);
      }
    };
  }, [handleKeyDown]);

  return {
    pendingKey,
  };
}
