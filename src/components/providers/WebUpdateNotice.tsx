'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { BASE_PATH } from '@/lib/config/target';
import { isDesktop } from '@/lib/desktop/bridge';
import { startWebUpdates, type WebUpdates } from '@/lib/pwa/webUpdates';

/**
 * Web build only: registers the app-shell service worker on every boot and says when a newer build
 * is ready. The desktop app has no service worker and has its own notice (lib/desktop/UpdateNotice).
 */
export function WebUpdateNotice() {
  const [state, setState] = useState<'ready' | 'unsaved' | null>(null);
  const updates = useRef<WebUpdates | null>(null);
  const card = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isDesktop()) return;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV !== 'production') return;

    const started = startWebUpdates(`${BASE_PATH}/sw.js`, `${BASE_PATH}/`, (ready, unsaved) =>
      setState(ready ? (unsaved ? 'unsaved' : 'ready') : null));
    updates.current = started;
    return () => started.stop();
  }, []);

  // An open dialog closes on a press outside it, dropping what was typed there before Reload could look.
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const keep = (e: Event) => e.stopPropagation();
    el.addEventListener('pointerdown', keep);
    return () => el.removeEventListener('pointerdown', keep);
  }, [state]);

  if (!state) return null;

  return (
    <div
      ref={card}
      role="status"
      data-testid="web-update-notice"
      // pointer-events-auto: an open dialog switches them off for the rest of the page.
      className="pointer-events-auto fixed bottom-4 left-4 z-[100] w-80 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg"
    >
      <p className="text-sm font-medium">A new version of Tallyx is ready</p>
      {state === 'unsaved' && (
        <p className="mt-1 text-muted-foreground" style={{ fontSize: '12px' }}>
          Something you typed is not saved yet. Save or copy it first, or it will be lost.
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          onClick={() => void updates.current?.accept(state === 'unsaved').then((done) => {
            if (!done) setState('unsaved');
          })}
        >
          {state === 'unsaved' ? 'Reload anyway' : 'Reload'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => updates.current?.dismiss()}>
          Later
        </Button>
      </div>
    </div>
  );
}
