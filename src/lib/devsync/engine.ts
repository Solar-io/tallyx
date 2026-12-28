import { createId } from '@paralleldrive/cuid2';
import { cloudOffHere } from '@/lib/config/tallyxConfig';
import { Engine, MAX_FAILURES, deriveKeys, type EngineEvent, type FetchLike, type Timers } from './core';
import { DeviceEngine } from '@/lib/localdb/device/engine';
import type { DeviceStore } from '@/lib/localdb/device/store';
import { updateLibrary } from '@/lib/localdb/device/meta';
import { notifyLibraryChanged } from '@/lib/localdb/device/libraryEvents';
import type { EngineStatus, LanStatus, RelayStatus, SyncEngine } from '@/lib/localdb/engine';
import { holdLock, leaderLockName, txLockFor } from './locks';
import { RelayUrlError, validateLanUrl, validateRelayUrl } from './pairing';
import { DEVICES, LIBRARY, SCHEMA } from './schema';
import { transportSlots } from './transports';
import {
  DexieDevsyncStore, effectiveRelay, hostLoopbackUrl, readLanHost, readLanUrl, readLibraryKey, readRelayUrl, writeLanHost, writeLanUrl,
} from './store';
import { desktopLanHost, type LanHostControl } from '@/lib/desktop/lanHost';
import { readGateToken, readLibraryCap } from './gate';
import { libraryCapScope } from './libraryCap';
import { ensureDeviceName, listDevices, nameDevices } from './devices';
import { channelName } from './announce';
import { SHARING_OFF } from './hostWords';

/**
 * The engine of a relay library (B2_DESIGN section 2, D4_DESIGN section 5). It is a DeviceEngine, so
 * writes, views, backups and reminders work unchanged; on top it runs a devsync `Engine` in exactly
 * one tab, with one transport per configured host: the relay, and the local network host when this
 * device has one (both at once, spec 9.7).
 *
 *  - Leader election: `navigator.locks.request('tallyx-ds-leader-<libraryId>')`. Only the holder
 *    creates the devsync engine. The lock passes to another tab when the leader closes.
 *  - Other tabs write through `commitSynced` and tell the leader over a BroadcastChannel; the
 *    leader broadcasts its status and what changed. A Retry clicked in any tab reaches the leader.
 *  - A key swap, a re-pair or a LAN host added in any tab sends `restart`: the leader re-reads the
 *    keys and transports from the database and starts its devsync engine again (`restartSync`).
 *  - Polling counts as visible when ANY tab is visible. Coming back to the foreground re-kicks the
 *    LAN transport, which backs off longer than the relay and never stops on network failures.
 *  - On a computer that hosts the library (store `lanHost`), the leader also runs the host: it starts
 *    before the devsync engine, which reaches it over loopback, and stops with this engine.
 *  - devsync events become `EngineStatus`: the relay's on `state`/`failures`/`relay`, the LAN host's
 *    on `lan`. A LAN failure never changes the relay's state.
 */

export interface RelayEngineOptions {
  /** `config.relay.url`. Checked with `validateRelayUrl` before anything is sent. */
  relayUrl: string | undefined;
  fetch?: FetchLike;
  /** The local network host's fetch, when it differs (tests fail the host on its own). */
  lanFetch?: FetchLike;
  now?: () => number;
  timers?: Timers;
  debounceMs?: number;
  pollMs?: number;
  /** The computer's local network host; the Mac app's own when not given. */
  lanHost?: LanHostControl;
  /** How long to wait before asking a host that did not start to try again. */
  hostRetryMs?: number;
}

type Msg =
  | { t: 'visible'; tab: string; v: boolean }
  | { t: 'write' }
  | { t: 'retry' }
  | { t: 'changed' }
  | { t: 'restart' }
  | { t: 'status'; status: EngineStatus };

const UNREADABLE = 'The sync settings on this device could not be read. Restart Tallyx.';

export class RelayDeviceEngine extends DeviceEngine {
  protected override readonly networked = true;

