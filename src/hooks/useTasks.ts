import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { problemText } from '@/lib/problemText';
import type {
  TaskListResponse,
  TaskResponse,
  TaskFilters,
  TaskCreateInput,
  TaskUpdateInput,
} from '@/types';
import { subtaskKeys } from './useSubtasks';
import {
  analyzeTaskChanges,
  determineInvalidationStrategy,
  hasViewAffectingChanges
} from '@/lib/cacheInvalidation';
import { LIST_MAX, LIST_PAGE } from '@/lib/listLimit';
import { getActiveEngine, readLocal } from '@/lib/localdb/engine';
import { listTasks, getTask, countTasks } from '@/lib/localdb/views';
import {
  getWriteContext, restThenPull, createTaskLocal, updateTaskLocal, deleteTaskLocal,
  toggleCompleteLocal, toggleImportantLocal,
} from '@/lib/localdb/writes';
import type { TypedOver } from '@/lib/localdb/writes';
import { useUIStore } from '@/stores/uiStore';
import {
  captureTasks, keepTypedForUndo, noteDeleted, forgetDeleted, restoreRemoved, unarchiveTasks, offerUndo, deletedMessage, type Removed,
} from '@/lib/undoRemove';

// Helper to create a deterministic cache key from filters
function createFilterKey(filters: TaskFilters): string {
  const parts: string[] = [];

  if (filters.view) parts.push(`view:${filters.view}`);
  if (filters.categoryId) parts.push(`cat:${filters.categoryId}`);
  if (filters.categoryIds?.length) parts.push(`cats:${filters.categoryIds.join(',')}`);
  if (filters.tagIds?.length) parts.push(`tags:${filters.tagIds.join(',')}`);
  if (filters.priority) parts.push(`pri:${filters.priority}`);
  if (filters.difficulty) parts.push(`diff:${filters.difficulty}`);
  if (filters.search) parts.push(`search:${filters.search}`);
  if (filters.isCompleted !== undefined) parts.push(`comp:${filters.isCompleted}`);
  if (filters.isArchived !== undefined) parts.push(`arch:${filters.isArchived}`);
  if (filters.dueDateFrom) parts.push(`from:${filters.dueDateFrom}`);
  if (filters.dueDateTo) parts.push(`to:${filters.dueDateTo}`);
  if (filters.parentTaskId !== undefined) {
    parts.push(`parent:${filters.parentTaskId === null ? 'root' : filters.parentTaskId}`);
  }
  if (filters.includeSubtasks !== undefined) {
    parts.push(`subtasks:${filters.includeSubtasks ? '1' : '0'}`);
  }
  // Include sorting in cache key so different sorts get different cache entries
  if (filters.sortBy) parts.push(`sort:${filters.sortBy}`);
  if (filters.sortOrder) parts.push(`order:${filters.sortOrder}`);
  if (filters.sortBy2 && filters.sortBy2 !== 'none') {
    parts.push(`sort2:${filters.sortBy2}`);
    parts.push(`order2:${filters.sortOrder2 ?? 'asc'}`);
  }

  return parts.length ? parts.join('|') : 'default';
}

function findParentIdFromLists(
  lists: Array<[unknown, unknown]>,
  taskId: string
): string | null | undefined {
  for (const [, data] of lists) {
    if (!data || typeof data !== 'object' || !('tasks' in data)) {
      continue;
    }
    const list = data as TaskListResponse;
    const match = list.tasks.find((task) => task.id === taskId);
    if (match) {
      return match.parentTaskId ?? null;
    }
  }
  return undefined;
}

