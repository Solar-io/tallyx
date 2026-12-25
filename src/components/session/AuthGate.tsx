'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { useAccount } from '@/hooks/useCurrentUser';
import { getActiveEngine, subscribeActiveEngine } from '@/lib/localdb/engine';
import { useTallyxConfig } from '@/lib/config/ConfigProvider';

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
 * This is a UX gate, not a security boundary: every /api route still requires a session.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { status, mode } = useAccount() as ReturnType<typeof useAccount> & { mode?: 'server' | 'device' };
  const engine = useSyncExternalStore(subscribeActiveEngine, getActiveEngine, () => null);
  const libraryReady = mode !== 'device' || engine !== null;
  const bypass = process.env.NEXT_PUBLIC_E2E_TEST_MODE === 'true';

  useEffect(() => {
    if (!bypass && status === 'login') router.replace('/login');
  }, [bypass, status, router]);

  if (bypass || (status === 'app' && libraryReady)) return <>{children}</>;
  if (status === 'unsupported') return <UnsupportedBuildNotice />;
  return (
    <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground" role="status">
      Loading Tallyx...
    </div>
  );
}
