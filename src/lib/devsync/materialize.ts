import { hlcPhysical, isVisible, type RecordState, type State } from './core';
import type { LocalCategory, LocalTag, LocalTask } from '@/lib/localdb/db';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import {
  CATEGORIES, LIBRARY, LIBRARY_ID, TAG_PREFIX, TAGS, TASKS,
  categoryChain, normalize, readerOf, registersToRow, valuesOf, type Row, type StateReader,
} from './schema';

/**
 * Records -> Dexie rows (B2_DESIGN section 2). The rows are a pure projection of the synced state:
 * every row can be rebuilt from `ds_records`, and nothing materialised here is ever written back
 * (spec 5.5).
 *
 * THIS FILE MUST NEVER IMPORT THE SPAWNER (`device/spawn`, `recurrence/successor`). A completion that
 * arrives from another device is only a record. The device that completed the task already wrote
 * the successor as its own record (deterministic `occ_` id), and it reaches this device as an
 * ordinary record, so the receiving device can neither spawn nor retract. ESLint enforces the rule
 * (`no-restricted-imports` on `src/lib/devsync/**`).
 */

export type Key = [string, string];
const MAX_CHAIN = 10_000;
const keyOf = (coll: string, id: string): string => coll + '\u0000' + id;

const isoOf = (rec: RecordState | undefined): string => {
  const h = rec?.alive?.[1];
  return h ? new Date(hlcPhysical(h)).toISOString() : new Date(0).toISOString();
};

/** The ancestors of a task are all visible, and the chain has no cycle. */
function ancestryVisible(id: string, reader: StateReader): boolean {
  const seen = new Set<string>([id]);
  let cur = valuesOf(reader.rec(TASKS, id)).parentTaskId;
  for (let i = 0; typeof cur === 'string' && cur !== '' && i < MAX_CHAIN; i++) {
    if (seen.has(cur)) return false; // a cycle: none of its members is reachable from the root
    seen.add(cur);
    const parent = reader.rec(TASKS, cur);
    if (!isVisible(parent)) return false;
    cur = valuesOf(parent).parentTaskId;
  }
  return true;
}

/**
 * Write the rows for `keys` from `reader` into Dexie, inside the caller's transaction (which must
 * cover tasks, categories, tags, tombstones and ds). Only Dexie is awaited here: any throw aborts
 * the caller's whole transaction.
 */
export async function materializeKeys(db: TallyxDeviceDb, reader: StateReader, keys: Key[], now: string): Promise<void> {
  for (const [coll, id] of keys) {
    const rec = reader.rec(coll, id);
    if (coll === TASKS) {
      if (!isVisible(rec) || !ancestryVisible(id, reader)) {
        await db.tasks.delete(id);
        if (rec && !(await db.tombstones.get(id))) {
          const seriesId = valuesOf(rec).seriesId;
          await db.tombstones.put({ id, entity: 'task', reason: 'delete', seriesId: typeof seriesId === 'string' ? seriesId : null, deletedAt: now });
        }
        continue;
      }
      const row = normalize(TASKS, registersToRow(TASKS, id, valuesOf(rec), isoOf(rec)), reader);
      await db.tasks.put(row as unknown as LocalTask);
      await db.tombstones.delete(id);
    } else if (coll === CATEGORIES) {
      if (!isVisible(rec)) { await db.categories.delete(id); continue; }
      const chain = categoryChain(id, reader);
      const row: Row = {
        ...registersToRow(CATEGORIES, id, valuesOf(rec), isoOf(rec)),
        parentId: chain.length ? chain[chain.length - 1]! : null,
        depth: chain.length,
        path: chain.map((c) => '/' + c).join(''),
      };
      await db.categories.put(row as unknown as LocalCategory);
    } else if (coll === TAGS) {
      if (!isVisible(rec)) { await db.tags.delete(id); continue; }
      await db.tags.put(registersToRow(TAGS, id, valuesOf(rec), isoOf(rec)) as unknown as LocalTag);
    } else if (coll === LIBRARY && id === LIBRARY_ID) {
      const name = valuesOf(rec).name;
      if (isVisible(rec) && typeof name === 'string') await db.ds.put({ key: 'libraryName', value: name });
    }
  }
}

/**
 * Remote apply: the records that must be materialised again because a record they depend on changed
 * (visibility of a category, tag or task; any category, since depth and path follow the parent chain).
 * `wasVisible` is each changed record's visibility before the commit.
 */
export function expandDependents(state: State, keys: Key[], wasVisible: Map<string, boolean>): Key[] {
  const reader = readerOf(state);
  const out = new Map<string, Key>();
  for (const k of keys) out.set(keyOf(...k), k);
  const add = (coll: string, id: string) => { out.set(keyOf(coll, id), [coll, id]); };

  const changedCats = new Set<string>(), changedTags = new Set<string>(), changedTasks = new Set<string>();
  let anyCategory = false;
  for (const [coll, id] of keys) {
    if (coll === CATEGORIES) anyCategory = true;
    const before = wasVisible.get(keyOf(coll, id)) ?? false;
    const after = isVisible(reader.rec(coll, id));
    if (before === after) continue;
    if (coll === CATEGORIES) changedCats.add(id);
    else if (coll === TAGS) changedTags.add(id);
    else if (coll === TASKS) changedTasks.add(id);
  }
  if (anyCategory) for (const id of Object.keys(state.colls[CATEGORIES] ?? {})) add(CATEGORIES, id);

  if (changedCats.size || changedTags.size || changedTasks.size) {
    const byParent = new Map<string, string[]>();
    for (const [id, rec] of Object.entries(state.colls[TASKS] ?? {})) {
      const v = valuesOf(rec);
      if (typeof v.categoryId === 'string' && changedCats.has(v.categoryId)) add(TASKS, id);
      if (changedTags.size) for (const t of changedTags) if (Object.prototype.hasOwnProperty.call(v, TAG_PREFIX + t)) add(TASKS, id);
      if (typeof v.parentTaskId === 'string' && v.parentTaskId) {
        const list = byParent.get(v.parentTaskId);
        if (list) list.push(id); else byParent.set(v.parentTaskId, [id]);
      }
    }
    const stack = [...changedTasks];
    const seen = new Set<string>(stack);
    while (stack.length) {
      for (const c of byParent.get(stack.pop()!) ?? []) {
        if (seen.has(c)) continue;
        seen.add(c);
        add(TASKS, c);
        stack.push(c);
      }
    }
  }
  return [...out.values()];
}

export { keyOf as recordKey };
