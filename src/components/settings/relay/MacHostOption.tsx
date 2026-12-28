'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, QrCode as QrIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useEngineStatus } from '@/components/sync/SyncStatus';
import type { LanHostControl } from '@/lib/desktop/lanHost';
import { setHostOrigins, turnOffHosting, turnOnHosting } from '@/lib/devsync/host';
import { hostAddress, readLanHost, readLanUrl, type LanHostRecord } from '@/lib/devsync/store';
import { currentPageCrypto, syncContextProblem } from '@/lib/devsync/syncContext';
import { notifyLibraryChanged } from '@/lib/localdb/device/libraryEvents';
import { PairingCode } from './PairingCode';
import { StatusTag } from './StatusTag';
import { pairingCodeFor, withLibraryDb } from './libraryActions';

/**
 * "Sync through this Mac" (the Mac app only): this computer is the local network host for the
 * library in use, so another Mac or an iPhone on the same Wi-Fi syncs with it, with no internet
 * service. Off until turned on here.
 */
export function MacHostOption({
  control,
  libraryId,
  libraryName,
  configRelayUrl,
}: {
  control: LanHostControl;
  libraryId: string;
  libraryName: string;
  configRelayUrl: string | undefined;
}) {
  const [state, setState] = useState<{ host?: LanHostRecord; otherHost: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const { status } = useEngineStatus();

  const read = useCallback(
    () => withLibraryDb(libraryId, async (db) => {
      const host = await readLanHost(db);
      return { host, otherHost: !host && (await readLanUrl(db)) !== undefined };
    }),
    [libraryId],
  );
  // The engine may move the host to another port, or end hosting for another device's code.
  useEffect(() => {
    let live = true;
    void read().then((s) => { if (live) setState(s); }).catch(() => {});
    return () => { live = false; };
  }, [read, status.state, status.lan?.state, status.lanOnly]);

  const turn = async (on: boolean) => {
    const page = syncContextProblem(currentPageCrypto());
    if (on && page) { setError(page); return; }
    setBusy(true);
    setError(null);
    try {
      await withLibraryDb(libraryId, (db) => (on ? turnOnHosting(db, control, { name: libraryName }) : turnOffHosting(db, control)));
      setState(await read());
      setPairing(on);
      notifyLibraryChanged(); // a library that did not sync gets the syncing engine
      if (!on) toast.success('Sync through this Mac is off', { description: 'Your tasks stay here. Turn it on again and your paired devices carry on.' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!state) return null;
  const on = state.host?.on === true;
  const address = state.host && hostAddress(state.host)?.replace(/^http:\/\//, '');

  return (
    <li data-mode="mac-host" className={`rounded-md border px-4 py-3 ${on ? 'border-primary/35 bg-primary/[0.03]' : 'border-border/60'}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">Sync through this Mac</div>
          <div className="text-muted-foreground mt-0.5" style={{ fontSize: '13px' }}>
            Your other Macs and your iPhone on the same Wi-Fi sync with this one. No account and no internet needed.
          </div>
          <div className="text-muted-foreground mt-1" style={{ fontSize: '13px' }} data-testid="mac-host-awake">
            They can only sync while this Mac is awake with Tallyx open. Closing the window is fine; quitting is not.
            Changes made meanwhile wait and are sent later.
          </div>
          <div className="text-muted-foreground mt-1" style={{ fontSize: '13px' }} data-testid="mac-host-network">
            Use it on a network you trust: someone else on the same Wi-Fi cannot read your tasks or write changes of
            their own, but could stop, delay or silently hold back syncing.
          </div>
        </div>
        {on && <StatusTag tone="accent" testId="mac-host-on">On</StatusTag>}
      </div>

      <div className="mt-3 space-y-3 border-t border-border/60 pt-3">
        {state.otherHost ? (
          <p className="text-muted-foreground" style={{ fontSize: '13px' }} data-testid="mac-host-other">
            This library already syncs through another device on your network. Only one device hosts a library.
          </p>
        ) : on ? (
          <>
            <p className="text-sm text-foreground" data-testid="mac-host-address">
              Listening as <span className="break-all" style={{ fontFamily: 'var(--font-mono)' }}>{address}</span>
            </p>
            {state.host?.moved && (
              <p className="text-amber-800 dark:text-amber-300" style={{ fontSize: '13px' }}>
                The address has changed. Enter the pairing code again on your other devices.
              </p>
            )}
            {status.lan?.state === 'stopped' && status.lan.lastError && (
              <p className="text-sm text-destructive" role="alert">{status.lan.lastError}</p>
            )}
            <WebAddresses
              origins={state.host?.origins ?? []}
              onChange={async (origins) => {
                await withLibraryDb(libraryId, (db) => setHostOrigins(db, origins));
                setState(await read());
              }}
            />
            {pairing ? (
              <PairingCode
                load={() => withLibraryDb(libraryId, (db) => pairingCodeFor(db, configRelayUrl))}
                onClose={() => setPairing(false)}
                hostNote
              />
            ) : null}
            <div className="flex flex-wrap gap-2">
              {!pairing && (
                <Button size="sm" variant="outline" onClick={() => setPairing(true)}><QrIcon />Pair a device</Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => void turn(false)} disabled={busy}>
                {busy && <Loader2 className="animate-spin" />}Stop syncing through this Mac
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-muted-foreground" style={{ fontSize: '13px' }}>
              If macOS asks whether Tallyx may find devices on your local network, or accept incoming connections,
              choose Allow. The connection is plain http; task contents are sealed before they leave a device.
            </p>
            <Button size="sm" variant="outline" onClick={() => void turn(true)} disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}Turn on
            </Button>
          </>
        )}
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      </div>
    </li>
  );
}

/** The web pages allowed to sync with this computer. Empty unless the person adds one. */
function WebAddresses({ origins, onChange }: { origins: string[]; onChange: (next: string[]) => Promise<void> }) {
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const change = async (next: string[]) => {
    setError(null);
    try {
      await onChange(next);
      setInput('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="space-y-2" data-testid="mac-host-web">
      <p className="text-sm font-medium text-foreground">Web addresses allowed to connect</p>
      <p className="text-muted-foreground" style={{ fontSize: '12px' }}>
        A web copy of Tallyx at one of these addresses may sync with this Mac. None until you add one. The browser
        also needs an https address that leads to this Mac.
      </p>
      {origins.length > 0 && (
        <ul className="space-y-1">
          {origins.map((o) => (
            <li key={o} className="flex items-center justify-between gap-2 text-sm text-foreground">
              <span className="break-all" style={{ fontFamily: 'var(--font-mono)' }}>{o}</span>
              <Button size="sm" variant="ghost" onClick={() => void change(origins.filter((x) => x !== o))} aria-label={`Remove ${o}`}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap gap-2"
        method="post"
        action="#"
        onSubmit={(e) => { e.preventDefault(); void change([...origins, input]); }}
      >
        <label htmlFor="mac-host-origin" className="sr-only">Web app address</label>
        <input
          id="mac-host-origin"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="https://tasks.example.com"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className="h-8 min-w-0 flex-1 basis-56 rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <Button type="submit" size="sm" variant="outline" disabled={!input.trim()}>Add</Button>
      </form>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </div>
  );
}
