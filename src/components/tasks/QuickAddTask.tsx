'use client';

import { useState, useSyncExternalStore, useRef, useEffect } from 'react';
import { Calendar, Bell, RotateCcw, Loader2, X, Folder, Timer, Gauge, Tag, Check, SlidersHorizontal, Flag } from 'lucide-react';
import { format, addDays, startOfDay, setHours, setMinutes, addHours, nextMonday } from 'date-fns';
import { useCreateTask } from '@/hooks/useTasks';
import { useCategoriesQuery } from '@/hooks/useCategories';
import { useTagsQuery } from '@/hooks/useTags';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Calendar as CalendarComponent } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { describeRecurrence } from '@/lib/recurrence';
import { keepNewTaskDraft, newTaskDraftOwner, onNewTaskDraftOwner, readNewTaskDraft } from '@/lib/noteDrafts';
import { parseQuickAdd, type ParsedQuickAdd } from '@/lib/quickAddParser';
import type { RecurrencePattern, Difficulty, Category, Tag as TagType, Priority } from '@/types';

interface QuickAddTaskProps {
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

export function QuickAddTask({ inputRef: externalRef }: QuickAddTaskProps = {}) {
  const [title, setTitle] = useState('');
  const draftOwner = useSyncExternalStore(onNewTaskDraftOwner, newTaskDraftOwner, () => '');
  const shownFor = useRef('');
  // Read after mount: the prerendered page has an empty box. Another account or library shows its own draft.
  useEffect(() => {
    if (!draftOwner) return;
    const switched = shownFor.current !== '' && shownFor.current !== draftOwner;
    shownFor.current = draftOwner;
    setTitle((typed) => (switched ? '' : typed) || readNewTaskDraft());
  }, [draftOwner]);
  const [parsedData, setParsedData] = useState<ParsedQuickAdd | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const internalRef = useRef<HTMLInputElement>(null);
  const inputRef = externalRef || internalRef;
  const isInteractingWithToolbarRef = useRef(false);
  const createTask = useCreateTask();
  const { currentView, selectedCategoryId } = useUIStore();
  // Without column headings the box lines up with the rows on a phone too.
  const headings = useLayoutStore((s) => s.layout.above.headings);
  const { data: categoriesData } = useCategoriesQuery();
  const { data: tagsData } = useTagsQuery();

  // Local override for category - user can change independently
  const [localCategoryOverride, setLocalCategoryOverride] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<Date | null>(null);
  const [reminderAt, setReminderAt] = useState<Date | null>(null);
  const [recurrence, setRecurrence] = useState<RecurrencePattern | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [difficulty, setDifficulty] = useState<Difficulty>(null);
  const [priority, setPriority] = useState<Priority | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  // Phrases the user said are not dates, by clicking them in the preview.
  const [notDates, setNotDates] = useState<string[]>([]);

  // Tags picked in the toolbar, plus those typed as #name.
  const effectiveTagIds = [...new Set([...tagIds, ...(parsedData?.tagIds ?? [])])];

  // Effective values: local override wins; otherwise fall back to parsed value.
  // We intentionally do NOT sync parsed values into local state — doing so
  // strands the parsed metadata when the user backspaces away the token.
  const effectiveCategoryId =
    localCategoryOverride ?? parsedData?.categoryId ?? selectedCategoryId;
  const effectiveDueDate = dueDate ?? parsedData?.dueDate ?? null;
  const effectiveReminderAt = reminderAt ?? parsedData?.reminderAt ?? null;
  const effectiveRecurrence = recurrence ?? parsedData?.recurrence ?? null;
  const effectiveDuration = duration ?? parsedData?.duration ?? null;
  const effectiveDifficulty: Difficulty = (difficulty ?? parsedData?.difficulty ?? null) as Difficulty;
  const effectivePriority: Priority | null = priority ?? parsedData?.priority ?? null;

  const resetForm = () => {
    setTitle('');
    keepNewTaskDraft('');
    setParsedData(null);
    setLocalCategoryOverride(null); // Clear override, will fall back to selectedCategoryId
    setDueDate(null);
    setReminderAt(null);
    setRecurrence(null);
    setDuration(null);
    setDifficulty(null);
    setPriority(null);
    setTagIds([]);
    setNotDates([]);
  };

  const rejectPhrase = (phrase: string | undefined) => {
    if (phrase) setNotDates((list) => [...list, phrase]);
    inputRef.current?.focus();
  };

  // Parse title live whenever it or the category list changes
  useEffect(() => {
    const parsed = parseQuickAdd(title, categoriesData?.flat || [], notDates, tagsData?.tags);
    setParsedData(parsed);
  }, [title, categoriesData?.flat, tagsData?.tags, notDates]);

  const handleInputChange = (newValue: string) => {
    setTitle(newValue);
    // Not between a library switch and the box showing that library's draft.
    if (shownFor.current === newTaskDraftOwner()) keepNewTaskDraft(newValue);
    if (!newValue) setNotDates([]);
  };

  const handleSubmit = async () => {
    if (!title.trim() || createTask.isPending) return;

    // Parse the title being submitted, not the `parsedData` state: that is set by an effect after
    // the render, so an Enter right after typing (or pasting) would submit the previous parse,
    // which after a reset is the empty title.
    const parsed = parseQuickAdd(title, categoriesData?.flat || [], notDates, tagsData?.tags);

    // Use parsed values, but allow toolbar overrides to take precedence.
    const finalCategoryId = localCategoryOverride ?? parsed.categoryId ?? selectedCategoryId;
    const finalDueDate = dueDate ?? parsed.dueDate;
    const finalReminderAt = reminderAt ?? parsed.reminderAt;
    const finalRecurrence = recurrence ?? parsed.recurrence;
    const finalDuration = duration ?? parsed.duration;
    const finalDifficulty = difficulty ?? parsed.difficulty;
    const finalPriority = priority ?? parsed.priority;

    // Default due date to today (2026-08-25): new tasks land on today unless a
    // date was picked or parsed. Previously the today-default applied only from the
    // My Day view — and via toISOString (UTC), which off-by-one'd local evenings.
    const dueDateString = format(finalDueDate ?? startOfDay(new Date()), 'yyyy-MM-dd');

    const finalTagIds = [...new Set([...tagIds, ...(parsed.tagIds ?? [])])];

    await createTask.mutateAsync({
      // Text that is nothing but tokens stays as the name (as on the iPhone): a task needs one.
      title: parsed.title || title.trim(),
      categoryId: finalCategoryId || undefined,
      dueDate: dueDateString,
      reminderAt: finalReminderAt?.toISOString() || undefined,
      // A picker-chosen date or reminder replaces what was typed, its time included.
      dueTime: dueDate || reminderAt ? undefined : parsed.dueTime,
      recurrence: finalRecurrence || undefined,
      duration: finalDuration || undefined,
      difficulty: finalDifficulty || undefined,
      tagIds: finalTagIds.length > 0 ? finalTagIds : undefined,
      isImportant: currentView === 'important',
      priority: finalPriority || undefined,
    });

    resetForm();
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  // Get selected category for display
  const selectedCategory = categoriesData?.flat.find(c => c.id === effectiveCategoryId);
  // Get selected tags for display
  const selectedTags = tagsData?.tags.filter(t => tagIds.includes(t.id)) || [];

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleSubmit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      resetForm();
      setIsExpanded(false);
      setShowOptions(false);
      inputRef.current?.blur();
    }
  };

