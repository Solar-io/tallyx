'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { useAccount } from '@/hooks/useCurrentUser';
import { getActiveEngine, subscribeActiveEngine } from '@/lib/localdb/engine';
import { useTallyxConfig } from '@/lib/config/ConfigProvider';
import { IS_STATIC_TARGET } from '@/lib/config/target';
import { hasNoLoginHint } from '@/lib/auth/client';
import { isDeviceMode } from '@/lib/localdb/device/mode';
import { logEvent } from '@/lib/log/appLog';
import { useReportHold } from '@/lib/report/hold';
import { StorageStuckNotice } from './StorageStuckNotice';

/** How long "Loading Tallyx..." may stay up before we say the browser's storage is not answering. */
export const STORAGE_WAIT_MS = 10_000;

/**
 * Shown by a static build whose config names a server: it cannot use one, and makes no request.
 * The server address is shown as a link only; nothing here fetches it.
 */
export function UnsupportedBuildNotice() {
  const { config } = useTallyxConfig();
  const serverUrl = config.server?.url;
  // Show the address people recognise (host and path), not the scheme and trailing slash.
  const serverLabel = serverUrl ? serverUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '') : '';
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-5">
      <div
        role="alert"
        className="w-full max-w-md rounded-lg border border-border/70 bg-background px-6 py-6"
        style={{ boxShadow: '0 1px 2px rgba(0,0,0,0.04)' }}
      >
        <p
          className="text-muted-foreground"
          style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: '17px', fontWeight: 300 }}
        >
          tallyx
        </p>
        <h1 className="mt-4 text-foreground" style={{ fontSize: '17px', fontWeight: 600 }}>
          This copy of Tallyx cannot use a server
        </h1>
        <p className="mt-2 text-muted-foreground" style={{ fontSize: '14px', lineHeight: 1.55 }}>
          Its settings file names a Tallyx server, but this build runs only in your browser. Nothing has been loaded
          from the server and nothing has been sent to it.
        </p>
        <p className="mt-5 text-sm font-medium text-foreground">To fix it, do one of these:</p>
        <ol className="mt-2 space-y-2.5 text-muted-foreground" style={{ fontSize: '14px', lineHeight: 1.5 }}>
          <li className="flex gap-2.5">
            <span className="text-foreground" style={{ fontVariantNumeric: 'tabular-nums' }}>1.</span>
            <span>
              Open the server build of Tallyx
              {serverUrl ? (
                <> at <a href={serverUrl} className="text-foreground underline underline-offset-2 [overflow-wrap:anywhere]">{serverLabel}</a></>
              ) : null}
              .
            </span>
          </li>
          <li className="flex gap-2.5">
            <span className="text-foreground" style={{ fontVariantNumeric: 'tabular-nums' }}>2.</span>
            <span>
              Remove the <code className="rounded bg-muted px-1 py-0.5 text-foreground" style={{ fontSize: '13px' }}>server</code> entry
              from <code className="rounded bg-muted px-1 py-0.5 text-foreground" style={{ fontSize: '13px' }}>tallyx-config.json</code> to
              keep your tasks on this device instead.
            </span>
          </li>
        </ol>
      </div>
    </main>
  );
}

/**
 * Client-side replacement for the server redirect that used to guard `/`
 * (OFFLINE_FIRST_WEB_PLAN 3.6). `/` is now a static shell so it can be precached and open with
 * no network; this decides what the shell does next:
 *  - session confirmed, or the network is down and this browser has the account's local copy:
 *    render the app;
 *  - signed out (or no local copy) while the server is reachable: go to sign-in;
 *  - no server configured and no server account on this browser (OSS_DEVICE_FIRST_PLAN 5.1):
 *    there is nothing to sign in to, so the device library opens instead of /login. `useAccount`
 *    makes that call; the app renders once the library's engine is running, so the first reads
 *    come from the local database and nothing asks a server.
 * When the load waits on browser storage and that fails, or stays silent for `STORAGE_WAIT_MS`,
 * `StorageStuckNotice` replaces the loading line. The load carries on behind it, so a slow one
 * still opens the app by itself, though not while an unsent report form is open on the notice.
 * This is a UX gate, not a security boundary: every /api route still requires a session.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const account = useAccount() as ReturnType<typeof useAccount> & { mode?: 'server' | 'device'; storageError?: unknown };
  const { status, mode, storageError } = account;
  const engine = useSyncExternalStore(subscribeActiveEngine, getActiveEngine, () => null);
  const libraryReady = mode !== 'device' || engine !== null;
  const bypass = process.env.NEXT_PUBLIC_E2E_TEST_MODE === 'true';

  useEffect(() => {
    if (!bypass && status === 'login') router.replace('/login');
  }, [bypass, status, router]);

  const waiting = !bypass && (status === 'checking' || (status === 'app' && !libraryReady));
  const [slow, setSlow] = useState(false);
  const reportHeld = useReportHold();
  // Whether the notice is what is on screen: only then does an open report keep it there.
  const noticeUp = useRef(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      // A server build that signs in is waiting on the network, not on storage.
      if (!IS_STATIC_TARGET && !isDeviceMode() && !hasNoLoginHint()) return;
      const error = new DOMException('Browser storage did not answer', 'TimeoutError');
      logEvent('storage-silent');
      console.error(error); // puts its class among the recent errors of a problem report
      setSlow(true);
    }, STORAGE_WAIT_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [waiting]);

  // Logged here, not in `useAccount`, which several components call.
  useEffect(() => {
    if (storageError === undefined) return;
    logEvent('open-failed', { error: storageError });
    console.error(storageError);
  }, [storageError]);

  noticeUp.current = (waiting && (slow || storageError !== undefined)) || (reportHeld && noticeUp.current);
  // One return for both reasons, so the notice (and the form in it) is never remounted.
  if (noticeUp.current) return <StorageStuckNotice />;
  if (bypass || (status === 'app' && libraryReady)) return <>{children}</>;
  if (status === 'unsupported') return <UnsupportedBuildNotice />;
  return (
    <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground" role="status">
      Loading Tallyx...
    </div>
  );
}
