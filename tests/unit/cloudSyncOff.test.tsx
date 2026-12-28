/**
 * @vitest-environment jsdom
 *
 * A web copy rebuilt without cloud sync, in a browser that was using it: the app says cloud sync is
 * off (not "Offline"). Real config reading, real Dexie on fake-indexeddb, the real engine.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, createElement, Fragment } from 'react';
import { createRoot } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_TALLYX_TARGET = 'static';
  process.env.NEXT_PUBLIC_TALLYX_BASE_PATH = '';
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

import { ConfigProvider } from '@/lib/config/ConfigProvider';
import { cloudSyncOff, EMPTY_CONFIG, parseConfig, setLoadedConfig } from '@/lib/config/tallyxConfig';
import { WhereTasksLive } from '@/components/settings/WhereTasksLive';
import { SyncStatus } from '@/components/sync/SyncStatus';
import { ProblemNotice } from '@/components/sync/ProblemNotice';
import { relayLine } from '@/components/sync/relayStatus';
import { syncProblem } from '@/components/sync/syncProblem';
import { RelayDeviceEngine } from '@/lib/devsync/engine';
import { generateLibraryKey, type FetchLike } from '@/lib/devsync/core';
import { writeRelayUrl } from '@/lib/devsync/store';
import { createPairingCode } from '@/lib/devsync/pairing';
import { setActiveEngine, type EngineStatus } from '@/lib/localdb/engine';
import { createLibrary, setActiveLibrary, updateLibrary } from '@/lib/localdb/device/meta';
import { SyncDevice } from '../helpers/devsyncDevice';

const CLOUD = 'https://relay.tallyx.io';
const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);
const st = (s: Partial<EngineStatus>): EngineStatus => ({ state: 'idle', failures: 0, pending: 0, relay: { maxFailures: 10 }, ...s });

describe('which configs turn cloud sync off', () => {
  const off = (raw: unknown) => cloudSyncOff(parseConfig(raw, { defaultRelay: CLOUD }));
  it('a file that says so, or leaves it out of its modes; not the default and not an unreadable file', () => {
    expect(off({ relay: false, lan: { enabled: true } })).toBe(true);
    expect(off({ modes: ['device', 'lan'] })).toBe(true);
    expect(off({})).toBe(false);
    expect(off({ lan: { enabled: true } })).toBe(false);
    expect(cloudSyncOff(EMPTY_CONFIG)).toBe(false);
  });
});

describe('the words', () => {
  const failing = st({ state: 'error', failures: 1, pending: 2, relay: { maxFailures: 10, retryInMs: 8000 } });

  it('cloud sync off: says so, with the pending count and where to go next', () => {
    const s = st({ state: 'stopped', pending: 2, lanOnly: true, cloudOff: true });
    expect(relayLine(s, NOW)).toMatchObject({
      tag: 'Cloud off', tone: 'bad', retry: false, short: 'Cloud sync off · 2 pending',
      text: 'Cloud sync is turned off in this copy. Your tasks are safe on this device.',
    });
    expect(syncProblem(s, relayLine(s, NOW))).toEqual({
      text: 'Cloud sync is turned off in this copy. Your tasks are safe on this device. To sync with your Mac, see Settings > Where your tasks live.',
      retry: false,
    });
  });

  it('genuine offline, with cloud sync on, still says Offline', () => {
    expect(relayLine(failing, NOW, NOW + 8000).text).toBe('Offline, retrying in 8 s (attempt 2 of 10)');
    expect(relayLine(st({ state: 'offline' }), NOW).tag).toBe('Offline');
  });
});

describe('a browser that was syncing through the cloud', () => {
  const roots: Array<ReturnType<typeof createRoot>> = [];
  let engine: RelayDeviceEngine | null = null;
  let device: SyncDevice | null = null;
  afterEach(() => {
    for (const r of roots.splice(0)) act(() => r.unmount());
    engine?.stop();
    device?.close();
    setActiveEngine(null);
    setLoadedConfig(EMPTY_CONFIG);
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  // What the engine sent to the sync service. It never answers: with cloud sync on, that is being offline.
  const sent = vi.fn(async () => { throw new TypeError('Failed to fetch'); });

  async function open(config: unknown) {
    sent.mockClear();
    setLoadedConfig(parseConfig(config, { defaultRelay: CLOUD }));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => config })));
    const lib = await createLibrary({ name: 'My tasks' });
    await updateLibrary(lib.libraryId, { mailboxId: 'box' });
    await setActiveLibrary(lib.libraryId);
    device = await SyncDevice.create(CLOUD, { key: generateLibraryKey(), libraryId: lib.libraryId });
    await writeRelayUrl(device.db, CLOUD);
    engine = new RelayDeviceEngine(device.store, () => {}, { relayUrl: undefined, fetch: sent as unknown as FetchLike });
    setActiveEngine(engine);
    engine.start();
    await vi.waitFor(() => expect(engine!.status.cloudOff || engine!.status.failures > 0).toBe(true), { timeout: 8000 });

    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(createElement(ConfigProvider, null, createElement(Fragment, null,
        createElement(SyncStatus), createElement(ProblemNotice), createElement(WhereTasksLive))));
    });
    // The account and the config are read from IndexedDB and the config file.
    for (let i = 0; i < 50 && !host.querySelector('[data-testid="relay-status-text"]'); i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    }
    const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
    return { text, host };
  }

  it('the join form there offers only the host of a code that also names the cloud service', async () => {
    const { text, host } = await open({ relay: false, lan: { enabled: true } });
    const code = await createPairingCode(generateLibraryKey(), CLOUD, 'http://192.168.1.20:8765');
    vi.stubGlobal('isSecureContext', true); // jsdom leaves it out; the form asks for an https page
    const press = async (label: string) => {
      const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === label)!;
      await act(async () => { b.click(); });
    };
    await press('Enter a code');
    const ta = host.querySelector<HTMLTextAreaElement>('#join-code')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, code);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Join');
    for (let i = 0; i < 50 && !text('join-confirm-relay'); i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    expect(text('join-confirm-lan')).toBe('192.168.1.20:8765');
    expect(text('join-confirm-host')).toBe('');
  });

  it('in a host-only copy: the indicator, the notice and the settings page say cloud sync is off', async () => {
    const { text } = await open({ relay: false, lan: { enabled: true } });
    expect(text('sync-status')).toBe('Cloud sync off');
    expect(text('problem-notice')).toContain('Cloud sync is turned off in this copy.');
    expect(text('relay-status-text')).toBe('Cloud sync is turned off in this copy. Your tasks are safe on this device.');
    expect(text('library-summary')).toContain('Kept on this device');
    expect(text('cloud-off-help')).toBe(
      'To sync with your Mac instead: under “I already use Tallyx” below, enter the code from your Mac and tick “Bring the tasks on this device too”. Anything you added separately on both will appear twice.',
    );
    expect(text('join-library')).toContain('I already use Tallyx');
    expect(sent).not.toHaveBeenCalled();
  });

  it('in a copy that still has cloud sync, the same failure says Offline', async () => {
    const { text } = await open({});
    expect(text('sync-status')).toMatch(/^Offline · retry/);
    expect(text('relay-status-text')).toMatch(/^Offline, retrying/);
    expect(text('cloud-off-help')).toBe('');
  });
});
