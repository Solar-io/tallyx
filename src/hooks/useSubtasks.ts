import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TaskWithRelations, TaskCreateInput, SubtaskProgress } from '@/types';
import { taskKeys } from './useTasks';
import { readLocal } from '@/lib/localdb/engine';
import { listSubtasks, subtaskProgress } from '@/lib/localdb/views';
import { getWriteContext, restThenPull, createTaskLocal, moveTaskLocal, reorderSubtasksLocal } from '@/lib/localdb/writes';

// Query keys factory for subtasks
export const subtaskKeys = {
  all: ['subtasks'] as const,
  lists: () => [...subtaskKeys.all, 'list'] as const,
  list: (parentId: string) => [...subtaskKeys.lists(), parentId] as const,
  progress: (parentId: string) => [...subtaskKeys.all, 'progress', parentId] as const,
};

// API Response types
interface SubtasksResponse {
  subtasks: TaskWithRelations[];
}

interface SubtaskProgressResponse {
  progress: SubtaskProgress;
}

interface TaskResponse {
  task: TaskWithRelations;
}

// ============================================
// API Functions
// ============================================

async function fetchSubtasks(parentId: string): Promise<SubtasksResponse> {
  const local = await readLocal();
  if (local) return listSubtasks(local, parentId) as unknown as SubtasksResponse;

  const response = await fetch(`/api/tasks/${parentId}/subtasks`);
  if (!response.ok) {
    throw new Error('Failed to fetch subtasks');
  }
  return response.json();
}

async function fetchSubtaskProgress(parentId: string): Promise<SubtaskProgressResponse> {
  const local = await readLocal();
  if (local) return subtaskProgress(local, parentId) as unknown as SubtaskProgressResponse;

  const response = await fetch(`/api/tasks/${parentId}/progress`);
  if (!response.ok) {
    throw new Error('Failed to fetch subtask progress');
  }
  return response.json();
}

async function createSubtask(
  parentId: string,
  data: TaskCreateInput
): Promise<TaskResponse> {
  const ctx = await getWriteContext();
  if (ctx) return createTaskLocal(ctx, data as Record<string, unknown>, parentId) as unknown as Promise<TaskResponse>;
  return restThenPull(() => createSubtaskRest(parentId, data));
}

