'use client';

import { useLayoutStore } from '@/stores/layoutStore';
import { TaskControls } from './TaskControls';

interface ListToolbarProps {
  visibleTaskIds: string[];
  /** Every task in the list, drawn or not. */
  total: number;
  onSelectAll: () => void;
  stats: { open: number; important: number; overdue: number };
}

/** The row between the title and the add box. Gone when Settings > Layout has all of it off. */
export function ListToolbar({ visibleTaskIds, total, onSelectAll, stats }: ListToolbarProps) {
  const above = useLayoutStore((s) => s.layout.above);
  const hasControls = above.selectAll || above.sort || above.filter || above.group;
  if (!hasControls && !above.counts) return null;

  return (
    <div
      // Counts only show on a wide window, so without controls the row waits for one too.
      className={`flex-shrink-0 ${hasControls ? 'flex' : 'hidden lg:flex'} flex-wrap items-center gap-2 px-4 md:px-8 py-2 border-b border-[color-mix(in_oklch,var(--border)_55%,transparent)]`}
    >
      {hasControls && <TaskControls visibleTaskIds={visibleTaskIds} total={total} onSelectAll={onSelectAll} />}
      {above.counts && (
        <div
          className="ml-auto hidden lg:block text-[11px] text-muted-foreground"
          style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
        >
          open <strong className="text-foreground font-semibold">{stats.open}</strong>
          <span className="mx-1.5 opacity-50">·</span>
          important <strong className="text-foreground font-semibold">{stats.important}</strong>
          <span className="mx-1.5 opacity-50">·</span>
          overdue <strong className="text-foreground font-semibold">{stats.overdue}</strong>
        </div>
      )}
    </div>
  );
}
