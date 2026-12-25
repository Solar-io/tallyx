'use client';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuCheckboxItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  Check,
  Star,
  Flag,
  Target,
  Clock,
  Folder,
  Tag,
  Calendar,
  Archive,
  Trash2,
  Plus,
  CalendarDays,
  MoveRight,
  Pencil,
} from 'lucide-react';
import { useUpdateTask, useDeleteTask, useToggleTaskComplete, useToggleTaskImportant, useTasksQuery } from '@/hooks/useTasks';
import { useCreateSubtask, useMoveTask } from '@/hooks/useSubtasks';
import { useUIStore } from '@/stores/uiStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useCategoriesQuery } from '@/hooks/useCategories';
import { useTagsQuery } from '@/hooks/useTags';
import { addDays, format, startOfDay, nextMonday, parseISO } from 'date-fns';
import type { TaskWithRelations, Priority, Difficulty, CategoryTreeNode } from '@/types';
import { Calendar as CalendarComponent } from '@/components/ui/calendar';
import { BulkTaskContextMenu } from './BulkTaskContextMenu';

interface TaskContextMenuProps {
  task: TaskWithRelations;
  children: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
}

// Priority display configuration
const PRIORITIES: { value: Priority; label: string; color: string }[] = [
  { value: 'high', label: 'High', color: 'text-red-500' },
  { value: 'medium', label: 'Medium', color: 'text-amber-500' },
  { value: 'low', label: 'Low', color: 'text-blue-500' },
  { value: 'none', label: 'None', color: 'text-muted-foreground' },
];

// Difficulty display configuration
const DIFFICULTIES: { value: Difficulty | 'none'; label: string; color: string }[] = [
  { value: 'easy', label: 'Easy', color: 'text-green-500' },
  { value: 'medium', label: 'Medium', color: 'text-amber-500' },
  { value: 'hard', label: 'Hard', color: 'text-red-500' },
  { value: 'none', label: 'None', color: 'text-muted-foreground' },
];

// Duration presets in minutes
const DURATIONS: { value: number; label: string }[] = [
  { value: 15, label: '15 minutes' },
  { value: 30, label: '30 minutes' },
  { value: 60, label: '1 hour' },
  { value: 120, label: '2 hours' },
  { value: 240, label: '4 hours' },
];

export function TaskContextMenu(props: TaskContextMenuProps) {
  const selectedTaskIds = useUIStore((s) => s.selectedTaskIds);
  if (selectedTaskIds.size > 1 && selectedTaskIds.has(props.task.id)) {
    return <BulkTaskContextMenu taskIds={[...selectedTaskIds]} onOpenChange={props.onOpenChange}>
      {props.children}
    </BulkTaskContextMenu>;
  }
  return <SingleTaskContextMenu {...props} />;
}

