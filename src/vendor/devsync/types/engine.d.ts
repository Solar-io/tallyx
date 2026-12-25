import { canonicalJson } from './canon.js';
import type { Transport } from './client.js';
import { type Keys } from './crypto.js';
import { type FileStore } from './files.js';
import { type Clock } from './hlc.js';
import { type Change, type Schema, type State } from './merge.js';
import { type Op } from './writer.js';
/** Per-transport sync position (spec 9.7). */
export interface TransportState {
    /** The transport's cursor, stored verbatim and never parsed. */
    cursor: string | null;
    /** The transport lost history that no snapshot covers (or is new to this store): push the whole state again. */
    repush: boolean;
    /** Re-send requests this device is serving (spec 12.5). `packed`: a full re-push made since holds the answer. */
    requests?: Array<{
        for: string;
        id: number;
        packed: boolean;
    }>;
    /** This device asked for a re-send while it was alone, so nobody heard: ask again when a peer shows up. */
    unasked?: boolean;
}
/** A file upload or delete that the listed transports have not acknowledged yet (spec 12.6). */
export interface FileJob {
    file: string;
    op: 'put' | 'delete';
    pending: string[];
}
/** An old mailbox that a rotation still has to delete (spec 3.2). The authKey cannot decrypt anything. */
export interface Retiring {
    transport: string;
    mailboxId: string;
    authKey: string;
    /** The transport's normalised base URL when the entry was made: the old authKey is only ever sent to this endpoint. Missing or empty never matches. */
    endpoint?: string;
}
export interface Persisted {
    v: 2;
    device: string;
    state: State;
    /** Last issued HLC (l, c). Persisted in the same commit as the change that used it. */
    hlc: Clock;
    /** Largest own vv entry this device has issued for a fork write (spec 5.3). Persisted in the same commit. */
    vvSelf: number;
    /** Last allocated envelope number for this device. */
    dseq: number;
    outbox: {
        /** Local changes not yet packed into an envelope. */
        changes: Change[];
        /** Encrypted envelopes: the exact bytes that every retry sends. `pending` lists the transports that have not acknowledged it (spec 9.7). */
        envelopes: {
            dseq: number;
            body: string;
            pending: string[];
        }[];
    };
    /** Cursor and re-push flag per transport id (spec 9.7). */
    transports: Record<string, TransportState>;
    /** Old mailboxes a rotation has not deleted yet (spec 3.2). */
    retiring?: Retiring[];
    files?: FileJob[];
}
/** The version 1 value (single relay): migrated by the engine when it opens the store (spec 9.7). */
export interface PersistedV1 {
    v: 1;
    device: string;
    state: State;
    hlc: Clock;
    dseq: number;
    outbox: {
        changes: Change[];
        envelopes: {
            dseq: number;
            body: string;
        }[];
    };
    cursor: string | null;
    repush: boolean;
}
/**
 * Key rotation reset (spec 3.2), pure: every transport starts again from no cursor with a full re-push, dseq restarts at
 * 0 and the outbox is emptied (every pending change is already merged into the state, and re-push sends the state).
 * The state, the HLC and the retiring list are kept. `newDevice` replaces the device id.
 */
