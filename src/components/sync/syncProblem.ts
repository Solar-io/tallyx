import type { EngineStatus } from '@/lib/localdb/engine';
import type { RelayLine } from './relayStatus';

export interface SyncProblem {
  /** What happened and what to do. */
  text: string;
  retry: boolean;
}

/** Retries before a failing sync is put in front of the person: one blip is not a problem. */
export const NOTICE_AFTER_FAILURES = 3;

const KEPT = 'Your changes are kept on this device.';

/**
 * The sync trouble worth a notice on screen (the sidebar dot is easy to miss, and its tooltip
 * needs a mouse). `line` is the relay status line for a relay library, else null.
 */
export function syncProblem(status: EngineStatus, line: RelayLine | null): SyncProblem | null {
  if (line) {
    if (line.cloudOff) return { text: `${line.text} To sync with your Mac, see Settings > Where your tasks live.`, retry: false };
    if (line.tone === 'bad') {
      const stopped = line.tag === 'Stopped';
      const text = line.text.replace(/\.?$/, '.');
      return { text: stopped ? `${text} Check your connection, then press Retry. ${KEPT}` : text, retry: line.retry };
    }
    if (status.state === 'error' && status.failures >= NOTICE_AFTER_FAILURES) {
      return { text: `Sync is not getting through. Check your connection; Tallyx keeps trying. ${KEPT}`, retry: false };
    }
    return null;
  }
  switch (status.state) {
    case 'signed-out':
      return { text: `Sync stopped because you are signed out. Sign in again. ${KEPT}`, retry: false };
    case 'wrong-account':
      return { text: `You are signed in with a different account. Sign out, then sign in with the account you used here before. ${KEPT}`, retry: true };
    case 'mismatch':
      return { text: 'Sync stopped: the server answered for a different account than the tasks saved here. Save a backup under Settings > Backup & Restore, then sign out and in again.', retry: false };
    case 'error':
      return status.failures >= NOTICE_AFTER_FAILURES
        ? { text: `Sync is failing. Check your connection, then press Retry. ${KEPT}`, retry: true }
        : null;
    default:
      return null;
  }
}
