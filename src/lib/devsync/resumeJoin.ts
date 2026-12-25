import { listLibraries } from '@/lib/localdb/device/meta';
import { withLock } from './locks';
import { pendingJoin, resumeJoin, type JoinOptions } from './join';
import { setJoinStatus } from './joinStatus';

/**
 * One download per joining library at a time, across tabs: the boot-time resume and the Settings
 * join both run under this lock, and whoever gets it second finds the library already active.
 */
export const joinLockName = (libraryId: string): string => `tallyx-join-${libraryId}`;

async function stillJoining(libraryId: string): Promise<boolean> {
  return (await listLibraries()).some((l) => l.libraryId === libraryId && l.joining);
}

/** Download a joining library to the end and activate it, unless another tab already did. */
export async function finishJoin(libraryId: string, o: JoinOptions): Promise<void> {
  await withLock(joinLockName(libraryId), async () => {
    if (!(await stillJoining(libraryId))) return;
    let tasks = 0;
    let waiting = false;
    const tell = () => setJoinStatus(libraryId, { tasks, waiting });
    tell();
    try {
      await resumeJoin(libraryId, {
        ...o,
        onProgress: (p) => { tasks = p.tasks; tell(); o.onProgress?.(p); },
        onWaiting: () => { waiting = true; tell(); o.onWaiting?.(); },
      });
    } finally {
      setJoinStatus(libraryId, null);
    }
  });
}

/**
 * At boot: resume a join whose download was interrupted (B2_DESIGN section 3, step 3). Resolves
 * true when it finished and the joined library is now the active one. Any failure leaves the
 * library joining for the next boot and the current library in use.
 */
export async function resumePendingJoin(
  ownRelayUrl: string | undefined, o: Pick<JoinOptions, 'signal' | 'onWaiting'> = {},
): Promise<boolean> {
  try {
    const lib = await pendingJoin();
    if (!lib) return false;
    await finishJoin(lib.libraryId, { ownRelayUrl, ...o });
    return !(await stillJoining(lib.libraryId));
  } catch {
    return false;
  }
}
