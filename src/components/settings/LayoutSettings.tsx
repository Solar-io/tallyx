'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  ArrowDownUp, Bell, Calendar, Check, ChevronRight, Clock, Filter, Flag, Folder, Gauge, Group,
  Hash, Plus, Repeat, SquareCheck, Star, TableProperties, Tag, Timer, type LucideIcon,
} from 'lucide-react';
import {
  ABOVE_IDS, COLUMN_IDS, DETAILS_MODES, PRESET_IDS, ROW_HEIGHTS, matchPreset,
  type AboveId, type ColumnId, type DetailsMode, type PresetId, type RowHeight,
} from '@/lib/layout';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';
import { cn } from '@/lib/utils';
import { LayoutPreview } from './LayoutPreview';
import { DetailsSketch, PresetSketch } from './LayoutSketch';

const PRESETS: Record<PresetId, { label: string; text: string }> = {
  simple: { label: 'Simple', text: 'A clean list: each task and when it is due.' },
  full: { label: 'Full', text: 'A table with every column, plus sorting, grouping and counts.' },
};

// The icons are the ones the task rows use.
const COLUMNS: Record<ColumnId, { label: string; icon: LucideIcon }> = {
  list: { label: 'List', icon: Folder },
  due: { label: 'Due date', icon: Calendar },
  time: { label: 'Due time', icon: Clock },
  duration: { label: 'Duration', icon: Timer },
  reminder: { label: 'Reminder', icon: Bell },
  repeat: { label: 'Repeat', icon: Repeat },
  difficulty: { label: 'Difficulty', icon: Gauge },
  tags: { label: 'Tags', icon: Tag },
  priority: { label: 'Priority', icon: Flag },
  important: { label: 'Important', icon: Star },
};

const ABOVE: Record<AboveId, { label: string; icon: LucideIcon }> = {
  breadcrumb: { label: 'Breadcrumb', icon: ChevronRight },
  newTask: { label: 'New task button', icon: Plus },
  counts: { label: 'Counts', icon: Hash },
  selectAll: { label: 'Select all', icon: SquareCheck },
  sort: { label: 'Sort', icon: ArrowDownUp },
  filter: { label: 'Filter', icon: Filter },
  group: { label: 'Group', icon: Group },
  headings: { label: 'Column headings', icon: TableProperties },
};

const ROWS: Record<RowHeight, string> = { compact: 'Compact', roomy: 'Roomy' };

const DETAILS: Record<DetailsMode, { label: string; text: string }> = {
  click: { label: 'Open when I click a task', text: 'The panel appears beside the list and closes again.' },
  always: { label: 'Always open', text: 'The panel stays beside the list. Needs a wide window.' },
  hidden: { label: 'Hidden', text: 'A click only highlights. Edit with the pencil, a double-click or Enter.' },
};

const noSubscription = () => () => {};

/**
 * Drawn in the browser only: the page is prerendered at build time, which knows neither this
 * device's layout nor today's date.
 */
export function LayoutSettings() {
  const inBrowser = useSyncExternalStore(noSubscription, () => true, () => false);
  return inBrowser ? <LayoutPicker /> : null;
}

