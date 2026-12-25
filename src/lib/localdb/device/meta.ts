import Dexie, { type Table } from 'dexie';
import { createId } from '@paralleldrive/cuid2';
import { META_DB_NAME } from './db';

/**
 * `tallyx-meta`: which mode this browser is in and which device library is active
 * (OSS_DEVICE_FIRST_PLAN 5.1). A browser can hold server copies (`tallyx-<accountId>`) and device
 * libraries (`tallyx-lib-<libraryId>`) side by side; this database is only the pointer.
 */
interface MetaRow { key: string; value: unknown }

class MetaDb extends Dexie {
  meta!: Table<MetaRow, string>;
  constructor() {
    super(META_DB_NAME);
    this.version(1).stores({ meta: 'key' });
  }
}

/** What an unnamed library is called in the sidebar and settings. */
export const DEFAULT_LIBRARY_NAME = 'My tasks';

const K_ACTIVE = 'activeLibraryId';
const K_LIBRARIES = 'libraries';
/** Set with the first library, so examples are never offered again, even if every library is removed. */
const K_SAMPLES_OFFERED = 'samplesOffered';

export interface DeviceLibrary {
  libraryId: string;
  createdAt: string;
  /** Shown in the sidebar. Absent until the user names it (B2 relay mode sets it). */
  name?: string;
  /** The relay mailbox this library syncs with (not secret). Set when relay sync is on. */
  mailboxId?: string;
  /** Set while a joined library is still downloading; it is not offered or activated until it ends. */
  joining?: boolean;
  /** This browser's very first library: it starts with example tasks. */
  samples?: boolean;
}

/** The active device library, created on first use. Opens the meta database only. */
export async function getOrCreateActiveLibrary(): Promise<DeviceLibrary> {
  const db = new MetaDb();
  try {
    return await db.transaction('rw', db.meta, async () => {
      const libs = ((await db.meta.get(K_LIBRARIES))?.value as DeviceLibrary[] | undefined) ?? [];
      const activeId = (await db.meta.get(K_ACTIVE))?.value as string | undefined;
      const active = libs.find((l) => l.libraryId === activeId);
      if (active) return active;
      const first = libs.length === 0 && !(await db.meta.get(K_SAMPLES_OFFERED));
      const lib: DeviceLibrary = { libraryId: createId(), createdAt: new Date().toISOString(), ...(first ? { samples: true } : {}) };
      await db.meta.bulkPut([
        { key: K_SAMPLES_OFFERED, value: true },
        { key: K_LIBRARIES, value: [...libs, lib] },
        { key: K_ACTIVE, value: lib.libraryId },
      ]);
      return lib;
    });
  } finally {
    db.close();
  }
}

// ---- library registry (B2: relay libraries and joins) ----

async function withMeta<T>(fn: (db: MetaDb) => Promise<T>): Promise<T> {
  const db = new MetaDb();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

export async function listLibraries(): Promise<DeviceLibrary[]> {
  return withMeta(async (db) => ((await db.meta.get(K_LIBRARIES))?.value as DeviceLibrary[] | undefined) ?? []);
}

export async function getActiveLibraryId(): Promise<string | undefined> {
  return withMeta(async (db) => (await db.meta.get(K_ACTIVE))?.value as string | undefined);
}

/**
 * Register a new library without switching to it. `mailboxId` (the relay mailbox the library
 * syncs with, which is not secret) lets a second join of the same library find this one. A library
 * with `joining: true` is still downloading and never becomes the default.
 */
export async function createLibrary(init: { name?: string; mailboxId?: string; joining?: boolean } = {}): Promise<DeviceLibrary> {
  return withMeta((db) => db.transaction('rw', db.meta, async () => {
    const libs = ((await db.meta.get(K_LIBRARIES))?.value as DeviceLibrary[] | undefined) ?? [];
    const lib: DeviceLibrary = { libraryId: createId(), createdAt: new Date().toISOString(), ...init };
    await db.meta.put({ key: K_LIBRARIES, value: [...libs, lib] });
    return lib;
  }));
}

export async function updateLibrary(libraryId: string, patch: Partial<Omit<DeviceLibrary, 'libraryId'>>): Promise<void> {
  await withMeta((db) => db.transaction('rw', db.meta, async () => {
    const libs = ((await db.meta.get(K_LIBRARIES))?.value as DeviceLibrary[] | undefined) ?? [];
    const next = libs.map((l) => {
      if (l.libraryId !== libraryId) return l;
      const merged: Record<string, unknown> = { ...l, ...patch };
      for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
      return merged as unknown as DeviceLibrary;
    });
    await db.meta.put({ key: K_LIBRARIES, value: next });
  }));
}

export async function setActiveLibrary(libraryId: string): Promise<void> {
  await withMeta(async (db) => { await db.meta.put({ key: K_ACTIVE, value: libraryId }); });
}

/** Forget a library in the registry (the caller deletes its database). The active pointer moves off it. */
export async function removeLibrary(libraryId: string): Promise<void> {
  await withMeta((db) => db.transaction('rw', db.meta, async () => {
    const libs = ((await db.meta.get(K_LIBRARIES))?.value as DeviceLibrary[] | undefined) ?? [];
    await db.meta.put({ key: K_LIBRARIES, value: libs.filter((l) => l.libraryId !== libraryId) });
    if ((await db.meta.get(K_ACTIVE))?.value === libraryId) await db.meta.delete(K_ACTIVE);
  }));
}

/** Per-device bookkeeping that must not sync (e.g. which reminders this device already showed). */
export async function readDeviceMeta<T>(key: string): Promise<T | undefined> {
  const db = new MetaDb();
  try {
    return (await db.meta.get(`device:${key}`))?.value as T | undefined;
  } finally {
    db.close();
  }
}

export async function writeDeviceMeta(key: string, value: unknown): Promise<void> {
  const db = new MetaDb();
  try {
    await db.meta.put({ key: `device:${key}`, value });
  } finally {
    db.close();
  }
}
