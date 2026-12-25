'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, X } from 'lucide-react';
import { getActiveBackupManager, subscribeActiveBackupManager, type BackupManager } from '@/lib/backup/manager';
import { useEngineStatus, useRelayLine } from './SyncStatus';
import { syncProblem } from './syncProblem';

function useBackupError(): string | undefined {
  const [manager, setManager] = useState<BackupManager | null>(getActiveBackupManager());
  const [error, setError] = useState(manager?.state.lastError);
  useEffect(() => {
    setManager(getActiveBackupManager());
    return subscribeActiveBackupManager(() => setManager(getActiveBackupManager()));
  }, []);
  useEffect(() => {
    setError(manager?.state.lastError);
    return manager?.subscribe(() => setError(manager.state.lastError));
  }, [manager]);
  return error;
}

/** Sync and backup failures, on screen, with what to do. */
export function ProblemNotice() {
  const { engine, device, relay, status } = useEngineStatus();
  const line = useRelayLine(status, relay);
  const backupError = useBackupError();
  const [dismissed, setDismissed] = useState('');

  const sync = engine && !(device && !relay) ? syncProblem(status, relay ? line : null) : null;
  const text = sync?.text ?? (backupError ? `Your last backup failed. ${backupError}` : null);
  // A problem that went away and came back is shown again.
  useEffect(() => {
    if (!text) setDismissed('');
  }, [text]);
  if (!text || text === dismissed) return null;

  return (
    <div
      role="alert"
      data-testid="problem-notice"
      className="fixed inset-x-2 bottom-20 z-40 mx-auto flex max-w-xl items-start gap-2 rounded-md border border-amber-500/40 bg-popover p-3 text-sm text-popover-foreground shadow-lg md:bottom-4"
    >
      <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
      <div className="min-w-0 flex-1">
        <p>{text}</p>
        <p className="mt-1 flex gap-3">
          {sync?.retry && (
            <button type="button" className="underline" onClick={() => void engine?.kick('manual')}>Retry</button>
          )}
          <Link className="underline" href={sync ? '/settings/help' : '/settings/backup'}>
            {sync ? 'Help' : 'Backup settings'}
          </Link>
        </p>
      </div>
      <button type="button" aria-label="Dismiss" onClick={() => setDismissed(text)}>
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
