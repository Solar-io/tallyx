'use client';

import { useMemo } from 'react';
import { addDays, format } from 'date-fns';
import { ViewHeader } from '@/components/layout/ViewHeader';
import { ListToolbar } from '@/components/tasks/ListToolbar';
import { TaskColumns } from '@/components/tasks/TaskColumns';
import { TaskDateGroup } from '@/components/tasks/TaskDateGroup';
import { TaskItem } from '@/components/tasks/TaskItem';
import type { TaskWithRelations } from '@/types';

/** Example rows: between them, every column has something in it. */
function sampleTasks(now: Date): TaskWithRelations[] {
  const day = (n: number) => format(addDays(now, n), 'yyyy-MM-dd');
  const list = (name: string, color: string) => ({ id: `preview-${name}`, name, color });
  const task = (id: string, title: string, fields: Record<string, unknown>) => ({
    id: `preview-${id}`, title, notes: null, categoryId: null, category: null, tags: [], attachments: [],
    dueDate: null, dueTime: null, duration: null, reminderAt: null, recurrence: null, difficulty: null,
    priority: 'none', isImportant: false, isCompleted: false, isArchived: false, parentTaskId: null,
    ...fields,
  }) as unknown as TaskWithRelations;
  return [
    task('dentist', 'Call the dentist', {
      category: list('Home', '#2f855a'), dueDate: day(0), dueTime: '15:00', duration: 15, reminderAt: now.toISOString(),
      tags: [{ id: 'preview-phone', name: 'phone', color: '#0e7490' }],
    }),
    task('tax', 'Send estimated tax payment', {
      category: list('Money', '#b7791f'), dueDate: day(1), priority: 'high', isImportant: true, difficulty: 'medium',
    }),
    task('plants', 'Water the plants', {
      category: list('Home', '#2f855a'), dueDate: day(3), recurrence: { pattern: 'weekly', interval: 1 },
    }),
  ];
}

/** The real list, with example tasks: what is picked below is exactly what the app will show. */
export function LayoutPreview() {
  const now = useMemo(() => new Date(), []);
  const tasks = useMemo(() => sampleTasks(now), [now]);

  return (
    <div inert aria-hidden className="overflow-hidden rounded-xl border border-border bg-background" data-testid="layout-preview">
      <ViewHeader breadcrumb="views" title="My Day" day={now} counts="3 open · 0 done" onNewTask={() => {}} />
      <ListToolbar visibleTaskIds={tasks.map((t) => t.id)} total={tasks.length} onSelectAll={() => {}} stats={{ open: 3, important: 1, overdue: 0 }} />
      <TaskColumns className="mx-4 my-4 md:mx-8">
        <TaskDateGroup label="All tasks" count={3} totalDuration={15} isCollapsed={false} isFirst isWholeList>
          {tasks.map((task) => <TaskItem key={task.id} task={task} />)}
        </TaskDateGroup>
      </TaskColumns>
    </div>
  );
}
