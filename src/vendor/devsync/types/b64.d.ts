export declare function b64urlEncode(bytes: Uint8Array): string;
/** Strict: alphabet only, and encode(decode(s)) === s. Throws on anything else. */
export declare function b64urlDecode(s: string): Uint8Array;
export declare const hex: (b: Uint8Array) => string;
export declare function unhex(h: string): Uint8Array;
