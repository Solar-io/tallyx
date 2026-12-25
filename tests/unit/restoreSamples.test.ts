/** A backup restored into a new library, which has already seeded the example tasks under the same ids. */
import 'fake-indexeddb/auto';
import { createId } from '@paralleldrive/cuid2';
import { describe, it, expect, afterEach } from 'vitest';
import { DeviceStore } from '@/lib/localdb/device/store';
import { commitDeviceOps } from '@/lib/localdb/device/commit';
import { DEVICE_USER_ID } from '@/lib/localdb/device/db';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import { addSampleTasks } from '@/lib/localdb/device/samples';
import { buildBackup } from '@/lib/backup/snapshot';
import { restoreMessage } from '@/lib/backup/restoreMessage';
import { completeTask, patchTask } from '../helpers/devsyncDevice';

const open: DeviceStore[] = [];
afterEach(() => { for (const s of open.splice(0)) s.db.close(); });

async function library(): Promise<DeviceStore> {
  const s = new DeviceStore(createId());
  await s.init();
  if (!(await s.deviceDb.tasks.get('sample_1'))) await addSampleTasks(s.deviceDb);
  open.push(s);
  return s;
}

const backupOf = async (s: DeviceStore) =>
  buildBackup({ tasks: await s.deviceDb.tasks.toArray(), categories: [], tags: [] } as never, new Date());
const row = async (s: DeviceStore, id: string) => (await s.deviceDb.tasks.get(id))!;
const tick = () => new Promise((r) => setTimeout(r, 5));

describe('restoring over the example tasks of a new library', () => {
  it('gives untouched examples the file\'s completed and archived state, once', async () => {
    const old = await library();
    await tick();
    await commitDeviceOps(old.deviceDb, [completeTask('sample_1', true)], DEVICE_USER_ID);
    await commitDeviceOps(old.deviceDb, [{ kind: 'task.bulk', entityId: 'sample_2', payload: { id: 'sample_2', action: 'archive' } }], DEVICE_USER_ID);
    const file = await backupOf(old);
    await tick();
    const fresh = await library();

    const r = await restoreBackupLocal(fresh.deviceDb, file);
    expect((await row(fresh, 'sample_1')).isCompleted).toBe(true);
    expect((await row(fresh, 'sample_2')).isArchived).toBe(true);
    expect([r.inserted.tasks, r.skipped.existing.tasks]).toEqual([4, 0]);
    const again = await restoreBackupLocal(fresh.deviceDb, file);
    expect([again.inserted.tasks, again.skipped.existing.tasks]).toEqual([0, 4]);
  });

  it('never overwrites an example the user has edited', async () => {
    const old = await library();
    await tick();
    await commitDeviceOps(old.deviceDb, [completeTask('sample_1', true)], DEVICE_USER_ID);
    const file = await backupOf(old);
    const fresh = await library();
    await tick();
    await commitDeviceOps(fresh.deviceDb, [patchTask('sample_1', { title: 'Mine now' })], DEVICE_USER_ID);

    await restoreBackupLocal(fresh.deviceDb, file);
    expect([(await row(fresh, 'sample_1')).title, (await row(fresh, 'sample_1')).isCompleted]).toEqual(['Mine now', false]);
  });

  it('says so when no row in the file could be read', async () => {
    const fresh = await library();
    const file = { ...(await backupOf(fresh)), tasks: [{ id: 'x' }, {}] } as never;
    expect(restoreMessage(await restoreBackupLocal(fresh.deviceDb, file))).toEqual({
      ok: false, title: 'Nothing was restored', description: '2 items in the file could not be read.',
    });
  });
});
