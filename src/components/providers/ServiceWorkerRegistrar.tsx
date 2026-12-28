'use client';

import { useEffect } from 'react';

import { WebUpdateNotice } from '@/components/providers/WebUpdateNotice';
import { startDesktop } from '@/lib/desktop/runtime';
import { RestoreOffer } from '@/lib/desktop/RestoreOffer';

/**
 * Starts what runs beside the app on every boot. In the browser that is the app-shell service
 * worker (WebUpdateNotice; it used to register only when push was enabled).
 *
 * Update flow: /sw.js is served `no-cache`. A new build installs in the background and WAITS (it
 * never takes over a tab that may hold unsaved state). An open tab looks for one every half hour
 * and when it is shown or comes back online, and offers Reload. A fresh, untouched load takes a
 * worker that was already waiting and reloads once by itself.
 */
export function ServiceWorkerRegistrar() {
  // The desktop app has no service worker (its files are already local) and starts its own parts.
  useEffect(() => startDesktop(), []);

  return (
    <>
      <WebUpdateNotice />
      <RestoreOffer />
    </>
  );
}
