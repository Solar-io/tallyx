import type { LibraryCap } from '@/lib/devsync/libraryCap';
import { LocalStore, UserMismatchError, type FeedPage, type FetchPage } from './store';
import type { HttpRequest, HttpResult, Transport, DropNotice } from './outbox';
import { EXPECTED_USER_HEADER } from '@/lib/auth/expectedUserHeader';

/** The session belongs to a different account than this local copy; queued edits are held. */
export class WrongAccountError extends Error {
  constructor() {
    super('Signed in as a different account');
    this.name = 'WrongAccountError';
  }
}

/** True for a failure that never got an answer from the server (no network, timeout, abort). */
function isNetworkFailure(e: unknown): boolean {
  if ((e as { network?: boolean } | null)?.network) return true;
  return e instanceof TypeError || (e instanceof Error && e.name === 'AbortError');
}

/**
 * Drives pulls for the signed-in account: an initial pull, a poll while the tab is visible,
 * pulls on reconnect / tab focus / after a write, and exponential backoff with jitter after a
 * failure (same shape as noet's engine: network-back and resume reset the backoff).
 *
 * Phase 4 adds the push half: each cycle first replays the outbox (writes made on this device,
 * in order), then pulls. With the browser offline a cycle does nothing and does not count as a
 * failure; the `online` event kicks it.
 */

export const POLL_MS = 30_000;
export const WRITE_DEBOUNCE_MS = 300;
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_CAP_MS = 60_000;
const FETCH_TIMEOUT_MS = 20_000;

/** Delay before retry number `failures` (1-based): 2s, 4s, 8s ... capped, +/-20% jitter. */
export function backoffDelay(failures: number, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF_BASE_MS * Math.pow(2, Math.max(0, failures - 1)), BACKOFF_CAP_MS);
  return Math.round(base * (0.8 + 0.4 * random()));
}

export class FeedHttpError extends Error {
  constructor(readonly status: number) {
    super(`Change feed request failed (${status})`);
    this.name = 'FeedHttpError';
  }
}

