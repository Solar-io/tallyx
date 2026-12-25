import type { ThemeColors } from '@/types/theme';
import { ALL_THEME_TOKEN_KEYS } from '@/types/theme';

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
}
