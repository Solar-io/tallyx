import type { Table } from 'dexie';
import {
  applyLocalWrite, canonicalJson, isVisible, reviveState, hlcPhysical,
  type Op, type RecordState,
} from './core';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { versionFields } from './keepBoth';
import { SEEN, isDeletable, seenBy } from './keptEdits';
import { withLock, txLockName } from './locks';
import { materializeKeys, recordKey, type Key } from './materialize';
import {
  CATEGORIES, SCHEMA, TAGS, TASKS, normalize, readerOf, registersToRow, rowToRegisters, valuesOf, TAG_PREFIX,
  type Row,
} from './schema';
import { persistedOf, readStateRow, stateRowOf, syncTables } from './store';

/**
 * Local writes in a relay library: ONE Dexie transaction (B2_DESIGN section 2, "Local writes").
 *
 * The caller's `body` applies the user's ops to the Dexie rows exactly as a device-only library
 * does, including the recurrence successor spawn and retraction. That spawn therefore happens only
 * here, on the device where the user acted; this file never imports it (the body is injected, and
 * ESLint forbids the import). After the body, the rows it touched are turned into devsync changes
 * and stamped with HLCs and `alive` registers in the same transaction, so the rows, the synced
 * state, the HLC and the outbox move together.
 */

const TABLES = (db: TallyxDeviceDb): Record<string, Table<Row, string>> => ({
  [TASKS]: db.tasks as unknown as Table<Row, string>,
  [CATEGORIES]: db.categories as unknown as Table<Row, string>,
  [TAGS]: db.tags as unknown as Table<Row, string>,
});

/** Which rows `body` wrote or deleted, by Dexie table hooks scoped to this transaction. */
function captureWrites(db: TallyxDeviceDb, tx: unknown, touched: Map<string, Key>): () => void {
  const off: Array<() => void> = [];
  for (const [coll, table] of Object.entries(TABLES(db))) {
    const mark = (id: unknown, trans: unknown) => { if (trans === tx && typeof id === 'string') touched.set(recordKey(coll, id), [coll, id]); };
    const creating = (_k: unknown, obj: Row, trans: unknown) => { mark(obj.id, trans); };
    const updating = (_m: unknown, id: unknown, _o: unknown, trans: unknown) => { mark(id, trans); };
    const deleting = (id: unknown, _o: unknown, trans: unknown) => { mark(id, trans); };
    table.hook('creating', creating as never);
    table.hook('updating', updating as never);
    table.hook('deleting', deleting as never);
    off.push(() => {
      table.hook('creating').unsubscribe(creating as never);
      table.hook('updating').unsubscribe(updating as never);
      table.hook('deleting').unsubscribe(deleting as never);
    });
  }
  return () => off.forEach((f) => f());
}

/** The registers that differ between the row the user's ops left and what the state says, normalised the same way. */
export function diffRegisters(want: Record<string, unknown>, have: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(want)) {
    if (!(k in have) || canonicalJson(want[k]) !== canonicalJson(have[k])) out[k] = want[k];
  }
  for (const k of Object.keys(have)) {
    if (k.startsWith(TAG_PREFIX) && !(k in want)) out[k] = false; // a tag taken off
  }
  return out;
}

export interface CommitSyncedOptions {
  /** Wall clock for HLC ticks (tests). */
  now?: () => number;
}

/**
 * Run `body` (which applies ops to the Dexie rows) and stamp what it changed, atomically, under the
 * library's transaction lock. A library without `ds.state` is a plain device library: the body just runs.
 * Resolves with the records the commit changed.
 */
