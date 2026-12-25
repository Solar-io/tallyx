'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getActiveEngine, subscribeActiveEngine, type EngineStatus, type SyncEngine } from '@/lib/localdb/engine';
import { RelayDeviceEngine } from '@/lib/devsync/engine';
import { relayLine, type RelayLine } from './relayStatus';

export type SyncLabel = { text: string; tone: 'ok' | 'busy' | 'warn' | 'bad'; retry: boolean };

/** What the indicator says for an engine status: synced / N pending / offline, and the trouble states. */
export function syncLabel(s: EngineStatus): SyncLabel {
  const n = s.pending;
  const pending = n > 0 ? `${n} pending` : '';
  switch (s.state) {
    case 'offline':
      return { text: pending ? `Offline · ${pending}` : 'Offline', tone: 'warn', retry: false };
    case 'signed-out':
      return { text: pending ? `Sign in to sync · ${pending}` : 'Sign in to sync', tone: 'bad', retry: false };
    case 'wrong-account':
      return { text: pending ? `Wrong account · ${pending} held` : 'Wrong account', tone: 'bad', retry: true };
    case 'error':
      return { text: pending ? `Sync problem · ${pending}` : 'Sync problem', tone: 'bad', retry: true };
    case 'mismatch':
      return { text: 'Not syncing', tone: 'bad', retry: false };
    case 'syncing':
      return { text: n > 0 ? `Syncing · ${pending}` : 'Syncing', tone: 'busy', retry: false };
    default:
      return n > 0 ? { text: pending, tone: 'busy', retry: false } : { text: 'Synced', tone: 'ok', retry: false };
  }
}

const TONE: Record<SyncLabel['tone'], string> = {
  ok: 'bg-emerald-500',
  busy: 'bg-sky-500',
  warn: 'bg-amber-500',
  bad: 'bg-red-500',
};

const EMPTY: EngineStatus = { state: 'idle', failures: 0, pending: 0 };

export interface EngineView {
  engine: SyncEngine | null;
  /** A device library (plain or relay). */
  device: boolean;
  /** A device library that syncs by relay. */
  relay: boolean;
  status: EngineStatus;
}

export function useEngineStatus(): EngineView {
  const engine = useSyncExternalStore(subscribeActiveEngine, getActiveEngine, () => null);
  const subscribe = useMemo(() => (fn: () => void) => (engine ? engine.subscribe(fn) : () => {}), [engine]);
  const status = useSyncExternalStore(subscribe, () => (engine ? engine.status : EMPTY), () => EMPTY);
  return { engine, device: engine?.backend === 'device', relay: engine instanceof RelayDeviceEngine, status };
}

/**
 * The relay status line, live: a countdown while a retry is scheduled and a refreshed "synced
 * N min ago". The engine reports only the delay, so the due time is stamped when it arrives.
 */
export function useRelayLine(status: EngineStatus, active: boolean): RelayLine {
  const [now, setNow] = useState(() => Date.now());
  const delay = status.state === 'error' ? status.relay?.retryInMs : undefined;
  // Re-stamped for every failed attempt (`failures` changes even when the delay is capped).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const retryAt = useMemo(() => (delay === undefined ? undefined : Date.now() + delay), [delay, status.failures]);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), status.state === 'error' ? 1000 : 30_000);
    return () => clearInterval(t);
  }, [active, status.state, retryAt]);
  return relayLine(status, now, retryAt);
}

/** Small sync indicator for the sidebar footer. `compact` shows only the dot (collapsed sidebar). */
export function SyncStatus({ compact = false }: { compact?: boolean }) {
  const { engine, device, relay, status } = useEngineStatus();
  const line = useRelayLine(status, relay);
  if (!engine) return null; // signed out, or the local copy is not running
  // A device-only library has nothing to sync with; the account line below already says "On this device".
  if (device && !relay) return null;
  const label: SyncLabel = relay ? { text: line.short, tone: line.tone, retry: line.retry } : syncLabel(status);
  const full = relay ? line.text : label.text;
  const retry = () => {
    const e = getActiveEngine();
    if (e instanceof RelayDeviceEngine) void e.retry();
    else void e?.kick('manual');
  };
  return (
    <div
      data-testid="sync-status"
      data-sync-state={status.state}
      data-sync-pending={status.pending}
      data-sync-failures={status.failures}
      role="status"
      aria-live="polite"
      title={full}
      className="flex items-center gap-2 text-sidebar-foreground/85"
      style={{ fontFamily: 'var(--font-mono)', fontSize: '10px' }}
    >
      <span aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${TONE[label.tone]}`} />
      {!compact && <span className="truncate">{label.text}</span>}
      {!compact && label.retry && (
        <button type="button" onClick={retry} className="underline hover:text-sidebar-foreground">
          Retry
        </button>
      )}
    </div>
  );
}
