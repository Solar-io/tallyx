'use client';

import { useState } from 'react';
import { Calendar, Check, Flag, Trash2 } from 'lucide-react';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel,
  ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent,
  ContextMenuSubTrigger, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { useBulkTaskAction } from '@/hooks/useBulkTasks';
import { useUIStore } from '@/stores/uiStore';
import { BulkDueDateMenuItems, BulkDueDatePicker } from './BulkDueDateMenuItems';
import type { Priority } from '@/types';

interface BulkTaskContextMenuProps {
  taskIds: string[];
  children: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
}

export function BulkTaskContextMenu({ taskIds, children, onOpenChange }: BulkTaskContextMenuProps) {
  const bulk = useBulkTaskAction();
  const clearSelection = useUIStore((s) => s.clearTaskSelection);
  const [pickingDate, setPickingDate] = useState(false);
  const runAction = (action: 'complete' | 'delete' | 'setPriority' | 'setDueDate', payload?: Record<string, unknown>) => {
    bulk.mutate({ taskIds, action, payload }, { onSuccess: () => {
      setPickingDate(false);
      clearSelection();
    } });
  };

  return (
    <>
    <ContextMenu onOpenChange={onOpenChange}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-56" onCloseAutoFocus={(event) => {
        if (pickingDate) event.preventDefault();
      }}>
        <ContextMenuLabel>{taskIds.length} tasks selected</ContextMenuLabel>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={bulk.isPending} onSelect={() => runAction('complete')}>
          <Check className="mr-2 h-4 w-4" />Complete
        </ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={bulk.isPending}>
            <Calendar className="mr-2 h-4 w-4" />Due Date
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <BulkDueDateMenuItems surface="context" disabled={bulk.isPending}
              onPickDate={() => setPickingDate(true)}
              onChange={(dueDate) => runAction('setDueDate', { dueDate })} />
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={bulk.isPending}>
            <Flag className="mr-2 h-4 w-4" />Priority
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {(['high', 'medium', 'low', 'none'] as Priority[]).map((priority) => (
              <ContextMenuItem key={priority} disabled={bulk.isPending}
                onSelect={() => runAction('setPriority', { priority })}>
                {priority[0].toUpperCase() + priority.slice(1)}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={bulk.isPending} className="text-destructive" onSelect={() => runAction('delete')}>
          <Trash2 className="mr-2 h-4 w-4" />Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
    <BulkDueDatePicker open={pickingDate} onOpenChange={setPickingDate} disabled={bulk.isPending}
      onChange={(dueDate) => runAction('setDueDate', { dueDate })} />
    </>
  );
}
