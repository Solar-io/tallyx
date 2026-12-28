/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Tallyx service worker (OFFLINE_FIRST_WEB_PLAN Phase 5). Built by @serwist/next into
 * public/sw.js; do not edit the generated file.
 *
 *  - The build's hashed `_next/static` files and the shell pages are precached together as one
 *    versioned set, so a cached page can only ever pair with chunks from its own build.
 *  - Navigations are network-first. When the network fails (or the server answers 5xx) the
 *    page's precached shell is served, so the app opens offline.
 *  - /api/*, sign-in and auth callbacks are never answered by the worker: no data is ever
 *    cached or served without the server (and a session) behind it.
 *  - A new build waits (no skipWaiting under an open tab); the page says so, and activates it on Reload or its next load.
 *  - Push and notification-click handlers are the ones that lived in the old public/sw.js.
 */
import { Serwist } from 'serwist';
import { isNeverCached, shellFallbackCandidates } from '@/lib/offline/shell';

// Serwist's build step looks for the literal `self.__SW_MANIFEST` below and injects the list.
declare const self: any;
const sw = self;

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: false, // a message of type SKIP_WAITING from the page activates a waiting worker
  clientsClaim: true,
  navigationPreload: false,
  disableDevLogs: true,
});

sw.addEventListener('install', serwist.handleInstall);
sw.addEventListener('activate', serwist.handleActivate);

const NAVIGATION_TIMEOUT_MS = 4000;

/** The app's base path is the worker's scope (the static build can be hosted under one); '' at the root. */
function appBasePath(): string {
  try {
    return new URL(sw.registration.scope).pathname.replace(/\/$/, '');
  } catch {
    return '';
  }
}

async function networkFirstNavigation(request: Request, pathname: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  try {
    const res = await fetch(request, { signal: controller.signal });
    if (res.status < 500) return res;
  } catch {
    // offline, timed out or refused: fall through to the shell
  } finally {
    clearTimeout(timer);
  }
  const basePath = appBasePath();
  for (const key of shellFallbackCandidates(pathname, basePath)) {
    const shell = await serwist.matchPrecache(key);
    if (shell) return shell;
  }
  return Response.error();
}

sw.addEventListener('fetch', (event: any) => {
  const request: Request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;
  if (isNeverCached(url.pathname)) return; // straight to the network, never cached

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request, url.pathname));
    return;
  }
  const response = serwist.handleRequest({ request, event });
  if (response) event.respondWith(response);
});

sw.addEventListener('push', (event: any) => {
  if (!event.data) return;

  const data = event.data.json();

  const options = {
    body: data.body,
    icon: '/icon-192.png',
    badge: '/badge-72.png',
    tag: data.tag || 'tallyx-notification',
    requireInteraction: true,
    data: {
      url: data.url || '/',
      taskId: data.taskId,
    },
    actions: [
      { action: 'view', title: 'View Task' },
      { action: 'complete', title: 'Complete' },
    ],
  };

  event.waitUntil(sw.registration.showNotification(data.title || 'Tallyx Reminder', options));
});

sw.addEventListener('notificationclick', (event: any) => {
  event.notification.close();

  const action = event.action;
  const data = event.notification.data;

  if (action === 'complete' && data.taskId) {
    // Complete task via API
    event.waitUntil(
      fetch(`/api/tasks/${encodeURIComponent(String(data.taskId))}/complete`, {
        method: 'POST',
        credentials: 'same-origin',
      }),
    );
  } else {
    // Open task: only ever a page on this origin.
    let target = '/';
    try {
      const u = new URL(data.url || '/', sw.location.origin);
      if (u.origin === sw.location.origin) target = u.pathname + u.search + u.hash;
    } catch { /* malformed: open the app root */ }
    event.waitUntil(sw.clients.openWindow(target));
  }
});
