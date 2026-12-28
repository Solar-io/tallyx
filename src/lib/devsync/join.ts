import Dexie from 'dexie';
import {
  Engine, deriveKeys, type FetchLike, type Timers, type TransportSlot,
} from './core';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { DeviceStore } from '@/lib/localdb/device/store';
import { hasNoOwnTasks } from '@/lib/localdb/device/samples';
import {
  createLibrary, getActiveLibraryId, listLibraries, removeLibrary, setActiveLibrary, updateLibrary,
  type DeviceLibrary,
} from '@/lib/localdb/device/meta';
import { txLockFor } from './locks';
import { bringTasks } from './bring';
import { ensureDeviceName } from './devices';
import { announceRestart } from './announce';
import { readPairingCode } from './pairing';
import { rewritePendingTransports, writeCodeTransports } from './codeTransports';
import { SCHEMA } from './schema';
import { transportSlots } from './transports';
import {
  DexieDevsyncStore, effectiveRelay, freshPersisted, readLanUrl, readLibraryKey, stateRowOf, writeLibraryKey,
} from './store';
import { generateDeviceId } from './core';

/**
 * Join a library from another device (B2_DESIGN section 3, "Join"). Never reuses a device id and
 * never touches the device's existing library:
 *
 *  1. decode the code, derive the mailbox, create a FRESH `tallyx-lib-<newId>` with a new device id
 *     and write its key. The registry marks it `joining`, so it is neither offered nor active yet.
 *  2. run the first pull to the end (the relay's gap path takes the snapshot when needed). Every
 *     page lands with its cursor in one transaction, so an interruption resumes from the committed
 *     cursor on the next boot (`pendingJoin` / `resumeJoin`) and nothing is downloaded twice.
 *     A delete-once-synced relay holds no copy of the library: it arrives from another device, so
 *     the pull goes on until the relay says this device has caught up, however long that takes.
 *  3. only then does the new library become the active one, after the tasks of the library in use
 *     are copied into it when asked. The old library is kept, switchable in settings (copy, never
 *     move), and deleted only when empty.
 *
 * Joining the same library twice switches to the library already holding that mailbox.
 */

export type JoinOutcome =
  | { kind: 'joined'; libraryId: string }
  | { kind: 'existing'; libraryId: string; lanUrl?: string };

export interface JoinOptions {
  /** `config.relay.url` of this app (a code may carry its own). */
  ownRelayUrl: string | undefined;
  /** The person saw the full address of a relay this code names and continued (B2's rule for a relay switch). */
  confirmChange?: boolean;
  /** Called after each downloaded page with the number of tasks now in the new library. */
  onProgress?: (p: { tasks: number }) => void;
  fetch?: FetchLike;
  now?: () => number;
  /** Copy this device's own tasks into the joined library too. */
  bring?: boolean;
  /** Called each time the library is found to be still on its way from another device. */
  onWaiting?: () => void;
  /** A host address the person typed (`https://host:port`), used instead of the code's. */
  hostUrl?: string;
  /** Stops the wait. The library stays `joining`. */
  signal?: AbortSignal;
  pollMs?: number;
}

/** The first pull did not reach the end of the relay's history (offline, relay error). The library stays `joining`; resume it. */
export class JoinIncompleteError extends Error {
  constructor(readonly libraryId: string, readonly reason: string, readonly code?: 'device_limit') {
    super(`The download did not finish (${reason})`);
    this.name = 'JoinIncompleteError';
  }
}

const NO_TIMERS: Timers = { set: () => 0, clear: () => {} };
const POLL_MS = 2000;

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); };
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
}

/** What a refusal means to the person joining. */
function refusal(status: number, error: string): { reason: string; code?: 'device_limit' } {
  if (error === 'device_limit') return { reason: 'this library already has as many devices as it allows', code: 'device_limit' };
  if (status === 403 && error === 'gate') {
    return { reason: 'the sync service no longer has this library. On a device that has your tasks, turn sync on again and use the new code' };
  }
  return { reason: `the sync service refused the request (error ${status}). Check this device's date and time and your connection, then try again` };
}

