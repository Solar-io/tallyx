/**
 * Computes total "time to complete" per smart view and per category,
 * summing task durations (in minutes). The "Completed" bucket is intentionally
 * excluded upstream — the caller should not render a pill for it.
 *
 * We fetch once using a broad filter (all non-archived tasks with subtasks) and
 * bucket client-side rather than adding a server endpoint for each section.
 */
import { useMemo } from 'react';
import { isPast, isToday, startOfDay } from 'date-fns';
import { useTasksQuery } from '@/hooks/useTasks';
import { parseLocalDate } from '@/lib/utils';
import type { TaskFilters, TaskView, TaskWithRelations } from '@/types';

export interface SidebarDurations {
  views: Partial<Record<TaskView, number>>;
  categories: Record<string, number>;
}

function isOverdue(task: TaskWithRelations): boolean {
  if (!task.dueDate || task.isCompleted) return false;
  const d = parseLocalDate(task.dueDate);
  if (!d) return false;
  return isPast(startOfDay(d)) && !isToday(d);
}

function inView(task: TaskWithRelations, view: TaskView): boolean {
  if (task.isArchived) return false;
  switch (view) {
    case 'today': {
      if (task.isCompleted) return false;
      const d = task.dueDate ? parseLocalDate(task.dueDate) : null;
      const dueToday = d ? isToday(d) : false;
      return dueToday || isOverdue(task);
    }
    case 'important':
      return !task.isCompleted && task.isImportant;
    case 'planned':
      return !task.isCompleted && task.dueDate !== null;
    case 'reminders':
      return !task.isCompleted && task.reminderAt !== null;
    case 'all':
      return !task.isCompleted;
    case 'completed':
      return task.isCompleted;
    default:
      return false;
  }
}

export function useSidebarDurations(): SidebarDurations {
  // Broad fetch; reuses the same cache entry regardless of active view.
  const filters: TaskFilters = {
    isArchived: false,
    includeSubtasks: true,
  };
  const { data } = useTasksQuery(filters);

  return useMemo<SidebarDurations>(() => {
    const views: Partial<Record<TaskView, number>> = {};
    const categories: Record<string, number> = {};

    const tasks = data?.tasks ?? [];
    const views_to_check: TaskView[] = [
      'today',
      'important',
      'planned',
      'reminders',
      'all',
    ];

    for (const v of views_to_check) views[v] = 0;

    for (const t of tasks) {
      const dur = t.duration ?? 0;
      if (dur <= 0) continue;

      for (const v of views_to_check) {
        if (inView(t, v)) {
          views[v] = (views[v] ?? 0) + dur;
        }
      }

      if (!t.isCompleted && t.categoryId) {
        categories[t.categoryId] = (categories[t.categoryId] ?? 0) + dur;
      }
    }

    return { views, categories };
  }, [data?.tasks]);
}

export function formatMinutes(minutes: number): string {
  if (!minutes || minutes <= 0) return '';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}
