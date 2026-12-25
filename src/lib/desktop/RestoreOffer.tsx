'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { getActiveBackupManager, subscribeActiveBackupManager } from '@/lib/backup/manager';
import type { BackupFile } from '@/lib/backup/snapshot';
import { getActiveEngine } from '@/lib/localdb/engine';
import { restoreMessage } from '@/lib/backup/restoreMessage';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import { isDesktop } from './bridge';
import { restorableFor, type OfferStore } from './offer';

/** Desktop app: if it opened empty and this computer holds backups, offer to bring them back. */
export function RestoreOffer() {
  const [backup, setBackup] = useState<BackupFile | null>(null);

  useEffect(() => {
    if (!isDesktop()) return;
    let looked = false;
    const look = () => {
      // the engine is published just after the backup manager
      queueMicrotask(() => {
        const engine = getActiveEngine();
        if (looked || !getActiveBackupManager() || engine?.backend !== 'device') return;
        looked = true;
        void restorableFor(engine.store as unknown as OfferStore)
          .then((found) => { if (found) setBackup(found); })
          .catch((e) => console.warn('[desktop] could not look for backups:', e));
      });
    };
    const stop = subscribeActiveBackupManager(look);
    look();
    return () => { stop(); };
  }, []);

  const restore = async (chosen: BackupFile) => {
    const engine = getActiveEngine();
    if (engine?.backend !== 'device') return;
    try {
      const r = await restoreBackupLocal((engine.store as unknown as OfferStore).deviceDb, chosen);
      engine.localWrite();
      const m = restoreMessage(r);
      if (m.ok) toast.success(`Restored ${r.inserted.tasks} tasks`);
      else toast.error(m.title, { description: m.description });
    } catch (e) {
      toast.error('Restore failed', { description: e instanceof Error ? e.message : 'Please try again.' });
    }
  };

  return (
    <AlertDialog open={backup !== null} onOpenChange={(open) => { if (!open) setBackup(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Restore your tasks?</AlertDialogTitle>
          <AlertDialogDescription>
            {backup && `Tallyx is empty, but this computer has a backup from ${new Date(backup.capturedAt).toLocaleString()} with ${backup.tasks.length} tasks and ${backup.categories.length} lists.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not now</AlertDialogCancel>
          <AlertDialogAction onClick={() => { if (backup) void restore(backup); }}>Restore</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
