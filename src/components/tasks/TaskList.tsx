'use client';

import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';
import { NO_FILTER } from '@/lib/listFilter';
import type { TaskListData } from '@/hooks/useTaskListData';
import { TaskColumns } from './TaskColumns';
import { TaskDateGroup } from './TaskDateGroup';
import { TaskItem } from './TaskItem';
import { ShowMoreTasks } from './ShowMoreTasks';
import { EmptyState } from './EmptyState';
import { Skeleton } from '@/components/ui/skeleton';

export function TaskList({ list }: { list: TaskListData }) {
  const collapsedGroups = useUIStore((state) => state.collapsedGroups);
  const headings = useLayoutStore((state) => state.layout.above.headings);
  const { data, isLoading, error, groupedTasks, visibleTasks, filteredToNothing } = list;

  if (isLoading) {
    return (
      <div className="p-4 space-y-4">
        {[...Array(5)].map((_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-6 w-24" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ))}
      </div>
    );
  }

  // Show empty state when no tasks exist (check before error to handle empty views correctly)
  if (!data?.tasks?.length) {
    // Only show error if we truly have no data at all (not just empty results)
    if (error && !data) {
      return (
        <div className="p-8 text-center">
          <p className="text-destructive font-medium">Failed to load tasks</p>
          <p className="text-sm text-muted-foreground mt-1">
            Please check your connection and try again
          </p>
        </div>
      );
    }
    return <EmptyState />;
  }

  if (filteredToNothing) {
    return (
      <div className="py-10 text-center text-sm text-muted-foreground">
        No tasks here match the filter.{' '}
        <button
          type="button"
          className="rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => useUIStore.getState().setListFilter(NO_FILTER)}
        >
          Clear filter
        </button>
        <ShowMoreTasks list={list} />
      </div>
    );
  }

  // Without column headings the list reads top to bottom, so it leaves out groups with nothing in them.
  const filled = groupedTasks.filter((group) => group.tasks.length > 0);
  const groups = headings || filled.length === 0 ? groupedTasks : filled;

  return (
    <TaskColumns>
      {/* Active task groups */}
      <div className="space-y-5">
        {groups.map((group, idx) => (
          <TaskDateGroup
            key={group.label}
            label={group.label}
            count={group.tasks.length}
            totalDuration={group.totalDuration}
            isCollapsed={collapsedGroups.has(group.label)}
            isOverdue={group.isOverdue}
            isFirst={idx === 0}
            isWholeList={group.isWholeList}
          >
            {group.tasks.length === 0 ? (
              <div className="px-4 py-3 text-xs text-muted-foreground/60 italic">
                No tasks
              </div>
            ) : (
              group.tasks.map((task) => (
                <TaskItem key={task.id} task={task} tasks={visibleTasks} />
              ))
            )}
          </TaskDateGroup>
        ))}
      </div>
      <ShowMoreTasks list={list} />
    </TaskColumns>
  );
}