// Query keys factory
export const taskKeys = {
  all: ['tasks'] as const,
  lists: () => [...taskKeys.all, 'list'] as const,
  list: (filters: TaskFilters) => [...taskKeys.lists(), createFilterKey(filters), filters.limit ?? LIST_PAGE] as const,
  details: () => [...taskKeys.all, 'detail'] as const,
  detail: (id: string) => [...taskKeys.details(), id] as const,
  counts: (viewIds?: string[], categoryIds?: string[]) => {
    const parts: (string | 'tasks' | 'counts')[] = ['tasks', 'counts'];
    if (viewIds?.length) parts.push(viewIds.join(','));
    if (categoryIds?.length) parts.push(categoryIds.join(','));
    return parts;
  },
};

// API functions
async function fetchTasks(filters: TaskFilters): Promise<TaskListResponse> {
  // Read the local copy once it holds a complete first pull; until then the server answers.
  const local = await readLocal();
  if (local) return listTasks(local, filters, new Date(), filters.limit) as unknown as TaskListResponse;

  const params = new URLSearchParams();

  if (filters.view) params.set('view', filters.view);
  if (filters.categoryIds?.length) params.set('categoryIds', filters.categoryIds.join(','));
  else if (filters.categoryId) params.set('categoryId', filters.categoryId);
  if (filters.tagIds?.length) params.set('tagIds', filters.tagIds.join(','));
  if (filters.priority) params.set('priority', filters.priority);
  if (filters.difficulty) params.set('difficulty', filters.difficulty);
  if (filters.search) params.set('search', filters.search);
  if (filters.isCompleted !== undefined) params.set('isCompleted', String(filters.isCompleted));
  if (filters.isArchived !== undefined) params.set('isArchived', String(filters.isArchived));
  if (filters.dueDateFrom) params.set('dueDateFrom', filters.dueDateFrom);
  if (filters.dueDateTo) params.set('dueDateTo', filters.dueDateTo);
  if (filters.parentTaskId !== undefined) {
    params.set('parentTaskId', filters.parentTaskId === null ? 'null' : filters.parentTaskId);
  }
  if (filters.includeSubtasks !== undefined) {
    params.set('includeSubtasks', String(filters.includeSubtasks));
  }
  // Add sorting parameters
  if (filters.sortBy) params.set('sortBy', filters.sortBy);
  if (filters.sortOrder) params.set('sortOrder', filters.sortOrder);
  if (filters.sortBy2 && filters.sortBy2 !== 'none') {
    params.set('sortBy2', filters.sortBy2);
    params.set('sortOrder2', filters.sortOrder2 ?? 'asc');
  }

  params.set('limit', String(Math.min(filters.limit ?? LIST_PAGE, LIST_MAX)));

  const response = await fetch(`/api/tasks?${params.toString()}`);
  if (!response.ok) {
    throw new Error('Failed to fetch tasks');
  }
  return response.json();
}

export class TaskNotFoundError extends Error {
  constructor(id: string) {
    super(`Task ${id} not found`);
    this.name = 'TaskNotFoundError';
  }
}

/**
 * The task is gone. If the detail panel (persisted in localStorage) still points at it, drop that
 * reference so nothing keeps refetching an id that no longer exists.
 */
function forgetMissingTask(id: string): never {
  const ctx = useUIStore.getState().editContext;
  if (ctx?.taskId === id) useUIStore.getState().clearEditContext();
  throw new TaskNotFoundError(id);
}

async function fetchTask(id: string): Promise<TaskResponse> {
  const local = await readLocal();
  const hit = local ? getTask(local, id) : null;
  if (hit) return hit as unknown as TaskResponse;

  // A device library has no API: what it does not hold does not exist.
  if (getActiveEngine()?.backend === 'device') return forgetMissingTask(id);

  let response: Response;
  try {
    response = await fetch(`/api/tasks/${id}`);
  } catch (e) {
    // Offline and not in the local copy: the copy is complete, so the task does not exist.
    if (local) throw new TaskNotFoundError(id);
    throw e;
  }
  if (response.status === 404) return forgetMissingTask(id);
  if (!response.ok) {
    throw new Error('Failed to fetch task');
  }
  return response.json();
}

