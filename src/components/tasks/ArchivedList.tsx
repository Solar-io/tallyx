'use client';

import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/tasks/EmptyState';
import { useUpdateTask } from '@/hooks/useTasks';
import { ShowMoreTasks } from '@/components/tasks/ShowMoreTasks';
import type { TaskListData } from '@/hooks/useTaskListData';

/** The Archived view: plain rows, each with the one thing to do with an archived task. */
export function ArchivedList({ list }: { list: TaskListData }) {
  const updateTask = useUpdateTask();

  if (list.isLoading) return <p className="py-4 text-sm text-muted-foreground">Loading...</p>;
  if (list.error) return <p className="py-4 text-sm text-destructive">Failed to load archived tasks</p>;

  // Most recently archived first. `archivedAt` is an ISO string from both backends.
  const tasks = [...list.visibleTasks].sort((a, b) => String(b.archivedAt ?? '').localeCompare(String(a.archivedAt ?? '')));
  if (tasks.length === 0) return <EmptyState />;

  return (
    <>
    <ul className="divide-y divide-[color-mix(in_oklch,var(--border)_55%,transparent)]">
      {tasks.map((task) => (
        <li key={task.id} className="flex items-center gap-3 py-2" data-testid="archived-row">
          <span className="flex-1 min-w-0 truncate text-[13px]">{task.title}</span>
          {task.category && (
            <span className="truncate max-w-[140px] text-xs text-muted-foreground">{task.category.name}</span>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2"
            aria-label={`Restore ${task.title}`}
            onClick={() => updateTask.mutate({ id: task.id, data: { isArchived: false } })}
          >
            <RotateCcw className="h-3 w-3 mr-1.5" /> restore
          </Button>
        </li>
      ))}
    </ul>
    <ShowMoreTasks list={list} />
    </>
  );
}
