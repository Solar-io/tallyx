import type { Resp, Transport } from './client.js';
import { type Keys } from './crypto.js';
/** The app's file storage, keyed by file id. Name, type, size and hash belong in the app's records. */
export interface FileStore {
    /** `have`: stored durably here. `want`: referenced and missing. `skip`: deleted, or never to be fetched. */
    state(file: string): Promise<'have' | 'want' | 'skip' | 'unknown'>;
    read(file: string): Promise<Uint8Array | null>;
    /** MUST be durable when it resolves: the relay is then told it may delete its copy. */
    write(file: string, bytes: Uint8Array): Promise<void>;
    /** Every file id the app's records refer to. */
    referenced(): Promise<string[]>;
}
/** What the engine lends to one run of `syncFiles`. */
export interface FileCycle {
    transport: Transport;
    device: string;
    keys: Pick<Keys, 'mailboxId' | 'encKey'>;
    store: FileStore;
    /** Largest plaintext file this server takes. */
    maxBytes: number;
    untilSynced: boolean;
    /** The queued file ids of one kind that this transport has not acknowledged. */
    queued(op: 'put' | 'delete'): string[];
    dequeue(file: string, op: 'put' | 'delete'): Promise<void>;
    /** Run a request, joining the mailbox again once on 409 not_joined. */
    call(fn: () => Promise<Resp>): Promise<Resp>;
    /** Throws: the transport's cycle has failed. */
    fail(r: Resp): never;
    /** False while this device is alone on the relay, or uploads are paused because it is full. */
    mayUpload(): boolean;
    alone(): void;
    full(error: string): void;
    uploaded(): void;
    tooLarge(file: string): void;
    problem(file: string, error: 'decrypt' | 'store' | 'quota'): void;
}
/** Send the queued deletes and uploads. */
export declare function sendFiles(c: FileCycle): Promise<void>;
/**
 * List the relay's files, fetch what this device wants, confirm what it has, ask for what is missing and upload what
 * others want. Returns false when something is left to do, so the list is read again next cycle.
 */
export declare function receiveFiles(c: FileCycle): Promise<boolean>;
