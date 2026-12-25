export type Hlc = string;
export type VV = Record<string, number>;
export type Reg = [unknown, Hlc];
export type Head = [unknown, Hlc, VV];
export interface Change {
    coll: string;
    id: string;
    alive?: [boolean, Hlc];
    fields: Record<string, Reg>;
    vv?: VV;
}
export interface RecordState {
    alive?: [boolean, Hlc];
    fields: Record<string, Reg>;
    heads?: Record<string, Head[]>;
}
export interface State {
    v: 1;
    colls: Record<string, Record<string, RecordState>>;
}
export interface CollSchema {
    fork?: string[];
    editRevives?: boolean;
    titleField?: string;
    groups?: Record<string, string[]>;
}
export interface Schema {
    collections: Record<string, CollSchema>;
}
export declare const emptyState: () => State;
export declare function collSchema(schema: Schema | undefined, coll: string): CollSchema;
/**
 * Check a wire change (section 5.2). Returns a normalised copy, or null if the change must be ignored whole.
 * A present `vv` is validated even when the change writes no fork register.
 */
export declare function validateChange(raw: unknown): Change | null;
export declare function vvLeq(a: VV, b: VV): boolean;
export declare const vvEqual: (a: VV, b: VV) => boolean;
export declare const vvLt: (a: VV, b: VV) => boolean;
/**
 * Merge one wire change into `state` in place. Returns the validated change when it was applied,
 * or null when it was malformed and ignored whole.
 */
export declare function mergeChange(state: State, raw: unknown, schema?: Schema): Change | null;
export declare const isVisible: (rec: RecordState | undefined) => boolean;
export declare function canonicalState(state: State): string;
/** Rebuild a State from JSON (null-prototype containers, invariants restored). Malformed parts are dropped. */
export declare function reviveState(json: unknown): State;
/** stateToChanges (section 5.6): re-merging these into an empty state reproduces the state byte for byte. */
export declare function stateToChanges(state: State): Change[];
/** Every HLC appearing in a change. */
export declare function changeHlcs(ch: Change): Hlc[];
/** Current value of a register: LWW entry, or the fork winner. */
export declare function registerValue(rec: RecordState | undefined, name: string): unknown;
/** Flat field values of a record, with field groups expanded back into their member fields. */
export declare function recordValues(rec: RecordState, cs?: CollSchema): Record<string, unknown>;
export declare function copyId(recordId: string, loserHlc: string): Promise<string>;
/** copyId computed synchronously, for a writer's own superseded write (spec 5.3). The same formula. */
export declare function copyIdSync(recordId: string, loserHlc: string): string;
/**
 * A local fork write that no head holds does not land: a head covers it (spec 5.3). Returns the conflict copy that
 * keeps the edit, or null when the write is a head. "Landed" needs the same hlc, value and vv: a head with the same
 * hlc and another value is not this write.
 */
export declare function supersededCopy(state: State, schema: Schema, coll: string, id: string, ch: Change, h: Hlc): Change | null;
export declare function conflictTitle(title: unknown, loserHlc: string): string;
/**
 * Deterministic conflict copies for forked records. Returns changes sorted by (coll, id); the caller merges
 * them locally and queues them for sending. `only` limits the scan to records (coll, id) that just changed.
 */
export declare function detectForks(state: State, schema: Schema, only?: Iterable<[string, string]>): Promise<Change[]>;
