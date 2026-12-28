import { useMutation, useQueryClient } from '@tanstack/react-query';
import { taskKeys } from './useTasks';
import type { Priority, Difficulty } from '@/types';
import { toast } from 'sonner';
import { getWriteContext, restThenPull, bulkLocal } from '@/lib/localdb/writes';
import {
  captureTasks, noteDeleted, forgetDeleted, restoreRemoved, toBeArchived, unarchiveTasks, toBeCompleted, offerUndo, deletedMessage, type Removed,
} from '@/lib/undoRemove';

type BulkAction =
  | 'complete'
  | 'uncomplete'
  | 'archive'
  | 'delete'
  | 'setCategory'
  | 'addTags'
  | 'removeTags'
  | 'setPriority'
  | 'setDifficulty'
  | 'setDueDate';

interface BulkActionRequest {
  taskIds: string[];
  action: BulkAction;
  payload?: Record<string, unknown>;
}

interface BulkActionResponse {
  success: boolean;
  affected: number;
  /** setDueDate: repeating tasks left alone because their series already has an open copy that day. */
  skipped?: { id: string; title: string }[];
}

type Undoable = BulkActionResponse & { removed?: Removed; archived?: string[]; completed?: { picked: number; ids: string[] } | null };

/** A delete, an archive or a completion also hands back how to undo it. */
async function performBulkAction(request: BulkActionRequest): Promise<Undoable> {
  if (request.action === 'delete') {
    const removed = await captureTasks(request.taskIds);
    // Without a local copy there is no Undo, so ask first.
    if (!removed && !confirm(`Delete ${request.taskIds.length} tasks? This cannot be undone.`)) return { success: true, affected: 0 };
    noteDeleted(request.taskIds, removed);
    try {
      return { ...(await runBulkAction(request)), removed: removed ?? undefined };
    } catch (error) {
      forgetDeleted(request.taskIds, removed);
      throw error;
    }
  }
  if (request.action === 'archive') {
    const archived = await toBeArchived(request.taskIds);
    return { ...(await runBulkAction(request)), archived };
  }
  if (request.action === 'complete') {
    const completed = await toBeCompleted(request.taskIds);
    return { ...(await runBulkAction(request)), completed };
  }
  return runBulkAction(request);
}

async function runBulkAction(request: BulkActionRequest): Promise<BulkActionResponse> {
  const ctx = await getWriteContext();
  if (ctx) return bulkLocal(ctx, request);
  return restThenPull(() => performBulkActionRest(request));
}

/** The server takes at most 500 tasks a request, and Select all can pick more. */
async function performBulkActionRest(request: BulkActionRequest): Promise<BulkActionResponse> {
  const total: BulkActionResponse = { success: true, affected: 0 };
  for (let i = 0; i < request.taskIds.length; i += 500) {
    const part = await sendBulkAction({ ...request, taskIds: request.taskIds.slice(i, i + 500) });
    total.affected += part.affected;
    if (part.skipped) total.skipped = [...(total.skipped ?? []), ...part.skipped];
  }
  return total;
}

async function sendBulkAction(request: BulkActionRequest): Promise<BulkActionResponse> {
  const response = await fetch('/api/tasks/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to perform bulk action');
  }
  return response.json();
}

export function useBulkTaskAction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: performBulkAction,
    onSuccess: (data, { taskIds }) => {
      const { removed, archived, completed } = data;
      if (removed?.rows.tasks.length) {
        offerUndo(queryClient, deletedMessage(removed, taskIds.length), () => restoreRemoved(removed));
      }
      if (archived?.length) {
        const n = archived.length;
        offerUndo(queryClient, `Archived ${n} task${n === 1 ? '' : 's'}`, () => unarchiveTasks(archived));
      }
      if (completed?.picked) {
        const { picked, ids } = completed;
        offerUndo(queryClient, `Completed ${picked} task${picked === 1 ? '' : 's'}`, async () => {
          await runBulkAction({ action: 'uncomplete', taskIds: ids });
        });
      }
      queryClient.invalidateQueries({ queryKey: taskKeys.lists() });
      queryClient.invalidateQueries({ queryKey: taskKeys.counts() });
      if (data.skipped?.length) {
        const n = data.skipped.length;
        toast.warning(`Moved ${data.affected}. Skipped ${n} repeating task${n === 1 ? '' : 's'} already scheduled that day`, {
          description: data.skipped.map((t) => t.title).join(', '),
        });
      }
    },
    onError: (error) => toast.error(error.message),
  });
}

export function useBulkDueDate() {
  const mutation = useBulkTaskAction();
  return {
    ...mutation,
    setDueDate: (taskIds: string[], dueDate: string | null) =>
      mutation.mutate({ taskIds, action: 'setDueDate', payload: { dueDate } }),
  };
}

// Convenience hooks
export function useBulkComplete() {
  const mutation = useBulkTaskAction();

  return {
    ...mutation,
    complete: (taskIds: string[]) =>
      mutation.mutate({ taskIds, action: 'complete' }),
    uncomplete: (taskIds: string[]) =>
      mutation.mutate({ taskIds, action: 'uncomplete' }),
  };
}

export function useBulkArchive() {
  const mutation = useBulkTaskAction();

  return {
    ...mutation,
    archive: (taskIds: string[]) =>
      mutation.mutate({ taskIds, action: 'archive' }),
  };
}

export function useBulkDelete() {
  const mutation = useBulkTaskAction();

  return {
    ...mutation,
    deleteTasks: (taskIds: string[]) =>
      mutation.mutate({ taskIds, action: 'delete' }),
  };
}

export function useBulkCategory() {
  const mutation = useBulkTaskAction();

  return {
    ...mutation,
    setCategory: (taskIds: string[], categoryId: string | null) =>
      mutation.mutate({
        taskIds,
        action: 'setCategory',
        payload: { categoryId },
      }),
  };
}

export function useBulkTags() {
  const mutation = useBulkTaskAction();

  return {
    ...mutation,
    addTags: (taskIds: string[], tagIds: string[]) =>
      mutation.mutate({
        taskIds,
        action: 'addTags',
        payload: { tagIds },
      }),
    removeTags: (taskIds: string[], tagIds: string[]) =>
      mutation.mutate({
        taskIds,
        action: 'removeTags',
        payload: { tagIds },
      }),
  };
}

export function useBulkPriority() {
  const mutation = useBulkTaskAction();

  return {
    ...mutation,
    setPriority: (taskIds: string[], priority: Priority) =>
      mutation.mutate({
        taskIds,
        action: 'setPriority',
        payload: { priority },
      }),
  };
}

export function useBulkDifficulty() {
  const mutation = useBulkTaskAction();

  return {
    ...mutation,
    setDifficulty: (taskIds: string[], difficulty: Difficulty) =>
      mutation.mutate({
        taskIds,
        action: 'setDifficulty',
        payload: { difficulty },
      }),
  };
}