async function createTask(data: TaskCreateInput): Promise<TaskResponse> {
  const ctx = await getWriteContext();
  if (ctx) return createTaskLocal(ctx, data) as unknown as Promise<TaskResponse>;
  return restThenPull(() => createTaskRest(data));
}

async function createTaskRest(data: TaskCreateInput): Promise<TaskResponse> {
  const response = await fetch('/api/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to create task');
  }
  return response.json();
}

/**
 * Which client surface this call is coming from.
 *
 * The server cannot tell the web UI apart from the reminder toast, the MCP
 * server or the iOS sync queue — they all issue the same PATCH — so every
 * completion logged `via=unknown`. Declaring the surface here is what makes a
 * future recurrence failure attributable to a specific client.
 *
 * Server-side allowlist and fallbacks: `parseVia` in src/lib/recurrenceLog.ts.
 */
export type ClientVia = 'web' | 'reminder';

async function updateTask(
  id: string,
  data: TaskUpdateInput,
  via: ClientVia = 'web',
  over?: TypedOver,
): Promise<TaskResponse | undefined> {
  keepTypedForUndo(id, data);
  try {
    const ctx = await getWriteContext();
    if (ctx) return (await updateTaskLocal(ctx, id, data as Record<string, unknown>, via, over)) as unknown as TaskResponse;
    return await restThenPull(() => updateTaskRest(id, data, via));
  } catch (error) {
    if (keepTypedForUndo(id, data)) return undefined;
    throw error;
  }
}

async function updateTaskRest(id: string, data: TaskUpdateInput, via: ClientVia): Promise<TaskResponse> {
  const response = await fetch(`/api/tasks/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Tallyx-Via': via },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to update task');
  }
  return response.json();
}

/** Resolves with what was removed, for Undo (null: nothing to undo with, or the user said no). */
async function deleteTask(id: string): Promise<Removed | null> {
  const removed = await captureTasks([id]);
  // Without a local copy there is no Undo, so ask first.
  if (!removed && !confirm('Delete this task? This cannot be undone.')) return null;
  noteDeleted([id], removed);
  try {
    const ctx = await getWriteContext();
    if (ctx) await deleteTaskLocal(ctx, id);
    else await restThenPull(() => deleteTaskRest(id));
  } catch (error) {
    forgetDeleted([id], removed);
    throw error;
  }
  return removed;
}

async function deleteTaskRest(id: string): Promise<void> {
  const response = await fetch(`/api/tasks/${id}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    throw new Error('Failed to delete task');
  }
}

/**
 * The completion checkbox. With a local copy it flips the local state and queues the ABSOLUTE
 * result (POST /complete {completed, completedAt}); it never replays a server toggle.
 */
async function toggleTaskComplete(id: string, via: ClientVia = 'web'): Promise<TaskResponse> {
  const ctx = await getWriteContext();
  if (ctx) return toggleCompleteLocal(ctx, id, via) as unknown as Promise<TaskResponse>;
  return restThenPull(() => toggleTaskCompleteRest(id, via));
}

async function toggleTaskCompleteRest(id: string, via: ClientVia): Promise<TaskResponse> {
  const response = await fetch(`/api/tasks/${id}/complete`, {
    method: 'POST',
    headers: { 'X-Tallyx-Via': via },
  });
  if (!response.ok) {
    throw new Error('Failed to toggle task completion');
  }
  return response.json();
}

async function toggleTaskImportant(id: string): Promise<TaskResponse> {
  const ctx = await getWriteContext();
  if (ctx) return toggleImportantLocal(ctx, id) as unknown as Promise<TaskResponse>;
  return restThenPull(() => toggleTaskImportantRest(id));
}