  private readonly tab = createId();
  private sync: Engine | null = null;
  /** True in the tab that holds the leader lock (its `sync` may still be starting). */
  private leading = false;
  private leaderLock: { release: () => void } | null = null;
  private chan: BroadcastChannel | null = null;
  private visibleTabs = new Map<string, boolean>();
  private relay: RelayStatus = { maxFailures: MAX_FAILURES };
  private lan: LanStatus | undefined;
  /** This library has a LAN host, so the LAN transport is running. */
  private lanOn = false;
  /** This library has no relay (LAN-only, D_DESIGN section 2): the LAN host's events drive `state`. */
  private lanOnly = false;
  /** Bumped by every start of the sync, so a superseded start never adopts its engine. */
  private gen = 0;
  private begun = false;
  private ended = false;
  private cleanupVis: (() => void) | null = null;
  /** The relay in use, and its last device list, so names can be re-read when one arrives. */
  private relayUrl: string | undefined;
  private listed: Array<{ device: string; seenAt: number; pending: number }> = [];
  /** This engine asked for the host to listen, so it asks for it to stop. */
  private hosting = false;
  private hostRetry: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly deviceStore: DeviceStore,
    private readonly notifyChanged: () => void,
    private readonly o: RelayEngineOptions,
  ) {
    super(deviceStore, notifyChanged);
  }

  get isLeader(): boolean {
    return this.sync !== null;
  }

  override start(): void {
    super.start(); // listeners and the status poll of the base; `kick` below routes them
    if (this.begun) return;
    this.begun = true;
    this.ended = false;
    this.begin();
  }

  override stop(): void {
    this.ended = true;
    this.begun = false;
    this.gen++;
    this.leading = false;
    this.cleanupVis?.();
    this.cleanupVis = null;
    this.leaderLock?.release();
    this.leaderLock = null;
    this.sync?.stop();
    this.sync = null;
    clearTimeout(this.hostRetry);
    this.stopHost();
    this.chan?.close();
    this.chan = null;
    super.stop();
  }

  /** Routes the base engine's kicks: devsync polls and debounces by itself, so only a write notice, a reconnect and Retry matter. */
  override kick(reason: Parameters<SyncEngine['kick']>[0] = 'manual'): Promise<void> {
    if (reason === 'start' || reason === 'poll') return Promise.resolve();
    if (reason === 'write') {
      if (this.sync) this.sync.notifyLocalWrite();
      else this.chan?.postMessage({ t: 'write' } satisfies Msg);
      return Promise.resolve();
    }
    return this.retry();
  }

  private hostControl(): LanHostControl | undefined {
    return this.o.lanHost ?? desktopLanHost();
  }

  private stopHost(): void {
    if (!this.hosting) return;
    this.hosting = false;
    void this.hostControl()?.stop().catch(() => {});
  }

  /** "Retry" in any tab, and the browser coming back online: re-arm a stopped engine and sync now. */
  retry(): Promise<void> {
    if (this.sync) return this.sync.retry();
    // the host did not start: try again from the top
    if (this.leading) { this.restartSync(); return Promise.resolve(); }
    this.chan?.postMessage({ t: 'retry' } satisfies Msg);
    return Promise.resolve();
  }

  /**
   * Re-read this library's keys and transports and start the devsync engine again. Called in the
   * leader tab when the database changed under it (a key swap, a re-pair, a LAN host added or removed).
   * Other tabs reach it through `announceRestart`.
   */
  restartSync(): void {
    if (!this.leading || this.ended) return;
    this.sync?.stop();
    this.sync = null;
    clearTimeout(this.hostRetry);
    this.relay = { maxFailures: MAX_FAILURES };
    this.lan = undefined;
    this.listed = [];
    this.report({
      state: 'idle', failures: 0, lastError: undefined,
      relayPatch: {
        mailboxGone: undefined, relayFull: undefined, libraryCap: undefined, retryInMs: undefined, signInNeeded: undefined,
        deviceLimit: undefined, alone: undefined, devices: undefined,
      },
    });
    void this.lead();
  }

  /** Resolves when the leader's current cycle (if any) has finished. For tests and the join flow. */
  async whenIdle(): Promise<void> {
    await this.sync?.whenIdle();
  }

  // ---- startup ----

  private begin(): void {
    void this.checkTransports().then((ok) => { if (ok && !this.ended) this.join(); });
  }

  /**
   * The hosts this library will use must exist and pass validation: the relay (its own stored one, else the
   * app's) and/or the local network host. A library with only a local network host is LAN-only (no relay).
   */
  private async checkTransports(): Promise<boolean> {
    let url: string | undefined;
    let lan: string | undefined;
    let hosts = false;
    try {
      url = await effectiveRelay(this.deviceStore.deviceDb, this.o.relayUrl);
      lan = await readLanUrl(this.deviceStore.deviceDb);
      hosts = (await readLanHost(this.deviceStore.deviceDb)) !== undefined;
    } catch {
      // Never guess: the record may say "no relay", and the app's relay must not get this library.
      this.report({ state: 'stopped', lastError: UNREADABLE });
      return false;
    }
    // A relay dropped because cloud sync is off still joins the tabs: a host added later restarts them.
    if (url === undefined && lan === undefined && !hosts && !(await this.relayDropped())) {
      this.report({ state: 'stopped', lastError: 'No relay or local network host is configured for this library' });
      return false;
    }
    try {
      if (url !== undefined) validateRelayUrl(url);
      return true;
    } catch (e) {
      this.report({ state: 'stopped', lastError: e instanceof RelayUrlError ? e.message : 'The relay address is not usable' });
      return false;
    }
  }

  /** This library records a sync service that this copy, with cloud sync off, does not use. */
  private async relayDropped(): Promise<boolean> {
    return cloudOffHere() && (await readRelayUrl(this.deviceStore.deviceDb)) !== undefined;
  }

  private join(): void {
    if (typeof BroadcastChannel !== 'undefined') {
      this.chan = new BroadcastChannel(channelName(this.deviceStore.libraryId));
      this.chan.onmessage = (ev: MessageEvent<Msg>) => this.onMessage(ev.data);
    }
    this.trackVisibility();
    this.leaderLock = holdLock(leaderLockName(this.deviceStore.libraryId), () => {
      this.leading = true;
      void this.lead();
    });
  }

  private trackVisibility(): void {
    if (typeof document === 'undefined') { this.visibleTabs.set(this.tab, true); return; }
    const tell = () => {
      const v = document.visibilityState === 'visible';
      this.visibleTabs.set(this.tab, v);
      this.chan?.postMessage({ t: 'visible', tab: this.tab, v } satisfies Msg);
      this.applyVisibility();
      // Back in the foreground: the LAN host may be reachable again, so try it now (spec 9.7).
      if (v && this.lanOn) this.sync?.kick('lan');
    };
    document.addEventListener('visibilitychange', tell);
    window.addEventListener('pagehide', () => this.chan?.postMessage({ t: 'visible', tab: this.tab, v: false } satisfies Msg), { once: true });
    this.cleanupVis = () => document.removeEventListener('visibilitychange', tell);
    tell();
  }

  private applyVisibility(): void {
    this.sync?.setVisible([...this.visibleTabs.values()].some(Boolean));
  }

  /** Start the devsync engine with the transports the database names now (the relay, and the LAN host when set). */
  private async lead(): Promise<void> {
    const gen = ++this.gen;
    const { deviceDb } = this.deviceStore;
    const key = await readLibraryKey(deviceDb);
    if (!key || this.ended || gen !== this.gen) return;
    const keys = await deriveKeys(key);
    if (this.ended || gen !== this.gen) return;
    // A library remembers its relay (or that it has none); an unrecorded one uses this app's.
    let relayChosen: string | undefined;
    try {
      relayChosen = await effectiveRelay(deviceDb, this.o.relayUrl);
    } catch {
      this.report({ state: 'stopped', lastError: UNREADABLE });
      return;
    }
    const relayUrl = relayChosen === undefined ? undefined : validateRelayUrl(relayChosen);
    const hostFailed = await this.runHost(keys, gen);
    if (this.ended || gen !== this.gen) return;
    const lanStored = hostFailed ? undefined : await readLanUrl(deviceDb);
    const lanUrl = lanStored === undefined ? undefined : validateLanUrl(lanStored);
    this.lanOn = lanUrl !== undefined;
    // No relay: the local network host is the only transport, so it carries the library's whole sync status.
    this.lanOnly = relayUrl === undefined;
    const cloudOff = relayUrl === undefined && lanUrl === undefined && (await this.relayDropped());
    if (this.ended || gen !== this.gen) return;
    this.setStatus({ lanOnly: this.lanOnly, cloudOff });
    this.relayUrl = relayUrl;
    if (hostFailed) this.reportHostFailure(hostFailed);
    if (relayUrl === undefined && lanUrl === undefined) {
      this.report({ state: 'stopped', lastError: hostFailed ?? SHARING_OFF });
      return;
    }
    await ensureDeviceName(deviceDb);
    const gateToken = await readGateToken(deviceDb, relayUrl);
    // What the last device list said, so an offline start does not count unsent changes for a lone device.
    const alone = (await deviceDb.ds.get('alone'))?.value;
    if (this.ended || gen !== this.gen) return;
    if (typeof alone === 'boolean') this.relay = { ...this.relay, alone };
    const sync = await Engine.create({
      keys,
      transports: transportSlots(keys, {
        ...(relayUrl !== undefined ? { relayUrl } : {}),
        lanUrl,
        ...(gateToken ? { gateToken } : {}),
        ...(this.o.fetch ? { fetch: this.o.fetch } : {}),
        ...(this.o.lanFetch ? { lanFetch: this.o.lanFetch } : {}),
        ...(this.o.now ? { now: this.o.now } : {}),
        onRelayEvent: (e) => this.onEvent(e),
      }),
      store: new DexieDevsyncStore(deviceDb), schema: SCHEMA,
      txLock: txLockFor(this.deviceStore.libraryId),
      debounceMs: this.o.debounceMs ?? 1200, pollMs: this.o.pollMs ?? 10_000,
      ...(this.o.now ? { now: this.o.now } : {}),
      ...(this.o.timers ? { timers: this.o.timers } : {}),
      onEvent: (e) => this.onEvent(e),
    });
    if (this.ended || gen !== this.gen) { sync.stop(); return; }
    this.sync = sync;
    this.applyVisibility();
    void sync.start();
  }

  /** Start or stop this computer's host as the library says. Returns why it could not start. */
  private async runHost(keys: { mailboxId: string; authKey: string }, gen: number): Promise<string | undefined> {
    const { deviceDb } = this.deviceStore;
    const host = await readLanHost(deviceDb);
    const control = this.hostControl();
    if (!host?.on || !control || this.ended || gen !== this.gen) {
      this.stopHost();
      return undefined;
    }
    this.hosting = true;
    const ask = { mailboxId: keys.mailboxId, authKey: keys.authKey, port: host.port, origins: host.origins ?? [] };
    try {
      const { port, name } = await control.start(ask);
      if (this.ended || gen !== this.gen) return undefined;
      if (port !== host.port || name !== host.name) {
        await writeLanHost(deviceDb, { ...host, port, name, ...(port !== host.port ? { moved: true } : {}) });
      }
      await writeLanUrl(deviceDb, hostLoopbackUrl(port));
      return undefined;
    } catch (e) {
      this.hosting = false;
      if (!this.ended && gen === this.gen) this.retryHostLater(control, ask, gen);
      return `Sync through this Mac could not start: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /**
   * A host that could not start (its port is taken) is asked again until it does, so a computer left
   * alone recovers by itself. Only then is the sync restarted around it.
   */
  private retryHostLater(control: LanHostControl, ask: Parameters<LanHostControl['start']>[0], gen: number): void {
    clearTimeout(this.hostRetry);
    this.hostRetry = setTimeout(() => {
      if (this.ended || gen !== this.gen) return;
      this.hosting = true; // a stop() from here on also ends what this start brings up
      void control.start(ask).then(
        () => { if (!this.ended && gen === this.gen) this.restartSync(); },
        () => { if (!this.ended && gen === this.gen) this.retryHostLater(control, ask, gen); },
      );
    }, this.o.hostRetryMs ?? 15_000);
  }

  /** A library with a relay keeps syncing through it when the host fails. */
  private reportHostFailure(why: string): void {
    this.lanOn = true;
    this.reportLan({ state: 'stopped', lastError: why });
  }

  // ---- tabs ----

  private onMessage(m: Msg): void {
    switch (m.t) {
      case 'visible':
        this.visibleTabs.set(m.tab, m.v);
        this.applyVisibility();
        break;
      case 'write': this.sync?.notifyLocalWrite(); break;
      case 'retry': void this.sync?.retry(); break;
      case 'changed': this.changed(false); break;
      case 'restart': this.restartSync(); break;
      case 'status': if (!this.sync) this.setStatus({ ...m.status, pending: this.status.pending }); break;
    }
  }

  /** The synced rows changed under this tab: drop the cached snapshot and re-render (and tell the other tabs). */
  private changed(broadcast: boolean): void {
    this.store.invalidate();
    void this.refreshPending();
    this.notifyChanged();
    this.setStatus({}); // wake status subscribers
    if (broadcast) this.chan?.postMessage({ t: 'changed' } satisfies Msg);
  }

  // ---- events -> status ----

  private report(next: Partial<EngineStatus> & { relayPatch?: Partial<RelayStatus> }): void {
    const { relayPatch, ...rest } = next;
    if (relayPatch) this.relay = { ...this.relay, ...relayPatch };
    this.setStatus({ ...rest, relay: { ...this.relay }, ...(this.lanOn ? { lan: this.lan ? { ...this.lan } : { state: 'idle', failures: 0 } } : {}) });
    if (this.sync) this.chan?.postMessage({ t: 'status', status: this.status } satisfies Msg);
  }

  /** The LAN host's status. Never touches the relay's state: one transport failing never stops another. */
  private reportLan(patch: Partial<LanStatus>): void {
    this.lan = { state: 'idle', failures: 0, ...this.lan, ...patch };
    this.setStatus({ lan: { ...this.lan } });
    if (this.sync) this.chan?.postMessage({ t: 'status', status: this.status } satisfies Msg);
  }

  private onEvent(e: EngineEvent): void {
    const now = (this.o.now ?? Date.now)();
    if ((e as { transport?: string }).transport === 'lan') {
      this.onLanEvent(e, now);
      if (this.lanOnly) this.onLanOnlyEvent(e, now);
      return;
    }
    switch (e.type) {
      case 'status':
        if (e.state === 'syncing') this.report({ state: 'syncing' });
        else if (e.state === 'idle') {
          this.report({
            state: 'idle', failures: 0, lastError: undefined,
            relayPatch: { retryInMs: undefined, lastSyncAt: now, signInNeeded: undefined, deviceLimit: undefined, libraryCap: undefined, ...this.fullOver() },
          });
        } else if (e.state === 'backoff') this.report({ state: 'error', failures: e.failures ?? 0, relayPatch: { retryInMs: e.delayMs } });
        else this.report({ state: 'stopped', failures: e.failures ?? this.status.failures, relayPatch: { retryInMs: undefined } });
        break;
      case 'devices':
        this.listed = e.devices;
        void this.showDevices();
        break;
      case 'mailboxGone':
        this.report({ state: 'stopped', lastError: 'The relay no longer has this library', relayPatch: { mailboxGone: true } });
        break;
      case 'rotationUnknown':
        // devsync halted: the key write may or may not have landed, so only a restart loads the right key.
        this.report({ state: 'stopped', lastError: 'A key change was interrupted. Restart Tallyx before syncing again.', relayPatch: { rotationUnknown: true } });
        break;
      case 'error':
        // A full delete-once-synced relay only pauses sending: the cycle goes on and ends as usual.
        // (Where it stops the transport instead, a `stopped` status follows.)
        if (e.status === 507 && libraryCapScope(e.error)) void this.showLibraryCap(libraryCapScope(e.error)!);
        else if (e.status === 507) this.report({ relayPatch: { relayFull: true } });
        else if (e.status === 403 && e.error === 'gate') {
          this.report({ state: 'stopped', lastError: 'Sign in again with your email', relayPatch: { signInNeeded: true } });
        } else if (e.error === 'device_limit') {
          this.report({ state: 'stopped', lastError: 'This library already has as many devices as it allows', relayPatch: { deviceLimit: true } });
          void this.showRefusedList();
        } else this.report({ state: 'stopped', lastError: `The sync service refused a request (${e.status} ${e.error})` });
        break;
      case 'clock':
        this.report({ state: this.status.state, relayPatch: { clockOffsetMs: Math.abs(e.offsetMs) > 300_000 ? e.offsetMs : undefined } });
        break;
      case 'badChange':
      case 'undecryptable':
      case 'tooLarge':
        this.report({ state: this.status.state, relayPatch: { skippedBad: (this.relay.skippedBad ?? 0) + 1 } });
        break;
      case 'applied':
        if (e.records.some(([coll]) => coll === LIBRARY)) void this.mirrorLibraryName();
        if (e.records.some(([coll]) => coll === DEVICES) && this.listed.length) void this.showDevices();
        if (e.source === 'remote') this.changed(true);
        break;
      default:
        break;
    }
  }

  /** Say so at once, then add the relay's number. */
  private async showLibraryCap(scope: 'person' | 'domain'): Promise<void> {
    this.report({ relayPatch: { libraryCap: { scope } } });
    const cap = await readLibraryCap(this.relayUrl!, scope, this.o.fetch as typeof fetch | undefined);
    // a later cycle or a restart may have cleared it while /v1/info was read
    if (!this.ended && this.relay.libraryCap) this.report({ relayPatch: { libraryCap: cap } });
  }

  /** A paused upload has drained: the relay has room again. */
  private fullOver(): { relayFull?: undefined } {
    const s = this.sync;
    return s && s.pending.changes === 0 && s.pendingFor('relay') === 0 ? { relayFull: undefined } : {};
  }

  /** The relay's device list, with names. Also remembers whether this device is the only one. */
  private async showDevices(): Promise<void> {
    try {
      const { deviceDb } = this.deviceStore;
      const devices = await nameDevices(deviceDb, this.listed);
      if (this.ended) return;
      const alone = devices.length < 2;
      await deviceDb.ds.put({ key: 'alone', value: alone });
      this.report({ relayPatch: { devices, alone } });
    } catch {
      // the list is for display; the next page reports it again
    }
  }

  /** A device refused for being one too many still gets the list, so it can make room. */
  private async showRefusedList(): Promise<void> {
    try {
      const devices = await listDevices(this.deviceStore.deviceDb, this.relayUrl!, this.o.fetch);
      if (!this.ended) this.report({ relayPatch: { devices } });
    } catch {
      // the message still says what is wrong
    }
  }

  /** A LAN-only library has no relay to report `state`, so the host's events set it (same words as the LAN status). */
  private onLanOnlyEvent(e: EngineEvent, now: number): void {
    switch (e.type) {
      case 'status':
        if (e.state === 'syncing') this.report({ state: 'syncing' });
        else if (e.state === 'idle') this.report({ state: 'idle', failures: 0, lastError: undefined, relayPatch: { retryInMs: undefined, lastSyncAt: now } });
        else if (e.state === 'backoff') this.report({ state: 'error', failures: e.failures ?? 0, relayPatch: { retryInMs: e.delayMs } });
        else this.report({ state: 'stopped', relayPatch: { retryInMs: undefined } });
        break;
      case 'mailboxGone':
        this.report({ state: 'stopped', lastError: 'The local network host no longer has this library', relayPatch: { mailboxGone: true } });
        break;
      case 'error':
        this.report({ state: 'stopped', lastError: `The local network host refused a request (${e.status} ${e.error})` });
        break;
      default:
        break;
    }
  }

  /** Events of the LAN transport (`transport: 'lan'`). It backs off, never stops on a network failure, and says so here. */
  private onLanEvent(e: EngineEvent, now: number): void {
    switch (e.type) {
      case 'status':
        if (e.state === 'syncing') this.reportLan({ state: 'syncing' });
        else if (e.state === 'idle') this.reportLan({ state: 'idle', failures: 0, lastError: undefined, retryInMs: undefined, lastSyncAt: now });
        else if (e.state === 'backoff') this.reportLan({ state: 'error', failures: e.failures ?? 0, retryInMs: e.delayMs, lastError: 'The local network host is not answering' });
        else this.reportLan({ state: 'stopped', retryInMs: undefined });
        break;
      case 'mailboxGone':
        this.reportLan({ state: 'stopped', mailboxGone: true, lastError: 'The local network host no longer has this library' });
        break;
      case 'error':
        this.reportLan({ state: 'stopped', lastError: `The local network host refused a request (${e.status} ${e.error})` });
        break;
      default:
        break;
    }
  }

  /** The synced library name lives in `ds`; the sidebar reads it from the registry in `tallyx-meta`. */
  private async mirrorLibraryName(): Promise<void> {
    try {
      const v = (await this.deviceStore.deviceDb.ds.get('libraryName'))?.value;
      if (typeof v === 'string' && v) {
        await updateLibrary(this.deviceStore.libraryId, { name: v });
        notifyLibraryChanged(); // the sidebar re-reads the name
      }
    } catch {
      // the name is cosmetic; the next change retries
    }
  }
}
