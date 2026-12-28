'use client';

import { useEffect, useState } from 'react';
import { createAuthClient as createClient, hasNoLoginHint } from '@/lib/auth/client';
import { readNoLoginStore, settleNoLoginStore } from '@/lib/localdb/device/noLogin';
import { useTallyxConfig } from '@/lib/config/ConfigProvider';
import { IS_STATIC_TARGET } from '@/lib/config/target';
import { resolveBoot } from '@/lib/offline/boot';
import type { BootDecision } from '@/lib/offline/shell';
import { isDeviceMode } from '@/lib/localdb/device/mode';
import { DEFAULT_LIBRARY_NAME, getOrCreateActiveLibrary } from '@/lib/localdb/device/meta';
import { subscribeLibraryChanged } from '@/lib/localdb/device/libraryEvents';
import type { User } from '@supabase/supabase-js';

export type AccountState =
  /** `storageError`: the device library could not be opened; nothing else will change on its own. */
  | { status: 'checking'; user: null; accountId: null; offline: false; storageError?: unknown }
  | { status: 'login'; user: null; accountId: null; offline: false }
  /**
   * The static build cannot talk to a server, but its config (or the data on this browser) says it
   * should: nothing is started and no request is made. AuthGate shows `UnsupportedBuildNotice`.
   */
  | { status: 'unsupported'; user: null; accountId: null; offline: false; reason: 'server-in-static-build' }
  | {
      status: 'app'; user: User | null; accountId: string; offline: boolean; mode: 'server' | 'device';
      /** Device mode: the active library's name. */
      libraryName?: string;
      /** Device mode: the active library syncs by relay (its registry entry names a mailbox). */
      relay?: boolean;
    };

export { DEFAULT_LIBRARY_NAME };

const CHECKING: AccountState = { status: 'checking', user: null, accountId: null, offline: false };

/**
 * Who is using the app, resolved the way a cold start must (OFFLINE_FIRST_WEB_PLAN 3.5):
 * a session the server confirms, else (only when the network is down) the account whose local
 * copy is on this browser. `user` is null in that offline case; `accountId` is always set when
 * status is 'app'. Re-checks when the browser comes back online and on every auth change.
 *
 * With no server configured and no server account remembered on this browser there is nothing
 * to sign in to: the device library opens instead (`mode: 'device'`, accountId `lib-<libraryId>`)
 * and the auth client is never created, so no request is made. Any other install behaves as before.
 */
export function useAccount(): AccountState {
  const [state, setState] = useState<AccountState>(CHECKING);
  // The static build learns whether a server exists from tallyx-config.json; deciding before it
  // loads would boot device mode for a config that names a server.
  const { ready: configReady } = useTallyxConfig();
  const [noLoginSettled, setNoLoginSettled] = useState(false);

  useEffect(() => {
    if (!configReady) return;
    let cancelled = false;
    // A no-login server: first find out whether this browser holds a device library of its own.
    if (!IS_STATIC_TARGET && hasNoLoginHint() && !readNoLoginStore()) {
      void settleNoLoginStore().then(() => { if (!cancelled) setNoLoginSettled(true); });
      return () => { cancelled = true; };
    }
    if (isDeviceMode()) {
      // Re-read on every registry change (rename, relay on/off, another library made active), so
      // the sidebar and the engine follow without a reload. Unchanged values keep the same state.
      const read = () => {
        getOrCreateActiveLibrary()
          .then((lib) => {
            if (cancelled) return;
            const next = { accountId: `lib-${lib.libraryId}`, libraryName: lib.name || DEFAULT_LIBRARY_NAME, relay: Boolean(lib.mailboxId) };
            setState((prev) => (
              prev.status === 'app' && prev.mode === 'device' && prev.accountId === next.accountId
                && prev.libraryName === next.libraryName && prev.relay === next.relay
                ? prev
                : { status: 'app', user: null, offline: false, mode: 'device', ...next }
            ));
          })
          .catch((error: unknown) => {
            if (cancelled) return;
            // An app that is already open stays open.
            setState((prev) => (prev.status === 'checking' ? { ...CHECKING, storageError: error ?? true } : prev));
          });
      };
      read();
      const unsubscribe = subscribeLibraryChanged(read);
      return () => { cancelled = true; unsubscribe(); };
    }
    // The static build has no Supabase: never create the client (it would call NEXT_PUBLIC_SUPABASE_URL).
    // Reaching here means its config names a server (or a server account is remembered), which this
    // build cannot use: say so instead of waiting forever.
    if (IS_STATIC_TARGET) {
      setState({ status: 'unsupported', user: null, accountId: null, offline: false, reason: 'server-in-static-build' });
      return () => { cancelled = true; };
    }
    const supabase = createClient();

    const apply = (decision: BootDecision, user: User | null) => {
      if (cancelled) return;
      setState((prev) => {
        if (decision.kind === 'login') return { status: 'login', user: null, accountId: null, offline: false };
        if (prev.status === 'app' && prev.accountId === decision.accountId && prev.offline === decision.offline && prev.user?.id === user?.id) return prev;
        return { status: 'app', user, accountId: decision.accountId, offline: decision.offline, mode: 'server' };
      });
    };
    const check = () => { void resolveBoot(supabase).then((r) => apply(r.decision, r.user)).catch(() => {}); };

    check();
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return;
      if (session?.user) apply({ kind: 'app', accountId: session.user.id, offline: false }, session.user);
      else check();
    });
    const onOnline = () => check();
    window.addEventListener('online', onOnline);

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
      window.removeEventListener('online', onOnline);
    };
  }, [configReady, noLoginSettled]);

  return state;
}

/**
 * Client-side hook that subscribes to the current Supabase session user.
 * Returns `null` while loading / when unauthenticated / when the app opened offline from the
 * local copy (use `useAccount` when only the account id is needed).
 */
export function useCurrentUser(): User | null {
  return useAccount().user;
}

/**
 * Derive a display name + initials from a user record.
 * Falls back to email local-part, then "??".
 */
export function userDisplay(user: User | null): {
  name: string;
  email: string;
  initials: string;
} {
  if (!user) return { name: '', email: '', initials: '' };
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const fullNameRaw =
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    '';
  const email = user.email ?? '';
  const name = fullNameRaw || (email ? email.split('@')[0] : '');
  const parts = name.trim().split(/\s+/).filter(Boolean);
  let initials = '';
  if (parts.length >= 2) initials = `${parts[0][0]}${parts[1][0]}`;
  else if (parts.length === 1) initials = parts[0].slice(0, 2);
  else initials = (email || '??').slice(0, 2);
  return {
    name: name || email || '',
    email,
    initials: initials.toUpperCase(),
  };
}

/**
 * What the sidebar footer shows. Device mode shows the library, not a person; the subtitle is the
 * seam B2 relay status text plugs into (pass `deviceSubtitle`).
 */
export function accountDisplay(
  account: AccountState,
  deviceSubtitle = 'On this device',
): { name: string; subtitle: string; initials: string } {
  if (account.status === 'app' && account.mode === 'device') {
    const name = account.libraryName || DEFAULT_LIBRARY_NAME;
    return { name, subtitle: deviceSubtitle, initials: name.slice(0, 2).toUpperCase() };
  }
  const { name, email, initials } = userDisplay(account.user);
  return { name: name || 'signed in', subtitle: email, initials: initials || '??' };
}