async function toggleTaskImportantRest(id: string): Promise<TaskResponse> {
  const response = await fetch(`/api/tasks/${id}/important`, {
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error('Failed to toggle task importance');
  }
  return response.json();
}

async function fetchTaskCounts(viewIds?: string[], categoryIds?: string[]): Promise<Record<string, number>> {
  const local = await readLocal();
  if (local) return countTasks(local, viewIds?.length ? viewIds : undefined, categoryIds?.length ? categoryIds : undefined, new Date());

  const params = new URLSearchParams();
  if (viewIds?.length) params.set('viewIds', viewIds.join(','));
  if (categoryIds?.length) params.set('categoryIds', categoryIds.join(','));

  const response = await fetch(`/api/tasks/count?${params.toString()}`);
  if (!response.ok) {
    throw new Error('Failed to fetch counts');
  }
  return response.json();
}

// ============================================
// Query Hooks
// ============================================

/**
 * Hook to fetch tasks with filters
 */
export function useTasksQuery(filters: TaskFilters, { enabled = true } = {}) {
  const cacheKey = taskKeys.list(filters);

  return useQuery({
    queryKey: cacheKey,
    enabled,
    queryFn: () => {
      return fetchTasks(filters);
    },
    // Loading more of the same list keeps the rows on screen, and the scroll where it was.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === cacheKey[2] ? previous : undefined),
    staleTime: 1000 * 30, // 30 seconds - data is fresh for this period
    refetchInterval: 1000 * 30, // Poll every 30 seconds for external changes
    refetchOnWindowFocus: true,
  });
}

/**
 * Hook to fetch a single task by ID
 */
export function useTaskQuery(id: string | null) {
  return useQuery({
    queryKey: taskKeys.detail(id || ''),
    queryFn: () => fetchTask(id!),
    enabled: !!id,
    staleTime: 1000 * 60 * 5, // 5 minutes
    // A 404 is final: retrying (or refetching on focus) a deleted task only adds noise.
    retry: (count, err) => !(err instanceof TaskNotFoundError) && count < 1,
  });
}

/**
 * Hook to fetch task counts for views and/or categories
 */
export function useTaskCounts(viewIds?: string[], categoryIds?: string[]) {
  return useQuery<Record<string, number>>({
    queryKey: taskKeys.counts(viewIds, categoryIds),
    queryFn: () => fetchTaskCounts(viewIds, categoryIds),
    staleTime: 1000 * 30, // 30 seconds
    refetchInterval: 1000 * 30, // Poll every 30 seconds for external changes
  });
}

// ============================================
// Mutation Hooks
// ============================================

/**
 * Hook to create a new task
 */
export function useCreateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: createTask,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: taskKeys.lists() });
      queryClient.invalidateQueries({ queryKey: taskKeys.counts() });
    },
    onError: (error: Error) => {
      console.error('Failed to create task:', error);
      toast.error('Failed to save task', {
        description: problemText(error),
      });
    },
  });
}

/**
 * Hook to update a task
 */
