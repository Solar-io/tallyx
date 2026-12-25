import Dexie from 'dexie';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { decideBoot, readRememberedAccount, rememberAccount, type AuthProbe, type BootDecision } from './shell';

/** True when an auth error means the network failed, as opposed to "there is no valid session". */
export function isNetworkAuthError(error: unknown, online: boolean = typeof navigator === 'undefined' || navigator.onLine): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { name?: string; status?: number; message?: string };
  if (e.name === 'AuthRetryableFetchError') return true;
  if (e.name === 'AuthSessionMissingError') return false;
  if (e.status === 0) return true;
  return !online && /fetch|network/i.test(e.message ?? '');
}

export async function localCopyExists(accountId: string): Promise<boolean> {
  try {
    return typeof indexedDB !== 'undefined' && (await Dexie.exists(`tallyx-${accountId}`));
  } catch {
    return false;
  }
}

export interface BootResult {
  decision: BootDecision;
  /** The confirmed user; null when the app opened offline from the local copy. */
  user: User | null;
}

/**
 * Decide how a cold start proceeds (OFFLINE_FIRST_WEB_PLAN 3.5). The server still owns the
 * session: a confirmed user is remembered, and only a network failure (never a missing or
 * rejected session) lets the app open from the local copy.
 */
export async function resolveBoot(
  supabase: Pick<SupabaseClient, 'auth'>,
  deps: {
    hasLocalCopy?: (id: string) => Promise<boolean>;
    readRemembered?: () => string | null;
    remember?: (id: string) => void;
  } = {},
): Promise<BootResult> {
  const { hasLocalCopy = localCopyExists, readRemembered = readRememberedAccount, remember = rememberAccount } = deps;
  let probe: AuthProbe;
  let confirmed: User | null = null;
  try {
    const { data, error } = await supabase.auth.getUser();
    if (data?.user) {
      confirmed = data.user;
      probe = { user: data.user, networkError: false };
    } else {
      probe = { user: null, networkError: isNetworkAuthError(error) };
    }
  } catch (error) {
    probe = { user: null, networkError: isNetworkAuthError(error) || (typeof navigator !== 'undefined' && !navigator.onLine) };
  }
  if (confirmed) {
    remember(confirmed.id);
    return { decision: { kind: 'app', accountId: confirmed.id, offline: false }, user: confirmed };
  }
  let sessionUser: { id: string } | null = null;
  if (probe.networkError) {
    try {
      const { data } = await supabase.auth.getSession();
      sessionUser = data?.session?.user ?? null;
    } catch {
      sessionUser = null;
    }
  }
  const decision = await decideBoot({ probe, sessionUser, rememberedId: readRemembered(), hasLocalCopy });
  return { decision, user: null };
}
