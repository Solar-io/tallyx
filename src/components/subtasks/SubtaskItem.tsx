'use client';

import { Check, GripVertical } from 'lucide-react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useToggleTaskComplete } from '@/hooks/useTasks';
import { cn, parseLocalDate } from '@/lib/utils';
import type { TaskWithRelations } from '@/types';
import { SubtaskContextMenu } from './SubtaskContextMenu';

interface SubtaskItemProps {
  subtask: TaskWithRelations;
  parentId: string;
  parentTitle?: string;
  onSelect?: (subtaskId: string, parentId: string, parentTitle?: string) => void;
  isSelected?: boolean;
}

export function SubtaskItem({ subtask, parentId, parentTitle, onSelect, isSelected }: SubtaskItemProps) {
  const toggleComplete = useToggleTaskComplete();

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: subtask.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleComplete.mutate(subtask.id);
  };

  const handleClick = () => {
    onSelect?.(subtask.id, parentId, parentTitle);
  };

  return (
    <SubtaskContextMenu subtask={subtask}>
      <div
        ref={setNodeRef}
        style={style}
        onClick={handleClick}
        className={cn(
          'group flex items-center gap-2 px-2 py-1.5 rounded-md transition-colors cursor-pointer',
          'bg-muted/20 hover:bg-accent/50',
          isSelected && 'bg-accent ring-1 ring-accent',
          subtask.isCompleted && 'opacity-50',
          isDragging && 'opacity-50 z-50 shadow-lg'
        )}
      >
      {/* Drag handle (subtle) */}
      <button
        {...attributes}
        {...listeners}
        className={cn(
          'p-0.5 cursor-grab active:cursor-grabbing rounded hover:bg-background/50',
          'opacity-0 group-hover:opacity-100',
          'touch-none select-none'
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <GripVertical className="w-3 h-3 text-muted-foreground" />
      </button>

      {/* Completion checkbox */}
      <button
        onClick={handleCheckboxClick}
        className={cn(
          'flex-shrink-0 w-4 h-4 rounded-full border-2 flex items-center justify-center transition-colors',
          subtask.isCompleted && !subtask.category?.color
            ? 'bg-primary border-primary'
            : !subtask.isCompleted && !subtask.category?.color
            ? 'border-muted-foreground hover:border-primary'
            : 'hover:opacity-80'
        )}
        style={{
          ...(subtask.category?.color && {
            borderColor: subtask.category.color,
            backgroundColor: subtask.isCompleted ? subtask.category.color : 'transparent',
          }),
        }}
        aria-label={subtask.isCompleted ? 'Mark as incomplete' : 'Mark as complete'}
      >
        {subtask.isCompleted && (
          <Check
            className={cn(
              'w-2.5 h-2.5',
              subtask.category?.color ? 'text-white' : 'text-primary-foreground'
            )}
            strokeWidth={3}
          />
        )}
      </button>

      {/* Title */}
      <span
        className={cn(
          'text-[13px] flex-1 truncate',
          subtask.isCompleted && 'line-through text-muted-foreground'
        )}
      >
        {subtask.title}
      </span>

      {/* Badge indicators (priority, difficulty, etc.) */}
      <div className="flex items-center gap-1">
        {subtask.priority !== 'none' && (
          <span
            className={cn(
              'w-1.5 h-1.5 rounded-full',
              subtask.priority === 'high' && 'bg-red-500',
              subtask.priority === 'medium' && 'bg-amber-500',
              subtask.priority === 'low' && 'bg-blue-500'
            )}
            title={`Priority: ${subtask.priority}`}
          />
        )}
        {subtask.dueDate && (
          <span className="text-xs text-muted-foreground">
            {parseLocalDate(subtask.dueDate)!.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
          </span>
        )}
      </div>
      </div>
    </SubtaskContextMenu>
  );
}
