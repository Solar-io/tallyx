'use client';

import { useEffect } from 'react';

import { BASE_PATH } from '@/lib/config/target';
import { isDesktop } from '@/lib/desktop/bridge';
import { startDesktop } from '@/lib/desktop/runtime';
import { RestoreOffer } from '@/lib/desktop/RestoreOffer';

const RELOAD_GUARD_KEY = 'tallyx:sw-reload-at';

/**
 * Registers the app-shell service worker on every boot (it used to register only when push was
 * enabled), and adopts a newer build on the next load.
 *
 * Update flow: /sw.js is served `no-cache`, so every online load re-checks it. A new build
 * installs in the background and WAITS (it never takes over a tab that may hold unsaved state).
 * On the next load this finds the waiting worker, activates it, and reloads once so the page
 * and the worker's precache are the same build. Queued edits survive the reload in IndexedDB.
 */
export function ServiceWorkerRegistrar() {
  // The desktop app has no service worker (its files are already local) and starts its own parts.
  useEffect(() => startDesktop(), []);

  useEffect(() => {
    if (isDesktop()) return;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV !== 'production') return;

    const hadController = !!navigator.serviceWorker.controller;
    const onControllerChange = () => {
      if (!hadController) return; // first install: nothing stale to replace
      try {
        const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) ?? 0);
        if (Date.now() - last < 10_000) return; // never loop
        sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
      } catch { /* sessionStorage unavailable: still reload once per event */ }
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    void navigator.serviceWorker
      .register(`${BASE_PATH}/sw.js`, { scope: `${BASE_PATH}/`, updateViaCache: 'none' })
      .then((reg) => {
        if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        if (navigator.onLine) void reg.update().catch(() => {});
      })
      .catch((error) => console.warn('[sw] registration failed:', error));

    return () => navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
  }, []);

  return <RestoreOffer />;
}