export function useUpdateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data, via, over }: { id: string; data: TaskUpdateInput; via?: ClientVia; over?: TypedOver }) =>
      updateTask(id, data, via ?? 'web', over),
    // No optimistic cache edits and no rollback: the write lands in the local copy (and the
    // outbox) first, so the lists re-read it at once, and a failed send never undoes it.
    onMutate: ({ id }) => ({ previousTask: queryClient.getQueryData<TaskResponse>(taskKeys.detail(id))?.task }),
    onSuccess: (response, { id, data }) => {
      if (data.isArchived !== true) return;
      const title = response?.task?.title;
      offerUndo(queryClient, title ? `Archived “${title}”` : 'Task archived', () => unarchiveTasks([id]));
    },
    onError: (error: Error) => {
      console.error('Failed to update task:', error);
      toast.error('Failed to save changes', {
        description: problemText(error),
      });
    },
    onSettled: (data, _error, { id }, context) => {
      const newTask = data?.task;
      const previousTask = context?.previousTask;

      // Always invalidate this task's detail
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(id) });

      // If we have both states, do targeted invalidation
      if (newTask) {
        try {
          const changes = analyzeTaskChanges(previousTask, newTask);
          const strategy = determineInvalidationStrategy(changes, newTask);

          if (process.env.NODE_ENV === 'development') {
            console.log('[CACHE] Targeted invalidation:', { taskId: id, changes, strategy });
          }

          if (strategy.invalidateAllLists) {
            // Fallback: invalidate everything
            queryClient.invalidateQueries({ queryKey: taskKeys.lists() });
          } else {
            // Targeted invalidation

            // Invalidate specific category views
            strategy.invalidateCategories.forEach(categoryId => {
              queryClient.invalidateQueries({
                queryKey: taskKeys.lists(),
                predicate: (query) => {
                  const key = query.queryKey.join('|');
                  return key.includes(`cat:${categoryId}`);
                },
              });
            });

            // Invalidate specific views
            strategy.invalidateViews.forEach(view => {
              queryClient.invalidateQueries({
                queryKey: taskKeys.lists(),
                predicate: (query) => {
                  const key = query.queryKey.join('|');
                  return key.includes(`view:${view}`);
                },
              });
            });

            // If no specific views invalidated but changes affect views,
            // invalidate the 'all' view as a safety net
            if (strategy.invalidateViews.length === 0 &&
                strategy.invalidateCategories.length === 0 &&
                hasViewAffectingChanges(changes)) {
              queryClient.invalidateQueries({
                queryKey: taskKeys.lists(),
                predicate: (query) => {
                  const key = query.queryKey.join('|');
                  return key.includes('view:all');
                },
              });
            }
          }

          // Handle subtask-specific invalidation
          if (strategy.invalidateSubtasks) {
            const { parentId, invalidateList, invalidateProgress } = strategy.invalidateSubtasks;

            if (invalidateList) {
              queryClient.invalidateQueries({ queryKey: subtaskKeys.list(parentId) });
            }
            if (invalidateProgress) {
              queryClient.invalidateQueries({ queryKey: subtaskKeys.progress(parentId) });
            }
            queryClient.invalidateQueries({ queryKey: taskKeys.detail(parentId) });
          }

        } catch (error) {
          // Fallback on any error in change detection
          console.error('[CACHE] Change detection failed, using full invalidation:', error);
          queryClient.invalidateQueries({ queryKey: taskKeys.lists() });

          // Still handle subtasks if we know there's a parent
          if (newTask.parentTaskId) {
            queryClient.invalidateQueries({ queryKey: subtaskKeys.list(newTask.parentTaskId) });
            queryClient.invalidateQueries({ queryKey: subtaskKeys.progress(newTask.parentTaskId) });
            queryClient.invalidateQueries({ queryKey: taskKeys.detail(newTask.parentTaskId) });
          }
        }
      } else {
        // No new data - fallback to full invalidation
        queryClient.invalidateQueries({ queryKey: taskKeys.lists() });
      }

      // Always invalidate counts since task data may have changed
      queryClient.invalidateQueries({ queryKey: taskKeys.counts() });
    },
  });
}

/**
 * Hook to delete a task
 */
export function useDeleteTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: deleteTask,
    onSuccess: (removed) => {
      if (removed?.rows.tasks.length) {
        offerUndo(queryClient, deletedMessage(removed, 1), () => restoreRemoved(removed));
      }
      queryClient.invalidateQueries({ queryKey: taskKeys.lists() });
      queryClient.invalidateQueries({ queryKey: taskKeys.counts() });
    },
    onError: (error: Error) => {
      console.error('Failed to delete task:', error);
      toast.error('Failed to delete task', {
        description: problemText(error),
      });
    },
  });
}

/**
 * Hook to toggle task completion
 */
