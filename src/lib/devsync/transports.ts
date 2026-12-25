import { RelayClient, type FetchLike, type Keys, type TransportSlot } from './core';

/**
 * The transports of one library (D4_DESIGN section 5, spec 9.7): the relay when the library has one,
 * and the local network host when this device has been given one. Both run at once. Each is a
 * `RelayClient`; the LAN one is marked `lan: true`, which is what keeps a POST register off the LAN
 * (spec 8.12: the host registers the mailbox locally, and the authKey never crosses the LAN).
 */

export interface TransportOptions {
  /** The relay base URL, when this library uses one. */
  relayUrl?: string;
  /** The LAN host base URL (`http://host:port`), when this library uses one. */
  lanUrl?: string;
  fetch?: FetchLike;
  /** The LAN host's fetch, when it differs from the relay's (tests fail the host on its own). */
  lanFetch?: FetchLike;
  now?: () => number;
  /** The emailed-code token for `relayUrl`. The local network host never gets it. */
  gateToken?: string;
  /** Clock events from the relay (the LAN host's clock is not reported). */
  onRelayEvent?: ConstructorParameters<typeof RelayClient>[0]['onEvent'];
}

export function transportSlots(keys: Pick<Keys, 'mailboxId' | 'authKey' | 'hmacKey'>, o: TransportOptions): TransportSlot[] {
  const common = {
    keys,
    ...(o.fetch ? { fetch: o.fetch } : {}),
    ...(o.now ? { now: o.now } : {}),
  };
  const slots: TransportSlot[] = [];
  if (o.relayUrl) {
    slots.push({ id: 'relay', transport: new RelayClient({ ...common, baseUrl: o.relayUrl, ...(o.gateToken ? { gateToken: o.gateToken } : {}), ...(o.onRelayEvent ? { onEvent: o.onRelayEvent } : {}) }) });
  }
  if (o.lanUrl) {
    const lanFetch = o.lanFetch ?? o.fetch;
    slots.push({ id: 'lan', transport: new RelayClient({ ...common, ...(lanFetch ? { fetch: lanFetch } : {}), baseUrl: o.lanUrl, lan: true }) });
  }
  return slots;
}
