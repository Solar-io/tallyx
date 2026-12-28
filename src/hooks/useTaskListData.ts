import { useCallback, useMemo } from 'react';
import { startOfDay, addDays, endOfWeek } from 'date-fns';
import { parseLocalDate } from '@/lib/utils';
import { shouldShowSubtaskInView } from '@/lib/taskSelection';
import { useUIStore } from '@/stores/uiStore';
import { useTasksQuery } from '@/hooks/useTasks';
import { useCurrentDate } from '@/hooks/useCurrentDate';
import { useListFilter } from '@/hooks/useListFilter';
import { applyListFilter, isFiltering } from '@/lib/listFilter';
import type { LocalTask } from '@/lib/localdb/db';
import { buildComparator } from '@/lib/localdb/views';
import { LIST_MAX } from '@/lib/listLimit';
import type { TaskWithRelations } from '@/types';

// Task group definition
export interface TaskGroup {
  label: string;
  tasks: TaskWithRelations[];
  isOverdue?: boolean;
  totalDuration?: number; // Total duration in minutes
  isWholeList?: boolean; // Ungrouped: the one group holding every task
}

// Group order for display
const DATE_GROUP_ORDER = ['Overdue', 'Earlier', 'Today', 'Tomorrow', 'This Week', 'Next Week', 'Later', 'No Date'];
const PRIORITY_GROUP_ORDER = ['High', 'Medium', 'Low', 'None'];
const DIFFICULTY_GROUP_ORDER = ['Hard', 'Medium', 'Easy', 'None'];

// Helper function to calculate total duration for a group of tasks
function calculateTotalDuration(tasks: TaskWithRelations[]): number {
  return tasks.reduce((total, task) => total + (task.duration || 0), 0);
}

