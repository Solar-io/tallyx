/**
 * The app's own log, kept on this device so a person can read and save it (Settings > Help).
 * No free text is ever stored: an entry is an event from the fixed list below, plus at most an
 * error's class name (from errorTap's list), a code position in the app and two numbers. So it
 * cannot hold a task, a list name, a key, a code or an address.
 */
import { describeError } from '@/lib/report/errorTap';

export const LOG_EVENTS = {
  'app-started': 'Tallyx opened',
  'uncaught-error': 'An unexpected error happened',
  'screen-crashed': 'A screen stopped working and the recovery screen was shown',
  'save-failed': 'A change could not be saved',
  'open-failed': 'The tasks on this device could not be opened',
  'storage-silent': 'Browser storage did not answer while Tallyx was opening',
  'offline-copy-failed': 'The offline copy could not be read',
  'sync-ok': 'Sync is working again',
  'sync-offline': 'Offline',
  'sync-failed': 'Sync failed',
  'sync-signed-out': 'Sync stopped: sign in again',
  'sync-wrong-account': 'Sync stopped: signed in as a different account',
  'sync-mismatch': 'Sync stopped: the server does not match this device',
  'lan-failed': 'Local network sync failed',
  'backup-failed': 'A backup could not be written',
  'restore-done': 'A backup was restored',
  'restore-failed': 'A restore failed',
  'join-failed': 'Joining a library did not finish',
  'start-clean': 'Start clean was used',
} as const;

export type LogEvent = keyof typeof LOG_EVENTS;

export interface LogEntry {
  at: string;
  event: LogEvent;
  /** Error class, never its message. */
  name?: string;
  location?: string;
  /** HTTP status. */
  status?: number;
  /** A count (retries, changes waiting). */
  count?: number;
}

// Not `tallyx-…`: the layout store reads any such key as "this browser has been used before".
export const LOG_KEY = 'txlog';
export const MAX_LOG = 300;

export function readLog(): LogEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOG_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as LogEntry[]).filter((e) => e && e.event in LOG_EVENTS) : [];
  } catch {
    return [];
  }
}

const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Never throws: logging must not break what it is logging. */
export function logEvent(event: LogEvent, info: { error?: unknown; status?: number; count?: number } = {}): void {
  try {
    const entry: LogEntry = { at: new Date().toISOString(), event };
    if (info.error !== undefined && info.error !== null) {
      const { name, location } = describeError(typeof window === 'undefined' ? undefined : window, info.error);
      entry.name = name;
      if (location) entry.location = location;
    }
    if (int(info.status)) entry.status = info.status;
    if (int(info.count)) entry.count = info.count;
    localStorage.setItem(LOG_KEY, JSON.stringify([...readLog(), entry].slice(-MAX_LOG)));
  } catch {
    // no storage
  }
}

export function formatLogEntry(e: LogEntry): string {
  const extra = [e.name, e.status !== undefined ? `status ${e.status}` : '', e.count !== undefined ? `count ${e.count}` : '', e.location]
    .filter(Boolean).join(', ');
  return `${e.at}  ${LOG_EVENTS[e.event]}${extra ? ` (${extra})` : ''}`;
}

export function logText(header: string[] = []): string {
  const lines = readLog().map(formatLogEntry);
  return [...header, '', ...(lines.length ? lines : ['Nothing logged yet.'])].join('\n') + '\n';
}
