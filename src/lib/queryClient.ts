import { MutationCache, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { logEvent } from '@/lib/log/appLog';
import { problemText } from '@/lib/problemText';

/**
 * The app's React Query client. `networkMode: 'always'` matters for offline use: reads and
 * writes go to the local IndexedDB copy, which needs no network, but React Query's default
 * ('online') PAUSES every query and mutation while the browser is offline, so an offline edit
 * would hang with the input disabled.
 */
export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    // Every failed save is logged, and shown when the mutation has no message of its own.
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        logEvent('save-failed', { error });
        if (!mutation.options.onError) toast.error(problemText(error));
      },
    }),
    defaultOptions: {
      queries: {
        networkMode: 'always',
        staleTime: 1000 * 60 * 2, // 2 minutes
        gcTime: 1000 * 60 * 5, // 5 minutes
        retry: 1,
        refetchOnWindowFocus: true,
      },
      mutations: {
        networkMode: 'always',
        retry: 1,
      },
    },
  });
}
