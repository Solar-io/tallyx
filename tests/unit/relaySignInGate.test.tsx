/**
 * @vitest-environment jsdom
 *
 * The sign-in email and code go only to the app's own relay, or one the person chose under Advanced.
 * A relay that a joined code set gets neither without a confirmation that names it.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { generateLibraryKey } from '@/lib/devsync/core';
import { createLibrary } from '@/lib/localdb/device/meta';
import { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { turnOnAgain } from '@/lib/devsync/relay';
import { chooseRelayForSignIn, readGateToken, signInTarget } from '@/lib/devsync/gate';
import { freshPersisted, stateRowOf, writeLibraryKey, writeRelayUrl } from '@/lib/devsync/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const engine = { status: { relay: { signInNeeded: true } }, relay: true };
vi.mock('@/components/sync/SyncStatus', () => ({ useEngineStatus: () => engine }));

const OWN = 'https://relay.mine.example';
const OTHER = 'https://relay.other.example';
let root: Root | undefined;
let asked: string[] = [];

beforeEach(() => {
  asked = [];
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    asked.push(String(url));
    return new Response(JSON.stringify({ ok: true, token: 'tok' }), { status: 200 });
  }));
  document.body.innerHTML = '';
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  vi.unstubAllGlobals();
});

async function library(relayUrl: string): Promise<string> {
  const lib = await createLibrary({});
  const db = new TallyxDeviceDb(lib.libraryId);
  try {
    await writeLibraryKey(db, generateLibraryKey());
    await db.ds.put({ key: 'state', value: stateRowOf(freshPersisted('d'.repeat(32)), 1) });
    await writeRelayUrl(db, relayUrl);
  } finally { db.close(); }
  return lib.libraryId;
}

async function mount(libraryId: string) {
  const { RelayOption } = await import('@/components/settings/relay/RelayOption');
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(RelayOption, { configRelayUrl: OWN, libraryId, libraryName: 'My tasks', relayOn: true, deviceMode: true }));
  });
  await until(() => host.querySelector('[data-testid="sign-in"], [data-testid="sign-in-blocked"]'));
  return host;
}

async function until(done: () => unknown) {
  for (let i = 0; i < 100 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

async function sendEmail(host: HTMLElement) {
  const input = host.querySelector<HTMLInputElement>('#sign-in-email')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'me@example.test');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button('Email me a code')!.click(); });
  await until(() => asked.length > 0);
}

describe('where the sign-in email goes', () => {
  it("asks for it at once for this app's own relay", async () => {
    const host = await mount(await library(OWN));
    expect(host.querySelector('[data-testid="sign-in-address"]')).toBeNull();
    await sendEmail(host);
    expect(asked).toEqual([`${OWN}/pin-login.php`]);
  });

  it('offers no email field for a relay a code set, until it is confirmed by name under Advanced', async () => {
    const libraryId = await library(OTHER);
    const host = await mount(libraryId);
    expect(host.querySelector('[data-testid="sign-in-blocked"]')?.textContent).toContain(OTHER);
    expect(host.querySelector('#sign-in-email')).toBeNull();

    await act(async () => { button('Sign in to relay.other.example')!.click(); });
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(OTHER);
    await act(async () => { button('Cancel')!.click(); });
    expect(host.querySelector('#sign-in-email')).toBeNull();

    await act(async () => { button('Sign in to relay.other.example')!.click(); });
    await act(async () => { button('Use this address')!.click(); });
    await until(() => host.querySelector('#sign-in-email'));
    expect(host.querySelector('[data-testid="sign-in-address"]')?.textContent).toBe(`Your email is sent to ${OTHER}`);
    expect(asked).toEqual([]);
    await sendEmail(host);
    expect(asked).toEqual([`${OTHER}/pin-login.php`]);
  });

  it('refuses to choose an address other than the one shown', async () => {
    const db = new TallyxDeviceDb(await library(OTHER));
    await expect(chooseRelayForSignIn(db, OWN, 'https://relay.third.example')).rejects.toThrow(/changed/);
    expect((await signInTarget(db, OWN))?.allowed).toBe(false);
    db.close();
  });

  it('keeps the choice when sync is turned on again', async () => {
    const db = new TallyxDeviceDb(await library(OTHER));
    await chooseRelayForSignIn(db, OWN, OTHER);
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => new Response(
      JSON.stringify(String(url).endsWith('/v1/info') ? { v: 1, requireGate: false } : {}), { status: 200 },
    )));
    await turnOnAgain(db, { relayUrl: OWN });
    expect(await readGateToken(db, OTHER)).toBeUndefined();
    expect(await signInTarget(db, OWN)).toEqual({ url: OTHER, own: false, allowed: true });
    db.close();
  });
});