/** Steps 1: the registry entry and the new library database, or the library that already holds this mailbox. */
export async function beginJoin(code: string, o: JoinOptions): Promise<JoinOutcome & { resumed?: boolean }> {
  const code0 = await readPairingCode(code, o.ownRelayUrl, o.hostUrl);
  const keys = await deriveKeys(code0.key);
  const same = (await listLibraries()).find((l) => l.mailboxId === keys.mailboxId);
  if (same && !same.joining) {
    // The library is already here: a code adds the local network host it names, and a different relay needs confirmation.
    const db = new TallyxDeviceDb(same.libraryId);
    try {
      await writeCodeTransports(db, code0, {
        ownRelayUrl: o.ownRelayUrl, existing: true, confirmChange: o.confirmChange === true,
      });
    } finally {
      db.close();
    }
    announceRestart(same.libraryId);
    const previous = await getActiveLibraryId();
    if (o.bring && previous && previous !== same.libraryId) await bringTasks(previous, same.libraryId);
    return { kind: 'existing', libraryId: same.libraryId, ...(code0.lanUrl ? { lanUrl: code0.lanUrl } : {}) };
  }
  const previous = await getActiveLibraryId();
  const bringFrom = o.bring && previous && previous !== same?.libraryId ? previous : undefined;
  if (same) {
    await withDb(same.libraryId, async (db) => {
      // Before anything else is recorded: this throws for an address the person has not confirmed.
      await rewritePendingTransports(db, code0, { ownRelayUrl: o.ownRelayUrl, confirmChange: o.confirmChange === true });
      // The latest choice wins: unticked this time takes back what an earlier attempt stored.
      if (bringFrom) await db.ds.put({ key: 'bringFrom', value: bringFrom });
      else await db.ds.delete('bringFrom');
    });
    return { kind: 'joined', libraryId: same.libraryId, resumed: true };
  }

  const lib = await createLibrary({ mailboxId: keys.mailboxId, joining: true });
  const store = new DeviceStore(lib.libraryId);
  try {
    await store.init();
    const db = store.deviceDb;
    await writeLibraryKey(db, code0.key);
    await writeCodeTransports(db, code0, { ownRelayUrl: o.ownRelayUrl, existing: false, confirmChange: false });
    const p = freshPersisted(generateDeviceId());
    await db.ds.put({ key: 'state', value: stateRowOf(p, 1) });
    if (bringFrom) await db.ds.put({ key: 'bringFrom', value: bringFrom });
  } finally {
    store.db.close();
  }
  return { kind: 'joined', libraryId: lib.libraryId };
}

type Body = Record<string, unknown>;

function watch(transport: TransportSlot['transport'], on: { info: (body: Body) => void; page: (body: Body) => void }): void {
  const tap = <A extends unknown[], R extends { status: number; body?: unknown }>(fn: (...a: A) => Promise<R>, see: (body: Body) => void) =>
    async (...a: A): Promise<R> => {
      const res = await fn(...a);
      if (res.status === 200 && res.body && typeof res.body === 'object') see(res.body as Body);
      return res;
    };
  if (transport.info) transport.info = tap(transport.info.bind(transport), on.info);
  transport.getPage = tap(transport.getPage.bind(transport), on.page);
}

/**
 * Step 2: pull the library into the joining database. Throws JoinIncompleteError when it cannot
 * finish; against a delete-once-synced relay it otherwise keeps waiting for the other device.
 */
export async function runJoin(libraryId: string, o: JoinOptions): Promise<void> {
  const db = new TallyxDeviceDb(libraryId);
  let state = 'syncing' as 'syncing' | 'idle' | 'backoff' | 'stopped';
  let reason = 'unknown';
  let code: 'device_limit' | undefined;
  // Unknown until the host's own info answer says: unknown is never treated as "keeps a full copy".
  let delivery: 'retain' | 'until-synced' | undefined;
  // What the relay said in the cycle now running. Cleared before each one: nothing older counts.
  let page = undefined as { devices: number; catchingUp: boolean } | undefined;
  let engine: Engine | undefined;
  try {
    const key = await readLibraryKey(db);
    if (!key) throw new Error('The joining library has no key');
    const keys = await deriveKeys(key);
    const baseUrl = await effectiveRelay(db, o.ownRelayUrl);
    const lanUrl = await readLanUrl(db);
    if (!baseUrl && !lanUrl) throw new JoinIncompleteError(libraryId, 'no relay or local network host configured');
    // A library joined from a LAN-only code has no relay: then the local network host decides when the download is complete.
    const lanOnly = !baseUrl;
    const host = lanOnly ? 'the local network host' : 'the relay';
    await ensureDeviceName(db);
    const slots = transportSlots(keys, { ...(baseUrl ? { relayUrl: baseUrl } : {}), lanUrl, ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.now ? { now: o.now } : {}) });
    // Read the host's own answers: the engine reports a device list only when it changes.
    watch(slots.find((s) => s.id === (lanOnly ? 'lan' : 'relay'))!.transport, {
      info: (body) => {
        delivery = body.delivery === 'until-synced' ? 'until-synced'
          : body.delivery === undefined || body.delivery === 'retain' ? 'retain' : undefined;
      },
      page: (body) => {
        page = Array.isArray(body.devices) ? { devices: body.devices.length, catchingUp: body.catchingUp === true } : undefined;
      },
    });
    engine = await Engine.create({
      keys, schema: SCHEMA, store: new DexieDevsyncStore(db), txLock: txLockFor(libraryId), timers: NO_TIMERS,
      transports: slots,
      ...(o.now ? { now: o.now } : {}),
      onEvent: (e) => {
        // the relay decides whether the download is complete; a LAN host failing must not fail it (unless it is the only host)
        if ((e as { transport?: string }).transport === 'lan' && !lanOnly) return;
        if (e.type === 'status') state = e.state;
        else if (e.type === 'mailboxGone') reason = `${host} no longer has this library`;
        else if (e.type === 'error') ({ reason, code } = refusal(e.status, e.error));
        else if (e.type === 'applied' && o.onProgress) void db.tasks.count().then((tasks) => o.onProgress!({ tasks })).catch(() => {});
      },
    });
    const fail = (why: string): never => { throw new JoinIncompleteError(libraryId, why, code); };
    let caughtUp = 0;
    for (let first = true; ; first = false) {
      state = 'syncing' as typeof state;
      page = undefined;
      await (first ? engine.start() : engine.kick());
      if (state === 'stopped') fail(reason);
      const mode = delivery as 'retain' | 'until-synced' | undefined;
      if ((mode === 'retain' || (first && mode === undefined)) && state !== 'idle') fail(`${host} could not be reached`);
      // a relay that keeps a copy (or a local network host): one clean pull is the whole library
      if (mode === 'retain') return;
      // "Caught up" means: another device is there, the relay owes us nothing, and our request for
      // the library was heard. Two such cycles, because the request is made at the end of one.
      const relayState = (await db.ds.get('state'))?.value as { transports?: { relay?: { unasked?: boolean } } } | undefined;
      const now = page as { devices: number; catchingUp: boolean } | undefined;
      if (mode === 'until-synced' && state === 'idle' && now && now.devices > 1 && !now.catchingUp && !relayState?.transports?.relay?.unasked) {
        if (++caughtUp === 2) return;
      } else {
        caughtUp = 0;
        o.onWaiting?.();
      }
      await pause(o.pollMs ?? POLL_MS, o.signal);
      if (o.signal?.aborted) fail('it was stopped here');
      // The code was entered again with another address: stop, so the next run uses that one.
      if ((await effectiveRelay(db, o.ownRelayUrl)) !== baseUrl || (await readLanUrl(db)) !== lanUrl) fail('the code was entered again with another address');
    }
  } finally {
    engine?.stop();
    db.close();
  }
}

