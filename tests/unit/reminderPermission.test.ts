import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { startLocalReminders } from '@/lib/reminders/local';
import type { SyncEngine } from '@/lib/localdb/engine';

vi.mock('sonner', () => ({ toast: { warning: vi.fn(), dismiss: vi.fn() } }));
beforeEach(() => vi.clearAllMocks());
afterEach(() => { delete (globalThis as Record<string, unknown>).window; });

const hour = () => new Date(Date.now() + 3_600_000).toISOString();

function start(status: string, accountId: string) {
  const invoke = vi.fn(async (command: string) => (command === 'notify_status' ? status : false));
  (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: { invoke } };
  const tasks: Array<Record<string, unknown>> = [];
  const engine = { backend: 'device', store: { accountId, snapshot: async () => ({ tasks }) } } as unknown as SyncEngine;
  const add = (id: string) => tasks.push({ id, title: id, reminderAt: hour(), isCompleted: false, isArchived: false });
  return { reminders: startLocalReminders(engine), add, invoke };
}

describe('setting a reminder with notifications off', () => {
  it('says so, with how to turn them on, for each new reminder and not on every check', async () => {
    const { reminders, add, invoke } = start('denied', 'lib-off');
    add('one');
    reminders.poke();
    await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(toast.warning).toHaveBeenCalledWith(
      'Notifications are off, so reminders will not show',
      expect.objectContaining({ description: 'Open System Settings > Notifications > Tallyx and turn on Allow notifications.' }),
    );
    reminders.poke();
    add('two');
    reminders.poke();
    await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(2));
    expect(invoke.mock.calls.filter(([c]) => c === 'notify_permission')).toHaveLength(0);
    reminders.stop();
  });

  it('says nothing when they are on', async () => {
    const { reminders, add, invoke } = start('granted', 'lib-on');
    add('one');
    reminders.poke();
    await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalled());
    expect(toast.warning).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('notify_status', undefined);
    reminders.stop();
  });
});
