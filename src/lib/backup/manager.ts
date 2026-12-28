import type { LocalStore } from '@/lib/localdb/store';
import { desktopInvoke, isDesktop } from '@/lib/desktop/bridge';
import { logEvent } from '@/lib/log/appLog';
import { problemText } from '@/lib/problemText';
import { desktopBackupDir, type DesktopDir } from './desktopDir';
import { listBackupNames, readBackupText, runBackup, writeText, type DirLike } from './folder';
import { isOverdue, loadHealth, saveHealth, type BackupHealth } from './health';
import { LIVE_NAME, buildBackup, backupFileName, hasUserData, parseBackupFileName, type BackupRows } from './snapshot';

/**
 * Desktop backup folder for the local copy (OFFLINE_FIRST_WEB_PLAN 3.7), modelled on noet's
 * FS + Backups objects.
 *
 *  - native:  a folder the user picked (File System Access API). The handle is kept in its own
 *             IndexedDB database (HANDLE_DB) so it survives sign-out; on a later visit the
 *             permission has to be granted again with a click ("Reconnect folder").
 *  - opfs:    the browser's private storage, for browsers with no folder picker (Brave by
 *             default). Same write code; "Download backup" gives a copy on disk.
 *  - desktop: the desktop app's own data folder, on from the first run, plus an optional second
 *             folder (./desktopDir).
 *
 * No mode writes a snapshot until there is something of the user's (snapshot.hasUserData).
 * A snapshot is written DEBOUNCE_MS after the local copy changes, once at start and hourly.
 *
 * `state.overdue` (no successful backup for a day, ./health) is only ever judged at the end of a
 * run, so an app that was closed or asleep tries its backup before anything warns, and an idle
 * one keeps confirming that the folder is current.
 */

export const HANDLE_DB = 'txbackup-folder'; // deliberately not `tallyx-*`: sign-out wipes those
const HANDLE_STORE = 'handles';
export const DEBOUNCE_MS = 3_000;
export const HOURLY_MS = 3_600_000;

/** OPFS layout: .tallyx/backups/<accountId>, so one account never sees another's backups. */
export const OPFS_ROOT = '.tallyx';
export const OPFS_BACKUPS = 'backups';

export async function opfsBackupDir(top: FileSystemDirectoryHandle, accountId: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  const app = await top.getDirectoryHandle(OPFS_ROOT, { create });
  const backups = await app.getDirectoryHandle(OPFS_BACKUPS, { create });
  return backups.getDirectoryHandle(accountId, { create });
}

/** Explicit sign-out: delete these accounts' OPFS backups. Never touches a user-chosen native folder. */
export async function clearOpfsBackups(accountIds: string[]): Promise<void> {
  try {
    const top = await navigator.storage.getDirectory();
    const app = await top.getDirectoryHandle(OPFS_ROOT);
    const backups = await app.getDirectoryHandle(OPFS_BACKUPS);
    for (const id of accountIds) {
      try { await backups.removeEntry(id, { recursive: true }); } catch { /* none for this account */ }
    }
  } catch {
    // no OPFS or nothing stored
  }
}

export type BackupMode = 'none' | 'native' | 'opfs' | 'desktop';
export type FolderPermission = 'granted' | 'prompt' | 'none';

export interface BackupState {
  mode: BackupMode;
  permission: FolderPermission;
  supportsPicker: boolean;
  running: boolean;
  folderName?: string;
  /** Desktop app: the user's own second folder, when one is chosen. */
  secondFolder?: string;
  /** Time of the newest dated snapshot in the folder. */
  lastBackupAt?: number;
  lastError?: string;
  /** Set when there are tasks to back up and no backup has succeeded for over a day. */
  overdue?: { lastOkAt?: number };
}

