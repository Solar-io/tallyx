/**
 * Auth-token lock for the browser Supabase client.
 *
 * auth-js serialises every session read/refresh across all tabs of an origin with a Web Lock and
 * waits 10s per call for it. If another tab (or a frozen/hung one) holds the lock, `getUser()`
 * and `getSession()` reject with an AbortError ~20s later and the shell never leaves "Loading
 * Tallyx..." (or bounces a signed-in user to /login). The lock only exists to avoid two tabs
 * refreshing the same token at once, and the auth server tolerates that (refresh-token reuse
 * interval), so after a short wait we run the operation anyway instead of failing it.
 *
 * `acquireTimeout === 0` is auth-js's "skip if busy" probe (the background refresh tick); it
 * must keep failing fast, so it goes straight to the stock lock.
 */
import { navigatorLock } from '@supabase/supabase-js';

export const LOCK_MAX_WAIT_MS = 2000;

export async function tolerantNavigatorLock<R>(
  name: string,
  acquireTimeout: number,
  fn: () => Promise<R>,
  maxWaitMs: number = LOCK_MAX_WAIT_MS,
): Promise<R> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return fn();
  if (acquireTimeout === 0) return navigatorLock(name, 0, fn);

  const wait = acquireTimeout < 0 ? maxWaitMs : Math.min(acquireTimeout, maxWaitMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), wait);
  let acquired = false;
  try {
    return await locks.request(name, { mode: 'exclusive', signal: controller.signal }, async () => {
      acquired = true;
      clearTimeout(timer);
      return fn();
    });
  } catch (error) {
    // Only a timed-out wait is tolerated; an error thrown by `fn` itself propagates.
    if (!acquired && error instanceof Error && error.name === 'AbortError') return fn();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
