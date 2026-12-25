'use client';

import { TaskDndProvider } from '@/components/dnd/TaskDndProvider';
import { ResponsiveLayout } from './ResponsiveLayout';
import { useRecoverNoteDrafts } from '@/hooks/useRecoverNoteDrafts';

export function AppShell() {
  useRecoverNoteDrafts();

  return (
    <TaskDndProvider>
      <ResponsiveLayout />
    </TaskDndProvider>
  );
}
