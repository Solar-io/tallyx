import type { ThemeColors } from '@/types/theme';
import { ALL_THEME_TOKEN_KEYS } from '@/types/theme';

function isLight(hex: string | undefined): boolean {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((part) => parseInt(part, 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150;
}

/**
 * Apply a set of CSS variable overrides to the document root.
 * Pass an empty object to clear all overrides (revert to globals.css values).
 */
export function applyThemeColors(colors: ThemeColors): void {
  const root = document.documentElement;

  // First, remove all theme overrides (CSS variables set by previous theme)
  clearThemeColors();

  // Then set the new values
  for (const [key, value] of Object.entries(colors)) {
    if (key.startsWith('--') && value) {
      root.style.setProperty(key, value);
    }
  }

  // Derive workspace accent from primary
  const primary = colors['--primary'];
  if (primary) {
    root.style.setProperty('--workspace-accent', primary);
  }

  // The sidebar was drawn for a dark ground (white marks). A light one needs the other rules.
  if (isLight(colors['--sidebar'])) root.dataset.rail = 'light';
}

/**
 * Clear all runtime CSS variable overrides.
 * This restores the globals.css values.
 * Only removes theme-specific CSS variables, not all custom properties.
 */
export function clearThemeColors(): void {
  const root = document.documentElement;

  // Only remove theme-specific CSS variables to avoid breaking other libraries
  for (const key of ALL_THEME_TOKEN_KEYS) {
    root.style.removeProperty(key);
  }

  root.style.removeProperty('--workspace-accent');
  root.style.removeProperty('--sidebar-field');
  delete root.dataset.rail;
}