function SingleTaskContextMenu({
  task,
  children,
  onOpenChange,
}: TaskContextMenuProps) {
  const updateTask = useUpdateTask();
  const deleteTask = useDeleteTask();
  const toggleComplete = useToggleTaskComplete();
  const toggleImportant = useToggleTaskImportant();
  const createSubtask = useCreateSubtask();
  const moveTask = useMoveTask();
  const { selectSubtask, setEditContext } = useUIStore();
  const detailsHidden = useLayoutStore((s) => s.layout.details === 'hidden');
  const { data: categoriesData } = useCategoriesQuery();
  const { data: tagsData } = useTagsQuery();

  // Get all root tasks (potential parent targets for "Convert to subtask")
  const { data: tasksData } = useTasksQuery({
    view: 'all',
    parentTaskId: null,
    isArchived: false,
  });

  const potentialParents = tasksData?.tasks.filter(
    (t) => t.id !== task.id
  ) || [];

  const handlePriorityChange = (priority: Priority) => {
    updateTask.mutate({ id: task.id, data: { priority } });
  };

  const handleDifficultyChange = (value: string) => {
    const difficulty = value === 'none' ? null : (value as Difficulty);
    updateTask.mutate({ id: task.id, data: { difficulty } });
  };

  const handleDurationChange = (duration: number | null) => {
    updateTask.mutate({ id: task.id, data: { duration } });
  };

  const handleCategoryChange = (categoryId: string | null) => {
    updateTask.mutate({ id: task.id, data: { categoryId } });
  };

  const handleTagToggle = (tagId: string) => {
    const currentTagIds = task.tags.map((t) => t.id);
    const newTagIds = currentTagIds.includes(tagId)
      ? currentTagIds.filter((id) => id !== tagId)
      : [...currentTagIds, tagId];
    updateTask.mutate({ id: task.id, data: { tagIds: newTagIds } });
  };

  const handleDueDateChange = (date: string | null) => {
    updateTask.mutate({ id: task.id, data: { dueDate: date } });
  };

  const handleCustomDateSelect = (date: Date | undefined) => {
    if (!date) return;
    const formattedDate = format(date, 'yyyy-MM-dd');
    updateTask.mutate({ id: task.id, data: { dueDate: formattedDate } });
  };

  const handleArchive = () => {
    updateTask.mutate({ id: task.id, data: { isArchived: true } });
  };

  const handleDelete = () => {
    deleteTask.mutate(task.id);
  };

  const handleAddSubtask = () => {
    // Create a new subtask and open it in detail panel
    createSubtask.mutate(
      {
        parentId: task.id,
        data: {
          title: 'New Subtask',
          priority: 'none',
        },
      },
      {
        onSuccess: (response) => {
          // Open the newly created subtask in the detail panel with proper context
          selectSubtask(response.task.id, task.id, task.title);
        },
      }
    );
  };

  const handleConvertToSubtask = (parentId: string) => {
    moveTask.mutate({ taskId: task.id, newParentId: parentId });
  };

  // Helper to render category tree recursively
  const renderCategoryItems = (categories: CategoryTreeNode[], depth = 0) => {
    return categories.map((category) => (
      <div key={category.id}>
        <ContextMenuRadioItem
          value={category.id}
          style={{ paddingLeft: `${12 + depth * 12}px` }}
        >
          <span
            className="w-2 h-2 rounded-full mr-2"
            style={{ backgroundColor: category.color }}
          />
          {category.name}
        </ContextMenuRadioItem>
        {category.children && category.children.length > 0 && (
          <div>{renderCategoryItems(category.children, depth + 1)}</div>
        )}
      </div>
    ));
  };

  // Date helpers
  const today = startOfDay(new Date());
  const tomorrow = addDays(today, 1);
  const nextWeek = nextMonday(today);

  return (
    <ContextMenu onOpenChange={onOpenChange}>
      <ContextMenuTrigger asChild>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        {/* Details hidden: clicking the row does not open it, so the menu offers to */}
        {detailsHidden && (
          <ContextMenuItem
            onClick={() => setEditContext(task.parentTaskId
              ? { type: 'subtask', taskId: task.id, parentId: task.parentTaskId }
              : { type: 'parent', taskId: task.id })}
          >
            <Pencil className="mr-2 h-4 w-4" />
            Edit
          </ContextMenuItem>
        )}

        {/* Toggle Complete */}
        <ContextMenuItem onClick={() => toggleComplete.mutate(task.id)}>
          <Check className="mr-2 h-4 w-4" />
          {task.isCompleted ? 'Mark Incomplete' : 'Mark Complete'}
        </ContextMenuItem>

        {/* Toggle Important */}
        <ContextMenuItem onClick={() => toggleImportant.mutate(task.id)}>
          <Star className={`mr-2 h-4 w-4 ${task.isImportant ? 'fill-yellow-400 text-yellow-400' : ''}`} />
          {task.isImportant ? 'Remove Important' : 'Mark Important'}
        </ContextMenuItem>

        <ContextMenuSeparator />

        {/* Add Subtask */}
        <ContextMenuItem onClick={handleAddSubtask}>
          <Plus className="mr-2 h-4 w-4" />
          Add Subtask
        </ContextMenuItem>

        {/* Convert to Subtask (only for root tasks) */}
        {!task.parentTaskId && potentialParents.length > 0 && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <MoveRight className="mr-2 h-4 w-4" />
              Convert to Subtask
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="max-h-60 overflow-y-auto">
              {potentialParents.map((parentTask) => (
                <ContextMenuItem
                  key={parentTask.id}
                  onClick={() => handleConvertToSubtask(parentTask.id)}
                >
                  {parentTask.category && (
                    <span
                      className="w-2 h-2 rounded-full mr-2"
                      style={{ backgroundColor: parentTask.category.color }}
                    />
                  )}
                  {parentTask.title}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}

        <ContextMenuSeparator />

        {/* Priority Submenu */}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Flag className="mr-2 h-4 w-4" />
            Priority
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuRadioGroup
              value={task.priority}
              onValueChange={(value) => handlePriorityChange(value as Priority)}
            >
              {PRIORITIES.map((p) => (
                <ContextMenuRadioItem key={p.value} value={p.value}>
                  <span className={p.color}>{p.label}</span>
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>

        {/* Difficulty Submenu */}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Target className="mr-2 h-4 w-4" />
            Difficulty
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuRadioGroup
              value={task.difficulty || 'none'}
              onValueChange={handleDifficultyChange}
            >
              {DIFFICULTIES.map((d) => (
                <ContextMenuRadioItem key={d.value || 'none'} value={d.value || 'none'}>
                  <span className={d.color}>{d.label}</span>
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>

        {/* Duration Submenu */}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Clock className="mr-2 h-4 w-4" />
            Duration
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuRadioGroup
              value={task.duration?.toString() || ''}
              onValueChange={(value) => handleDurationChange(value ? parseInt(value) : null)}
            >
              {DURATIONS.map((d) => (
                <ContextMenuRadioItem key={d.value} value={d.value.toString()}>
                  {d.label}
                </ContextMenuRadioItem>
              ))}
              <ContextMenuSeparator />
              <ContextMenuRadioItem value="">
                <span className="text-muted-foreground">Clear</span>
              </ContextMenuRadioItem>
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>

        <ContextMenuSeparator />

        {/* Category Submenu */}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Folder className="mr-2 h-4 w-4" />
            List
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="max-h-60 overflow-y-auto">
            <ContextMenuRadioGroup
              value={task.categoryId || ''}
              onValueChange={(value) => handleCategoryChange(value || null)}
            >
              <ContextMenuRadioItem value="">
                <span className="text-muted-foreground">(None)</span>
              </ContextMenuRadioItem>
              <ContextMenuSeparator />
              {categoriesData?.categories && renderCategoryItems(categoriesData.categories)}
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>

        {/* Tags Submenu */}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Tag className="mr-2 h-4 w-4" />
            Tags
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="max-h-60 overflow-y-auto">
            {tagsData?.tags && tagsData.tags.length > 0 ? (
              tagsData.tags.map((tag) => (
                <ContextMenuCheckboxItem
                  key={tag.id}
                  checked={task.tags.some((t) => t.id === tag.id)}
                  onCheckedChange={() => handleTagToggle(tag.id)}
                >
                  <span
                    className="w-2 h-2 rounded-full mr-2"
                    style={{ backgroundColor: tag.color }}
                  />
                  {tag.name}
                </ContextMenuCheckboxItem>
              ))
            ) : (
              <ContextMenuItem disabled>No tags available</ContextMenuItem>
            )}
          </ContextMenuSubContent>
        </ContextMenuSub>

        <ContextMenuSeparator />

        {/* Due Date Submenu */}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Calendar className="mr-2 h-4 w-4" />
            Due Date
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuItem onClick={() => handleDueDateChange(format(today, 'yyyy-MM-dd'))}>
              Today
            </ContextMenuItem>
            <ContextMenuItem onClick={() => handleDueDateChange(format(tomorrow, 'yyyy-MM-dd'))}>
              Tomorrow
            </ContextMenuItem>
            <ContextMenuItem onClick={() => handleDueDateChange(format(nextWeek, 'yyyy-MM-dd'))}>
              Next Week
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuSub>
              <ContextMenuSubTrigger>
                <CalendarDays className="mr-2 h-4 w-4" />
                Pick a date...
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="p-0">
                <CalendarComponent
                  mode="single"
                  selected={task.dueDate ? parseISO(task.dueDate) : undefined}
                  onSelect={handleCustomDateSelect}
                  initialFocus
                />
              </ContextMenuSubContent>
            </ContextMenuSub>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => handleDueDateChange(null)}>
              <span className="text-muted-foreground">Clear Due Date</span>
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>

        <ContextMenuSeparator />

        {/* Archive */}
        <ContextMenuItem onClick={handleArchive}>
          <Archive className="mr-2 h-4 w-4" />
          Archive
        </ContextMenuItem>

        {/* Delete */}
        <ContextMenuItem onClick={handleDelete} className="text-destructive">
          <Trash2 className="mr-2 h-4 w-4" />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
