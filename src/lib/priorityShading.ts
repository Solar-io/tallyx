/**
 * Priority row shading (Settings > Appearance > Priority Shading).
 *
 * How it reaches the screen, with no per-row store subscription:
 *   - <html data-pri-shade="high medium"> lists the priorities that are switched on, and
 *     --pri-shade-high / -medium / -low on <html> hold the colours picked.
 *   - A task row carries data-pri-row="<priority>" only while it is open and not selected
 *     (rowShadeKey below), so finished and selected rows keep their own look.
 *   - globals.css tints a row only when both match, at a fixed faint strength, so a change in
 *     Settings repaints every row at once and no colour choice can overpower the list.
 */
import type { Priority } from '@/types';
import {
  DEFAULT_PRIORITY_SHADING,
  SHADED_PRIORITIES,
  type PriorityShade,
  type PriorityShading,
  type ShadedPriority,
} from '@/types/theme';

const HEX6 = /^#[0-9a-f]{6}$/i;
const HEX3 = /^#[0-9a-f]{3}$/i;

/** A #rgb or #rrggbb colour as lowercase #rrggbb, or null when it is not one. */
export function toHex6(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (HEX6.test(v)) return v.toLowerCase();
  if (HEX3.test(v)) {
    const [, r, g, b] = v.toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function isShade(value: unknown): value is PriorityShade {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.enabled === 'boolean' && typeof v.color === 'string' && HEX6.test(v.color);
}

/** Strict check for a value sent to the server: all three priorities, each {enabled, #rrggbb}. */
export function isPriorityShading(value: unknown): value is PriorityShading {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return SHADED_PRIORITIES.every((p) => isShade(v[p]));
}

/**
 * Lenient read of a stored value (database column, localStorage, server reply): anything
 * missing or malformed falls back to that field's default, so an old row or an older client
 * always yields a complete setting. Returns a fresh object.
 */
export function normalizePriorityShading(value: unknown): PriorityShading {
  const src = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
  const out = {} as PriorityShading;
  for (const p of SHADED_PRIORITIES) {
    const def = DEFAULT_PRIORITY_SHADING[p];
    const raw = src[p] && typeof src[p] === 'object' ? (src[p] as Record<string, unknown>) : {};
    out[p] = {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : def.enabled,
      color: toHex6(raw.color) ?? def.color,
    };
  }
  return out;
}

/** True when every priority matches the defaults (hides "Reset to defaults"). */
export function isDefaultPriorityShading(shading: PriorityShading): boolean {
  return SHADED_PRIORITIES.every(
    (p) =>
      shading[p].enabled === DEFAULT_PRIORITY_SHADING[p].enabled &&
      shading[p].color.toLowerCase() === DEFAULT_PRIORITY_SHADING[p].color,
  );
}

/**
 * The data-pri-row value for a task row, or null for no shading. Finished rows are left
 * plain (the priority no longer needs attention), and selected rows keep the selection colour.
 */
export function rowShadeKey(
  priority: Priority | string | null | undefined,
  state: { isCompleted?: boolean; isSelected?: boolean },
): ShadedPriority | null {
  if (state.isCompleted || state.isSelected) return null;
  return (SHADED_PRIORITIES as readonly string[]).includes(priority ?? '')
    ? (priority as ShadedPriority)
    : null;
}

/** The <html> attribute and custom properties that switch shading on, per priority. */
export function priorityShadingRootStyle(shading: PriorityShading): {
  enabledList: string;
  vars: Record<`--pri-shade-${ShadedPriority}`, string>;
} {
  return {
    enabledList: SHADED_PRIORITIES.filter((p) => shading[p].enabled).join(' '),
    vars: {
      '--pri-shade-high': shading.high.color,
      '--pri-shade-medium': shading.medium.color,
      '--pri-shade-low': shading.low.color,
    },
  };
}

/** Write the shading setting onto <html>. Cheap and idempotent; called on every change. */
export function applyPriorityShading(shading: PriorityShading, root: HTMLElement = document.documentElement): void {
  const { enabledList, vars } = priorityShadingRootStyle(shading);
  root.setAttribute('data-pri-shade', enabledList);
  for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
}
