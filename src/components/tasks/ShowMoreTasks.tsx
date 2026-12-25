import type { TaskListData } from '@/hooks/useTaskListData';
import { LIST_PAGE } from '@/lib/listLimit';
import { useUIStore } from '@/stores/uiStore';

/** Says how many tasks a long list has left out, and loads the next batch. */
export function ShowMoreTasks({ list }: { list: TaskListData }) {
  const more = useUIStore((state) => state.showMoreTasks);
  const hidden = (list.data?.pagination.total ?? 0) - (list.data?.tasks.length ?? 0);
  if (hidden <= 0) return null;
  return (
    <p className="py-4 text-center text-sm text-muted-foreground">
      {hidden.toLocaleString('en-US')} more {hidden === 1 ? 'task' : 'tasks'} not shown.{' '}
      <button
        type="button"
        className="rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        onClick={more}
      >
        Show {Math.min(hidden, LIST_PAGE).toLocaleString('en-US')} more
      </button>
    </p>
  );
}
