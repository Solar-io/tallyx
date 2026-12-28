import type { BackendKind, SyncEngine } from '@/lib/localdb/engine';
import { desktopInvoke, isDesktop } from '@/lib/desktop/bridge';
import { warnIfRemindersOff } from './permission';
import { readDeviceMeta, writeDeviceMeta } from '@/lib/localdb/device/meta';

/**
 * Reminders for a device library (OSS_DEVICE_FIRST_PLAN 3 and 5.2). Browsers have no
 * scheduled-notification API, so a scheduler in the leader tab shows each reminder when its time
 * arrives WHILE TALLYX IS OPEN, and on boot shows any it missed in the last 24 hours, once.
 *
 *  - It shows the notification through the service worker registration (`showNotification`) with
 *    the same options and `data` the push handler in src/sw.ts uses, so the existing
 *    notification-click handler opens the app. The push handler's complete button is deliberately
 *    not offered: it calls the server's /complete endpoint, which a device library does not have.
 *  - Each device keeps its own "fired" marker (in `tallyx-meta`, never synced), keyed by task id
 *    AND reminder time, so changing a reminder re-arms it.
 *  - The desktop app has no service worker: it shows a Mac notification through Rust instead, and
 *    its window stays running (hidden) when closed, so reminders still arrive.
 *  - One tab runs it: the holder of a Web Lock. When that tab closes another takes over.
 *  - DISABLED IN SERVER MODE: the cron owns reminders there, and running both would double-notify.
 *    `startLocalReminders` is only called from the device branch of LocalSyncProvider, and the
 *    scheduler refuses to start for any backend but `device`.
 */

export const TICK_MS = 15_000;
export const MISSED_WINDOW_MS = 24 * 60 * 60 * 1000;
const FIRED_KEEP_MS = 2 * MISSED_WINDOW_MS;

export interface ReminderTask {
  id: string;
  title: string;
  reminderAt: string | null;
  isCompleted: boolean;
  isArchived: boolean;
}

export interface ReminderDeps {
  backend: BackendKind;
  getTasks(): Promise<ReminderTask[]>;
  /** Show it. Resolves true when a notification was actually shown (false: no permission, no worker). */
  notify(task: ReminderTask): Promise<boolean>;
  loadFired(): Promise<Record<string, number>>;
  saveFired(fired: Record<string, number>): Promise<void>;
  now(): number;
  /** Resolves once this tab may run the scheduler; the returned function gives that up. */
  acquireLeader(): Promise<() => void>;
}

const firedKey = (t: ReminderTask) => `${t.id}|${t.reminderAt}`;

export class LocalReminderScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private release: (() => void) | null = null;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ReminderDeps) {}

  /** Start (or, in server mode, refuse to). Returns once leadership has been settled and the first check ran. */
  async start(): Promise<void> {
    if (this.deps.backend !== 'device') return; // server mode: the cron owns reminders
    if (!this.stopped) return;
    this.stopped = false;
    const release = await this.deps.acquireLeader();
    if (this.stopped) { release(); return; }
    this.release = release;
    await this.check();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.release?.();
    this.release = null;
  }

  /** The data changed: look again now (a reminder may have been added or moved). */
  poke(): void {
    if (this.stopped || !this.release) return;
    void this.check();
  }

  /** One pass: show what is due and unseen, then arm the next wake-up. */
  check(): Promise<void> {
    this.running = this.running.then(() => this.pass()).catch(() => {});
    return this.running;
  }

  private async pass(): Promise<void> {
    if (this.stopped || this.deps.backend !== 'device') return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;

    const now = this.deps.now();
    const tasks = await this.deps.getTasks();
    const fired = await this.deps.loadFired();
    let dirty = false;
    let nextAt = Infinity;

    for (const t of tasks) {
      if (t.isCompleted || t.isArchived || !t.reminderAt) continue;
      const at = Date.parse(t.reminderAt);
      if (Number.isNaN(at)) continue;
      if (at > now) { nextAt = Math.min(nextAt, at); continue; }
      if (now - at > MISSED_WINDOW_MS) continue; // too old to be news
      const key = firedKey(t);
      if (fired[key]) continue;
      if (await this.deps.notify(t)) { fired[key] = now; dirty = true; }
    }

    for (const [k, when] of Object.entries(fired)) {
      if (now - when > FIRED_KEEP_MS) { delete fired[k]; dirty = true; }
    }
    if (dirty) await this.deps.saveFired(fired);

    if (!this.stopped) {
      this.timer = setTimeout(() => { void this.check(); }, Math.max(250, Math.min(TICK_MS, nextAt - now)));
    }
  }
}

