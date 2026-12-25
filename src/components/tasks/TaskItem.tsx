'use client';

import { useState, useMemo } from 'react';
import { format, isPast, isToday, startOfDay } from 'date-fns';
import { useDraggable } from '@dnd-kit/core';
import { Star, Flag, Calendar, Clock, Timer, Folder, Gauge, Tag, GripVertical, Bell, Pencil, Repeat, ChevronRight, ChevronDown } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { useToggleTaskComplete, useToggleTaskImportant, useUpdateTask } from '@/hooks/useTasks';
import { useSubtasksQuery } from '@/hooks/useSubtasks';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { Checkbox } from '@/components/ui/checkbox';
import { TaskContextMenu } from './TaskContextMenu';
import { useTaskColumns } from './TaskColumns';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn, parseLocalDate } from '@/lib/utils';
import type { TaskDragData } from '@/components/dnd/TaskDndProvider';
import type { TaskWithRelations, Priority, Difficulty, RecurrencePattern } from '@/types';
import { describeRecurrence } from '@/lib/recurrence';
import { dueInWords, dueShort } from '@/lib/dueInWords';
import { rowShadeKey } from '@/lib/priorityShading';

interface TaskItemProps {
  task: TaskWithRelations;
  tasks?: TaskWithRelations[]; // All tasks for shift-click range selection
  depth?: number; // Depth level for visual indentation (0 = root)
}

// Difficulty badge colors
const difficultyStyles: Record<NonNullable<Difficulty>, { bg: string; text: string }> = {
  easy: { bg: 'bg-green-100 dark:bg-green-950', text: 'text-green-700 dark:text-green-400' },
  medium: { bg: 'bg-amber-100 dark:bg-amber-950', text: 'text-amber-700 dark:text-amber-400' },
  hard: { bg: 'bg-red-100 dark:bg-red-950', text: 'text-red-700 dark:text-red-400' },
};

// Difficulty icon-only colors (for mobile)
const difficultyIconColors: Record<NonNullable<Difficulty>, string> = {
  easy: 'text-green-500',
  medium: 'text-amber-500',
  hard: 'text-red-500',
};

// Convert 24h time string (HH:mm) to 12h format (h:mm AM/PM)
function formatTime12h(time24: string): string {
  const [hourStr, minute] = time24.split(':');
  let hour = parseInt(hourStr, 10);
  const period = hour >= 12 ? 'PM' : 'AM';
  if (hour === 0) hour = 12;
  else if (hour > 12) hour -= 12;
  return `${hour}:${minute} ${period}`;
}

// Priority flag colors
const priorityColors: Record<Priority, string> = {
  high: 'text-red-500',
  medium: 'text-amber-500',
  low: 'text-blue-500',
  none: 'text-muted-foreground/50',
};

