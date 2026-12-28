import {
  FORK_COUNTER_SEED, b64urlDecode, b64urlEncode, type Delta, type Persisted, type RecordState, type Retiring, type Store,
  type TransportState,
} from './core';
import { cloudOffHere } from '@/lib/config/tallyxConfig';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { keepBoth } from './keepBoth';
import { keepEdits } from './keptEdits';
import { expandDependents, materializeKeys, recordKey, type Key } from './materialize';
import { readerOf } from './schema';

/**
 * The devsync Store over a device library's Dexie database (B2_DESIGN section 2, D4_DESIGN section 2).
 *
 * `commit(p, delta)` is ONE Dexie transaction: the `ds.state` row (every transport's cursor
 * included), the changed `ds_records`, and the Tallyx rows those records materialise to. Nothing but
 * Dexie is awaited inside it (the engine has already decrypted), so a throw anywhere rolls the whole
 * page back: the state, the rows and the cursors move together or not at all.
 */

/**
 * The `ds.state` row: the devsync `Persisted` without its records, plus a version that counts every
 * commit by any writer. Version 2 keeps one cursor per transport (spec 9.7). The `cursor` and
 * `repush` fields are what version 1 (B2) wrote; `persistedOf` reads them and maps them to `relay`.
 */
export interface DsStateRow {
  device: string;
  hlc: { l: number; c: number };
  dseq: number;
  vvSelf?: number;
  outbox: Persisted['outbox'];
  transports?: Record<string, TransportState>;
  retiring?: Retiring[];
  version: number;
  /** Version 1 only. */
  cursor?: string | null;
  /** Version 1 only. */
  repush?: boolean;
}

export const stateRowOf = (p: Persisted, version: number): DsStateRow => ({
  device: p.device,
  hlc: p.hlc,
  dseq: p.dseq,
  vvSelf: p.vvSelf,
  outbox: p.outbox,
  transports: p.transports,
  ...(p.retiring?.length ? { retiring: p.retiring } : {}),
  version,
});

/**
 * The persisted value of a stored row. A version 1 row (no `transports`) becomes the relay transport
 * with its cursor and flag, and its envelopes are pending for relay only (spec 9.7). The engine
 * completes the migration when it opens the store.
 */
export function persistedOf(row: DsStateRow, state: Persisted['state']): Persisted {
  const vvSelf = typeof row.vvSelf === 'number' ? row.vvSelf : FORK_COUNTER_SEED;
  if (row.transports) {
    return {
      v: 2, device: row.device, hlc: row.hlc, dseq: row.dseq, vvSelf, outbox: row.outbox,
      transports: row.transports, ...(row.retiring ? { retiring: row.retiring } : {}), state,
    };
  }
  const outbox = { changes: row.outbox.changes, envelopes: row.outbox.envelopes.map((e) => ({ ...e, pending: ['relay'] })) };
  return {
    v: 2, device: row.device, hlc: row.hlc, dseq: row.dseq, vvSelf, outbox,
    transports: { relay: { cursor: row.cursor ?? null, repush: row.repush === true } }, state,
  };
}

/** A library's sync state with nothing in it yet (a joining library, or a seeded one before its first commit). */
export function freshPersisted(device: string): Persisted {
  return {
    v: 2, device, hlc: { l: 0, c: 0 }, dseq: 0, vvSelf: 0,
    outbox: { changes: [], envelopes: [] }, transports: {}, state: { v: 1, colls: {} },
  };
}

export const syncTables = (db: TallyxDeviceDb) => [db.ds, db.ds_records, db.tasks, db.categories, db.tags, db.tombstones];

export async function readStateRow(db: TallyxDeviceDb): Promise<DsStateRow | undefined> {
  return (await db.ds.get('state'))?.value as DsStateRow | undefined;
}

/** The stored cursor of one transport ("relay", "lan"), or null when it has none. Reads a version 1 row as the relay. */
export async function cursorOf(db: TallyxDeviceDb, transport: string): Promise<string | null> {
  const row = await readStateRow(db);
  if (!row) return null;
  return persistedOf(row, { v: 1, colls: {} }).transports[transport]?.cursor ?? null;
}

/** True when this library syncs by relay (it has a `ds.state` row). */
export async function isSyncedLibrary(db: TallyxDeviceDb): Promise<boolean> {
  return (await db.ds.get('state')) !== undefined;
}

export async function readLibraryKey(db: TallyxDeviceDb): Promise<Uint8Array | null> {
  const v = (await db.ds.get('secret'))?.value;
  return typeof v === 'string' ? b64urlDecode(v) : null;
}

export async function writeLibraryKey(db: TallyxDeviceDb, key: Uint8Array): Promise<void> {
  await db.ds.put({ key: 'secret', value: b64urlEncode(key) });
}

/** The relay recorded for this library. Undefined also when its recorded choice is "no relay". */
export async function readRelayUrl(db: TallyxDeviceDb): Promise<string | undefined> {
  const v = (await db.ds.get('relayUrl'))?.value;
  return typeof v === 'string' ? v : undefined;
}

/**
 * The relay this library really uses: its recorded one, none, or (nothing recorded) the app's. None in a
 * copy with cloud sync off; the record is left alone, for a copy that turns it on again.
 */
export async function effectiveRelay(db: TallyxDeviceDb, appRelay: string | undefined): Promise<string | undefined> {
  const v = (await db.ds.get('relayUrl'))?.value;
  if (v === null || cloudOffHere()) return undefined;
  return typeof v === 'string' ? v : appRelay;
}

