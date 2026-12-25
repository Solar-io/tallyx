import { TallyxLocalDb, type LocalCategory, type LocalTag, type LocalTask } from './db';
import { enqueueOps, pendingCount, pushOutbox, reapplyPending, type Op, type PushHooks, type PushResult, type Transport } from './outbox';

/**
 * Pull side of the local store (OFFLINE_FIRST_WEB_PLAN 3.1, 3.4; cursor/paging pattern from
 * noet's sync engine). It owns three guarantees:
 *
 *  - The cursor is written in the SAME IndexedDB transaction as the rows it covers, so it can
 *    never run ahead of them. A crash leaves rows applied under the old cursor; the replay is
 *    idempotent (rows are upserted by id, guarded by rev).
 *  - The store is `ready` only after a pull has drained the feed (`more: false`). Until then
 *    readers must keep using the REST endpoints, so a half-copied store is never shown as the
 *    user's whole list.
 *  - The store is pinned to the server user id the feed reports. A feed for a different user
 *    throws UserMismatchError before anything is written.
 */

export interface FeedDeleted {
  entity: 'task' | 'category' | 'tag';
  id: string;
  rev: number;
}

export interface FeedPage {
  userId: string;
  rev: number;
  more: boolean;
  tasks: Array<Record<string, unknown> & { id: string; rev: number; tagIds: string[] }>;
  categories: Array<Record<string, unknown> & { id: string; rev: number }>;
  tags: Array<Record<string, unknown> & { id: string; rev: number }>;
  deleted: FeedDeleted[];
}

export type FetchPage = (since: number, limit: number) => Promise<FeedPage>;

export class UserMismatchError extends Error {
  constructor(public readonly pinnedUserId: string, public readonly feedUserId: string) {
    super('The change feed belongs to a different user than this local store');
    this.name = 'UserMismatchError';
  }
}

export const PAGE_SIZE = 500;

const K_CURSOR = 'cursor';
const K_USER = 'userId';
const K_READY = 'ready';
const K_LAST_PULL = 'lastPullAt';

export interface Snapshot {
  tasks: LocalTask[];
  categories: LocalCategory[];
  tags: LocalTag[];
}

export interface PullResult {
  /** True when at least one row or tombstone was applied. */
  changed: boolean;
  pages: number;
}

export class LocalStore {
  readonly db: TallyxLocalDb;
  private snapshotCache: Promise<Snapshot> | null = null;
  private readyCache: boolean | null = null;

  constructor(
    readonly accountId: string,
    private readonly fetchPage: FetchPage,
    private readonly pageSize = PAGE_SIZE,
    /** A pre-built database (the device backend passes its own); default is the server copy `tallyx-<accountId>`. */
    db?: TallyxLocalDb,
  ) {
    this.db = db ?? new TallyxLocalDb(accountId);
  }

