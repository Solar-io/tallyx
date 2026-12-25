import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Tag, TagWithTaskCount } from '@/types';
import { readLocal } from '@/lib/localdb/engine';
import { listTags } from '@/lib/localdb/views';
import { getWriteContext, restThenPull, createTagLocal, updateTagLocal, deleteTagLocal } from '@/lib/localdb/writes';
import type { TagCreateInput, TagUpdateInput } from '@/lib/validators/tag';

// ============================================
// Query Keys Factory
// ============================================
export const tagKeys = {
  all: ['tags'] as const,
  lists: () => [...tagKeys.all, 'list'] as const,
  list: () => [...tagKeys.lists()] as const,
  details: () => [...tagKeys.all, 'detail'] as const,
  detail: (id: string) => [...tagKeys.details(), id] as const,
};

// ============================================
// API Response Types
// ============================================
interface TagsResponse {
  tags: TagWithTaskCount[];
}

interface TagResponse {
  tag: Tag;
  taskCount?: number;
}

// ============================================
// API Functions
// ============================================
async function fetchTags(): Promise<TagsResponse> {
  const local = await readLocal();
  if (local) return listTags(local) as unknown as TagsResponse;

  const response = await fetch('/api/tags');
  if (!response.ok) {
    throw new Error('Failed to fetch tags');
  }
  return response.json();
}

async function fetchTag(id: string): Promise<TagResponse> {
  const response = await fetch(`/api/tags/${id}`);
  if (!response.ok) {
    throw new Error('Failed to fetch tag');
  }
  return response.json();
}

async function createTag(data: TagCreateInput): Promise<TagResponse> {
  const ctx = await getWriteContext();
  if (ctx) return createTagLocal(ctx, data) as unknown as Promise<TagResponse>;
  return restThenPull(() => createTagRest(data));
}

async function createTagRest(data: TagCreateInput): Promise<TagResponse> {
  const response = await fetch('/api/tags', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to create tag');
  }
  return response.json();
}

async function updateTag(id: string, data: TagUpdateInput): Promise<TagResponse> {
  const ctx = await getWriteContext();
  if (ctx) return updateTagLocal(ctx, id, data as Record<string, unknown>) as unknown as Promise<TagResponse>;
  return restThenPull(() => updateTagRest(id, data));
}

async function updateTagRest(id: string, data: TagUpdateInput): Promise<TagResponse> {
  const response = await fetch(`/api/tags/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to update tag');
  }
  return response.json();
}

async function deleteTag(id: string): Promise<void> {
  const ctx = await getWriteContext();
  if (ctx) return deleteTagLocal(ctx, id);
  return restThenPull(() => deleteTagRest(id));
}

async function deleteTagRest(id: string): Promise<void> {
  const response = await fetch(`/api/tags/${id}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    throw new Error('Failed to delete tag');
  }
}

// ============================================
// Query Hooks
// ============================================

/**
 * Hook to fetch all tags with task counts
 */
export function useTagsQuery() {
  return useQuery({
    queryKey: tagKeys.list(),
    queryFn: fetchTags,
    staleTime: 1000 * 60 * 5, // 5 minutes
    refetchOnWindowFocus: true,
  });
}

/**
 * Hook to fetch a single tag by ID
 */
export function useTagQuery(id: string | null) {
  return useQuery({
    queryKey: tagKeys.detail(id || ''),
    queryFn: () => fetchTag(id!),
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });
}

// ============================================
// Mutation Hooks
// ============================================

/**
 * Hook to create a new tag
 */
export function useCreateTag() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: createTag,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: tagKeys.lists() });
    },
  });
}

/**
 * Hook to update a tag
 */
export function useUpdateTag() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: TagUpdateInput }) =>
      updateTag(id, data),
    onSuccess: (_data, { id }) => {
      queryClient.invalidateQueries({ queryKey: tagKeys.detail(id) });
      queryClient.invalidateQueries({ queryKey: tagKeys.lists() });
      // Invalidate tasks to update displayed tag names/colors
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

/**
 * Hook to delete a tag
 */
export function useDeleteTag() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: deleteTag,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: tagKeys.lists() });
      // Invalidate tasks since tag assignments have changed
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}