type PickerWindow = Window & {
  showDirectoryPicker?: (opts?: Record<string, unknown>) => Promise<FileSystemDirectoryHandle>;
};

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(HANDLE_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadHandle(accountId: string): Promise<FileSystemDirectoryHandle | null> {
  try {
    const db = await openHandleDb();
    return await new Promise((resolve) => {
      const req = db.transaction(HANDLE_STORE, 'readonly').objectStore(HANDLE_STORE).get(accountId);
      req.onsuccess = () => { db.close(); resolve((req.result as FileSystemDirectoryHandle) ?? null); };
      req.onerror = () => { db.close(); resolve(null); };
    });
  } catch {
    return null;
  }
}

export async function saveHandle(accountId: string, handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openHandleDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite');
    tx.objectStore(HANDLE_STORE).put(handle, accountId);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: string }) => Promise<string>;
  requestPermission?: (d: { mode: string }) => Promise<string>;
};

export class BackupManager {
  state: BackupState = { mode: 'none', permission: 'none', supportsPicker: false, running: false };
  private root: DirLike | null = null;
  private handle: PermissionHandle | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hourly: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<() => void>();
  private stopped = true;
  private again = false;
  private reconnecting: Promise<boolean> | null = null;
  private disarmGesture: (() => void) | null = null;
  private health: BackupHealth | null = null;

