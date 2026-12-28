/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ProblemNotice } from '@/components/sync/ProblemNotice';

/** The day-old-backup warning is for libraries this device keeps, not the copy of a server's. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let device = true;
const manager = {
  state: { mode: 'opfs', permission: 'granted', supportsPicker: false, running: false, lastError: 'disk full', overdue: {} },
  subscribe: () => () => {},
};
vi.mock('@/lib/backup/manager', () => ({
  getActiveBackupManager: () => manager,
  subscribeActiveBackupManager: () => () => {},
}));
vi.mock('@/components/sync/SyncStatus', () => ({
  useEngineStatus: () => ({ engine: null, device, relay: false, status: null }),
  useRelayLine: () => null,
}));

async function shown(): Promise<string[]> {
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(createElement(ProblemNotice)); });
  const ids = [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')!);
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  return ids;
}

describe('where the warning shows', () => {
  it('replaces the last-backup-failed notice for a device library', async () => {
    device = true;
    expect(await shown()).toEqual(['backup-overdue-notice']);
  });

  it('leaves a server library with the failure notice only', async () => {
    device = false;
    expect(await shown()).toEqual(['problem-notice']);
  });
});
