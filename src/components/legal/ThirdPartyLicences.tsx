'use client';

import { useState } from 'react';
import { withBasePath } from '@/lib/config/target';

/** The licence texts of the software in this app (scripts/gen-licences.mjs), loaded when asked for. */
export function ThirdPartyLicences() {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function load() {
    if (text !== null) return;
    setFailed(false);
    try {
      const res = await fetch(withBasePath('/third-party-licences.txt'));
      if (!res.ok) throw new Error(String(res.status));
      setText(await res.text());
    } catch {
      setFailed(true);
    }
  }

  return (
    <details onToggle={(e) => { if (e.currentTarget.open) void load(); }}>
      <summary className="cursor-pointer text-sm font-semibold">Third-party licences</summary>
      {text !== null ? (
        <pre className="mt-3 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words text-xs text-muted-foreground">
          {text}
        </pre>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">
          {failed ? 'The licence texts could not be loaded. Close and open this again when you are online.' : 'Loading…'}
        </p>
      )}
    </details>
  );
}
