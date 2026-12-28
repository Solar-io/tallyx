// Color mode: light, dark, or follow system
export const COLOR_MODE_OPTIONS = ['light', 'dark', 'system'] as const;
export type ColorMode = (typeof COLOR_MODE_OPTIONS)[number];

// Built-in theme preset identifiers
export const THEME_PRESET_IDS = ['tallyx-slate', 'default', 'ocean', 'dusk', 'rosewood', 'arctic', 'honey'] as const;
export type ThemePresetId = (typeof THEME_PRESET_IDS)[number];

// A set of CSS variable values (keys are CSS custom property names like "--background")
// Values are hex color strings (#rrggbb)
export type ThemeColors = Record<string, string>;

// A theme preset has light and dark variants
export interface ThemeVariants {
  light: ThemeColors;
  dark: ThemeColors;
}

// Built-in preset metadata
export interface ThemePreset {
  id: ThemePresetId;
  name: string;
  description: string;
  colors: ThemeVariants;
}

// User-created custom theme
export interface CustomTheme {
  id: string;        // UUID
  name: string;
  light: ThemeColors;
  dark: ThemeColors;
  createdAt: string;  // ISO 8601
  updatedAt: string;  // ISO 8601
}

// Priorities whose task rows can be shaded ('none' never is)
export const SHADED_PRIORITIES = ['high', 'medium', 'low'] as const;
export type ShadedPriority = (typeof SHADED_PRIORITIES)[number];

// One priority's row shading: on/off and the colour picked (#rrggbb, lowercase).
// The colour is always drawn as a faint tint (see globals.css), never at full strength.
export interface PriorityShade {
  enabled: boolean;
  color: string;
}
export type PriorityShading = Record<ShadedPriority, PriorityShade>;

// Defaults: high faint red, medium faint orange, low off (blue, matching its flag)
export const DEFAULT_PRIORITY_SHADING: PriorityShading = {
  high: { enabled: true, color: '#dc2626' },
  medium: { enabled: true, color: '#f97316' },
  low: { enabled: false, color: '#0ea5e9' },
};

// Complete appearance settings (persisted)
export interface AppearanceSettings {
  colorMode: ColorMode;
  activePreset: ThemePresetId;
  activeCustomThemeId: string | null;  // If set, overrides activePreset
  customThemes: CustomTheme[];
  priorityShading: PriorityShading;
}

// Default appearance settings
export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  colorMode: 'system',
  activePreset: 'tallyx-slate',
  activeCustomThemeId: null,
  customThemes: [],
  priorityShading: DEFAULT_PRIORITY_SHADING,
};

// Token groups for the theme builder UI
// Matches the CSS variables defined in globals.css
export const THEME_TOKEN_GROUPS = {
  base: {
    label: 'Base Colors',
    tokens: [
      { key: '--background', label: 'Background' },
      { key: '--foreground', label: 'Foreground' },
      { key: '--card', label: 'Card' },
      { key: '--card-foreground', label: 'Card Text' },
      { key: '--popover', label: 'Popover' },
      { key: '--popover-foreground', label: 'Popover Text' },
    ],
  },
  primary: {
    label: 'Primary Colors',
    tokens: [
      { key: '--primary', label: 'Primary' },
      { key: '--primary-foreground', label: 'Primary Text' },
    ],
  },
  secondary: {
    label: 'Secondary Colors',
    tokens: [
      { key: '--secondary', label: 'Secondary' },
      { key: '--secondary-foreground', label: 'Secondary Text' },
      { key: '--muted', label: 'Muted' },
      { key: '--muted-foreground', label: 'Muted Text' },
      { key: '--accent', label: 'Accent' },
      { key: '--accent-foreground', label: 'Accent Text' },
    ],
  },
  borders: {
    label: 'Borders & Inputs',
    tokens: [
      { key: '--border', label: 'Border' },
      { key: '--input', label: 'Input' },
      { key: '--ring', label: 'Focus Ring' },
    ],
  },
  destructive: {
    label: 'Destructive',
    tokens: [
      { key: '--destructive', label: 'Destructive' },
      { key: '--destructive-foreground', label: 'Destructive Text' },
    ],
  },
  sidebar: {
    label: 'Sidebar',
    tokens: [
      { key: '--sidebar', label: 'Background' },
      { key: '--sidebar-foreground', label: 'Text' },
      { key: '--sidebar-primary', label: 'Primary' },
      { key: '--sidebar-primary-foreground', label: 'Primary Text' },
      { key: '--sidebar-accent', label: 'Accent' },
      { key: '--sidebar-accent-foreground', label: 'Accent Text' },
      { key: '--sidebar-border', label: 'Border' },
      { key: '--sidebar-ring', label: 'Ring' },
    ],
  },
  charts: {
    label: 'Charts',
    tokens: [
      { key: '--chart-1', label: 'Chart 1' },
      { key: '--chart-2', label: 'Chart 2' },
      { key: '--chart-3', label: 'Chart 3' },
      { key: '--chart-4', label: 'Chart 4' },
      { key: '--chart-5', label: 'Chart 5' },
    ],
  },
  workspace: {
    label: 'Workspace',
    tokens: [
      { key: '--workspace-star', label: 'Star' },
    ],
  },
} as const;

// Flat list of all token keys for validation
export const ALL_THEME_TOKEN_KEYS = Object.values(THEME_TOKEN_GROUPS)
  .flatMap((group) => group.tokens.map((t) => t.key));
