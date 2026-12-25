'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { logEvent } from '@/lib/log/appLog';
import { saveLog } from '@/lib/log/saveLog';
import { backupNow } from '@/lib/reset/backupNow';
import { StartClean } from './StartClean';

/** Shown instead of a blank page when a screen throws. Uses nothing from the app that broke. */
export function RecoveryScreen({ error, retry }: { error: Error; retry: () => void }) {
  const [note, setNote] = useState('');
  useEffect(() => {
    logEvent('screen-crashed', { error });
  }, [error]);

  const backup = async () => {
    try {
      setNote((await backupNow()) ? 'Backup saved.' : 'There are no tasks stored on this device to back up.');
    } catch (e) {
      logEvent('backup-failed', { error: e });
      setNote('The backup could not be saved. Reload Tallyx and try again.');
    }
  };

  return (
    <main className="mx-auto max-w-lg space-y-4 p-6 text-sm">
      <h1 className="text-lg font-semibold">Tallyx stopped working</h1>
      <p>Your tasks have not been deleted. Try these in order.</p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>Try again, or reload.</li>
        <li>Save a backup and the log.</li>
        <li>If it still fails, start clean.</li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button onClick={retry}>Try again</Button>
        <Button variant="outline" onClick={() => window.location.reload()}>Reload</Button>
        <Button variant="outline" onClick={() => void backup()}>Save backup</Button>
        <Button variant="outline" onClick={saveLog}>Save log</Button>
      </div>
      {note && <p role="status">{note}</p>}
      <StartClean />
    </main>
  );
}
