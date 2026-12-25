'use client';

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clearLocalDataForSignOut } from '@/lib/localdb/signout';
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

/**
 * Sign-out that cannot silently destroy unsent edits (OFFLINE_FIRST_WEB_PLAN Phase 4).
 *
 * `request(finish)` clears the local copy only when every edit has reached the server, then runs
 * `finish` (the real sign-out). With unsent edits it clears nothing and opens a dialog instead;
 * "Sign out and discard" is the only way through. `request` resolves false when it stopped to ask
 * (the caller can re-enable its button) and true once `finish` ran.
 */
export function useGuardedSignOut() {
  const queryClient = useQueryClient();
  const [unsynced, setUnsynced] = useState<number | null>(null);
  const pending = useRef<(() => Promise<void>) | null>(null);
  const onCancel = useRef<(() => void) | null>(null);

  const request = async (finish: () => Promise<void>, cancelled?: () => void): Promise<boolean> => {
    const result = await clearLocalDataForSignOut(queryClient);
    if (!result.cleared) {
      pending.current = finish;
      onCancel.current = cancelled ?? null;
      setUnsynced(result.unsynced);
      return false;
    }
    await finish();
    return true;
  };

  const plural = unsynced === 1 ? '' : 's';
  const dialog = (
    <AlertDialog
      open={unsynced !== null}
      onOpenChange={(open) => {
        if (!open) {
          setUnsynced(null);
          onCancel.current?.();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Changes have not synced yet</AlertDialogTitle>
          <AlertDialogDescription>
            {unsynced} change{plural} made on this device {unsynced === 1 ? 'has' : 'have'} not reached the server.
            Signing out now discards {unsynced === 1 ? 'it' : 'them'} for good. Stay signed in and go back online to
            let {unsynced === 1 ? 'it' : 'them'} sync.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Stay signed in</AlertDialogCancel>
          <AlertDialogAction
            onClick={async () => {
              const finish = pending.current;
              onCancel.current = null; // closing the dialog here is not a cancel
              setUnsynced(null);
              await clearLocalDataForSignOut(queryClient, { discardUnsynced: true });
              await finish?.();
            }}
          >
            Sign out and discard
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { request, dialog };
}
