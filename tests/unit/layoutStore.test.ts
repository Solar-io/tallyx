// @vitest-environment jsdom
/**
 * Settings > Layout, the saved part: which layout somebody starts with, and that a choice sticks.
 * New users start simple. Anybody who already used Tallyx keeps the full table.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYOUT_PRESETS, matchPreset, normalizeLayout, type Layout } from '@/lib/layout';
import { seedLayout, useLayoutStore } from '@/stores/layoutStore';

const saved = () => JSON.parse(localStorage.getItem('tallyx-layout')!) as {
  state: { layout: Layout }; version: number;
};
const on = (flags: Record<string, boolean>) => Object.keys(flags).filter((k) => flags[k]);

/** What a page load does: the module runs again and reads whatever this browser holds. */
async function reload() {
  vi.resetModules();
  return (await import('@/stores/layoutStore')).useLayoutStore;
}

beforeEach(() => {
  localStorage.clear();
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  localStorage.clear(); // setState saved it again
});

describe('the two presets', () => {
  it('Simple is a title and a due date, with nothing above the list', () => {
    const { simple } = LAYOUT_PRESETS;
    expect(on(simple.columns)).toEqual(['due', 'time']);
    expect(on(simple.above)).toEqual([]);
    expect(simple.rows).toBe('roomy');
    expect(simple.details).toBe('click');
  });

  it('Full has every column and every control', () => {
    const { full } = LAYOUT_PRESETS;
    expect(on(full.columns)).toEqual([
      'list', 'due', 'time', 'duration', 'reminder', 'repeat', 'difficulty', 'tags', 'priority', 'important',
    ]);
    expect(on(full.above)).toEqual([
      'breadcrumb', 'newTask', 'counts', 'selectAll', 'sort', 'filter', 'group', 'headings',
    ]);
    expect(full.rows).toBe('compact');
    expect(full.details).toBe('click');
  });

  it('a layout one setting away from a preset is neither', () => {
    expect(matchPreset(LAYOUT_PRESETS.simple)).toBe('simple');
    expect(matchPreset(LAYOUT_PRESETS.full)).toBe('full');
    expect(matchPreset({ ...LAYOUT_PRESETS.full, details: 'hidden' })).toBeNull();
    expect(matchPreset({ ...LAYOUT_PRESETS.simple, rows: 'compact' })).toBeNull();
    expect(matchPreset({ ...LAYOUT_PRESETS.simple, columns: { ...LAYOUT_PRESETS.simple.columns, tags: true } })).toBeNull();
    expect(matchPreset({ ...LAYOUT_PRESETS.full, above: { ...LAYOUT_PRESETS.full.above, sort: false } })).toBeNull();
  });
});

describe('the first run', () => {
  it('a browser that never had Tallyx starts on Simple', () => {
    localStorage.setItem('somebody-elses-key', '1');
    seedLayout(localStorage);
    expect(matchPreset(saved().state.layout)).toBe('simple');
  });

  it.each(['tallyx-theme', 'tallyx-ui', 'tallyx:noLoginStore', 'tallyx:whats-new:last-seen-version'])(
    'a browser that already holds %s keeps the full table', (key) => {
      localStorage.setItem(key, '{}');
      seedLayout(localStorage);
      expect(matchPreset(saved().state.layout)).toBe('full');
    });

  it('runs once: the keys the app itself writes later do not count as an existing user', async () => {
    const first = await reload();
    expect(matchPreset(first.getState().layout)).toBe('simple');
    localStorage.setItem('tallyx-theme', '{}');
    localStorage.setItem('tallyx-ui', '{}');
    const second = await reload();
    expect(matchPreset(second.getState().layout)).toBe('simple');
  });

  it('an existing user gets the full table on the very first load with layouts', async () => {
    localStorage.setItem('tallyx-ui', '{}');
    const store = await reload();
    expect(matchPreset(store.getState().layout)).toBe('full');
  });
});

describe('after the first run', () => {
  it('Start clean keeps the layout the person had, although other keys are left', async () => {
    const before = await reload();
    before.getState().applyPreset('simple');
    before.getState().setColumn('tags', true);
    localStorage.setItem('tallyx:noLoginStore', '{}');
    const { startClean } = await import('@/lib/reset/startClean');
    await startClean();
    const after = (await reload()).getState().layout;
    expect(on(after.columns)).toEqual(['due', 'time', 'tags']);
    expect(on(after.above)).toEqual([]);
  });

  it('Start clean drops a saved layout that cannot be read', async () => {
    const { startClean } = await import('@/lib/reset/startClean');
    localStorage.setItem('tallyx-layout', '{not json');
    await startClean();
    expect(localStorage.getItem('tallyx-layout')).toBeNull();
  });
});

describe('a choice', () => {
  it('is saved on this device and is still there after a reload', async () => {
    const before = useLayoutStore.getState();
    before.applyPreset('simple');
    before.setColumn('tags', true);
    before.setColumn('time', false);
    before.setAbove('sort', true);
    before.setRows('compact');
    before.setDetails('hidden');

    const after = (await reload()).getState();
    expect(on(after.layout.columns)).toEqual(['due', 'tags']);
    expect(on(after.layout.above)).toEqual(['sort']);
    expect(after.layout.rows).toBe('compact');
    expect(after.layout.details).toBe('hidden');
  });

  it('does not change the presets themselves', () => {
    useLayoutStore.getState().applyPreset('simple');
    useLayoutStore.getState().setColumn('tags', true);
    expect(LAYOUT_PRESETS.simple.columns.tags).toBe(false);
  });
});

describe('reading a damaged or older saved layout', () => {
  it('keeps what it can read and shows the rest', () => {
    const layout = normalizeLayout({ columns: { due: false, tags: 'yes' }, rows: 'huge', details: 'always' });
    expect(layout.columns.due).toBe(false);
    expect(layout.columns.tags).toBe(true);
    expect(layout.columns.list).toBe(true);
    expect(layout.above.headings).toBe(true);
    expect(layout.rows).toBe('compact');
    expect(layout.details).toBe('always');
  });

  it.each([undefined, null, 'x', 7, []])('%j reads as the full table', (value) => {
    expect(matchPreset(normalizeLayout(value))).toBe('full');
  });
});
