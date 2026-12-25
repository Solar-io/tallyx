'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { acceptDisclaimer, disclaimerAccepted } from '@/lib/disclaimer';
import { DisclaimerText } from './DisclaimerText';

/**
 * The first-run notice. A card, not a modal: the tasks behind it stay usable, and it stays until
 * it is accepted.
 */
export function FirstRunDisclaimer() {
  const [show, setShow] = useState(false);
  useEffect(() => setShow(!disclaimerAccepted()), []);
  if (!show) return null;
  return (
    <section
      aria-labelledby="disclaimer-title"
      data-testid="first-run-disclaimer"
      className="fixed bottom-4 right-4 z-50 flex max-h-[60vh] w-[min(24rem,calc(100vw-2rem))] flex-col rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg"
    >
      <h2 id="disclaimer-title" className="mb-2 text-sm font-semibold">About using Tallyx</h2>
      <div className="min-h-0 overflow-y-auto">
        <DisclaimerText />
      </div>
      <div className="mt-3">
        <Button
          size="sm"
          onClick={() => {
            acceptDisclaimer();
            setShow(false);
          }}
        >
          I understand
        </Button>
      </div>
    </section>
  );
}
