'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  Trash2,
  Archive,
  MoreHorizontal,
  Timer,
  Calendar as CalendarIcon,
  Clock,
  Check,
  Bell,
  Repeat,
  Gauge,
  Flag,
  Star,
  Plus,
} from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import {
  useTaskQuery,
  useUpdateTask,
  useDeleteTask,
  useToggleTaskComplete,
  useToggleTaskImportant,
} from '@/hooks/useTasks';
import { useSubtasksQuery, useSubtaskProgress } from '@/hooks/useSubtasks';
import { AddSubtaskInput } from '@/components/subtasks/AddSubtaskInput';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { TagSelector } from '@/components/tags/TagSelector';
import { RecurrencePicker } from '@/components/recurrence';
import type { Priority, Difficulty, RecurrencePattern } from '@/types';
import { isSubtaskEditContext } from '@/types';
import { format } from 'date-fns';
import { parseLocalDate, cn } from '@/lib/utils';
import { describeRecurrence } from '@/lib/recurrence';
// Notes shape builder + extractor live in one shared module so the server
// validator and this component can never drift (SYNC-001).
import { buildLexicalStateFromText, extractPlainText } from '@/lib/notes';
import { dropNoteDraft, keepNoteDraft } from '@/lib/noteDrafts';

/**
 * An editor's saved text. A change from elsewhere replaces what the editor shows only while nothing
 * unsaved is typed in it; otherwise `lastSavedRef` stays the text that was typed over, and the save
 * keeps the arrived one in a copy of the task.
 */
function useArrivingText(incoming: string, value: string, setValue: (v: string) => void) {
  const lastSavedRef = useRef(incoming);
  const seenRef = useRef(incoming);
  const incomingRef = useRef(incoming);
  incomingRef.current = incoming;

  useEffect(() => {
    if (incoming === seenRef.current || value !== lastSavedRef.current) return;
    seenRef.current = incoming;
    lastSavedRef.current = incoming;
    setValue(incoming);
  }, [incoming, value, setValue]);

  // The prop still holds the old text just after a save: it is not news.
  const markSaved = useCallback((saved: string) => {
    lastSavedRef.current = saved;
    seenRef.current = incomingRef.current;
  }, []);

  return { lastSavedRef, markSaved };
}

// --- Title editor (bare input) --------------------------------------------
function TitleEditor({
  taskId,
  initialTitle,
  updateTask,
  color,
  isCompleted,
  onToggleComplete,
}: {
  taskId: string;
  initialTitle: string;
  updateTask: ReturnType<typeof useUpdateTask>;
  color?: string;
  isCompleted: boolean;
  onToggleComplete: () => void;
}) {
  const boundTaskIdRef = useRef(taskId);
  const [value, setValue] = useState(initialTitle);
  const { lastSavedRef, markSaved } = useArrivingText(initialTitle, value, setValue);

  const { mutateAsync: saveTitle } = updateTask;
  const valueRef = useRef(value);
  valueRef.current = value;

  const save = useCallback(() => {
    const trimmed = valueRef.current.trim();
    if (!trimmed || trimmed === lastSavedRef.current) return;
    const over = { title: lastSavedRef.current.trim() };
    markSaved(trimmed);
    const id = boundTaskIdRef.current;
    saveTitle({ id, data: { title: trimmed }, over })
      .then(() => dropNoteDraft(id, trimmed, 'title'))
      .catch(() => {}); // the draft stays for the next start
  }, [saveTitle, lastSavedRef, markSaved]);

  // Escape closes the panel without a blur (same as the notes editor).
  useEffect(() => save, [save]);

  const border = color || 'var(--primary)';
  const bg = isCompleted ? border : 'transparent';

  return (
    <div className="dp-title-row">
      <button
        className="dp-check"
        onClick={onToggleComplete}
        style={{ borderColor: border, background: bg }}
        aria-label={isCompleted ? 'Mark incomplete' : 'Mark complete'}
      >
        {isCompleted && <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} />}
      </button>
      <input
        className="dp-title"
        data-draft-kept="" // a reload keeps what is typed here (lib/noteDrafts)
        // macOS would capitalise a lower-case title after it was saved.
        autoCapitalize="off"
        autoCorrect="off"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          const typed = e.target.value.trim();
          const saved = lastSavedRef.current.trim();
          if (typed && typed !== saved) keepNoteDraft(boundTaskIdRef.current, typed, saved, 'title');
          else dropNoteDraft(boundTaskIdRef.current, undefined, 'title');
        }}
        onBlur={save}
        onKeyDown={(e) => {
          // Leaving the field saves. Return that only picks an input-method candidate is not ours.
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
        }}
      />
    </div>
  );
}

