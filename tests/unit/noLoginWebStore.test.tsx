/**
 * @vitest-environment jsdom
 *
 * The web app against a TALLYX_AUTH=none server: tasks go to the server (so MCP sees them), except
 * on a browser that already holds a device library.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => { throw new Error('no Supabase here'); } }));

import { AuthGate } from '@/components/session/AuthGate';
import { LocalSyncProvider } from '@/components/providers/LocalSyncProvider';
import { getActiveEngine, setActiveEngine } from '@/lib/localdb/engine';
import { createTaskLocal, getWriteContext } from '@/lib/localdb/writes';
import { getOrCreateActiveLibrary } from '@/lib/localdb/device/meta';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { resetNoLoginStoreMemo } from '@/lib/localdb/device/noLogin';
import { isDeviceMode } from '@/lib/localdb/device/mode';

let root: Root | null = null;
let requests: string[] = [];

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

async function settle(ms: number) {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}

async function mount() {
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(LocalSyncProvider),
      createElement(AuthGate, null, createElement('p', { id: 'app' }, 'APP'))));
  });
  for (let i = 0; i < 40 && !(host.querySelector('#app') && getActiveEngine()); i++) await settle(25);
  return host;
}

/** The library an earlier visit left behind, when the web app ran in device mode. */
async function deviceLibrary(titles: string[]) {
  const lib = await getOrCreateActiveLibrary();
  const db = new TallyxDeviceDb(lib.libraryId);
  for (const [i, title] of titles.entries()) await db.tasks.put({ id: `t${i}`, title, rev: 0 } as never);
  db.close();
  return lib;
}

beforeEach(() => {
  requests = [];
  resetNoLoginStoreMemo();
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear(), key: () => null, length: 0,
  } as Storage);
  vi.stubGlobal('fetch', vi.fn(async (u: unknown, init?: RequestInit) => {
    const url = String(u);
    requests.push(`${init?.method ?? 'GET'} ${url.split('?')[0]}`);
    if (url === '/api/auth/session') return json({ user: { id: 'local-1', email: 'local@localhost', name: 'local' } });
    if (url.startsWith('/api/sync')) return json({ userId: 'local-1', rev: 1, more: false, tasks: [], categories: [], tags: [], deleted: [] });
    throw new TypeError('not stubbed');
  }));
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
  document.cookie = 'tallyx_auth=none';
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  setActiveEngine(null);
  document.cookie = 'tallyx_auth=; max-age=0';
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!);
});

describe('the web app on a no-login server', () => {
  it('a new browser uses the server: a task added in the app is sent to it', async () => {
    const host = await mount();
    expect(host.textContent).toBe('APP');
    expect(getActiveEngine()?.backend).not.toBe('device');
    expect(isDeviceMode()).toBe(false);

    for (let i = 0; i < 40 && !(await getWriteContext()); i++) await settle(25);
    const ctx = (await getWriteContext())!;
    await createTaskLocal(ctx, { title: 'For the assistant' });
    void getActiveEngine()!.kick('write');
    for (let i = 0; i < 40 && !requests.includes('POST /api/tasks'); i++) await settle(25);
    expect(requests).toContain('POST /api/tasks');
  });

  it('a browser that only opened an empty device library moves to the server', async () => {
    await deviceLibrary([]);
    await mount();
    expect(getActiveEngine()?.backend).not.toBe('device');
  });

  it('a browser holding tasks of its own keeps them on screen and sends nothing', async () => {
    const lib = await deviceLibrary(['Only in this browser']);
    const host = await mount();
    expect(host.textContent).toBe('APP');
    expect(getActiveEngine()?.backend).toBe('device');
    expect((getActiveEngine()!.store.db as TallyxDeviceDb).libraryId).toBe(lib.libraryId);
    expect(requests).toEqual([]);
  });
});
