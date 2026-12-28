// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { applyThemeColors, clearThemeColors } from '@/lib/services/theme-applicator';
import { THEME_PRESETS } from '@/lib/themes';
import { ALL_THEME_TOKEN_KEYS, THEME_PRESET_IDS } from '@/types/theme';

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

const TEXT_PAIRS = [
  ['--foreground', '--background'], ['--muted-foreground', '--background'], ['--muted-foreground', '--muted'],
  ['--primary', '--background'], ['--primary-foreground', '--primary'], ['--accent-foreground', '--accent'],
  ['--secondary-foreground', '--secondary'], ['--destructive', '--background'], ['--destructive-foreground', '--destructive'],
  ['--sidebar-foreground', '--sidebar'], ['--sidebar-accent-foreground', '--sidebar-accent'],
];

afterEach(() => clearThemeColors());

describe('Honey theme', () => {
  it.each(['light', 'dark'] as const)('sets every token and its text is readable (%s)', (mode) => {
    const colors = THEME_PRESETS.honey.colors[mode];
    expect(Object.keys(colors).filter((key) => key !== '--sidebar-field').sort()).toEqual([...ALL_THEME_TOKEN_KEYS].sort());
    for (const [text, ground] of TEXT_PAIRS) {
      expect(contrast(colors[text], colors[ground]), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('marks only a light sidebar, and takes the mark off again', () => {
    const root = document.documentElement;
    applyThemeColors(THEME_PRESETS.honey.colors.light);
    expect(root.dataset.rail).toBe('light');
    applyThemeColors(THEME_PRESETS.honey.colors.dark);
    expect(root.dataset.rail).toBeUndefined();
    applyThemeColors(THEME_PRESETS.honey.colors.light);
    clearThemeColors();
    expect(root.dataset.rail).toBeUndefined();
    for (const id of THEME_PRESET_IDS.filter((id) => id !== 'honey')) {
      for (const mode of ['light', 'dark'] as const) {
        applyThemeColors(THEME_PRESETS[id].colors[mode]);
        expect(root.dataset.rail, `${id} ${mode}`).toBeUndefined();
      }
    }
  });
});
