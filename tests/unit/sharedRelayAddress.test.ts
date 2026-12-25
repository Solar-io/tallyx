/**
 * The shared relay moved to relay.tallyx.io. A library that recorded the earlier address keeps syncing
 * there, is not asked to trust it, and its sign-in email is requested at the present one.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { DEFAULT_RELAY_URL } from '@/lib/config/tallyxConfig';
import { sameUrl } from '@/lib/devsync/pairing';
import { readGateToken, requestCode, signInTarget, verifyCode, writeGateToken } from '@/lib/devsync/gate';
import { relayLabel } from '@/components/settings/relay/libraryActions';
import { writeRelayUrl } from '@/lib/devsync/store';
import { createLibrary } from '@/lib/localdb/device/meta';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';

const EARLIER = 'https://relay.noet.online';

describe("the shared relay's earlier address", () => {
  it('is the same relay as the present one, and no other is', () => {
    expect(DEFAULT_RELAY_URL).toBe('https://relay.tallyx.io');
    expect(sameUrl(`${EARLIER}/`, 'https://relay.tallyx.io')).toBe(true);
    expect(sameUrl(`${EARLIER}/sync`, 'https://relay.tallyx.io')).toBe(false);
    expect(sameUrl('https://relay.other.example', 'https://relay.tallyx.io')).toBe(false);
    expect(relayLabel(EARLIER)).toBe('relay.tallyx.io');
    expect(relayLabel('https://relay.other.example/sync/')).toBe('relay.other.example/sync');
  });

  it('asks for the sign-in code at the present address and keeps the token with the library', async () => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ ok: true, token: 'tok' }), { status: 200 });
    }) as unknown as typeof fetch;
    const db = new TallyxDeviceDb((await createLibrary({})).libraryId);
    try {
      await writeRelayUrl(db, EARLIER);
      expect(await signInTarget(db, DEFAULT_RELAY_URL)).toEqual({ url: EARLIER, own: true, allowed: true });
      await requestCode(EARLIER, 'a@example.test', fetchImpl);
      await writeGateToken(db, await verifyCode(EARLIER, 'a@example.test', '123456', fetchImpl), EARLIER);
      expect(asked).toEqual(['https://relay.tallyx.io/pin-login.php', 'https://relay.tallyx.io/pin-login.php']);
      expect(await readGateToken(db, EARLIER)).toBe('tok');
    } finally {
      db.close();
    }
  });
});