/**
 * The relay for something that must reach one. A library recorded as having none is refused: it
 * never falls back to the app's relay.
 */
export async function requireRelay(db: TallyxDeviceDb, appRelay: string): Promise<string> {
  const relay = await effectiveRelay(db, appRelay);
  if (relay === undefined) throw new Error('This library does not sync through an online service');
  return relay;
}

/** Record this library's relay; `null` records that it has none. */
export async function writeRelayUrl(db: TallyxDeviceDb, url: string | null): Promise<void> {
  await db.ds.put({ key: 'relayUrl', value: url });
}

/**
 * The relay the person chose under Advanced for their sign-in email. A pairing code never writes it:
 * a relay that only a code named must not be sent an email address (see `signInTarget`).
 */
export async function readChosenRelayUrl(db: TallyxDeviceDb): Promise<string | undefined> {
  const v = (await db.ds.get('chosenRelayUrl'))?.value;
  return typeof v === 'string' ? v : undefined;
}

export async function writeChosenRelayUrl(db: TallyxDeviceDb, url: string): Promise<void> {
  await db.ds.put({ key: 'chosenRelayUrl', value: url });
}

/** The local network host of this library (`http://host:port`), when one is set (spec 8.12). */
export async function readLanUrl(db: TallyxDeviceDb): Promise<string | undefined> {
  const v = (await db.ds.get('lanUrl'))?.value;
  return typeof v === 'string' ? v : undefined;
}

export async function writeLanUrl(db: TallyxDeviceDb, url: string | undefined): Promise<void> {
  if (url === undefined) await db.ds.delete('lanUrl');
  else await db.ds.put({ key: 'lanUrl', value: url });
}

/** This device hosts the library on the local network (the Mac app, src/lib/devsync/host.ts). */
export interface LanHostRecord {
  on: boolean;
  /** Kept when off: paired devices have it. */
  port: number;
  /** This computer's `.local` name, which pairing codes carry. */
  name: string;
  /** The port used before was taken, so paired devices need the code again. */
  moved?: boolean;
  /** Web pages allowed to sync with this host (browser origins). None unless the person adds one. */
  origins?: string[];
}

export async function readLanHost(db: TallyxDeviceDb): Promise<LanHostRecord | undefined> {
  const v = (await db.ds.get('lanHost'))?.value as LanHostRecord | undefined;
  return v && typeof v.port === 'number' && typeof v.name === 'string' ? v : undefined;
}

export async function writeLanHost(db: TallyxDeviceDb, host: LanHostRecord | undefined): Promise<void> {
  if (host === undefined) await db.ds.delete('lanHost');
  else await db.ds.put({ key: 'lanHost', value: host });
}

/** How the hosting computer itself reaches its host. */
export const hostLoopbackUrl = (port: number): string => `http://127.0.0.1:${port}`;

/** How other devices reach it, while it is on. */
export const hostAddress = (h: LanHostRecord): string | undefined => (h.on ? `http://${h.name}:${h.port}` : undefined);

export class DexieDevsyncStore implements Store {
  private cache: { version: number; p: Persisted } | null = null;

  constructor(readonly db: TallyxDeviceDb) {}

  async load(): Promise<Persisted | null> {
    const { db } = this;
    const loaded = await db.transaction('r', db.ds, db.ds_records, async () => {
      const row = await readStateRow(db);
      if (!row) return null;
      if (this.cache?.version === row.version) return { row, recs: null };
      return { row, recs: await db.ds_records.toArray() };
    });
    if (!loaded) return null;
    // The engine mutates what it loads, so it gets a copy; the cache is only ever replaced, never edited.
    if (!loaded.recs) return structuredClone(this.cache!.p);
    const colls: Record<string, Record<string, RecordState>> = Object.create(null);
    for (const r of loaded.recs) (colls[r.coll] ??= Object.create(null))[r.id] = r.rec;
    const p = persistedOf(loaded.row, { v: 1, colls });
    this.cache = { version: loaded.row.version, p: structuredClone(p) };
    return p;
  }

  async commit(p: Persisted, delta: Delta): Promise<void> {
    const { db } = this;
    try {
      const version = await db.transaction('rw', syncTables(db), async () => {
        const next = ((await readStateRow(db))?.version ?? 0) + 1;
        const keys: Key[] = delta.records.map(([c, i]) => [c, i]);
        // What another device sent may have been written apart from what was here, or a delete may
        // not have seen an edit: add the copies in this same transaction. (`p` is the engine's live
        // value, so it pushes them too.)
        if (delta.source === 'remote') {
          const remote = [...keys];
          keys.push(...keepBoth(p, remote), ...keepEdits(p, remote));
        }
        const old = keys.length ? await db.ds_records.bulkGet(keys) : [];
        const wasVisible = new Map<string, boolean>();
        keys.forEach((k, i) => wasVisible.set(recordKey(...k), old[i]?.rec.alive?.[0] === true));

        await db.ds.put({ key: 'state', value: stateRowOf(p, next) });
        const rows = keys.flatMap(([coll, id]) => {
          const rec = p.state.colls[coll]?.[id];
          return rec ? [{ coll, id, rec }] : [];
        });
        if (rows.length) await db.ds_records.bulkPut(rows);

        if (keys.length) {
          const all = expandDependents(p.state, keys, wasVisible);
          await materializeKeys(db, readerOf(p.state), all, new Date().toISOString());
        }
        return next;
      });
      this.cache = { version, p: structuredClone(p) };
    } catch (e) {
      this.cache = null; // memory may be ahead of the database; the next load reads it back
      throw e;
    }
  }
}
