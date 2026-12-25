'use client';

import { useEffect, useState, useCallback } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { createClient } from '@/lib/supabase/client';
import { hasEmailCodeHint, hasNoLoginHint } from '@/lib/auth/client';
import { isDeviceMode } from '@/lib/localdb/device/mode';
import { IS_STATIC_TARGET } from '@/lib/config/target';

const WARNING_BEFORE_MS = 5 * 60 * 1000; // Show warning 5 minutes before expiry

export function SessionExpiryWarning() {
  const [timeLeft, setTimeLeft] = useState<number | null>(null);
  const [showWarning, setShowWarning] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const checkSessionExpiry = useCallback(async () => {
    if (isDeviceMode()) return; // no session in a device library
    if (IS_STATIC_TARGET) return; // no Supabase session in the static build
    if (hasEmailCodeHint() || hasNoLoginHint()) return; // neither has a session that expires
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();

      if (!session?.access_token) {
        setShowWarning(false);
        return;
      }

      // Decode JWT payload to get expiration time
      const parts = session.access_token.split('.');
      if (parts.length !== 3) {
        setShowWarning(false);
        return;
      }

      const payload = JSON.parse(atob(parts[1]));
      const expiresAt = (payload.exp || 0) * 1000;
      const timeRemaining = expiresAt - Date.now();

      if (timeRemaining > 0 && timeRemaining < WARNING_BEFORE_MS && !dismissed) {
        setTimeLeft(Math.ceil(timeRemaining / 1000));
        setShowWarning(true);
      } else if (timeRemaining <= 0) {
        setShowWarning(false);
        setTimeLeft(null);
      } else {
        setShowWarning(false);
        setDismissed(false);
      }
    } catch (error) {
      console.warn('[SessionExpiryWarning] Failed to check session expiry:', error);
      setShowWarning(false);
    }
  }, [dismissed]);

  useEffect(() => {
    checkSessionExpiry();
    const interval = setInterval(checkSessionExpiry, 10000);
    return () => clearInterval(interval);
  }, [checkSessionExpiry]);

  // Update countdown timer every second
  useEffect(() => {
    if (!showWarning || timeLeft === null) return;

    if (timeLeft <= 0) {
      setShowWarning(false);
      return;
    }

    const timer = setTimeout(() => {
      setTimeLeft(timeLeft - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [timeLeft, showWarning]);

  if (!showWarning || timeLeft === null) {
    return null;
  }

  const minutes = Math.floor(timeLeft / 60);
  const seconds = timeLeft % 60;

  return (
    <div className="fixed bottom-4 right-4 w-full max-w-md z-50">
      <Alert variant="destructive" className="border-amber-600 bg-amber-50 dark:bg-amber-950">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        <AlertTitle className="text-amber-900 dark:text-amber-100">
          Session Expiring Soon
        </AlertTitle>
        <AlertDescription className="text-amber-800 dark:text-amber-200 mt-2">
          <p className="mb-2">
            Your session will expire in {minutes}m {seconds.toString().padStart(2, '0')}s.
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                window.location.reload();
              }}
              className="border-amber-600 text-amber-900 hover:bg-amber-100 dark:border-amber-400 dark:text-amber-100 dark:hover:bg-amber-900"
            >
              Stay Logged In
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setDismissed(true)}
              className="text-amber-900 hover:bg-amber-100 dark:text-amber-100 dark:hover:bg-amber-900"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    </div>
  );
}
