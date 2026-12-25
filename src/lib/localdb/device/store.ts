import { LocalStore, type FeedPage, type PullResult } from '../store';
import type { Op, PushResult } from '../outbox';
import { commitDeviceOps } from './commit';
import { DEVICE_USER_ID, TallyxDeviceDb } from './db';
import { addSampleTasks } from './samples';
import { readStateRow } from '@/lib/devsync/store';

/**
 * A device library as a LocalStore: views, hooks and the backup manager read it through the same
 * `snapshot()`, but there is no feed to pull and no outbox to send. It is `ready` as soon as it
 * has been initialised, so a fresh profile opens straight into an empty, usable library.
 */
export class DeviceStore extends LocalStore {
  readonly deviceDb: TallyxDeviceDb;

  constructor(readonly libraryId: string) {
    const db = new TallyxDeviceDb(libraryId);
    const noFeed = async (): Promise<FeedPage> => { throw new Error('A device library has no change feed'); };
    super(`lib-${libraryId}`, noFeed, undefined, db);
    this.deviceDb = db;
  }

  /**
   * Mark the library ready (idempotent). Writes only to this library's own database. `samples`
   * adds the example tasks, only on the first initialisation of an empty library.
   */
  async init({ samples = false }: { samples?: boolean } = {}): Promise<void> {
    const { meta, tasks, categories, tags } = this.deviceDb;
    await this.deviceDb.transaction('rw', meta, tasks, categories, tags, async () => {
      if (!(await meta.get('userId'))) {
        await meta.bulkPut([{ key: 'userId', value: DEVICE_USER_ID }, { key: 'ready', value: true }, { key: 'cursor', value: 0 }]);
        if (samples && (await tasks.count()) + (await categories.count()) + (await tags.count()) === 0) await addSampleTasks(this.deviceDb);
      }
      else if (!(await meta.get('ready'))) await meta.put({ key: 'ready', value: true });
    });
    this.invalidate();
  }

  override async enqueue(ops: Op[]): Promise<void> {
    await commitDeviceOps(this.deviceDb, ops, DEVICE_USER_ID);
    this.invalidate();
  }

  override async pull(): Promise<PullResult> {
    return { changed: false, pages: 0 };
  }

  /** A device-only library has nothing to send. A relay library counts changes and envelopes the relay has not taken yet. */
  override async pendingCount(): Promise<number> {
    const row = await readStateRow(this.deviceDb);
    return row ? row.outbox.changes.length + row.outbox.envelopes.length : 0;
  }

  override async push(): Promise<PushResult> {
    return { sent: 0, dropped: 0, needsResync: false };
  }

  override async requestResync(): Promise<void> {}
}
