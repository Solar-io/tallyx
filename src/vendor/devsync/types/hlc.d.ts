export declare const HLC_RE: RegExp;
export declare const DEVICE_RE: RegExp;
export declare const SKEW_MS = 300000;
export interface Clock {
    l: number;
    c: number;
}
export declare function encodeHlc(l: number, c: number, device: string): string;
export declare const isHlc: (s: unknown) => s is string;
export declare const hlcPhysical: (h: string) => number;
export declare const hlcDevice: (h: string) => string;
/** Send rule: tick for a local change. */
export declare function tick(clock: Clock, wall: number): Clock;
export interface SkewWarning {
    device: string;
    aheadMs: number;
}
/** Receive rule with the 5-minute skew guard. `batch` is every HLC in the applied batch. */
export declare function receive(clock: Clock, wall: number, batch: Iterable<string>): {
    clock: Clock;
    skew?: SkewWarning;
};
