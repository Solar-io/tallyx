'use client';

import { useEffect, useState } from 'react';
import { FolderX } from 'lucide-react';
import { getActiveBackupManager, subscribeActiveBackupManager, type BackupManager } from '@/lib/backup/manager';

/** True when a chosen backup folder cannot be written until the user lets the browser back in. */
export function isBackupPaused(m: BackupManager | null): boolean {
  return !!m && m.state.mode === 'native' && m.state.permission === 'prompt';
}

/** "Backups paused" chip for the app chrome. One click asks the browser for the folder again. */
export function BackupPausedChip({ collapsed }: { collapsed?: boolean }) {
  const [manager, setManager] = useState<BackupManager | null>(getActiveBackupManager());
  const [paused, setPaused] = useState(isBackupPaused(manager));

  useEffect(() => subscribeActiveBackupManager(() => setManager(getActiveBackupManager())), []);

  useEffect(() => {
    setPaused(isBackupPaused(manager));
    if (!manager) return;
    return manager.subscribe(() => setPaused(isBackupPaused(manager)));
  }, [manager]);

  if (!manager || !paused) return null;
  return (
    <button
      type="button"
      data-testid="backup-paused-chip"
      onClick={() => void manager.reconnect()}
      title="Backups paused: click to reconnect the backup folder"
      aria-label="Backups paused, reconnect the backup folder"
      className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-[5px] bg-amber-500/15 px-2 py-1 text-[11px] text-amber-100 hover:bg-amber-500/25 dark:text-amber-400"
    >
      <FolderX className="h-3.5 w-3.5 flex-shrink-0" />
      {!collapsed && <span className="truncate">Backups paused. Reconnect</span>}
    </button>
  );
}