async function createSubtaskRest(parentId: string, data: TaskCreateInput): Promise<TaskResponse> {
  const response = await fetch(`/api/tasks/${parentId}/subtasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to create subtask');
  }
  return response.json();
}

async function moveTask(
  taskId: string,
  newParentId: string | null
): Promise<TaskResponse> {
  const ctx = await getWriteContext();
  if (ctx) return moveTaskLocal(ctx, taskId, newParentId) as unknown as Promise<TaskResponse>;
  return restThenPull(() => moveTaskRest(taskId, newParentId));
}

async function moveTaskRest(taskId: string, newParentId: string | null): Promise<TaskResponse> {
  const response = await fetch(`/api/tasks/${taskId}/move`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newParentId }),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to move task');
  }
  return response.json();
}

async function reorderSubtasks(
  parentId: string,
  subtaskIds: string[]
): Promise<{ success: boolean }> {
  const ctx = await getWriteContext();
  if (ctx) return reorderSubtasksLocal(ctx, parentId, subtaskIds);
  return restThenPull(() => reorderSubtasksRest(parentId, subtaskIds));
}

async function reorderSubtasksRest(parentId: string, subtaskIds: string[]): Promise<{ success: boolean }> {
  const response = await fetch(`/api/tasks/${parentId}/subtasks/reorder`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subtaskIds }),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to reorder subtasks');
  }
  return response.json();
}

// ============================================
// Query Hooks
// ============================================

/**
 * Hook to fetch subtasks for a parent task
 */
export function useSubtasksQuery(parentId: string | null) {
  return useQuery({
    queryKey: subtaskKeys.list(parentId || ''),
    queryFn: () => fetchSubtasks(parentId!),
    enabled: !!parentId,
    staleTime: 1000 * 60 * 2, // 2 minutes
    refetchOnWindowFocus: true,
  });
}

/**
 * Hook to fetch subtask progress for a parent task
 */
export function useSubtaskProgress(parentId: string | null) {
  return useQuery({
    queryKey: subtaskKeys.progress(parentId || ''),
    queryFn: () => fetchSubtaskProgress(parentId!),
    enabled: !!parentId,
    staleTime: 1000 * 60 * 1, // 1 minute
  });
}

// ============================================
// Mutation Hooks
// ============================================

/**
 * Hook to create a new subtask
 */
export function useCreateSubtask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ parentId, data }: { parentId: string; data: TaskCreateInput }) =>
      createSubtask(parentId, data),
    onSuccess: (data, { parentId }) => {
      const newSubtask = data.task;

      // Invalidate subtask lists for the parent
      queryClient.invalidateQueries({ queryKey: subtaskKeys.list(parentId) });
      // Invalidate progress for the parent
      queryClient.invalidateQueries({ queryKey: subtaskKeys.progress(parentId) });
      // Invalidate the parent task details (progress count changed)
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(parentId) });

      // Only invalidate 'all' view for new subtask visibility
      queryClient.invalidateQueries({
        queryKey: taskKeys.lists(),
        predicate: (query) => {
          const key = query.queryKey.join('|');
          return key.includes('view:all');
        },
      });

      // If subtask has properties that affect other views, invalidate those
      if (newSubtask.isImportant) {
        queryClient.invalidateQueries({
          queryKey: taskKeys.lists(),
          predicate: (query) => {
            const key = query.queryKey.join('|');
            return key.includes('view:important');
          },
        });
      }
    },
  });
}

/**
 * Hook to move a task to a new parent
 */
export function useMoveTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ taskId, newParentId }: { taskId: string; newParentId: string | null }) =>
      moveTask(taskId, newParentId),
    onSuccess: (data) => {
      const movedTask = data.task;

      // Invalidate the moved task's details
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(movedTask.id) });

      // Invalidate old parent's subtasks (if it had a parent)
      // Note: We don't have old parentId here, so invalidate all subtask lists
      queryClient.invalidateQueries({ queryKey: subtaskKeys.lists() });

      // Invalidate new parent's subtasks and progress
      if (movedTask.parentTaskId) {
        queryClient.invalidateQueries({ queryKey: subtaskKeys.list(movedTask.parentTaskId) });
        queryClient.invalidateQueries({ queryKey: subtaskKeys.progress(movedTask.parentTaskId) });
        queryClient.invalidateQueries({ queryKey: taskKeys.detail(movedTask.parentTaskId) });
      }

      // Only invalidate 'all' view - hierarchy changes don't affect other views
      queryClient.invalidateQueries({
        queryKey: taskKeys.lists(),
        predicate: (query) => {
          const key = query.queryKey.join('|');
          return key.includes('view:all');
        },
      });
    },
  });
}

/**
 * Hook to convert a task into a subtask
 */
export function useConvertToSubtask() {
  return useMoveTask();
}

/**
 * Hook to promote a subtask to a root task
 */
export function usePromoteToRoot() {
  const moveTask = useMoveTask();

  return {
    ...moveTask,
    mutate: (taskId: string) => moveTask.mutate({ taskId, newParentId: null }),
    mutateAsync: (taskId: string) => moveTask.mutateAsync({ taskId, newParentId: null }),
  };
}

/**
 * Hook to reorder subtasks within a parent
 */
export function useReorderSubtasks() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ parentId, subtaskIds }: { parentId: string; subtaskIds: string[] }) =>
      reorderSubtasks(parentId, subtaskIds),
    onSuccess: (_data, { parentId }) => {
      // Invalidate subtask list for the parent to refetch in new order
      queryClient.invalidateQueries({ queryKey: subtaskKeys.list(parentId) });
    },
  });
}
