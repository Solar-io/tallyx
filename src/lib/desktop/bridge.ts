/**
 * The page's side of the desktop app (desktop/). Everything here does nothing in a browser.
 * The app is built with no global Tauri object and no npm client: `__TAURI_INTERNALS__.invoke`
 * is the whole channel, and it reaches only the commands the app grants.
 */

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** What Rust calls in the page with `eval`. */
export interface DesktopPageHooks {
  /** Quit was chosen: save, then call `quit_ready`. */
  saveAndQuit?: () => void;
  /** A download finished (or failed). */
  saved?: (name: string, ok: boolean) => void;
  [name: string]: unknown;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: { invoke: Invoke };
    __tallyxDesktop?: DesktopPageHooks;
  }
}

export function isDesktop(): boolean {
  return typeof window !== 'undefined' && typeof window.__TAURI_INTERNALS__?.invoke === 'function';
}

export function desktopInvoke<T = void>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktop()) return Promise.reject(new Error('Not running in the Tallyx app'));
  return window.__TAURI_INTERNALS__!.invoke(command, args) as Promise<T>;
}

export function desktopHooks(): DesktopPageHooks {
  return (window.__tallyxDesktop ??= {});
}
