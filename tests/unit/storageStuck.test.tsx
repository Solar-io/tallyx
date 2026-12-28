/**
 * @vitest-environment jsdom
 *
 * The real AuthGate + useAccount when browser storage hangs, is slow, or fails.
 */
import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, Component, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
let answer: () => Promise<{ libraryId: string; createdAt: string }>;
vi.mock('@/lib/localdb/device/meta', async (original) => ({
  ...(await original<typeof import('@/lib/localdb/device/meta')>()),
  getOrCreateActiveLibrary: () => answer(),
  listLibraries: () => libraries(),
}));
let libraries: () => Promise<never[]>;
vi.mock('@/lib/report/settings', () => ({ reportSettings: () => ({ endpoint: 'https://r.example', publicKey: 'k', keyId: 1, signingKey: 's' }) }));
vi.mock('@/lib/report/report', async (original) => ({
  ...(await original<typeof import('@/lib/report/report')>()),
  sendReport: async () => ({ ok: true, message: 'Sent. Your report ID is tallyx-7.' }),
}));
const toasted = vi.fn();
vi.mock('sonner', () => ({ toast: { success: (m: string) => toasted(m), info: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { AuthGate } from '@/components/session/AuthGate';
import { LocalSyncProvider } from '@/components/providers/LocalSyncProvider';
import { setActiveEngine, type SyncEngine } from '@/lib/localdb/engine';
import { readLog } from '@/lib/log/appLog';

const LIB = { libraryId: 'L1', createdAt: '2026-01-01T00:00:00.000Z' };
let root: Root | null = null;
let host: HTMLElement;

async function mount() {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(createElement(AuthGate, null, createElement('p', null, 'APP'))); });
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const stuck = () => host.querySelector('[data-testid="storage-stuck"]');
const buttons = () => [...host.querySelectorAll('button')].map((b) => b.textContent);

const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!;
const click = (el: HTMLElement) => act(async () => { el.click(); });
const notes = () => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes(), text);
    notes()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
/** A slow load whose screen is up with the report form open and typed in; returns "storage answers". */
async function typingWhileSlow() {
  let finish!: () => void;
  answer = () => new Promise((resolve) => { finish = () => resolve(LIB); });
  await mount();
  await wait(10_000);
  await click(button('Report a problem'));
  await type('it hangs on my laptop');
  return () => act(async () => { finish(); setActiveEngine({ backend: 'device' } as unknown as SyncEngine); });
}

beforeEach(() => {
  toasted.mockReset();
  libraries = () => new Promise(() => {});
  vi.useFakeTimers();
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear(), key: () => null, length: 0,
  });
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  document.body.innerHTML = '';
  setActiveEngine(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('AuthGate when browser storage does not answer', () => {
  it('says so after 10 seconds, with a way out and no way to erase anything', async () => {
    answer = () => new Promise(() => {});
    await mount();
    await wait(9_999);
    expect(host.textContent).toBe('Loading Tallyx...');
    await wait(1);
    expect(stuck()?.textContent).toContain('This browser’s storage is not answering');
    expect(stuck()?.textContent).toContain('Quit the browser completely');
    expect(stuck()?.textContent).toContain('disk space');
    expect(stuck()?.textContent).toContain('another browser');
    expect(buttons()).toEqual(['Reload', 'Report a problem', 'Save log']);
    expect(readLog().map((e) => [e.event, e.name])).toEqual([['storage-silent', undefined]]);
  });

  it('a slow but working load shows the screen, then gets in with no click', async () => {
    let finish!: () => void;
    answer = () => new Promise((resolve) => { finish = () => resolve(LIB); });
    await mount();
    await wait(30_000);
    expect(stuck()).not.toBeNull();
    await act(async () => { finish(); setActiveEngine({ backend: 'device' } as unknown as SyncEngine); });
    expect(host.textContent).toBe('APP');
  });

  it('a load that answers within the wait never shows the screen', async () => {
    answer = () => new Promise((resolve) => { setTimeout(() => resolve(LIB), 8_000); });
    await mount();
    await wait(8_000);
    await act(async () => { setActiveEngine({ backend: 'device' } as unknown as SyncEngine); });
    await wait(5_000);
    expect(host.textContent).toBe('APP');
    expect(readLog()).toEqual([]);
  });

  it('a storage error shows the screen at once and logs the class only', async () => {
    answer = () => Promise.reject(new DOMException('secret words', 'QuotaExceededError'));
    await mount();
    await wait(0);
    expect(stuck()?.textContent).toContain('This browser’s storage is not answering');
    expect(host.textContent).not.toContain('secret words');
    expect(readLog().map((e) => [e.event, e.name])).toEqual([['open-failed', 'QuotaExceededError']]);
    expect(JSON.stringify(readLog())).not.toContain('secret words');
  });
});

describe('a report being written when storage answers', () => {
  it('keeps the form and its text, and opens the app once the form is closed', async () => {
    const storageAnswers = await typingWhileSlow();
    await storageAnswers();
    await wait(30_000);
    expect(host.textContent).not.toContain('APP');
    expect(notes()?.value).toBe('it hangs on my laptop');
    await click(document.querySelector<HTMLElement>('[role="dialog"] button.absolute')!);
    expect(host.textContent).toBe('APP');
  });

  it('opens the app once the report is sent, keeping the report ID on screen', async () => {
    const storageAnswers = await typingWhileSlow();
    await storageAnswers();
    expect(host.textContent).not.toContain('APP');
    await click(button('Send'));
    expect(host.textContent).toBe('APP');
    expect(toasted).toHaveBeenCalledWith('Sent. Your report ID is tallyx-7.');
  });

  it('holds back the recovery screen too when the slow storage then fails', async () => {
    let fail!: () => void;
    libraries = () => new Promise((_, reject) => { fail = () => reject(new DOMException('x', 'UnknownError')); });
    answer = () => Promise.resolve(LIB);
    class Boundary extends Component<{ children: ReactNode }, { broke: boolean }> {
      state = { broke: false };
      static getDerivedStateFromError() { return { broke: true }; }
      render() { return this.state.broke ? createElement('p', null, 'RECOVERY') : this.props.children; }
    }
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(Boundary, null, createElement(QueryClientProvider, { client: new QueryClient() },
        createElement(LocalSyncProvider), createElement(AuthGate, null, createElement('p', null, 'APP')))));
    });
    await wait(10_000);
    await click(button('Report a problem'));
    await type('still here');
    await act(async () => { fail(); });
    expect(notes()?.value).toBe('still here');
    await click(document.querySelector<HTMLElement>('[role="dialog"] button.absolute')!);
    expect(host.textContent).toBe('RECOVERY');
  });
});
