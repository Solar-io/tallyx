'use client';

import { useEffect } from 'react';
import { logEvent } from '@/lib/log/appLog';

/** Records the start of the app and errors nothing else caught. */
export function AppLogRuntime() {
  useEffect(() => {
    logEvent('app-started');
    const onError = (e: ErrorEvent) => logEvent('uncaught-error', { error: e.error });
    const onRejection = (e: PromiseRejectionEvent) => logEvent('uncaught-error', { error: e.reason });
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
  return null;
}
