'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { AlertTriangle, BellOff, X } from 'lucide-react';
import {
  dismissReminderWarning, howToAllowReminders, recheckReminderWarning, reminderWarning,
  reminderWarningTitle, requestReminderPermission, subscribeReminderWarning,
} from '@/lib/reminders/permission';
import { isSecondCopyFailure } from '@/lib/backup/desktopDir';
import { getActiveBackupManager, subscribeActiveBackupManager, type BackupManager } from '@/lib/backup/manager';
import { useEngineStatus, useRelayLine } from './SyncStatus';
import { syncProblem } from './syncProblem';
import { BackupOverdueNotice } from '@/components/backup/BackupOverdueNotice';

/** The last backup's error, and whether backups are a day behind. */
function useBackupProblem(): { error?: string; overdue: boolean } {
  const [manager, setManager] = useState<BackupManager | null>(getActiveBackupManager());
  const [error, setError] = useState(manager?.state.lastError);
  const [overdue, setOverdue] = useState(!!manager?.state.overdue);
  useEffect(() => {
    setManager(getActiveBackupManager());
    return subscribeActiveBackupManager(() => setManager(getActiveBackupManager()));
  }, []);
  useEffect(() => {
    const read = () => { setError(manager?.state.lastError); setOverdue(!!manager?.state.overdue); };
    read();
    return manager?.subscribe(read);
  }, [manager]);
  return { error, overdue };
}

/** How tall the warnings are, as `--notice-h`: a full-height screen is that much shorter. */
function useNoticeRoom(): (node: HTMLDivElement | null) => void {
  return useCallback((node: HTMLDivElement | null) => {
    const root = document.documentElement.style;
    if (!node) return;
    const measure = () => root.setProperty('--notice-h', `${node.offsetHeight}px`);
    measure();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    watch?.observe(node);
    return () => { watch?.disconnect(); root.removeProperty('--notice-h'); };
  }, []);
}

/** Sync, backup and reminder problems, on screen, with what to do. */
export function ProblemNotice() {
  const { engine, device, relay, status } = useEngineStatus();
  const line = useRelayLine(status, relay);
  const backup = useBackupProblem();
  const [dismissed, setDismissed] = useState('');
  const reminders = useSyncExternalStore(subscribeReminderWarning, reminderWarning, () => null);
  useEffect(() => {
    const look = () => void recheckReminderWarning().catch(() => {});
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, []);

  const sync = engine && !(device && !relay) ? syncProblem(status, relay ? line : null) : null;
  // Where this device keeps the tasks, a day without a backup gets its own notice, which says why.
  const overdue = device && backup.overdue;
  const text = sync?.text ?? (backup.error && !overdue
    ? (isSecondCopyFailure(backup.error) ? backup.error : `Your last backup failed. ${backup.error}`)
    : null);
  const room = useNoticeRoom();
  // A problem that went away and came back is shown again.
  useEffect(() => {
    if (!text) setDismissed('');
  }, [text]);
  const shown = !!text && text !== dismissed;
  if (!shown && !overdue && !reminders) return null;

  // In the flow of the page, above it, so a warning never covers a control.
  return (
    <div ref={room} className="mx-auto flex w-full max-w-xl flex-col gap-2 p-2">
      {reminders && (
        <div
          role="alert"
          data-testid="reminders-notice"
          className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-popover p-3 text-sm text-popover-foreground shadow-lg"
        >
          <BellOff aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <div className="min-w-0 flex-1">
            <p>{reminderWarningTitle(reminders)}</p>
            <p className="mt-1">{howToAllowReminders()}</p>
            {reminders === 'default' && (
              <button type="button" className="mt-1 underline" onClick={() => void requestReminderPermission().catch(() => {}).then(recheckReminderWarning)}>
                Allow notifications
              </button>
            )}
          </div>
          <button type="button" aria-label="Dismiss reminders warning" onClick={dismissReminderWarning}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {overdue && <BackupOverdueNotice />}
      {shown && (
        <div
          role="alert"
          data-testid="problem-notice"
          className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-popover p-3 text-sm text-popover-foreground shadow-lg"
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
      )}
    </div>
  );
}
