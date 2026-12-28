/**
 * The one request made when a person connects a host (LocalNetworkOption `probeHost`). Chromium
 * fails a request marked `targetAddressSpace: 'local'` that lands on this computer, so a loopback
 * host must be asked without the mark, and a host on the network with it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeHost } from '@/components/settings/relay/LocalNetworkOption';

async function spaceAsked(url: string): Promise<unknown> {
  const fetch = vi.fn(async (_u: string, _o?: RequestInit) => new Response());
  vi.stubGlobal('fetch', fetch);
  await probeHost(url);
  expect(fetch.mock.calls.map((c) => c[0])).toEqual([`${url}/v1/info`]);
  return (fetch.mock.calls[0][1] as { targetAddressSpace?: string }).targetAddressSpace;
}

afterEach(() => vi.unstubAllGlobals());

describe('probeHost', () => {
  it.each(['http://127.0.0.1:8765', 'http://localhost:8765', 'http://[::1]:8765'])(
    'does not mark %s as another machine', async (url) => {
      expect(await spaceAsked(url)).toBeUndefined();
    });

  it.each(['http://192.168.1.20:8765', 'http://mac.local:8765'])('marks %s as on the local network', async (url) => {
    expect(await spaceAsked(url)).toBe('local');
  });
});
