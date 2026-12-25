/**
 * The per-library BroadcastChannel (B2_DESIGN section 2). The leader tab listens on it; a tab that
 * changed the library's keys or transports tells the leader to start its sync again.
 */

export const channelName = (libraryId: string): string => `tallyx-ds-${libraryId}`;

/** Tell the leader tab (in this browser profile) to re-read its keys and transports and restart sync. */
export function announceRestart(libraryId: string): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const ch = new BroadcastChannel(channelName(libraryId));
  ch.postMessage({ t: 'restart' });
  ch.close();
}