// --- Notes editor (plain textarea serialized to Lexical) ------------------
function NotesEditor({
  taskId,
  initialNotes,
  updateTask,
}: {
  taskId: string;
  initialNotes: unknown;
  updateTask: ReturnType<typeof useUpdateTask>;
}) {
  const boundTaskIdRef = useRef(taskId);
  const initialText = extractPlainText(initialNotes);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(initialText);
  const { lastSavedRef, markSaved } = useArrivingText(initialText, text, setText);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) textareaRef.current?.focus();
  }, [editing]);

  const { mutateAsync } = updateTask;
  const textRef = useRef(text);
  textRef.current = text;

  const save = useCallback(() => {
    const id = boundTaskIdRef.current;
    const trimmed = textRef.current.replace(/\s+$/, '');
    if (trimmed === lastSavedRef.current) return;
    const over = { notes: lastSavedRef.current };
    markSaved(trimmed);
    mutateAsync({ id, data: { notes: trimmed ? buildLexicalStateFromText(trimmed) : null }, over })
      .then(() => dropNoteDraft(id, trimmed))
      .catch(() => {}); // the draft stays for the next start
  }, [mutateAsync, lastSavedRef, markSaved]);

  // Escape closes the panel without a blur, so leaving the editor any other way saves too.
  useEffect(() => save, [save]);

  if (editing) {
    return (
      <textarea
        ref={textareaRef}
        className="dp-notes-textarea"
        data-draft-kept=""
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          keepNoteDraft(boundTaskIdRef.current, e.target.value.replace(/\s+$/, ''), lastSavedRef.current);
        }}
        onBlur={() => {
          save();
          setEditing(false);
        }}
        placeholder="add notes…"
      />
    );
  }

  return (
    <div
      className="dp-notes"
      onClick={() => setEditing(true)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setEditing(true);
        }
      }}
    >
      {text ? (
        text.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)
      ) : (
        <p className="dp-empty">no notes yet…</p>
      )}
    </div>
  );
}

// --- Field card trigger wrapper -------------------------------------------
function FieldCard({
  label,
  value,
  isEmpty,
  icon,
  children,
}: {
  label: string;
  value: React.ReactNode;
  isEmpty?: boolean;
  icon?: React.ReactNode;
  children?: never;
}) {
  void children;
  return (
    <div className="dp-field" role="group">
      <div className="dp-label">{label}</div>
      <div className={`dp-field-val${isEmpty ? ' is-empty' : ''}`}>
        {icon}
        <span>{value}</span>
      </div>
    </div>
  );
}

