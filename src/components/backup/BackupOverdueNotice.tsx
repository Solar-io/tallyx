'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Clock, X } from 'lucide-react';
import { isSecondCopyFailure } from '@/lib/backup/desktopDir';
import { getActiveBackupManager, subscribeActiveBackupManager, type BackupManager, type BackupState } from '@/lib/backup/manager';

function useBackupState(): { manager: BackupManager | null; state: BackupState | null } {
  const [manager, setManager] = useState<BackupManager | null>(getActiveBackupManager());
  const [state, setState] = useState<BackupState | null>(manager?.state ?? null);
  useEffect(() => {
    setManager(getActiveBackupManager());
    return subscribeActiveBackupManager(() => setManager(getActiveBackupManager()));
  }, []);
  useEffect(() => {
    setState(manager?.state ?? null);
    return manager?.subscribe(() => setState(manager.state));
  }, [manager]);
  return { manager, state };
}

/** Why the last attempts did not succeed, when we know. */
export function overdueReason(state: BackupState): string | undefined {
  if (state.permission === 'prompt') return 'The backup folder needs to be reconnected.';
  if (state.lastError) return state.lastError;
  if (state.mode === 'none') return state.supportsPicker ? 'No backup folder is chosen.' : 'Backups are unavailable in this browser.';
  return undefined;
}

export function overdueText(state: BackupState): string | null {
  if (!state.overdue) return null;
  const at = state.overdue.lastOkAt;
  // A downloaded file is not counted (nor is a file saved from the iPhone): the warning is about the
  // automatic copies, so with none set up it must not claim that nothing was ever saved.
  const off = state.mode === 'none' || state.permission === 'prompt';
  const when = at ? new Date(at).toLocaleString() : undefined;
  const second = !!state.lastError && isSecondCopyFailure(state.lastError);
  const head = second
    ? (when ? `Your second folder has had no copy for over a day. The last one reached it on ${when}.` : 'No copy has reached your second folder yet.')
    : when
      ? `No backup for over a day. The last good one was ${when}.`
      : off ? 'Automatic backup is off.' : 'Your tasks have not been backed up yet.';
  const why = overdueReason(state);
  return why ? `${head} ${why}` : head;
}

/**
 * The day-old-backup warning (lib/backup/health). It goes by itself after a success. Dismissing it
 * lasts until the window is next opened, so a long-running hidden app still shows it.
 */
export function BackupOverdueNotice() {
  const { manager, state } = useBackupState();
  const [dismissed, setDismissed] = useState(false);
  const text = state ? overdueText(state) : null;

  useEffect(() => {
    if (!text) setDismissed(false);
  }, [text]);
  useEffect(() => {
    const shown = () => { if (document.visibilityState === 'visible') setDismissed(false); };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, []);

  if (!manager || !state || !text || dismissed) return null;

  // Both need the click itself: the browser asks for folder access only on a gesture.
  const backUp = () => void (state.permission === 'prompt' ? manager.reconnect() : manager.run(true));

  return (
    <div
      role="status"
      data-testid="backup-overdue-notice"
      className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-popover p-3 text-sm text-popover-foreground shadow-lg"
    >
      <Clock aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
      <div className="min-w-0 flex-1">
        <p>{text}</p>
        <p className="mt-1 flex gap-3">
          {state.mode !== 'none' && (
            <button type="button" className="underline" disabled={state.running} onClick={backUp}>Back up now</button>
          )}
          <Link className="underline" href="/settings/backup">Backup settings</Link>
        </p>
      </div>
      <button type="button" aria-label="Dismiss backup warning" onClick={() => setDismissed(true)}>
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
