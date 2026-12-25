'use client';

import { Timer } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { TaskListHeader } from './TaskListHeader';
import { useLayoutStore } from '@/stores/layoutStore';
import { cn } from '@/lib/utils';

interface TaskDateGroupProps {
  label: string;
  count: number;
  totalDuration?: number; // Total duration in minutes
  isCollapsed: boolean;
  isOverdue?: boolean;
  isFirst?: boolean;
  /** The only group of an ungrouped list: its name says nothing the page title does not. */
  isWholeList?: boolean;
  children: React.ReactNode;
}

// Helper to format duration
function formatDuration(minutes: number): string {
  if (minutes === 0) return '';

  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;

  if (hours > 0 && mins > 0) {
    return `${hours}h ${mins}m`;
  } else if (hours > 0) {
    return `${hours}h`;
  } else {
    return `${mins}m`;
  }
}

export function TaskDateGroup({
  label,
  count,
  totalDuration,
  isCollapsed,
  isOverdue,
  isFirst,
  isWholeList,
  children,
}: TaskDateGroupProps) {
  const { toggleGroup } = useUIStore();
  const showCounts = useLayoutStore((s) => s.layout.above.counts);
  // A folded list keeps its heading: it is the only way to unfold it.
  const showHeading = showCounts || !isWholeList || isCollapsed;
  // Hide duration on the "Completed" bucket per design iteration.
  const hideDuration = /complet/i.test(label);
  const durationText =
    !hideDuration && totalDuration && totalDuration > 0
      ? formatDuration(totalDuration)
      : '';

  return (
    <div>
      {/* Inline section header — no background, no bar. Clickable for collapse. */}
      {showHeading && <div
        className="section-head cursor-pointer select-none"
        onClick={() => toggleGroup(label)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleGroup(label);
          }
        }}
      >
        <h3
          className={cn(isOverdue && 'text-[color:var(--pri-high)]')}
          style={isOverdue ? { color: 'var(--pri-high)' } : undefined}
        >
          {label}
        </h3>
        {showCounts && <span className="section-head-count">{count}</span>}
        {showCounts && durationText && (
          <span className="section-head-time" title={`${durationText} to complete`}>
            <Timer className="h-2.5 w-2.5" /> {durationText}
          </span>
        )}
        <span className="section-head-line" />
      </div>}

      {/* Group content — task-list class provides card treatment around rows */}
      {!isCollapsed && (
        <div className="task-list">
          {isFirst && <TaskListHeader />}
          {children}
        </div>
      )}
    </div>
  );
}
