import { JoinCodeError, sameUrl, type ReadPairingCode } from './pairing';
import { effectiveRelay, hostAddress, readLanHost, readLanUrl, writeLanHost, writeLanUrl, writeRelayUrl } from './store';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';

/**
 * Writes the hosts a pairing code names into a library's database (D4_DESIGN section 5).
 *
 * A code that changes the transports of a library this device already has needs the person's
 * explicit Continue first (B2's rule: the full address is shown, nothing is written before it).
 * That covers a relay that differs from the one in use, and a local network host that is new or
 * different. A code never removes a host the library already has.
 */

export interface TransportChanges {
  /** The relay the code names, when it differs from the one in use. */
  relayUrl?: string;
  /** The local network host the code names, when it is new or different. */
  lanUrl?: string;
}

/**
 * What a code would change, given the transports in use: `current.relayUrl` falls back to this app's
 * own relay (a library with no stored relay uses the app's). Pure: the caller reads the stored values.
 */
export function transportChanges(
  current: { relayUrl?: string; lanUrl?: string },
  code: Pick<ReadPairingCode, 'carried' | 'relayUrl' | 'lanUrl'>,
  ownRelayUrl: string | undefined,
): TransportChanges {
  const out: TransportChanges = {};
  if (code.carried && code.relayUrl !== undefined) {
    const inUse = current.relayUrl ?? ownRelayUrl;
    // A library with no relay at all (LAN-only) that is handed one is a change too: confirm it.
    if (inUse === undefined || !sameUrl(inUse, code.relayUrl)) out.relayUrl = code.relayUrl;
  }
  if (code.lanUrl && code.lanUrl !== current.lanUrl) out.lanUrl = code.lanUrl;
  return out;
}

export async function writeCodeTransports(
  db: TallyxDeviceDb,
  code: ReadPairingCode,
  o: { ownRelayUrl: string | undefined; existing: boolean; confirmChange: boolean },
): Promise<void> {
  if (o.existing && !o.confirmChange) {
    const inUse = await effectiveRelay(db, o.ownRelayUrl);
    const changes = transportChanges({ relayUrl: inUse, lanUrl: await readLanUrl(db) }, code, inUse);
    if (changes.relayUrl) throw new JoinCodeError('relay-change', `This code switches the library to ${changes.relayUrl}. Confirm the switch first.`);
    if (changes.lanUrl) throw new JoinCodeError('lan-change', `This code adds the local network host ${changes.lanUrl}. Confirm it first.`);
  }
  // A new library records its relay (or that it has none); an existing one changes only for a relay the code names.
  if (!o.existing) await writeRelayUrl(db, code.relayUrl ?? null);
  else if (code.carried && code.relayUrl !== undefined) await writeRelayUrl(db, code.relayUrl);
  if (code.lanUrl) {
    // A code naming another device's host ends hosting here: a library has one.
    const host = await readLanHost(db);
    if (host && code.lanUrl.toLowerCase() !== hostAddress({ ...host, on: true })!.toLowerCase()) await writeLanHost(db, undefined);
    await writeLanUrl(db, code.lanUrl);
  }
}


/**
 * The code entered again for a library that is still arriving. The download goes on with exactly what this
 * code names. An address that is not the stored one, and is not the app's own relay, needs the person's
 * Continue first; without it nothing is written.
 */
export async function rewritePendingTransports(
  db: TallyxDeviceDb,
  code: ReadPairingCode,
  o: { ownRelayUrl: string | undefined; confirmChange: boolean },
): Promise<void> {
  if (!o.confirmChange) {
    const stored = { relayUrl: await effectiveRelay(db, o.ownRelayUrl), lanUrl: await readLanUrl(db) };
    const changes = transportChanges(stored, code, stored.relayUrl);
    if (changes.relayUrl && !(o.ownRelayUrl && sameUrl(o.ownRelayUrl, changes.relayUrl))) {
      throw new JoinCodeError('relay-change', `This code switches the library to ${changes.relayUrl}. Confirm the switch first.`);
    }
    if (changes.lanUrl) throw new JoinCodeError('lan-change', `This code adds the local network host ${changes.lanUrl}. Confirm it first.`);
  }
  await writeRelayUrl(db, code.relayUrl ?? null);
  await writeLanUrl(db, code.lanUrl);
}
