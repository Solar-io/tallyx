import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startLocalReminders } from '@/lib/reminders/local';
import type { SyncEngine } from '@/lib/localdb/engine';

afterEach(() => { delete (globalThis as Record<string, unknown>).window; });

describe('reminders in the desktop app', () => {
  it('shows a due reminder as a Mac notification and asks permission for a coming one', async () => {
    const invoke = vi.fn(async (command: string) => (command === 'notify_status' ? 'default' : true));
    (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: { invoke } };
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const row = (id: string, reminderAt: string) => ({ id, title: `Title ${id}`, reminderAt, isCompleted: false, isArchived: false });
    const engine = {
      backend: 'device',
      store: { accountId: 'lib-reminders', snapshot: async () => ({ tasks: [row('due', at(-1000)), row('later', at(3_600_000))] }) },
    } as unknown as SyncEngine;

    const reminders = startLocalReminders(engine);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('notify', { id: 'reminder-due', title: 'Tallyx reminder', body: 'Title due' }));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_permission', undefined));
    reminders.stop();
    expect(invoke.mock.calls.filter(([c]) => c === 'notify_permission')).toHaveLength(1);
    expect(invoke.mock.calls.filter(([c]) => c === 'notify')).toHaveLength(1);
  });
});
