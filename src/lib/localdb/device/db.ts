import type { Table } from 'dexie';
import { TallyxLocalDb } from '../db';
import type { RecordState } from '@/vendor/devsync/devsync.esm.js';

/**
 * A device library: `tallyx-lib-<libraryId>` (OSS_DEVICE_FIRST_PLAN 5.1). Same tables as a server
 * copy (so views, backups and the op applier work unchanged) plus `tombstones`, which records
 * the rows this device deleted itself (a retracted recurrence successor today; the sync layer
 * reads them later). The server copy's schema is never touched: this version bump exists only on
 * the subclass.
 */
export interface Tombstone {
  id: string;
  entity: 'task';
  /** `retract`: this device removed a recurrence successor. `delete`: a synced delete arrived (relay mode). */
  reason: 'retract' | 'delete';
  seriesId: string | null;
  deletedAt: string;
}

/** Every device library's database name starts with this. Sign-out must never delete these. */
export const DEVICE_DB_PREFIX = 'tallyx-lib-';
/** The small database that remembers the mode and the active library. */
export const META_DB_NAME = 'tallyx-meta';

/** The owner stamped on device rows (there is no account). */
export const DEVICE_USER_ID = 'device';

/**
 * Relay-mode sync state (B2_DESIGN section 2). `ds` holds small keyed rows: `state` (the devsync
 * `Persisted` minus the records: device, hlc, dseq, outbox, cursor, repush, version), `secret` (the
 * library key K, base64url) and `libraryName`. `ds_records` holds one canonical `RecordState` per row.
 * A library with no `ds.state` row is a plain device library and nothing here applies to it.
 */
export interface DsRow { key: string; value: unknown }
export interface DsRecordRow { coll: string; id: string; rec: RecordState }

export class TallyxDeviceDb extends TallyxLocalDb {
  tombstones!: Table<Tombstone, string>;
  ds!: Table<DsRow, string>;
  ds_records!: Table<DsRecordRow, [string, string]>;

  constructor(readonly libraryId: string) {
    super(`lib-${libraryId}`); // -> `tallyx-lib-<libraryId>`
    this.version(3).stores({ tombstones: 'id' });
    this.version(4).stores({ ds: 'key', ds_records: '[coll+id], coll' });
  }
}
