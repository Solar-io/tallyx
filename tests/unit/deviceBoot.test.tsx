/**
 * @vitest-environment jsdom
 *
 * Booting the real AuthGate + useAccount + LocalSyncProvider with no server configured: the
 * device library opens instead of /login, and nothing is requested.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
const createClient = vi.fn(() => { throw new Error('the auth client must not be created in device mode'); });
vi.mock('@/lib/supabase/client', () => ({ createClient: () => createClient() }));

import { AuthGate } from '@/components/session/AuthGate';
import { LocalSyncProvider } from '@/components/providers/LocalSyncProvider';
import { getActiveEngine, setActiveEngine } from '@/lib/localdb/engine';
import { createTaskLocal, getWriteContext } from '@/lib/localdb/writes';
import { REMEMBERED_ACCOUNT_KEY } from '@/lib/offline/shell';
import { ReminderNotifications } from '@/components/reminders/ReminderNotifications';
import { SessionExpiryWarning } from '@/components/session/SessionExpiryWarning';
import { useAppearanceQuery } from '@/hooks/useAppearance';
import { usePushSubscription } from '@/hooks/usePushSubscription';

/** Mounts the server-backed hooks the app and its settings pages use. */
function ServerHooks() {
  useAppearanceQuery();
  usePushSubscription();
  return null;
}

let root: Root | null = null;
let store: Storage;
const fetchSpy = vi.fn(() => { throw new Error('network used'); });

async function mount() {
  const host = document.createElement('div');
  root = createRoot(host);
  const qc = new QueryClient();
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc },
      createElement(LocalSyncProvider),
      createElement(ReminderNotifications),
      createElement(AuthGate, null,
        createElement('p', { id: 'app' }, 'APP'),
        createElement(SessionExpiryWarning),
        createElement(ServerHooks))));
  });
  // let the library open (IndexedDB is async)
  for (let i = 0; i < 40 && !host.querySelector('#app'); i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
  return host;
}

beforeEach(() => {
  replace.mockReset();
  createClient.mockReset();
  createClient.mockImplementation(() => { throw new Error('the auth client must not be created in device mode'); });
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
  const mem = new Map<string, string>();
  store = {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear(), key: () => null, length: 0,
  } as Storage;
  vi.stubGlobal('localStorage', store);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  setActiveEngine(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('B1 criterion 1 in the real shell', () => {
  it('no server configured and no account: opens the device library, no redirect, no auth client, no request', async () => {
    const host = await mount();
    expect(host.textContent).toBe('APP');
    expect(replace).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    expect(getActiveEngine()?.backend).toBe('device');

    const ctx = (await getWriteContext())!;
    const { task } = await createTaskLocal(ctx, { title: 'From the shell' });
    expect(task.title).toBe('From the shell');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('makes zero /api requests after load (reminder poll, session check, appearance, push all stay off)', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((u: unknown) => { urls.push(String(u)); return Promise.reject(new TypeError('no server')); }));
    const host = await mount();
    expect(host.querySelector('#app')).not.toBeNull();
    // give polling hooks, the session check and effects time to fire if they were going to
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(urls).toEqual([]);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('a remembered server account keeps the old path (no device library), even with no server configured', async () => {
    store.setItem(REMEMBERED_ACCOUNT_KEY, 'acct-existing');
    // The auth client answers "no session": the unchanged server path sends the visitor to /login.
    createClient.mockImplementation((() => ({
      auth: {
        getUser: async () => ({ data: { user: null }, error: { name: 'AuthSessionMissingError', message: 'no session' } }),
        getSession: async () => ({ data: { session: null } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      },
    })) as never);
    const host = document.createElement('div');
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(AuthGate, null, createElement('p', null, 'APP'))));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(host.textContent).not.toContain('APP');
    expect(createClient).toHaveBeenCalled(); // the server path asked the auth client
    expect(replace).toHaveBeenCalledWith('/login');
    expect(getActiveEngine()).toBeNull();
  });
});
