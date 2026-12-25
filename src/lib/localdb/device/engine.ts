import { SyncEngine, type EngineStatus } from '../engine';

/**
 * The engine for a device library. It keeps what the rest of the app needs from an engine
 * (status, `localWrite` re-render and cross-tab notice, `subscribe`) and does no network work:
 * there is nothing to pull or push, so `kick` returns at once and the state never leaves idle.
 */
export class DeviceEngine extends SyncEngine {
  override readonly backend = 'device' as const;

  override kick(_reason?: Parameters<SyncEngine['kick']>[0]): Promise<void> {
    return Promise.resolve();
  }

  /** A relay engine (src/lib/devsync/engine.ts) reports its real status; a plain device library never leaves idle. */
  protected readonly networked: boolean = false;

  protected override setStatus(next: Partial<EngineStatus>): void {
    super.setStatus(this.networked ? next : { ...next, state: 'idle', failures: 0, lastError: undefined });
  }
}
