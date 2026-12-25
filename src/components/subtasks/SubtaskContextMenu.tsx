'use client';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  ArrowUp,
  MoveRight,
  Trash2,
  Check,
  Star,
} from 'lucide-react';
import {
  usePromoteToRoot,
  useMoveTask,
} from '@/hooks/useSubtasks';
import {
  useDeleteTask,
  useToggleTaskComplete,
  useToggleTaskImportant,
  useTasksQuery,
} from '@/hooks/useTasks';
import type { TaskWithRelations } from '@/types';

interface SubtaskContextMenuProps {
  subtask: TaskWithRelations;
  children: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
}

export function SubtaskContextMenu({
  subtask,
  children,
  onOpenChange,
}: SubtaskContextMenuProps) {
  const promoteToRoot = usePromoteToRoot();
  const moveTask = useMoveTask();
  const deleteTask = useDeleteTask();
  const toggleComplete = useToggleTaskComplete();
  const toggleImportant = useToggleTaskImportant();

  // Get all root tasks (potential parent targets)
  const { data: tasksData } = useTasksQuery({
    view: 'all',
    parentTaskId: null,
    isArchived: false,
  });

  const potentialParents = tasksData?.tasks.filter(
    (task) => task.id !== subtask.id && task.id !== subtask.parentTaskId
  ) || [];

  const handlePromoteToRoot = () => {
    promoteToRoot.mutate(subtask.id);
  };

  const handleMoveToParent = (newParentId: string) => {
    moveTask.mutate({ taskId: subtask.id, newParentId });
  };

  const handleDelete = () => {
    deleteTask.mutate(subtask.id);
  };

  return (
    <ContextMenu onOpenChange={onOpenChange}>
      <ContextMenuTrigger asChild>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        {/* Toggle Complete */}
        <ContextMenuItem onSelect={() => {
          toggleComplete.mutate(subtask.id);
        }}>
          <Check className="mr-2 h-4 w-4" />
          {subtask.isCompleted ? 'Mark Incomplete' : 'Mark Complete'}
        </ContextMenuItem>

        {/* Toggle Important */}
        <ContextMenuItem onSelect={() => {
          toggleImportant.mutate(subtask.id);
        }}>
          <Star className={`mr-2 h-4 w-4 ${subtask.isImportant ? 'fill-yellow-400 text-yellow-400' : ''}`} />
          {subtask.isImportant ? 'Remove Important' : 'Mark Important'}
        </ContextMenuItem>

        <ContextMenuSeparator />

        {/* Promote to Root Task */}
        <ContextMenuItem onSelect={() => {
          handlePromoteToRoot();
        }}>
          <ArrowUp className="mr-2 h-4 w-4" />
          Promote to Task
        </ContextMenuItem>

        {/* Move to Another Parent */}
        {potentialParents.length > 0 && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <MoveRight className="mr-2 h-4 w-4" />
              Move to Task
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="max-h-60 overflow-y-auto">
              {potentialParents.map((task) => (
                <ContextMenuItem
                  key={task.id}
                  onSelect={() => {
                    handleMoveToParent(task.id);
                  }}
                >
                  {task.category && (
                    <span
                      className="w-2 h-2 rounded-full mr-2"
                      style={{ backgroundColor: task.category.color }}
                    />
                  )}
                  {task.title}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}

        <ContextMenuSeparator />

        {/* Delete */}
        <ContextMenuItem onSelect={() => {
          handleDelete();
        }} className="text-destructive">
          <Trash2 className="mr-2 h-4 w-4" />
          Delete Subtask
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
