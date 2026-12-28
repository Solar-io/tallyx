/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { deriveKeys, encodePairing } from '@/lib/devsync/core';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { createLibrary, writeDeviceMeta } from '@/lib/localdb/device/meta';
import { writeChosenRelayUrl, writeLanUrl, writeRelayUrl } from '@/lib/devsync/store';
import { DeviceStore } from '@/lib/localdb/device/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// These tests run as a secure page (https or localhost); a plain-http page is covered in syncContext.test.ts.
vi.stubGlobal('isSecureContext', true);

// The join itself is the data layer's (tested in devsync-join.test.ts). Here: does the UI start it?
const beginJoin = vi.fn(async () => ({ kind: 'joined' as const, libraryId: 'lib-new' }));
const finishJoin = vi.fn(async () => {});
vi.mock('@/lib/devsync/join', async (orig) => ({ ...(await orig<typeof import('@/lib/devsync/join')>()), beginJoin }));
vi.mock('@/lib/devsync/resumeJoin', () => ({ finishJoin }));
vi.mock('@/lib/localdb/device/meta', async (orig) => ({ ...(await orig<typeof import('@/lib/localdb/device/meta')>()), setActiveLibrary: vi.fn() }));

const OWN = 'https://relay.mine.example';
const key = new Uint8Array(32).map((_, i) => (i * 37 + 11) & 0xff);

async function mount(onJoined: () => void, currentLibraryId?: string) {
  const { JoinLibrary } = await import('@/components/settings/relay/JoinLibrary');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(JoinLibrary, { ownRelayUrl: OWN, currentLibraryName: 'My tasks', currentLibraryId, onJoined })); });
  return host;
}

const button = (host: HTMLElement, text: string) => {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === text);
  if (!b) throw new Error(`no button "${text}" in: ${host.textContent}`);
  return b;
};

async function enterCode(host: HTMLElement, code: string) {
  await act(async () => { button(host, 'Enter a code').click(); });
  const ta = host.querySelector<HTMLTextAreaElement>('#join-code')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, code);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button(host, 'Join').click(); });
  for (let i = 0; i < 40 && !host.querySelector('[data-testid="join-confirm-relay"]') && beginJoin.mock.calls.length === 0 && !host.querySelector('[role="alert"]'); i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
}

beforeEach(() => {
  beginJoin.mockClear();
  finishJoin.mockClear();
  document.body.innerHTML = '';
});