export declare function reset(p: Persisted, newDevice?: string): void;
/** What a commit changed (spec 9.6). `records` lists every record whose canonical form changed. */
export interface Delta {
    source: 'local' | 'remote' | 'meta';
    records: Array<[string, string]>;
}
/** Persistence port. `commit` MUST be atomic: after a failure, `load` returns the previous value. */
export interface Store {
    load(): Promise<Persisted | null>;
    commit(p: Persisted, delta: Delta): Promise<void>;
}
/** In-memory Store (serialises on commit, so a throw leaves the previous value intact). */
export declare class MemoryStore implements Store {
    data: string | null;
    commits: number;
    /** The delta of every commit, in order. */
    deltas: Delta[];
    /** Test hook: runs before each commit; throw to simulate a failed transaction. */
    beforeCommit?: (p: Persisted) => void;
    load(): Promise<Persisted | null>;
    commit(p: Persisted, delta: Delta): Promise<void>;
}
export type EngineEvent = {
    type: 'skew';
    device: string;
    aheadMs: number;
} | {
    type: 'clock';
    offsetMs: number;
} | {
    type: 'badChange';
    coll?: string;
    id?: string;
} | {
    type: 'undecryptable';
    device?: string;
    dseq?: number;
    snapshot?: true;
} | {
    type: 'tooLarge';
    coll: string;
    id: string;
} | {
    type: 'status';
    transport?: string;
    state: 'syncing' | 'idle' | 'backoff' | 'stopped';
    failures?: number;
    delayMs?: number;
} | {
    type: 'error';
    transport?: string;
    status: number;
    error: string;
} | {
    type: 'mailboxGone';
    transport?: string;
}
/** persistKeys threw during rotate: K2 may or may not be stored. The engine is halted; restart the app so it loads whichever key is persisted. */
 | {
    type: 'rotationUnknown';
}
/** The relay's device list (until-synced). `pending` > 0: that device has not saved everything yet. */
 | {
    type: 'devices';
    transport: string;
    devices: DeviceStatus[];
    catchingUp: boolean;
}
/** Over this server's per-file limit: only this device has it. */
 | {
    type: 'fileTooLarge';
    file: string;
    transport?: string;
}
/** `decrypt`: the stored blob was bad and was deleted and asked for again. `store`: the app's file store failed. */
 | {
    type: 'fileError';
    file: string;
    transport: string;
    error: 'decrypt' | 'store' | 'quota';
} | {
    type: 'applied';
    records: Array<[string, string]>;
    source: 'local' | 'remote';
};
export interface DeviceStatus {
    device: string;
    seenAt: number;
    /** Envelopes and files it has not confirmed. */
    pending: number;
}
export interface Timers {
    set(fn: () => void, ms: number): unknown;
    clear(handle: unknown): void;
}
/** One transport of a library (spec 9.7). The id is app-chosen and stable: it keys persisted state. */
export interface TransportSlot {
    id: string;
    transport: Transport;
}
type EngineKeys = Pick<Keys, 'mailboxId' | 'encKey'> & {
    authKey?: string;
};
/** The new library key and the transports bound to it, for `rotate` and `repairInPlace` (spec 3.2). */
export interface KeySwap {
    keys: EngineKeys;
    /** Transports of the new mailbox, with the same ids as before for the same roles. */
    transports: TransportSlot[];
    /** Persist K2 (keychain, localStorage). Runs before the engine commits the switch. */
    persistKeys?: () => Promise<void>;
    /** Register the new mailbox on a LAN host this device runs (`registerLocal`, spec 8.12). Relays are registered by the cycle. */
    registerLocal?: () => Promise<void>;
}
export interface EngineOptions {
    /** `authKey` is needed only to `rotate()`: it is recorded for the old mailbox's delete. */
    keys: EngineKeys;
    /** One transport: id `relay`, or `lan` when it is marked `lan: true`. Use `transports` for several. */
    transport?: Transport;
    /** Several transports of the same mailbox (spec 9.7). Ids are unique. */
    transports?: TransportSlot[];
    store: Store;
    /** The app's files. Omit when the app has none. */
    files?: FileStore;
    schema?: Schema;
    /** Device id. Omit to use the stored one (a new one is generated and persisted on first run). */
    device?: string;
    now?: () => number;
    onEvent?: (e: EngineEvent) => void;
    timers?: Timers;
    /** Run each cycle under a lock (navigator.locks on the web) so only one engine per profile syncs. */
    lock?: <T>(fn: () => Promise<T>) => Promise<T>;
    /**
     * Transaction lock for a store shared with other writers (spec 9.5). When set, every transaction runs inside it
     * and reloads the store before it changes anything. It must be a different lock from `lock`.
     */
    txLock?: <T>(fn: () => Promise<T>) => Promise<T>;
    debounceMs?: number;
    pollMs?: number;
}
/**
 * Local writes (spec 9.1) as a plain function: for each op, tick once, build the change, merge it into `p.state`,
 * set `p.hlc` and append the change to the outbox. No I/O. Changes `p` in place and returns the changes in order.
 * `p.state` may be partial, but it must hold every record the ops touch. Throws TypeError on a malformed change,
 * and then `p` must be discarded.
 */
