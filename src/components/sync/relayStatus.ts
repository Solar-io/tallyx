import { libraryCapText } from '@/lib/devsync/libraryCap';
import type { EngineStatus } from '@/lib/localdb/engine';
import { SHARING_OFF } from '@/lib/devsync/hostWords';
import { isDesktop } from '@/lib/desktop/bridge';

/**
 * What a relay library says about its sync, in plain sentences (B2_DESIGN section 4, "Status
 * line"). Pure, so the sidebar, Settings and the tests read the same words.
 */

export type RelayTone = 'ok' | 'busy' | 'warn' | 'bad';

export interface RelayLine {
  /** Short uppercase outline tag. */
  tag: string;
  /** The full sentence (Settings). */
  text: string;
  /** The few words that fit the sidebar footer. */
  short: string;
  tone: RelayTone;
  /** Offer Retry (only once sync has stopped and a retry can help). */
  retry: boolean;
  /** This copy has turned cloud sync off under a library that used it. */
  cloudOff?: boolean;
}

const DEFAULT_MAX = 10;

/** "just now", "4 min ago", "2 h ago", else a date. */
export function syncedAgo(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString();
}

/** The devices that have not saved what is waiting, by name. */
function waitingFor(s: EngineStatus): string {
  const names = (s.relay?.devices ?? []).filter((d) => !d.self && d.pending > 0).map((d) => d.name ?? 'another device');
  return names.length ? names.join(' and ') : 'your other devices';
}

/**
 * The status of a relay library. `retryAt` is when the next attempt is due (the engine reports
 * only the delay, so the caller stamps it when the status arrives); `now` drives the countdown.
 */
export function relayLine(s: EngineStatus, now: number, retryAt?: number): RelayLine {
  if (s.cloudOff) return cloudOffLine(s);
  if (s.lanOnly) return lanOnlyLine(s, now, retryAt);
  const r = s.relay ?? {};
  const max = r.maxFailures ?? DEFAULT_MAX;
  const pending = s.pending > 0 ? ` · ${s.pending} pending` : '';

  if (r.mailboxGone) {
    return {
      tag: 'Gone', tone: 'bad', retry: false, short: 'Sync ended',
      text: 'The sync service no longer has this library. Your tasks are safe on this device.',
    };
  }
  if (r.signInNeeded) {
    return { tag: 'Sign in', tone: 'bad', retry: false, short: `Sign in to sync${pending}`, text: 'Sign in again with your email to keep syncing. Your tasks are safe on this device.' };
  }
  if (r.deviceLimit) {
    return { tag: 'Too many', tone: 'bad', retry: true, short: 'Too many devices', text: 'This library already has as many devices as it allows. Remove one you no longer use, then press Retry.' };
  }
  if (r.libraryCap) {
    return { tag: 'Limit', tone: 'bad', retry: true, short: 'Library limit', text: `${libraryCapText(r.libraryCap)} This library is not syncing. Your tasks are safe on this device.` };
  }
  if (r.relayFull) {
    // A retain relay stops the transport; a delete-once-synced one only pauses sending and carries on by itself.
    return s.state === 'stopped'
      ? { tag: 'Full', tone: 'bad', retry: true, short: `Sync full${pending}`, text: 'The sync service is full, so changes made here are not being sent.' }
      : {
        tag: 'Waiting', tone: 'warn', retry: false, short: `Sync paused${pending}`,
        text: `The sync service is holding all it can until ${waitingFor(s)} ${s.relay?.devices?.filter((d) => !d.self && d.pending > 0).length === 1 ? 'saves' : 'save'} what is waiting. Your changes are kept here and sent by themselves. Keep Tallyx open there.`,
      };
  }
  // With no other device on the list nothing is uploaded: "changes waiting" would never end.
  if (r.alone && s.state !== 'stopped' && s.state !== 'error') {
    return { tag: 'One device', tone: 'ok', retry: false, short: 'Add a device', text: 'Add another device to start syncing. Until then your tasks stay on this device only.' };
  }
  switch (s.state) {
    case 'stopped': {
      if (s.failures >= max) {
        return { tag: 'Stopped', tone: 'bad', retry: true, short: `Sync stopped${pending}`, text: `Sync stopped after ${max} failed attempts` };
      }
      return { tag: 'Stopped', tone: 'bad', retry: true, short: `Sync stopped${pending}`, text: s.lastError ? `Sync stopped. ${s.lastError}` : 'Sync stopped' };
    }
    case 'error': {
      const secs = retryAt !== undefined ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : undefined;
      const when = secs === undefined ? 'retrying soon' : secs === 0 ? 'retrying now' : `retrying in ${formatSeconds(secs)}`;
      const attempt = Math.min(s.failures + 1, max);
      return {
        tag: 'Retrying', tone: 'warn', retry: false,
        short: secs === undefined || secs === 0 ? `Offline · retrying${pending}` : `Offline · retry in ${formatSeconds(secs)}${pending}`,
        text: `Offline, ${when} (attempt ${attempt} of ${max})`,
      };
    }
    case 'offline':
      return { tag: 'Offline', tone: 'warn', retry: false, short: `Offline${pending}`, text: 'This device is offline. Changes made here sync when it reconnects.' };
    case 'syncing':
      return { tag: 'Syncing', tone: 'busy', retry: false, short: `Syncing${pending}`, text: 'Sending and receiving changes…' };
    default: {
      const ago = r.lastSyncAt !== undefined ? syncedAgo(r.lastSyncAt, now) : undefined;
      if (s.pending > 0) return { tag: 'Waiting', tone: 'busy', retry: false, short: `${s.pending} pending`, text: `${s.pending} changes waiting to sync` };
      return { tag: 'Up to date', tone: 'ok', retry: false, short: 'Up to date', text: ago ? `Last synced ${ago}` : 'Everything on this device is synced' };
    }
  }
}

