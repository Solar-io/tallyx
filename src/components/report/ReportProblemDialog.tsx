'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { recentErrors } from '@/lib/report/errorTap';
import { setReportHold } from '@/lib/report/hold';
import { diagnostics, reportText, sendReport, type ReportKind } from '@/lib/report/report';
import { reportSettings, type ReportSettings } from '@/lib/report/settings';

const FIELD = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';

/** The report form. A build without settings has no Send button, only "Copy report text". */
function ReportForm({ settings, onSent }: { settings: ReportSettings | null; onSent?: (message: string) => void }) {
  const [kind, setKind] = useState<ReportKind>('bug');
  const [notes, setNotes] = useState('');
  const [email, setEmail] = useState('');
  const [errors] = useState(recentErrors);
  const [includeErrors, setIncludeErrors] = useState(true);
  const [status, setStatus] = useState('');
  const [copyText, setCopyText] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  // The result is under the fold of a small window: bring it into view.
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (status) result.current?.scrollIntoView?.({ block: 'nearest' });
  }, [status, copyText]);

  useEffect(() => {
    if (sent) return;
    setReportHold(true);
    return () => setReportHold(false);
  }, [sent]);

  const facts = diagnostics(includeErrors ? errors : []);
  const input = { kind, notes, email: settings ? email : '', diagnostics: facts };

  const copy = async () => {
    const text = reportText(input);
    try {
      await navigator.clipboard.writeText(text);
      setCopyText('');
      setStatus('Copied.');
    } catch {
      setCopyText(text);
      setStatus('Could not reach the clipboard. Select the text below and copy it.');
    }
  };

  const send = async () => {
    if (!settings) return;
    if (!notes.trim()) return setStatus('Say what happened first.');
    setSending(true);
    setStatus('Sending...');
    try {
      const out = await sendReport(input, settings);
      setStatus(out.message);
      setSent(out.ok);
      if (out.ok) onSent?.(out.message);
    } catch {
      setStatus('Could not send the report. Use Copy report text to keep it.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-3">
      <label className="block space-y-1 text-sm">
        <span>Type</span>
        <select className={FIELD} value={kind} onChange={(e) => setKind(e.target.value as ReportKind)}>
          <option value="bug">A problem</option>
          <option value="feature">An idea</option>
        </select>
      </label>
      <label className="block space-y-1 text-sm">
        <span>What happened?</span>
        <textarea className={`${FIELD} min-h-24`} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {settings && (
        <label className="block space-y-1 text-sm">
          <span>Email (optional)</span>
          <input type="email" className={FIELD} value={email} onChange={(e) => setEmail(e.target.value)} />
          <span className="block text-xs text-muted-foreground">Only used to follow up on this report.</span>
        </label>
      )}
      {errors.length > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={includeErrors} onChange={(e) => setIncludeErrors(e.target.checked)} />
          Include recent errors ({errors.length}): their type and place in the code, not their messages
        </label>
      )}
      <div className="space-y-1 text-sm">
        <p className="font-medium">
          {settings ? 'Sent with what you write above:' : 'Copied with what you write above:'}
        </p>
        <pre data-testid="report-attached" className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-2 text-xs">
          {JSON.stringify(facts, null, 2)}
        </pre>
        <p className="text-xs text-muted-foreground">
          Your tasks are not attached and no screenshot is taken.
          {!settings && ' This copy of Tallyx cannot send reports, so nothing leaves your device.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {settings && !sent && <Button size="sm" onClick={() => void send()} disabled={sending}>Send</Button>}
        <Button size="sm" variant={settings ? 'ghost' : 'default'} onClick={() => void copy()}>Copy report text</Button>
      </div>
      <div ref={result} className="space-y-3">
        <p role="status" className="text-sm">{status}</p>
        {copyText && <textarea readOnly aria-label="Report text" className={`${FIELD} min-h-32`} value={copyText} onFocus={(e) => e.target.select()} />}
      </div>
    </div>
  );
}

export function ReportProblemButton({ settings = reportSettings(), onSent }: {
  settings?: ReportSettings | null;
  /** For a screen that goes away once the report is sent, taking the form's own message with it. */
  onSent?: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Report a problem</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[540px]">
          <DialogTitle>Report a problem</DialogTitle>
          <DialogDescription>Tell us about a problem or an idea.</DialogDescription>
          <ReportForm settings={settings} onSent={onSent} />
        </DialogContent>
      </Dialog>
    </>
  );
}
