export declare function canonicalJson(v: unknown): string;
/** Throws TypeError if any string or object key in `v` holds an unpaired surrogate (spec section 1). */
export declare function assertWellFormed(v: unknown): void;
/** JSON.parse for wire text. A text with an unpaired surrogate escape is malformed and throws (spec sections 1, 6.1). */
export declare function parseWireJson(text: string): unknown;
/** Null-prototype object so register names and record ids like "__proto__" are ordinary keys. */
export declare const dict: <T>() => Record<string, T>;
export declare const has: (o: object, k: string) => boolean;
