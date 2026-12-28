/**
 * The web build's side of a new version (src/sw.ts): notice the worker that waits, and reload into
 * it when that cannot lose typed text. A tab is only ever reloaded by the person, or right at its
 * start before anything was touched.
 */
export const CHECK_EVERY_MS = 30 * 60 * 1000;
/** Reload even if the new worker never reports that it took over. */
export const TAKEOVER_TIMEOUT_MS = 8000;
/**
 * How long after `load` a start adoption waits. Chromium can leave a worker waiting for minutes if it
 * is told to take over while the page it would take over is still loading through the old one.
 */
export const SETTLE_MS = 2000;
const RELOAD_GUARD_KEY = 'tallyx:sw-reload-at';
const TEXT_INPUTS = new Set(['text', 'email', 'url', 'tel', 'number', 'password', 'search']);

export interface WebUpdates {
  /** Reload into the new build. False, without reloading, if typed text would be lost and not `anyway`. */
  accept(anyway?: boolean): Promise<boolean>;
  /** Hide the offer until there is a different build to offer. */
  dismiss(): void;
  stop(): void;
}

export function startWebUpdates(
  scriptUrl: string,
  scope: string,
  /** `unsaved`: a reload was held back because of typed text. */
  show: (ready: boolean, unsaved?: boolean) => void,
): WebUpdates {
  const container = navigator.serviceWorker;
  let controlled = !!container.controller;
  let registration: ServiceWorkerRegistration | null = null;
  let offered: ServiceWorker | null = null;
  const dismissed = new WeakSet<ServiceWorker>();
  /** Why the next takeover should reload this tab, if at all. */
  let reloading: 'start' | 'asked' | 'anyway' | null = null;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  let settling: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let touched = false;
  const typedIn = new Set<Element>();

  const onTouch = () => { touched = true; };
  const onInput = (e: Event) => {
    touched = true;
    if (e.target instanceof Element) typedIn.add(e.target);
  };

  const isTextField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
    el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.type));
  /** Text in a field that does not keep its own draft (src/lib/noteDrafts.ts). */
  const holdsText = (el: Element) => el.isConnected && !el.hasAttribute('data-draft-kept') &&
    isTextField(el) && !el.readOnly && el.value.trim() !== '';
  const textFields = () => [...document.querySelectorAll('input, textarea')];
  const unsavedText = () => [...typedIn].some(holdsText);
  /** Whether a reload nobody asked for could interrupt: text typed before we listened raises no event. */
  const inUse = () => {
    const active = document.activeElement;
    const editing = !!active && (isTextField(active) || active.closest('[contenteditable]:not([contenteditable="false"])') !== null);
    return touched || editing || textFields().some(holdsText);
  };

  const offer = (worker: ServiceWorker | null, unsaved = false) => {
    if (stopped || !worker || (!unsaved && dismissed.has(worker))) return;
    offered = worker;
    show(true, unsaved);
  };

  const reload = () => {
    clearTimeout(fallback);
    if (reloading === 'start') {
      // Never loop, and not if the person has begun to use the page meanwhile.
      try {
        if (inUse() || Date.now() - Number(sessionStorage.getItem(RELOAD_GUARD_KEY) ?? 0) < 10_000) {
          reloading = null;
          offer(container.controller);
          return;
        }
        sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
      } catch { /* sessionStorage unavailable: a start reload happens once per page anyway */ }
    } else if (reloading === 'asked' && unsavedText()) {
      reloading = null;
      offer(registration?.waiting ?? container.controller, true);
      return;
    }
    reloading = null;
    window.location.reload();
  };

  const onControllerChange = () => {
    if (!controlled) { controlled = true; return; } // first install: nothing stale to replace
    if (reloading) reload();
    else offer(container.controller); // another tab accepted it: this one still runs the old build
  };

  /** Take a worker an earlier visit left waiting, once the page has loaded, while there is nothing to lose. */
  const adopt = () => {
    settling = setTimeout(() => {
      const waiting = registration?.waiting;
      if (!waiting || inUse()) {
        reloading = null;
        offer(waiting ?? null);
        return;
      }
      waiting.postMessage({ type: 'SKIP_WAITING' });
      fallback = setTimeout(() => { reloading = null; offer(waiting); }, TAKEOVER_TIMEOUT_MS);
    }, SETTLE_MS);
  };

  /** Offer a worker once it is installed. A first install has no controller and is not an update. */
  const watch = (worker: ServiceWorker | null) => {
    if (!worker) return;
    const installed = () => {
      if (worker.state === 'installed' && container.controller) offer(worker);
    };
    worker.addEventListener('statechange', installed);
    installed();
  };

  const check = () => {
    if (!registration || reloading) return;
    if (registration.waiting && container.controller) offer(registration.waiting);
    if (navigator.onLine) void registration.update().catch(() => {});
  };
  const onVisible = () => { if (document.visibilityState === 'visible') check(); };

  // Already filled in before we listened: Reload has to ask about these too.
  for (const el of textFields()) if (holdsText(el)) typedIn.add(el);
  for (const type of ['keydown', 'pointerdown', 'paste', 'drop']) window.addEventListener(type, onTouch, true);
  window.addEventListener('input', onInput, true);
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', onVisible);
  container.addEventListener('controllerchange', onControllerChange);
  const timer = setInterval(check, CHECK_EVERY_MS);

  void container
    .register(scriptUrl, { scope, updateViaCache: 'none' })
    .then((reg) => {
      if (stopped) return;
      registration = reg;
      reg.addEventListener('updatefound', () => watch(reg.installing));
      if (reg.waiting && container.controller) {
        // Left waiting by an earlier visit.
        reloading = 'start';
        if (document.readyState === 'complete') adopt();
        else window.addEventListener('load', adopt, { once: true });
      } else {
        watch(reg.installing);
        if (navigator.onLine) void reg.update().catch(() => {});
      }
    })
    .catch((error) => console.warn('[sw] registration failed:', error));

  return {
    async accept(anyway = false) {
      // Leaving the field saves it; give that a turn to start.
      (document.activeElement as HTMLElement | null)?.blur?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!anyway && unsavedText()) return false;
      clearTimeout(settling);
      clearTimeout(fallback);
      reloading = anyway ? 'anyway' : 'asked';
      const waiting = registration?.waiting;
      if (!waiting) reload();
      else {
        waiting.postMessage({ type: 'SKIP_WAITING' });
        fallback = setTimeout(reload, TAKEOVER_TIMEOUT_MS);
      }
      return true;
    },
    dismiss() {
      if (offered) dismissed.add(offered);
      show(false);
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      clearTimeout(fallback);
      clearTimeout(settling);
      window.removeEventListener('load', adopt);
      for (const type of ['keydown', 'pointerdown', 'paste', 'drop']) window.removeEventListener(type, onTouch, true);
      window.removeEventListener('input', onInput, true);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', onVisible);
      container.removeEventListener('controllerchange', onControllerChange);
    },
  };
}
