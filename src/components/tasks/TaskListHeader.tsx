'use client';

import { useUIStore } from '@/stores/uiStore';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useTaskColumns } from './TaskColumns';

/**
 * Column header row, prototype `.task-row.task-head`: TASK / LIST / DUE / TIME / DUR / R / ↻ /
 * DIFF / TAGS / ⚑★, less any column that is off in Settings > Layout. A phone row is a card
 * without columns (TaskItem), so there is nothing to head there.
 */
export function TaskListHeader() {
  const { isMultiSelectMode } = useUIStore();
  const isMobile = useMediaQuery('(max-width: 768px)');
  const { shown, plain, template, multiSelectTemplate } = useTaskColumns();
  if (plain || isMobile) return null;

  return (
    <div
      className="items-center gap-2 task-row task-head"
      style={{ gridTemplateColumns: isMultiSelectMode ? multiSelectTemplate : template }}
    >
      {/* Leading placeholders to align with data rows */}
      <div />
      {isMultiSelectMode && <div />}
      <div />
      <div className="th-label truncate">TASK</div>
      {shown.list && <div className="th-label truncate">LIST</div>}
      {shown.due && <div className="th-label truncate">DUE</div>}
      {shown.time && <div className="th-label truncate">TIME</div>}
      {shown.duration && <div className="th-label truncate">DUR</div>}
      {shown.reminder && <div className="th-label th-center">R</div>}
      {shown.repeat && <div className="th-label th-center">↻</div>}
      {shown.difficulty && <div className="th-label th-center">DIFF</div>}
      {shown.tags && <div className="th-label truncate">TAGS</div>}
      {(shown.priority || shown.important) && (
        <div className="th-label th-right">{shown.priority && '⚑'}{shown.important && '★'}</div>
      )}
    </div>
  );
}