/** A library that used cloud sync, in a copy that no longer has it, and with no host to sync with instead. */
function cloudOffLine(s: EngineStatus): RelayLine {
  const pending = s.pending > 0 ? ` · ${s.pending} pending` : '';
  return {
    tag: 'Cloud off', tone: 'bad', retry: false, cloudOff: true, short: `Cloud sync off${pending}`,
    text: 'Cloud sync is turned off in this copy. Your tasks are safe on this device.',
  };
}

/**
 * The status of a LAN-only library (no relay; the other device hosts it on the local network). Same shape
 * as `relayLine`, but it never talks of a relay and never counts attempts: the host may simply be off Wi-Fi.
 */
export function lanOnlyLine(s: EngineStatus, now: number, retryAt?: number): RelayLine {
  const r = s.relay ?? {};
  const pending = s.pending > 0 ? ` · ${s.pending} pending` : '';
  if (r.mailboxGone) {
    return {
      tag: 'Gone', tone: 'bad', retry: false, short: 'Host copy gone',
      text: 'The device that hosts this library no longer has it. Your tasks are safe on this device. Pair again with a new code.',
    };
  }
  if (s.state === 'stopped' && s.lastError === SHARING_OFF) {
    return { tag: 'Off', tone: 'warn', retry: false, short: `Sharing off${pending}`, text: SHARING_OFF };
  }
  switch (s.state) {
    case 'stopped':
      return { tag: 'Stopped', tone: 'bad', retry: true, short: `Sync stopped${pending}`, text: s.lastError ? `Sync stopped. ${s.lastError}` : 'Sync stopped' };
    case 'error': {
      const secs = retryAt !== undefined ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : undefined;
      const when = secs === undefined || secs === 0 ? 'trying again soon' : `trying again in ${formatSeconds(secs)}`;
      return {
        tag: 'Not reachable', tone: 'warn', retry: true,
        short: `Host not reachable${pending}`,
        text: `Cannot reach the device that hosts this library, ${when}. Both need to be on the same Wi-Fi, and the one that hosts must be awake with Tallyx open.${webPageNote()}`,
      };
    }
    case 'offline':
      return { tag: 'Offline', tone: 'warn', retry: false, short: `Offline${pending}`, text: 'This device is offline. Changes made here sync when it reconnects.' };
    case 'syncing':
      return { tag: 'Syncing', tone: 'busy', retry: false, short: `Syncing${pending}`, text: 'Sending and receiving changes over the local network…' };
    default: {
      const ago = r.lastSyncAt !== undefined ? syncedAgo(r.lastSyncAt, now) : undefined;
      if (s.pending > 0) return { tag: 'Waiting', tone: 'busy', retry: false, short: `${s.pending} pending`, text: `${s.pending} changes waiting to reach the other device` };
      return { tag: 'Up to date', tone: 'ok', retry: false, short: 'Up to date', text: ago ? `Last synced ${ago} over the local network` : 'In sync with the device that hosts this library' };
    }
  }
}

/** A browser cannot tell "host not there" from "host no longer allows this page", so name both. */
function webPageNote(): string {
  return typeof window === 'undefined' || isDesktop()
    ? ''
    : ` It must also still allow ${window.location.origin} under Sync through this Mac.`;
}

function formatSeconds(secs: number): string {
  if (secs < 90) return `${secs} s`;
  return `${Math.round(secs / 60)} min`;
}

/** "This device's clock is off by N min", when the relay says so (beyond 5 minutes). */
export function clockWarning(s: EngineStatus): string | null {
  const off = s.relay?.clockOffsetMs;
  if (off === undefined) return null;
  const mins = Math.round(Math.abs(off) / 60_000);
  const amount = mins >= 120 ? `${Math.round(mins / 60)} hours` : `${mins} min`;
  return `This device's clock is off by ${amount}. Fix the date and time settings so changes are ordered correctly.`;
}

/** Changes from another device that could not be read (wrong key, damaged, too large). */
export function skippedNote(s: EngineStatus): string | null {
  const n = s.relay?.skippedBad ?? 0;
  if (n <= 0) return null;
  return n === 1
    ? '1 change from another device could not be read and was skipped.'
    : `${n} changes from another device could not be read and were skipped.`;
}
