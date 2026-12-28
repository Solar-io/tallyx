'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import { howToAllowReminders, reminderPermission, reminderWarningTitle, requestReminderPermission } from '@/lib/reminders/permission';

/** Shown only while reminders cannot be shown. Looks again when the window is returned to. */
export function ReminderPermissionStatus() {
  const [state, setState] = useState<NotificationPermission | null>(null);
  const look = useCallback(() => { void reminderPermission().then(setState).catch(() => {}); }, []);

  useEffect(() => {
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [look]);

  if (!state || state === 'granted') return null;
  return (
    <CardContent className="space-y-3">
      <p className="text-sm text-amber-800 dark:text-amber-300" role="alert">
        {reminderWarningTitle(state)}. {howToAllowReminders()}
      </p>
      {state === 'default' && (
        <Button size="sm" onClick={() => void requestReminderPermission().catch(() => {}).then(look)}>
          Allow notifications
        </Button>
      )}
    </CardContent>
  );
}
