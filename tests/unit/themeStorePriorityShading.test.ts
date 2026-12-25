// @vitest-environment jsdom
/**
 * The theme store keeps priority shading for device mode (localStorage, key 'tallyx-theme') and
 * takes the server's copy in server mode. Covers: defaults, the setters, what is persisted, and
 * reading a browser that saved before the setting existed.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useThemeStore } from '@/stores/themeStore';
import { DEFAULT_APPEARANCE_SETTINGS } from '@/types/theme';

const KEY = 'tallyx-theme';
const initial = useThemeStore.getInitialState();

function persisted() {
  return JSON.parse(localStorage.getItem(KEY) ?? 'null')?.state;
}

beforeEach(() => {
  localStorage.clear();
  useThemeStore.setState(initial, true);
});

describe('theme store: priority shading', () => {
  it('starts with the defaults', () => {
    expect(useThemeStore.getState().priorityShading).toEqual({
      high: { enabled: true, color: '#dc2626' },
      medium: { enabled: true, color: '#f97316' },
      low: { enabled: false, color: '#0ea5e9' },
    });
  });

  it('setPriorityShade changes one priority and persists the whole setting', () => {
    useThemeStore.getState().setPriorityShade('medium', { enabled: false });
    useThemeStore.getState().setPriorityShade('low', { enabled: true, color: '#7C3AED' });

    const expected = {
      high: { enabled: true, color: '#dc2626' },
      medium: { enabled: false, color: '#f97316' },
      low: { enabled: true, color: '#7c3aed' },
    };
    expect(useThemeStore.getState().priorityShading).toEqual(expected);
    expect(persisted().priorityShading).toEqual(expected);
  });

  it('ignores a colour that is not a hex colour, and expands #rgb', () => {
    useThemeStore.getState().setPriorityShade('high', { color: 'tomato' });
    expect(useThemeStore.getState().priorityShading.high.color).toBe('#dc2626');
    useThemeStore.getState().setPriorityShade('high', { color: '#ABC' });
    expect(useThemeStore.getState().priorityShading.high.color).toBe('#aabbcc');
  });

  it('setPriorityShading (reset) replaces everything with a normalised copy', () => {
    useThemeStore.getState().setPriorityShade('high', { enabled: false, color: '#000000' });
    useThemeStore.getState().setPriorityShading(DEFAULT_APPEARANCE_SETTINGS.priorityShading);
    expect(useThemeStore.getState().priorityShading.high).toEqual({ enabled: true, color: '#dc2626' });
    expect(useThemeStore.getState().priorityShading).not.toBe(DEFAULT_APPEARANCE_SETTINGS.priorityShading);
  });

  it('a browser that saved before priority shading existed gets the defaults and keeps its other settings', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        state: { colorMode: 'dark', activePreset: 'ocean', activeCustomThemeId: null, customThemes: [] },
        version: 3,
      }),
    );
    await useThemeStore.persist.rehydrate();
    const s = useThemeStore.getState();
    expect(s.colorMode).toBe('dark');
    expect(s.activePreset).toBe('ocean');
    expect(s.priorityShading).toEqual({
      high: { enabled: true, color: '#dc2626' },
      medium: { enabled: true, color: '#f97316' },
      low: { enabled: false, color: '#0ea5e9' },
    });
  });

  it('a saved setting survives a reload; a malformed field falls back on its own', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        state: {
          colorMode: 'light', activePreset: 'tallyx-slate', activeCustomThemeId: null, customThemes: [],
          priorityShading: { high: { enabled: false, color: '#e11d48' }, medium: { enabled: true, color: 'bad' }, low: 7 },
        },
        version: 3,
      }),
    );
    await useThemeStore.persist.rehydrate();
    expect(useThemeStore.getState().priorityShading).toEqual({
      high: { enabled: false, color: '#e11d48' },
      medium: { enabled: true, color: '#f97316' },
      low: { enabled: false, color: '#0ea5e9' },
    });
  });

  it('initFromServer takes the server copy, and defaults when the server sent none', () => {
    useThemeStore.getState().initFromServer({
      ...DEFAULT_APPEARANCE_SETTINGS,
      priorityShading: {
        high: { enabled: true, color: '#be123c' },
        medium: { enabled: false, color: '#f97316' },
        low: { enabled: true, color: '#0ea5e9' },
      },
    });
    expect(useThemeStore.getState().priorityShading.high.color).toBe('#be123c');
    expect(useThemeStore.getState().priorityShading.medium.enabled).toBe(false);

    const { priorityShading: _omit, ...older } = DEFAULT_APPEARANCE_SETTINGS;
    void _omit;
    useThemeStore.getState().initFromServer(older as typeof DEFAULT_APPEARANCE_SETTINGS);
    expect(useThemeStore.getState().priorityShading).toEqual(DEFAULT_APPEARANCE_SETTINGS.priorityShading);
  });
});
