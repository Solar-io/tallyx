import type { EngineStatus, SyncEngine } from '@/lib/localdb/engine';
import { logEvent, type LogEvent } from './appLog';

const STATE_EVENT: Partial<Record<EngineStatus['state'], LogEvent>> = {
  offline: 'sync-offline',
  error: 'sync-failed',
  stopped: 'sync-failed',
  'signed-out': 'sync-signed-out',
  'wrong-account': 'sync-wrong-account',
  mismatch: 'sync-mismatch',
};

/** Log each change of sync state (not every retry). The engine's message is never logged. */
export function watchSync(engine: SyncEngine): () => void {
  let last: LogEvent = 'sync-ok';
  let lanDown = false;
  return engine.subscribe(() => {
    const { state, failures, pending, lan } = engine.status;
    const event = STATE_EVENT[state] ?? (state === 'idle' ? 'sync-ok' : undefined);
    if (event && event !== last) {
      last = event;
      logEvent(event, { count: event === 'sync-ok' || event === 'sync-offline' ? pending : failures });
    }
    const down = lan?.state === 'error' || lan?.state === 'stopped';
    if (down && !lanDown) logEvent('lan-failed');
    lanDown = down;
  });
}
