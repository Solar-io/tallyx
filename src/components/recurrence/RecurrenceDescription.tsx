import { Repeat } from 'lucide-react';
import { describeRecurrence } from '@/lib/recurrence';
import type { RecurrencePattern } from '@/types';
import { cn } from '@/lib/utils';

interface RecurrenceDescriptionProps {
  pattern: RecurrencePattern;
  className?: string;
  showIcon?: boolean;
}

export function RecurrenceDescription({ pattern, className, showIcon = true }: RecurrenceDescriptionProps) {
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs', className)}>
      {showIcon && <Repeat className="h-3 w-3" />}
      {describeRecurrence(pattern)}
    </span>
  );
}
