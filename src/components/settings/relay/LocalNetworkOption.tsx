'use client';

import { isDesktop } from '@/lib/desktop/bridge';
import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { LanStatus } from '@/lib/localdb/engine';
import { announceRestart } from '@/lib/devsync/announce';
import { isLoopbackHost, normalizeLanInput, RelayUrlError, validateLanUrl } from '@/lib/devsync/pairing';
import { readLanUrl, writeLanUrl } from '@/lib/devsync/store';
import { currentPageCrypto, syncContextProblem } from '@/lib/devsync/syncContext';
import { syncedAgo } from '@/components/sync/relayStatus';
import { useEngineStatus } from '@/components/sync/SyncStatus';
import { StatusTag } from './StatusTag';
import { withLibraryDb } from './libraryActions';

/**
 * The "Devices on your local network" row (D4_DESIGN section 5). It adds a host (for example the
 * Tallyx app on an iPhone, or a Mac behind an https address) to a synced library.
 *
 * A plain http host is Chromium only. The first request to a private address from an https page makes the browser ask
 * "allow local network access"; that is why connecting starts from a click, and a denied permission
 * is named instead of failing silently (spike A2-0).
 */

/** Chromium-based browsers (Chrome, Edge, Brave, Chromium) ask for local network access; other browsers do not offer LAN here. */
export function supportsLocalNetwork(ua: string = navigator.userAgent): boolean {
  return /Chrom(e|ium)\//.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
}

/** The permission state for local network access, or 'unknown' where the browser does not say. */
async function localNetworkPermission(): Promise<string> {
  try {
    const status = await navigator.permissions.query({ name: 'local-network-access' as PermissionName });
    return status.state;
  } catch {
    return 'unknown';
  }
}

/**
 * One request to the host from this click. A plain http host: this is where the browser asks for
 * permission, and `no-cors` so a missing CORS allowance does not read as "blocked". An https host is
 * asked as the sync will ask it, so a web page the host does not allow is refused here.
 * `targetAddressSpace: 'local'` means another machine on the network: Chromium fails a request that
 * says so and lands on this computer, so a loopback host is asked without it.
 */
export async function probeHost(url: string): Promise<void> {
  if (url.startsWith('http:')) {
    const space = isLoopbackHost(new URL(url).hostname) ? {} : { targetAddressSpace: 'local' };
    await fetch(`${url}/v1/info`, { mode: 'no-cors', cache: 'no-store', ...space } as RequestInit);
  } else if (!(await fetch(`${url}/v1/info`, { cache: 'no-store' })).ok) {
    throw new Error('The host did not answer');
  }
}

/** What to tell the person when an https host did not answer this page. */
export const refusedByHost = (): string =>
  `The host did not answer this web page. Check the address, and that ${window.location.origin} is added under Sync through this Mac on the computer that hosts.`;

function lanLine(lan: LanStatus | undefined, now: number): string {
  if (!lan) return 'Connecting';
  if (lan.mailboxGone) return 'The local network host no longer has this library. Pair this device again with its code.';
  switch (lan.state) {
    case 'syncing': return 'Syncing with the local network host';
    case 'idle': return lan.lastSyncAt ? `Up to date · ${syncedAgo(lan.lastSyncAt, now)}` : 'Connected';
    case 'error': return `Not answering, retrying in ${Math.max(1, Math.round((lan.retryInMs ?? 0) / 1000))} s`;
    default: return lan.lastError ?? 'Stopped';
  }
}