// --- Due date card (popover) ----------------------------------------------
function DueDateCard({
  taskId,
  currentDate,
  updateTask,
}: {
  taskId: string;
  currentDate: string | null;
  updateTask: ReturnType<typeof useUpdateTask>;
}) {
  const [open, setOpen] = useState(false);
  const [localDate, setLocalDate] = useState<Date | undefined>(parseLocalDate(currentDate));

  const formatted = currentDate
    ? format(parseLocalDate(currentDate)!, 'EEE, MMM d')
    : '—';

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        if (v) setLocalDate(parseLocalDate(currentDate));
        setOpen(v);
      }}
    >
      <PopoverTrigger asChild>
        <button className="dp-field" type="button">
          <div className="dp-label">DUE DATE</div>
          <div className={`dp-field-val${currentDate ? '' : ' is-empty'}`}>
            <CalendarIcon className="h-3 w-3" />
            <span>{formatted}</span>
          </div>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar mode="single" selected={localDate} onSelect={setLocalDate} initialFocus />
        <div className="flex justify-end gap-2 p-3 border-t">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              updateTask.mutate({ id: taskId, data: { dueDate: null } });
              setLocalDate(undefined);
              setOpen(false);
            }}
          >
            Clear
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              updateTask.mutate({
                id: taskId,
                data: { dueDate: localDate ? format(localDate, 'yyyy-MM-dd') : null },
              });
              setOpen(false);
            }}
          >
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// --- Due time card ---------------------------------------------------------
function DueTimeCard({
  taskId,
  currentTime,
  updateTask,
}: {
  taskId: string;
  currentTime: string | null;
  updateTask: ReturnType<typeof useUpdateTask>;
}) {
  const [open, setOpen] = useState(false);
  const get12h = (t: string | null) => {
    if (!t) return '9';
    const h = parseInt(t.split(':')[0], 10);
    if (h === 0) return '12';
    if (h > 12) return (h - 12).toString();
    return h.toString();
  };
  const getPeriod = (t: string | null): 'AM' | 'PM' => {
    if (!t) return 'AM';
    return parseInt(t.split(':')[0], 10) >= 12 ? 'PM' : 'AM';
  };
  const [hour, setHour] = useState(get12h(currentTime));
  const [minute, setMinute] = useState(currentTime ? currentTime.split(':')[1] : '00');
  const [period, setPeriod] = useState<'AM' | 'PM'>(getPeriod(currentTime));

  const display = (() => {
    if (!currentTime) return '—';
    return `${get12h(currentTime)}:${currentTime.split(':')[1]}${getPeriod(currentTime).toLowerCase()}`;
  })();

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        if (v) {
          setHour(get12h(currentTime));
          setMinute(currentTime ? currentTime.split(':')[1] : '00');
          setPeriod(getPeriod(currentTime));
        }
        setOpen(v);
      }}
    >
      <PopoverTrigger asChild>
        <button className="dp-field" type="button">
          <div className="dp-label">DUE TIME</div>
          <div className={`dp-field-val${currentTime ? '' : ' is-empty'}`}>
            <Clock className="h-3 w-3" />
            <span>{display}</span>
          </div>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-4" align="start">
        <div className="flex gap-2 items-end">
          <Select value={hour} onValueChange={setHour}>
            <SelectTrigger className="w-16"><SelectValue /></SelectTrigger>
            <SelectContent>
              {Array.from({ length: 12 }, (_, i) => {
                const h = (i + 1).toString();
                return <SelectItem key={h} value={h}>{h}</SelectItem>;
              })}
            </SelectContent>
          </Select>
          <span className="pb-2">:</span>
          <Select value={minute} onValueChange={setMinute}>
            <SelectTrigger className="w-16"><SelectValue /></SelectTrigger>
            <SelectContent>
              {['00', '15', '30', '45'].map((m) => (
                <SelectItem key={m} value={m}>{m}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={period} onValueChange={(v) => setPeriod(v as 'AM' | 'PM')}>
            <SelectTrigger className="w-16"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="AM">AM</SelectItem>
              <SelectItem value="PM">PM</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex justify-end gap-2 mt-4">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              updateTask.mutate({ id: taskId, data: { dueTime: null } });
              setOpen(false);
            }}
          >
            Clear
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              let h24 = parseInt(hour, 10);
              if (period === 'AM' && h24 === 12) h24 = 0;
              else if (period === 'PM' && h24 !== 12) h24 += 12;
              updateTask.mutate({
                id: taskId,
                data: { dueTime: `${h24.toString().padStart(2, '0')}:${minute}` },
              });
              setOpen(false);
            }}
          >
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// --- Duration card ---------------------------------------------------------
function DurationCard({
  taskId,
  currentDuration,
  updateTask,
}: {
  taskId: string;
  currentDuration: number | null;
  updateTask: ReturnType<typeof useUpdateTask>;
}) {
  const display = (() => {
    if (!currentDuration) return '—';
    if (currentDuration >= 60) {
      const h = currentDuration / 60;
      return `${Number.isInteger(h) ? h : h.toFixed(1)}h`;
    }
    return `${currentDuration}m`;
  })();

  const options: { value: number | null; label: string }[] = [
    { value: null, label: 'None' },
    { value: 15, label: '15 minutes' },
    { value: 30, label: '30 minutes' },
    { value: 45, label: '45 minutes' },
    { value: 60, label: '1 hour' },
    { value: 90, label: '1.5 hours' },
    { value: 120, label: '2 hours' },
    { value: 180, label: '3 hours' },
    { value: 240, label: '4+ hours' },
  ];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className="dp-field" type="button">
          <div className="dp-label">DURATION</div>
          <div className={`dp-field-val${currentDuration ? '' : ' is-empty'}`}>
            <Timer className="h-3 w-3" />
            <span>{display}</span>
          </div>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {options.map((o) => (
          <DropdownMenuItem
            key={o.label}
            onClick={() => updateTask.mutate({ id: taskId, data: { duration: o.value } })}
          >
            {o.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// --- Difficulty card -------------------------------------------------------
function DifficultyCard({
  taskId,
  currentDifficulty,
  updateTask,
}: {
  taskId: string;
  currentDifficulty: Difficulty;
  updateTask: ReturnType<typeof useUpdateTask>;
}) {
  const color = currentDifficulty
    ? {
        easy: 'var(--diff-easy)',
        medium: 'var(--diff-med)',
        hard: 'var(--diff-hard)',
      }[currentDifficulty]
    : undefined;

  const options: { value: Difficulty; label: string }[] = [
    { value: null, label: 'None' },
    { value: 'easy', label: 'Easy' },
    { value: 'medium', label: 'Medium' },
    { value: 'hard', label: 'Hard' },
  ];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className="dp-field" type="button">
          <div className="dp-label">DIFFICULTY</div>
          <div className={`dp-field-val${currentDifficulty ? '' : ' is-empty'}`} style={color ? { color } : undefined}>
            <Gauge className="h-3 w-3" />
            <span>{currentDifficulty || '—'}</span>
          </div>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {options.map((o) => (
          <DropdownMenuItem
            key={o.label}
            onClick={() => updateTask.mutate({ id: taskId, data: { difficulty: o.value } })}
          >
            {o.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// --- Reminder card --------------------------------------------------------
function ReminderCard({
  taskId,
  currentReminder,
  updateTask,
}: {
  taskId: string;
  currentReminder: string | Date | null;
  updateTask: ReturnType<typeof useUpdateTask>;
}) {
  const [open, setOpen] = useState(false);
  const initDate = currentReminder ? new Date(currentReminder) : undefined;
  const get12h = (d: Date | undefined) => {
    if (!d) return '9';
    const h = d.getHours();
    if (h === 0) return '12';
    if (h > 12) return (h - 12).toString();
    return h.toString();
  };
  const getPeriod = (d: Date | undefined): 'AM' | 'PM' => (d && d.getHours() >= 12 ? 'PM' : 'AM');

  const [localDate, setLocalDate] = useState<Date | undefined>(initDate);
  const [hour, setHour] = useState(get12h(initDate));
  const [minute, setMinute] = useState(initDate ? initDate.getMinutes().toString().padStart(2, '0') : '00');
  const [period, setPeriod] = useState<'AM' | 'PM'>(getPeriod(initDate));

  const display = currentReminder
    ? format(new Date(currentReminder), 'MMM d, h:mma').toLowerCase()
    : '—';

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        if (v) {
          const d = currentReminder ? new Date(currentReminder) : undefined;
          setLocalDate(d);
          setHour(get12h(d));
          setMinute(d ? d.getMinutes().toString().padStart(2, '0') : '00');
          setPeriod(getPeriod(d));
        }
        setOpen(v);
      }}
    >
      <PopoverTrigger asChild>
        <button className="dp-field" type="button">
          <div className="dp-label">REMINDER</div>
          <div className={`dp-field-val${currentReminder ? '' : ' is-empty'}`}>
            <Bell className="h-3 w-3" />
            <span>{display}</span>
          </div>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar mode="single" selected={localDate} onSelect={setLocalDate} initialFocus />
        <div className="p-3 border-t flex gap-2 items-end">
          <Select value={hour} onValueChange={setHour}>
            <SelectTrigger className="w-16"><SelectValue /></SelectTrigger>
            <SelectContent>
              {Array.from({ length: 12 }, (_, i) => {
                const h = (i + 1).toString();
                return <SelectItem key={h} value={h}>{h}</SelectItem>;
              })}
            </SelectContent>
          </Select>
          <span className="pb-2">:</span>
          <Select value={minute} onValueChange={setMinute}>
            <SelectTrigger className="w-16"><SelectValue /></SelectTrigger>
            <SelectContent>
              {['00', '15', '30', '45'].map((m) => (
                <SelectItem key={m} value={m}>{m}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={period} onValueChange={(v) => setPeriod(v as 'AM' | 'PM')}>
            <SelectTrigger className="w-16"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="AM">AM</SelectItem>
              <SelectItem value="PM">PM</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex justify-end gap-2 p-3 border-t">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              updateTask.mutate({ id: taskId, data: { reminderAt: null } });
              setOpen(false);
            }}
          >
            Clear
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              if (!localDate) {
                updateTask.mutate({ id: taskId, data: { reminderAt: null } });
              } else {
                let h24 = parseInt(hour, 10);
                if (period === 'AM' && h24 === 12) h24 = 0;
                else if (period === 'PM' && h24 !== 12) h24 += 12;
                const d = new Date(localDate);
                d.setHours(h24, parseInt(minute, 10), 0, 0);
                updateTask.mutate({ id: taskId, data: { reminderAt: d.toISOString() } });
              }
              setOpen(false);
            }}
          >
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// --- Recurrence card ------------------------------------------------------
function RecurrenceCard({
  taskId,
  currentRecurrence,
  updateTask,
}: {
  taskId: string;
  currentRecurrence: RecurrencePattern | null;
  updateTask: ReturnType<typeof useUpdateTask>;
}) {
  const [open, setOpen] = useState(false);
  const display = currentRecurrence ? describeRecurrence(currentRecurrence).toLowerCase() : '—';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className="dp-field" type="button">
          <div className="dp-label">RECURRING</div>
          <div className={`dp-field-val${currentRecurrence ? '' : ' is-empty'}`}>
            <Repeat className="h-3 w-3" />
            <span className="truncate">{display}</span>
          </div>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3" align="start">
        {/* Re-use RecurrencePicker in a flat wrapper — RecurrencePicker renders
            its own trigger, so we render its inline form body. Simplest: just
            reuse the existing picker as-is; users will click twice, but it
            keeps behavior identical. */}
        <RecurrencePicker
          value={currentRecurrence}
          onChange={(r) => {
            updateTask.mutate({ id: taskId, data: { recurrence: r } });
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

// --- Priority pill ---------------------------------------------------------
function PriorityPill({
  taskId,
  priority,
  updateTask,
}: {
  taskId: string;
  priority: Priority;
  updateTask: ReturnType<typeof useUpdateTask>;
}) {
  // With no flag in the task row, this is where a priority is first given.
  const flagInRow = useLayoutStore((s) => s.layout.columns.priority);
  if (priority === 'none' && flagInRow) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className={priority === 'none' ? 'pill pill-important is-off' : `pill pill-pri pri-${priority}`}>
          <Flag className="h-2.5 w-2.5" /> {priority === 'none' ? 'priority' : priority}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {(['high', 'medium', 'low', 'none'] as Priority[]).map((p) => (
          <DropdownMenuItem
            key={p}
            onClick={() => updateTask.mutate({ id: taskId, data: { priority: p } })}
          >
            <Flag className="h-4 w-4 mr-2" /> {p}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// --- Main RightPanel component --------------------------------------------
export function RightPanel() {
  const { editContext, selectParentTask, selectSubtask, clearEditContext, closeDetailPanel, setMobileActivePanel } =
    useUIStore();
  const taskId = editContext?.taskId || null;
  const { data, isLoading, error } = useTaskQuery(taskId);
  const updateTask = useUpdateTask();
  const deleteTask = useDeleteTask();
  const toggleComplete = useToggleTaskComplete();
  const toggleImportant = useToggleTaskImportant();
  const isMobile = useMediaQuery('(max-width: 767px)');

  const task = data?.task;
  const isSubtaskContext = !!(editContext && isSubtaskEditContext(editContext));
  const subtaskParentId = isSubtaskContext ? editContext.parentId : taskId;

  // Fetch subtasks for this task so we can render the prototype's flat list.
  const { data: subtasksData } = useSubtasksQuery(subtaskParentId);
  const { data: progressData } = useSubtaskProgress(subtaskParentId);
  const subtasks = subtasksData?.subtasks || [];
  const doneSubs = progressData?.progress.completed ?? subtasks.filter((s) => s.isCompleted).length;
  const totalSubs = subtasks.length;

  // Empty state
  if (!taskId) {
    return (
      <div className="detail">
        <p className="detail-empty">Click a task to see its details here.</p>
      </div>
    );
  }

  const showLoadingForNewSelection =
    editContext?.taskId && (!task || task.id !== editContext.taskId);

  if (showLoadingForNewSelection) {
    return (
      <div className="detail">
        <div className="p-3 space-y-3">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-8 w-1/2" />
        </div>
      </div>
    );
  }

  if (task && editContext && isSubtaskEditContext(editContext)) {
    if (task.parentTaskId !== editContext.parentId) {
      console.warn('Subtask parent ID mismatch');
      clearEditContext();
      return null;
    }
  }

  const handleClose = () => {
    if (isMobile) setMobileActivePanel('center');
    closeDetailPanel();
  };

  const handleBackToParent = () => {
    if (editContext && isSubtaskEditContext(editContext)) {
      selectParentTask(editContext.parentId);
    }
  };

  const handleDelete = () => {
    if (!taskId) return;
    deleteTask.mutate(taskId, { onSuccess: () => handleClose() });
  };

  const handleArchive = () => {
    if (!taskId) return;
    updateTask.mutate({ id: taskId, data: { isArchived: true } }, { onSuccess: () => handleClose() });
  };

  return (
    <div className="detail">
      {/* Breadcrumb header */}
      <div className="detail-head">
        <div className="flex flex-col min-w-0">
          {editContext && isSubtaskEditContext(editContext) && editContext.parentTitle && (
            <button
              onClick={handleBackToParent}
              className="text-[10px] text-muted-foreground hover:text-foreground transition-colors mb-0.5 text-left truncate"
              style={{ fontFamily: 'var(--font-mono)' }}
            >
              ← {editContext.parentTitle}
            </button>
          )}
          <div className="detail-breadcrumb">
            task / <span className="dp-id">#{task?.id.slice(0, 6) ?? '—'}</span>
          </div>
        </div>
        <div className="detail-head-actions">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="dp-icon-btn" aria-label="Menu">
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={handleArchive}>
                <Archive className="h-4 w-4 mr-2" />
                Archive
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleDelete} className="text-destructive">
                <Trash2 className="h-4 w-4 mr-2" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button className="dp-icon-btn" onClick={handleClose} aria-label="Close">
            {isMobile ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="detail-body scrollbar-thin">
        {isLoading && !task && (
          <div className="space-y-3">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-8 w-1/2" />
          </div>
        )}

        {error && <div className="text-xs text-destructive">Failed to load task details</div>}

        {task && (
          <div key={task.id}>
            {/* Title row with inline completion circle */}
            <TitleEditor
              key={task.id}
              taskId={task.id}
              initialTitle={task.title}
              updateTask={updateTask}
              color={task.category?.color || undefined}
              isCompleted={task.isCompleted}
              onToggleComplete={() => toggleComplete.mutate(task.id)}
            />

            {/* Chip row */}
            <div className="dp-chips">
              {task.category && (
                <span
                  className="pill pill-cat"
                  style={{
                    color: task.category.color,
                    background: `${task.category.color}15`,
                    borderColor: `${task.category.color}35`,
                  }}
                >
                  <span className="pill-dot" style={{ background: task.category.color }} />
                  {task.category.name}
                </span>
              )}
              <button
                onClick={() => toggleImportant.mutate(task.id)}
                className={cn('pill pill-important', !task.isImportant && 'is-off')}
                title={task.isImportant ? 'Remove from important' : 'Mark as important'}
                aria-pressed={task.isImportant}
              >
                <Star className="h-2.5 w-2.5" /> important
              </button>
              <PriorityPill taskId={task.id} priority={task.priority as Priority} updateTask={updateTask} />
            </div>

            {/* 2-column grid of metadata cards */}
            <div className="dp-grid">
              <DueDateCard taskId={task.id} currentDate={task.dueDate} updateTask={updateTask} />
              <DueTimeCard taskId={task.id} currentTime={task.dueTime} updateTask={updateTask} />
              <DurationCard taskId={task.id} currentDuration={task.duration} updateTask={updateTask} />
              <DifficultyCard
                taskId={task.id}
                currentDifficulty={task.difficulty as Difficulty}
                updateTask={updateTask}
              />
              <ReminderCard taskId={task.id} currentReminder={task.reminderAt} updateTask={updateTask} />
              <RecurrenceCard
                taskId={task.id}
                currentRecurrence={task.recurrence as RecurrencePattern | null}
                updateTask={updateTask}
              />
            </div>

            {/* Subtasks */}
            {subtaskParentId && (
              <div className="dp-section">
                <div className="dp-label-row">
                  <div className="dp-label">SUBTASKS</div>
                  {totalSubs > 0 && (
                    <div className="dp-sub-count">
                      {doneSubs}/{totalSubs}
                    </div>
                  )}
                </div>
                <div className="dp-subs">
                  {subtasks.map((s) => (
                    <div
                      key={s.id}
                      className={`dp-sub${s.isCompleted ? ' is-done' : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => selectSubtask(s.id, subtaskParentId, task?.title)}
                    >
                      <button
                        className="tr-check"
                        style={{
                          width: 13,
                          height: 13,
                          borderColor: task?.category?.color || 'var(--primary)',
                          background: s.isCompleted
                            ? task?.category?.color || 'var(--primary)'
                            : 'transparent',
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleComplete.mutate(s.id);
                        }}
                        aria-label={s.isCompleted ? 'Mark incomplete' : 'Mark complete'}
                      >
                        {s.isCompleted && <Check className="h-2 w-2 text-white" strokeWidth={3} />}
                      </button>
                      <span className="dp-sub-title">{s.title}</span>
                    </div>
                  ))}
                  <div className="dp-sub-add-wrap">
                    <AddSubtaskInputInline key={subtaskParentId} parentId={subtaskParentId} />
                  </div>
                </div>
              </div>
            )}

            {/* Tags */}
            <div className="dp-section">
              <div className="dp-label">TAGS</div>
              <div className="dp-tags">
                {task.tags.map((t) => (
                  <span
                    key={t.id}
                    className="pill"
                    style={{
                      color: t.color,
                      background: `${t.color}15`,
                      borderColor: `${t.color}30`,
                    }}
                  >
                    {t.name}
                  </span>
                ))}
                <TagSelector
                  selectedTagIds={task.tags.map((t) => t.id)}
                  onTagsChange={(tagIds) => {
                    updateTask.mutate({ id: task.id, data: { tagIds } });
                  }}
                  triggerOnly
                  renderTrigger={() => (
                    <button type="button" className="dp-tag-add">
                      <Plus className="h-2.5 w-2.5" /> tag
                    </button>
                  )}
                />
              </div>
            </div>

            {/* Notes (serif, click-to-edit) */}
            <div className="dp-section">
              <div className="dp-label">NOTES</div>
              <NotesEditor
                key={task.id}
                taskId={task.id}
                initialNotes={task.notes}
                updateTask={updateTask}
              />
            </div>

            {/* Footer meta (mono timestamps) */}
            <div className="dp-meta">
              {task.createdAt && (
                <div>
                  created <span>{format(new Date(task.createdAt), 'yyyy-MM-dd HH:mm')}</span>
                </div>
              )}
              {task.updatedAt && (
                <div>
                  updated <span>{format(new Date(task.updatedAt), 'yyyy-MM-dd HH:mm')}</span>
                </div>
              )}
              {task.completedAt && (
                <div>
                  completed <span>{format(new Date(task.completedAt), 'yyyy-MM-dd HH:mm')}</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// Small inline wrapper around the existing AddSubtaskInput that looks like
// the prototype's `.dp-sub-add` dashed-border button when idle.
function AddSubtaskInputInline({ parentId }: { parentId: string }) {
  const [expanded, setExpanded] = useState(false);
  if (!expanded) {
    return (
      <button
        type="button"
        className="dp-sub-add"
        onClick={() => setExpanded(true)}
      >
        <Plus className="h-2.5 w-2.5" /> add subtask
      </button>
    );
  }
  return <AddSubtaskInput parentId={parentId} onClose={() => setExpanded(false)} />;
}

// Unused placeholder re-exports kept for backward compat references within
// this file (FieldCard). Keeping to avoid TS "unused" errors.
void FieldCard;