export function TaskItem({ task, tasks = [], depth = 0 }: TaskItemProps) {
  // Selective subscriptions — avoid re-rendering 85 list items on every
  // unrelated Zustand update (prior destructure pulled the whole store).
  const editContext = useUIStore((s) => s.editContext);
  const selectParentTask = useUIStore((s) => s.selectParentTask);
  const selectSubtask = useUIStore((s) => s.selectSubtask);
  const highlightTask = useUIStore((s) => s.highlightTask);
  const setMobileActivePanel = useUIStore((s) => s.setMobileActivePanel);
  const selectedTaskIds = useUIStore((s) => s.selectedTaskIds);
  const toggleTaskSelection = useUIStore((s) => s.toggleTaskSelection);
  const setSelectionAnchor = useUIStore((s) => s.setSelectionAnchor);
  const isMultiSelectMode = useUIStore((s) => s.isMultiSelectMode);

  const toggleComplete = useToggleTaskComplete();
  const toggleImportant = useToggleTaskImportant();
  const updateTask = useUpdateTask();

  // Responsive: detect mobile
  const isMobile = useMediaQuery('(max-width: 768px)');

  // What this row shows (Settings > Layout)
  const { shown, plain, dueWithTime, openButton, template, multiSelectTemplate } = useTaskColumns();

  // Expanded state for subtasks
  const [isExpanded, setIsExpanded] = useState(false);

  // The list says how many subtasks a row has; the subtasks themselves are fetched only when
  // it is expanded (one query per row is too many for a long list).
  const subtaskCounts = task.subtaskCounts;
  const { data: subtasksData } = useSubtasksQuery(isExpanded && subtaskCounts ? task.id : null);

  // Draggable hook for task-to-category drag
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `task-${task.id}-${depth}`,
    data: {
      type: 'task',
      task,
    } as TaskDragData,
  });

  // Determine selection state based on context (root vs nested)
  const isSelected = useMemo(() => {
    if (!editContext) return false;

    // If this item is rendered as a nested subtask (depth > 0)
    if (depth > 0) {
      return (
        editContext.type === 'subtask' &&
        editContext.taskId === task.id &&
        editContext.parentId === task.parentTaskId
      );
    }
    
    // If this item is rendered at root level (depth === 0)
    // It could be a true root task OR a subtask shown in a flat list (e.g. Today view)
    if (task.parentTaskId) {
      // It's a subtask in a flat list
      // We highlight it if we are editing THIS subtask (regardless of parent context in editContext)
      // OR if we are just generic 'subtask' editing of this ID
      return editContext.taskId === task.id;
    }

    // It's a true root task
    return editContext.type === 'parent' && editContext.taskId === task.id;
  }, [editContext, task.id, task.parentTaskId, depth]);
  const isMultiSelected = selectedTaskIds.has(task.id);
  // Priority shading hook for globals.css; whether it shows is set in Settings > Appearance.
  const priRow = rowShadeKey(task.priority, {
    isCompleted: task.isCompleted,
    isSelected: isSelected || isMultiSelected,
  }) ?? undefined;
  const isOverdue =
    task.dueDate &&
    !task.isCompleted &&
    isPast(startOfDay(parseLocalDate(task.dueDate)!)) &&
    !isToday(parseLocalDate(task.dueDate)!);

  // Check if this is a subtask and find its parent
  const isSubtask = task.parentTaskId !== null;
  const parentTask = isSubtask
    ? tasks.find((t) => t.id === task.parentTaskId)
    : null;

  // Modifier-click selects rows; stop the browser from also starting a text selection.
  const handleMouseDown = (e: React.MouseEvent) => {
    if (!isMobile && (e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
    }
    if (openButton && e.detail > 1) e.preventDefault(); // a double-click opens the task, it does not select a word
  };

  const handleClick = (e: React.MouseEvent) => {
    // Don't select if clicking the selection checkbox
    if ((e.target as HTMLElement).closest('[data-selection-checkbox]')) {
      return;
    }

    if (selectable && !isMobile && (e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      toggleTaskSelection(task.id, e.shiftKey, tasks);
      return;
    }

    if (selectable && !isMobile) setSelectionAnchor(task.id);

    // Details hidden: a click only marks the row. The pencil, a double-click or Enter opens it.
    if (openButton && !isMobile) {
      highlightTask(
        isSubtask
          ? { type: 'subtask', taskId: task.id, parentId: task.parentTaskId!, parentTitle: parentTask?.title }
          : { type: 'parent', taskId: task.id },
      );
      return;
    }

    openDetails();
  };

  const openDetails = () => {
    // If this is a subtask, open the subtask detail context
    if (isSubtask) selectSubtask(task.id, task.parentTaskId!, parentTask?.title);
    else selectParentTask(task.id);
    // Tapping the task that is already selected fires no change event, so go to its page here.
    if (isMobile) setMobileActivePanel('right');
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if (openButton && !(e.target as HTMLElement).closest('button, [data-selection-checkbox]')) openDetails();
  };

  const handleSelectionCheckboxChange = () => {
    // Handle multi-select via checkbox
    toggleTaskSelection(task.id, false, tasks);
  };

  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleComplete.mutate(task.id);
  };

  const handleStarClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleImportant.mutate(task.id);
  };

  // A subtask listed on its own (a dated one in Planned) is set in a little. Under its parent,
  // .tr-nested sets it in.
  const paddingLeft = isSubtask && depth === 0 ? 16 : 12;
  // Several tasks are selected from the list itself, which an expanded subtask is not part of.
  const selectable = depth === 0;

  const toggleSubtasks = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsExpanded(!isExpanded);
  };
  const SubtaskArrow = isExpanded ? ChevronDown : ChevronRight;
  const subtaskToggleLabel = isExpanded ? 'Hide subtasks' : 'Show subtasks';

  // The table has a column for the arrow. A plain list and a phone put it on the count.
  const SubtaskCountToggle = subtaskCounts && (
    <button
      type="button"
      className="tr-sub-count"
      aria-expanded={isExpanded}
      aria-label={`${subtaskToggleLabel}, ${subtaskCounts.completed} of ${subtaskCounts.total} done`}
      onClick={toggleSubtasks}
    >
      {subtaskCounts.completed}/{subtaskCounts.total}
      <SubtaskArrow className="h-3 w-3" aria-hidden />
    </button>
  );

  const NestedSubtasks = isExpanded && subtaskCounts && subtasksData && (
    <div className={cn('tr-nested', depth >= 4 && 'is-deep')}>
      {subtasksData.subtasks.map((subtask) => (
        <TaskItem key={subtask.id} task={subtask} tasks={tasks} depth={depth + 1} />
      ))}
    </div>
  );

  // Shared checkbox component
  const CompletionCheckbox = (
    <button
      onClick={handleCheckboxClick}
      className={cn(
        'flex-shrink-0 w-4 h-4 rounded-full border-[1.5px] flex items-center justify-center transition-colors',
        task.isCompleted && !task.category?.color
          ? 'bg-primary border-primary'
          : !task.isCompleted && !task.category?.color
          ? 'border-muted-foreground hover:border-primary'
          : 'hover:opacity-80'
      )}
      style={{
        ...(task.category?.color && {
          borderColor: task.category.color,
          backgroundColor: task.isCompleted ? task.category.color : 'var(--card)',
        }),
      }}
      aria-label={task.isCompleted ? 'Mark as incomplete' : 'Mark as complete'}
    >
      {task.isCompleted && (
        <svg
          className={cn(
            'w-2.5 h-2.5',
            task.category?.color ? 'text-white' : 'text-primary-foreground'
          )}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={3}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      )}
    </button>
  );

  // Shared priority dropdown
  const PriorityDropdown = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
        <button
          className="p-0.5 hover:bg-accent rounded"
          aria-label="Set priority"
        >
          <Flag
            className={cn('h-3.5 w-3.5', priorityColors[task.priority as Priority])}
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuItem
          onClick={() => updateTask.mutate({ id: task.id, data: { priority: 'high' } })}
        >
          <Flag className="h-4 w-4 mr-2 text-red-500" />
          High Priority
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => updateTask.mutate({ id: task.id, data: { priority: 'medium' } })}
        >
          <Flag className="h-4 w-4 mr-2 text-amber-500" />
          Medium Priority
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => updateTask.mutate({ id: task.id, data: { priority: 'low' } })}
        >
          <Flag className="h-4 w-4 mr-2 text-blue-500" />
          Low Priority
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => updateTask.mutate({ id: task.id, data: { priority: 'none' } })}
        >
          <Flag className="h-4 w-4 mr-2 text-muted-foreground" />
          No Priority
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // Shared star button
  const StarButton = (
    <button
      onClick={handleStarClick}
      className="p-0.5"
      aria-label={task.isImportant ? 'Remove from important' : 'Mark as important'}
    >
      <Star
        className={cn(
          'h-3.5 w-3.5 transition-colors',
          task.isImportant
            ? 'fill-workspace-star text-workspace-star'
            : 'text-muted-foreground/50 hover:text-muted-foreground'
        )}
      />
    </button>
  );

  // Mobile Layout
  if (isMobile) {
    return (
      <>
        <TaskContextMenu task={task}>
          <div
            ref={setNodeRef}
            onClick={handleClick}
            data-pri-row={priRow}
            className={cn(
              'tr-phone group flex items-center gap-2.5 py-2.5 px-4 cursor-pointer transition-colors',
              'hover:bg-accent/30 dark:hover:bg-accent/50',
              isSelected && 'bg-[color-mix(in_oklch,var(--primary)_14%,transparent)] dark:bg-accent',
              isMultiSelected && 'bg-primary/10',
              task.isCompleted && 'opacity-60',
              isDragging && 'opacity-50',
              isSubtask && depth === 0 && 'border-l-2 border-muted ml-6'
            )}
            style={{ paddingLeft }}
          >
            {isMultiSelectMode && selectable && (
              <div data-selection-checkbox onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  checked={isMultiSelected}
                  onCheckedChange={handleSelectionCheckboxChange}
                  aria-label={`Select ${task.title}`}
                />
              </div>
            )}

            {/* Left: Checkbox (vertically centered) */}
            <div className="flex-shrink-0 self-center">
              {CompletionCheckbox}
            </div>

            {/* Center: Title + Metadata rows */}
            <div className="flex-1 min-w-0 flex flex-col gap-1">
              {/* Show parent reference for subtasks */}
              {isSubtask && depth === 0 && parentTask && (
                <div className="text-xs text-muted-foreground">
                  <span className="font-medium">Subtask of:</span> {parentTask.title}
                </div>
              )}
              {/* Row 1: Title + Progress */}
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'text-[13px] truncate',
                    task.isCompleted && 'line-through text-muted-foreground'
                  )}
                >
                  {task.title}
                </span>
                {SubtaskCountToggle}
              </div>

              {/* Row 2: Metadata as icons */}
              <div className={cn('flex items-center gap-1.5 flex-wrap text-xs text-muted-foreground', plain && 'gap-x-2.5 empty:hidden')}>
                {/* Category */}
                {plain && shown.list && task.category && (
                  <span className="inline-flex items-center gap-1.5 text-[12.5px]">
                    <i className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: task.category.color }} />
                    {task.category.name}
                  </span>
                )}
                {!plain && shown.list && task.category && (
                  <span
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full"
                    style={{
                      backgroundColor: `${task.category.color}15`,
                      color: task.category.color,
                    }}
                    title={task.category.name}
                  >
                    <Folder className="h-3 w-3" />
                  </span>
                )}

                {/* Due Date + Time */}
                {plain && shown.due && task.dueDate && (
                  <span className={cn('tr-due', isOverdue && 'is-overdue')}>
                    {dueInWords(task.dueDate, shown.time ? task.dueTime : null)}
                  </span>
                )}
                {!plain && (shown.due || shown.time) && task.dueDate && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-muted/50',
                      isOverdue && 'bg-red-100 dark:bg-red-950 text-red-600 dark:text-red-400'
                    )}
                  >
                    <Calendar className="h-3 w-3" />
                    {shown.due && format(parseLocalDate(task.dueDate)!, 'M/d')}
                    {shown.time && task.dueTime && ` ${formatTime12h(task.dueTime)}`}
                  </span>
                )}

                {/* Reminder */}
                {shown.reminder && task.reminderAt && (
                  <span
                    className={cn(
                      'inline-flex items-center justify-center p-1 rounded-full',
                      isPast(new Date(task.reminderAt))
                        ? 'bg-amber-100 dark:bg-amber-950 text-amber-600 dark:text-amber-400'
                        : 'bg-purple-100 dark:bg-purple-950 text-purple-600 dark:text-purple-400'
                    )}
                    title={`Reminder: ${format(new Date(task.reminderAt), 'PPP \'at\' h:mm a')}`}
                  >
                    <Bell className="h-3 w-3" />
                  </span>
                )}

                {/* Duration */}
                {shown.duration && task.duration !== null && task.duration > 0 && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-muted/50">
                    <Timer className="h-3 w-3" />
                    {task.duration >= 60 ? `${Math.floor(task.duration / 60)}h` : `${task.duration}m`}
                  </span>
                )}

                {/* Difficulty (icon only with color) */}
                {shown.difficulty && task.difficulty && (
                  <span
                    className={cn(
                      'inline-flex items-center justify-center p-1 rounded-full',
                      difficultyStyles[task.difficulty as NonNullable<Difficulty>].bg
                    )}
                    title={task.difficulty}
                  >
                    <Gauge className={cn('h-3 w-3', difficultyIconColors[task.difficulty as NonNullable<Difficulty>])} />
                  </span>
                )}

                {/* Tags (icons only) */}
                {shown.tags && task.tags && task.tags.length > 0 && (
                  <span className="inline-flex items-center gap-0.5">
                    {task.tags.slice(0, 3).map((tag) => (
                      <span
                        key={tag.id}
                        className="inline-flex items-center justify-center p-1 rounded-full"
                        style={{ backgroundColor: `${tag.color}15`, color: tag.color }}
                        title={tag.name}
                      >
                        <Tag className="h-3 w-3" />
                      </span>
                    ))}
                    {task.tags.length > 3 && (
                      <span className="text-muted-foreground text-xs">+{task.tags.length - 3}</span>
                    )}
                  </span>
                )}

                {/* Recurrence */}
                {shown.repeat && task.recurrence && (
                  <span
                    className="inline-flex items-center justify-center p-1 rounded-full bg-blue-100 dark:bg-blue-950 text-blue-600 dark:text-blue-400"
                    title={describeRecurrence(task.recurrence as RecurrencePattern)}
                  >
                    <Repeat className="h-3 w-3" />
                  </span>
                )}
              </div>
            </div>

            {/* Right: Priority + Star (vertically centered) */}
            <div className="flex-shrink-0 self-center flex items-center gap-1">
              {shown.priority && PriorityDropdown}
              {shown.important && StarButton}
            </div>
          </div>
        </TaskContextMenu>

        {NestedSubtasks}
      </>
    );
  }

  // A table marks an empty cell; a plain list just leaves it blank.
  const empty = plain ? <span aria-hidden /> : <span className="pill-dash">—</span>;

  // The due pill has room for its icon beside five characters; a longer date would squash it.
  const due = task.dueDate ? dueShort(task.dueDate) : null;

  // Desktop Layout — prototype `.task-row` style
  const priColorVar = {
    high: 'var(--pri-high)',
    medium: 'var(--pri-med)',
    low: 'var(--pri-low)',
    none: 'var(--pri-none)',
  }[task.priority as Priority];
  const diffColorMap: Record<NonNullable<Difficulty>, string> = {
    easy: 'var(--diff-easy)',
    medium: 'var(--diff-med)',
    hard: 'var(--diff-hard)',
  };
  const diffColorVar = task.difficulty
    ? diffColorMap[task.difficulty as NonNullable<Difficulty>]
    : 'color-mix(in oklch, var(--muted-foreground) 45%, transparent)';

  return (
    <>
      <TaskContextMenu task={task}>
        <div
          ref={setNodeRef}
          onMouseDown={handleMouseDown}
          onClick={handleClick}
          onDoubleClick={handleDoubleClick}
          data-pri-row={priRow}
          className={cn(
            'task-row group',
            selectedTaskIds.size > 0 && 'select-none',
            isSelected && 'is-selected',
            task.isCompleted && 'is-done',
            isDragging && 'opacity-50',
            isMultiSelected && 'ring-1 ring-primary'
          )}
          style={{
            paddingLeft,
            gridTemplateColumns: isMultiSelectMode ? multiSelectTemplate : template,
          }}
        >
          {/* Grip */}
          <button
            {...attributes}
            {...listeners}
            className="tr-grip"
            onClick={(e) => e.stopPropagation()}
            aria-label="Drag"
          >
            <GripVertical className="h-2.5 w-2.5" />
          </button>

          {/* Sub-toggle chevron */}
          {!plain && (
            <span className="tr-sub-toggle">
              {subtaskCounts && (
                <button type="button" aria-expanded={isExpanded} aria-label={subtaskToggleLabel} onClick={toggleSubtasks}>
                  <SubtaskArrow className="w-3 h-3" />
                </button>
              )}
            </span>
          )}

          {/* Multi-select checkbox */}
          {isMultiSelectMode && !selectable && <span aria-hidden />}
          {isMultiSelectMode && selectable && (
            <div data-selection-checkbox onClick={(e) => e.stopPropagation()}>
              <Checkbox
                checked={isMultiSelected}
                onCheckedChange={handleSelectionCheckboxChange}
                aria-label={`Select ${task.title}`}
                className="flex-shrink-0"
              />
            </div>
          )}

          {/* Completion checkbox */}
          {CompletionCheckbox}

          {/* Title + progress */}
          <div className="tr-title-wrap">
            <span className="tr-title">{task.title}</span>
            {plain && SubtaskCountToggle}
            {!plain && subtaskCounts && (
              <span className="tr-sub-progress">
                <span className="tr-sub-bar">
                  <span
                    style={{
                      width: `${(subtaskCounts.completed / subtaskCounts.total) * 100}%`,
                      background: 'var(--primary)',
                    }}
                  />
                </span>
                {subtaskCounts.completed}/{subtaskCounts.total}
              </span>
            )}
            {/* Details hidden: the way in to editing. In the title cell, so no width can cut it off. */}
            {openButton && (
              <button
                type="button"
                className="tr-open"
                aria-label={`Edit ${task.title}`}
                title="Edit (Enter or double-click)"
                onClick={(e) => { e.stopPropagation(); openDetails(); }}
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* List / category pill */}
          {shown.list && (task.category ? (
            <span
              className="pill pill-cat"
              style={{
                color: task.category.color,
                background: `${task.category.color}15`,
                borderColor: `${task.category.color}35`,
              }}
            >
              <span className="pill-dot" style={{ background: task.category.color }} />
              <span className="truncate">{task.category.name}</span>
            </span>
          ) : empty)}

          {/* Due date: words in a plain list, a pill in the table */}
          {shown.due && plain && (task.dueDate ? (
            <span className={cn('tr-due', isOverdue && 'is-overdue')}>
              {dueInWords(task.dueDate, dueWithTime ? task.dueTime : null)}
            </span>
          ) : empty)}
          {shown.due && !plain && (due ? (
            <span
              className={cn('pill pill-date', isOverdue && 'is-overdue')}
            >
              {due.length <= 5 && <Calendar className="h-2.5 w-2.5" />}
              {due}
            </span>
          ) : empty)}

          {/* Time pill */}
          {shown.time && !dueWithTime && (task.dueTime ? (
            <span className="pill pill-time">
              <Clock className="h-2.5 w-2.5" />
              {formatTime12h(task.dueTime).toLowerCase().replace(' ', '')}
            </span>
          ) : empty)}

          {/* Duration pill (position: after TIME, before R/↻ per prototype) */}
          {shown.duration && (task.duration && task.duration > 0 ? (
            <span className="pill pill-dur">
              <Timer className="h-2.5 w-2.5" />
              {task.duration >= 60
                ? `${task.duration % 60 === 0 ? Math.floor(task.duration / 60) : (task.duration / 60).toFixed(1)}h`
                : `${task.duration}m`}
            </span>
          ) : empty)}

          {/* Reminder icon */}
          {shown.reminder && <span className={cn('tr-ico', task.reminderAt && 'is-set')} title="Reminder">
            {task.reminderAt ? <Bell className="h-3 w-3" /> : empty}
          </span>}

          {/* Recurrence icon */}
          {shown.repeat && <span className={cn('tr-ico', task.recurrence && 'is-set')} title="Recurring">
            {task.recurrence ? <Repeat className="h-3 w-3" /> : empty}
          </span>}

          {/* Difficulty icon */}
          {shown.difficulty && <span className="tr-diff" style={{ color: diffColorVar }} title={task.difficulty || '—'}>
            {task.difficulty ? <Gauge className="h-3 w-3" /> : empty}
          </span>}

          {/* Tags row */}
          {shown.tags && <div className="tr-tags">
            {task.tags.length === 0 ? empty : (
              task.tags.map((tag) => (
                <span
                  key={tag.id}
                  className="pill"
                  style={{
                    color: tag.color,
                    background: `${tag.color}15`,
                    borderColor: `${tag.color}30`,
                  }}
                >
                  <span className="truncate max-w-[60px]">{tag.name}</span>
                </span>
              ))
            )}
          </div>}

          {/* Priority + star */}
          {(shown.priority || shown.important) && <div className="tr-right">
            {shown.priority && <DropdownMenu>
              <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                <button className={cn('tr-flag', task.priority === 'none' && 'is-unset')} style={{ color: priColorVar }} title={`priority: ${task.priority}`}>
                  <Flag className="h-3 w-3" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                <DropdownMenuItem
                  onClick={() => updateTask.mutate({ id: task.id, data: { priority: 'high' } })}
                >
                  <Flag className="h-4 w-4 mr-2 text-red-500" /> High Priority
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => updateTask.mutate({ id: task.id, data: { priority: 'medium' } })}
                >
                  <Flag className="h-4 w-4 mr-2 text-amber-500" /> Medium Priority
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => updateTask.mutate({ id: task.id, data: { priority: 'low' } })}
                >
                  <Flag className="h-4 w-4 mr-2 text-blue-500" /> Low Priority
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => updateTask.mutate({ id: task.id, data: { priority: 'none' } })}
                >
                  <Flag className="h-4 w-4 mr-2 text-muted-foreground" /> No Priority
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
            {shown.important && <button
              onClick={handleStarClick}
              className={cn('tr-star', task.isImportant && 'is-on')}
              aria-label={task.isImportant ? 'Remove from important' : 'Mark important'}
            >
              <Star className="h-3 w-3" />
            </button>}
          </div>}
        </div>
      </TaskContextMenu>

      {NestedSubtasks}
  </>
  );
}
