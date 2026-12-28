import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { CONFLICT_SUFFIX } from './keepBoth';
import { KEPT_SUFFIX } from './keptEdits';

/**
 * What "Bring" added beside the tasks, to be said once after the app has reloaded into the joined
 * library. Kept in that library until it is shown.
 */
const KEY = 'bringNote';

interface Counts { conflicts: number; kept: number }

export async function noteCopies(db: TallyxDeviceDb, added: Array<{ title: string }>): Promise<void> {
  const conflicts = added.filter((t) => t.title.endsWith(CONFLICT_SUFFIX)).length;
  const kept = added.filter((t) => t.title.endsWith(KEPT_SUFFIX)).length;
  if (!conflicts && !kept) return;
  const was = (await db.ds.get(KEY))?.value as Counts | undefined;
  await db.ds.put({ key: KEY, value: { conflicts: conflicts + (was?.conflicts ?? 0), kept: kept + (was?.kept ?? 0) } });
}

export function bringMessage({ conflicts, kept }: Counts): string {
  const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  const parts = [...count(conflicts, 'conflict copy', 'conflict copies'), ...count(kept, 'kept edit', 'kept edits')];
  const marks = [...(conflicts ? [`"${CONFLICT_SUFFIX.trim()}"`] : []), ...(kept ? [`"${KEPT_SUFFIX.trim()}"`] : [])];
  return `Your tasks came across, with ${parts.join(' and ')}. Look for ${marks.join(' and ')} in the titles.`;
}

/** The message still to be shown, once. */
export async function takeBringMessage(db: TallyxDeviceDb): Promise<string | undefined> {
  return db.transaction('rw', db.ds, async () => {
    const counts = (await db.ds.get(KEY))?.value as Counts | undefined;
    if (!counts) return undefined;
    await db.ds.delete(KEY);
    return bringMessage(counts);
  });
}