/** Step 3: the download is complete. Activate the new library; delete the previous one only if it is empty. */
export async function completeJoin(libraryId: string): Promise<void> {
  const previous = await getActiveLibraryId();
  const { name, bringFrom } = await withDb(libraryId, async (db) => ({
    name: (await db.ds.get('libraryName'))?.value,
    bringFrom: (await db.ds.get('bringFrom'))?.value,
  }));
  // Before the switch, so the tasks are never out of sight. A library removed since has nothing to bring.
  if (typeof bringFrom === 'string' && (await listLibraries()).some((l) => l.libraryId === bringFrom)) {
    await bringTasks(bringFrom, libraryId);
  }
  await withDb(libraryId, (db) => db.ds.delete('bringFrom'));
  await updateLibrary(libraryId, { joining: undefined, ...(typeof name === 'string' && name ? { name } : {}) });
  await setActiveLibrary(libraryId);
  if (previous && previous !== libraryId) await discardIfEmpty(previous);
}

async function withDb<T>(libraryId: string, fn: (db: TallyxDeviceDb) => Promise<T>): Promise<T> {
  const db = new TallyxDeviceDb(libraryId);
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** Delete a library that holds nothing of the user's (no tasks but untouched examples, no categories or tags) and does not sync. Returns whether it was deleted. */
export async function discardIfEmpty(libraryId: string): Promise<boolean> {
  const db = new TallyxDeviceDb(libraryId);
  let empty: boolean;
  try {
    empty = (await hasNoOwnTasks(db)) && (await db.categories.count()) === 0 && (await db.tags.count()) === 0 && (await db.ds.get('state')) === undefined;
  } finally {
    db.close();
  }
  if (!empty) return false;
  await Dexie.delete(db.name);
  await removeLibrary(libraryId);
  return true;
}

/** The library whose download was interrupted, if any (resume it at boot while the old library stays active). */
export async function pendingJoin(): Promise<DeviceLibrary | undefined> {
  return (await listLibraries()).find((l) => l.joining);
}

/** Resume an interrupted download from the committed cursor, then activate. */
export async function resumeJoin(libraryId: string, o: JoinOptions): Promise<JoinOutcome> {
  await runJoin(libraryId, o);
  await completeJoin(libraryId);
  return { kind: 'joined', libraryId };
}

/**
 * Everything in one call: decode, create, download, activate. Resolves with the joined (or already
 * held) library; the UI then reloads into it. Throws JoinCodeError for a bad code, JoinIncompleteError
 * when the download was interrupted (call `resumeJoin(error.libraryId)` later).
 */
export async function joinLibrary(code: string, o: JoinOptions): Promise<JoinOutcome> {
  const begun = await beginJoin(code, o);
  if (begun.kind === 'existing') {
    await setActiveLibrary(begun.libraryId);
    return begun;
  }
  return resumeJoin(begun.libraryId, o);
}
