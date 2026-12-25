'use client';

import { useState, useEffect } from 'react';
import { Repeat, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { parseLocalDate } from '@/lib/utils';
import { Calendar } from '@/components/ui/calendar';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { describeRecurrence } from '@/lib/recurrence';
import type { RecurrencePattern } from '@/types';
import { format } from 'date-fns';

interface RecurrencePickerProps {
  value: RecurrencePattern | null;
  onChange: (value: RecurrencePattern | null) => void;
  disabled?: boolean;
}

const WEEKDAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export function RecurrencePicker({ value, onChange, disabled }: RecurrencePickerProps) {
  const [open, setOpen] = useState(false);
  const [pattern, setPattern] = useState<RecurrencePattern['pattern']>(value?.pattern || 'daily');
  const [interval, setInterval] = useState(value?.interval || 1);
  const [weekDays, setWeekDays] = useState<number[]>(value?.weekDays || []);
  const [monthDay, setMonthDay] = useState<number | 'last' | undefined>(value?.monthDay);
  const [endDate, setEndDate] = useState<Date | undefined>(
    value?.endDate ? parseLocalDate(value.endDate) : undefined
  );
  const [baseOnCompletion, setBaseOnCompletion] = useState(value?.baseOnCompletion || false);

  // Reset local state when value changes
  useEffect(() => {
    if (value) {
      setPattern(value.pattern);
      setInterval(value.interval);
      setWeekDays(value.weekDays || []);
      setMonthDay(value.monthDay);
      setEndDate(value.endDate ? parseLocalDate(value.endDate) : undefined);
      setBaseOnCompletion(value.baseOnCompletion || false);
    }
  }, [value]);

  const handleSave = () => {
    const newPattern: RecurrencePattern = {
      pattern,
      interval,
      ...(pattern === 'weekly' && weekDays.length > 0 && { weekDays }),
      ...(pattern === 'monthly' && monthDay && { monthDay }),
      ...(endDate && { endDate: format(endDate, 'yyyy-MM-dd') }),
      ...(baseOnCompletion && { baseOnCompletion }),
    };
    onChange(newPattern);
    setOpen(false);
  };

  const handleClear = () => {
    onChange(null);
    setOpen(false);
  };

  return (
    <div className="space-y-1.5">
      <Label className="text-[10px] uppercase tracking-wider text-muted-foreground flex items-center gap-2">
        <Repeat className="h-3.5 w-3.5" />
        Recurrence
      </Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            className="w-full justify-start text-left font-normal text-xs"
            disabled={disabled}
          >
            <Repeat className="mr-2 h-3.5 w-3.5" />
            {value ? describeRecurrence(value) : 'Does not repeat'}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-4" align="start">
          <div className="space-y-4">
            {/* Pattern Selection */}
            <div className="space-y-2">
              <Label>Repeat</Label>
              <Select value={pattern} onValueChange={(v) => setPattern(v as RecurrencePattern['pattern'])}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="weekly">Weekly</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="yearly">Yearly</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Interval */}
            <div className="space-y-2">
              <Label>Every</Label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  max={99}
                  value={interval}
                  onChange={(e) => setInterval(Math.max(1, parseInt(e.target.value) || 1))}
                  className="w-20"
                />
                <span className="text-sm text-muted-foreground">
                  {pattern === 'daily' && (interval === 1 ? 'day' : 'days')}
                  {pattern === 'weekly' && (interval === 1 ? 'week' : 'weeks')}
                  {pattern === 'monthly' && (interval === 1 ? 'month' : 'months')}
                  {pattern === 'yearly' && (interval === 1 ? 'year' : 'years')}
                </span>
              </div>
            </div>

            {/* Weekly: Day Selection */}
            {pattern === 'weekly' && (
              <div className="space-y-2">
                <Label>On days</Label>
                <ToggleGroup type="multiple" value={weekDays.map(String)} onValueChange={(vals) => setWeekDays(vals.map(Number))}>
                  {WEEKDAY_LABELS.map((label, i) => (
                    <ToggleGroupItem
                      key={i}
                      value={String(i)}
                      aria-label={['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i]}
                      className="w-8 h-8 text-xs"
                    >
                      {label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            )}

            {/* Monthly: Day of Month */}
            {pattern === 'monthly' && (
              <div className="space-y-2">
                <Label>On day</Label>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={1}
                    max={31}
                    value={monthDay === 'last' ? '' : monthDay || ''}
                    onChange={(e) => {
                      const val = parseInt(e.target.value);
                      setMonthDay(val >= 1 && val <= 31 ? val : undefined);
                    }}
                    placeholder="Day"
                    className="w-20"
                    disabled={monthDay === 'last'}
                  />
                  <span className="text-sm text-muted-foreground">or</span>
                  <Button
                    variant={monthDay === 'last' ? 'secondary' : 'outline'}
                    size="sm"
                    onClick={() => setMonthDay(monthDay === 'last' ? undefined : 'last')}
                  >
                    Last day
                  </Button>
                </div>
              </div>
            )}

            {/* End Date */}
            <div className="space-y-2">
              <Label>Ends</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    {endDate ? format(endDate, 'PPP') : 'Never'}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0">
                  <Calendar
                    mode="single"
                    selected={endDate}
                    onSelect={setEndDate}
                    initialFocus
                  />
                  {endDate && (
                    <div className="p-2 border-t">
                      <Button variant="ghost" size="sm" onClick={() => setEndDate(undefined)}>
                        Clear end date
                      </Button>
                    </div>
                  )}
                </PopoverContent>
              </Popover>
            </div>

            {/* Base on Completion */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label>Base on completion</Label>
                <p className="text-xs text-muted-foreground">
                  Next date from when you complete
                </p>
              </div>
              <Switch
                checked={baseOnCompletion}
                onCheckedChange={setBaseOnCompletion}
              />
            </div>

            {/* Actions */}
            <div className="flex justify-between pt-2 border-t">
              <Button variant="ghost" size="sm" onClick={handleClear}>
                <X className="h-4 w-4 mr-1" />
                Clear
              </Button>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button size="sm" onClick={handleSave}>
                  Done
                </Button>
              </div>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