  constructor(private readonly store: LocalStore) {}

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(next: Partial<BackupState>) {
    this.state = { ...this.state, ...next };
    this.listeners.forEach((fn) => fn());
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    await this.init();
    if (this.stopped) return;
    // A library backed up before this record existed: its newest snapshot is the last good one.
    if (!this.readHealth() && this.state.lastBackupAt) this.writeHealth({ okAt: this.state.lastBackupAt });
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisible);
    this.hourly = setInterval(() => { void this.run(); }, HOURLY_MS);
    void this.run();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.hourly) clearInterval(this.hourly);
    this.timer = this.hourly = null;
    this.disarmGesture?.();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisible);
    this.listeners.clear();
  }

  /** Coming back to the window: don't wait for the hourly run. */
  private readonly onVisible = () => {
    if (document.visibilityState === 'visible') void this.run();
  };

  private readHealth(): BackupHealth | null {
    return loadHealth(this.store.accountId) ?? this.health;
  }

  private writeHealth(health: BackupHealth): void {
    this.health = health;
    saveHealth(this.store.accountId, health);
  }

  /** Record how a run ended for a library that has something to back up, and judge the day limit. */
  private judge(ok: boolean): void {
    const now = Date.now();
    const before = this.readHealth() ?? {};
    const health: BackupHealth = ok ? { okAt: now } : { ...before, since: before.since ?? now };
    this.writeHealth(health);
    this.set({ overdue: isOverdue(health, now) ? { lastOkAt: health.okAt } : undefined });
  }

  /**
   * An unchanged library writes nothing, so a second folder that stopped taking copies would go
   * unnoticed. Write the live file again, which goes to both places (desktop app).
   */
  private async confirmSecondCopy(): Promise<void> {
    const dir = this.root as DesktopDir;
    const live = await readBackupText(dir, LIVE_NAME);
    if (live === null) return;
    await writeText(dir, LIVE_NAME, live);
    if (dir.warning) logEvent('backup-failed');
    this.set({ lastError: dir.warning });
  }

  /** Debounced: call after every local change. */
  schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.run(); }, DEBOUNCE_MS);
  }

  private async init(): Promise<void> {
    if (isDesktop()) return this.engageDesktop();
    const supportsPicker = typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';
    this.set({ supportsPicker });
    const handle = supportsPicker ? ((await loadHandle(this.store.accountId)) as PermissionHandle | null) : null;
    if (handle) {
      this.handle = handle;
      let permission = 'prompt';
      try { permission = (await handle.queryPermission?.({ mode: 'readwrite' })) ?? 'prompt'; } catch { /* treat as prompt */ }
      this.root = permission === 'granted' ? (handle as unknown as DirLike) : null;
      this.set({ mode: 'native', permission: permission === 'granted' ? 'granted' : 'prompt', folderName: handle.name });
      if (permission !== 'granted' && typeof document !== 'undefined') this.armGestureReconnect(document);
    } else if (!supportsPicker) {
      await this.engageOpfs();
    }
    await this.refreshLast();
  }

  private async engageDesktop(): Promise<void> {
    this.root = desktopBackupDir(this.store.accountId);
    this.set({ mode: 'desktop', permission: 'granted' });
    await this.refreshSecondFolder();
    await this.refreshLast();
  }

  /** Desktop app: re-read which second folder is chosen. */
  async refreshSecondFolder(): Promise<void> {
    const second = await desktopInvoke<string | null>('backup_folder').catch(() => null);
    this.set({ secondFolder: second ?? undefined, lastError: undefined });
  }

  private async engageOpfs(): Promise<void> {
    try {
      const top = await navigator.storage.getDirectory();
      this.root = (await opfsBackupDir(top, this.store.accountId, true)) as unknown as DirLike;
      this.set({ mode: 'opfs', permission: 'granted', folderName: `browser storage (${OPFS_ROOT}/${OPFS_BACKUPS})` });
    } catch (e) {
      logEvent('backup-failed', { error: e });
      this.set({ mode: 'none', permission: 'none', lastError: problemText(e, 'Choose the backup folder again.') });
    }
  }

  private async refreshLast(): Promise<void> {
    if (!this.root) return;
    try {
      const [newest] = await listBackupNames(this.root);
      const at = newest ? parseBackupFileName(newest)?.getTime() : undefined;
      if (at !== undefined) this.set({ lastBackupAt: at });
    } catch { /* listing is best effort */ }
  }

  /** Let the user pick the folder. Must be called from a click. */
  async pick(): Promise<boolean> {
    const w = window as PickerWindow;
    if (!w.showDirectoryPicker) return false;
    try {
      const handle = (await w.showDirectoryPicker({ mode: 'readwrite', id: 'tallyx-backups', startIn: 'documents' })) as PermissionHandle;
      await saveHandle(this.store.accountId, handle);
      this.handle = handle;
      this.root = handle as unknown as DirLike;
      this.set({ mode: 'native', permission: 'granted', folderName: handle.name, lastError: undefined });
      await this.refreshLast();
      void this.run(true);
      return true;
    } catch {
      return false; // cancelled
    }
  }

  /**
   * After a tab close the browser forgets the grant (permission reads 'prompt'), and
   * requestPermission needs a user gesture. So the user's first click or keypress anywhere in
   * the app asks once, and they never have to open Settings. One attempt per session: if they
   * decline, the "backups paused" chip stays for a deliberate click, with no nag loop.
   */
  armGestureReconnect(target: EventTarget): void {
    this.disarmGesture?.();
    if (!this.handle || this.state.permission !== 'prompt') return;
    const events = ['pointerdown', 'keydown'];
    const disarm = () => {
      for (const e of events) target.removeEventListener(e, onGesture, true);
      if (this.disarmGesture === disarm) this.disarmGesture = null;
    };
    const onGesture = (ev: Event) => {
      if (ev.type === 'keydown' && (ev as KeyboardEvent).key === 'Escape') return; // Escape is not an activation
      disarm();
      if (this.stopped || this.state.permission !== 'prompt') return;
      void this.reconnect();
    };
    for (const e of events) target.addEventListener(e, onGesture, true);
    this.disarmGesture = disarm;
  }

  /** Grant access to the remembered folder again. Must be called from a click. */
  reconnect(): Promise<boolean> {
    // The gesture listener and the chip's own click can land on the same click: one prompt.
    if (!this.reconnecting) {
      this.reconnecting = this.doReconnect().finally(() => { this.reconnecting = null; });
    }
    return this.reconnecting;
  }

  private async doReconnect(): Promise<boolean> {
    if (!this.handle) return this.pick();
    try {
      const p = (await this.handle.requestPermission?.({ mode: 'readwrite' })) ?? 'denied';
      if (p === 'granted') {
        this.disarmGesture?.();
        this.root = this.handle as unknown as DirLike;
        this.set({ permission: 'granted', lastError: undefined });
        await this.refreshLast();
        void this.run(true);
        return true;
      }
      this.set({ permission: 'prompt' });
    } catch (e) {
      logEvent('backup-failed', { error: e });
      this.set({ lastError: problemText(e, 'The folder could not be reconnected.') });
    }
    return false;
  }

  private async rows(): Promise<BackupRows | null> {
    const snap = await this.store.snapshot();
    return snap ? { tasks: snap.tasks, categories: snap.categories, tags: snap.tags } : null;
  }

  /** Write a snapshot now (unless nothing changed). Resolves true when the folder is up to date. */
  async run(manual = false): Promise<boolean> {
    if (this.state.running) { this.again = true; return true; }
    this.set({ running: true });
    let toBackUp = false;
    try {
      const rows = await this.rows();
      if (!rows) return false; // local copy not complete yet
      if (!hasUserData(rows)) {
        // Nothing to lose, so nothing is overdue. Never overwrite a real backup with nothing.
        this.writeHealth({});
        this.set({ overdue: undefined });
        return !!this.root;
      }
      toBackUp = true;
      if (!this.root) { // paused or not set up: the status line says why
        this.judge(false);
        return false;
      }
      const result = await runBackup(this.root, rows, new Date());
      if (result.wrote || manual) await this.refreshLast();
      if (!result.wrote && this.state.secondFolder) await this.confirmSecondCopy();
      else {
        // Only the desktop app's folder has a warning: the copy to the second folder failed.
        const warning = result.wrote ? (this.root as DesktopDir).warning : undefined;
        if (warning) logEvent('backup-failed');
        this.set({ lastError: warning });
      }
      this.judge(!this.state.lastError);
      return true;
    } catch (e) {
      logEvent('backup-failed', { error: e });
      if (this.root) this.set({ lastError: problemText(e, 'Reconnect or choose the backup folder again.') });
      // If the tasks could not even be read, go by what an earlier run found to be at stake.
      const known = this.readHealth();
      if (toBackUp || (known && (known.okAt ?? known.since) !== undefined)) this.judge(false);
      return false;
    } finally {
      this.set({ running: false });
      if (this.again && !this.stopped) { this.again = false; this.schedule(); }
    }
  }

  /** Write a snapshot even if nothing changed: the safety copy before a restore. */
  async safetySnapshot(): Promise<string | null> {
    if (!this.root) return null;
    const rows = await this.rows();
    if (!rows || !hasUserData(rows)) return null;
    const result = await runBackup(this.root, rows, new Date(), { force: true });
    await this.refreshLast();
    return result.name ?? null;
  }

  async listFolder(): Promise<string[]> {
    return this.root ? listBackupNames(this.root) : [];
  }

  async readFromFolder(name: string): Promise<string | null> {
    return this.root ? readBackupText(this.root, name) : null;
  }

  /** The current local copy as one JSON file, saved through the browser's download. */
  async download(): Promise<boolean> {
    const rows = await this.rows();
    if (!rows) return false;
    const now = new Date();
    const blob = new Blob([JSON.stringify(buildBackup(rows, now))], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = backupFileName(now);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5_000);
    return true;
  }
}

// ---- the active manager for this tab ----

let active: BackupManager | null = null;

const activeListeners = new Set<() => void>();

export function setActiveBackupManager(m: BackupManager | null): void {
  active = m;
  activeListeners.forEach((fn) => fn());
}

/** Tell the app chrome when the tab's manager appears or goes away. */
export function subscribeActiveBackupManager(fn: () => void): () => void {
  activeListeners.add(fn);
  return () => activeListeners.delete(fn);
}

export function getActiveBackupManager(): BackupManager | null {
  return active;
}
