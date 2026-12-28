import {
  buildChange, encodeHlc, generateDeviceId, mergeChange,
  type Change,
} from './core';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { AS_OF, asRestored, changedSince } from './asOf';
import { CATEGORIES, LIBRARY, LIBRARY_ID, SCHEMA, TAGS, TASKS, rowToRegisters, type Row } from './schema';
import { freshPersisted, stateRowOf, syncTables, writeLibraryKey } from './store';

/**
 * "Turn on relay" for an existing device library (B2_DESIGN section 2, "Seeding"): in ONE
 * transaction, one `create` per visible row, written straight into the synced state and the
 * outbox. Every register gets the HLC `(row.updatedAt in ms, 0, this device)` (plan 8.5; rows sharing a millisecond take counter 1, 2, ...), so a
 * device that edited the same task more recently, anywhere, still wins field by field. `p.hlc` ends
 * as the largest of them, so the first live write ticks past every seeded stamp. Rows that are
 * already tombstoned are not in the tables, so they are not seeded.
 */

export class AlreadySyncedError extends Error {
  constructor() {
    super('This library already syncs by relay');
    this.name = 'AlreadySyncedError';
  }
}

const msOf = (row: Row, fallback: number): number => {
  for (const k of ['updatedAt', 'createdAt']) {
    const t = typeof row[k] === 'string' ? Date.parse(row[k] as string) : NaN;
    if (Number.isFinite(t) && t >= 0) return t;
  }
  return fallback;
};

export interface SeedOptions {
  /** The library key K. */
  key: Uint8Array;
  /** The library's display name (becomes the synced `library` record). */
  name: string;
  now?: () => number;
}

export async function seedLibrary(db: TallyxDeviceDb, o: SeedOptions): Promise<{ device: string; seeded: number }> {
  const wall = (o.now ?? Date.now)();
  return db.transaction('rw', [...syncTables(db)], async () => {
    if (await db.ds.get('state')) throw new AlreadySyncedError();
    const device = generateDeviceId();
    const p = freshPersisted(device);
    // The seeded changes are already in the outbox: the relay sends them on its first cycle, no re-push.
    p.transports = { relay: { cursor: null, repush: false } };
    // One HLC per seeded record, `(updatedAt ms, 0, device)`; rows that share a millisecond take the next
    // counter, so no two seeded changes carry the same stamp (a device never issues one twice).
    const nextCounter = new Map<number, number>();
    const emit = (coll: string, id: string, fields: Record<string, unknown>, ms: number, type: 'create' | 'edit' = 'create') => {
      const c = nextCounter.get(ms) ?? 0;
      if (c > 0xffff) throw new RangeError(`too many rows share one timestamp (${ms})`);
      nextCounter.set(ms, c + 1);
      const h = encodeHlc(ms, c, device);
      const ch: Change = buildChange(p.state, SCHEMA, device, h, { type, coll, id, fields }, p.vvSelf);
      if (!mergeChange(p.state, ch, SCHEMA)) throw new TypeError(`cannot seed ${coll}/${id}`);
      p.outbox.changes.push(ch);
      if (ms > p.hlc.l || (ms === p.hlc.l && c > p.hlc.c)) p.hlc = { l: ms, c };
    };

    let seeded = 0;
    for (const [coll, table] of [[CATEGORIES, db.categories], [TAGS, db.tags], [TASKS, db.tasks]] as const) {
      for (const row of (await table.toArray()) as unknown as Row[]) {
        const ms = msOf(row, wall);
        const was = coll === TASKS ? asRestored(row) : undefined;
        // Restored and then changed: what was not changed keeps the age it had in the file.
        if (was && msOf(was, wall) < ms) {
          emit(coll, row.id as string, { ...rowToRegisters(coll, was), [AS_OF]: was.updatedAt }, msOf(was, wall));
          emit(coll, row.id as string, changedSince(row, was), ms, 'edit');
        } else {
          emit(coll, row.id as string, rowToRegisters(coll, row), ms);
        }
        seeded++;
      }
    }
    emit(LIBRARY, LIBRARY_ID, { name: o.name }, wall);

    await writeLibraryKey(db, o.key);
    await db.ds.put({ key: 'libraryName', value: o.name });
    await db.ds.put({ key: 'state', value: stateRowOf(p, 1) });
    const rows = Object.entries(p.state.colls).flatMap(([coll, recs]) => Object.entries(recs).map(([id, rec]) => ({ coll, id, rec })));
    await db.ds_records.bulkPut(rows);
    return { device, seeded };
  });
}
