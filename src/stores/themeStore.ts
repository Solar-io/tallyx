import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type {
  AppearanceSettings,
  ColorMode,
  ThemePresetId,
  CustomTheme,
  ThemeColors,
  PriorityShade,
  PriorityShading,
  ShadedPriority,
} from '@/types/theme';
import { DEFAULT_PRIORITY_SHADING } from '@/types/theme';
import { THEME_PRESETS } from '@/lib/themes';
import { normalizePriorityShading, toHex6 } from '@/lib/priorityShading';

interface ThemeState {
  // Settings
  colorMode: ColorMode;
  activePreset: ThemePresetId;
  activeCustomThemeId: string | null;
  customThemes: CustomTheme[];
  priorityShading: PriorityShading;

  // Derived
  resolvedMode: 'light' | 'dark';  // Resolved from colorMode + system preference

  // Loaded from server?
  initialized: boolean;

  // Actions
  setColorMode: (mode: ColorMode) => void;
  setActivePreset: (id: ThemePresetId) => void;
  setActiveCustomTheme: (id: string | null) => void;
  addCustomTheme: (theme: CustomTheme) => void;
  updateCustomTheme: (theme: CustomTheme) => void;
  deleteCustomTheme: (id: string) => void;
  setResolvedMode: (mode: 'light' | 'dark') => void;
  setPriorityShade: (priority: ShadedPriority, patch: Partial<PriorityShade>) => void;
  setPriorityShading: (shading: PriorityShading) => void;
  initFromServer: (settings: AppearanceSettings) => void;

  // Get active theme colors for current resolved mode
  getActiveColors: () => ThemeColors;
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      colorMode: 'system',
      activePreset: 'tallyx-slate',
      activeCustomThemeId: null,
      customThemes: [],
      priorityShading: DEFAULT_PRIORITY_SHADING,
      resolvedMode: 'light',
      initialized: false,

      setColorMode: (mode) => set({ colorMode: mode }),
      setActivePreset: (id) => set({ activePreset: id, activeCustomThemeId: null }),
      setActiveCustomTheme: (id) => set({ activeCustomThemeId: id }),

      addCustomTheme: (theme) => set((state) => ({
        customThemes: [...state.customThemes, theme],
      })),

      updateCustomTheme: (theme) => set((state) => ({
        customThemes: state.customThemes.map((t) =>
          t.id === theme.id ? theme : t
        ),
      })),

      deleteCustomTheme: (id) => set((state) => ({
        customThemes: state.customThemes.filter((t) => t.id !== id),
        activeCustomThemeId: state.activeCustomThemeId === id ? null : state.activeCustomThemeId,
      })),

      setResolvedMode: (mode) => set({ resolvedMode: mode }),

      setPriorityShade: (priority, patch) => set((state) => {
        const current = state.priorityShading[priority];
        const color = patch.color === undefined ? current.color : toHex6(patch.color);
        if (color === null) return {}; // not a colour: ignore rather than store junk
        return {
          priorityShading: {
            ...state.priorityShading,
            [priority]: { enabled: patch.enabled ?? current.enabled, color },
          },
        };
      }),

      setPriorityShading: (shading) => set({ priorityShading: normalizePriorityShading(shading) }),

      initFromServer: (settings) => set({
        colorMode: settings.colorMode,
        activePreset: settings.activePreset,
        activeCustomThemeId: settings.activeCustomThemeId,
        customThemes: settings.customThemes,
        priorityShading: normalizePriorityShading(settings.priorityShading),
        initialized: true,
      }),

      getActiveColors: () => {
        const state = get();
        const mode = state.resolvedMode;

        // Check for active custom theme first
        if (state.activeCustomThemeId) {
          const custom = state.customThemes.find((t) => t.id === state.activeCustomThemeId);
          if (custom) {
            return mode === 'dark' ? custom.dark : custom.light;
          }
        }

        // Fall back to preset
        const preset = THEME_PRESETS[state.activePreset];
        if (!preset) {
          return {};  // Default = no overrides
        }
        return mode === 'dark' ? preset.colors.dark : preset.colors.light;
      },
    }),
    {
      name: 'tallyx-theme',
      // v3 bump forces the default preset to become 'tallyx-slate' for every
      // previously-persisted client (v2 only migrated the `default` case;
      // live-DOM testing in 2026-04 still surfaced the old blue accent for
      // some sessions, so v3 re-runs the rewrite and also clears any stale
      // active custom-theme reference so we fall back cleanly to the preset).
      version: 3,
      migrate: (persistedState) => {
        const s = (persistedState as Partial<ThemeState>) ?? {};
        const next: Partial<ThemeState> = { ...s };
        if (!next.activePreset || next.activePreset === 'default') {
          next.activePreset = 'tallyx-slate';
          // If a stale custom theme was selected, also drop it so the preset
          // actually takes effect.
          next.activeCustomThemeId = null;
        }
        return next as ThemeState;
      },
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        colorMode: state.colorMode,
        activePreset: state.activePreset,
        activeCustomThemeId: state.activeCustomThemeId,
        customThemes: state.customThemes,
        priorityShading: state.priorityShading,
      }),
      // Shallow merge, except priorityShading, which is normalised so a browser that saved
      // before it existed (or saved a malformed value) gets the defaults per field.
      merge: (persistedState, currentState) => {
        const persisted = (persistedState as Partial<ThemeState>) ?? {};
        return {
          ...currentState,
          ...persisted,
          priorityShading: normalizePriorityShading(persisted.priorityShading),
        };
      },
    }
  )
);
