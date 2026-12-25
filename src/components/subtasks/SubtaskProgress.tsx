'use client';

import { CheckCircle2, Circle } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SubtaskProgress } from '@/types';

interface SubtaskProgressProps {
  progress: SubtaskProgress;
  className?: string;
}

export function SubtaskProgress({ progress, className }: SubtaskProgressProps) {
  const { total, completed, percentage } = progress;

  if (total === 0) {
    return null;
  }

  return (
    <div className={cn('flex items-center gap-2 text-xs text-muted-foreground', className)}>
      {/* Icon */}
      {completed === total ? (
        <CheckCircle2 className="h-3.5 w-3.5 text-green-600 dark:text-green-400" />
      ) : (
        <Circle className="h-3.5 w-3.5" />
      )}

      {/* Progress text */}
      <span className={cn(
        completed === total && 'text-green-600 dark:text-green-400 font-medium'
      )}>
        {completed}/{total}
      </span>

      {/* Progress bar */}
      <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden max-w-[60px]">
        <div
          className={cn(
            'h-full transition-all duration-300',
            completed === total
              ? 'bg-green-600 dark:bg-green-400'
              : 'bg-primary'
          )}
          style={{ width: `${percentage}%` }}
        />
      </div>

      {/* Percentage */}
      <span className="tabular-nums">
        {Math.round(percentage)}%
      </span>
    </div>
  );
}
