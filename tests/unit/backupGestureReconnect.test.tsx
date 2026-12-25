/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { BackupManager, setActiveBackupManager } from '@/lib/backup/manager';
import { BackupPausedChip } from '@/components/backup/BackupPausedChip';
import type { LocalStore } from '@/lib/localdb/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeDir {
  files = new Map<string, string>();
  async getFileHandle(name: string, opts: { create?: boolean } = {}) {
    if (!this.files.has(name)) {
      if (!opts.create) throw new Error('NotFoundError');
      this.files.set(name, '');
    }
    const files = this.files;
    return {
      getFile: async () => ({ text: async () => files.get(name) ?? '' }),
      createWritable: async () => {
        let buf = '';
        return { write: async (d: string) => { buf += d; }, close: async () => { files.set(name, buf); } };
      },
    };
  }
  async removeEntry(name: string) { this.files.delete(name); }
  async *entries(): AsyncGenerator<[string, { kind: string }]> {
    for (const name of this.files.keys()) yield [name, { kind: 'file' }];
  }
}

/** A restored handle: reports 'prompt' until requestPermission answers `answer`. */
function fakeHandle(answer: 'granted' | 'denied') {
  const dir = new FakeDir();
  const requestPermission = vi.fn(async () => answer);
  return Object.assign(dir, { name: 'backups', queryPermission: vi.fn(async () => 'prompt'), requestPermission });
}

let taskTitle = 'first';
function makeManager(handle: ReturnType<typeof fakeHandle> | null, permission: 'prompt' | 'granted') {
  const store = {
    accountId: 'acct-gesture',
    snapshot: async () => ({ tasks: [{ id: 't1', title: taskTitle }], categories: [], tags: [] }),
  } as unknown as LocalStore;
  const m = new BackupManager(store);
  const internals = m as unknown as { handle: unknown; stopped: boolean; state: BackupManager['state'] };
  internals.stopped = false;
  internals.handle = handle;
  internals.state = { mode: 'native', permission, supportsPicker: true, running: false, folderName: 'backups' };
  return m;
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  taskTitle = 'first';
  setActiveBackupManager(null);
  document.body.innerHTML = '';
});

describe('gesture-triggered reconnect', () => {
  it('asks once on the first click when the folder is in the prompt state', async () => {
    const handle = fakeHandle('granted');
    const m = makeManager(handle, 'prompt');
    m.armGestureReconnect(document);

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await flush();
    expect(handle.requestPermission).toHaveBeenCalledTimes(1);
    expect(handle.requestPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
    expect(m.state.permission).toBe('granted');

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    await flush();
    expect(handle.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('does not ask when access is already granted', async () => {
    const handle = fakeHandle('granted');
    const m = makeManager(handle, 'granted');
    m.armGestureReconnect(document);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    await flush();
    expect(handle.requestPermission).not.toHaveBeenCalled();
  });

  it('does not ask again after the user declines', async () => {
    const handle = fakeHandle('denied');
    const m = makeManager(handle, 'prompt');
    m.armGestureReconnect(document);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    await flush();
    expect(handle.requestPermission).toHaveBeenCalledTimes(1);
    expect(m.state.permission).toBe('prompt');

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
    await flush();
    expect(handle.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('ignores Escape, which does not grant a user activation', async () => {
    const handle = fakeHandle('granted');
    const m = makeManager(handle, 'prompt');
    m.armGestureReconnect(document);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flush();
    expect(handle.requestPermission).not.toHaveBeenCalled();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    await flush();
    expect(handle.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('shows one prompt when the same click also hits the chip', async () => {
    const handle = fakeHandle('granted');
    const m = makeManager(handle, 'prompt');
    setActiveBackupManager(m);
    m.armGestureReconnect(document);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(BackupPausedChip)); });
    const chip = host.querySelector('[data-testid="backup-paused-chip"]') as HTMLButtonElement;
    await act(async () => {
      chip.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      chip.click();
    });
    await flush();
    expect(handle.requestPermission).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it('writes the changes made while paused as soon as access returns', async () => {
    const handle = fakeHandle('granted');
    handle.files.set('tallyx-live.json', '');
    const m = makeManager(handle, 'prompt');
    taskTitle = 'edited while paused';
    expect(await m.run()).toBe(false); // paused: nothing written
    expect([...handle.files.values()].filter(Boolean)).toHaveLength(0);

    expect(await m.reconnect()).toBe(true);
    await vi.waitFor(() => {
      const bodies = [...handle.files.values()].filter(Boolean);
      expect(bodies.length).toBeGreaterThan(0);
      expect(bodies.every((b) => b.includes('edited while paused'))).toBe(true);
    });
  });
});

describe('BackupPausedChip', () => {
  const mount = async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(BackupPausedChip)); });
    return { host, root };
  };

  it('shows while the folder is paused and reconnects on click', async () => {
    const handle = fakeHandle('granted');
    const m = makeManager(handle, 'prompt');
    setActiveBackupManager(m);
    const { host, root } = await mount();
    const chip = host.querySelector('[data-testid="backup-paused-chip"]') as HTMLButtonElement;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain('Backups paused');

    await act(async () => { chip.click(); });
    await flush();
    expect(handle.requestPermission).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="backup-paused-chip"]')).toBeNull();
    act(() => root.unmount());
  });

  it('is absent when access is granted, when no folder is chosen, and with no manager', async () => {
    const granted = makeManager(fakeHandle('granted'), 'granted');
    setActiveBackupManager(granted);
    const a = await mount();
    expect(a.host.querySelector('[data-testid="backup-paused-chip"]')).toBeNull();
    act(() => a.root.unmount());

    const none = makeManager(null, 'prompt');
    (none as unknown as { state: BackupManager['state'] }).state = { mode: 'none', permission: 'none', supportsPicker: true, running: false };
    setActiveBackupManager(none);
    const b = await mount();
    expect(b.host.querySelector('[data-testid="backup-paused-chip"]')).toBeNull();
    act(() => b.root.unmount());

    setActiveBackupManager(null);
    const c = await mount();
    expect(c.host.querySelector('[data-testid="backup-paused-chip"]')).toBeNull();
    act(() => c.root.unmount());
  });

  it('appears when the active manager shows up later', async () => {
    const { host, root } = await mount();
    expect(host.querySelector('[data-testid="backup-paused-chip"]')).toBeNull();
    await act(async () => { setActiveBackupManager(makeManager(fakeHandle('granted'), 'prompt')); });
    expect(host.querySelector('[data-testid="backup-paused-chip"]')).not.toBeNull();
    act(() => root.unmount());
  });
});
