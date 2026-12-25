'use client';

import { useState, useMemo } from 'react';
import { format, addMinutes, addHours, addDays, setHours, setMinutes, startOfDay } from 'date-fns';
import { Calendar } from '@/components/ui/calendar';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Bell, Clock } from 'lucide-react';

interface ReminderPickerProps {
  value: Date | null;
  onChange: (date: Date | null) => void;
  disabled?: boolean;
}

const QUICK_OPTIONS = [
  { label: 'In 15 minutes', getValue: () => addMinutes(new Date(), 15) },
  { label: 'In 1 hour', getValue: () => addHours(new Date(), 1) },
  { label: 'In 3 hours', getValue: () => addHours(new Date(), 3) },
  { label: 'Tomorrow 9 AM', getValue: () => setHours(setMinutes(addDays(startOfDay(new Date()), 1), 0), 9) },
  { label: 'Tomorrow 6 PM', getValue: () => setHours(setMinutes(addDays(startOfDay(new Date()), 1), 0), 18) },
];

export function ReminderPicker({ value, onChange, disabled }: ReminderPickerProps) {
  const [open, setOpen] = useState(false);
  const [localDate, setLocalDate] = useState<Date | undefined>(value || undefined);
  const [hour, setHour] = useState(value ? value.getHours().toString() : '9');
  const [minute, setMinute] = useState(value ? value.getMinutes().toString().padStart(2, '0') : '00');

  const handleQuickOption = (getValue: () => Date) => {
    const date = getValue();
    onChange(date);
    setOpen(false);
  };

  const handleCustomSave = () => {
    if (!localDate) return;

    const result = new Date(localDate);
    result.setHours(parseInt(hour), parseInt(minute), 0, 0);
    onChange(result);
    setOpen(false);
  };

  const handleClear = () => {
    onChange(null);
    setLocalDate(undefined);
    setOpen(false);
  };

  const displayValue = useMemo(() => {
    if (!value) return 'Set reminder';
    return format(value, 'MMM d, h:mm a');
  }, [value]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="w-full justify-start"
          disabled={disabled}
        >
          <Bell className="mr-2 h-4 w-4" />
          {displayValue}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <div className="p-3 border-b">
          <p className="font-medium text-sm">Quick options</p>
          <div className="grid gap-1 mt-2">
            {QUICK_OPTIONS.map((option) => (
              <Button
                key={option.label}
                variant="ghost"
                size="sm"
                className="justify-start"
                onClick={() => handleQuickOption(option.getValue)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>

        <div className="p-3 border-b">
          <p className="font-medium text-sm mb-2">Custom</p>
          <Calendar
            mode="single"
            selected={localDate}
            onSelect={setLocalDate}
            disabled={(date) => date < new Date()}
          />

          <div className="flex items-center gap-2 mt-3">
            <Clock className="h-4 w-4 text-muted-foreground" />
            <Select value={hour} onValueChange={setHour}>
              <SelectTrigger className="w-20">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: 24 }, (_, i) => (
                  <SelectItem key={i} value={i.toString()}>
                    {i.toString().padStart(2, '0')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span>:</span>
            <Select value={minute} onValueChange={setMinute}>
              <SelectTrigger className="w-20">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {['00', '15', '30', '45'].map((m) => (
                  <SelectItem key={m} value={m}>{m}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex justify-end gap-2 p-3">
          {value && (
            <Button variant="ghost" size="sm" onClick={handleClear}>
              Clear
            </Button>
          )}
          <Button size="sm" onClick={handleCustomSave} disabled={!localDate}>
            Save
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