export function useTaskListData() {
  const {
    currentView,
    selectedCategoryId,
    selectedCategoryChildIds,
    searchQuery,
    getViewSettings,
    collapsedGroups,
    listLimit,
  } = useUIStore();

  // Auto-rolls when the calendar day changes, triggering a re-group so
  // tasks move from "Tomorrow" to "Today" without a manual reload.
  const currentDate = useCurrentDate();

  // Lists and views are mutually exclusive. When a list is selected, build
  // a category-only query and ignore the per-view filter/sort/group settings.
  const settings = getViewSettings(currentView);
  const trimmedSearch = searchQuery.trim() || undefined;
  const filters = selectedCategoryId
    ? {
        categoryIds: [selectedCategoryId, ...(selectedCategoryChildIds || [])],
        isCompleted: false,
        isArchived: false,
        search: trimmedSearch,
        sortBy: settings.sortBy,
        sortOrder: settings.sortOrder,
        sortBy2: settings.sortBy2,
        sortOrder2: settings.sortOrder2,
        groupBy: 'none' as const,
        includeSubtasks: Boolean(trimmedSearch),
      }
    : {
        view: currentView,
        ...(settings.filters || {}),
        search: trimmedSearch,
        sortBy: settings.sortBy,
        sortOrder: settings.sortOrder,
        sortBy2: settings.sortBy2,
        sortOrder2: settings.sortOrder2,
        groupBy: settings.groupBy,
        includeSubtasks: Boolean(trimmedSearch) || currentView !== 'all',
      };

  const { data, isLoading, error } = useTasksQuery({ ...filters, limit: listLimit });
  const listFilter = useListFilter();

  // A long list draws one page of rows; its counts and Select all cover every task in it.
  const hidden = Math.max(0, (data?.pagination?.total ?? 0) - (data?.tasks?.length ?? 0));
  const { data: everything } = useTasksQuery({ ...filters, limit: LIST_MAX }, { enabled: hidden > 0 });

  // Group tasks based on groupBy setting
  const group = useCallback((tasks: TaskWithRelations[]) => {
    // Separate root tasks and subtasks
    const listed = applyListFilter(tasks, listFilter);
    const rootTasks = listed.filter((task) => !task.parentTaskId);
    const subtasks = listed.filter((task) => task.parentTaskId);

    // Determine which subtasks to include based on current view
    // A search lists every subtask it matched, as its own row.
    const visibleSubtasks = trimmedSearch
      ? subtasks
      : subtasks.filter((st) => shouldShowSubtaskInView(st, currentView));

    // Combine root tasks and visible subtasks for display
    const allTasksForDisplay = [...rootTasks, ...visibleSubtasks];
    // Tasks and subtasks arrive as two sorted runs. Where the view orders by urgency or time they are
    // one list, as on iPhone: a subtask due sooner goes above a task due later.
    if (!selectedCategoryId && (currentView === 'today' || currentView === 'reminders')) {
      const { sortBy, sortOrder, sortBy2, sortOrder2 } = getViewSettings(currentView);
      const compare = buildComparator({ view: currentView, sortBy, sortOrder, sortBy2, sortOrder2 });
      allTasksForDisplay.sort((a, b) => compare(a as unknown as LocalTask, b as unknown as LocalTask));
    }

    // Get groupBy: list mode never groups; otherwise honor the view's setting.
    const currentViewSettings = getViewSettings(currentView);
    const groupBy = selectedCategoryId
      ? 'none'
      : currentViewSettings.groupBy || 'dueDate';

    // Helper function to group tasks
    const groupTasks = (tasksToGroup: TaskWithRelations[]): TaskGroup[] => {
      // No grouping - return all tasks in one group
      if (groupBy === 'none') {
        return [{
          label: 'All tasks',
          tasks: tasksToGroup,
          totalDuration: calculateTotalDuration(tasksToGroup),
          isWholeList: true,
        }];
      }

      // Group by priority
      if (groupBy === 'priority') {
        const groups = new Map<string, TaskWithRelations[]>();
        PRIORITY_GROUP_ORDER.forEach((label) => groups.set(label, []));

        tasksToGroup.forEach((task) => {
          const priority = task.priority || 'none';
          const label = priority.charAt(0).toUpperCase() + priority.slice(1);
          groups.get(label)?.push(task);
        });

        const result: TaskGroup[] = [];
        PRIORITY_GROUP_ORDER.forEach((label) => {
          const tasks = groups.get(label) || [];
          if (tasks.length > 0) {
            result.push({
              label,
              tasks,
              totalDuration: calculateTotalDuration(tasks),
            });
          }
        });
        return result;
      }

      // Group by difficulty
      if (groupBy === 'difficulty') {
        const groups = new Map<string, TaskWithRelations[]>();
        DIFFICULTY_GROUP_ORDER.forEach((label) => groups.set(label, []));

        tasksToGroup.forEach((task) => {
          const difficulty = task.difficulty || 'none';
          const label = difficulty.charAt(0).toUpperCase() + difficulty.slice(1);
          groups.get(label)?.push(task);
        });

        const result: TaskGroup[] = [];
        DIFFICULTY_GROUP_ORDER.forEach((label) => {
          const tasks = groups.get(label) || [];
          if (tasks.length > 0) {
            result.push({
              label,
              tasks,
              totalDuration: calculateTotalDuration(tasks),
            });
          }
        });
        return result;
      }

      // Group by category
      if (groupBy === 'category') {
        const groups = new Map<string, TaskWithRelations[]>();
        const categoryNames = new Set<string>();

        tasksToGroup.forEach((task) => {
          const categoryName = task.category?.name || 'No List';
          categoryNames.add(categoryName);
          if (!groups.has(categoryName)) {
            groups.set(categoryName, []);
          }
          groups.get(categoryName)?.push(task);
        });

        const result: TaskGroup[] = [];
        const sortedCategories = Array.from(categoryNames).sort((a, b) => {
          if (a === 'No List') return 1;
          if (b === 'No List') return -1;
          return a.localeCompare(b);
        });

        sortedCategories.forEach((label) => {
          const tasks = groups.get(label) || [];
          if (tasks.length > 0) {
            result.push({
              label,
              tasks,
              totalDuration: calculateTotalDuration(tasks),
            });
          }
        });
        return result;
      }

      // Group by date (default) - weeks start on Sunday
      const now = new Date();
      const today = startOfDay(now);
      const tomorrow = startOfDay(addDays(now, 1));
      const thisWeekEnd = endOfWeek(today, { weekStartsOn: 0 });
      const nextWeekStart = startOfDay(addDays(thisWeekEnd, 1));
      const nextWeekEnd = endOfWeek(nextWeekStart, { weekStartsOn: 0 });
      const groups = new Map<string, TaskWithRelations[]>();
      DATE_GROUP_ORDER.forEach((label) => groups.set(label, []));

      tasksToGroup.forEach((task) => {
        if (!task.dueDate) {
          groups.get('No Date')!.push(task);
          return;
        }

        const dueDate = parseLocalDate(task.dueDate)!;
        const dueDateStart = startOfDay(dueDate);

        if (dueDateStart < today) {
          groups.get('Overdue')!.push(task);
        } else if (dueDateStart.getTime() === today.getTime()) {
          groups.get('Today')!.push(task);
        } else if (dueDateStart.getTime() === tomorrow.getTime()) {
          groups.get('Tomorrow')!.push(task);
        } else if (dueDateStart <= thisWeekEnd) {
          groups.get('This Week')!.push(task);
        } else if (dueDateStart <= nextWeekEnd) {
          groups.get('Next Week')!.push(task);
        } else {
          groups.get('Later')!.push(task);
        }
      });

      // Forward-looking sections always render (even when empty) so the
      // main view has a stable structure — Today, Tomorrow, This Week,
      // Next Week, Later. Conditional sections only appear when populated.
      const ALWAYS_VISIBLE_GROUPS = new Set([
        'Today',
        'Tomorrow',
        'This Week',
        'Next Week',
        'Later',
      ]);

      const result: TaskGroup[] = [];
      DATE_GROUP_ORDER.forEach((label) => {
        const tasks = groups.get(label) || [];
        if (tasks.length > 0 || ALWAYS_VISIBLE_GROUPS.has(label)) {
          result.push({
            label,
            tasks,
            isOverdue: label === 'Overdue',
            totalDuration: calculateTotalDuration(tasks),
          });
        }
      });

      return result;
    };

    return groupTasks(allTasksForDisplay);
  // currentDate and settings.groupBy are read through the clock and the store: they say when to regroup.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentView, settings.sortBy, settings.sortOrder, settings.sortBy2, settings.sortOrder2, settings.groupBy, selectedCategoryId, currentDate, trimmedSearch, listFilter, getViewSettings]);

  const open = useCallback((groups: TaskGroup[]) => groups
    .filter((g) => !collapsedGroups.has(g.label))
    .flatMap((g) => g.tasks), [collapsedGroups]);
  const groupedTasks = useMemo(() => (data?.tasks ? group(data.tasks) : []), [data?.tasks, group]);
  const visibleTasks = useMemo(() => open(groupedTasks), [open, groupedTasks]);
  const countedTasks = useMemo(
    () => (hidden > 0 && everything?.tasks ? open(group(everything.tasks)) : visibleTasks),
    [hidden, everything?.tasks, open, group, visibleTasks],
  );
  const visibleTaskIds = useMemo(() => visibleTasks.map((task) => task.id), [visibleTasks]);

  const filteredToNothing = isFiltering(listFilter) && groupedTasks.every((group) => group.tasks.length === 0);

  return { data, isLoading, error, groupedTasks, visibleTasks, visibleTaskIds, countedTasks, hidden, filteredToNothing };
}

export type TaskListData = ReturnType<typeof useTaskListData>;
