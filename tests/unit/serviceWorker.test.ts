/**
 * The worker's fetch routing, run against the real src/sw.ts with a stubbed worker scope.
 * The cache behaviour that matters for safety: data and sign-in requests are never answered
 * by the worker, and a navigation that cannot reach the server gets the precached shell.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Listener = (event: any) => void;
const listeners = new Map<string, Listener[]>();
const matchPrecache = vi.fn();
const handleRequest = vi.fn();

vi.mock('serwist', () => ({
  Serwist: class {
    handleInstall = vi.fn();
    handleActivate = vi.fn();
    matchPrecache = matchPrecache;
    handleRequest = handleRequest;
  },
}));

beforeEach(async () => {
  listeners.clear();
  matchPrecache.mockReset();
  handleRequest.mockReset();
  (globalThis as any).self = {
    __SW_MANIFEST: [],
    location: { origin: 'https://tallyx.internal' },
    addEventListener: (type: string, l: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), l]),
  };
  vi.resetModules();
  await import('@/sw');
});

function fetchEvent(url: string, init: { mode?: string; method?: string } = {}) {
  const respondWith = vi.fn();
  const request = { url, method: init.method ?? 'GET', mode: init.mode ?? 'cors' } as unknown as Request;
  for (const l of listeners.get('fetch') ?? []) l({ request, respondWith });
  return respondWith;
}

describe('service worker fetch routing', () => {
  it('never answers /api, sign-in or auth requests', () => {
    for (const u of ['https://tallyx.internal/api/sync?since=0', 'https://tallyx.internal/api/tasks', 'https://tallyx.internal/login', 'https://tallyx.internal/auth/callback']) {
      expect(fetchEvent(u).mock.calls.length, u).toBe(0);
      expect(fetchEvent(u, { mode: 'navigate' }).mock.calls.length, u).toBe(0);
    }
    expect(handleRequest).not.toHaveBeenCalled();
  });

  it('ignores writes and other origins', () => {
    expect(fetchEvent('https://tallyx.internal/_next/static/a.js', { method: 'POST' })).not.toHaveBeenCalled();
    expect(fetchEvent('https://elsewhere.test/a.js')).not.toHaveBeenCalled();
  });

  it('passes a navigation through the network when the server answers', async () => {
    const live = new Response('<html>live</html>', { status: 200 });
    vi.stubGlobal('fetch', vi.fn(async () => live));
    const respond = fetchEvent('https://tallyx.internal/', { mode: 'navigate' });
    expect(await respond.mock.calls[0][0]).toBe(live);
    expect(matchPrecache).not.toHaveBeenCalled();
  });

  it('serves the precached page shell when the network is down', async () => {
    const shell = new Response('<html>shell</html>');
    matchPrecache.mockResolvedValue(shell);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const respond = fetchEvent('https://tallyx.internal/settings/backup', { mode: 'navigate' });
    expect(await respond.mock.calls[0][0]).toBe(shell);
    expect(matchPrecache).toHaveBeenCalledWith('/settings/backup');
  });

  it('looks the shell up under the worker scope when the app is hosted under a base path', async () => {
    (globalThis as any).self.registration = { scope: 'https://tallyx.internal/tallyx/' };
    const shell = new Response('<html>shell</html>');
    matchPrecache.mockImplementation(async (key: string) => (key === '/tallyx/settings/backup/' ? shell : undefined));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const respond = fetchEvent('https://tallyx.internal/tallyx/settings/backup/', { mode: 'navigate' });
    expect(await respond.mock.calls[0][0]).toBe(shell);
  });

  it('falls back to the app shell for a page that has none, and on a 5xx', async () => {
    const shell = new Response('<html>shell</html>');
    matchPrecache.mockResolvedValue(shell);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad gateway', { status: 502 })));
    const respond = fetchEvent('https://tallyx.internal/settings/profile', { mode: 'navigate' });
    expect(await respond.mock.calls[0][0]).toBe(shell);
    expect(matchPrecache).toHaveBeenCalledWith('/');
  });

  it('hands build assets to the precache', () => {
    handleRequest.mockReturnValue(Promise.resolve(new Response('js')));
    const respond = fetchEvent('https://tallyx.internal/_next/static/chunks/a.js');
    expect(respond).toHaveBeenCalledTimes(1);
    expect(handleRequest).toHaveBeenCalledTimes(1);
  });
});