  // Any manual metadata override that justifies showing the parsed preview
  const hasMetadataOverride =
    !!localCategoryOverride ||
    !!dueDate ||
    !!reminderAt ||
    !!recurrence ||
    !!duration ||
    !!difficulty ||
    !!priority ||
    tagIds.length > 0;

  const previewTags = tagsData?.tags.filter(t => effectiveTagIds.includes(t.id)) || [];

  const previewCategory =
    selectedCategory ||
    (parsedData?.categoryId
      ? categoriesData?.flat.find((c) => c.id === parsedData.categoryId)
      : undefined);

  const previewPriority: Priority | null | undefined = effectivePriority;
  const previewDate: Date | null | undefined = effectiveDueDate;
  const previewDuration: number | null | undefined = effectiveDuration;
  const previewDifficulty: Difficulty = effectiveDifficulty;

  const previewTitle = parsedData?.title?.trim() || '…';
  const showPreview =
    (title.length > 0 && (parsedData?.title || parsedData?.tagIds || hasMetadataOverride)) ||
    hasMetadataOverride;

  return (
    <div className={`flex-shrink-0 ${headings ? 'px-8' : 'px-4 md:px-8'} pt-0 pb-0`}>
      <div className="qa" data-focused={isExpanded}>
        <div className="qa-input-row">
          {/* Prototype hollow circle — 15x15, accent border, transparent. */}
          <div
            className={cn(
              'flex-shrink-0 flex items-center justify-center rounded-full',
              'transition-colors',
            )}
            style={{
              width: '15px',
              height: '15px',
              border: `1.5px solid ${createTask.isPending ? 'var(--muted-foreground)' : 'var(--primary)'}`,
              background: 'transparent',
              color: createTask.isPending ? 'var(--muted-foreground)' : 'var(--primary)',
            }}
            aria-hidden
          >
            {createTask.isPending && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
          </div>

          {/* Plain input — matches prototype .qa-input */}
          <input
            ref={inputRef}
            type="text"
            // Kept across a reload only once there is an account or library to keep it under.
            data-draft-kept={draftOwner ? '' : undefined}
            value={title}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={() => setIsExpanded(true)}
            onBlur={() => {
              if (isInteractingWithToolbarRef.current) {
                isInteractingWithToolbarRef.current = false;
                return;
              }
              if (
                !title &&
                !effectiveCategoryId &&
                !dueDate &&
                !reminderAt &&
                !recurrence &&
                !duration &&
                !difficulty &&
                tagIds.length === 0
              ) {
                setIsExpanded(false);
                setShowOptions(false);
              }
            }}
            disabled={createTask.isPending}
            placeholder="Add a task — try: write quarterly review !high tomorrow"
            className="qa-input flex-1"
            style={{
              flex: 1,
              border: 0,
              outline: 0,
              background: 'transparent',
              color: 'var(--foreground)',
              fontSize: '13px',
              fontFamily: 'var(--font-inter)',
            }}
          />

          {/* Return hint */}
          {!title && !isExpanded && (
            <span className="kbd-chip" style={{ opacity: 0.6 }}>↵</span>
          )}

          {/* Options toggle — collapses the 7 metadata popovers behind one
              disclosure button. Prototype has no toolbar; we keep the
              popovers because they unlock metadata setting during creation
              that isn't otherwise reachable without first saving the task. */}
          {isExpanded && (
            <button
              type="button"
              aria-label={showOptions ? 'Hide options' : 'Show options'}
              onClick={(e) => {
                e.preventDefault();
                isInteractingWithToolbarRef.current = true;
                setShowOptions((v) => !v);
              }}
              onMouseDown={() => {
                isInteractingWithToolbarRef.current = true;
              }}
              className={cn(
                'inline-flex items-center justify-center rounded-[5px] transition-colors',
                showOptions
                  ? 'text-[color:var(--primary)] bg-[color-mix(in_oklch,var(--primary)_12%,transparent)]'
                  : 'text-muted-foreground hover:text-foreground hover:bg-[color-mix(in_oklch,var(--muted-foreground)_10%,transparent)]',
              )}
              style={{ width: '22px', height: '22px' }}
            >
              <SlidersHorizontal className="w-3 h-3" />
            </button>
          )}

          {title && (
            <Button
              size="sm"
              onClick={() => void handleSubmit()}
              disabled={createTask.isPending}
              className="h-7"
            >
              Add
            </Button>
          )}
        </div>

        {/* Parsed preview row — prototype .qa-parsed */}
        {showPreview && (
          <div
            className="qa-parsed mono"
            style={{
              marginTop: '9px',
              paddingTop: '9px',
              borderTop:
                '1px dashed color-mix(in oklch, var(--border) 55%, transparent)',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '6px',
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
            }}
          >
            <span
              style={{
                fontSize: '9.5px',
                letterSpacing: '0.1em',
                color: 'var(--muted-foreground)',
                paddingRight: '4px',
                textTransform: 'uppercase',
              }}
            >
              PARSED
            </span>
            <span
              style={{
                color: 'var(--foreground)',
                fontFamily: 'var(--font-inter)',
              }}
            >
              “{previewTitle}”
            </span>
            {previewCategory && (
              <span
                className="pill pill-cat"
                style={{
                  color: previewCategory.color,
                  background: `${previewCategory.color}15`,
                  borderColor: `${previewCategory.color}35`,
                }}
              >
                <span
                  className="pill-dot"
                  style={{ background: previewCategory.color }}
                />
                {previewCategory.name}
              </span>
            )}
            {previewTags.map((t) => (
              <span
                key={t.id}
                className="pill pill-tag"
                style={{
                  color: t.color,
                  background: `${t.color}15`,
                  borderColor: `${t.color}30`,
                }}
              >
                {t.name}
              </span>
            ))}
            {previewPriority && previewPriority !== 'none' && (
              <span className={cn('pill pill-pri', `pri-${previewPriority}`)}>
                <Flag className="w-2.5 h-2.5" />
                {previewPriority}
              </span>
            )}
            {previewDate && (
              <RemovablePill
                className="pill-date"
                label="Remove date"
                onRemove={() => {
                  setDueDate(null);
                  rejectPhrase(parsedData?.sources?.dueDate ?? parsedData?.sources?.recurrence);
                }}
              >
                <Calendar className="w-2.5 h-2.5" />
                {format(previewDate, 'MMM d').toLowerCase()}
              </RemovablePill>
            )}
            {effectiveReminderAt && (
              <RemovablePill
                className="pill-date"
                label="Remove reminder"
                onRemove={() => {
                  setReminderAt(null);
                  rejectPhrase(parsedData?.sources?.reminder);
                }}
              >
                <Bell className="w-2.5 h-2.5" />
                {format(effectiveReminderAt, 'MMM d, h:mm a').toLowerCase()}
              </RemovablePill>
            )}
            {effectiveRecurrence && (
              <RemovablePill
                className="pill-tag"
                label="Remove repeat"
                onRemove={() => {
                  setRecurrence(null);
                  rejectPhrase(parsedData?.sources?.recurrence);
                }}
              >
                <RotateCcw className="w-2.5 h-2.5" />
                {describeRecurrence(effectiveRecurrence).toLowerCase()}
              </RemovablePill>
            )}
            {previewDuration && previewDuration > 0 && (
              <span className="pill pill-dur">
                <Timer className="w-2.5 h-2.5" />
                {previewDuration >= 60
                  ? `${previewDuration % 60 === 0 ? previewDuration / 60 : (previewDuration / 60).toFixed(1)}h`
                  : `${previewDuration}m`}
              </span>
            )}
            {previewDifficulty && (
              <span className="pill pill-tag">
                <Gauge className="w-2.5 h-2.5" />
                {previewDifficulty}
              </span>
            )}
          </div>
        )}

        {/* Collapsible metadata popovers (off by default) */}
        {isExpanded && showOptions && (
          <div
            className="flex items-center gap-2 mt-3 pl-6 flex-wrap"
            onMouseDown={() => {
              isInteractingWithToolbarRef.current = true;
            }}
          >
            <ListButton
              value={effectiveCategoryId}
              onChange={setLocalCategoryOverride}
              categories={categoriesData?.flat || []}
              selectedCategory={selectedCategory}
            />
            <DueDateButton value={effectiveDueDate} onChange={setDueDate} />
            <ReminderButton value={effectiveReminderAt} onChange={setReminderAt} />
            <RecurrenceButton value={effectiveRecurrence} onChange={setRecurrence} />
            <DurationButton value={effectiveDuration} onChange={setDuration} />
            <DifficultyButton value={effectiveDifficulty} onChange={setDifficulty} />
            <TagsButton
              value={tagIds}
              onChange={setTagIds}
              tags={tagsData?.tags || []}
              selectedTags={selectedTags}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** A preview pill the user can click away: "that is not a date". */
function RemovablePill({
  className,
  label,
  onRemove,
  children,
}: {
  className: string;
  label: string;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={cn('pill cursor-pointer hover:line-through', className)}
      aria-label={label}
      title={`${label} (keeps the words in the title)`}
      // Keep the cursor in the box.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onRemove}
    >
      {children}
      <X className="w-2.5 h-2.5" aria-hidden />
    </button>
  );
}

// List/Category Button with Popover
function ListButton({
  value,
  onChange,
  categories,
  selectedCategory,
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  categories: Category[];
  selectedCategory: Category | undefined;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={value ? 'secondary' : 'ghost'}
          size="sm"
          className="h-7 px-2 text-xs"
          style={selectedCategory?.color ? {
            backgroundColor: `${selectedCategory.color}15`,
            color: selectedCategory.color,
          } : undefined}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
        >
          <Folder className="w-3 h-3 mr-1" />
          {selectedCategory ? selectedCategory.name : 'List'}
          {value && (
            <X
              className="w-3 h-3 ml-1 hover:text-destructive"
              onClick={(e) => {
                e.stopPropagation();
                onChange(null);
              }}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-48 p-2" align="start">
        <div className="space-y-1 max-h-60 overflow-y-auto">
          {categories.length === 0 ? (
            <p className="text-xs text-muted-foreground px-2 py-1">No lists available</p>
          ) : (
            categories.map((category) => (
              <Button
                key={category.id}
                variant="ghost"
                size="sm"
                className="w-full justify-start text-xs"
                onClick={() => {
                  onChange(category.id);
                  setOpen(false);
                }}
              >
                <span
                  className="w-3 h-3 rounded-full mr-2 flex-shrink-0"
                  style={{ backgroundColor: category.color }}
                />
                <span className="truncate">{category.name}</span>
                {value === category.id && <Check className="w-3 h-3 ml-auto" />}
              </Button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Compact Due Date Button with Popover
function DueDateButton({
  value,
  onChange,
}: {
  value: Date | null;
  onChange: (date: Date | null) => void;
}) {
  const [open, setOpen] = useState(false);

  const handleQuickDate = (date: Date) => {
    onChange(date);
    setOpen(false);
  };

  const today = startOfDay(new Date());
  const tomorrow = addDays(today, 1);
  const nextWeek = nextMonday(today);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={value ? 'secondary' : 'ghost'}
          size="sm"
          className="h-7 px-2 text-xs"
        >
          <Calendar className="w-3 h-3 mr-1" />
          {value ? format(value, 'MMM d') : 'Due date'}
          {value && (
            <X
              className="w-3 h-3 ml-1 hover:text-destructive"
              onClick={(e) => {
                e.stopPropagation();
                onChange(null);
              }}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <div className="p-2 border-b space-y-1">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickDate(today)}
          >
            Today
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickDate(tomorrow)}
          >
            Tomorrow
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickDate(nextWeek)}
          >
            Next week
          </Button>
        </div>
        <CalendarComponent
          mode="single"
          selected={value || undefined}
          onSelect={(date) => {
            onChange(date || null);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

// Compact Reminder Button with Popover
function ReminderButton({
  value,
  onChange,
}: {
  value: Date | null;
  onChange: (date: Date | null) => void;
}) {
  const [open, setOpen] = useState(false);

  const handleQuickReminder = (date: Date) => {
    onChange(date);
    setOpen(false);
  };

  const now = new Date();
  const inOneHour = addHours(now, 1);
  const tomorrow9am = setHours(setMinutes(addDays(startOfDay(now), 1), 0), 9);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={value ? 'secondary' : 'ghost'}
          size="sm"
          className="h-7 px-2 text-xs"
        >
          <Bell className="w-3 h-3 mr-1" />
          {value ? format(value, 'MMM d, h:mm a') : 'Remind'}
          {value && (
            <X
              className="w-3 h-3 ml-1 hover:text-destructive"
              onClick={(e) => {
                e.stopPropagation();
                onChange(null);
              }}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-2" align="start">
        <div className="space-y-1">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickReminder(inOneHour)}
          >
            In 1 hour
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickReminder(tomorrow9am)}
          >
            Tomorrow at 9 AM
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickReminder(setHours(setMinutes(addDays(startOfDay(now), 1), 0), 18))}
          >
            Tomorrow at 6 PM
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Compact Recurrence Button with Popover
function RecurrenceButton({
  value,
  onChange,
}: {
  value: RecurrencePattern | null;
  onChange: (pattern: RecurrencePattern | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pattern, setPattern] = useState<RecurrencePattern['pattern']>('daily');
  const [interval, setInterval] = useState<number | ''>(1);

  const handleQuickRecurrence = (p: RecurrencePattern) => {
    onChange(p);
    setOpen(false);
  };

  const handleCustomSave = () => {
    // Default to 1 if empty or invalid, clamp to valid range
    const finalInterval = interval === '' || interval < 1 ? 1 : Math.min(99, interval);
    onChange({ pattern, interval: finalInterval });
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={value ? 'secondary' : 'ghost'}
          size="sm"
          className="h-7 px-2 text-xs"
        >
          <RotateCcw className="w-3 h-3 mr-1" />
          {value ? describeRecurrence(value) : 'Repeat'}
          {value && (
            <X
              className="w-3 h-3 ml-1 hover:text-destructive"
              onClick={(e) => {
                e.stopPropagation();
                onChange(null);
              }}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-2" align="start">
        <div className="space-y-1 mb-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickRecurrence({ pattern: 'daily', interval: 1 })}
          >
            Every day
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickRecurrence({ pattern: 'weekly', interval: 1 })}
          >
            Every week
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickRecurrence({ pattern: 'monthly', interval: 1 })}
          >
            Every month
          </Button>
        </div>
        <div className="border-t pt-2 space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Custom</p>
          <div className="flex items-center gap-2">
            <span className="text-xs">Every</span>
            <Input
              type="number"
              min={1}
              max={99}
              value={interval}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '') {
                  setInterval('');
                } else {
                  const num = parseInt(val, 10);
                  if (!isNaN(num)) {
                    setInterval(num);
                  }
                }
              }}
              className="w-14 h-7 text-xs"
            />
            <Select value={pattern} onValueChange={(v) => setPattern(v as RecurrencePattern['pattern'])}>
              <SelectTrigger className="w-24 h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">days</SelectItem>
                <SelectItem value="weekly">weeks</SelectItem>
                <SelectItem value="monthly">months</SelectItem>
                <SelectItem value="yearly">years</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button size="sm" className="w-full h-7 text-xs" onClick={handleCustomSave}>
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Duration Button with Popover
function DurationButton({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (minutes: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState(0);
  const [minutes, setMinutes] = useState(30);

  const formatDuration = (mins: number) => {
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    return `${mins}m`;
  };

  const handleQuickDuration = (mins: number) => {
    onChange(mins);
    setOpen(false);
  };

  const handleCustomSave = () => {
    const total = hours * 60 + minutes;
    if (total > 0) {
      onChange(total);
      setOpen(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={value ? 'secondary' : 'ghost'}
          size="sm"
          className="h-7 px-2 text-xs"
        >
          <Timer className="w-3 h-3 mr-1" />
          {value ? formatDuration(value) : 'Duration'}
          {value && (
            <X
              className="w-3 h-3 ml-1 hover:text-destructive"
              onClick={(e) => {
                e.stopPropagation();
                onChange(null);
              }}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-48 p-2" align="start">
        <div className="space-y-1 mb-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickDuration(15)}
          >
            15 minutes
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickDuration(30)}
          >
            30 minutes
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickDuration(60)}
          >
            1 hour
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={() => handleQuickDuration(120)}
          >
            2 hours
          </Button>
        </div>
        <div className="border-t pt-2 space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Custom</p>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={0}
              max={23}
              value={hours}
              onChange={(e) => setHours(Math.max(0, Math.min(23, parseInt(e.target.value) || 0)))}
              className="w-14 h-7 text-xs"
            />
            <span className="text-xs">h</span>
            <Input
              type="number"
              min={0}
              max={59}
              value={minutes}
              onChange={(e) => setMinutes(Math.max(0, Math.min(59, parseInt(e.target.value) || 0)))}
              className="w-14 h-7 text-xs"
            />
            <span className="text-xs">m</span>
          </div>
          <Button size="sm" className="w-full h-7 text-xs" onClick={handleCustomSave}>
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Difficulty Button with Popover
function DifficultyButton({
  value,
  onChange,
}: {
  value: Difficulty;
  onChange: (difficulty: Difficulty) => void;
}) {
  const [open, setOpen] = useState(false);

  const difficultyStyles: Record<NonNullable<Difficulty>, { bg: string; text: string }> = {
    easy: { bg: 'bg-green-100 dark:bg-green-950', text: 'text-green-700 dark:text-green-400' },
    medium: { bg: 'bg-amber-100 dark:bg-amber-950', text: 'text-amber-700 dark:text-amber-400' },
    hard: { bg: 'bg-red-100 dark:bg-red-950', text: 'text-red-700 dark:text-red-400' },
  };

  const handleSelect = (d: Difficulty) => {
    onChange(d);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={value ? 'secondary' : 'ghost'}
          size="sm"
          className={cn(
            'h-7 px-2 text-xs',
            value && difficultyStyles[value].bg,
            value && difficultyStyles[value].text
          )}
        >
          <Gauge className="w-3 h-3 mr-1" />
          {value ? value.charAt(0).toUpperCase() + value.slice(1) : 'Difficulty'}
          {value && (
            <X
              className="w-3 h-3 ml-1 hover:text-destructive"
              onClick={(e) => {
                e.stopPropagation();
                onChange(null);
              }}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-36 p-2" align="start">
        <div className="space-y-1">
          <Button
            variant="ghost"
            size="sm"
            className={cn('w-full justify-start text-xs', difficultyStyles.easy.text)}
            onClick={() => handleSelect('easy')}
          >
            <Gauge className="w-3 h-3 mr-2" />
            Easy
            {value === 'easy' && <Check className="w-3 h-3 ml-auto" />}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={cn('w-full justify-start text-xs', difficultyStyles.medium.text)}
            onClick={() => handleSelect('medium')}
          >
            <Gauge className="w-3 h-3 mr-2" />
            Medium
            {value === 'medium' && <Check className="w-3 h-3 ml-auto" />}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={cn('w-full justify-start text-xs', difficultyStyles.hard.text)}
            onClick={() => handleSelect('hard')}
          >
            <Gauge className="w-3 h-3 mr-2" />
            Hard
            {value === 'hard' && <Check className="w-3 h-3 ml-auto" />}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Tags Button with Popover (multi-select)
function TagsButton({
  value,
  onChange,
  tags,
  selectedTags,
}: {
  value: string[];
  onChange: (tagIds: string[]) => void;
  tags: TagType[];
  selectedTags: TagType[];
}) {
  const [open, setOpen] = useState(false);

  const toggleTag = (tagId: string) => {
    if (value.includes(tagId)) {
      onChange(value.filter(id => id !== tagId));
    } else {
      onChange([...value, tagId]);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={value.length > 0 ? 'secondary' : 'ghost'}
          size="sm"
          className="h-7 px-2 text-xs"
        >
          <Tag className="w-3 h-3 mr-1" />
          {selectedTags.length > 0 ? (
            <span className="flex items-center gap-1">
              {selectedTags.slice(0, 2).map(tag => (
                <span
                  key={tag.id}
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: tag.color }}
                />
              ))}
              {selectedTags.length > 2 && <span>+{selectedTags.length - 2}</span>}
            </span>
          ) : (
            'Tags'
          )}
          {value.length > 0 && (
            <X
              className="w-3 h-3 ml-1 hover:text-destructive"
              onClick={(e) => {
                e.stopPropagation();
                onChange([]);
              }}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-48 p-2" align="start">
        <div className="space-y-1 max-h-60 overflow-y-auto">
          {tags.length === 0 ? (
            <p className="text-xs text-muted-foreground px-2 py-1">No tags available</p>
          ) : (
            tags.map((tag) => (
              <Button
                key={tag.id}
                variant="ghost"
                size="sm"
                className="w-full justify-start text-xs"
                onClick={() => toggleTag(tag.id)}
              >
                <span
                  className="w-3 h-3 rounded-full mr-2 flex-shrink-0"
                  style={{ backgroundColor: tag.color }}
                />
                <span className="truncate">{tag.name}</span>
                {value.includes(tag.id) && <Check className="w-3 h-3 ml-auto" />}
              </Button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
