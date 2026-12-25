'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useGuardedSignOut } from './useGuardedSignOut';
import { createAuthClient, hasEmailCodeHint } from '@/lib/auth/client';
import { Button } from '@/components/ui/button';
import { LogOut } from 'lucide-react';

interface LogoutButtonProps {
  variant?: 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';
  size?: 'default' | 'sm' | 'lg' | 'icon';
  showIcon?: boolean;
  className?: string;
}

export function LogoutButton({
  variant = 'ghost',
  size = 'default',
  showIcon = true,
  className,
}: LogoutButtonProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const guard = useGuardedSignOut();

  const handleLogout = async () => {
    setLoading(true);
    setError(null);
    // Refuses (and asks) while this device holds edits the server does not have.
    await guard.request(async () => {
      const { error: signOutError } = await createAuthClient().auth.signOut();
      // On an email-code server the cookie is HttpOnly, so a failed logout call leaves the user
      // signed in: stay here and let them retry instead of navigating as if it worked.
      if (signOutError && hasEmailCodeHint()) {
        setError('Could not sign out. Check your connection and try again.');
        setLoading(false);
        return;
      }
      router.push('/login');
      router.refresh();
    }, () => setLoading(false));
  };

  return (
    <>
      {guard.dialog}
      <Button
      variant={variant}
      size={size}
      onClick={handleLogout}
      disabled={loading}
      className={className}
    >
      {showIcon && <LogOut className="h-4 w-4 mr-2" />}
      {loading ? 'Signing out...' : 'Sign out'}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
