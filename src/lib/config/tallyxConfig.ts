import { IS_STATIC_TARGET } from './target';

/**
 * Runtime configuration (OSS_DEVICE_FIRST_PLAN section 7). One file, `tallyx-config.json`, sits
 * next to the app and is fetched at boot, so an operator changes it without a rebuild.
 *
 * The rule that matters: an unreachable, malformed or wrongly typed file means the EMPTY config,
 * which is device-only plus backups. A bad file can never turn on a network path.
 *
 * The static build (which the Mac app also ships) offers the shared relay by default: when there is
 * no file, or the file is sound and has no `relay` key. `"relay": {"url": "..."}` replaces it and
 * `"relay": false` (or anything that is not a usable address) turns it off. Offering it sends
 * nothing: no request is made until the user turns sync on.
 * Validation is strict and per field: a field that does not check out is dropped, the rest of a
 * well-formed file is kept, and a file that is not a JSON object at all is dropped whole.
 */

export type StorageMode = 'device' | 'lan' | 'relay' | 'server';
export type GateKind = 'none' | 'email-code';
export type ServerAuth = 'supabase' | 'email-code';

export interface TallyxConfig {
  /** Operator allow-list. Absent: offer every mode the rest of the file makes usable. */
  modes?: StorageMode[];
  /** `builtIn`: the shared relay the app offers by itself, not one the file names. */
  relay?: { url: string; builtIn?: boolean };
  /** The file itself turns the sync service off (never set for a file that could not be read). */
  relayOff?: boolean;
  lan?: { enabled: boolean };
  gate: GateKind;
  server?: { url: string; auth: ServerAuth; supabase?: { url: string; anonKey: string } };
  backupFolderHint?: string;
}

/** The shared relay of the static and Mac builds. */
export const DEFAULT_RELAY_URL = 'https://relay.tallyx.io';

/** The shared relay's first address, which libraries set up then still record: the same service and data. */
export const EARLIER_RELAY_URL = 'https://relay.noet.online';

/** `url` (normalised), with the shared relay's earlier address read as its present one. */
export const currentRelayUrl = (url: string): string => (url === EARLIER_RELAY_URL ? DEFAULT_RELAY_URL : url);

/** Device-only plus backups: no relay, no LAN, no server, no gate. */
export const EMPTY_CONFIG: TallyxConfig = Object.freeze({ gate: 'none' }) as TallyxConfig;

const MODES: readonly StorageMode[] = ['device', 'lan', 'relay', 'server'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** An absolute http(s) URL, normalised, or null. */
function httpUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function parseConfig(raw: unknown, o: { defaultRelay?: string } = {}): TallyxConfig {
  if (!isRecord(raw)) return EMPTY_CONFIG;
  const config: TallyxConfig = { gate: 'none' };

  if (Array.isArray(raw.modes)) {
    const seen = raw.modes.filter((m): m is StorageMode => MODES.includes(m as StorageMode));
    config.modes = [...new Set(seen)];
  }

  if (raw.relay === undefined) {
    if (o.defaultRelay) config.relay = { url: o.defaultRelay, builtIn: true };
  } else if (isRecord(raw.relay)) {
    const url = httpUrl(raw.relay.url);
    if (url) config.relay = { url };
  }
  if (raw.relay === false) config.relayOff = true;

  if (isRecord(raw.lan) && typeof raw.lan.enabled === 'boolean') {
    config.lan = { enabled: raw.lan.enabled };
  }

  if (raw.gate === 'none' || raw.gate === 'email-code') config.gate = raw.gate;

  if (isRecord(raw.server)) {
    const url = httpUrl(raw.server.url);
    const auth = raw.server.auth;
    if (url && (auth === 'supabase' || auth === 'email-code')) {
      const server: NonNullable<TallyxConfig['server']> = { url, auth };
      if (isRecord(raw.server.supabase)) {
        const sbUrl = httpUrl(raw.server.supabase.url);
        const anonKey = raw.server.supabase.anonKey;
        if (sbUrl && typeof anonKey === 'string' && anonKey.trim()) {
          server.supabase = { url: sbUrl, anonKey: anonKey.trim() };
        }
      }
      config.server = server;
    }
  }

  if (typeof raw.backupFolderHint === 'string' && raw.backupFolderHint.trim()) {
    config.backupFolderHint = raw.backupFolderHint.trim();
  }
  return config;
}

let loadedConfig: TallyxConfig = EMPTY_CONFIG;

/**
 * The config `ConfigProvider` loaded, readable synchronously by non-React code (`device/mode.ts`).
 * The provider sets it before it reports `ready`; until then it is the empty config.
 */
export function getLoadedConfig(): TallyxConfig {
  return loadedConfig;
}
export function setLoadedConfig(config: TallyxConfig): void {
  loadedConfig = config;
}

/** `cloudSyncOff` of the config in force: no library here uses a sync service, stored or named by a code. */
export function cloudOffHere(): boolean {
  return cloudSyncOff(loadedConfig);
}

/** Is a Tallyx server configured? (The seam for the device backend's "no server -> device library" rule.) */
export function isServerConfigured(config: TallyxConfig): boolean {
  return config.server !== undefined;
}

/** This copy was set up with no sync service: its file says so, or its allow-list leaves it out. */
export function cloudSyncOff(config: TallyxConfig): boolean {
  return config.relayOff === true || (config.modes !== undefined && !config.modes.includes('relay'));
}

/**
 * The storage modes the UI offers, in a fixed order. This device is always first and always
 * offered. Each other mode needs its own settings to be usable (a relay URL, LAN switched on, a
 * server URL); when the file lists `modes`, the mode must also be in that list.
 */
export function offeredModes(config: TallyxConfig): StorageMode[] {
  const allowed = (m: StorageMode) => !config.modes || config.modes.includes(m);
  const modes: StorageMode[] = ['device'];
  if (config.lan?.enabled && allowed('lan')) modes.push('lan');
  if (config.relay && allowed('relay')) modes.push('relay');
  if (config.server && allowed('server')) modes.push('server');
  return modes;
}

export interface LoadedConfig {
  config: TallyxConfig;
  /** False when the file could not be read or understood, so what the operator wants is unknown. */
  known: boolean;
}

/**
 * Fetch and validate `<basePath>/tallyx-config.json`. Same origin, never cached. A file that is not
 * there (404, or a host that answers every unknown path with its HTML page) is a known absence; any
 * other failure resolves to the empty config. This function never throws.
 */
export async function readConfig(
  basePath: string,
  fetchImpl: typeof fetch = fetch,
  defaultRelay: string | undefined = IS_STATIC_TARGET ? DEFAULT_RELAY_URL : undefined,
): Promise<LoadedConfig> {
  const unknown = { config: EMPTY_CONFIG, known: false };
  const absent = (): LoadedConfig => ({ config: parseConfig({}, { defaultRelay }), known: true });
  try {
    const res = await fetchImpl(`${basePath}/tallyx-config.json`, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (res.status === 404) return absent();
    if (!res.ok) return unknown;
    if (res.headers?.get('content-type')?.includes('text/html')) return absent();
    const raw: unknown = await res.json();
    return isRecord(raw) ? { config: parseConfig(raw, { defaultRelay }), known: true } : unknown;
  } catch {
    return unknown;
  }
}

export async function loadConfig(basePath: string, fetchImpl: typeof fetch = fetch): Promise<TallyxConfig> {
  return (await readConfig(basePath, fetchImpl)).config;
}
