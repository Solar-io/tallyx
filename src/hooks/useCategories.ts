import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { problemText } from '@/lib/problemText';
import type { Category, CategoryTreeNode } from '@/types';
import { readLocal } from '@/lib/localdb/engine';
import { listCategories } from '@/lib/localdb/views';
import {
  getWriteContext, restThenPull, createCategoryLocal, updateCategoryLocal, deleteCategoryLocal,
  moveCategoryLocal, reorderCategoriesLocal,
} from '@/lib/localdb/writes';
import { captureList, restoreRemoved, offerUndo, type Removed } from '@/lib/undoRemove';
import type { CategoryCreateInput, CategoryUpdateInput, CategoryMoveInput } from '@/lib/validators/category';

// ============================================
// Query Keys Factory
// ============================================
export const categoryKeys = {
  all: ['categories'] as const,
  lists: () => [...categoryKeys.all, 'list'] as const,
  list: () => [...categoryKeys.lists()] as const,
  details: () => [...categoryKeys.all, 'detail'] as const,
  detail: (id: string) => [...categoryKeys.details(), id] as const,
};

// ============================================
// API Response Types
// ============================================
interface CategoriesResponse {
  categories: CategoryTreeNode[];
  flat: Category[];
}

interface CategoryResponse {
  category: Category;
  taskCount?: number;
}

// ============================================
// API Functions
// ============================================
async function fetchCategories(): Promise<CategoriesResponse> {
  const local = await readLocal();
  if (local) return listCategories(local) as unknown as CategoriesResponse;

  const response = await fetch('/api/categories');
  if (!response.ok) {
    throw new Error('Failed to fetch categories');
  }
  return response.json();
}

async function fetchCategory(id: string): Promise<CategoryResponse> {
  const response = await fetch(`/api/categories/${id}`);
  if (!response.ok) {
    throw new Error('Failed to fetch category');
  }
  return response.json();
}

async function createCategory(data: CategoryCreateInput): Promise<CategoryResponse> {
  const ctx = await getWriteContext();
  if (ctx) return createCategoryLocal(ctx, data) as unknown as Promise<CategoryResponse>;
  return restThenPull(() => createCategoryRest(data));
}

async function createCategoryRest(data: CategoryCreateInput): Promise<CategoryResponse> {
  const response = await fetch('/api/categories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to create category');
  }
  return response.json();
}

async function updateCategory(
  id: string,
  data: CategoryUpdateInput
): Promise<CategoryResponse> {
  const ctx = await getWriteContext();
  if (ctx) return updateCategoryLocal(ctx, id, data as Record<string, unknown>) as unknown as Promise<CategoryResponse>;
  return restThenPull(() => updateCategoryRest(id, data));
}

async function updateCategoryRest(id: string, data: CategoryUpdateInput): Promise<CategoryResponse> {
  const response = await fetch(`/api/categories/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to update category');
  }
  return response.json();
}

/** Resolves with what was removed, for Undo (null: nothing to undo with, or the user said no). */
async function deleteCategory(id: string): Promise<Removed | null> {
  const removed = await captureList(id);
  // Without a local copy there is no Undo, so ask first.
  if (!removed && !confirm('Delete this list and its sublists? This cannot be undone.')) return null;
  const ctx = await getWriteContext();
  if (ctx) await deleteCategoryLocal(ctx, id);
  else await restThenPull(() => deleteCategoryRest(id));
  return removed;
}

async function deleteCategoryRest(id: string): Promise<void> {
  const response = await fetch(`/api/categories/${id}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    throw new Error('Failed to delete category');
  }
}

async function moveCategory(
  id: string,
  data: CategoryMoveInput
): Promise<CategoryResponse> {
  const ctx = await getWriteContext();
  if (ctx) return moveCategoryLocal(ctx, id, data.parentId) as unknown as Promise<CategoryResponse>;
  return restThenPull(() => moveCategoryRest(id, data));
}

async function moveCategoryRest(id: string, data: CategoryMoveInput): Promise<CategoryResponse> {
  const response = await fetch(`/api/categories/${id}/move`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to move category');
  }
  return response.json();
}

interface ReorderItem {
  id: string;
  sortOrder: number;
}

interface ReorderResponse {
  success: boolean;
  updated: number;
}

async function reorderCategories(items: ReorderItem[]): Promise<ReorderResponse> {
  const ctx = await getWriteContext();
  if (ctx) return reorderCategoriesLocal(ctx, items);
  return restThenPull(() => reorderCategoriesRest(items));
}

async function reorderCategoriesRest(items: ReorderItem[]): Promise<ReorderResponse> {
  const response = await fetch('/api/categories/reorder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || 'Failed to reorder categories');
  }
  return response.json();
}

// ============================================
// Query Hooks
// ============================================

/**
 * Hook to fetch all categories (tree and flat)
 */
export function useCategoriesQuery() {
  return useQuery({
    queryKey: categoryKeys.list(),
    queryFn: fetchCategories,
    staleTime: 1000 * 60 * 5, // 5 minutes
    refetchOnWindowFocus: true,
  });
}

/**
 * Hook to fetch a single category by ID
 */
export function useCategoryQuery(id: string | null) {
  return useQuery({
    queryKey: categoryKeys.detail(id || ''),
    queryFn: () => fetchCategory(id!),
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });
}

// ============================================
// Mutation Hooks
// ============================================

/**
 * Hook to create a new category
 */
export function useCreateCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: createCategory,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: categoryKeys.lists() });
    },
    onError: (error: Error) => {
      console.error('Failed to create list:', error);
      toast.error('Failed to create list', {
        description: problemText(error),
      });
    },
  });
}

/**
 * Hook to update a category
 */
export function useUpdateCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: CategoryUpdateInput }) =>
      updateCategory(id, data),
    onSuccess: (_data, { id }) => {
      queryClient.invalidateQueries({ queryKey: categoryKeys.detail(id) });
      queryClient.invalidateQueries({ queryKey: categoryKeys.lists() });
    },
    onError: (error: Error) => {
      console.error('Failed to update list:', error);
      toast.error('Failed to update list', {
        description: problemText(error),
      });
    },
  });
}

/**
 * Hook to delete a category
 */
export function useDeleteCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: deleteCategory,
    onSuccess: (removed, id) => {
      if (removed?.rows.categories.length) {
        const name = String(removed.rows.categories.find((c) => c.id === id)?.name ?? 'list');
        offerUndo(queryClient, `Deleted list “${name}”`, () => restoreRemoved(removed));
      }
      queryClient.invalidateQueries({ queryKey: categoryKeys.lists() });
      // Also invalidate tasks since category assignments may have changed
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (error: Error) => {
      console.error('Failed to delete list:', error);
      toast.error('Failed to delete list', {
        description: problemText(error),
      });
    },
  });
}

/**
 * Hook to move a category to a new parent
 */
export function useMoveCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: CategoryMoveInput }) =>
      moveCategory(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: categoryKeys.lists() });
    },
    onError: (error: Error) => {
      console.error('Failed to move list:', error);
      toast.error('Failed to move list', {
        description: problemText(error),
      });
    },
  });
}

/**
 * Hook to reorder categories within the same parent
 */
export function useReorderCategories() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: reorderCategories,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: categoryKeys.lists() });
    },
    // No optimistic cache edit: the new order is written to the local copy first.
    onError: (error: Error) => {
      console.error('Failed to reorder lists:', error);
      toast.error('Failed to reorder lists', {
        description: problemText(error),
      });
    },
  });
}
