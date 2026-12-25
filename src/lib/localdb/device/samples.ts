import { format } from 'date-fns';
import type { LocalTask } from '../db';
import { DEVICE_USER_ID, type TallyxDeviceDb } from './db';

/**
 * The example tasks in a browser's very first library. They are written once, in the transaction
 * that first initialises it (DeviceStore.init), so deleting them is final. Fixed ids mean a backup
 * restore can never make a second copy.
 */
export const SAMPLE_PREFIX = 'sample_';

/** An example task left as it was written. */
export const isUntouchedSample = (t: { id: string; createdAt?: unknown; updatedAt?: unknown }): boolean =>
  t.id.startsWith(SAMPLE_PREFIX) && t.updatedAt === t.createdAt;

/** Short enough to read in the list: each one is something to type into the add box. */
const SAMPLES: Array<Partial<LocalTask> & { title: string }> = [
  { title: 'Try: call mum tomorrow 5pm' },
  { title: 'Try: report !high *30m', priority: 'high', duration: 30 },
  { title: 'Try: water plants every week' },
  { title: 'Delete these samples any time' },
];

export async function addSampleTasks(db: TallyxDeviceDb): Promise<void> {
  const now = new Date();
  const stamp = now.toISOString();
  await db.tasks.bulkAdd(SAMPLES.map((s, i): LocalTask => ({
    id: `${SAMPLE_PREFIX}${i + 1}`, rev: 0, userId: DEVICE_USER_ID, notes: null, categoryId: null, parentTaskId: null,
    dueDate: i === 0 ? format(now, 'yyyy-MM-dd') : null, dueTime: null, reminderAt: null, duration: null,
    priority: 'none', difficulty: null, isImportant: false, isCompleted: false, completedAt: null,
    isArchived: false, archivedAt: null, recurrence: null, seriesId: null, seriesEndedAt: null,
    sortOrder: (i + 1) * 1000, subtaskSettings: null, createdAt: stamp, updatedAt: stamp, tagIds: [],
    ...s,
  })));
}

/** How many tasks of the user's own the library holds. */
export async function countOwnTasks(db: TallyxDeviceDb): Promise<number> {
  return db.tasks.filter((t) => !isUntouchedSample(t)).count();
}

/** True when the library holds no task of the user's own: nothing, or only examples left as they were. */
export async function hasNoOwnTasks(db: TallyxDeviceDb): Promise<boolean> {
  return (await countOwnTasks(db)) === 0;
}
