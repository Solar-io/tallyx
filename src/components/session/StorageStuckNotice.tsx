'use client';

import { toast } from 'sonner';
import { ReportProblemButton } from '@/components/report/ReportProblemDialog';
import { Button } from '@/components/ui/button';
import { isDesktop } from '@/lib/desktop/bridge';
import { saveLog } from '@/lib/log/saveLog';

/**
 * Shown when opening Tallyx waits on storage that fails or stays silent. It reads no stored data
 * and offers nothing that erases any: the storage may only be slow.
 */
export function StorageStuckNotice() {
  const app = isDesktop();
  const where = app ? 'app' : 'browser';
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-5">
      <div
        role="alert"
        data-testid="storage-stuck"
        className="w-full max-w-md rounded-lg border border-border/70 bg-background px-6 py-6 text-sm"
      >
        <h1 className="text-base font-semibold text-foreground">Tallyx cannot open yet</h1>
        <p className="mt-2 text-muted-foreground">
          {app ? 'This app’s storage' : 'This browser’s storage'} is not answering. Tallyx keeps your tasks there, so it
          has to wait for it. Nothing has been deleted, and if the storage answers, Tallyx opens by itself.
        </p>
        <p className="mt-4 font-medium text-foreground">Try these in order:</p>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-muted-foreground">
          <li>Reload.</li>
          <li>Quit the {where} completely and open it again. If that does not help, restart the computer or phone.</li>
          <li>Free up disk space: storage can stop answering when the disk is nearly full.</li>
          {!app && (
            <li>
              Try another browser. It will not show the tasks kept in this one, unless you restore them there from a
              backup file.
            </li>
          )}
        </ol>
        <p className="mt-3 text-muted-foreground">
          Do not clear {app ? 'the app’s data' : 'this site’s data or your browsing data'}: that can erase your tasks.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => window.location.reload()}>Reload</Button>
          <ReportProblemButton onSent={(message) => toast.success(message, { duration: 30_000 })} />
          <Button size="sm" variant="outline" onClick={saveLog}>Save log</Button>
        </div>
      </div>
    </main>
  );
}
