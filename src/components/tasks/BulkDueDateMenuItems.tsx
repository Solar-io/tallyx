'use client';

import { addDays, format, nextMonday, startOfDay } from 'date-fns';
import { CalendarDays } from 'lucide-react';
import { Calendar } from '@/components/ui/calendar';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import * as Context from '@/components/ui/context-menu';
import * as Dropdown from '@/components/ui/dropdown-menu';

interface BulkDueDateMenuItemsProps {
  surface: 'context' | 'dropdown';
  onChange: (dueDate: string | null) => void;
  onPickDate: () => void;
  disabled?: boolean;
}

/** Keep the desktop context menu and touch toolbar date options identical. */
export function BulkDueDateMenuItems({ surface, onChange, onPickDate, disabled }: BulkDueDateMenuItemsProps) {
  const Item = surface === 'context' ? Context.ContextMenuItem : Dropdown.DropdownMenuItem;
  const Separator = surface === 'context' ? Context.ContextMenuSeparator : Dropdown.DropdownMenuSeparator;
  const today = startOfDay(new Date());
  const setDate = (date: Date) => onChange(format(date, 'yyyy-MM-dd'));

  return (
    <>
      <Item disabled={disabled} onSelect={() => setDate(today)}>Today</Item>
      <Item disabled={disabled} onSelect={() => setDate(addDays(today, 1))}>Tomorrow</Item>
      <Item disabled={disabled} onSelect={() => setDate(nextMonday(today))}>Next Week</Item>
      <Separator />
      <Item disabled={disabled} onSelect={onPickDate}>
        <CalendarDays className="mr-2 h-4 w-4" />
        Pick a date...
      </Item>
      <Separator />
      <Item disabled={disabled} onSelect={() => onChange(null)}>Remove date</Item>
    </>
  );
}

/** Render outside menu content so closing the menu keeps the picker mounted. */
export function BulkDueDatePicker({ open, onOpenChange, onChange, disabled }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (dueDate: string) => void;
  disabled?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-auto max-w-[calc(100vw-2rem)] overflow-y-auto p-3 sm:max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)]">
        <DialogTitle className="pr-8">Set due date</DialogTitle>
        <DialogDescription className="sr-only">Choose a date for the selected tasks.</DialogDescription>
        <Calendar mode="single" disabled={disabled} initialFocus
          onSelect={(date) => { if (date) onChange(format(date, 'yyyy-MM-dd')); }} />
      </DialogContent>
    </Dialog>
  );
}