describe('joining with a code that names another relay (never switch relays silently)', () => {
  it('shows the relay host and does not start the join until Continue', async () => {
    const onJoined = vi.fn();
    const host = await mount(onJoined);
    await enterCode(host, await encodePairing({ key, relayUrl: 'https://relay.other.example' }));

    expect(host.querySelector('[data-testid="join-confirm-host"]')?.textContent).toBe('https://relay.other.example');
    expect(host.textContent).toContain('Only continue if you set this up.');
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(beginJoin).not.toHaveBeenCalled();
    expect(finishJoin).not.toHaveBeenCalled();

    await act(async () => { button(host, 'Continue').click(); });
    for (let i = 0; i < 40 && onJoined.mock.calls.length === 0; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(beginJoin).toHaveBeenCalledTimes(1);
    expect(finishJoin).toHaveBeenCalledWith('lib-new', expect.objectContaining({ ownRelayUrl: OWN }));
    expect(onJoined).toHaveBeenCalledTimes(1);
  });

  it('shows the port and path of a carried relay, not just the hostname', async () => {
    const host = await mount(vi.fn());
    await enterCode(host, await encodePairing({ key, relayUrl: 'https://shared.example:8443/someone/relay.php' }));
    expect(host.querySelector('[data-testid="join-confirm-host"]')?.textContent).toBe('https://shared.example:8443/someone/relay.php');
    expect(beginJoin).not.toHaveBeenCalled();
  });

  it('Cancel at the confirm never starts the join', async () => {
    const host = await mount(vi.fn());
    await enterCode(host, await encodePairing({ key, relayUrl: 'https://relay.other.example' }));
    await act(async () => { button(host, 'Cancel').click(); });
    expect(host.querySelector('[data-testid="join-confirm-relay"]')).toBeNull();
    expect(host.querySelector('#join-code')).not.toBeNull();
    expect(beginJoin).not.toHaveBeenCalled();
  });

  it('a code for this app\'s own relay (left out, or the same address) joins with no extra step', async () => {
    for (const code of [await encodePairing({ key }), await encodePairing({ key, relayUrl: `${OWN}/` })]) {
      beginJoin.mockClear();
      const onJoined = vi.fn();
      const host = await mount(onJoined);
      await enterCode(host, code);
      for (let i = 0; i < 40 && onJoined.mock.calls.length === 0; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      expect(host.querySelector('[data-testid="join-confirm-relay"]')).toBeNull();
      expect(beginJoin).toHaveBeenCalledTimes(1);
      expect(onJoined).toHaveBeenCalledTimes(1);
    }
  });

  it('a mistyped code says so and starts nothing', async () => {
    const good = await encodePairing({ key });
    const bad = good.slice(0, -1) + (good.endsWith('0') ? '1' : '0');
    const host = await mount(vi.fn());
    await enterCode(host, bad);
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/does not check out|too short or too long/);
    expect(beginJoin).not.toHaveBeenCalled();
  });
});

describe('a local network host for a library already on this device', () => {
  it('shows the host and the plain-http note, waits for Continue, then joins with the change confirmed', async () => {
    const libKey = new Uint8Array(32).map((_, i) => (i * 13 + 5) & 0xff);
    const lib = await createLibrary({ mailboxId: (await deriveKeys(libKey)).mailboxId });
    const db = new TallyxDeviceDb(lib.libraryId);
    try { await writeRelayUrl(db, OWN); } finally { db.close(); }

    const onJoined = vi.fn();
    const host = await mount(onJoined);
    await enterCode(host, await encodePairing({ key: libKey, lan: '192.168.1.20:8765' }));

    expect(host.querySelector('[data-testid="join-confirm-lan"]')?.textContent).toBe('192.168.1.20:8765');
    expect(host.querySelector('[data-testid="join-confirm-host"]')).toBeNull();
    expect(host.textContent).toContain('plain http and is not encrypted');
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(beginJoin).not.toHaveBeenCalled();

    await act(async () => { button(host, 'Continue').click(); });
    for (let i = 0; i < 40 && beginJoin.mock.calls.length === 0; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(beginJoin).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ confirmChange: true }));
  });
});

