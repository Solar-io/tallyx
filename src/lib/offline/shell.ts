/**
 * Offline app shell rules (OFFLINE_FIRST_WEB_PLAN Phase 5), shared by the middleware, the
 * service worker and the boot gate so they cannot drift apart.
 */

/**
 * Pages that are static HTML with no server data in them. They are precached by the service
 * worker and the auth middleware lets a cookie-less request reach them, so the install-time
 * precache fetch and an offline start both get the shell. Every /api route still needs a session.
 * (/settings/profile reads the account on the server, so it stays online-only.)
 */
export const SHELL_PATHS = [
  '/',
  '/settings/about',
  '/settings/appearance',
  '/settings/backup',
  '/settings/import',
  '/settings/layout',
  '/settings/notifications',
  '/settings/storage',
  '/settings/whats-new',
] as const;

function trimSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

export function isShellPath(pathname: string): boolean {
  return (SHELL_PATHS as readonly string[]).includes(trimSlash(pathname));
}

/** Requests the worker must never answer from a cache: data, auth and sign-in. */
export function isNeverCached(pathname: string): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname === '/register' ||
    pathname.startsWith('/auth/')
  );
}

/** Where the service worker looks for a navigation it cannot fetch: that page's shell, else the app. */
export function shellFallbackFor(pathname: string): string {
  return isShellPath(pathname) ? trimSlash(pathname) : '/';
}

/**
 * Precache keys to try for a navigation the worker cannot fetch, best first. `basePath` is the
 * path the app is hosted under ('' on the server build). The static build is served with
 * trailing slashes, so its shells are precached as `<base>/settings/backup/`.
 */
export function shellFallbackCandidates(pathname: string, basePath: string = ''): string[] {
  const inApp = basePath && pathname.startsWith(basePath) ? pathname.slice(basePath.length) || '/' : pathname;
  const shell = shellFallbackFor(inApp);
  const key = `${basePath}${shell === '/' ? '' : shell}`;
  return key === '' ? ['/'] : [`${key}`, `${key}/`];
}

export const REMEMBERED_ACCOUNT_KEY = 'tallyx:lastAccountId';

function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function rememberAccount(id: string, storage: Pick<Storage, 'setItem'> | undefined = safeLocalStorage()): void {
  try { storage?.setItem(REMEMBERED_ACCOUNT_KEY, id); } catch { /* storage unavailable */ }
}

export function forgetRememberedAccount(storage: Pick<Storage, 'removeItem'> | undefined = safeLocalStorage()): void {
  try { storage?.removeItem(REMEMBERED_ACCOUNT_KEY); } catch { /* storage unavailable */ }
}

export function readRememberedAccount(storage: Pick<Storage, 'getItem'> | undefined = safeLocalStorage()): string | null {
  try { return storage?.getItem(REMEMBERED_ACCOUNT_KEY) || null; } catch { return null; }
}

export interface AuthProbe {
  /** The user the auth server confirmed, or null. */
  user: { id: string } | null;
  /** The auth call failed because the network did (not because there is no session). */
  networkError: boolean;
}

export type BootDecision =
  | { kind: 'app'; accountId: string; offline: boolean }
  | { kind: 'login' };

/**
 * What a cold start does. A confirmed session opens the app. When the auth server cannot be
 * reached, the account in the stored tokens (else the last account that signed in on this
 * browser) opens from its local copy, but only if that copy exists. No session while the
 * server is reachable, or no local copy, goes to sign-in.
 */
export async function decideBoot(input: {
  probe: AuthProbe;
  /** The user read from stored tokens without the network. */
  sessionUser: { id: string } | null;
  rememberedId: string | null;
  hasLocalCopy: (id: string) => Promise<boolean>;
}): Promise<BootDecision> {
  const { probe, sessionUser, rememberedId, hasLocalCopy } = input;
  if (probe.user) return { kind: 'app', accountId: probe.user.id, offline: false };
  if (!probe.networkError) return { kind: 'login' };
  const id = sessionUser?.id ?? rememberedId;
  if (id && (await hasLocalCopy(id))) return { kind: 'app', accountId: id, offline: true };
  return { kind: 'login' };
}
