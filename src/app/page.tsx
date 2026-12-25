import { AppShell } from '@/components/layout/AppShell';
import { Providers } from './providers';
import { SessionExpiryWarning } from '@/components/session/SessionExpiryWarning';
import { AuthGate } from '@/components/session/AuthGate';

// `/` is a STATIC shell (OFFLINE_FIRST_WEB_PLAN Phase 5): no server-side session read, so the
// service worker can precache it with the build and the app opens with no network. The
// sign-in redirect moved to <AuthGate/>; the data behind it is still session-protected.
export default function RootPage() {
  return (
    <Providers>
      <AuthGate>
        <AppShell />
        <SessionExpiryWarning />
      </AuthGate>
    </Providers>
  );
}