describe('bringing this device\'s tasks through another relay or a local network host', () => {
  const HOST = '192.168.7.7:8765';
  let n = 0;
  const freshKey = () => new Uint8Array(32).map((_, i) => (i * 7 + 90 + n) & 0xff);

  /** A library on this device with one task of the person's own. */
  async function mine(): Promise<string> {
    n++;
    const lib = await createLibrary({});
    const store = new DeviceStore(lib.libraryId);
    await store.init();
    await store.deviceDb.tasks.put({ id: `own-${n}`, title: 'Mine' } as never);
    store.db.close();
    return lib.libraryId;
  }

  async function ready(code: string) {
    const host = await mount(vi.fn(), await mine());
    await act(async () => { button(host, 'Enter a code').click(); });
    for (let i = 0; i < 40 && !host.querySelector('[data-testid="join-bring"]'); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const ta = host.querySelector<HTMLTextAreaElement>('#join-code')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, code);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { button(host, 'Join').click(); });
    for (let i = 0; i < 40 && !host.querySelector('[data-testid="join-confirm-relay"]') && beginJoin.mock.calls.length === 0; i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    return host;
  }

  async function proceed(host: HTMLElement) {
    await act(async () => { button(host, 'Continue').click(); });
    for (let i = 0; i < 40 && beginJoin.mock.calls.length === 0; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }

  const joinedWith = (bring: boolean) => expect(beginJoin).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ bring }));

  it('a normal join of the app\'s own relay brings them, with no extra step', async () => {
    const host = await ready(await encodePairing({ key: freshKey() }));
    expect(host.querySelector('[data-testid="join-confirm-relay"]')).toBeNull();
    joinedWith(true);
  });

  it('is off for an unknown relay', async () => {
    const host = await ready(await encodePairing({ key: freshKey(), relayUrl: 'https://relay.stranger.example' }));
    expect(host.querySelector<HTMLInputElement>('[data-testid="join-confirm-bring"]')!.checked).toBe(false);
    await proceed(host);
    joinedWith(false);
  });

  it('can be ticked for an unknown relay', async () => {
    const host = await ready(await encodePairing({ key: freshKey(), relayUrl: 'https://relay.stranger.example' }));
    await act(async () => { host.querySelector<HTMLInputElement>('[data-testid="join-confirm-bring"]')!.click(); });
    await proceed(host);
    joinedWith(true);
  });

  it('asks, and is off, for an unknown local network host beside the app\'s own relay', async () => {
    const host = await ready(await encodePairing({ key: freshKey(), relayUrl: OWN, lan: HOST }));
    expect(beginJoin).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="join-confirm-lan"]')?.textContent).toBe(HOST);
    await proceed(host);
    joinedWith(false);
  });

  it('does not trust an address only because a library here uses it', async () => {
    const other = await createLibrary({});
    const db = new TallyxDeviceDb(other.libraryId);
    await writeRelayUrl(db, 'https://relay.used.example');
    await writeLanUrl(db, 'http://192.168.9.9:8765');
    db.close();

    const host = await ready(await encodePairing({ key: freshKey(), relayUrl: 'https://relay.used.example', lan: '192.168.9.9:8765' }));
    expect(host.querySelector<HTMLInputElement>('[data-testid="join-confirm-bring"]')!.checked).toBe(false);
  });

  it('asks again, unticked, for a relay the person ticked the box for before', async () => {
    const code = () => encodePairing({ key: freshKey(), relayUrl: 'https://relay.consented.example' });
    const first = await ready(await code());
    await act(async () => { first.querySelector<HTMLInputElement>('[data-testid="join-confirm-bring"]')!.click(); });
    await proceed(first);
    joinedWith(true);
    beginJoin.mockClear();
    document.body.innerHTML = '';
    n++;
    const again = await ready(await code());
    expect(again.querySelector('[data-testid="join-confirm-host"]')?.textContent).toBe('https://relay.consented.example');
    expect(again.querySelector<HTMLInputElement>('[data-testid="join-confirm-bring"]')!.checked).toBe(false);
    await proceed(again);
    joinedWith(false);
  });

  it('asks, and is off, for the relay chosen under Advanced for sign-in', async () => {
    const other = await createLibrary({});
    const db = new TallyxDeviceDb(other.libraryId);
    await writeChosenRelayUrl(db, 'https://relay.chosen.example');
    db.close();

    const host = await ready(await encodePairing({ key: freshKey(), relayUrl: 'https://relay.chosen.example' }));
    expect(beginJoin).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('[data-testid="join-confirm-bring"]')!.checked).toBe(false);
  });

  it('asks before bringing tasks into a library already here through another relay, though nothing changes', async () => {
    const key = freshKey();
    const held = await createLibrary({ mailboxId: (await deriveKeys(key)).mailboxId });
    const db = new TallyxDeviceDb(held.libraryId);
    await writeRelayUrl(db, 'https://relay.held.example');
    db.close();

    const host = await ready(await encodePairing({ key, relayUrl: 'https://relay.held.example' }));
    expect(beginJoin).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('[data-testid="join-confirm-bring"]')!.checked).toBe(false);
    await proceed(host);
    joinedWith(false);
  });

  it('shows the confirmation also for the open library when the code would change nothing', async () => {
    const key = freshKey();
    const held = await createLibrary({ mailboxId: (await deriveKeys(key)).mailboxId });
    const db = new TallyxDeviceDb(held.libraryId);
    await writeRelayUrl(db, 'https://relay.held.example');
    db.close();
    await writeDeviceMeta('activeLibraryId', held.libraryId);

    const { checkJoinCode } = await import('@/components/settings/relay/libraryActions');
    const checked = await checkJoinCode(await encodePairing({ key, relayUrl: 'https://relay.held.example' }), OWN);
    expect(checked.confirm).toEqual({ relayUrl: 'https://relay.held.example' });
    expect(checked.foreign).toBe(true);
  });
});

describe('a host-only web copy, with the Host address left empty', () => {
  it('does not offer a join it cannot finish when the host in the code does not answer the page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const { JoinLibrary } = await import('@/components/settings/relay/JoinLibrary');
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => { root.render(createElement(JoinLibrary, { ownRelayUrl: undefined, hostField: true, onJoined: vi.fn() })); });
    await enterCode(host, await encodePairing({ key, lan: 'studio.local:8765' }));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('This web page cannot reach studio.local:8765');
    expect(host.querySelector('[data-testid="join-confirm-relay"]')).toBeNull();
    expect(beginJoin).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});