export function LocalNetworkOption({ libraryId, relayOn, relayAvailable = true }: {
  libraryId: string | null;
  /** The library in use syncs (by a relay, a host, or both). */
  relayOn: boolean;
  /** False in a copy set up with no sync service: a library is then joined with a code. */
  relayAvailable?: boolean;
}) {
  const [lanUrl, setLanUrl] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<null | 'connect' | 'off'>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { status } = useEngineStatus();
  // Read in an effect: the static build renders this on the server, where there is no navigator yet.
  const [supported, setSupported] = useState(false);
  useEffect(() => { setSupported(supportsLocalNetwork()); }, []);

  useEffect(() => {
    if (!libraryId || !relayOn) return;
    let live = true;
    void withLibraryDb(libraryId, (db) => readLanUrl(db))
      .then((u) => { if (live) { setLanUrl(u); setLoaded(true); } })
      .catch(() => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [libraryId, relayOn]);

  // The status line counts up from the last sync; a minute's resolution is enough for "N min ago".
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const connect = async () => {
    if (!libraryId) return;
    setError(null);
    const page = syncContextProblem(currentPageCrypto());
    if (page) { setError(page); return; }
    let url: string;
    try {
      url = validateLanUrl(normalizeLanInput(input));
    } catch (e) {
      setError(e instanceof RelayUrlError ? e.message : 'That address cannot be used');
      return;
    }
    const plain = url.startsWith('http:');
    if (plain && !supported) {
      setError('This browser reaches only a host with an https address.');
      return;
    }
    setBusy('connect');
    try {
      if (plain && (await localNetworkPermission()) === 'denied') {
        throw new Error('Local network access is blocked for this site. Allow it in the site settings, then try again.');
      }
      await probeHost(url);
      await withLibraryDb(libraryId, (db) => writeLanUrl(db, url));
      announceRestart(libraryId);
      setLanUrl(url);
      setInput('');
      toast.success('Connected to the host');
    } catch (e) {
      setError(e instanceof Error && e.message.startsWith('Local network') ? e.message
        : !plain ? refusedByHost()
        : 'The host did not answer. Check the address, that it is on this network, and that local network access is allowed for this site.');
    } finally {
      setBusy(null);
    }
  };

  const turnOff = async () => {
    if (!libraryId) return;
    setBusy('off');
    try {
      await withLibraryDb(libraryId, (db) => writeLanUrl(db, undefined));
      announceRestart(libraryId);
      setLanUrl(undefined);
      toast.success('Local network sync is off on this device', { description: 'Your other devices keep syncing.' });
    } catch (e) {
      toast.error('Local network sync could not be turned off', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const inUse = Boolean(lanUrl);
  return (
    <li
      data-mode="lan"
      className={`rounded-md border px-4 py-3 ${inUse ? 'border-primary/35 bg-primary/[0.03]' : 'border-border/60'}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">Devices on your local network</div>
          <div className="text-muted-foreground mt-0.5" style={{ fontSize: '13px' }}>
            Keep a copy on each of your devices and sync between them without leaving your network.{' '}
            {relayAvailable ? 'Works with online sync as well, and carries on' : 'Carries on'} when the internet is down.
          </div>
          <div className="text-muted-foreground mt-1" style={{ fontSize: '12px' }} data-testid="lan-plain-http">
            A connection to an http address is plain and not encrypted. Task contents are sealed before they leave this device.
          </div>
        </div>
        {inUse && <StatusTag tone="accent" testId="lan-in-use">In use</StatusTag>}
        {!supported && !inUse && <StatusTag tone="muted">https hosts only in this browser</StatusTag>}
      </div>

      {!relayOn && (
        <p className="text-muted-foreground mt-3 border-t border-border/60 pt-3" style={{ fontSize: '13px' }}>
          {relayAvailable
            ? 'Turn on Sync my devices first. The local network host then syncs alongside it.'
            : 'To join a library, enter its code below with the address of the computer that hosts it.'}
        </p>
      )}

      {relayOn && loaded && !inUse && (
        <form
          className="mt-3 space-y-3 border-t border-border/60 pt-3"
          method="post"
          action="#"
          onSubmit={(e) => { e.preventDefault(); void connect(); }}
          data-testid="lan-connect"
        >
          <div className="space-y-1.5">
            <label htmlFor="lan-host" className="block text-sm font-medium text-foreground">Host address</label>
            <input
              id="lan-host"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="192.168.1.20:8765"
              autoComplete="off"
              spellCheck={false}
              className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
            <p className="text-muted-foreground" style={{ fontSize: '12px' }}>
              The address the Tallyx host on your network shows, or its https address. {isDesktop() ? 'macOS may then ask' : 'Your browser then asks'} to allow local network access.
            </p>
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <Button type="submit" size="sm" disabled={busy !== null || !input.trim()}>
            {busy === 'connect' && <Loader2 className="animate-spin" />}Connect
          </Button>
        </form>
      )}

      {relayOn && inUse && (
        <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5" role="status" aria-live="polite" data-testid="lan-status" data-lan-state={status.lan?.state ?? 'connecting'}>
            <span className="text-sm text-foreground" data-testid="lan-status-text">{lanLine(status.lan, now)}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => void turnOff()} disabled={busy !== null}>
              {busy === 'off' && <Loader2 className="animate-spin" />}Turn off on this device
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
