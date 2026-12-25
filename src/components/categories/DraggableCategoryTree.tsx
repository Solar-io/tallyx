'use client';

import { useMemo, useEffect } from 'react';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useCategoriesQuery } from '@/hooks/useCategories';
import { useTaskDnd, type FlattenedCategoryItem } from '@/components/dnd/TaskDndProvider';
import { Skeleton } from '@/components/ui/skeleton';
import { SortableCategoryItem } from './SortableCategoryItem';
import type { CategoryTreeNode } from '@/types';

export interface DraggableCategoryTreeProps {
  collapsed?: boolean;
}

export function DraggableCategoryTree({
  collapsed = false,
}: DraggableCategoryTreeProps) {
  const { data, isLoading, error } = useCategoriesQuery();
  const { activeCategory, overCategory, setFlattenedCategoryItems } = useTaskDnd();

  // Flatten tree for sortable context
  const flattenedItems = useMemo(() => {
    if (!data?.categories) return [];

    const items: FlattenedCategoryItem[] = [];

    function flatten(
      nodes: CategoryTreeNode[],
      parentId: string | null,
      depth: number
    ) {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        items.push({
          id: node.id,
          category: node,
          parentId,
          depth,
          index: i,
        });
        if (node.children.length > 0) {
          flatten(node.children, node.id, depth + 1);
        }
      }
    }

    flatten(data.categories, null, 0);
    return items;
  }, [data?.categories]);

  // Sync flattened items with the shared context
  useEffect(() => {
    setFlattenedCategoryItems(flattenedItems);
  }, [flattenedItems, setFlattenedCategoryItems]);

  if (isLoading) {
    return (
      <div className="space-y-2 px-2">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-3/4" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="px-4 text-sm text-destructive">
        Failed to load categories
      </div>
    );
  }

  const categories = data?.categories || [];

  // If collapsed, render simple non-draggable view (but still needs SortableContext for the hooks)
  if (collapsed) {
    return (
      <SortableContext
        items={flattenedItems.map((i) => i.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className="space-y-1">
          <div className="space-y-0.5">
            {categories.map((category, index) => (
              <SortableCategoryItem
                key={category.id}
                category={category}
                depth={0}
                collapsed={true}
                isDragging={false}
                isOver={false}
                isLastSibling={index === categories.length - 1}
              />
            ))}
          </div>
        </div>
      </SortableContext>
    );
  }

  return (
    <div className="space-y-1">
      {/* Sortable category tree - uses shared DndContext from TaskDndProvider.
          The "LISTS" header + inline add-list button live in LeftSidebar now
          (single canonical header), per design audit item 2. */}
      <SortableContext
        items={flattenedItems.map((i) => i.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className="space-y-0.5">
          {categories.length === 0 ? (
            <p className="px-2.5 text-xs text-sidebar-foreground/85">
              No lists yet. Create one to get started.
            </p>
          ) : (
            categories.map((category, index) => (
              <SortableCategoryItem
                key={category.id}
                category={category}
                depth={0}
                collapsed={false}
                isDragging={activeCategory?.id === category.id}
                isOver={overCategory === category.id}
                isLastSibling={index === categories.length - 1}
              />
            ))
          )}
        </div>
      </SortableContext>
    </div>
  );
}
