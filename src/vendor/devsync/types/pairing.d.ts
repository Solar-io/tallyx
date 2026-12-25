/** Why a code was refused. The decoder checks in this order. */
export type PairingReason = 'alphabet' | 'length' | 'checksum' | 'format';
export declare class PairingError extends Error {
    readonly reason: PairingReason;
    constructor(reason: PairingReason, message: string);
}
export interface PairingPayload {
    /** The library key K, 32 bytes. */
    key: Uint8Array;
    /** Relay base URL, when the code carries one. 1 to 255 UTF-8 bytes. */
    relayUrl?: string;
    /** LAN address `host:port`, when the code carries one. 1 to 255 UTF-8 bytes. */
    lan?: string;
}
/**
 * Encode a pairing payload as the recovery code: uppercase Crockford base32 in groups of four joined by `-`.
 * The same string is the QR content. Throws PairingError when a field cannot be represented.
 */
export declare function encodePairing(p: PairingPayload): Promise<string>;
/**
 * Decode a recovery code. Ignores ASCII whitespace, `-` and case; maps O to 0 and I or L to 1. Throws
 * PairingError (reason alphabet, length, checksum or format) for anything else.
 */
export declare function decodePairing(code: string): Promise<PairingPayload>;
