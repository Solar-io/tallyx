/**
 * @vitest-environment jsdom
 *
 * The browser build's "new version" bar, against a stand-in for the service worker API.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { ServiceWorkerRegistrar } from '@/components/providers/ServiceWorkerRegistrar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class Worker extends EventTarget {
  posted: unknown[] = [];
  constructor(public state = 'installed') { super(); }
  postMessage(message: unknown) { this.posted.push(message); }
}
class Registration extends EventTarget {
  waiting: Worker | null = null;
  installing: Worker | null = null;
  update = vi.fn(async () => {});
}
class Container extends EventTarget {
  controller: Worker | null = new Worker('activated');
  registration = new Registration();
  register = vi.fn(async () => this.registration);
}

let sw: Container;
let root: Root;
let reload: ReturnType<typeof vi.fn>;

const skip = [{ type: 'SKIP_WAITING' }];
const bar = () => document.querySelector('[data-testid="web-update-notice"]');
const button = (name: string) => [...bar()!.querySelectorAll('button')].find((b) => b.textContent === name)!;
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = async (name: string) => { await act(async () => { button(name).click(); }); await tick(); };

async function mount() {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(createElement(ServiceWorkerRegistrar)); });
  await tick();
}
/** A deploy, found by this tab: a worker installs and waits. */
async function deploy() {
  const worker = new Worker('installing');
  await act(async () => {
    sw.registration.installing = worker;
    sw.registration.dispatchEvent(new Event('updatefound'));
    worker.state = 'installed';
    sw.registration.installing = null;
    sw.registration.waiting = worker;
    worker.dispatchEvent(new Event('statechange'));
  });
  return worker;
}
/** The waiting worker takes over (asked by this tab or another). */
const takeOver = () => act(async () => {
  sw.controller = sw.registration.waiting ?? new Worker('activated');
  sw.registration.waiting = null;
  sw.dispatchEvent(new Event('controllerchange'));
});
function typeInto(el: HTMLInputElement, text: string) {
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const field = () => document.body.appendChild(document.createElement('input'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NODE_ENV', 'production');
  sw = new Container();
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: sw });
  reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  sessionStorage.clear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('a new version while the tab is open', () => {
  it('offers Reload, and one click activates the new build and reloads once', async () => {
    await mount();
    expect(bar()).toBeNull();
    const worker = await deploy();
    expect(bar()?.textContent).toContain('A new version of Tallyx is ready');
    expect(reload).not.toHaveBeenCalled();
    expect(worker.posted).toEqual([]);

    await click('Reload');
    expect(worker.posted).toEqual(skip);
    await takeOver();
    expect(reload).toHaveBeenCalledTimes(1);
    await tick(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads anyway if the takeover is never reported', async () => {
    await mount();
    await deploy();
    await click('Reload');
    await tick(8000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('looks for one every 30 minutes, when shown again and when back online', async () => {
    await mount();
    sw.registration.update.mockClear();
    await tick(30 * 60_000);
    expect(sw.registration.update).toHaveBeenCalledTimes(1);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(sw.registration.update).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(sw.registration.update).toHaveBeenCalledTimes(3);
  });

  it('says nothing on a first install', async () => {
    sw.controller = null;
    await mount();
    await deploy();
    await takeOver();
    expect(bar()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    // The next build in the same tab is an update.
    await deploy();
    expect(bar()).not.toBeNull();
  });

  it('stays away after Later until there is another build', async () => {
    await mount();
    await deploy();
    await click('Later');
    expect(bar()).toBeNull();
    await tick(30 * 60_000);
    expect(bar()).toBeNull();
    await deploy();
    expect(bar()).not.toBeNull();
  });

  it('never reloads by itself when another tab accepts, and then reloads on one click', async () => {
    await mount();
    await deploy();
    typeInto(field(), 'half a thought');
    await takeOver();
    expect(reload).not.toHaveBeenCalled();
    expect(document.querySelector('input')!.value).toBe('half a thought');
    document.querySelector('input')!.remove();
    await click('Reload');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('typed text', () => {
  it('holds Reload back for a field that keeps no draft, until asked a second time', async () => {
    await mount();
    const worker = await deploy();
    typeInto(field(), 'a new list name');
    await click('Reload');
    expect(worker.posted).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    expect(bar()!.textContent).toContain('not saved yet');

    await click('Reload anyway');
    await takeOver();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads on one click when the field keeps a draft, after leaving it so it saves', async () => {
    await mount();
    await deploy();
    const title = field();
    title.setAttribute('data-draft-kept', '');
    const saved = vi.fn();
    title.addEventListener('blur', saved);
    title.focus();
    typeInto(title, 'new title');
    await click('Reload');
    expect(saved).toHaveBeenCalled();
    await takeOver();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps a press on the bar from reaching an open dialog', async () => {
    await mount();
    await deploy();
    const outside = vi.fn();
    document.addEventListener('pointerdown', outside);
    button('Reload').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.removeEventListener('pointerdown', outside);
    expect(outside).not.toHaveBeenCalled();
  });
});

describe('a worker already waiting at load', () => {
  let worker: Worker;
  beforeEach(() => {
    worker = new Worker();
    sw.registration.waiting = worker;
  });

  it('is taken on an untouched page once it has settled, with one reload', async () => {
    await mount();
    expect(worker.posted).toEqual([]);
    await tick(2000);
    expect(worker.posted).toEqual(skip);
    await takeOver();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is offered instead once the person has started typing', async () => {
    await mount();
    typeInto(field(), 'x');
    await tick(2000);
    expect(worker.posted).toEqual([]);
    expect(bar()).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it('is offered when a field was filled before anything listened, and Reload asks first', async () => {
    field().value = 'typed while loading';
    await mount();
    await tick(2000);
    expect(worker.posted).toEqual([]);
    await click('Reload');
    expect(reload).not.toHaveBeenCalled();
    expect(bar()!.textContent).toContain('not saved yet');
  });

  it('is offered while the cursor is in a field', async () => {
    field().focus();
    await mount();
    await tick(2000);
    expect(worker.posted).toEqual([]);
    expect(bar()).not.toBeNull();
  });

  it('does not reload if a field is filled, without an event, before the takeover', async () => {
    await mount();
    await tick(2000);
    field().value = 'restored by the browser';
    await takeOver();
    expect(reload).not.toHaveBeenCalled();
    expect(bar()).not.toBeNull();
  });

  it('is offered if the browser never lets it take over', async () => {
    await mount();
    await tick(2000);
    expect(bar()).toBeNull();
    await tick(8000);
    expect(bar()).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
    await click('Reload');
    await takeOver();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is offered if typing starts before the takeover', async () => {
    await mount();
    await tick(2000);
    typeInto(field(), 'x');
    await takeOver();
    expect(reload).not.toHaveBeenCalled();
    expect(bar()).not.toBeNull();
  });
});
