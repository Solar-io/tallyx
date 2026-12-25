import { describe, it, expect, beforeAll, beforeEach } from 'vitest';

// The store persists to localStorage, which the node test env lacks. Stub it
// before the store module is created (hence the dynamic import).
let useUIStore: typeof import('@/stores/uiStore').useUIStore;

beforeAll(async () => {
  const mem = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
    key: () => null,
    length: 0,
  } as Storage;
  ({ useUIStore } = await import('@/stores/uiStore'));
});

beforeEach(() => {
  useUIStore.setState({ viewSettings: useUIStore.getInitialState().viewSettings });
});

describe('per-view secondary sort', () => {
  it('defaults to off for every view', () => {
    const s = useUIStore.getState().getViewSettings('today');
    expect(s.sortBy2).toBe('none');
    expect(s.sortOrder2).toBe('asc');
  });

  it('getViewSettings backfills a legacy persisted view that lacks sortBy2', () => {
    const legacy = { ...useUIStore.getState().viewSettings.all } as Record<string, unknown>;
    delete legacy.sortBy2;
    delete legacy.sortOrder2;
    legacy.sortBy = 'priority';
    useUIStore.setState({
      viewSettings: { ...useUIStore.getState().viewSettings, all: legacy as never },
    });
    const s = useUIStore.getState().getViewSettings('all');
    expect(s.sortBy).toBe('priority');
    expect(s.sortBy2).toBe('none');
    expect(s.sortOrder2).toBe('asc');
  });

  it('stores secondary per view, independently', () => {
    const st = useUIStore.getState();
    st.setViewSorting('today', 'priority', 'asc');
    st.setViewSecondarySorting('today', 'duration', 'desc');
    expect(useUIStore.getState().getViewSettings('today').sortBy2).toBe('duration');
    expect(useUIStore.getState().getViewSettings('today').sortOrder2).toBe('desc');
    expect(useUIStore.getState().getViewSettings('all').sortBy2).toBe('none');
  });

  it('refuses a secondary equal to the primary', () => {
    const st = useUIStore.getState();
    st.setViewSorting('today', 'priority', 'asc');
    st.setViewSecondarySorting('today', 'priority', 'asc');
    expect(useUIStore.getState().getViewSettings('today').sortBy2).toBe('none');
  });

  it('clears the secondary when the primary becomes the same field or manual', () => {
    const st = useUIStore.getState();
    st.setViewSorting('today', 'priority', 'asc');
    st.setViewSecondarySorting('today', 'duration', 'asc');
    st.setViewSorting('today', 'duration', 'asc');
    expect(useUIStore.getState().getViewSettings('today').sortBy2).toBe('none');

    st.setViewSecondarySorting('today', 'title', 'asc');
    st.setViewSorting('today', 'sortOrder', 'asc');
    expect(useUIStore.getState().getViewSettings('today').sortBy2).toBe('none');
  });
});
