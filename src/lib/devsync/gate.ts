import { RelayClient, b64urlEncode, deriveKeys, normaliseEndpoint, signRequest, type FetchLike, type Keys } from './core';
import { libraryCapScope, libraryCapText, type LibraryCap } from './libraryCap';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { currentRelayUrl } from '@/lib/config/tallyxConfig';
import { sameUrl, validateRelayUrl } from './pairing';
import { effectiveRelay, readChosenRelayUrl, writeChosenRelayUrl } from './store';

/**
 * The relay's description of itself and its emailed 6-digit code. The code yields a token the
 * relay asks for when a library is first stored there (turning sync on, and moving to a new key).
 *
 * The token is stored beside the library key in `ds`, with the relay that issued it, and is only
 * ever handed back to that relay. It is never put in a backup, a log or a web address.
 */

export interface RelayInfo {
  requireGate: boolean;
  /** True when the relay forgets changes once every device has them. */
  untilSynced: boolean;
  retentionDays?: number;
  maxDevices?: number;
  personMaxBytes?: number;
  personMaxMailboxes?: number;
  domainMaxMailboxes?: number;
}

const UNREACHABLE = 'Could not reach the sync service. Check your connection and try again.';
const num = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 ? v : undefined);
const call = (fetchImpl: typeof fetch | undefined): typeof fetch => fetchImpl ?? ((u, i) => fetch(u, i));

