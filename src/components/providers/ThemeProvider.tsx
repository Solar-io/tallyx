'use client';

import * as React from 'react';
import { ThemeProvider as NextThemesProvider, useTheme as useNextTheme } from 'next-themes';
import { useThemeStore } from '@/stores/themeStore';
import { applyThemeColors, clearThemeColors } from '@/lib/services/theme-applicator';
import { applyPriorityShading } from '@/lib/priorityShading';

type ThemeProviderProps = {
  children: React.ReactNode;
  attribute?: 'class' | 'data-theme';
  defaultTheme?: string;
  enableSystem?: boolean;
  disableTransitionOnChange?: boolean;
  storageKey?: string;
};

export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      {...props}
    >
      <ThemeColorApplicator />
      {children}
    </NextThemesProvider>
  );
}

/**
 * Internal component that listens to theme store changes and
 * applies CSS variable overrides to the document root.
 */
function ThemeColorApplicator() {
  const { resolvedTheme } = useNextTheme();
  const getActiveColors = useThemeStore((s) => s.getActiveColors);
  const setResolvedMode = useThemeStore((s) => s.setResolvedMode);
  const activePreset = useThemeStore((s) => s.activePreset);
  const activeCustomThemeId = useThemeStore((s) => s.activeCustomThemeId);
  const priorityShading = useThemeStore((s) => s.priorityShading);

  // Sync resolved theme (light/dark) from next-themes into our store
  React.useEffect(() => {
    if (resolvedTheme === 'dark' || resolvedTheme === 'light') {
      setResolvedMode(resolvedTheme);
    }
  }, [resolvedTheme, setResolvedMode]);

  // Apply theme colors whenever the active theme or resolved mode changes
  // Note: Theme colors are applied after hydration, which may cause a brief
  // flash of default colors on initial load. For a single-user local app this
  // is acceptable. A blocking <script> in the HTML head could eliminate it.
  React.useEffect(() => {
    const colors = getActiveColors();
    if (Object.keys(colors).length === 0) {
      // Default preset -- clear overrides, use globals.css values
      clearThemeColors();
    } else {
      applyThemeColors(colors);
    }
  }, [activePreset, activeCustomThemeId, resolvedTheme, getActiveColors]);

  // Priority row shading lives on <html> (attribute + colour vars), so every task row repaints
  // the moment a toggle or colour changes in Settings, with no per-row subscription.
  React.useEffect(() => {
    applyPriorityShading(priorityShading);
  }, [priorityShading]);

  return null; // This component renders nothing
}

// Export useTheme for components
export { useNextTheme as useTheme };
