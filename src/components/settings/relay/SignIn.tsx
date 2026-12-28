'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { requestCode, verifyCode } from '@/lib/devsync/gate';

const INPUT = 'h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50';

/**
 * Email, then the 6-digit code sent to it. Asked once: the token it yields stays with this library
 * on this device and goes only to the relay that gave it.
 */
export function SignIn({ relayUrl, explain, onToken, onCancel }: {
  relayUrl: string;
  explain: string;
  onToken: (token: string) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!sent) {
        await requestCode(relayUrl, email);
        setSent(true);
      } else {
        await onToken(await verifyCode(relayUrl, email, code));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-3" method="post" action="#" data-testid="sign-in" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <p className="text-sm text-foreground">{explain}</p>
      <div className="space-y-1.5">
        <label htmlFor="sign-in-email" className="block text-sm font-medium text-foreground">Email</label>
        <input id="sign-in-email" type="email" required autoComplete="email" value={email} disabled={sent} onChange={(e) => setEmail(e.target.value)} className={INPUT} />
      </div>
      {sent && (
        <div className="space-y-1.5">
          <label htmlFor="sign-in-code" className="block text-sm font-medium text-foreground">6-digit code from the email</label>
          <input id="sign-in-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value)} className={INPUT} />
          <p className="text-muted-foreground" style={{ fontSize: '12px' }}>
            Nothing arrived? Check your spam folder. If you have asked for several codes, wait an hour and try again.
          </p>
        </div>
      )}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || (sent ? code.trim().length !== 6 : !email.trim())}>
          {busy && <Loader2 className="animate-spin" />}{sent ? 'Continue' : 'Email me a code'}
        </Button>
        {sent && <Button type="button" size="sm" variant="ghost" onClick={() => { setSent(false); setCode(''); setError(null); }}>Use another email</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
