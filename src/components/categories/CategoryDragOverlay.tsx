'use client';

import { GripVertical } from 'lucide-react';
import type { CategoryTreeNode } from '@/types';

export interface CategoryDragOverlayProps {
  category: CategoryTreeNode;
}

export function CategoryDragOverlay({ category }: CategoryDragOverlayProps) {
  return (
    <div
      className="flex items-center gap-2 py-1.5 px-3 rounded-md bg-background shadow-lg border"
      style={{ minWidth: '200px' }}
    >
      {/* Drag handle visual */}
      <GripVertical className="w-4 h-4 text-muted-foreground" />

      {/* Color indicator */}
      <div
        className="w-3 h-3 rounded flex-shrink-0"
        style={{ backgroundColor: category.color }}
      />

      {/* Name */}
      <span className="text-sm font-medium">{category.name}</span>

      {/* Child count badge */}
      {category.children.length > 0 && (
        <span className="text-xs text-muted-foreground ml-auto">
          ({category.children.length})
        </span>
      )}
    </div>
  );
}