export function useToggleTaskComplete() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => toggleTaskComplete(id, 'web'),
    // The previous parent is read from the cached lists only to refresh its progress afterwards.
    onMutate: (id) => ({
      previousParentId: findParentIdFromLists(queryClient.getQueriesData({ queryKey: taskKeys.lists() }), id),
    }),
    onSuccess: (data, id) => {
      // Show success toast with undo button if task was just completed
      if (data?.task?.isCompleted) {
        const taskTitle = data.task.title;
        const toastId = `undo-task-${id}`;

        toast.success(`Task completed: ${taskTitle}`, {
          id: toastId,
          duration: 5000, // 5 second timeout
          action: {
            label: 'Undo',
            onClick: () => {
              // Toggle it back to incomplete
              toast.dismiss(toastId);
              toggleTaskComplete(id)
                .then(() => {
                  // Invalidate all task-related queries to force refresh
                  queryClient.invalidateQueries({ queryKey: taskKeys.lists() });
                  queryClient.invalidateQueries({ queryKey: taskKeys.detail(id) });
                  toast.success('Task restored');
                })
                .catch(error => {
                  console.error('Failed to undo task completion:', error);
                  toast.error('Failed to undo', {
                    description: 'Could not restore task status. Please try again.',
                  });
                });
            },
          },
        });
      }
    },
    onError: (error: Error) => {
      console.error('Failed to toggle task completion:', error);
      toast.error('Failed to update task', {
        description: problemText(error),
      });
    },
    onSettled: (data, _error, id, context) => {
      const newTask = data?.task;
      const parentId = newTask?.parentTaskId ?? context?.previousParentId;

      // Always invalidate the task detail
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(id) });

      // Completion affects ALL views - completed tasks are hidden from active views
      // and shown only in completed view. Invalidate all lists for immediate update.
      queryClient.invalidateQueries({ queryKey: taskKeys.lists() });

      // Handle subtask completion updating parent progress
      if (parentId) {
        queryClient.invalidateQueries({ queryKey: subtaskKeys.list(parentId) });
        queryClient.invalidateQueries({ queryKey: subtaskKeys.progress(parentId) });
        queryClient.invalidateQueries({ queryKey: taskKeys.detail(parentId) });
      } else if (parentId === undefined) {
        queryClient.invalidateQueries({ queryKey: subtaskKeys.all });
      }

      // Invalidate counts since task completion status changed
      queryClient.invalidateQueries({ queryKey: taskKeys.counts() });
    },
  });
}

/**
 * Hook to toggle task importance
 */
export function useToggleTaskImportant() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: toggleTaskImportant,
    onMutate: (id) => ({
      previousParentId: findParentIdFromLists(queryClient.getQueriesData({ queryKey: taskKeys.lists() }), id),
    }),
    onError: (error: Error) => {
      console.error('Failed to toggle task importance:', error);
      toast.error('Failed to update task', {
        description: problemText(error),
      });
    },
    onSettled: (data, _error, id, context) => {
      const newTask = data?.task;
      const parentId = newTask?.parentTaskId ?? context?.previousParentId;

      // Invalidate task detail
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(id) });

      // Only invalidate 'important' and 'all' views
      ['important', 'all'].forEach(view => {
        queryClient.invalidateQueries({
          queryKey: taskKeys.lists(),
          predicate: (query) => {
            const key = query.queryKey.join('|');
            return key.includes(`view:${view}`);
          },
        });
      });

      // Handle subtask importance updating parent (if task is a subtask)
      if (parentId) {
        queryClient.invalidateQueries({ queryKey: subtaskKeys.list(parentId) });
        queryClient.invalidateQueries({ queryKey: subtaskKeys.progress(parentId) });
        queryClient.invalidateQueries({ queryKey: taskKeys.detail(parentId) });
      } else if (parentId === undefined) {
        queryClient.invalidateQueries({ queryKey: subtaskKeys.all });
      }

      // Invalidate counts since important status changed
      queryClient.invalidateQueries({ queryKey: taskKeys.counts() });
    },
  });
}
