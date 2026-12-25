'use client';

import { RecoveryScreen } from '@/components/help/RecoveryScreen';

export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  return <RecoveryScreen error={error} retry={reset} />;
}
