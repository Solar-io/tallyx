import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LocalStore, UserMismatchError, type FeedPage, type FeedDeleted } from '@/lib/localdb/store';
import { SyncEngine, FeedHttpError, backoffDelay, readLocal, setActiveEngine } from '@/lib/localdb/engine';

/** A tiny in-memory change feed with the same paging contract as GET /api/sync. */
class FakeFeed {
  tasks = new Map<string, Record<string, unknown> & { id: string; rev: number; tagIds: string[] }>();
  categories = new Map<string, Record<string, unknown> & { id: string; rev: number }>();
  tombstones: FeedDeleted[] = [];
  rev = 0;
  calls: number[] = [];
  failNext = false;

  constructor(public userId: string) {}

  task(id: string, extra: Record<string, unknown> = {}) {
    this.tasks.set(id, { id, rev: ++this.rev, userId: this.userId, title: id, tagIds: [], ...extra });
  }
  category(id: string, extra: Record<string, unknown> = {}) {
    this.categories.set(id, { id, rev: ++this.rev, userId: this.userId, name: id, parentId: null, sortOrder: 0, ...extra });
  }
  remove(id: string) {
    this.tasks.delete(id);
    this.tombstones.push({ entity: 'task', id, rev: ++this.rev });
  }

  fetchPage = async (since: number, limit: number): Promise<FeedPage> => {
    this.calls.push(since);
    if (this.failNext) {
      this.failNext = false;
      throw new Error('network down');
    }
    const items = [
      ...[...this.tasks.values()].map((r) => ({ rev: r.rev, k: 't' as const, r })),
      ...[...this.categories.values()].map((r) => ({ rev: r.rev, k: 'c' as const, r })),
      ...this.tombstones.map((r) => ({ rev: r.rev, k: 'd' as const, r })),
    ].filter((i) => i.rev > since).sort((a, b) => a.rev - b.rev);
    const more = items.length > limit;
    const page = more ? items.slice(0, limit) : items;
    return {
      userId: this.userId,
      rev: page.length ? page[page.length - 1].rev : since,
      more,
      tasks: page.filter((i) => i.k === 't').map((i) => i.r) as FeedPage['tasks'],
      categories: page.filter((i) => i.k === 'c').map((i) => i.r) as FeedPage['categories'],
      tags: [],
      deleted: page.filter((i) => i.k === 'd').map((i) => i.r) as FeedDeleted[],
    };
  };
}

let n = 0;
const freshAccount = () => `acct-${Date.now()}-${++n}`;

