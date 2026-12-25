/**
 * @vitest-environment jsdom
 *
 * Opening a task a device library no longer holds (the next instance that un-completing just took
 * back) is "not found", answered locally: there is no API to ask.
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createId } from '@paralleldrive/cuid2';
import { TaskNotFoundError, useTaskQuery } from '@/hooks/useTasks';
import { setActiveEngine } from '@/lib/localdb/engine';
import { DeviceEngine } from '@/lib/localdb/device/engine';
import { DeviceStore } from '@/lib/localdb/device/store';
import { useUIStore } from '@/stores/uiStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { setActiveEngine(null); vi.unstubAllGlobals(); });

describe('a task missing from a device library', () => {
  it('is not found without any request, and the detail panel lets go of it', async () => {
    const fetchSpy = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetchSpy);
    const store = new DeviceStore(createId());
    await store.init();
    setActiveEngine(new DeviceEngine(store, () => {}));
    useUIStore.getState().setEditContext({ type: 'parent', taskId: 'occ_gone' });

    let error: unknown = null;
    function Probe() {
      error = useTaskQuery('occ_gone').error;
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => { root.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe))); });
    for (let i = 0; i < 80 && !error; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });

    expect(error).toBeInstanceOf(TaskNotFoundError);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useUIStore.getState().editContext).toBeNull();
    await act(async () => { root.unmount(); });
    store.db.close();
  });
});
