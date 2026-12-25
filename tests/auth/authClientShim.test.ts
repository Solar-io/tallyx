/**
 * 34. The browser's email-code auth stand-in: an offline getUser reads as a network error, and the
 * offline boot opens from the remembered local copy, exactly as it does for Supabase.
 */
import { describe, expect, it, vi } from 'vitest';
import { createEmailCodeAuth, hasEmailCodeHint, EMAIL_CODE_USER_KEY } from '@/lib/auth/client';
import { isNetworkAuthError, resolveBoot } from '@/lib/offline/boot';

const memoryStorage = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    raw: m,
  };
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const USER = { id: 'acct-42', email: 'me@example.test', name: 'me' };

describe('email-code auth shim', () => {
  it('an offline getUser is a network error', async () => {
    const auth = createEmailCodeAuth({ fetch: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch, storage: memoryStorage() }).auth;
    const { data, error } = await auth.getUser();
    expect(data.user).toBeNull();
    expect(isNetworkAuthError(error, true)).toBe(true);
    expect((error as { name: string; status: number }).name).toBe('AuthRetryableFetchError');
    expect((error as { status: number }).status).toBe(0);
  });

  it('resolveBoot opens from the remembered local copy when the network is down', async () => {
    const storage = memoryStorage();
    const online = createEmailCodeAuth({ fetch: vi.fn().mockResolvedValue(json(200, { user: USER })) as unknown as typeof fetch, storage });
    const first = await resolveBoot(online, { hasLocalCopy: async () => true, readRemembered: () => null, remember: () => undefined });
    expect(first.decision).toEqual({ kind: 'app', accountId: 'acct-42', offline: false });
    expect(first.user?.email).toBe('me@example.test');
    expect(JSON.parse(storage.raw.get(EMAIL_CODE_USER_KEY)!)).toEqual({ id: 'acct-42', email: 'me@example.test', name: 'me' }); // no token

    const offline = createEmailCodeAuth({ fetch: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch, storage });
    const second = await resolveBoot(offline, { hasLocalCopy: async (id) => id === 'acct-42', readRemembered: () => null, remember: () => undefined });
    expect(second.decision).toEqual({ kind: 'app', accountId: 'acct-42', offline: true });
    expect(second.user).toBeNull();
  });

  it('a 401 goes to login and forgets the remembered user; a 503 is retryable, never a sign-out', async () => {
    const storage = memoryStorage();
    storage.setItem(EMAIL_CODE_USER_KEY, JSON.stringify(USER));
    const down = createEmailCodeAuth({ fetch: vi.fn().mockResolvedValue(json(503, { error: 'Unavailable' })) as unknown as typeof fetch, storage });
    expect(isNetworkAuthError((await down.auth.getUser()).error, true)).toBe(true);
    expect(storage.raw.has(EMAIL_CODE_USER_KEY)).toBe(true);

    const out = createEmailCodeAuth({ fetch: vi.fn().mockResolvedValue(json(401, { error: 'Unauthorized' })) as unknown as typeof fetch, storage });
    const r = await resolveBoot(out, { hasLocalCopy: async () => true, readRemembered: () => null, remember: () => undefined });
    expect(r.decision).toEqual({ kind: 'login' });
    expect(storage.raw.has(EMAIL_CODE_USER_KEY)).toBe(false);
  });

  it('signOut posts to logout with the CSRF header, forgets the user and tells listeners', async () => {
    const storage = memoryStorage();
    storage.setItem(EMAIL_CODE_USER_KEY, JSON.stringify(USER));
    const f = vi.fn().mockResolvedValue(json(200, { ok: true }));
    const { auth } = createEmailCodeAuth({ fetch: f as unknown as typeof fetch, storage });
    const events: string[] = [];
    const { data } = auth.onAuthStateChange((event) => void events.push(event));
    expect((await auth.signOut()).error).toBeNull();
    expect(f).toHaveBeenCalledWith('/api/auth/email-code/logout', expect.objectContaining({ method: 'POST', headers: { 'X-Tallyx-Auth': '1' } }));
    expect(events).toEqual(['SIGNED_OUT']);
    expect(storage.raw.has(EMAIL_CODE_USER_KEY)).toBe(false);
    data.subscription.unsubscribe();
  });

  it('the hint cookie is read exactly', () => {
    expect(hasEmailCodeHint('a=1; tallyx_auth=email-code; b=2')).toBe(true);
    expect(hasEmailCodeHint('tallyx_auth=other')).toBe(false);
    expect(hasEmailCodeHint('')).toBe(false);
    expect(hasEmailCodeHint('xtallyx_auth=email-code')).toBe(false);
  });
});