// ---- browser wiring ----

interface LockManagerLike {
  request(name: string, cb: () => Promise<void>): Promise<void>;
}

function webLocks(): LockManagerLike | undefined {
  return typeof navigator !== 'undefined' ? (navigator as unknown as { locks?: LockManagerLike }).locks : undefined;
}

/** Take the leader lock for this library; resolves when held. The returned function lets go. */
function acquireWebLockLeader(libraryId: string): Promise<() => void> {
  const locks = webLocks();
  if (!locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    let free: () => void = () => {};
    const held = new Promise<void>((r) => { free = r; });
    void locks.request(`tallyx-reminders-${libraryId}`, () => { resolve(free); return held; });
  });
}

async function showViaServiceWorker(t: ReminderTask): Promise<boolean> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return false;
  // The options the push handler in src/sw.ts builds, so its click handler works unchanged.
  await reg.showNotification(t.title || 'Tallyx Reminder', {
    body: t.title,
    icon: '/icon-192.png',
    badge: '/badge-72.png',
    tag: `reminder-${t.id}`,
    requireInteraction: true,
    data: { url: '/', taskId: t.id },
    // No complete button: the worker's complete action calls the server's /complete endpoint,
    // which a device library does not have. Clicking the notification opens the app.
    actions: [{ action: 'view', title: 'View Task' }],
  } as NotificationOptions);
  return true;
}

async function showViaDesktop(t: ReminderTask): Promise<boolean> {
  return desktopInvoke<boolean>('notify', { id: `reminder-${t.id}`, title: 'Tallyx reminder', body: t.title });
}

/**
 * Each time a reminder is set (or found at start), check that it can actually be shown: this asks
 * for permission the first time, and says so when notifications are off.
 */
function watchNewReminders(tasks: ReminderTask[], seen: Set<string>, atStart: boolean): void {
  const since = Date.now() - MISSED_WINDOW_MS;
  const fresh = tasks.filter((t) => !t.isCompleted && !t.isArchived && Date.parse(t.reminderAt ?? '') > since && !seen.has(firedKey(t)));
  if (fresh.length === 0) return;
  for (const t of fresh) seen.add(firedKey(t));
  void warnIfRemindersOff(atStart).catch(() => {});
}

export interface LocalReminders {
  stop(): void;
  poke(): void;
}

/** Start the scheduler for a running engine. A no-op handle unless the engine is a device library. */
export function startLocalReminders(engine: SyncEngine): LocalReminders {
  const libraryId = engine.store.accountId.replace(/^lib-/, '');
  const desktop = isDesktop();
  const seen = new Set<string>();
  let atStart = true;
  const scheduler = new LocalReminderScheduler({
    backend: engine.backend,
    getTasks: async () => {
      const snapshot = await engine.store.snapshot();
      const tasks = (snapshot?.tasks ?? []) as unknown as ReminderTask[];
      watchNewReminders(tasks, seen, atStart);
      if (snapshot) atStart = false;
      return tasks;
    },
    notify: desktop ? showViaDesktop : showViaServiceWorker,
    loadFired: async () => (await readDeviceMeta<Record<string, number>>(`reminders-fired:${libraryId}`)) ?? {},
    saveFired: (m) => writeDeviceMeta(`reminders-fired:${libraryId}`, m),
    now: () => Date.now(),
    acquireLeader: () => acquireWebLockLeader(libraryId),
  });
  void scheduler.start().catch(() => {});
  return { stop: () => scheduler.stop(), poke: () => scheduler.poke() };
}
