'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { StartClean } from '@/components/help/StartClean';
import { formatLogEntry, readLog, type LogEntry } from '@/lib/log/appLog';
import { saveLog } from '@/lib/log/saveLog';

const HEADING = {
  fontFamily: "Georgia, 'Times New Roman', serif",
  fontSize: '19px',
  fontWeight: 300,
  textTransform: 'lowercase',
  letterSpacing: '-0.01em',
} as const;

export default function HelpPage() {
  const [log, setLog] = useState<LogEntry[]>([]);
  // Read after mount: the static page is built without a browser.
  useEffect(() => setLog(readLog().reverse()), []);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-foreground" style={HEADING}>help and repair</h2>
        <p className="mt-1 text-muted-foreground" style={{ fontSize: '13px' }}>
          If something is wrong: reload Tallyx, check the log below, then restore a backup (Backup &amp; Restore) or start clean.
        </p>
        <p className="mt-1 text-muted-foreground" style={{ fontSize: '13px' }}>
          Where this device keeps your tasks, Tallyx warns you when no backup has succeeded for more than a day. The
          warning clears by itself after the next good one; Backup &amp; Restore shows what is wrong.
        </p>
      </div>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Log</h3>
        <p className="text-sm text-muted-foreground">What went wrong and when. It holds no task text, codes or keys.</p>
        <pre data-testid="app-log" className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border p-2 text-xs">
          {log.length ? log.map(formatLogEntry).join('\n') : 'Nothing logged yet.'}
        </pre>
        <div className="flex gap-2">
          <Button variant="outline" onClick={saveLog}>Save log</Button>
          <Button variant="ghost" onClick={() => setLog(readLog().reverse())}>Refresh</Button>
        </div>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Start clean</h3>
        <p className="text-sm text-muted-foreground">For when the app on this device is stuck or shows the wrong things.</p>
        <StartClean />
      </section>
    </div>
  );
}
