'use client';

import { useState } from 'react';
import { FileSpreadsheet, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { buildTaskCsv, taskCsvName } from '@/lib/backup/spreadsheet';
import { isDesktop } from '@/lib/desktop/bridge';
import { getActiveEngine } from '@/lib/localdb/engine';
import { logEvent } from '@/lib/log/appLog';
import { saveTextFile } from '@/lib/saveFile';

/** Every task as one CSV, built from the copy on this device, so it needs no server. */
export function SpreadsheetExport() {
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      const rows = await getActiveEngine()?.store.snapshot();
      if (!rows) {
        toast.error('Your tasks are still loading. Try again in a moment.');
        return;
      }
      const name = taskCsvName(new Date());
      saveTextFile(name, buildTaskCsv(rows), 'text/csv;charset=utf-8');
      // The Mac app says so itself, once the file is there.
      if (!isDesktop()) toast.success(`Saved ${name} to your downloads`);
    } catch (error) {
      logEvent('backup-failed', { error });
      toast.error('Could not make the CSV file');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><FileSpreadsheet className="h-5 w-5" />Export to a spreadsheet</CardTitle>
        <CardDescription>
          One CSV file with every task, list, tag, date and note, for Numbers, Excel, Google Sheets or another app.
          It is not encrypted. To get your tasks back into Tallyx, a backup below is the better copy.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button onClick={() => void save()} disabled={busy}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileSpreadsheet className="mr-2 h-4 w-4" />}
          Export CSV
        </Button>
      </CardContent>
    </Card>
  );
}