export function commitSynced(db: TallyxDeviceDb, body: () => Promise<void>, o: CommitSyncedOptions = {}): Promise<Key[]> {
  return withLock(txLockName(db.libraryId), () =>
    db.transaction('rw', syncTables(db), async (tx) => {
      const stateRow = await readStateRow(db);
      if (!stateRow) { await body(); return []; }

      const touched = new Map<string, Key>();
      const release = captureWrites(db, tx, touched);
      try { await body(); } finally { release(); }
      if (touched.size === 0) return [];

      const keys = [...touched.values()].sort((a, b) => (a[0] + '\u0000' + a[1]).localeCompare(b[0] + '\u0000' + b[1]));
      const tables = TABLES(db);
      const rows = await Promise.all(keys.map(([c, i]) => tables[c]!.get(i)));

      // Partial state: the touched records, their task ancestors (materialising checks them), every category and tag.
      const colls: Record<string, Record<string, RecordState>> = {};
      const put = (coll: string, id: string, rec: RecordState | undefined) => { if (rec) (colls[coll] ??= {})[id] = rec; };
      (await db.ds_records.bulkGet(keys)).forEach((r, i) => put(keys[i]![0], keys[i]![1], r?.rec));
      for (const r of await db.ds_records.where('coll').anyOf(CATEGORIES, TAGS).toArray()) put(r.coll, r.id, r.rec);
      let frontier = new Set<string>();
      // (A parent the body just set is only on the row, not yet in the record: load it too, or the new
      // child would look orphaned and be materialised away.)
      keys.forEach(([c, i], n) => {
        if (c !== TASKS) return;
        for (const pid of [valuesOf(colls[TASKS]?.[i]).parentTaskId, (rows[n] as Row | undefined)?.parentTaskId]) {
          if (typeof pid === 'string' && pid) frontier.add(pid);
        }
      });
      for (let depth = 0; frontier.size && depth < 1000; depth++) {
        const ids = [...frontier].filter((id) => !colls[TASKS]?.[id]);
        frontier = new Set();
        (await db.ds_records.bulkGet(ids.map((id) => [TASKS, id] as [string, string]))).forEach((r, i) => {
          put(TASKS, ids[i]!, r?.rec);
          const pid = valuesOf(r?.rec).parentTaskId;
          if (typeof pid === 'string' && pid) frontier.add(pid);
        });
      }

      const p = persistedOf(stateRow, reviveState({ v: 1, colls }));
      const wall = (o.now ?? Date.now)();
      const reader = readerOf(p.state);

      // 1. existence: a row with no live record is a create (or a revive); a live record with no row is a delete
      const structural: Op[] = [];
      const edits: Array<{ coll: string; id: string; row: Row }> = [];
      keys.forEach(([coll, id], i) => {
        const row = rows[i];
        const live = isVisible(reader.rec(coll, id));
        if (row && !live) structural.push({ type: 'create', coll, id, fields: rowToRegisters(coll, row) });
        else if (!row && live) structural.push({ type: 'delete', coll, id });
        else if (row && live) edits.push({ coll, id, row });
      });
      const changes = applyLocalWrite(p, SCHEMA, structural, wall);

      // 2. edits: only the registers whose value differs from what the state already says, after this
      //    commit's creates and deletes. A cascade that only normalises (a category delete clearing a
      //    task's categoryId, a tag delete filtering tagIds) therefore emits nothing.
      const editOps: Op[] = [];
      // What this device had seen of what it deletes, so that an edit it had not seen is kept.
      const deleted = structural.filter((o) => o.type === 'delete' && isDeletable(o.coll));
      if (deleted.length) {
        const seen = seenBy(deleted.map((o) => reader.rec(o.coll, o.id)));
        for (const o of deleted) editOps.push({ type: 'edit', coll: o.coll, id: o.id, fields: { [SEEN]: seen } });
      }
      for (const { coll, id, row } of edits) {
        const rec = reader.rec(coll, id);
        const iso = new Date(rec?.alive ? hlcPhysical(rec.alive[1]) : 0).toISOString();
        const have = rowToRegisters(coll, normalize(coll, registersToRow(coll, id, valuesOf(rec), iso), reader));
        const fields = diffRegisters(rowToRegisters(coll, normalize(coll, row, reader)), have);
        const onlyStamp = Object.keys(fields).every((k) => k === 'updatedAt');
        if (onlyStamp) continue;
        if (coll === TASKS) Object.assign(fields, versionFields(rec, p.device, fields));
        editOps.push({ type: 'edit', coll, id, fields });
      }
      changes.push(...applyLocalWrite(p, SCHEMA, editOps, wall));
      if (changes.length === 0) return [];

      const changed = new Map<string, Key>();
      for (const c of changes) changed.set(recordKey(c.coll, c.id), [c.coll, c.id]);
      await db.ds.put({ key: 'state', value: stateRowOf(p, stateRow.version + 1) });
      await db.ds_records.bulkPut([...changed.values()].map(([coll, id]) => ({ coll, id, rec: p.state.colls[coll]![id]! })));
      await materializeKeys(db, reader, keys, new Date(wall).toISOString());
      return keys;
    }),
  );
}
