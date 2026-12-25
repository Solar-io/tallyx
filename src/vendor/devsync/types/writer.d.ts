import { type Change, type Reg, type RecordState, type Schema, type State, type VV } from './merge.js';
export type Op = {
    type: 'create';
    coll: string;
    id: string;
    fields?: Record<string, unknown>;
} | {
    type: 'edit';
    coll: string;
    id: string;
    fields: Record<string, unknown>;
} | {
    type: 'delete';
    coll: string;
    id: string;
} | {
    type: 'restore';
    coll: string;
    id: string;
};
/**
 * Starting `vvSelf` for a store written before it was persisted (spec 5.3, 11.15). A constant, never taken from the
 * heads: they are peer-written. It is above every honest counter, and a planted counter cannot reach it.
 */
export declare const FORK_COUNTER_SEED: number;
/**
 * Build the change for a local operation. `h` is the single HLC ticked for this change, and `vvSelf` is this
 * device's persisted largest own vv entry (spec 5.3); a fork write advances it to the entry it used.
 * Plain field names that belong to a schema group are folded into that group's register, overlaid on the
 * group's current value, so a group is always written whole.
 */
export declare function buildChange(state: State, schema: Schema, device: string, h: string, op: Op, vvSelf: number): Change;
/**
 * vv for a fork write (spec 5.3). This device's entry is vvSelf + 1. Every other entry is the pointwise max over
 * every head of every fork register. This device's entry in the heads is ignored: a peer holding K can plant any
 * counter there, and a planted counter must not stop this device from writing.
 */
export declare function nextVv(rec: RecordState | undefined, forkRegs: string[], device: string, vvSelf: number): VV;
export type { Reg };
