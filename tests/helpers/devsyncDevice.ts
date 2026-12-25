/* eslint-disable @typescript-eslint/no-explicit-any -- test rows are read by field name; the shape is the Dexie row, loosely typed on purpose */
import 'fake-indexeddb/auto';
import { createId } from '@paralleldrive/cuid2';
import { Engine, RelayClient, deriveKeys, generateDeviceId, generateLibraryKey, type EngineEvent, type Timers } from '@/lib/devsync/core';
import { DeviceStore } from '@/lib/localdb/device/store';
import { commitDeviceOps } from '@/lib/localdb/device/commit';
import { DEVICE_USER_ID, type TallyxDeviceDb } from '@/lib/localdb/device/db';
import type { Op } from '@/lib/localdb/outbox';
import { SCHEMA } from '@/lib/devsync/schema';
import { DexieDevsyncStore, freshPersisted, readLibraryKey, stateRowOf, writeLibraryKey } from '@/lib/devsync/store';
import { transportSlots } from '@/lib/devsync/transports';
import { txLockFor } from '@/lib/devsync/locks';
import { seedLibrary } from '@/lib/devsync/seed';

/** Timers that never fire: a test drives sync by calling `sync()`. `fire()` runs what an engine scheduled (backoff). */
export class ManualTimers implements Timers {
  pending: Array<{ fn: () => void; ms: number }> = [];
  set(fn: () => void, ms: number): unknown { const h = { fn, ms }; this.pending.push(h); return h; }
  clear(h: unknown): void { this.pending = this.pending.filter((x) => x !== h); }
  fire(): void { const h = this.pending.shift(); h?.fn(); }
}

/** One device of a relay library: its own Dexie database, plus a devsync engine over it when it syncs. */
export class SyncDevice {
  readonly events: EngineEvent[] = [];
  readonly timers = new ManualTimers();
  private engine: Engine | null = null;
  fetchImpl?: ConstructorParameters<typeof RelayClient>[0]['fetch'];
  /** The LAN host's fetch (D4): set it to fail the host on its own. */
  lanFetchImpl?: ConstructorParameters<typeof RelayClient>[0]['fetch'];
  /** `http://host:port` of a local network host this device also syncs with, when set. */
  lanUrl?: string;
  now?: () => number;

  private constructor(readonly store: DeviceStore, readonly relayUrl: string) {}

  get db(): TallyxDeviceDb { return this.store.deviceDb; }
  get libraryId(): string { return this.store.libraryId; }

  /** A device library that already holds some rows is seeded (turn on relay); an empty one with a key joins. */
  static async create(relayUrl: string, o: { key?: Uint8Array; libraryId?: string; name?: string; lanUrl?: string; seedWith?: (d: SyncDevice) => Promise<void> } = {}): Promise<SyncDevice> {
    const store = new DeviceStore(o.libraryId ?? createId());
    await store.init();
    const dev = new SyncDevice(store, relayUrl);
    if (o.lanUrl) dev.lanUrl = o.lanUrl;
    if (o.key) {
      await writeLibraryKey(store.deviceDb, o.key);
      const p = freshPersisted(generateDeviceId());
      p.transports = { relay: { cursor: null, repush: false } };
      await store.deviceDb.ds.put({ key: 'state', value: stateRowOf(p, 1) });
    } else {
      if (o.seedWith) await o.seedWith(dev);
      await seedLibrary(store.deviceDb, { key: generateLibraryKey(), name: o.name ?? 'Test library' });
    }
    return dev;
  }

  /** Open a second handle on the same database (a second tab of one device). */
  static async sameDatabase(other: SyncDevice): Promise<SyncDevice> {
    const store = new DeviceStore(other.libraryId);
    await store.init();
    const dev = new SyncDevice(store, other.relayUrl);
    dev.lanUrl = other.lanUrl;
    return dev;
  }

  async key(): Promise<Uint8Array> { return (await readLibraryKey(this.db))!; }

  write(ops: Op[]): Promise<void> { return commitDeviceOps(this.db, ops, DEVICE_USER_ID); }

  async getEngine(): Promise<Engine> {
    if (this.engine) return this.engine;
    const keys = await deriveKeys(await this.key());
    this.engine = await Engine.create({
      keys, schema: SCHEMA, store: new DexieDevsyncStore(this.db), txLock: txLockFor(this.libraryId), timers: this.timers,
      transports: transportSlots(keys, {
        relayUrl: this.relayUrl, ...(this.lanUrl ? { lanUrl: this.lanUrl } : {}),
        ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}), ...(this.lanFetchImpl ? { lanFetch: this.lanFetchImpl } : {}),
        ...(this.now ? { now: this.now } : {}),
      }),
      ...(this.now ? { now: this.now } : {}),
      onEvent: (e) => this.events.push(e),
    });
    return this.engine;
  }

  /** One full cycle: push this device's changes, pull the relay's. */
  async sync(): Promise<void> {
    const e = await this.getEngine();
    await e.kick();
  }

  async tasks(): Promise<Array<Record<string, any>>> { return (await this.db.tasks.toArray()) as Array<Record<string, any>>; }
  async task(id: string): Promise<Record<string, any> | undefined> { return (await this.db.tasks.get(id)) as Record<string, any> | undefined; }

  /** Stop this device's engine. The next `sync()` builds a new one from what the database holds now (a restart). */
  restart(): void {
    this.engine?.stop();
    this.engine = null;
  }

  close(): void {
    this.engine?.stop();
    this.engine = null;
    this.store.db.close();
  }
}

// ---- op builders (the same ops writes.ts sends) ----
export const createTask = (id: string, input: Record<string, unknown>): Op => ({ kind: 'task.create', entityId: id, payload: { id, input } });
export const patchTask = (id: string, fields: Record<string, unknown>): Op => ({ kind: 'task.patch', entityId: id, payload: { id, fields } });
export const deleteTask = (id: string): Op => ({ kind: 'task.delete', entityId: id, payload: { id } });
export const completeTask = (id: string, completed: boolean, completedAt?: string): Op => ({ kind: 'task.complete', entityId: id, payload: { id, completed, ...(completedAt ? { completedAt } : {}) } });
export const addTags = (id: string, tagIds: string[]): Op => ({ kind: 'task.bulk', entityId: id, payload: { id, action: 'addTags', payload: { tagIds } } });
export const createTag = (id: string, name: string): Op => ({ kind: 'tag.create', entityId: id, payload: { id, input: { name } } });
export const deleteTag = (id: string): Op => ({ kind: 'tag.delete', entityId: id, payload: { id } });
export const createCategory = (id: string, name: string, parentId?: string): Op => ({ kind: 'category.create', entityId: id, payload: { id, input: { name, ...(parentId ? { parentId } : {}) } } });
export const deleteCategory = (id: string): Op => ({ kind: 'category.delete', entityId: id, payload: { id } });
