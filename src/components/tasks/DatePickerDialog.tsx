'use client';

import { useState } from 'react';
import { format } from 'date-fns';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Calendar } from '@/components/ui/calendar';
import { Button } from '@/components/ui/button';

interface DatePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (date: Date) => void;
  currentDate?: Date;
}

export function DatePickerDialog({
  open,
  onOpenChange,
  onSelect,
  currentDate,
}: DatePickerDialogProps) {
  const [selectedDate, setSelectedDate] = useState<Date | undefined>(currentDate);

  const handleSave = () => {
    if (selectedDate) {
      onSelect(selectedDate);
      onOpenChange(false);
    }
  };

  const handleCancel = () => {
    setSelectedDate(currentDate);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Pick a date</DialogTitle>
        </DialogHeader>
        <div className="flex items-center justify-center py-4">
          <Calendar
            mode="single"
            selected={selectedDate}
            onSelect={setSelectedDate}
            initialFocus
          />
        </div>
        <DialogFooter className="flex flex-row justify-between sm:justify-between gap-2">
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={handleCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleSave}
              disabled={!selectedDate}
            >
              Confirm
            </Button>
          </div>
          {selectedDate && (
            <div className="text-sm text-muted-foreground">
              {format(selectedDate, 'PPP')}
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
