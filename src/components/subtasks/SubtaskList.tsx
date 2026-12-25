'use client';

import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { useState } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { useSubtasksQuery, useSubtaskProgress, useReorderSubtasks } from '@/hooks/useSubtasks';
import { SubtaskItem } from './SubtaskItem';
import { SubtaskProgress } from './SubtaskProgress';
import { AddSubtaskInput } from './AddSubtaskInput';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface SubtaskListProps {
  parentId: string;
  parentTitle?: string;
  onSubtaskSelect?: (subtaskId: string, parentId: string, parentTitle?: string) => void;
  selectedSubtaskId?: string;
  defaultExpanded?: boolean;
  className?: string;
}

export function SubtaskList({
  parentId,
  parentTitle,
  onSubtaskSelect,
  selectedSubtaskId,
  defaultExpanded = true,
  className,
}: SubtaskListProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const { data, isLoading, error } = useSubtasksQuery(parentId);
  const { data: progressData } = useSubtaskProgress(parentId);
  const reorderSubtasks = useReorderSubtasks();

  const subtasks = data?.subtasks || [];
  const progress = progressData?.progress;

  // Setup drag and drop sensors
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8, // 8px movement required before drag starts
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Handle drag end
  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;

    if (over && active.id !== over.id) {
      const oldIndex = subtasks.findIndex((task) => task.id === active.id);
      const newIndex = subtasks.findIndex((task) => task.id === over.id);

      // Optimistically reorder locally
      const reorderedSubtasks = arrayMove(subtasks, oldIndex, newIndex);
      const subtaskIds = reorderedSubtasks.map((task) => task.id);

      // Send to backend
      reorderSubtasks.mutate({ parentId, subtaskIds });
    }
  };

  // Don't render if no subtasks and loading
  if (isLoading) {
    return (
      <div className={cn('flex items-center gap-2 text-sm text-muted-foreground', className)}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Loading subtasks...
      </div>
    );
  }

  if (error) {
    return (
      <div className={cn('text-sm text-destructive', className)}>
        Failed to load subtasks
      </div>
    );
  }

  // If no subtasks exist, just show the add input
  if (subtasks.length === 0) {
    return (
      <div className={cn('space-y-2', className)}>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Subtasks</div>
        <AddSubtaskInput parentId={parentId} />
      </div>
    );
  }

  return (
    <div className={cn('space-y-2', className)}>
      {/* Header with expand/collapse */}
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setIsExpanded(!isExpanded)}
          className="h-auto p-0 hover:bg-transparent"
        >
          {isExpanded ? (
            <ChevronDown className="h-4 w-4 mr-1" />
          ) : (
            <ChevronRight className="h-4 w-4 mr-1" />
          )}
          <span className="text-[10px] uppercase tracking-wider">Subtasks</span>
          <span className="text-xs text-muted-foreground ml-2">
            ({subtasks.length})
          </span>
        </Button>

        {/* Progress indicator (always visible) */}
        {progress && <SubtaskProgress progress={progress} />}
      </div>

      {/* Subtask list (collapsible) */}
      {isExpanded && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <div className="space-y-1 pl-4 border-l-2 border-muted/40 ml-2">
            <SortableContext
              items={subtasks.map((task) => task.id)}
              strategy={verticalListSortingStrategy}
            >
              {subtasks.map((subtask) => (
                <SubtaskItem
                  key={subtask.id}
                  subtask={subtask}
                  parentId={parentId}
                  parentTitle={parentTitle}
                  onSelect={onSubtaskSelect}
                  isSelected={selectedSubtaskId === subtask.id}
                />
              ))}
            </SortableContext>

            {/* Add new subtask input */}
            <AddSubtaskInput parentId={parentId} className="mt-2" />
          </div>
        </DndContext>
      )}
    </div>
  );
}
