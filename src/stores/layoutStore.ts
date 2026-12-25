import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  LAYOUT_PRESETS,
  normalizeLayout,
  type AboveId,
  type ColumnId,
  type DetailsMode,
  type Layout,
  type PresetId,
  type RowHeight,
} from '@/lib/layout';

export const LAYOUT_KEY = 'tallyx-layout';

interface LayoutState {
  layout: Layout;
  applyPreset: (id: PresetId) => void;
  setColumn: (id: ColumnId, on: boolean) => void;
  setAbove: (id: AboveId, on: boolean) => void;
  setRows: (rows: RowHeight) => void;
  setDetails: (details: DetailsMode) => void;
}

/**
 * First run with layouts: a browser that has used Tallyx keeps the full table, a new one starts
 * simple. This has to run before anything writes another `tallyx` key, and the theme store does
 * that on the very first page load. So it runs as this module loads, and HydrationProvider (root
 * layout) imports it on every page. It is the only choice made for the person: after it, the
 * layout changes when they change it in Settings, and at no other time.
 */
export function seedLayout(storage: Pick<Storage, 'getItem' | 'setItem' | 'key' | 'length'>): void {
  if (storage.getItem(LAYOUT_KEY) !== null) return;
  let used = false;
  for (let i = 0; i < storage.length; i++) {
    if (/^tallyx[-:]/.test(storage.key(i) ?? '')) used = true;
  }
  const state = { layout: LAYOUT_PRESETS[used ? 'full' : 'simple'] };
  storage.setItem(LAYOUT_KEY, JSON.stringify({ state, version: 1 }));
}

if (typeof window !== 'undefined') {
  try {
    seedLayout(window.localStorage);
  } catch {
    // Storage is blocked: old and new users look the same and nothing is remembered, so nothing changes.
  }
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set, get) => {
      const change = (patch: Partial<Layout>) => set((s) => ({ layout: { ...s.layout, ...patch } }));
      return {
        layout: LAYOUT_PRESETS.full,

        applyPreset: (id) => change(LAYOUT_PRESETS[id]),
        setColumn: (id, on) => change({ columns: { ...get().layout.columns, [id]: on } }),
        setAbove: (id, on) => change({ above: { ...get().layout.above, [id]: on } }),
        setRows: (rows) => change({ rows }),
        setDetails: (details) => change({ details }),
      };
    },
    {
      name: LAYOUT_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ layout }) => ({ layout }),
      merge: (persisted, current) => {
        const saved = persisted as Partial<LayoutState> | undefined;
        if (!saved) return current;
        return { ...current, layout: normalizeLayout(saved.layout) };
      },
    },
  ),
);
