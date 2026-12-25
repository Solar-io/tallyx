/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useTaskQuery } from '@/hooks/useTasks';
import { useUIStore } from '@/stores/uiStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GONE = 'h0yf717ftycbn7rbejq8bpip';

function Probe() {
  const taskId = useUIStore((s) => s.editContext?.taskId ?? null);
  useTaskQuery(taskId);
  return null;
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('{"error":"Task not found"}', { status: 404 }));
  vi.stubGlobal('fetch', fetchMock);
  useUIStore.setState({ editContext: { type: 'parent', taskId: GONE }, detailPanelOpen: true });
});
afterEach(() => vi.unstubAllGlobals());

describe('stale persisted task reference', () => {
  it('requests a deleted task once, clears editContext, and does not refetch on refocus', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 1 } } });
    const root = createRoot(document.createElement('div'));
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await act(async () => { await qc.invalidateQueries(); window.dispatchEvent(new Event('focus')); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useUIStore.getState().editContext).toBeNull();
    expect(useUIStore.getState().detailPanelOpen).toBe(false);
    root.unmount();
  });
});
