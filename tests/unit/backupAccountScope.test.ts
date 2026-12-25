/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import Dexie from 'dexie';
import { QueryClient } from '@tanstack/react-query';
import { clearOpfsBackups, loadHandle, opfsBackupDir, saveHandle, OPFS_BACKUPS, OPFS_ROOT } from '@/lib/backup/manager';
import { clearLocalDataForSignOut } from '@/lib/localdb/signout';

/** Minimal in-memory OPFS tree. */
class FakeDirHandle {
  kids = new Map<string, FakeDirHandle>();
  async getDirectoryHandle(name: string, opts: { create?: boolean } = {}) {
    let k = this.kids.get(name);
    if (!k) {
      if (!opts.create) throw new Error('NotFoundError');
      k = new FakeDirHandle();
      this.kids.set(name, k);
    }
    return k;
  }
  async removeEntry(name: string) {
    if (!this.kids.delete(name)) throw new Error('NotFoundError');
  }
}

function installOpfs() {
  const root = new FakeDirHandle();
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => root } });
  return root;
}
afterEach(() => { Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined }); });

const asHandle = (d: FakeDirHandle) => d as unknown as FileSystemDirectoryHandle;

describe('OPFS backups are per account', () => {
  it('each account gets its own directory under .tallyx/backups', async () => {
    const root = installOpfs();
    const a = await opfsBackupDir(asHandle(root), 'acct-A', true);
    const b = await opfsBackupDir(asHandle(root), 'acct-B', true);
    expect(a).not.toBe(b);
    const backups = root.kids.get(OPFS_ROOT)!.kids.get(OPFS_BACKUPS)!;
    expect([...backups.kids.keys()].sort()).toEqual(['acct-A', 'acct-B']);
  });

  it("explicit sign-out removes that account's OPFS backups (no engine running) and not unrelated entries", async () => {
    const root = installOpfs();
    await opfsBackupDir(asHandle(root), 'acct-X', true);
    await opfsBackupDir(asHandle(root), 'not-an-account-here', true);
    const d = new Dexie('tallyx-acct-X');
    d.version(1).stores({ tasks: 'id' });
    await d.open();
    d.close();

    await clearLocalDataForSignOut(new QueryClient());

    const backups = root.kids.get(OPFS_ROOT)!.kids.get(OPFS_BACKUPS)!;
    expect([...backups.kids.keys()]).toEqual(['not-an-account-here']);
  });

  it('clearOpfsBackups tolerates an empty OPFS', async () => {
    installOpfs();
    await expect(clearOpfsBackups(['nobody'])).resolves.toBeUndefined();
  });
});

describe('persisted folder handle is keyed by account', () => {
  it("another account does not get the first account's folder", async () => {
    const handle = { kind: 'directory', name: 'tallyx-backups' } as unknown as FileSystemDirectoryHandle;
    await saveHandle('acct-A', handle);
    expect(await loadHandle('acct-A')).toMatchObject({ name: 'tallyx-backups' });
    expect(await loadHandle('acct-B')).toBeNull();
  });

  it("survives explicit sign-out (it is the user's folder link, not task data)", async () => {
    const handle = { kind: 'directory', name: 'keep-me' } as unknown as FileSystemDirectoryHandle;
    await saveHandle('acct-C', handle);
    await clearLocalDataForSignOut(new QueryClient());
    expect(await loadHandle('acct-C')).toMatchObject({ name: 'keep-me' });
  });
});