export declare function applyLocalWrite(p: Persisted, schema: Schema, ops: Op[], wall: number): Change[];
export declare const MAX_FAILURES = 10;
export declare class Engine {
    private o;
    private p;
    private schema;
    private keys;
    private runs;
    private chain;
    private cur;
    private timer;
    private visible;
    private dirty;
    private swapping;
    /** Set when a rotation's outcome is unknown (persistKeys threw): no cycle runs on this instance again. */
    private halted;
    private warned;
    private timers;
    private constructor();
    static create(o: EngineOptions): Promise<Engine>;
    private init;
    /**
     * Bring the persisted value in line with the configured transports (spec 9.7). Migrates a version 1 value, adds
     * state for a transport id new to this store (full re-push when the store already holds history), marks a transport
     * that is not configured for re-push (it misses writes meanwhile) and drops it from every envelope's `pending`.
     * Returns true when it changed anything.
     */
    private reconcile;
    get device(): string;
    get state(): State;
    /** The first transport's cursor (the only one in a single-transport engine). */
    get cursor(): string | null;
    cursorOf(id: string): string | null;
    get pending(): {
        changes: number;
        envelopes: number;
    };
    /** Envelopes this transport has not acknowledged yet. */
    pendingFor(id: string): number;
    /** Old mailboxes a rotation has not deleted yet. */
    get retiring(): Retiring[];
    /** Per transport: its id, whether it is stopped and its consecutive failures. */
    get transportStatus(): Array<{
        id: string;
        stopped: boolean;
        failures: number;
    }>;
    /** True when every transport is stopped. */
    get isStopped(): boolean;
    /** Visible records of a collection as flat values (field groups expanded, fork registers at their winner). */
    list(coll: string): Array<{
        id: string;
        values: Record<string, unknown>;
    }>;
    /** Apply a local operation (section 9.1): tick, build, merge, persist HLC and outbox in one commit. */
    write(op: Op): Promise<Change>;
    /**
     * Arm the sync debounce after a local write made outside `write()`, through `applyLocalWrite` in the host's own
     * transaction (spec 9.1). Does nothing when the engine is stopped; marks a running cycle for another pass.
     */
    notifyLocalWrite(): void;
    /** Start syncing: runs a cycle now, then polls. */
    start(): Promise<void>;
    /**
     * Explicit sync now. Re-arms transports that stopped after failures or an error: all of them, or just `id`
     * (the app calls `kick('lan')` when it sees the LAN host again, spec 9.7).
     */
    kick(id?: string): Promise<void>;
    retry(): Promise<void>;
    /**
     * Queue a file the app has stored, for every server. False when it is over the limit of each server heard from so far
     * (or none takes files): then only this device has it.
     */
    addFile(file: string): Promise<boolean>;
    /** The app removed an attachment for good: drop a queued upload and delete the server's copy. */
    removeFile(file: string): Promise<void>;
    private queueFile;
    /** File uploads this transport has not acknowledged. */
    pendingFiles(id: string): string[];
    /** The device list from this transport's last page. */
    devicesOf(id?: string): DeviceStatus[];
    /** Ask the relay for its device list. Works for a device refused with `device_limit`. */
    listDevices(id?: string): Promise<DeviceStatus[]>;
    /** Take a device off the relay's list. This is not revocation (spec 3.2 is). Call `kick()` afterwards. */
    removeDevice(device: string, id?: string): Promise<void>;
    /** Resolves when no cycle is running. */
    whenIdle(): Promise<void>;
    stop(): void;
    setVisible(v: boolean): void;
    /**
     * Key rotation, initiating device (spec 3.2): switch to the new key and transports, record the old mailbox in
     * `retiring`, reset (full re-push to a new mailbox) and sync. The old mailbox is deleted per transport once the new
     * one holds the snapshot. Needs `keys.authKey` of the current key.
     */
    rotate(next: KeySwap): Promise<void>;
    /**
     * Re-pair a kept device (spec 3.2): switch to the new key and transports, reset and sync, keeping records and
     * unpushed edits. It never deletes the old mailbox and never registers it again.
     */
    repairInPlace(next: KeySwap): Promise<void>;
    private swapKeys;
    private wall;
    private emit;
    private clearTimer;
    /** Run a cycle after `ms`: for the transports in `ids`, or (omitted) every one that is healthy or due. */
    private schedule;
    /** After a cycle: arm one timer for the transport(s) due soonest (poll or backoff). */
    private armNext;
    private runCycle;
    /** One transport's cycle. Its failure is its own: it never throws into another transport's cycle. */
    private syncOne;
    private onFailure;
    /** Classify a non-success response (section 9.2). Always throws. */
    private fail;
    /**
     * Run `fn` as one store commit. `fn` mutates the in-memory persisted value; on any failure the value is reloaded
     * from the store, so memory never keeps changes the store does not have.
     */
    private tx;
    /** Replace the in-memory value with the store's last committed value. */
    private reload;
    private ps;
    private cycleBody;
    /** GET /v1/info, once per run (spec 12.1). A server that does not say is `retain` without files. */
    private readInfo;
    private join;
    /** A device that has pulled nothing, or whose earlier request nobody heard, asks for the whole library. */
    private needsAll;
    /** Run a request that names this device; dropped from the list meanwhile, it joins again and retries once. */
    private asMember;
    /** Tell the relay which re-send requests are answered: once the re-push is packed and nothing is left to send. */
    private serve;
    private syncFiles;
    private isFull;
    /** Pause one kind of upload: 2 s doubling to 60 s. Reported once, when it starts. */
    private pause;
    private nextEnv;
    /** Returns the number of envelopes this transport accepted. */
    private push;
    /** Pack pending changes into envelopes pending for every transport, allocate dseqs, encrypt and store the exact bytes: one commit. */
    private pack;
    /** Encrypt `pending` into envelopes pending for `targets`. Returns the changes too large for one envelope. Runs inside a tx. */
    private packInto;
    /**
     * 409 slot_taken: re-encrypt the same batch under the next dseq. The new entry replaces the old one for every
     * transport that has not acknowledged it; one that already holds the old dseq keeps it (spec 9.7).
     */
    private redseq;
    private pullPages;
    private applyPage;
    /** Re-send requests assigned to this device: each needs a re-push packed after it was first seen. Runs inside a tx. */
    private takeRequests;
    /** What a page says about the relay: who else is there, and whether the files changed. */
    private heard;
    /**
     * until-synced gap (spec 12.5): the relay holds no copy to fetch. Ask the other devices to send theirs, then pull on
     * from the oldest envelope. Records and unsent changes stay. The request comes first, so a crash repeats it.
     */
    private skipGap;
    /**
     * Receive-clock rule, detectForks and outbox queueing for a merged batch. Runs inside a tx. Each conflict copy
     * it adds is reported as a changed record, so the commit delta covers it (spec 9.6).
     */
    private finishMerge;
    /** Section 9.4: the transport no longer has our cursor. */
    private catchUp;
    /** Returns true when this transport's mailbox holds a snapshot (already, or just put). */
    private refreshSnapshot;
    /**
     * The new mailbox on this transport holds the full push and the snapshot: DELETE the old mailbox. 200 or 404 drops the
     * entry; 401 drops it too (not this library's key) and is reported. Anything else keeps it for a later cycle. A failed
     * delete never fails the sync cycle.
     */
    private retire;
}
export { canonicalJson };