  private async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.db.meta.get(key))?.value as T | undefined;
  }

  async getCursor(): Promise<number> {
    return (await this.getMeta<number>(K_CURSOR)) ?? 0;
  }

  async getPinnedUserId(): Promise<string | undefined> {
    return this.getMeta<string>(K_USER);
  }

  async getLastPullAt(): Promise<number | undefined> {
    return this.getMeta<number>(K_LAST_PULL);
  }

  /** True once a full pull has completed for the pinned user. */
  async isReady(): Promise<boolean> {
    if (this.readyCache === null) {
      this.readyCache = (await this.getMeta<boolean>(K_READY)) === true && (await this.getPinnedUserId()) !== undefined;
    }
    return this.readyCache;
  }

  /** Drop the in-memory snapshot (another tab pulled, or this one did). */
  invalidate(): void {
    this.snapshotCache = null;
    this.readyCache = null;
  }

  /**
   * Everything in the store, read once and cached until the next pull. Returns null when the
   * store is not ready: callers must fall back to the REST endpoints rather than show it.
   */
  async snapshot(): Promise<Snapshot | null> {
    if (!(await this.isReady())) return null;
    if (!this.snapshotCache) {
      const p = Promise.all([this.db.tasks.toArray(), this.db.categories.toArray(), this.db.tags.toArray()])
        .then(([tasks, categories, tags]) => ({ tasks, categories, tags }));
      this.snapshotCache = p;
      p.catch(() => { if (this.snapshotCache === p) this.snapshotCache = null; });
    }
    return this.snapshotCache;
  }

  /**
   * Apply writes to the local copy and queue them for the server, atomically (Phase 4). The
   * store must be ready: its pinned user id owns the rows. Callers fall back to REST otherwise.
   */
  async enqueue(ops: Op[]): Promise<void> {
    const userId = await this.getPinnedUserId();
    if (userId === undefined) throw new Error('The local copy is not ready for writes');
    await enqueueOps(this.db, ops, userId);
    this.invalidate();
  }

  /** Unsent writes. */
  pendingCount(): Promise<number> {
    return pendingCount(this.db);
  }

  /** Send the outbox in order (see pushOutbox). Ops that landed change rows via the next pull. */
  async push(send: Transport, hooks?: PushHooks): Promise<PushResult> {
    const r = await pushOutbox(this.db, send, hooks);
    if (r.dropped > 0) this.invalidate(); // a dropped create removed its local row
    return r;
  }

  /**
   * Make the next pull start from the beginning. Rows are re-applied by id (the server's copy
   * replaces the local one), which restores any row a refused edit left different from the
   * server. Unsent ops are laid back on top by the pull itself.
   */
  async requestResync(): Promise<void> {
    await this.db.meta.put({ key: K_CURSOR, value: 0 });
  }

  /** Forget everything (used when the pinned user no longer matches the feed). */
  async reset(): Promise<void> {
    await this.db.transaction('rw', this.db.tasks, this.db.categories, this.db.tags, this.db.meta, async () => {
      await Promise.all([this.db.tasks.clear(), this.db.categories.clear(), this.db.tags.clear(), this.db.meta.clear()]);
    });
    this.invalidate();
  }

  /**
   * Pull the feed from the stored cursor until `more` is false, applying each page atomically
   * with its cursor. Throws on a network/HTTP failure (nothing from that page is applied) and
   * on UserMismatchError.
   */
  async pull(): Promise<PullResult> {
    let changed = false;
    let pages = 0;
    for (let guard = 0; guard < 100000; guard++) {
      const since = await this.getCursor();
      const page = await this.fetchPage(since, this.pageSize);
      const applied = await this.applyPage(page, since);
      pages++;
      changed = changed || applied;
      if (!page.more) break;
    }
    if (changed) this.invalidate();
    return { changed, pages };
  }

  private async applyPage(page: FeedPage, since: number): Promise<boolean> {
    const { db } = this;
    return db.transaction('rw', db.tasks, db.categories, db.tags, db.meta, db.outbox, async () => {
      const pinned = (await db.meta.get(K_USER))?.value as string | undefined;
      if (pinned !== undefined && pinned !== page.userId) {
        throw new UserMismatchError(pinned, page.userId);
      }

      const putNewer = async <T extends { id: string; rev: number }>(table: { bulkGet(ids: string[]): Promise<Array<T | undefined>>; bulkPut(rows: T[]): Promise<unknown> }, rows: T[]) => {
        if (rows.length === 0) return 0;
        // One row per id (the highest rev), then only those not older than what is stored.
        const latest = new Map<string, T>();
        for (const r of rows) if (!latest.has(r.id) || latest.get(r.id)!.rev < r.rev) latest.set(r.id, r);
        const uniq = [...latest.values()];
        const existing = await table.bulkGet(uniq.map((r) => r.id));
        const fresh = uniq.filter((r, i) => !existing[i] || existing[i]!.rev <= r.rev);
        await table.bulkPut(fresh);
        return fresh.length;
      };

      let n = 0;
      n += await putNewer(db.tasks as never, page.tasks as unknown as LocalTask[]);
      n += await putNewer(db.categories as never, page.categories as unknown as LocalCategory[]);
      n += await putNewer(db.tags as never, page.tags as unknown as LocalTag[]);

      for (const d of page.deleted) {
        const table = d.entity === 'task' ? db.tasks : d.entity === 'category' ? db.categories : db.tags;
        const row = await table.get(d.id);
        // A row recreated with the same id after the delete has a higher rev: keep it.
        if (row && row.rev < d.rev) {
          await table.delete(d.id);
          n++;
        }
      }

      // Unsent edits stay on top of the server's rows (never undone by a pull).
      await reapplyPending(db, page.userId);

      const cursor = Math.max(since, Number(page.rev) || 0);
      await db.meta.bulkPut([
        { key: K_USER, value: page.userId },
        { key: K_CURSOR, value: cursor },
        { key: K_LAST_PULL, value: Date.now() },
        ...(page.more ? [] : [{ key: K_READY, value: true }]),
      ]);
      return n > 0;
    }).then((applied) => {
      if (!page.more) this.readyCache = null;
      return applied;
    });
  }
}
