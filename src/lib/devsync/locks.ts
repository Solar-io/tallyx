/**
 * Named exclusive locks (B2_DESIGN section 2). In a browser this is `navigator.locks`, shared by
 * every tab of the profile. Where it does not exist (tests, old browsers) a per-process queue gives
 * the same mutual exclusion inside one JS realm.
 */

export type WithLock = <T>(fn: () => Promise<T>) => Promise<T>;

interface LockManagerLike {
  request<T>(name: string, options: { mode: 'exclusive' }, cb: () => Promise<T>): Promise<T>;
}

const queues = new Map<string, Promise<unknown>>();

function nativeLocks(): LockManagerLike | undefined {
  const nav = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator;
  return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : undefined;
}

/** Run `fn` while holding the lock `name`; waits its turn. */
export function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const native = nativeLocks();
  if (native) return native.request(name, { mode: 'exclusive' }, fn);
  const prev = queues.get(name) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  queues.set(name, tail);
  void tail.then(() => { if (queues.get(name) === tail) queues.delete(name); });
  return run;
}

/** The lock every transaction on one library's sync state takes: local writes, and the engine as its `txLock`. */
export const txLockName = (libraryId: string): string => `tallyx-ds-${libraryId}`;
export const leaderLockName = (libraryId: string): string => `tallyx-ds-leader-${libraryId}`;

export const txLockFor = (libraryId: string): WithLock => (fn) => withLock(txLockName(libraryId), fn);

/**
 * Wait for the lock `name`, then hold it until `release()`. `onAcquire` runs once it is ours (this
 * is how a tab learns it is the leader). Calling `release` before that gives up the wait.
 */
export function holdLock(name: string, onAcquire: () => void): { release: () => void } {
  let release: () => void = () => {};
  let released = false;
  const held = new Promise<void>((resolve) => { release = () => { released = true; resolve(); }; });
  void withLock(name, async () => {
    if (released) return;
    onAcquire();
    await held;
  });
  return { release: () => release() };
}
