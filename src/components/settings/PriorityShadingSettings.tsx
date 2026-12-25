'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Flag } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { useThemeStore } from '@/stores/themeStore';
import { isDefaultPriorityShading, toHex6 } from '@/lib/priorityShading';
import { cn } from '@/lib/utils';
import {
  DEFAULT_PRIORITY_SHADING,
  SHADED_PRIORITIES,
  type PriorityShading,
  type ShadedPriority,
} from '@/types/theme';

/** How long a colour has to sit still before it is saved (dragging the picker fires per pixel). */
export const SHADING_SAVE_DELAY_MS = 400;

const LABELS: Record<ShadedPriority, string> = { high: 'High', medium: 'Medium', low: 'Low' };

// The flag colours the task table uses, so each line reads as the same priority as its rows.
const FLAG_VARS: Record<ShadedPriority, string> = {
  high: 'var(--pri-high)',
  medium: 'var(--pri-med)',
  low: 'var(--pri-low)',
};

// Sample titles for the preview rows (what a row of that priority looks like, not real tasks).
const SAMPLE_TITLES: Record<ShadedPriority, string> = {
  high: 'Send Q4 estimated tax payment',
  medium: 'Book dentist cleaning',
  low: 'Order replacement furnace filter',
};

interface PriorityShadingSettingsProps {
  /** Persist the whole setting (server mode PUTs it; device mode keeps it in the theme store). */
  onSave: (shading: PriorityShading) => void;
}

export function PriorityShadingSettings({ onSave }: PriorityShadingSettingsProps) {
  const shading = useThemeStore((s) => s.priorityShading);
  const setPriorityShade = useThemeStore((s) => s.setPriorityShade);
  const setPriorityShading = useThemeStore((s) => s.setPriorityShading);

  // The store updates at once (rows repaint live); the save waits for the picker to settle.
  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const saveNow = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    onSaveRef.current(useThemeStore.getState().priorityShading);
  }, []);

  const saveSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(saveNow, SHADING_SAVE_DELAY_MS);
  }, [saveNow]);

  // Leaving the page with a colour change still pending saves it rather than dropping it.
  useEffect(
    () => () => {
      if (timer.current) saveNow();
    },
    [saveNow],
  );

  const handleToggle = (priority: ShadedPriority, enabled: boolean) => {
    setPriorityShade(priority, { enabled });
    saveNow();
  };

  const handleColor = (priority: ShadedPriority, color: string) => {
    setPriorityShade(priority, { color });
    saveSoon();
  };

  const handleReset = () => {
    setPriorityShading(DEFAULT_PRIORITY_SHADING);
    saveNow();
  };

  return (
    <section aria-labelledby="priority-shading-heading">
      <div className="mb-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="priority-shading-heading" className="text-lg font-semibold">
            Priority Shading
          </h2>
          {!isDefaultPriorityShading(shading) && (
            <button
              type="button"
              onClick={handleReset}
              className="shrink-0 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              Reset to defaults
            </button>
          )}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Tint task rows by priority. The tint stays faint whatever color you pick, and finished or
          selected rows are never tinted.
        </p>
      </div>

      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
        {SHADED_PRIORITIES.map((priority) => (
          <ShadeLine
            key={priority}
            priority={priority}
            enabled={shading[priority].enabled}
            color={shading[priority].color}
            onToggle={(on) => handleToggle(priority, on)}
            onColor={(c) => handleColor(priority, c)}
          />
        ))}
      </ul>
    </section>
  );
}

interface ShadeLineProps {
  priority: ShadedPriority;
  enabled: boolean;
  color: string;
  onToggle: (enabled: boolean) => void;
  onColor: (color: string) => void;
}

function ShadeLine({ priority, enabled, color, onToggle, onColor }: ShadeLineProps) {
  const label = LABELS[priority];
  const [draft, setDraft] = useState(color);
  useEffect(() => setDraft(color), [color]);

  const handleHexChange = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value.trim();
    setDraft(raw);
    const hex = toHex6(raw.startsWith('#') ? raw : `#${raw}`);
    if (hex && raw.replace('#', '').length === 6) onColor(hex);
  };

  return (
    <li
      className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 px-3 py-3 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto] sm:gap-x-4 sm:px-4"
      data-testid={`shade-line-${priority}`}
    >
      {/* Priority name, with the flag colour its rows use */}
      <div className="flex items-center gap-2 text-sm font-medium">
        <Flag className="h-3.5 w-3.5 shrink-0" style={{ color: FLAG_VARS[priority] }} aria-hidden />
        {label}
      </div>

      {/* Preview: a row drawn exactly as the task list draws it, through the same CSS */}
      <div
        aria-hidden
        data-pri-row={priority}
        data-testid={`shade-preview-${priority}`}
        className="col-span-2 row-start-2 flex h-8 min-w-0 items-center gap-2.5 rounded-md border border-border/70 px-3 text-sm transition-colors sm:col-span-1 sm:row-start-auto"
      >
        <span className="h-3.5 w-3.5 shrink-0 rounded-full border-[1.5px] border-muted-foreground/60" />
        <span className="truncate">{SAMPLE_TITLES[priority]}</span>
        <Flag className="ml-auto h-3 w-3 shrink-0" style={{ color: FLAG_VARS[priority] }} />
      </div>

      {/* Colour + on/off */}
      <div className="flex items-center justify-end gap-2">
        <label
          className={cn(
            'relative h-7 w-7 shrink-0 cursor-pointer overflow-hidden rounded-md border border-border',
            'focus-within:ring-2 focus-within:ring-ring/50',
            !enabled && 'cursor-not-allowed opacity-40',
          )}
          style={{ backgroundColor: color }}
          title={enabled ? `Pick the ${label.toLowerCase()} priority color` : undefined}
        >
          <input
            type="color"
            value={color}
            disabled={!enabled}
            onChange={(e) => onColor(e.target.value)}
            aria-label={`${label} priority shade color`}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
        </label>
        <input
          type="text"
          value={draft}
          disabled={!enabled}
          onChange={handleHexChange}
          onBlur={() => setDraft(color)}
          spellCheck={false}
          maxLength={7}
          aria-label={`${label} priority shade hex value`}
          className={cn(
            'h-7 w-[5.25rem] rounded-md border border-input bg-transparent px-2 font-mono text-xs',
            'outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50',
            'disabled:cursor-not-allowed disabled:opacity-40',
          )}
        />
        <Switch
          checked={enabled}
          onCheckedChange={onToggle}
          aria-label={`Shade ${label.toLowerCase()} priority rows`}
          className="ml-1"
        />
      </div>
    </li>
  );
}
