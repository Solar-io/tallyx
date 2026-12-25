'use client';

import Link from 'next/link';
import { LayoutList, Plus } from 'lucide-react';
import { format } from 'date-fns';
import { Button } from '@/components/ui/button';
import { matchPreset } from '@/lib/layout';
import { useLayoutStore } from '@/stores/layoutStore';

interface ViewHeaderProps {
  /** Where this is in the sidebar: "views" or "lists". */
  breadcrumb: string;
  title: string;
  /** "9 open · 1 done". */
  counts: string;
  /** My Day also says which day it is. */
  day?: Date;
  /** Absent where a task cannot be added (Archived). */
  onNewTask?: () => void;
}

/** The top of the task list: its name, and whatever else Settings > Layout keeps around it. */
export function ViewHeader({ breadcrumb, title, counts, day, onNewTask }: ViewHeaderProps) {
  const layout = useLayoutStore((s) => s.layout);
  const { above } = layout;
  const isFull = matchPreset(layout) === 'full';

  return (
    <header className={`flex-shrink-0 py-4 ${above.headings ? 'px-8 items-end' : 'px-4 md:px-8 items-center'} flex justify-between gap-4 border-b border-[color-mix(in_oklch,var(--border)_55%,transparent)]`}>
      <div className="flex flex-col gap-0.5 min-w-0">
        {above.breadcrumb && (
          <div
            className="text-[10.5px] uppercase tracking-[0.05em] text-muted-foreground"
            style={{ fontFamily: 'var(--font-mono)' }}
          >
            <span className="text-primary">{breadcrumb}</span>
            <span className="mx-1.5 opacity-50">/</span>
            <span>{title.toLowerCase()}</span>
          </div>
        )}
        <h2
          className="text-[22px] font-semibold text-foreground truncate"
          style={{ fontFamily: 'var(--font-inter)', letterSpacing: '-0.02em' }}
        >
          {title}
        </h2>
        {above.counts ? (
          <div className="text-[11px] text-muted-foreground" style={{ fontFamily: 'var(--font-mono)' }}>
            {day && `${format(day, 'EEEE')} · ${format(day, 'MMM d')} · `}
            {counts}
          </div>
        ) : (
          day && <div className="text-[13px] text-muted-foreground">{format(day, 'EEEE, MMM d')}</div>
        )}
      </div>

      <div className="flex items-center gap-2 flex-shrink-0">
        {/* With things switched off, the way to switch them back on stays in reach. */}
        {!isFull && (
          <Link
            href="/settings/layout"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <LayoutList className="h-3.5 w-3.5" aria-hidden /> Layout
          </Link>
        )}
        {onNewTask && above.newTask && (
          <Button className="h-8 px-3 ce-btn-primary" onClick={onNewTask} title="Add task (n)">
            <Plus className="h-3 w-3 mr-1.5" /> new task
          </Button>
        )}
      </div>
    </header>
  );
}
