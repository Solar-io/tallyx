import { format } from 'date-fns';
import type { TaskWithRelations } from '@/types';

/** The filter chip above the list. With both on, a task has to match both. */
export interface ListFilter {
  importantOnly: boolean;
  overdueOnly: boolean;
}

export const NO_FILTER: ListFilter = { importantOnly: false, overdueOnly: false };

export const isFiltering = (f: ListFilter) => f.importantOnly || f.overdueOnly;

export function applyListFilter(tasks: TaskWithRelations[], filter: ListFilter, now: Date = new Date()): TaskWithRelations[] {
  if (!isFiltering(filter)) return tasks;
  const today = format(now, 'yyyy-MM-dd');
  return tasks.filter((t) =>
    (!filter.importantOnly || t.isImportant) &&
    (!filter.overdueOnly || (!t.isCompleted && t.dueDate !== null && t.dueDate < today)));
}
