'use client';

/**
 * ⌘K command palette.
 *
 * Surfaces:
 *   - View switchers (Today, Important, Planned, Reminders, All, Completed)
 *   - "New task" action
 *   - "Toggle complete on selected" action
 *   - Jump-to-task search (matches task titles, notes and tags case-insensitively)
 *
 * Shortcut chips are shown in the monospace pill style.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Plus,
  Check,
  Sun,
  Star,
  Calendar,
  List,
  Bell,
  CheckCircle,
  ArrowRight,
  Archive,
} from 'lucide-react';
import { useUIStore, SMART_VIEWS } from '@/stores/uiStore';
import { useTasksQuery, useToggleTaskComplete } from '@/hooks/useTasks';
import { matchesSearch } from '@/lib/search';
import type { TaskView } from '@/types';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onFocusNewTask?: () => void;
}

type PaletteItem = {
  id: string;
  kind: 'action' | 'nav' | 'task';
  icon: React.ReactNode;
  label: string;
  hint?: string;
  taskId?: string;
  /** Task rows: also searched, not shown. */
  notes?: unknown;
  tagNames?: string[];
  run: () => void;
};

const VIEW_ICONS: Partial<Record<TaskView, React.ReactNode>> = {
  today: <Sun className="h-3.5 w-3.5" />,
  important: <Star className="h-3.5 w-3.5" />,
  planned: <Calendar className="h-3.5 w-3.5" />,
  reminders: <Bell className="h-3.5 w-3.5" />,
  all: <List className="h-3.5 w-3.5" />,
  completed: <CheckCircle className="h-3.5 w-3.5" />,
  archived: <Archive className="h-3.5 w-3.5" />,
};

export function CommandPalette({
  open,
  onClose,
  onFocusNewTask,
}: CommandPaletteProps) {
  const { setCurrentView, editContext, selectParentTask } = useUIStore();
  const toggleComplete = useToggleTaskComplete();

  const { data: tasksData } = useTasksQuery({
    isArchived: false,
    includeSubtasks: true,
  });

  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset state on open/close and autofocus.
  useEffect(() => {
    if (open) {
      setQ('');
      setCursor(0);
      const t = setTimeout(() => inputRef.current?.focus(), 10);
      return () => clearTimeout(t);
    }
  }, [open]);

  // Assemble items
  const items = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: 'new-task',
        kind: 'action',
        icon: <Plus className="h-3.5 w-3.5" />,
        label: 'New task',
        hint: 'N',
        run: () => {
          onFocusNewTask?.();
        },
      },
    ];

    if (editContext?.taskId) {
      const id = editContext.taskId;
      actions.push({
        id: 'toggle-complete',
        kind: 'action',
        icon: <Check className="h-3.5 w-3.5" />,
        label: 'Toggle complete on selected',
        hint: 'SPACE',
        run: () => toggleComplete.mutate(id),
      });
    }

    const navs: PaletteItem[] = SMART_VIEWS.map((v) => ({
      id: `view-${v.id}`,
      kind: 'nav' as const,
      icon: VIEW_ICONS[v.id] ?? <List className="h-3.5 w-3.5" />,
      label: `Go to ${v.label}`,
      run: () => setCurrentView(v.id),
    }));

    const taskRows: PaletteItem[] = (tasksData?.tasks ?? [])
      .filter((t) => !t.isCompleted)
      .map((t) => ({
        id: `task-${t.id}`,
        kind: 'task' as const,
        icon: <ArrowRight className="h-3.5 w-3.5" />,
        label: t.title,
        notes: t.notes,
        tagNames: t.tags?.map((g) => g.name) ?? [],
        hint: `#${t.id.slice(0, 6)}`,
        taskId: t.id,
        run: () => selectParentTask(t.id),
      }));

    return [...actions, ...navs, ...taskRows];
  }, [
    tasksData?.tasks,
    editContext?.taskId,
    onFocusNewTask,
    setCurrentView,
    selectParentTask,
    toggleComplete,
  ]);

  const filtered = useMemo(() => {
    // Every open task is searchable; only the first 30 matches are listed.
    let tasksListed = 0;
    return items.filter((i) => {
      if (q.trim() && !matchesSearch({ title: i.label, notes: i.notes }, i.tagNames ?? [], q)) return false;
      return i.kind !== 'task' || ++tasksListed <= 30;
    });
  }, [items, q]);

  useEffect(() => {
    if (cursor >= filtered.length) setCursor(0);
  }, [filtered.length, cursor]);

  if (!open) return null;

  const groups = {
    action: filtered.filter((c) => c.kind === 'action'),
    nav: filtered.filter((c) => c.kind === 'nav'),
    task: filtered.filter((c) => c.kind === 'task'),
  };

  const handleRun = (item: PaletteItem) => {
    item.run();
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, filtered.length - 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const item = filtered[cursor];
      if (item) handleRun(item);
    }
  };

  let runningIdx = 0;
  const activeId = filtered[cursor]?.id;

  const renderItem = (item: PaletteItem) => {
    const idx = runningIdx++;
    const isActive = item.id === activeId;
    return (
      <button
        key={item.id}
        type="button"
        className="cp-item"
        data-active={isActive ? 'true' : 'false'}
        onMouseEnter={() => setCursor(idx)}
        onClick={() => handleRun(item)}
      >
        {item.icon}
        <span className="cp-label">{item.label}</span>
        {item.kind === 'task' && item.hint && (
          <span className="cp-task-id">{item.hint}</span>
        )}
        {item.kind !== 'task' && item.hint && (
          <span className="kbd-chip">{item.hint}</span>
        )}
      </button>
    );
  };

  return (
    <div
      className="cp-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={onClose}
    >
      <div
        className="cp-card"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="cp-head">
          <Search className="h-3.5 w-3.5 text-muted-foreground" />
          <input
            ref={inputRef}
            className="cp-input"
            placeholder="type a command or search…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <span className="kbd-chip">esc</span>
        </div>
        <div className="cp-body scrollbar-thin">
          {groups.action.length > 0 && (
            <div className="cp-group">
              <div className="cp-group-label">ACTIONS</div>
              {groups.action.map(renderItem)}
            </div>
          )}
          {groups.nav.length > 0 && (
            <div className="cp-group">
              <div className="cp-group-label">NAVIGATE</div>
              {groups.nav.map(renderItem)}
            </div>
          )}
          {groups.task.length > 0 && (
            <div className="cp-group">
              <div className="cp-group-label">TASKS</div>
              {groups.task.map(renderItem)}
            </div>
          )}
          {filtered.length === 0 && (
            <div className="px-4 py-6 text-center text-[12px] text-muted-foreground">
              No matches.
            </div>
          )}
        </div>
        <div className="cp-foot">
          <span><span className="kbd-chip">↑</span><span className="kbd-chip">↓</span> navigate</span>
          <span><span className="kbd-chip">↵</span> open</span>
          <span><span className="kbd-chip">esc</span> close</span>
        </div>
      </div>
    </div>
  );
}
