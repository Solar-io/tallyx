export declare const ENVELOPE_MAX_BYTES = 524288;
export declare const CURSOR_RE: RegExp;
export interface Keys {
    mailboxId: string;
    /** b64url of the 32-byte authKey; sent to the relay at registration. */
    authKey: string;
    encKey: CryptoKey;
    hmacKey: CryptoKey;
}
export declare const randomBytes: (n: number) => Uint8Array;
export declare const generateLibraryKey: () => Uint8Array;
/** Device id: base64url of 6 random bytes (8 chars). Generate once per install and store it. */
export declare const generateDeviceId: () => string;
export declare const importEncKey: (raw: Uint8Array) => Promise<CryptoKey>;
/** Derive mailboxId, authKey and encKey from the library key K (section 3). */
export declare function deriveKeys(K: Uint8Array): Promise<Keys>;
export declare function seal(key: CryptoKey, iv: Uint8Array, aad: string, plaintext: string): Promise<Uint8Array>;
export declare function open(key: CryptoKey, iv: Uint8Array, aad: string, ct: Uint8Array): Promise<string>;
export declare const envelopeAad: (mailboxId: string, device: string, dseq: number) => string;
/** Serialised size of an envelope for a plaintext of `plainBytes` bytes, without encrypting. */
export declare function envelopeSize(device: string, dseq: number, plainBytes: number): number;
/** Encrypt a batch plaintext into the exact envelope bytes (key order v, device, dseq, iv, ct). */
export declare function encryptEnvelope(keys: Pick<Keys, 'mailboxId' | 'encKey'>, device: string, dseq: number, plaintext: string, iv?: Uint8Array): Promise<string>;
/** Decrypt an envelope with the AAD computed from OUR mailboxId and the envelope's device and dseq. Throws on any failure. */
export declare function decryptEnvelope(keys: Pick<Keys, 'mailboxId' | 'encKey'>, env: unknown): Promise<string>;
export declare const snapshotAad: (mailboxId: string, cursor: string) => string;
export declare function encryptSnapshot(keys: Pick<Keys, 'mailboxId' | 'encKey'>, cursor: string, plaintext: string, iv?: Uint8Array): Promise<string>;
export declare function decryptSnapshot(keys: Pick<Keys, 'mailboxId' | 'encKey'>, body: unknown): Promise<{
    cursor: string;
    plaintext: string;
}>;
export declare const FILE_ID_RE: RegExp;
/** A blob is the plaintext plus this: version byte, 12-byte IV, 16-byte tag. */
export declare const FILE_OVERHEAD = 29;
export declare const fileAad: (mailboxId: string, file: string) => string;
/** A new file id: base64url of 16 random bytes. One id names one unchanging byte string. */
export declare const generateFileId: () => string;
/** blob = 0x01 ‖ iv(12) ‖ AES-256-GCM(encKey, iv, AAD, bytes) with the tag appended. */
export declare function encryptFile(keys: Pick<Keys, 'mailboxId' | 'encKey'>, file: string, bytes: Uint8Array, iv?: Uint8Array): Promise<Uint8Array>;
/** Throws on another version byte, a short blob or a failed tag. */
export declare function decryptFile(keys: Pick<Keys, 'mailboxId' | 'encKey'>, file: string, blob: Uint8Array): Promise<Uint8Array>;
export declare function sha256b64(data: Uint8Array | string): Promise<string>;
export declare const canonicalRequest: (method: string, target: string, time: string, bodyHash: string) => string;
/** HMAC-SHA256 over METHOD|target|time|bodyHash, base64url. */
export declare function signRequest(hmacKey: CryptoKey, method: string, target: string, time: string, body?: Uint8Array | string): Promise<string>;
export declare const importHmacKey: (raw: Uint8Array) => Promise<CryptoKey>;
