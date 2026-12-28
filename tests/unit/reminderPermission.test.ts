/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startLocalReminders } from '@/lib/reminders/local';
import { dismissReminderWarning, recheckReminderWarning, reminderWarning, warnIfRemindersOff } from '@/lib/reminders/permission';
import { ProblemNotice } from '@/components/sync/ProblemNotice';
import type { SyncEngine } from '@/lib/localdb/engine';

vi.mock('@/components/sync/SyncStatus', () => ({
  useEngineStatus: () => ({ engine: null, device: true, relay: false, status: null }),
  useRelayLine: () => null,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tauri = window as unknown as Record<string, unknown>;
let status = 'denied';
/** Resolves the open permission question. */
let answer: () => void = () => {};
const invoke = vi.fn(async (command: string) => {
  if (command === 'notify_status') return status;
  if (command === 'notify_permission') await new Promise<void>((r) => { answer = r; });
  return false;
});

beforeEach(async () => {
  tauri.__TAURI_INTERNALS__ = { invoke };
  status = 'granted';
  await recheckReminderWarning();
  localStorage.clear();
  invoke.mockClear();
});
afterEach(() => { delete tauri.__TAURI_INTERNALS__; });

const hour = () => new Date(Date.now() + 3_600_000).toISOString();

function start(accountId: string) {
  const tasks: Array<Record<string, unknown>> = [];
  const engine = { backend: 'device', store: { accountId, snapshot: async () => ({ tasks }) } } as unknown as SyncEngine;
  const add = (id: string) => tasks.push({ id, title: id, reminderAt: hour(), isCompleted: false, isArchived: false });
  return { reminders: startLocalReminders(engine), add };
}

describe('setting a reminder with notifications off', () => {
  it('says so, and again for a new reminder after it was closed', async () => {
    status = 'denied';
    const { reminders, add } = start('lib-off');
    add('one');
    reminders.poke();
    await vi.waitFor(() => expect(reminderWarning()).toBe('denied'));
    dismissReminderWarning();
    add('two');
    reminders.poke();
    await vi.waitFor(() => expect(reminderWarning()).toBe('denied'));
    expect(invoke.mock.calls.filter(([c]) => c === 'notify_permission')).toHaveLength(0);
    reminders.stop();
  });

  it('stays closed for a day for reminders that were there at start', async () => {
    status = 'denied';
    await warnIfRemindersOff();
    dismissReminderWarning();
    await warnIfRemindersOff(true);
    expect(reminderWarning()).toBeNull();
    vi.spyOn(Date, 'now').mockReturnValue(new Date().getTime() + 25 * 3_600_000);
    await warnIfRemindersOff(true);
    vi.restoreAllMocks();
    expect(reminderWarning()).toBe('denied');
  });

  it('says nothing while the question is still open, then only what is true', async () => {
    status = 'default';
    const asking = warnIfRemindersOff();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_permission', undefined));
    expect(reminderWarning()).toBeNull();
    status = 'denied';
    answer();
    await asking;
    expect(reminderWarning()).toBe('denied');
  });

  it('does not call notifications off when the question was closed unanswered', async () => {
    status = 'default';
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(createElement(ProblemNotice)); });
    await act(async () => {
      const asking = warnIfRemindersOff();
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_permission', undefined));
      answer();
      await asking;
    });
    const notice = document.querySelector('[data-testid="reminders-notice"]')!;
    expect(notice.textContent).toContain('Reminders will not show until you allow notifications');
    expect(notice.textContent).not.toContain('Notifications are off');
    await act(async () => root.unmount());
  });

  it('says nothing when they are on', async () => {
    const { reminders, add } = start('lib-on');
    add('one');
    reminders.poke();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('notify_status', undefined));
    expect(reminderWarning()).toBeNull();
    reminders.stop();
  });
});