describe('LocalStore pull', () => {
  let feed: FakeFeed;
  beforeEach(() => { feed = new FakeFeed('server-user-A'); });

  it('full pull copies every row across pages and is ready only after the last page', async () => {
    for (let i = 1; i <= 5; i++) feed.task(`t${i}`);
    feed.category('c1');
    const readyDuring: boolean[] = [];
    const account = freshAccount();
    const store = new LocalStore(account, async (since, limit) => {
      readyDuring.push(await store.isReady());
      return feed.fetchPage(since, limit);
    }, 2);

    expect(await store.snapshot()).toBeNull();
    const result = await store.pull();

    expect(result.pages).toBe(3); // 6 items, 2 per page
    expect(readyDuring).toEqual([false, false, false]);
    expect(await store.isReady()).toBe(true);
    const snap = (await store.snapshot())!;
    expect(snap.tasks.map((t) => t.id).sort()).toEqual(['t1', 't2', 't3', 't4', 't5']);
    expect(snap.categories.map((c) => c.id)).toEqual(['c1']);
    expect(await store.getCursor()).toBe(6);
  });

  it('incremental pull applies updates and tombstones from the stored cursor', async () => {
    feed.task('a'); feed.task('b'); feed.task('c');
    const store = new LocalStore(freshAccount(), feed.fetchPage);
    await store.pull();

    feed.task('a', { title: 'a renamed' });
    feed.remove('b');
    feed.task('d');
    feed.calls = [];
    const result = await store.pull();

    expect(feed.calls).toEqual([3]); // resumed from the cursor, not from 0
    expect(result.changed).toBe(true);
    const snap = (await store.snapshot())!;
    expect(snap.tasks.map((t) => [t.id, t.title]).sort()).toEqual([['a', 'a renamed'], ['c', 'c'], ['d', 'd']]);
    expect(await store.getCursor()).toBe(6);
  });

  it('a pull with nothing new reports no change and keeps the cursor', async () => {
    feed.task('a');
    const store = new LocalStore(freshAccount(), feed.fetchPage);
    await store.pull();
    const again = await store.pull();
    expect(again.changed).toBe(false);
    expect(await store.getCursor()).toBe(1);
  });

  it('persists the cursor across a reload: a new store on the same account resumes, not restarts', async () => {
    feed.task('a'); feed.task('b');
    const account = freshAccount();
    await new LocalStore(account, feed.fetchPage).pull();

    feed.task('c');
    feed.calls = [];
    const reopened = new LocalStore(account, feed.fetchPage);
    expect(await reopened.getCursor()).toBe(2);
    expect(await reopened.isReady()).toBe(true);
    await reopened.pull();
    expect(feed.calls).toEqual([2]);
    expect((await reopened.snapshot())!.tasks.map((t) => t.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('a failed page applies nothing and leaves the cursor, and the next pull resumes there', async () => {
    for (let i = 1; i <= 4; i++) feed.task(`t${i}`);
    let calls = 0;
    const store = new LocalStore(freshAccount(), async (since, limit) => {
      if (++calls === 2) throw new Error('network down'); // second page fails
      return feed.fetchPage(since, limit);
    }, 2);

    await expect(store.pull()).rejects.toThrow('network down');
    expect(await store.getCursor()).toBe(2);
    expect(await store.isReady()).toBe(false); // half a copy is never "ready"
    expect(await store.snapshot()).toBeNull();

    await store.pull();
    expect(await store.isReady()).toBe(true);
    expect((await store.snapshot())!.tasks).toHaveLength(4);
  });

  it('does not let a stale row overwrite a newer one, and keeps a row recreated after its delete', async () => {
    const store = new LocalStore(freshAccount(), async () => ({
      userId: 'server-user-A', rev: 10, more: false,
      tasks: [
        { id: 'x', rev: 9, title: 'new', tagIds: [] },
        { id: 'x', rev: 4, title: 'stale', tagIds: [] },
        { id: 'y', rev: 8, title: 'recreated', tagIds: [] },
      ],
      categories: [], tags: [],
      deleted: [{ entity: 'task', id: 'y', rev: 5 }, { entity: 'task', id: 'x', rev: 3 }],
    }));
    await store.pull();
    const snap = (await store.snapshot())!;
    expect(snap.tasks.map((t) => [t.id, t.title]).sort()).toEqual([['x', 'new'], ['y', 'recreated']]);
  });
});

describe('replayed pages', () => {
  it('an older copy of a stored row (a replayed page) never overwrites the newer one', async () => {
    let call = 0;
    const store = new LocalStore(freshAccount(), async () => ({
      userId: 'server-user-A', rev: 9, more: false,
      tasks: [{ id: 'x', rev: call++ === 0 ? 9 : 4, title: call === 1 ? 'newer' : 'older', tagIds: [] }],
      categories: [], tags: [], deleted: [],
    }));
    await store.pull();
    await store.pull(); // replay delivers rev 4 after rev 9 is stored
    expect((await store.snapshot())!.tasks.map((t) => t.title)).toEqual(['newer']);
  });
});

describe('user pinning', () => {
  it("a store pinned to user A refuses user B's feed and writes nothing", async () => {
    const feedA = new FakeFeed('server-user-A');
    feedA.task('a1');
    const account = freshAccount();
    const storeA = new LocalStore(account, feedA.fetchPage);
    await storeA.pull();
    expect(await storeA.getPinnedUserId()).toBe('server-user-A');

    const feedB = new FakeFeed('server-user-B');
    feedB.task('b1'); feedB.task('b2');
    const sameDbNowUserB = new LocalStore(account, feedB.fetchPage);
    await expect(sameDbNowUserB.pull()).rejects.toBeInstanceOf(UserMismatchError);

    const snap = (await sameDbNowUserB.snapshot())!;
    expect(snap.tasks.map((t) => t.id)).toEqual(['a1']); // nothing of B was written
    expect(await sameDbNowUserB.getCursor()).toBe(1);
  });

  it("user B's account never sees user A's rows: stores are separate databases", async () => {
    const feedA = new FakeFeed('server-user-A');
    feedA.task('a1');
    await new LocalStore(freshAccount(), feedA.fetchPage).pull();

    const storeB = new LocalStore(freshAccount(), new FakeFeed('server-user-B').fetchPage);
    expect(await storeB.snapshot()).toBeNull(); // not ready: callers fall back to the server
    await storeB.pull();
    expect((await storeB.snapshot())!.tasks).toEqual([]);
  });

  it('on a user mismatch the engine stops, keeps the old rows and never copies the new user rows in', async () => {
    const feedA = new FakeFeed('server-user-A');
    feedA.task('a1');
    const account = freshAccount();
    await new LocalStore(account, feedA.fetchPage).pull();

    const feedB = new FakeFeed('server-user-B');
    feedB.task('b1');
    const store = new LocalStore(account, feedB.fetchPage);
    const engine = new SyncEngine(store);
    engine.start();
    await engine.kick('manual');

    expect(engine.status.state).toBe('mismatch');
    expect((await store.snapshot())!.tasks.map((t) => t.id)).toEqual(['a1']);
    expect(await store.getPinnedUserId()).toBe('server-user-A');
    const calls = feedB.calls.length;
    await engine.kick('manual'); // stopped: no further feed requests
    expect(feedB.calls.length).toBe(calls);
    setActiveEngine(engine);
    expect(await readLocal()).toBeNull(); // readers fall back to REST
    setActiveEngine(null);
  });

  it('serves no local copy while the session belongs to another account', async () => {
    const feedA = new FakeFeed('server-user-A');
    feedA.task('a1');
    const store = new LocalStore(freshAccount(), feedA.fetchPage);
    await store.pull();
    const engine = new SyncEngine(store);
    setActiveEngine(engine);
    expect((await readLocal())!.tasks.map((t) => t.id)).toEqual(['a1']);
    engine.accountBlocked = true; // set by a 409 session_mismatch (see outbox.test.ts)
    expect(await readLocal()).toBeNull();
    setActiveEngine(null);
  });
});

describe('backoff', () => {
  it('doubles from 2s to a 60s cap, with +/-20% jitter', () => {
    const mid = () => 0.5; // jitter factor 1.0
    expect([1, 2, 3, 4, 5, 6, 7, 20].map((f) => backoffDelay(f, mid))).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
    expect(backoffDelay(1, () => 0)).toBe(1600);
    expect(backoffDelay(1, () => 1)).toBe(2400);
  });

  it('a failed pull sets the error status and reconnect resets it', async () => {
    const feed = new FakeFeed('server-user-A');
    feed.task('a');
    feed.failNext = true;
    const store = new LocalStore(freshAccount(), feed.fetchPage);
    const engine = new SyncEngine(store);
    engine.start();
    await engine.kick('poll');
    expect(engine.status.state).toBe('error');
    expect(engine.status.failures).toBeGreaterThan(0);
    await engine.kick('reconnect');
    expect(engine.status).toMatchObject({ state: 'idle', failures: 0 });
    engine.stop();
    expect(await store.isReady()).toBe(true);
  });
});

/** Wait (real microtask/immediate turns) until the engine has no cycle in flight. */
async function settle(engine: SyncEngine) {
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setImmediate(r));
    if (engine.status.state !== 'syncing') return;
  }
}

describe('401/403 from the feed', () => {
  it('pauses polling without a retry timer, keeps the local copy readable, and resumes on reconnect', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    try {
      const feed = new FakeFeed('server-user-A');
      feed.task('a');
      let status = 200;
      let attempts = 0;
      const fetchPage = async (since: number, limit: number) => {
        attempts++;
        if (status !== 200) throw new FeedHttpError(status);
        return feed.fetchPage(since, limit);
      };
      const store = new LocalStore(freshAccount(), fetchPage);
      const engine = new SyncEngine(store);
      engine.start();
      await settle(engine);
      expect(engine.status.state).toBe('idle');

      status = 401;
      void engine.kick('manual');
      await settle(engine);
      expect(engine.status.state).toBe('signed-out');
      attempts = 0;
      await vi.advanceTimersByTimeAsync(10 * 60_000); // ten minutes of poll ticks and backoff
      expect(attempts).toBe(0);
      expect((await store.snapshot())!.tasks.map((t) => t.id)).toEqual(['a']); // not wiped

      status = 403;
      void engine.kick('manual');
      await settle(engine);
      expect(engine.status.state).toBe('signed-out');

      status = 200;
      void engine.kick('reconnect');
      await settle(engine);
      expect(engine.status.state).toBe('idle');
      engine.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