function LayoutPicker() {
  const layout = useLayoutStore((s) => s.layout);
  const { applyPreset, setColumn, setAbove, setRows, setDetails } = useLayoutStore.getState();
  const preset = matchPreset(layout);

  const choosePreset = (id: PresetId) => {
    if (id === preset) return;
    applyPreset(id);
    // A preset replaces a mix somebody put together by hand, so offer it back.
    if (preset === null) {
      toast(`Layout set to ${PRESETS[id].label}.`, {
        action: { label: 'Undo', onClick: () => useLayoutStore.setState({ layout }) },
      });
    }
  };

  const chooseDetails = (mode: DetailsMode) => {
    setDetails(mode);
    // Otherwise the task that is open now would pop up again back in the list.
    if (mode === 'hidden') useUIStore.getState().closeDetailPanel();
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-lg font-semibold">Layout</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Pick what shows on screen. Changes apply right away, on this device only.
        </p>

        <div className="mt-4 grid grid-cols-2 gap-3">
          {PRESET_IDS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={preset === id}
              onClick={() => choosePreset(id)}
              className={cn(
                'flex flex-col rounded-xl border bg-card p-3 text-left transition-colors',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                preset === id ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-primary/50',
              )}
            >
              <PresetSketch preset={id} />
              <span className="mt-3 flex items-center gap-2">
                <span className="text-sm font-semibold">{PRESETS[id].label}</span>
                {preset === id && <Check className="h-4 w-4 text-primary" aria-hidden />}
              </span>
              <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground">{PRESETS[id].text}</span>
            </button>
          ))}
        </div>
        {preset === null && (
          <p className="mt-3 text-[13px] text-muted-foreground">You are using your own mix. Pick one above to start over.</p>
        )}
      </div>

      <Section title="Preview">
        <LayoutPreview />
      </Section>

      <Section title="On each task" text="The checkbox and title are always there. In a narrow window the title keeps its room, and some columns wait for a wider one.">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {COLUMN_IDS.map((id) => (
            <Toggle key={id} {...COLUMNS[id]} on={layout.columns[id]} onChange={(on) => setColumn(id, on)} />
          ))}
        </div>
      </Section>

      <Section title="Above the list">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {ABOVE_IDS.map((id) => (
            <Toggle key={id} {...ABOVE[id]} on={layout.above[id]} onChange={(on) => setAbove(id, on)} />
          ))}
        </div>
      </Section>

      <Section title="Row height">
        <div role="radiogroup" aria-label="Row height" className="inline-flex rounded-lg border border-border bg-card p-1">
          {ROW_HEIGHTS.map((id) => (
            <label
              key={id}
              className={cn(
                'cursor-pointer rounded-md px-4 py-1.5 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
                layout.rows === id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <input type="radio" name="layout-rows" className="sr-only" checked={layout.rows === id} onChange={() => setRows(id)} />
              {ROWS[id]}
            </label>
          ))}
        </div>
      </Section>

      <Section title="Task details" text="On a phone, tapping a task always opens its details as a page.">
        <div role="radiogroup" aria-label="Task details" className="grid gap-3 sm:grid-cols-3">
          {DETAILS_MODES.map((mode) => (
            <label
              key={mode}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-xl border bg-card p-3 transition-colors sm:block',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring',
                layout.details === mode ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-primary/50',
              )}
            >
              <input
                type="radio"
                name="layout-details"
                className="sr-only"
                aria-label={DETAILS[mode].label}
                checked={layout.details === mode}
                onChange={() => chooseDetails(mode)}
              />
              <span className="w-28 shrink-0 sm:block sm:w-auto"><DetailsSketch mode={mode} /></span>
              <span className="min-w-0 sm:mt-3 sm:block">
                <span className="flex items-center gap-2">
                  <span className="text-sm font-semibold">{DETAILS[mode].label}</span>
                  {layout.details === mode && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />}
                </span>
                <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground">{DETAILS[mode].text}</span>
              </span>
            </label>
          ))}
        </div>
      </Section>
    </div>
  );
}

function Section({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-sm font-semibold">{title}</h3>
      {text && <p className="mt-0.5 text-[13px] text-muted-foreground">{text}</p>}
      <div className="mt-2.5">{children}</div>
    </section>
  );
}

interface ToggleProps {
  label: string;
  icon: LucideIcon;
  on: boolean;
  onChange: (on: boolean) => void;
}

function Toggle({ label, icon: Icon, on, onChange }: ToggleProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={cn(
        'flex h-11 items-center gap-2 rounded-lg border px-3 text-left text-[13px] transition-colors sm:h-10',
        'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
        on
          ? 'border-primary/45 bg-primary/[0.07] text-foreground'
          : 'border-border bg-card text-muted-foreground hover:border-primary/45 hover:text-foreground',
      )}
    >
      <Icon className={cn('h-3.5 w-3.5 shrink-0', on && 'text-primary')} aria-hidden />
      <span className="min-w-0 flex-1 leading-tight">{label}</span>
      <span
        aria-hidden
        className={cn(
          'grid h-4 w-4 shrink-0 place-items-center rounded border',
          on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/50',
        )}
      >
        {on && <Check className="h-3 w-3" strokeWidth={3} />}
      </span>
    </button>
  );
}
