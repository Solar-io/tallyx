import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import {
  SHELL_PATHS, isShellPath, isNeverCached, shellFallbackFor, shellFallbackCandidates, decideBoot,
  rememberAccount, readRememberedAccount, forgetRememberedAccount, REMEMBERED_ACCOUNT_KEY,
} from '@/lib/offline/shell';
import { isNetworkAuthError, resolveBoot, localCopyExists } from '@/lib/offline/boot';

describe('shell path rules', () => {
  it('knows exactly which pages are the static shell', () => {
    expect([...SHELL_PATHS]).toEqual(['/', '/settings/about', '/settings/appearance', '/settings/backup', '/settings/import', '/settings/layout', '/settings/notifications', '/settings/storage', '/settings/whats-new']);
    expect(isShellPath('/')).toBe(true);
    expect(isShellPath('/settings/backup/')).toBe(true);
    expect(isShellPath('/settings/profile')).toBe(false); // reads the account on the server
    expect(isShellPath('/settings')).toBe(false);
    expect(isShellPath('/api/tasks')).toBe(false);
  });

  it('never lets the worker cache data, sign-in or auth callbacks', () => {
    for (const p of ['/api/sync', '/api/tasks/abc', '/api', '/login', '/auth/callback', '/register']) {
      expect(isNeverCached(p), p).toBe(true);
    }
    for (const p of ['/', '/settings/backup', '/_next/static/chunks/a.js', '/apiary']) {
      expect(isNeverCached(p), p).toBe(false);
    }
  });

  it('falls back to the page shell, else the app', () => {
    expect(shellFallbackFor('/settings/backup/')).toBe('/settings/backup');
    expect(shellFallbackFor('/settings/profile')).toBe('/');
    expect(shellFallbackFor('/anything')).toBe('/');
  });

  it('finds the precache key under a base path, with and without a trailing slash', () => {
    expect(shellFallbackCandidates('/settings/backup')).toEqual(['/settings/backup', '/settings/backup/']);
    expect(shellFallbackCandidates('/')).toEqual(['/']);
    expect(shellFallbackCandidates('/tallyx/settings/backup/', '/tallyx')).toEqual(['/tallyx/settings/backup', '/tallyx/settings/backup/']);
    expect(shellFallbackCandidates('/tallyx/', '/tallyx')).toEqual(['/tallyx', '/tallyx/']);
    expect(shellFallbackCandidates('/tallyx/settings/profile/', '/tallyx')).toEqual(['/tallyx', '/tallyx/']);
  });
});

describe('remembered account', () => {
  it('round trips and forgets', () => {
    const store = new Map<string, string>();
    const fake = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    expect(readRememberedAccount(fake)).toBeNull();
    rememberAccount('acct-1', fake);
    expect(store.get(REMEMBERED_ACCOUNT_KEY)).toBe('acct-1');
    expect(readRememberedAccount(fake)).toBe('acct-1');
    forgetRememberedAccount(fake);
    expect(readRememberedAccount(fake)).toBeNull();
  });
});

describe('decideBoot', () => {
  const copy = (ids: string[]) => async (id: string) => ids.includes(id);

  it('opens the app for a confirmed session', async () => {
    const d = await decideBoot({ probe: { user: { id: 'A' }, networkError: false }, sessionUser: null, rememberedId: null, hasLocalCopy: copy([]) });
    expect(d).toEqual({ kind: 'app', accountId: 'A', offline: false });
  });

  it('opens offline from the local copy when only the network failed', async () => {
    const d = await decideBoot({ probe: { user: null, networkError: true }, sessionUser: null, rememberedId: 'A', hasLocalCopy: copy(['A']) });
    expect(d).toEqual({ kind: 'app', accountId: 'A', offline: true });
  });

  it('prefers the account in the stored tokens over the remembered one', async () => {
    const d = await decideBoot({ probe: { user: null, networkError: true }, sessionUser: { id: 'B' }, rememberedId: 'A', hasLocalCopy: copy(['A', 'B']) });
    expect(d).toEqual({ kind: 'app', accountId: 'B', offline: true });
  });

  it('sends a signed-out user to sign-in even when a copy exists and the server answered', async () => {
    const d = await decideBoot({ probe: { user: null, networkError: false }, sessionUser: null, rememberedId: 'A', hasLocalCopy: copy(['A']) });
    expect(d).toEqual({ kind: 'login' });
  });

  it('sends a visitor with no local copy to sign-in, even offline', async () => {
    const d = await decideBoot({ probe: { user: null, networkError: true }, sessionUser: null, rememberedId: 'A', hasLocalCopy: copy([]) });
    expect(d).toEqual({ kind: 'login' });
    const none = await decideBoot({ probe: { user: null, networkError: true }, sessionUser: null, rememberedId: null, hasLocalCopy: copy(['A']) });
    expect(none).toEqual({ kind: 'login' });
  });
});

