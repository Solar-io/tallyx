import { desktopInvoke } from '@/lib/desktop/bridge';
import type { DirLike } from './folder';
import { hasUserData, parseBackup, type BackupFile } from './snapshot';
import { listBackupNames } from './folder';

/**
 * The desktop app's backup folder for one library, shaped like the browser's directory handle so
 * the same snapshot and retention code writes it (src-tauri/src/backup.rs does the disk work).
 */
export interface DesktopDir extends DirLike {
  /** Why the copy to the user's second folder failed on the last write, or undefined. */
  warning?: string;
}

const SECOND_COPY_FAILED = 'The copy to your second folder failed';
/** This failure is about the second folder only: the copy on this computer was written. */
export const isSecondCopyFailure = (error: string): boolean => error.startsWith(SECOND_COPY_FAILED);

export function desktopBackupDir(library: string): DesktopDir {
  const names = () => desktopInvoke<string[]>('backup_list', { library });
  const dir: DesktopDir = {
    async getFileHandle(name, opts) {
      if (!opts?.create && !(await names()).includes(name)) throw new Error(`No backup file ${name}`);
      let data = '';
      return {
        getFile: async () => ({ text: () => desktopInvoke<string>('backup_read', { library, name }) }),
        createWritable: async () => ({
          write: async (chunk: string) => { data += chunk; },
          close: async () => {
            const warning = await desktopInvoke<string | null>('backup_write', { library, name, text: data });
            dir.warning = warning ? `${SECOND_COPY_FAILED}: ${warning}. The copy on this computer was saved.` : undefined;
          },
        }),
      };
    },
    removeEntry: (name) => desktopInvoke('backup_remove', { library, name }),
    async *entries() {
      for (const name of await names()) yield [name, { kind: 'file' }] as [string, { kind: string }];
    },
  };
  return dir;
}

/** The newest dated backup on this computer, in any library, that holds something of the user's own. */
export async function findRestorableBackup(
  libraries: Array<{ id: string; dir: DirLike }>,
): Promise<{ name: string; backup: BackupFile } | null> {
  let best: { name: string; backup: BackupFile } | null = null;
  for (const { dir } of libraries) {
    for (const name of await listBackupNames(dir)) {
      if (best && name <= best.name) break;
      try {
        const text = await (await (await dir.getFileHandle(name)).getFile()).text();
        const backup = parseBackup(text);
        if (!hasUserData(backup)) continue;
        best = { name, backup };
        break;
      } catch {
        // unreadable or damaged: try the one before it
      }
    }
  }
  return best;
}

export async function desktopLibraries(): Promise<Array<{ id: string; dir: DirLike }>> {
  return (await desktopInvoke<string[]>('backup_libraries')).map((id) => ({ id, dir: desktopBackupDir(id) }));
}
