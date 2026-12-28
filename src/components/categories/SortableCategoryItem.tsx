'use client';

import { useState } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { useDroppable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import {
  ChevronRight,
  ChevronDown,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { useDeleteCategory } from '@/hooks/useCategories';
import { useTaskCounts } from '@/hooks/useTasks';
import { useTaskDnd, type CategoryDropData, type CategoryDragData } from '@/components/dnd/TaskDndProvider';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { EditCategoryDialog } from './EditCategoryDialog';
import type { CategoryTreeNode } from '@/types';

// Helper to get all descendant category IDs from a category tree node
function getAllDescendantIds(category: CategoryTreeNode): string[] {
  const ids: string[] = [];
  function collect(node: CategoryTreeNode) {
    for (const child of node.children) {
      ids.push(child.id);
      collect(child);
    }
  }
  collect(category);
  return ids;
}

export interface SortableCategoryItemProps {
  category: CategoryTreeNode;
  depth: number;
  collapsed: boolean;
  isDragging: boolean;
  isOver: boolean;
  isLastSibling?: boolean;
}

export function SortableCategoryItem({
  category,
  depth,
  collapsed,
  isDragging: parentDragging,
  isOver,
  isLastSibling = false,
}: SortableCategoryItemProps) {
  const [isExpanded, setIsExpanded] = useState(true);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const { selectedCategoryId, setSelectedCategoryId, setMobileActivePanel } = useUIStore();
  const deleteCategory = useDeleteCategory();
  const { activeTask, overCategoryId } = useTaskDnd();

  // Fetch task count for this category (including all descendants)
  const { data } = useTaskCounts(undefined, [category.id]);
  const counts = (data || {}) as Record<string, number>;

  // Sortable hook for category reordering
  const {
    attributes,
    listeners,
    setNodeRef: setSortableRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: category.id,
    data: {
      type: 'category-drag',
      category,
      depth,
      parentId: category.parentId,
    } as CategoryDragData,
  });

  // Droppable hook for task drops
  const { setNodeRef: setDroppableRef, isOver: isTaskOver } = useDroppable({
    id: `category-drop-${category.id}`,
    data: {
      type: 'category',
      categoryId: category.id,
      categoryName: category.name,
    } as CategoryDropData,
  });

  // Combine refs for both sortable and droppable
  const setNodeRef = (node: HTMLElement | null) => {
    setSortableRef(node);
    setDroppableRef(node);
  };

  // Show drop indicator when task is being dragged over this category
  const showDropIndicator = activeTask && (isTaskOver || overCategoryId === category.id);

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const hasChildren = category.children && category.children.length > 0;
  const isSelected = selectedCategoryId === category.id;

  const handleClick = (e: React.PointerEvent | React.MouseEvent) => {
    // Prevent any drag system interference and parent handlers
    e.preventDefault();
    e.stopPropagation();
    // Also stop at native level to prevent dnd-kit interference
    e.nativeEvent.stopImmediatePropagation();
    // Toggle selection - click again to deselect
    // When selecting, include all child category IDs so tasks from child lists are shown
    if (isSelected) {
      setSelectedCategoryId(null);
    } else {
      const childIds = getAllDescendantIds(category);
      setSelectedCategoryId(category.id, childIds);
    }
    // On mobile, switch to task list after selecting a category
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobileActivePanel('center');
    }
  };

  const handleToggleExpand = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
    setIsExpanded(!isExpanded);
  };

  const handleDelete = () => {
    deleteCategory.mutate(category.id);
  };

  // Tree-line vertical position — matches prototype `.sb-sub-item .sb-tree-line { left: 16px }`
  // at depth 1. Deeper nesting shifts the line right by the same amount the row shifts
  // (16px per level), so the L-hook always lands 2px before the child's color dot.
  const treeLineLeft = 16 + (depth - 1) * 16;

  // Collapsed view (sidebar collapsed)
  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={setNodeRef}
            onPointerUp={handleClick}
            className={cn(
              'flex items-center justify-center w-full h-10 rounded-md transition-colors text-sidebar-foreground',
              isSelected
                ? 'bg-sidebar-accent'
                : 'hover:bg-sidebar-accent/50'
            )}
            style={style}
          >
            <div
              className="flex-shrink-0"
              style={{
                width: '12px',
                height: '12px',
                borderRadius: '3px',
                backgroundColor: category.color,
              }}
            />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">
          {category.name}{counts[category.id] !== undefined ? ` ${counts[category.id]}` : ''}
        </TooltipContent>
      </Tooltip>
    );
  }

  const rootStyle: React.CSSProperties = depth > 0
    ? { ...style, '--tree-line-left': `${treeLineLeft}px` } as React.CSSProperties
    : style;

  return (
    <div
      ref={setNodeRef}
      style={rootStyle}
      className={cn(
        depth > 0 && 'sidebar-tree-child',
        depth > 0 && isLastSibling && 'sidebar-tree-last'
      )}
    >
      <div
        className={cn(
          'group flex items-center gap-2 rounded-[5px] cursor-pointer transition-colors',
          'hover:bg-sidebar-accent/30',
          isSelected && 'sidebar-active font-medium',
          isOver && 'bg-primary/10 border-2 border-dashed border-primary',
          isDragging && 'shadow-lg ring-2 ring-primary/50',
          showDropIndicator && 'bg-green-100 dark:bg-green-900/30 ring-2 ring-green-500 ring-offset-1'
        )}
        style={{
          height: '28px',
          paddingLeft: `${depth === 0 ? 10 : 10 + depth * 16}px`,
          paddingRight: '10px',
          fontFamily: 'var(--font-inter)',
        }}
        onPointerUp={handleClick}
      >
        {/* Color dot — also serves as drag handle (like Noet) */}
        <button
          {...attributes}
          {...listeners}
          className={cn(
            'w-3 h-3 flex items-center justify-center flex-shrink-0 rounded-[3px] cursor-grab active:cursor-grabbing touch-none select-none'
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="flex-shrink-0"
            style={{
              width: '12px',
              height: '12px',
              borderRadius: '3px',
              backgroundColor: category.color,
            }}
          />
        </button>

        {/* Expand/collapse chevron (parents only) — hidden entirely until hover so
            it doesn't eat horizontal space from the label. Prototype has no chevron. */}
        {hasChildren && (
          <button
            onClick={handleToggleExpand}
            aria-label={isExpanded ? 'Collapse' : 'Expand'}
            className="hidden group-hover:inline-flex flex-shrink-0 h-4 w-4 items-center justify-center rounded text-sidebar-foreground/50 hover:bg-sidebar-accent"
          >
            {isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
        )}

        {/* Name */}
        <span className={cn(
          "flex-1 text-[12.5px] truncate",
          isSelected ? "sidebar-on-text font-medium" : "text-sidebar-foreground"
        )}>
          {category.name}
        </span>

        {/* Count — hidden on hover, right-aligned */}
        {counts[category.id] !== undefined && (
          <span
            className={cn(
              "text-[10.5px] font-medium ml-auto group-hover:invisible sidebar-active-count",
              isSelected ? "sidebar-on-text" : "text-sidebar-foreground/85"
            )}
            style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
          >
            {counts[category.id]}
          </span>
        )}

        {/* Actions menu */}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                'h-6 w-6 opacity-0 group-hover:opacity-100',
                menuOpen && 'opacity-100'
              )}
              onClick={(e) => e.stopPropagation()}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setEditDialogOpen(true)}>
              <Pencil className="h-4 w-4 mr-2" />
              Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={handleDelete}
              className="text-destructive"
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Children (recursive) */}
      {hasChildren && isExpanded && (
        <div>
          {category.children.map((child, index) => (
            <SortableCategoryItem
              key={child.id}
              category={child}
              depth={depth + 1}
              collapsed={collapsed}
              isDragging={parentDragging}
              isOver={false}
              isLastSibling={index === category.children.length - 1}
            />
          ))}
        </div>
      )}

      <EditCategoryDialog
        category={category}
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
      />
    </div>
  );
}
