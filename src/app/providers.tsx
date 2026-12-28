'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { Toaster } from '@/components/ui/sonner';
import { useState } from 'react';
import { ReminderNotifications } from '@/components/reminders/ReminderNotifications';
import { WhatsNewDialog } from '@/components/changelog/WhatsNewDialog';
import { createAppQueryClient } from '@/lib/queryClient';
import { LocalSyncProvider } from '@/components/providers/LocalSyncProvider';
import { FirstRunDisclaimer } from '@/components/legal/FirstRunDisclaimer';
import { ReportRuntime } from '@/components/report/ReportRuntime';
import { UpdateNotice } from '@/lib/desktop/UpdateNotice';
import { ProblemNotice } from '@/components/sync/ProblemNotice';
import { AppLogRuntime } from '@/components/help/AppLogRuntime';

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      createAppQueryClient()
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ReportRuntime />
      <AppLogRuntime />
      <LocalSyncProvider />
      {/* Above the page, not over it (see the component). */}
      <ProblemNotice />
      {children}
      <Toaster position="top-right" richColors closeButton />
      <ReminderNotifications />
      <WhatsNewDialog />
      <UpdateNotice />
      <FirstRunDisclaimer />
      <ReactQueryDevtools initialIsOpen={false} />
    </QueryClientProvider>
  );
}
