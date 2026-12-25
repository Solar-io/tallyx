import type { TaskWithRelations, TaskView } from '@/types';

// Helper function to determine if a subtask should be shown in a view
export function shouldShowSubtaskInView(subtask: TaskWithRelations, view: TaskView): boolean {
  // Every archived row needs its own way back, subtasks included.
  if (view === 'archived') {
    return true;
  }

  // Never show subtasks in 'all' view - they appear under their parent
  if (view === 'all') {
    return false;
  }

  // For date-based views, show subtasks with matching due dates
  if (view === 'planned' || view === 'today' || view === 'next7days' || view === 'overdue') {
    return subtask.dueDate !== null;
  }

  // For completed view, show completed subtasks
  if (view === 'completed') {
    return subtask.isCompleted;
  }

  // For important view, show important subtasks
  if (view === 'important') {
    return subtask.isImportant;
  }

  // For reminders view, show subtasks with reminders
  if (view === 'reminders') {
    return subtask.reminderAt !== null;
  }

  return false;
}

/** IDs are intersected at the action boundary as well as pruned in the store. */
export function selectedVisibleTaskIds(visibleIds: string[], selectedIds: Set<string>): string[] {
  return visibleIds.filter((id) => selectedIds.has(id));
}

export function visibleSelectionState(visibleIds: string[], selectedIds: Set<string>): 'none' | 'some' | 'all' {
  const count = selectedVisibleTaskIds(visibleIds, selectedIds).length;
  if (count === 0) return 'none';
  return count === visibleIds.length ? 'all' : 'some';
}
