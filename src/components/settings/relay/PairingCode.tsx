'use client';

import { isDesktop } from '@/lib/desktop/bridge';
import { useEffect, useState } from 'react';
import { Check, Copy, EyeOff, Loader2, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { QrCode } from './QrCode';

/**
 * The pairing panel (B2_DESIGN section 3, "Showing the code"). The code is the library key, so it
 * stays hidden until asked for, lives only in this component's state, and is dropped on Hide or
 * when the panel closes. It never goes into a URL, a log, a title or a data attribute.
 */
export function PairingCode({
  load,
  initialCode,
  onClose,
  hostNote,
}: {
  /** Reads the code on request. */
  load: () => Promise<string>;
  /** Just turned on: show this code straight away. */
  initialCode?: string;
  onClose?: () => void;
  /** This computer hosts the library: say when the other devices can sync. */
  hostNote?: boolean;
}) {
  const [code, setCode] = useState<string | null>(initialCode ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const show = async () => {
    setLoading(true);
    setError(null);
    try {
      setCode(await load());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The code could not be read');
    } finally {
      setLoading(false);
    }
  };

  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setError(`Copying is blocked ${isDesktop() ? 'on this Mac' : 'in this browser'}. Select the code and copy it instead.`);
    }
  };

  const groups = code ? code.split('-') : [];

  return (
    <div className="rounded-md bg-muted/50 p-4 space-y-3" data-testid="pairing-panel">
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">Add another device</p>
        <p className="text-muted-foreground" style={{ fontSize: '13px' }}>
          On the other device, open Tallyx, go to Settings › Where your tasks live › I already use Tallyx, then scan
          this QR code, or paste or type the code. {hostNote
            ? 'Keep this Mac awake with Tallyx open whenever they should sync.'
            : 'Keep Tallyx open here until it has your tasks.'}
        </p>
      </div>

      <p className="flex items-start gap-2 text-amber-800 dark:text-amber-300" style={{ fontSize: '13px' }}>
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>Anyone with this code can read and change your tasks. Only enter it on your own devices.</span>
      </p>

      {code ? (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="self-center rounded-md border border-border/70 p-2 sm:self-start" style={{ background: '#ffffff' }}>
            <QrCode value={code} label="QR code holding the pairing code" />
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <p className="text-muted-foreground mb-1.5" style={{ fontSize: '12px' }} id="recovery-code-label">Recovery code</p>
              <div
                data-testid="recovery-code"
                aria-labelledby="recovery-code-label"
                className="inline-grid grid-cols-4 gap-x-5 gap-y-1.5 select-all rounded-md border border-border/70 bg-background px-4 py-3 text-foreground"
                style={{ fontFamily: 'var(--font-mono)', fontSize: '15px', letterSpacing: '0.06em', fontVariantNumeric: 'tabular-nums' }}
              >
                {groups.map((g, i) => <span key={i}>{g}</span>)}
              </div>
            </div>
            <p className="text-muted-foreground" style={{ fontSize: '12px' }}>
              This code adds devices. It is not a backup: if you lose every device, your tasks can be gone for good, so
              keep a backup too.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void copy()}>
                {copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy code'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setCode(null); onClose?.(); }}>
                <EyeOff />Hide code
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void show()} disabled={loading}>
            {loading && <Loader2 className="animate-spin" />}Show code
          </Button>
          {onClose && <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>}
        </div>
      )}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </div>
  );
}
