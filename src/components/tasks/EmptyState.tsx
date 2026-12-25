'use client';

import Link from 'next/link';
import { ClipboardList, Sun, Star, Calendar, Bell, Archive } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import type { TaskView } from '@/types';

// Icons for each view
const viewIcons: Record<TaskView, React.ComponentType<{ className?: string }>> = {
  today: Sun,
  important: Star,
  planned: Calendar,
  reminders: Bell,
  all: ClipboardList,
  next7days: Calendar,
  overdue: Calendar,
  completed: ClipboardList,
  archived: Archive,
};

// Empty state messages for each view
const emptyMessages: Record<TaskView, { title: string; description: string }> = {
  today: {
    title: 'No tasks for today',
    description: 'Tasks due today will appear here. Add a task to get started!',
  },
  important: {
    title: 'No important tasks',
    description: 'Mark tasks as important by clicking the star icon.',
  },
  planned: {
    title: 'No planned tasks',
    description: 'Tasks with due dates will appear here.',
  },
  reminders: {
    title: 'No reminders set',
    description: 'Tasks with reminders will appear here. Set a reminder in the task details.',
  },
  all: {
    title: 'No tasks yet',
    description: 'Create your first task using the input above.',
  },
  next7days: {
    title: 'Nothing due this week',
    description: 'Tasks due in the next 7 days will appear here.',
  },
  overdue: {
    title: 'No overdue tasks',
    description: 'Great job staying on top of your tasks!',
  },
  completed: {
    title: 'No completed tasks',
    description: 'Completed tasks will appear here.',
  },
  archived: {
    title: 'No archived tasks',
    description: 'Tasks you archive are kept here until you restore them.',
  },
};

export function EmptyState() {
  const { currentView, searchQuery } = useUIStore();
  const Icon = viewIcons[currentView] || ClipboardList;
  const { title, description } = emptyMessages[currentView] || emptyMessages.all;

  const query = searchQuery.trim();
  if (query) {
    return (
      <div className="flex flex-col items-center justify-center h-full py-16 px-8 text-center">
        <h3 className="text-lg font-medium mb-2">No matches</h3>
        <p className="text-sm text-muted-foreground max-w-xs break-words">
          Nothing here matches “{query}” in a title, notes or tag.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center h-full py-16 px-8 text-center">
      <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
        <Icon className="w-8 h-8 text-muted-foreground" />
      </div>
      <h3 className="text-lg font-medium mb-2">{title}</h3>
      <p className="text-sm text-muted-foreground max-w-xs">{description}</p>
      {currentView !== 'archived' && currentView !== 'completed' && (
        <Link href="/settings/import" className="mt-4 text-sm text-muted-foreground underline hover:text-foreground">
          Import from Todoist, TickTick, Microsoft To Do or CSV
        </Link>
      )}
    </div>
  );
}
