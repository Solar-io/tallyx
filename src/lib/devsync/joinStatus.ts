/**
 * What a running join is doing, for whichever screen is open: the download is started by Settings or
 * by the boot-time resume, and only one of them holds the lock.
 */
export interface JoinStatus {
  tasks: number;
  /** The relay holds no copy of the library yet: another device has to send it. */
  waiting: boolean;
}

let current: ReadonlyMap<string, JoinStatus> = new Map();
const listeners = new Set<() => void>();

export function setJoinStatus(libraryId: string, status: JoinStatus | null): void {
  const next = new Map(current);
  if (status) next.set(libraryId, status);
  else next.delete(libraryId);
  current = next;
  listeners.forEach((fn) => fn());
}

export const getJoinStatuses = (): ReadonlyMap<string, JoinStatus> => current;

export function subscribeJoinStatus(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export const KEEP_OPEN = 'Keep Tallyx open on your other device';
