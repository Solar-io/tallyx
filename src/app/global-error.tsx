'use client';

import './globals.css';
import { RecoveryScreen } from '@/components/help/RecoveryScreen';

/** For a failure in the root layout itself, so it brings its own document. */
export default function GlobalError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body className="bg-background text-foreground">
        <RecoveryScreen error={error} retry={reset} />
      </body>
    </html>
  );
}
