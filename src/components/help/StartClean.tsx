'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { withBasePath } from '@/lib/config/target';
import { countUnsyncedEdits } from '@/lib/localdb/signout';
import { logEvent } from '@/lib/log/appLog';
import { backupNow } from '@/lib/reset/backupNow';
import { startClean } from '@/lib/reset/startClean';

/**
 * The confirmed reset. Inline rather than a dialog, and with no app context, so the recovery
 * screen can use it when the rest of the app has stopped.
 */
export function StartClean() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unsent, setUnsent] = useState(0);
  const [note, setNote] = useState('');

  const ask = async () => {
    setOpen(true);
    setNote('');
    setUnsent(await countUnsyncedEdits().catch(() => 0));
  };

  const save = async () => {
    try {
      setNote((await backupNow()) ? 'Backup saved.' : 'There are no tasks stored on this device to back up.');
    } catch (error) {
      logEvent('backup-failed', { error });
      setNote('The backup could not be saved. Your tasks are unchanged.');
    }
  };

  const go = async () => {
    setBusy(true);
    try {
      await startClean();
      window.location.assign(withBasePath('/'));
    } catch (error) {
      logEvent('open-failed', { error });
      setNote('Start clean did not finish. Close other Tallyx windows and tabs, then try again.');
      setBusy(false);
    }
  };

  if (!open) return <Button variant="outline" onClick={() => void ask()}>Start clean…</Button>;
  return (
    <div role="group" aria-label="Start clean" className="space-y-3 rounded-md border border-destructive/40 p-3 text-sm">
      <p className="font-semibold">Start clean on this device?</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>Tallyx opens empty, with sorting, filters and colours reset. Your layout stays.</li>
        <li>Tasks kept only on this device are set aside, not deleted. You can switch back under Settings &gt; Where your tasks live.</li>
        <li>Tasks on a server are downloaded again.</li>
        <li>Your other devices keep all their tasks. To sync here again, join with a code from one of them.</li>
      </ul>
      {unsent > 0 && (
        <p role="alert" className="text-destructive">
          {unsent} {unsent === 1 ? 'change has' : 'changes have'} not reached the server and will be lost. Connect and let Tallyx sync first.
        </p>
      )}
      <p>Save a backup first.</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void save()} disabled={busy}>Save backup</Button>
        <Button variant="destructive" onClick={() => void go()} disabled={busy}>Start clean</Button>
        <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
      </div>
      {note && <p role="status">{note}</p>}
    </div>
  );
}
