'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fitColumns, gridTemplate, mergesTime } from '@/lib/taskGridColumns';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';
import { cn } from '@/lib/utils';

/** How wide the list around a row is, in px; null where that is not measured. */
const ListWidth = createContext<number | null>(null);

/** Wraps a task list with the classes globals.css draws a layout from, and measures it. */
export function TaskColumns({ className, children }: { className?: string; children: ReactNode }) {
  const plain = useLayoutStore((s) => !s.layout.above.headings);
  const roomy = useLayoutStore((s) => s.layout.rows === 'roomy');
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setWidth(element.clientWidth || null);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className={cn('task-columns', plain && 'is-plain', roomy && 'is-roomy', className)}>
      <ListWidth.Provider value={width}>{children}</ListWidth.Provider>
    </div>
  );
}

/** What to draw in a task row and in the heading row (Settings > Layout, and the room there is). */
export function useTaskColumns() {
  const layout = useLayoutStore((s) => s.layout);
  const multiSelect = useUIStore((s) => s.isMultiSelectMode);
  const width = useContext(ListWidth);
  return useMemo(() => {
    const plain = !layout.above.headings;
    const columns = width === null ? layout.columns : fitColumns(layout.columns, width, { plain, multiSelect });
    return {
      shown: columns,
      /** No heading row, so rows read as a list: no dashes for empty fields, dates in words. */
      plain,
      /** The due cell also carries the time. */
      dueWithTime: mergesTime(columns, plain),
      /** Clicking a row only highlights it, so each row has a button that opens the task. */
      openButton: layout.details === 'hidden',
      template: gridTemplate(columns, { plain }),
      multiSelectTemplate: gridTemplate(columns, { plain, multiSelect: true }),
    };
  }, [layout, width, multiSelect]);
}
