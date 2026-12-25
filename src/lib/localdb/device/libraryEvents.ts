/**
 * "The device library registry changed" (renamed, relay turned on or off, another library made
 * active). `useAccount` re-reads the active library on this signal, so the sidebar name and the
 * engine choice follow without a reload. Other tabs hear it over a BroadcastChannel.
 *
 * Carries no data: listeners re-read `tallyx-meta`, which never holds a library key.
 */

const EVENT = 'tallyx:library-changed';
const CHANNEL = 'tallyx-library-registry';

export function notifyLibraryChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(EVENT));
  if (typeof BroadcastChannel === 'undefined') return;
  const ch = new BroadcastChannel(CHANNEL);
  ch.postMessage('changed');
  ch.close();
}

export function subscribeLibraryChanged(fn: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(EVENT, fn);
  let ch: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    ch = new BroadcastChannel(CHANNEL);
    ch.onmessage = () => fn();
  }
  return () => {
    window.removeEventListener(EVENT, fn);
    ch?.close();
  };
}
