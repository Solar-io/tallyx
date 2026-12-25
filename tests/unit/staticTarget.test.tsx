/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const createClient = vi.fn(() => {
  throw new Error('the Supabase browser client must not be created in the static target');
});
vi.mock('@/lib/supabase/client', () => ({ createClient }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

async function mount(element: React.ReactElement) {
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => { root.render(element); });
  return { host, root };
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  vi.resetModules();
  createClient.mockClear();
  vi.stubEnv('NEXT_PUBLIC_TALLYX_TARGET', 'static');
  vi.stubEnv('NEXT_PUBLIC_TALLYX_BASE_PATH', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('static target', () => {
  it('useAccount never creates the Supabase client', async () => {
    const { useAccount } = await import('@/hooks/useCurrentUser');
    function Probe() { return createElement('p', null, useAccount().status); }
    const { host } = await mount(createElement(Probe));
    expect(host.textContent).toBe('checking');
    expect(createClient).not.toHaveBeenCalled();
  });

  it('SessionExpiryWarning never creates the Supabase client', async () => {
    const { SessionExpiryWarning } = await import('@/components/session/SessionExpiryWarning');
    await mount(createElement(SessionExpiryWarning));
    expect(createClient).not.toHaveBeenCalled();
  });

  it('useReminders never polls /api/reminders', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ reminders: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { useReminders } = await import('@/hooks/useReminders');
    function Probe() { useReminders(); return null; }
    const client = new QueryClient();
    await mount(createElement(QueryClientProvider, { client }, createElement(Probe)));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  async function settingsPage(config: Response | Error) {
    const fetchMock = vi.fn(async () => { if (config instanceof Error) throw config; return config; });
    vi.stubGlobal('fetch', fetchMock);
    const { ConfigProvider } = await import('@/lib/config/ConfigProvider');
    const { WhereTasksLive } = await import('@/components/settings/WhereTasksLive');
    const { host } = await mount(createElement(ConfigProvider, null, createElement(WhereTasksLive)));
    // reading the config also records each library's relay choice in IndexedDB
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    return { host, fetchMock };
  }

  it('an empty or missing config offers only this device and fetches only the config file', async () => {
    const { host, fetchMock } = await settingsPage(jsonResponse({}, false));
    const rows = [...host.querySelectorAll('li')].map((li) => li.getAttribute('data-mode'));
    expect(rows).toEqual(['device']);
    expect(host.textContent).toContain('This device');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe('/tallyx-config.json');
  });

  it('a network failure also gives this device only', async () => {
    const { host } = await settingsPage(new TypeError('Failed to fetch'));
    expect([...host.querySelectorAll('li')].map((li) => li.getAttribute('data-mode'))).toEqual(['device']);
  });

  it('a relay url adds the relay option', async () => {
    const { host } = await settingsPage(jsonResponse({ relay: { url: 'https://relay.example/relay' } }));
    expect([...host.querySelectorAll('li')].map((li) => li.getAttribute('data-mode'))).toEqual(['device', 'relay']);
    expect(host.textContent).toContain('Sync my devices');
    // addresses are only mentioned under Advanced, once sync is on
    expect(host.textContent).not.toContain('relay.example');
  });
});

describe('static target: config decides the mode', () => {
  it('isServerConfigured is false with no config and true once the config names a server', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ server: { url: 'https://tasks.example', auth: 'email-code' } })));
    const { ConfigProvider } = await import('@/lib/config/ConfigProvider');
    const { isServerConfigured } = await import('@/lib/localdb/device/mode');
    expect(isServerConfigured()).toBe(false);
    function Probe() { return createElement('p', null, 'x'); }
    await mount(createElement(ConfigProvider, null, createElement(Probe)));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(isServerConfigured()).toBe(true);
  });

  it('useAccount waits for the config before choosing a mode', async () => {
    let release!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((res) => { release = res; })));
    const { ConfigProvider } = await import('@/lib/config/ConfigProvider');
    const { useAccount } = await import('@/hooks/useCurrentUser');
    function Probe() { const a = useAccount(); return createElement('p', null, a.status === 'app' ? `app:${a.mode}` : a.status); }
    const { host } = await mount(createElement(ConfigProvider, null, createElement(Probe)));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(host.textContent).toBe('checking');
    await act(async () => { release(jsonResponse({})); });
    for (let i = 0; i < 40 && host.textContent === 'checking'; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    expect(host.textContent).toBe('app:device');
  });
  it('a config that names a server leaves useAccount "unsupported", not "checking" forever, and makes no server request', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ server: { url: 'https://tasks.example', auth: 'email-code' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { ConfigProvider } = await import('@/lib/config/ConfigProvider');
    const { useAccount } = await import('@/hooks/useCurrentUser');
    function Probe() { const a = useAccount(); return createElement('p', null, a.status === 'unsupported' ? `unsupported:${a.reason}` : a.status); }
    const { host } = await mount(createElement(ConfigProvider, null, createElement(Probe)));
    for (let i = 0; i < 40 && host.textContent === 'checking'; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    expect(host.textContent).toBe('unsupported:server-in-static-build');
    expect(fetchMock.mock.calls.map((c) => String((c as unknown[])[0]))).toEqual(['/tallyx-config.json']);
    expect(createClient).not.toHaveBeenCalled();
  });
});
