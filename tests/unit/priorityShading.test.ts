// @vitest-environment jsdom
/**
 * Priority row shading: the requested defaults, the lenient read of stored values, the strict
 * check the server applies, which rows get shaded, and what lands on <html>.
 */
import { describe, expect, it } from 'vitest';
import {
  applyPriorityShading,
  isDefaultPriorityShading,
  isPriorityShading,
  normalizePriorityShading,
  priorityShadingRootStyle,
  rowShadeKey,
  toHex6,
} from '@/lib/priorityShading';
import { DEFAULT_APPEARANCE_SETTINGS, DEFAULT_PRIORITY_SHADING } from '@/types/theme';

describe('defaults', () => {
  it('high faint red on, medium faint orange on, low blue off', () => {
    expect(DEFAULT_PRIORITY_SHADING).toEqual({
      high: { enabled: true, color: '#dc2626' },
      medium: { enabled: true, color: '#f97316' },
      low: { enabled: false, color: '#0ea5e9' },
    });
    expect(DEFAULT_APPEARANCE_SETTINGS.priorityShading).toEqual(DEFAULT_PRIORITY_SHADING);
  });
});

describe('toHex6', () => {
  it('accepts #rrggbb and #rgb, lowercases, rejects the rest', () => {
    expect(toHex6('#DC2626')).toBe('#dc2626');
    expect(toHex6(' #abc ')).toBe('#aabbcc');
    expect(toHex6('dc2626')).toBeNull();
    expect(toHex6('#dc26')).toBeNull();
    expect(toHex6('red')).toBeNull();
    expect(toHex6(42)).toBeNull();
  });
});

describe('normalizePriorityShading', () => {
  it('turns a missing value (old row, old browser) into the defaults', () => {
    expect(normalizePriorityShading(null)).toEqual(DEFAULT_PRIORITY_SHADING);
    expect(normalizePriorityShading(undefined)).toEqual(DEFAULT_PRIORITY_SHADING);
    expect(normalizePriorityShading('[]')).toEqual(DEFAULT_PRIORITY_SHADING);
    expect(normalizePriorityShading([])).toEqual(DEFAULT_PRIORITY_SHADING);
  });

  it('keeps valid fields and falls back per field for the rest', () => {
    expect(
      normalizePriorityShading({
        high: { enabled: false, color: '#E11D48' },
        medium: { enabled: 'yes', color: 'orange' },
        low: { enabled: true },
        extra: { enabled: true, color: '#000000' },
      }),
    ).toEqual({
      high: { enabled: false, color: '#e11d48' },
      medium: { enabled: true, color: '#f97316' },
      low: { enabled: true, color: '#0ea5e9' },
    });
  });

  it('returns a fresh object, never the shared defaults', () => {
    const out = normalizePriorityShading(null);
    out.high.enabled = false;
    expect(DEFAULT_PRIORITY_SHADING.high.enabled).toBe(true);
  });
});

describe('isPriorityShading (server-side check)', () => {
  it('accepts a complete setting', () => {
    expect(isPriorityShading(DEFAULT_PRIORITY_SHADING)).toBe(true);
    expect(isPriorityShading({ ...DEFAULT_PRIORITY_SHADING, low: { enabled: true, color: '#7C3AED' } })).toBe(true);
  });

  it('rejects partial, wrongly typed or non-hex values', () => {
    expect(isPriorityShading(null)).toBe(false);
    expect(isPriorityShading([])).toBe(false);
    expect(isPriorityShading({ high: DEFAULT_PRIORITY_SHADING.high })).toBe(false);
    expect(isPriorityShading({ ...DEFAULT_PRIORITY_SHADING, high: { enabled: 'true', color: '#dc2626' } })).toBe(false);
    expect(isPriorityShading({ ...DEFAULT_PRIORITY_SHADING, high: { enabled: true, color: 'red' } })).toBe(false);
    expect(isPriorityShading({ ...DEFAULT_PRIORITY_SHADING, high: { enabled: true, color: '#abc' } })).toBe(false);
  });
});

describe('isDefaultPriorityShading', () => {
  it('is true only when every priority matches', () => {
    expect(isDefaultPriorityShading(normalizePriorityShading(null))).toBe(true);
    expect(isDefaultPriorityShading({ ...DEFAULT_PRIORITY_SHADING, low: { enabled: true, color: '#0ea5e9' } })).toBe(false);
    expect(isDefaultPriorityShading({ ...DEFAULT_PRIORITY_SHADING, high: { enabled: true, color: '#e11d48' } })).toBe(false);
  });
});

describe('rowShadeKey (which rows carry data-pri-row)', () => {
  it('open rows of high, medium and low', () => {
    expect(rowShadeKey('high', {})).toBe('high');
    expect(rowShadeKey('medium', { isCompleted: false, isSelected: false })).toBe('medium');
    expect(rowShadeKey('low', {})).toBe('low');
  });

  it('never: no priority, finished, or selected', () => {
    expect(rowShadeKey('none', {})).toBeNull();
    expect(rowShadeKey(null, {})).toBeNull();
    expect(rowShadeKey(undefined, {})).toBeNull();
    expect(rowShadeKey('high', { isCompleted: true })).toBeNull();
    expect(rowShadeKey('high', { isSelected: true })).toBeNull();
  });
});

describe('root style', () => {
  it('lists only the priorities that are on, and always sets all three colours', () => {
    expect(priorityShadingRootStyle(DEFAULT_PRIORITY_SHADING)).toEqual({
      enabledList: 'high medium',
      vars: { '--pri-shade-high': '#dc2626', '--pri-shade-medium': '#f97316', '--pri-shade-low': '#0ea5e9' },
    });
    const allOff = normalizePriorityShading({
      high: { enabled: false }, medium: { enabled: false }, low: { enabled: false },
    });
    expect(priorityShadingRootStyle(allOff).enabledList).toBe('');
  });

  it('applyPriorityShading writes the attribute and vars onto the element', () => {
    const root = document.createElement('html');
    applyPriorityShading(
      { high: { enabled: false, color: '#e11d48' }, medium: { enabled: true, color: '#f97316' }, low: { enabled: true, color: '#7c3aed' } },
      root,
    );
    expect(root.getAttribute('data-pri-shade')).toBe('medium low');
    expect(root.style.getPropertyValue('--pri-shade-high')).toBe('#e11d48');
    expect(root.style.getPropertyValue('--pri-shade-low')).toBe('#7c3aed');

    applyPriorityShading(DEFAULT_PRIORITY_SHADING, root);
    expect(root.getAttribute('data-pri-shade')).toBe('high medium');
    expect(root.style.getPropertyValue('--pri-shade-high')).toBe('#dc2626');
  });
});
