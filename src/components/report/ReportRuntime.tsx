'use client';

import { useEffect } from 'react';
import { installErrorTap } from '@/lib/report/errorTap';
import { flushReports } from '@/lib/report/report';
import { reportSettings } from '@/lib/report/settings';

/** Keeps the last few errors for a report, and sends reports that were waiting for the server. */
export function ReportRuntime() {
  useEffect(() => {
    const stop = installErrorTap(window);
    const settings = reportSettings();
    const flush = () => {
      if (settings) void flushReports(settings).catch(() => {});
    };
    flush();
    window.addEventListener('online', flush);
    return () => {
      window.removeEventListener('online', flush);
      stop();
    };
  }, []);
  return null;
}
