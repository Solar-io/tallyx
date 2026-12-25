import type { SupabaseClient, User } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';

/**
 * The browser's auth client for whichever provider the server runs.
 *
 * A no-login server (`tallyx_auth=none`) uses the same stand-in; its session route always answers.
 *
 * The email-code middleware sets a plain cookie, `tallyx_auth=email-code`. With no such cookie
 * (the Supabase server never sets it) this returns the existing Supabase client, so that path
 * behaves exactly as before. With the cookie it returns a small stand-in for the part of
 * `supabase.auth` the app uses, backed by `GET /api/auth/session` and the logout route.
 */

export const AUTH_HINT_COOKIE = 'tallyx_auth';
export const EMAIL_CODE_USER_KEY = 'tallyx:emailCodeUser';
export const CSRF_HEADER = 'X-Tallyx-Auth';

type AuthClient = Pick<SupabaseClient, 'auth'>;
type StoredUser = { id: string; email: string; name?: string };
type Listener = (event: string, session: unknown) => void;

export function hasEmailCodeHint(cookie: string | undefined = typeof document === 'undefined' ? undefined : document.cookie): boolean {
  return (cookie ?? '').split(';').some((c) => c.trim() === `${AUTH_HINT_COOKIE}=email-code`);
}

/** Set by a TALLYX_AUTH=none server: there is a server, and no sign-in. */
export function hasNoLoginHint(cookie: string | undefined = typeof document === 'undefined' ? undefined : document.cookie): boolean {
  return (cookie ?? '').split(';').some((c) => c.trim() === `${AUTH_HINT_COOKIE}=none`);
}

const toUser = (u: StoredUser): User =>
  ({
    id: u.id,
    email: u.email,
    aud: 'authenticated',
    app_metadata: { provider: 'email' },
    user_metadata: { full_name: u.name ?? u.email.split('@')[0] },
    created_at: '',
  }) as User;

const retryable = (message: string) => ({ name: 'AuthRetryableFetchError', status: 0, message, __isAuthError: true });

export interface EmailCodeAuthDeps {
  fetch?: typeof fetch;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

function defaultStorage(): EmailCodeAuthDeps['storage'] {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The stand-in: `getUser`, `getSession`, `onAuthStateChange` and `signOut`. Nothing else is implemented. */
export function createEmailCodeAuth(deps: EmailCodeAuthDeps = {}): AuthClient {
  const doFetch: typeof fetch = deps.fetch ?? ((...a) => fetch(...a));
  const storage = deps.storage ?? defaultStorage();
  const listeners = new Set<Listener>();

  const readStored = (): StoredUser | null => {
    try {
      const raw = storage?.getItem(EMAIL_CODE_USER_KEY);
      const v = raw ? (JSON.parse(raw) as StoredUser) : null;
      return v && typeof v.id === 'string' && typeof v.email === 'string' ? v : null;
    } catch {
      return null;
    }
  };
  const writeStored = (u: StoredUser | null) => {
    try {
      if (u) storage?.setItem(EMAIL_CODE_USER_KEY, JSON.stringify({ id: u.id, email: u.email, name: u.name }));
      else storage?.removeItem(EMAIL_CODE_USER_KEY);
    } catch {
      /* storage unavailable */
    }
  };
  const sessionOf = (u: StoredUser | null) => (u ? { user: toUser(u), access_token: '', refresh_token: '', expires_in: 0, token_type: 'bearer' } : null);
  const emit = (event: string, u: StoredUser | null) => listeners.forEach((l) => l(event, sessionOf(u)));

  const auth = {
    async getUser() {
      let res: Response;
      try {
        res = await doFetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' });
      } catch (e) {
        return { data: { user: null }, error: retryable(e instanceof Error ? e.message : 'Failed to fetch') };
      }
      if (res.status === 401) {
        writeStored(null);
        return { data: { user: null }, error: { name: 'AuthSessionMissingError', status: 401, message: 'Auth session missing!', __isAuthError: true } };
      }
      if (!res.ok) return { data: { user: null }, error: retryable(`session check failed (${res.status})`) };
      try {
        const body = (await res.json()) as { user?: StoredUser };
        if (!body.user?.id || !body.user.email) return { data: { user: null }, error: retryable('unexpected session response') };
        const previous = readStored();
        writeStored(body.user);
        if (previous?.id !== body.user.id) emit('SIGNED_IN', body.user);
        return { data: { user: toUser(body.user) }, error: null };
      } catch {
        return { data: { user: null }, error: retryable('unreadable session response') };
      }
    },
    /** The last user the server confirmed (id and email only, never a token). */
    async getSession() {
      return { data: { session: sessionOf(readStored()) }, error: null };
    },
    onAuthStateChange(callback: Listener) {
      listeners.add(callback);
      return { data: { subscription: { id: 'email-code', callback, unsubscribe: () => void listeners.delete(callback) } } };
    },
    async signOut() {
      try {
        const res = await doFetch('/api/auth/email-code/logout', { method: 'POST', credentials: 'same-origin', headers: { [CSRF_HEADER]: '1' } });
        if (!res.ok) return { error: retryable(`sign-out failed (${res.status})`) };
      } catch (e) {
        return { error: retryable(e instanceof Error ? e.message : 'Failed to fetch') };
      }
      writeStored(null);
      emit('SIGNED_OUT', null);
      return { error: null };
    },
  };
  return { auth } as unknown as AuthClient;
}

let shim: AuthClient | null = null;

export function createAuthClient(): AuthClient {
  if (!hasEmailCodeHint() && !hasNoLoginHint()) return createClient();
  return (shim ??= createEmailCodeAuth());
}