/** The real feed fetcher: GET /api/sync with the session cookie. */
export const fetchFeedPage: FetchPage = async (since, limit) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/sync?since=${since}&limit=${limit}`, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new FeedHttpError(res.status);
    return (await res.json()) as FeedPage;
  } finally {
    clearTimeout(timer);
  }
};

const SEND_TIMEOUT_MS = 30_000;

/** The real transport: the session cookie rides along; a redirect to /login counts as a 401. */
export const fetchTransport: Transport = async (req: HttpRequest): Promise<HttpResult> => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: { ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...req.headers },
      body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      signal: ctrl.signal,
      cache: 'no-store',
    });
    if (res.redirected && /\/login/.test(res.url)) return { status: 401 };
    let json: unknown;
    try { json = await res.json(); } catch { json = undefined; }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
};

/** Something the user should be told about a write that did not land as typed. */
export interface Notice {
  kind: 'dropped' | 'skipped';
  message: string;
}

export function describeDrop(n: DropNotice): string {
  const what = n.row.label ? `\u201c${n.row.label}\u201d` : 'an item';
  if (n.gone) {
    return n.row.kind.endsWith('.create')
      ? `Could not save ${what}: the list or task it belongs to was deleted elsewhere.`
      : `${what} was deleted elsewhere, so your change to it was dropped.`;
  }
  return `The server refused a change to ${what}, so it was dropped.`;
}

let persistRequested = false;
/** Ask the browser not to evict the local copy once it can hold unsent edits (once per tab). */
function requestPersistOnce(): void {
  if (persistRequested) return;
  persistRequested = true;
  try {
    void navigator.storage?.persist?.();
  } catch {
    // best effort
  }
}

async function withPushLock<T>(name: string, fn: () => Promise<T>): Promise<T | null> {
  const locks = typeof navigator !== 'undefined' ? (navigator as unknown as { locks?: { request: (n: string, o: unknown, cb: (lock: unknown) => Promise<T | null>) => Promise<T | null> } }).locks : undefined;
  if (!locks?.request) return fn();
  // One tab replays the outbox at a time; a tab that cannot get the lock just pulls.
  return locks.request(name, { ifAvailable: true }, async (lock) => (lock ? fn() : null));
}

/**
 * `offline`: the browser reports no network; nothing is attempted until it returns.
 * `signed-out`: the server answered 401/403, so polling is paused until a session returns.
 * `mismatch`: the feed belongs to a different user than this local database; the engine is
 * stopped and readers fall back to REST.
 */
export type SyncState = 'idle' | 'syncing' | 'error' | 'offline' | 'signed-out' | 'wrong-account' | 'mismatch' | 'stopped';

/** What only a relay library reports (B2). Absent on a server copy and on a device-only library. */
export interface RelayStatus {
  /** While `state` is `error` and a retry is scheduled: ms until the next attempt (`failures` is the attempt that just failed). */
  retryInMs?: number;
  /** Failed attempts at which the engine stops (10). */
  maxFailures?: number;
  /** Epoch ms of the last cycle that finished cleanly. */
  lastSyncAt?: number;
  /** This device's clock is off the relay's by this many ms (only set beyond 5 minutes). */
  clockOffsetMs?: number;
  /** The relay answered 404 no_mailbox: it no longer holds this library. */
  mailboxGone?: boolean;
  /** The relay answered 507: it is holding all it will. Sending is paused; nothing is lost. */
  relayFull?: boolean;
  /** The relay refused to store this library: the person (or email domain) has as many as it allows. */
  libraryCap?: LibraryCap;
  /** The relay wants an emailed-code token before it will store this library. */
  signInNeeded?: boolean;
  /** This device is one more than the relay allows. */
  deviceLimit?: boolean;
  /** No other device is on the relay's list, so nothing is uploaded yet. */
  alone?: boolean;
  /** The relay's device list (delete-once-synced relays only). */
  devices?: import('@/lib/devsync/devices').ListedDevice[];
  /** A key change was interrupted after the new key may have been stored: restart the app (devsync rotationUnknown). */
  rotationUnknown?: boolean;
  /** Last pull found envelopes that could not be decrypted or applied (count since start). */
  skippedBad?: number;
}

/** What the local network host (LAN transport) reports, separately from the relay (D4 section 5). */
export interface LanStatus {
  state: 'idle' | 'syncing' | 'error' | 'stopped';
  failures: number;
  /** While `state` is `error`: ms until the next attempt. */
  retryInMs?: number;
  /** Epoch ms of the last cycle that finished cleanly. */
  lastSyncAt?: number;
  lastError?: string;
  /** The host answered 404 no_mailbox: it no longer holds this library. */
  mailboxGone?: boolean;
}
export interface EngineStatus {
  state: SyncState;
  failures: number;
  lastError?: string;
  /** Writes made here that the server does not have yet. */
  pending: number;
  relay?: RelayStatus;
  /** The library has no relay, only a local network host: `state` and `failures` then describe that host. */
  lanOnly?: boolean;
  /** This copy has cloud sync off and the library has no host, so the sync service it records goes unused. */
  cloudOff?: boolean;
  /** Only when this library has a local network host configured. */
  lan?: LanStatus;
}

export interface EngineOptions {
  /** Sends one outbox op. Defaults to fetch against this origin. */
  send?: Transport;
  /** Told when a write was dropped or only partly applied. */
  onNotice?: (n: Notice) => void;
}

/**
 * Which write backend an engine belongs to (OSS_DEVICE_FIRST_PLAN 5.1). `server`: this class, the
 * only mode that talks to a server. `device`: DeviceEngine (./device/engine.ts), no network.
 */
export type BackendKind = 'server' | 'device';

export class SyncEngine {
  readonly backend: BackendKind = 'server';
  private stopped = true;
  private running: Promise<void> | null = null;
  private again = false;
  private firstCycleDone = false;
  /** Set when the server says the session is another account; cleared only by a pull that the
   *  feed's user check accepts. Sticky across 'syncing'/'offline' so readLocal never serves this
   *  account's copy to the other session mid-cycle. */
  accountBlocked = false;
  private failures = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private channel: BroadcastChannel | null = null;
  private cleanups: Array<() => void> = [];
  private listeners = new Set<() => void>();
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  status: EngineStatus = { state: 'idle', failures: 0, pending: 0 };
  private readonly send: Transport;

  constructor(readonly store: LocalStore, private readonly onChanged: () => void = () => {}, private readonly opts: EngineOptions = {}) {
    this.send = opts.send ?? fetchTransport;
  }

  /** Re-count unsent writes (after a write, a push, or another tab's change). */
  async refreshPending(): Promise<void> {
    try {
      const pending = await this.store.pendingCount();
      if (pending !== this.status.pending) this.setStatus({ pending });
    } catch {
      // IndexedDB unavailable: leave the last count
    }
  }

  /**
   * Call after a write was applied to the local copy and queued: re-render at once, tell other
   * tabs, ask the browser to keep the data, and replay soon (a short debounce batches bursts).
   */
  localWrite(): void {
    this.store.invalidate();
    void this.refreshPending();
    this.channel?.postMessage('pulled');
    this.onChanged();
    requestPersistOnce();
    if (this.stopped) return;
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => { this.writeTimer = null; void this.kick('write'); }, WRITE_DEBOUNCE_MS);
  }

  /** Subscribe to status/readiness changes. Returns an unsubscribe. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  protected setStatus(next: Partial<EngineStatus>) {
    this.status = { ...this.status, ...next };
    this.listeners.forEach((fn) => fn());
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (typeof window !== 'undefined') {
      const kickReset = () => this.kick('reconnect');
      const goOffline = () => this.setStatus({ state: 'offline' });
      const onVisible = () => { if (document.visibilityState === 'visible') this.kick('reconnect'); };
      window.addEventListener('online', kickReset);
      window.addEventListener('offline', goOffline);
      document.addEventListener('visibilitychange', onVisible);
      this.cleanups.push(
        () => window.removeEventListener('online', kickReset),
        () => window.removeEventListener('offline', goOffline),
        () => document.removeEventListener('visibilitychange', onVisible),
      );
      if (typeof BroadcastChannel !== 'undefined') {
        // Another tab pulled into the shared IndexedDB: drop our cached copy and re-render.
        this.channel = new BroadcastChannel(`tallyx-local-${this.store.accountId}`);
        this.channel.onmessage = () => { this.store.invalidate(); void this.refreshPending(); this.onChanged(); this.listeners.forEach((fn) => fn()); };
      }
    }
    void this.refreshPending();
    this.pollTimer = setInterval(() => {
      if (this.retryTimer) return; // a failing engine is on its backoff timer instead
      if (this.status.state === 'signed-out' || this.status.state === 'wrong-account') return; // paused until the right session returns
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void this.kick('poll');
    }, POLL_MS);
    void this.kick('start');
  }

  stop(): void {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.pollTimer = this.retryTimer = this.writeTimer = null;
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
    this.channel?.close();
    this.channel = null;
  }

  /** Pull now. Never rejects: failures set status and schedule a retry. */
  kick(reason: 'start' | 'poll' | 'reconnect' | 'write' | 'manual' = 'manual'): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (reason === 'reconnect' || reason === 'manual') {
      this.failures = 0;
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    // A kick that lands mid-pull must not be lost (a write may have landed after the
    // in-flight page was read): run one more cycle afterwards.
    if (this.running) {
      if (reason === 'poll' || reason === 'start') return this.running;
      this.again = true;
      // The cycle in flight may have read the feed before this write landed, so it cannot
      // satisfy the caller. Resolve only once the follow-up cycle (started when it ends) is done
      // too, otherwise the post-write pull reports success with the write still missing locally.
      return this.drain();
    }
    this.running = this.cycle().finally(() => {
      this.running = null;
      if (this.again && !this.stopped) {
        this.again = false;
        void this.kick('write');
      }
    });
    return this.running;
  }

  /** Wait for the running cycle and any follow-up it chains, until the engine is idle. */
  private async drain(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Replay the outbox. Returns an error to raise after the pull when the push must back off. */
  private async pushPending(): Promise<{ error?: Error; changed: boolean }> {
    if (!(await this.store.isReady())) return { changed: false }; // writes only exist once the copy is ready
    // Every outbox request names the account it was queued in; the server answers 409 when the
    // session is someone else, so one account's edits never land in another.
    const accountId = this.store.accountId;
    const send: Transport = (req) => this.send({ ...req, headers: { ...req.headers, [EXPECTED_USER_HEADER]: accountId } });
    const r = await withPushLock(`tallyx-outbox-${accountId}`, () =>
      this.store.push(send, {
        onDropped: (n) => this.opts.onNotice?.({ kind: 'dropped', message: describeDrop(n) }),
        onSent: (row, json) => {
          const skipped = (json as { skipped?: Array<{ title?: string }> } | undefined)?.skipped;
          if (row.kind === 'task.bulk' && Array.isArray(skipped) && skipped.length) {
            this.opts.onNotice?.({ kind: 'skipped', message: `Skipped ${skipped.length} repeating task${skipped.length === 1 ? '' : 's'} already scheduled that day` });
          }
        },
      }));
    if (!r) return { changed: false }; // another tab is replaying
    if (r.needsResync) await this.store.requestResync();
    const changed = r.sent > 0 || r.dropped > 0;
    if (r.blocked === 'auth') throw new FeedHttpError(401);
    if (r.blocked === 'account') throw new WrongAccountError();
    let error: Error | undefined;
    if (r.blocked === 'retry') {
      error = new Error(r.error ?? 'Could not send changes');
      if (r.network) (error as Error & { network?: boolean }).network = true;
    }
    return { changed, error };
  }

  private async cycle(): Promise<void> {
    this.setStatus({ state: 'syncing' });
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        // Nothing can reach the server. Not a failure: the `online` event kicks us again.
        await this.refreshPending();
        this.setStatus({ state: 'offline', failures: 0, lastError: undefined });
        return;
      }
      const wasReady = await this.store.isReady();
      // Push first so the pull that follows already contains this device's writes.
      const pushed = await this.pushPending();
      let result;
      try {
        result = await this.store.pull();
        this.accountBlocked = false; // the feed's user matched the pinned account
      } catch (e) {
        if (!(e instanceof UserMismatchError)) throw e;
        // The feed is for a different user than the one this database is named for. Never copy
        // their rows into it: stop, and let readers fall back to REST (see readLocal).
        this.stop();
        this.setStatus({ state: 'mismatch', failures: 0, lastError: e.message });
        return;
      }
      // The first cycle of a session always notifies: views that fetched from the server before
      // this engine existed re-read the local copy.
      const notify = result.changed || pushed.changed || !wasReady || !this.firstCycleDone;
      this.firstCycleDone = true;
      await this.refreshPending();
      if (notify) {
        this.channel?.postMessage('pulled');
        this.onChanged();
      }
      // A push that had to back off (network, 5xx) is a failure even if the pull worked.
      if (pushed.error) throw pushed.error;
      this.failures = 0;
      this.setStatus({ state: 'idle', failures: 0, lastError: undefined });
    } catch (e) {
      if (e instanceof FeedHttpError && (e.status === 401 || e.status === 403)) {
        // No valid session. Stop the backoff loop; the local copy stays readable (offline
        // design) and is not wiped. A reconnect / tab focus / manual kick tries again, and a
        // successful pull clears this state.
        this.failures = 0;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
        await this.refreshPending();
        this.setStatus({ state: 'signed-out', failures: 0, lastError: e.message });
        return;
      }
      if (e instanceof WrongAccountError) {
        // Hold everything: nothing was sent, nothing is dropped. A tab focus, a reconnect or
        // Retry tries again once the right account is signed in.
        this.accountBlocked = true;
        this.failures = 0;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
        await this.refreshPending();
        this.setStatus({ state: 'wrong-account', failures: 0, lastError: e.message });
        return;
      }
      this.failures++;
      await this.refreshPending();
      const offline = (typeof navigator !== 'undefined' && navigator.onLine === false) || isNetworkFailure(e);
      // No answer from the server is being offline, not a sync problem; it still backs off.
      this.setStatus(offline
        ? { state: 'offline', failures: 0, lastError: undefined }
        : { state: 'error', failures: this.failures, lastError: e instanceof Error ? e.message : String(e) });
      if (!this.stopped) {
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.kick('poll'); }, backoffDelay(this.failures));
      }
    }
  }
}

// ---- the active engine for this tab ----

let active: SyncEngine | null = null;
const activeListeners = new Set<() => void>();

export function setActiveEngine(engine: SyncEngine | null): void {
  active = engine;
  activeListeners.forEach((fn) => fn());
}

/** Subscribe to the active engine being set or cleared (for the status indicator). */
export function subscribeActiveEngine(fn: () => void): () => void {
  activeListeners.add(fn);
  return () => { activeListeners.delete(fn); };
}

export function getActiveEngine(): SyncEngine | null {
  return active;
}

/** Local snapshot for the active account, or null when there is no ready store (use REST). */
export async function readLocal() {
  // wrong-account: the session belongs to someone else, so this account's copy must not be shown.
  if (!active || active.accountBlocked || active.status.state === 'mismatch') return null;
  try {
    return await active.store.snapshot();
  } catch {
    return null; // IndexedDB unavailable or broken: fall back to the server.
  }
}
