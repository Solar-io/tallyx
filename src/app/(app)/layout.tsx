import { Providers } from '../providers';
import { SessionExpiryWarning } from '@/components/session/SessionExpiryWarning';

// NOTE: <SessionRefreshManager /> was removed here. It unconditionally called
// `refreshSession()` on mount and every 5 minutes with NO expiry check, from the
// browser — racing the server's own refresh and rotating tokens that still had
// ~55 minutes of life. It is redundant: `createBrowserClient` already sets
// `autoRefreshToken: true`, so supabase-js refreshes on its own, conditionally.
// See docs/TASKS.md ("client-side refresher").
export default function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Providers>
      {children}
      <SessionExpiryWarning />
    </Providers>
  );
}