export async function relayInfo(relayUrl: string, fetchImpl?: typeof fetch): Promise<RelayInfo> {
  const base = validateRelayUrl(relayUrl);
  let body: Record<string, unknown> | null = null;
  try {
    const res = await call(fetchImpl)(`${base}/v1/info`, { cache: 'no-store' });
    body = res.ok ? await res.json() : null;
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (!body || body.v !== 1) throw new Error('That address is not a Tallyx sync service.');
  return {
    requireGate: body.requireGate === true,
    untilSynced: body.delivery === 'until-synced',
    retentionDays: num(body.retentionDays),
    maxDevices: num(body.maxDevices),
    personMaxBytes: num(body.personMaxBytes),
    personMaxMailboxes: num(body.personMaxMailboxes),
    domainMaxMailboxes: num(body.domainMaxMailboxes),
  };
}

async function signIn(relayUrl: string, fields: Record<string, string>, fetchImpl?: typeof fetch): Promise<Record<string, unknown>> {
  // The email is named after the address asked, so a library on the earlier one signs in at the present one.
  const base = currentRelayUrl(validateRelayUrl(relayUrl));
  let answer: Record<string, unknown>;
  try {
    const res = await call(fetchImpl)(`${base}/pin-login.php`, {
      method: 'POST', headers: { 'X-Noet-Pin': '1' }, body: new URLSearchParams(fields), cache: 'no-store',
    });
    answer = await res.json();
  } catch {
    throw new Error('Could not reach the sign-in service. Check your connection and try again.');
  }
  if (answer.ok !== true) throw new Error(typeof answer.error === 'string' ? answer.error : 'That did not work.');
  return answer;
}

export async function requestCode(relayUrl: string, email: string, fetchImpl?: typeof fetch): Promise<void> {
  await signIn(relayUrl, { action: 'request', email: email.trim() }, fetchImpl);
}

export async function verifyCode(relayUrl: string, email: string, code: string, fetchImpl?: typeof fetch): Promise<string> {
  const answer = await signIn(relayUrl, { action: 'verify', email: email.trim(), pin: code.trim() }, fetchImpl);
  if (typeof answer.token !== 'string' || !answer.token) throw new Error('That did not work.');
  return answer.token;
}

export async function writeGateToken(db: TallyxDeviceDb, token: string, relayUrl: string): Promise<void> {
  await db.ds.put({ key: 'gate', value: { token, relay: normaliseEndpoint(validateRelayUrl(relayUrl)) } });
}

/** The stored token, only when `relayUrl` is the relay that issued it. */
export async function readGateToken(db: TallyxDeviceDb, relayUrl: string | undefined): Promise<string | undefined> {
  if (!relayUrl) return undefined;
  const v = (await db.ds.get('gate'))?.value as { token?: unknown; relay?: unknown } | undefined;
  if (!v || typeof v.token !== 'string') return undefined;
  return v.relay === normaliseEndpoint(validateRelayUrl(relayUrl)) ? v.token : undefined;
}

export interface SignInTarget {
  /** The library's relay. */
  url: string;
  /** It is this app's own relay. */
  own: boolean;
  /** The email address and code may be sent there: this app's own relay, or one chosen under Advanced. */
  allowed: boolean;
}

/** Where a sign-in for this library would go, and whether it may. Undefined when it has no relay. */
export async function signInTarget(db: TallyxDeviceDb, appRelay: string): Promise<SignInTarget | undefined> {
  const url = await effectiveRelay(db, appRelay);
  if (url === undefined) return undefined;
  const own = sameUrl(url, appRelay);
  const chosen = await readChosenRelayUrl(db);
  return { url, own, allowed: own || (chosen !== undefined && sameUrl(url, chosen)) };
}

/** The person was shown `confirmed` and said their email may be sent to it. Refused if the library's relay is another. */
export async function chooseRelayForSignIn(db: TallyxDeviceDb, appRelay: string, confirmed: string): Promise<void> {
  const url = await effectiveRelay(db, appRelay);
  if (url === undefined || !sameUrl(url, confirmed)) throw new Error('The sync address changed. Check it and try again.');
  await writeChosenRelayUrl(db, url);
}

/** A new library (or a new key) needs an emailed code first. Nothing has been changed. */
export class SignInNeededError extends Error {
  constructor() {
    super('Sign in with your email first.');
    this.name = 'SignInNeededError';
  }
}

/** The cap with the relay's announced number, or without one when /v1/info cannot be read. */
export async function readLibraryCap(relayUrl: string, scope: LibraryCap['scope'], fetchImpl?: typeof fetch): Promise<LibraryCap> {
  const info = await relayInfo(relayUrl, fetchImpl).catch(() => undefined);
  return { scope, max: scope === 'person' ? info?.personMaxMailboxes : info?.domainMaxMailboxes };
}

/**
 * A key change makes the new mailbox before the old one is deleted, so at the library limit the relay
 * needs proof of the old one to allow it (devsync spec 12.8). The library's client has no field for
 * that, so it is added to the body here and the request signed again with the same time.
 */
async function replacing(keys: Keys, old: Keys, send: FetchLike): Promise<FetchLike> {
  const message = new TextEncoder().encode(`devsync-replaces|${old.mailboxId}|${keys.mailboxId}`);
  const proof = b64urlEncode(new Uint8Array(await crypto.subtle.sign('HMAC', old.hmacKey, message)));
  return async (url, init) => {
    const body = JSON.stringify({ ...JSON.parse(init.body as string), replaces: { mailboxId: old.mailboxId, proof } });
    const sig = await signRequest(keys.hmacKey, 'POST', `/v1/m/${keys.mailboxId}`, init.headers['X-Devsync-Time']!, body);
    return send(url, { ...init, headers: { ...init.headers, 'X-Devsync-Sig': sig }, body });
  };
}

/**
 * Make room on the relay for the mailbox of `key` before anything on this device depends on it, so
 * a missing or refused token is found while the old key is still the only one.
 */
export async function registerMailbox(
  relayUrl: string, key: Uint8Array, token: string | undefined, fetchImpl?: FetchLike, replaces?: Keys,
): Promise<void> {
  const keys = await deriveKeys(key);
  const send = replaces ? await replacing(keys, replaces, fetchImpl ?? (fetch as unknown as FetchLike)) : fetchImpl;
  const client = new RelayClient({
    baseUrl: validateRelayUrl(relayUrl), keys, ...(token ? { gateToken: token } : {}), ...(send ? { fetch: send } : {}),
  });
  let res;
  try {
    res = await client.register();
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (res.status === 200 || res.status === 201) return;
  if (res.status === 403 && (res.body as { error?: string } | null)?.error === 'gate') throw new SignInNeededError();
  const scope = res.status === 507 ? libraryCapScope((res.body as { error?: string } | null)?.error) : undefined;
  if (scope) throw new Error(libraryCapText(await readLibraryCap(relayUrl, scope, fetchImpl as typeof fetch | undefined)));
  if (res.status === 507) throw new Error('The sync service has no room for another library under this email. Try again later.');
  throw new Error(`The sync service refused the request (${res.status}).`);
}
