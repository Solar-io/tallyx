import { desktopInvoke, isDesktop } from './bridge';

/**
 * The Mac app's local network host (desktop/src-tauri/src/lanhost.rs): the page asks for it to
 * listen for one library's mailbox, and to stop. The library key stays in the page.
 */
export interface LanHostControl {
  /**
   * Listen (or go on listening) for this mailbox. `port` is the one used before, or 0. `origins` are
   * the web pages allowed to connect; a different list restarts the listener.
   */
  start(o: { mailboxId: string; authKey: string; port: number; origins?: string[] }): Promise<{ port: number; name: string }>;
  stop(): Promise<void>;
  /** Delete the host's copy of this library. */
  remove(mailboxId: string): Promise<void>;
}

// One call at a time, in the order made: a stop from the engine going away must not land after the
// start of the one replacing it.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

const control: LanHostControl = {
  start: (o) => inOrder(() => desktopInvoke<{ port: number; name: string }>('lan_host_start', { ...o })),
  stop: () => inOrder(() => desktopInvoke('lan_host_stop')),
  remove: (mailboxId) => inOrder(() => desktopInvoke('lan_host_remove', { mailboxId })),
};

/** Only the Mac app can host: undefined in a browser and in the other desktop builds. */
export function desktopLanHost(): LanHostControl | undefined {
  return isDesktop() && /Mac/.test(navigator.userAgent) ? control : undefined;
}
