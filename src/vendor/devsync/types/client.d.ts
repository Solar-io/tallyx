import { type Keys } from './crypto.js';
export interface Resp {
    status: number;
    /** Parsed JSON; a Uint8Array for a downloaded file. */
    body: any;
    /** Seconds, from a Retry-After header. */
    retryAfter?: number;
}
/** What the engine needs from a server. RelayClient is the HTTP implementation. */
export interface Transport {
    /** A LAN host (spec 8.12): registration is local to that host and never crosses the network, so the engine
     *  does not call register() and treats the mailbox as registered. */
    readonly lan?: boolean;
    register(): Promise<Resp>;
    putEnvelope(device: string, dseq: number, body: string): Promise<Resp>;
    /** `device` (spec 12.3) is passed only to a relay that does until-synced delivery or files. */
    getPage(after: string | null, limit: number, device?: string): Promise<Resp>;
    getSnapshot(): Promise<Resp>;
    putSnapshot(body: string): Promise<Resp>;
    deleteMailbox(): Promise<Resp>;
    /** DELETE another mailbox on the same server with its authKey (b64url): the old one after a key rotation (spec 3.2). */
    deleteOldMailbox?(mailboxId: string, authKey: string): Promise<Resp>;
    /**
     * The full base URL this transport talks to, normalised (scheme, host, port, path, no trailing slash, no query).
     * A retiring entry remembers it, and the engine sends an old authKey only to a transport with the same endpoint.
     * Undefined when it cannot be determined: such a transport is never used to delete an old mailbox.
     */
    readonly endpoint?: string;
    /** A server expected to be away (spec 12.10): network failures, 429 and 5xx never stop the transport. */
    readonly mayBeAway?: boolean;
    /** GET /v1/info. */
    info?(): Promise<Resp>;
    joinDevice?(device: string, resend: boolean): Promise<Resp>;
    listDevices?(): Promise<Resp>;
    removeDevice?(device: string): Promise<Resp>;
    served?(device: string, forDevice: string, id: number): Promise<Resp>;
    listFiles?(device: string): Promise<Resp>;
    putFile?(device: string, file: string, blob: Uint8Array): Promise<Resp>;
    getFile?(device: string, file: string): Promise<Resp>;
    savedFile?(device: string, file: string): Promise<Resp>;
    wantFile?(device: string, file: string): Promise<Resp>;
    deleteFile?(device: string, file: string): Promise<Resp>;
}
/** Longest Retry-After honoured, in seconds: a server cannot park a transport for longer than a day. */
export declare const MAX_RETRY_AFTER_S = 86400;
export type FetchLike = (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body?: string | Uint8Array;
    signal?: AbortSignal;
}) => Promise<{
    status: number;
    headers: {
        get(name: string): string | null;
    };
    text(): Promise<string>;
    /** Needed to download files. */
    arrayBuffer?(): Promise<ArrayBuffer>;
}>;
export interface RelayClientOptions {
    /** Base URL including any mount prefix, e.g. https://host/devsync (no trailing slash needed). */
    baseUrl: string;
    keys: Pick<Keys, 'mailboxId' | 'authKey' | 'hmacKey'>;
    fetch?: FetchLike;
    /** Wall clock in ms. */
    now?: () => number;
    onEvent?: (e: {
        type: 'clock';
        offsetMs: number;
    }) => void;
    timeoutMs?: number;
    /** Mark this transport as a LAN host (plain http, spec 8.12). The authKey is then never sent: register() refuses. */
    lan?: boolean;
    /** A home server that may be off or unreachable (spec 12.10). */
    mayBeAway?: boolean;
    /** Timeout of a file upload or download; never less than 5 minutes (spec 12.6). */
    fileTimeoutMs?: number;
    /** Gate token for relays with requireGate on (spec 8.9); sent as X-Devsync-Gate on POST and PUT,
     *  and only when baseUrl is https or loopback http (never to a plain-http LAN host). */
    gateToken?: string | (() => string | null | undefined);
}
/**
 * May secrets (the authKey in a register body, the gate token) travel to this base URL? Only over https, or plain http to
 * a loopback host, and never when the URL carries userinfo (`http://localhost@evil.test` has host evil.test). Parsed, not
 * pattern-matched, so a host-confusion URL cannot pass.
 */
export declare function isSecureBase(baseUrl: string): boolean;
/** `scheme://host[:port]/path` with no trailing slash, query or fragment; undefined when the URL does not parse or has no host. */
export declare function normaliseEndpoint(baseUrl: string): string | undefined;
export declare class RelayClient implements Transport {
    private o;
    /** relay now minus local wall, learned from a 401 "time" response (section 7.3). */
    offset: number;
    readonly lan: boolean;
    readonly mayBeAway: boolean;
    private base;
    private m;
    private fetchFn;
    /** The gate token is a bearer credential: only over https, or plain http to loopback (php -S tests). */
    private gateOk;
    constructor(o: RelayClientOptions);
    get endpoint(): string | undefined;
    private wall;
    /** `file`: the request or the answer is a file blob (binary body, long timeout). */
    private send;
    /** Signed request with the section 7.3 clock-offset retry. */
    private signed;
    info(): Promise<Resp>;
    register(): Promise<Resp>;
    putEnvelope(device: string, dseq: number, body: string): Promise<Resp>;
    getPage(after: string | null, limit: number, device?: string): Promise<Resp>;
    getSnapshot(): Promise<Resp>;
    putSnapshot(body: string): Promise<Resp>;
    deleteMailbox(): Promise<Resp>;
    deleteOldMailbox(mailboxId: string, authKey: string): Promise<Resp>;
    private dev;
    /** `/v1/m/{mb}/f[/{f}[/{action}]]?device=`. A file id comes from records and server lists, so it is checked. */
    private file;
    joinDevice(device: string, resend: boolean): Promise<Resp>;
    listDevices(): Promise<Resp>;
    removeDevice(device: string): Promise<Resp>;
    served(device: string, forDevice: string, id: number): Promise<Resp>;
    listFiles(device: string): Promise<Resp>;
    putFile(device: string, file: string, blob: Uint8Array): Promise<Resp>;
    getFile(device: string, file: string): Promise<Resp>;
    savedFile(device: string, file: string): Promise<Resp>;
    wantFile(device: string, file: string): Promise<Resp>;
    deleteFile(device: string, file: string): Promise<Resp>;
}
