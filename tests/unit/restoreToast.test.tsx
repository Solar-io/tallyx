/**
 * @vitest-environment jsdom
 */
/** Settings > Backup: restoring a file says what happened, also when none of its rows can be read. */
import 'fake-indexeddb/auto';
import { createId } from '@paralleldrive/cuid2';
import { describe, it, expect, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DeviceStore } from '@/lib/localdb/device/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('sonner', () => ({ toast }));
vi.mock('@/hooks/useHasServer', () => ({ useHasServer: () => false }));

const manager = {
  state: { mode: 'none', permission: 'granted', supportsPicker: false, running: false },
  subscribe: () => () => {},
  listFolder: async () => [],
  safetySnapshot: async () => {},
};
vi.mock('@/lib/backup/manager', () => ({ getActiveBackupManager: () => manager }));
let store: DeviceStore;
vi.mock('@/lib/localdb/engine', () => ({ getActiveEngine: () => ({ backend: 'device', store, localWrite: () => {} }) }));

const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

describe('restore from a file with only unreadable rows', () => {
  it('shows an error toast saying nothing was restored', async () => {
    store = new DeviceStore(createId());
    await store.init();
    const { LocalBackupFolder } = await import('@/components/settings/LocalBackupFolder');
    const host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => { createRoot(host).render(createElement(LocalBackupFolder)); });

    const text = JSON.stringify({
      type: 'tallyx-backup', version: 2, capturedAt: '2026-12-01T10:00:00.000Z',
      tasks: [{ id: 'x' }, {}], categories: [], tags: [],
    });
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [{ text: async () => text }] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await wait();
    const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Restore')!;
    await act(async () => { confirm.click(); });
    for (let i = 0; i < 100 && !toast.error.mock.calls.length && !toast.success.mock.calls.length; i++) await wait();

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error.mock.calls).toEqual([['Nothing was restored', { description: '2 items in the file could not be read.' }]]);
    store.db.close();
  });
});
