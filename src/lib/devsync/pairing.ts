import { decodePairing, encodePairing, PairingError, type PairingReason } from './core';
import { DEFAULT_RELAY_URL, currentRelayUrl } from '@/lib/config/tallyxConfig';

/**
 * Pairing codes for Tallyx (B2_DESIGN section 3). devsync encodes and decodes the payload; this
 * file adds what devsync leaves to the app: which relay URLs Tallyx will talk to. A code always
 * carries the library's relay, so the joining device needs no setup.
 *
 * A recovery code carries the library key K, so it is as secret as K: it is shown only on request,
 * never put in a URL, a log or a backup.
 */

export class RelayUrlError extends Error {
  constructor(readonly reason: 'invalid' | 'scheme' | 'credentials', message: string) {
    super(message);
    this.name = 'RelayUrlError';
  }
}

const isPrivateV4 = (h: string): boolean => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([m[1], m[2], m[3], m[4]].some((x) => Number(x) > 255)) return false;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
};

/** Loopback, private LAN ranges (RFC 1918, link-local, unique-local IPv6) and `.local` names. */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (isPrivateV4(h)) return true;
  if (h.startsWith('[') && h.endsWith(']')) {
    const v6 = h.slice(1, -1);
    return v6 === '::1' || /^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6);
  }
  return false;
}

/**
 * The hosts devsync allows plain http to, for a relay (its `isSecureBase`): loopback only. A relay gets the
 * authKey in its register body, so devsync refuses to send it over plain http anywhere else; a private LAN
 * address is not enough. (The LAN host, which never registers over the network, is `validateLanUrl`.)
 */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * The relay URL Tallyx will use, normalised (no trailing slash), or a RelayUrlError. https always; plain
 * http only to loopback, the same rule devsync applies before it sends the authKey. devsync's `decodePairing`
 * does not check this, so every URL, from a config or from a code, goes here.
 */
export function validateRelayUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new RelayUrlError('invalid', 'The relay address is not a valid URL');
  }
  if (u.username || u.password) throw new RelayUrlError('credentials', 'The relay address must not contain a user name or password');
  if (u.protocol === 'https:') {
    // fine
  } else if (u.protocol === 'http:') {
    if (!isLoopbackHost(u.hostname)) throw new RelayUrlError('scheme', 'The relay must use https. Plain http works only on this computer (localhost)');
  } else {
    throw new RelayUrlError('scheme', 'The relay must use https');
  }
  return u.origin + u.pathname.replace(/\/+$/, '');
}

/**
 * The local network host's base URL (`http://host:port`, no path), or a RelayUrlError. Plain http is
 * allowed only to a private or loopback address (or `.local`): the host is on this network, and the
 * URL is never sent across the internet (spec 8.12).
 */
export function validateLanUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new RelayUrlError('invalid', 'The local network address is not valid');
  }
  if (u.protocol !== 'http:') throw new RelayUrlError('scheme', 'The local network host must use http on this network');
  if (u.username || u.password) throw new RelayUrlError('credentials', 'The local network address must not contain a user name or password');
  if (!isLocalHost(u.hostname)) throw new RelayUrlError('scheme', 'The local network host must have a private or .local address');
  if (u.pathname !== '/' && u.pathname !== '') throw new RelayUrlError('invalid', 'The local network address must not have a path');
  return `http://${u.host}`;
}

/** `host:port` of a LAN base URL, which is what a pairing code carries (devsync spec 3.1). */
export function lanHostPort(lanUrl: string): string {
  return new URL(validateLanUrl(lanUrl)).host;
}

/** True when two relay addresses are the same relay (after validation and normalisation). */
export const sameUrl = (a: string, b: string): boolean => {
  try { return currentRelayUrl(validateRelayUrl(a)) === currentRelayUrl(validateRelayUrl(b)); } catch { return false; }
};

/**
 * The recovery code for a library key: the key, the relay the library uses, and the local network
 * host when this device has one.
 */
export async function createPairingCode(key: Uint8Array, relayUrl: string | undefined, lanUrl?: string): Promise<string> {
  const carry = relayUrl ? validateRelayUrl(relayUrl) : undefined;
  const lan = lanUrl ? lanHostPort(lanUrl) : undefined;
  return encodePairing({ key, ...(carry ? { relayUrl: carry } : {}), ...(lan ? { lan } : {}) });
}

export type JoinCodeReason = PairingReason | 'no-relay' | 'bad-relay' | 'bad-lan' | 'relay-change' | 'lan-change';

/** A code that cannot be used to join, with a reason the UI can word. */
export class JoinCodeError extends Error {
  constructor(readonly reason: JoinCodeReason, message: string) {
    super(message);
    this.name = 'JoinCodeError';
  }
}

/**
 * Decode a typed, pasted or scanned code. The relay is the one in the code, else this device's own
 * `ownRelayUrl`; either must pass `validateRelayUrl`. A code with no relay on a device that has none
 * is refused, unless it carries a local network host: then the library is LAN-only here (no account,
 * no relay; D_DESIGN section 2, "Device and iPhone on the local network") and `relayUrl` is absent.
 */
export interface ReadPairingCode {
  key: Uint8Array;
  /** Absent only for a LAN-only code on a device with no relay of its own. */
  relayUrl?: string;
  /** True when the code named the relay itself (else the joiner's own relay was used). */
  carried: boolean;
  /** The code's local network host (`http://host:port`), when it carries one. */
  lanUrl?: string;
}

export async function readPairingCode(code: string, ownRelayUrl: string | undefined): Promise<ReadPairingCode> {
  let payload;
  try {
    payload = await decodePairing(code);
  } catch (e) {
    if (e instanceof PairingError) throw new JoinCodeError(e.reason, e.message);
    throw e;
  }
  // A code that names only a local network host (an iPhone's) means "no relay": the relay the app
  // offers by itself is not this device's choice.
  const own = payload.lan !== undefined && ownRelayUrl !== undefined && sameUrl(ownRelayUrl, DEFAULT_RELAY_URL) ? undefined : ownRelayUrl;
  const chosen = payload.relayUrl ?? own;
  if (!chosen && payload.lan === undefined) throw new JoinCodeError('no-relay', 'This code does not name a relay and this device has none configured');
  let lanUrl: string | undefined;
  if (payload.lan !== undefined) {
    try {
      lanUrl = validateLanUrl(`http://${payload.lan}`);
    } catch (e) {
      if (e instanceof RelayUrlError) throw new JoinCodeError('bad-lan', e.message);
      throw e;
    }
  }
  try {
    return {
      key: payload.key, carried: payload.relayUrl !== undefined,
      ...(chosen ? { relayUrl: validateRelayUrl(chosen) } : {}),
      ...(lanUrl ? { lanUrl } : {}),
    };
  } catch (e) {
    if (e instanceof RelayUrlError) throw new JoinCodeError('bad-relay', e.message);
    throw e;
  }
}