describe('isNetworkAuthError', () => {
  it('separates a dead network from a missing session', () => {
    expect(isNetworkAuthError({ name: 'AuthRetryableFetchError', status: 0 }, true)).toBe(true);
    expect(isNetworkAuthError({ name: 'AuthSessionMissingError', status: 400 }, false)).toBe(false);
    expect(isNetworkAuthError({ name: 'AuthApiError', status: 401, message: 'invalid JWT' }, true)).toBe(false);
    expect(isNetworkAuthError({ message: 'Failed to fetch' }, false)).toBe(true);
    expect(isNetworkAuthError(null, false)).toBe(false);
  });
});

describe('resolveBoot', () => {
  const auth = (over: { getUser?: () => Promise<unknown>; getSession?: () => Promise<unknown> }) =>
    ({ auth: { getUser: over.getUser ?? (async () => ({ data: { user: null }, error: null })), getSession: over.getSession ?? (async () => ({ data: { session: null } })) } }) as never;

  it('remembers a confirmed user', async () => {
    const remember = vi.fn();
    const r = await resolveBoot(auth({ getUser: async () => ({ data: { user: { id: 'A' } }, error: null }) }), { remember, readRemembered: () => null, hasLocalCopy: async () => false });
    expect(r.decision).toEqual({ kind: 'app', accountId: 'A', offline: false });
    expect(remember).toHaveBeenCalledWith('A');
  });

  it('opens the remembered account from its copy when the auth call fails on the network', async () => {
    const r = await resolveBoot(
      auth({ getUser: async () => ({ data: { user: null }, error: { name: 'AuthRetryableFetchError', status: 0 } }) }),
      { readRemembered: () => 'A', hasLocalCopy: async (id) => id === 'A', remember: vi.fn() },
    );
    expect(r.decision).toEqual({ kind: 'app', accountId: 'A', offline: true });
    expect(r.user).toBeNull();
  });

  it('treats a thrown fetch failure the same way', async () => {
    const r = await resolveBoot(
      auth({ getUser: async () => { throw Object.assign(new Error('x'), { name: 'AuthRetryableFetchError' }); } }),
      { readRemembered: () => 'A', hasLocalCopy: async () => true, remember: vi.fn() },
    );
    expect(r.decision).toEqual({ kind: 'app', accountId: 'A', offline: true });
  });

  it('goes to sign-in when the session is missing, copy or not', async () => {
    const r = await resolveBoot(
      auth({ getUser: async () => ({ data: { user: null }, error: { name: 'AuthSessionMissingError', status: 400 } }) }),
      { readRemembered: () => 'A', hasLocalCopy: async () => true, remember: vi.fn() },
    );
    expect(r.decision).toEqual({ kind: 'login' });
  });
});

describe('localCopyExists', () => {
  it('is true only for an account database that exists', async () => {
    const { default: Dexie } = await import('dexie');
    const d = new Dexie('tallyx-acct-exists');
    d.version(1).stores({ meta: 'key' });
    await d.open();
    d.close();
    expect(await localCopyExists('acct-exists')).toBe(true);
    expect(await localCopyExists('acct-missing')).toBe(false);
  });
});
