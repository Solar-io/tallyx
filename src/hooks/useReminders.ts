'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useCallback, useRef, useState } from 'react';
import { isDeviceMode } from '@/lib/localdb/device/mode';
import { IS_STATIC_TARGET } from '@/lib/config/target';

interface Reminder {
  id: string;
  title: string;
  reminderAt: Date | string;
  dueDate: string | null;
  dueTime: string | null;
  isCompleted: boolean;
  categoryId: string | null;
}

interface RemindersResponse {
  reminders: Reminder[];
  window: {
    start: string;
    end: string;
    now: string;
  };
}

interface UseRemindersOptions {
  enabled?: boolean;
  pollingIntervalMs?: number;
  minutesAhead?: number;
  minutesBehind?: number;
  onReminder?: (reminder: Reminder) => void;
}

/**
 * Hook for polling upcoming reminders and triggering notifications
 */
export function useReminders(options: UseRemindersOptions = {}) {
  const {
    enabled: enabledOption = true,
    pollingIntervalMs = 30000, // Poll every 30 seconds
    minutesAhead = 5,
    minutesBehind = 1,
    onReminder,
  } = options;

  // A device library has no server to poll: its reminders come from the in-app scheduler
  // (src/lib/reminders/local.ts), so this poll must not run there.
  const enabled = enabledOption && !isDeviceMode();
  const queryClient = useQueryClient();

  // Track which reminders we've already notified about to avoid duplicates
  const notifiedIds = useRef<Set<string>>(new Set());

  // Track browser notification permission
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>('default');

  // Request notification permission on mount
  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      setNotificationPermission(Notification.permission);

      if (Notification.permission === 'default') {
        Notification.requestPermission().then((permission) => {
          setNotificationPermission(permission);
        });
      }
    }
  }, []);

  // Fetch upcoming reminders
  const query = useQuery<RemindersResponse>({
    queryKey: ['reminders', minutesAhead, minutesBehind],
    queryFn: async () => {
      const response = await fetch(
        `/api/reminders?minutesAhead=${minutesAhead}&minutesBehind=${minutesBehind}`
      );
      if (!response.ok) {
        throw new Error('Failed to fetch reminders');
      }
      return response.json();
    },
    // The static build has no /api; device-mode reminders come from src/lib/reminders (Track B1).
    enabled: enabled && !IS_STATIC_TARGET,
    refetchInterval: pollingIntervalMs,
    refetchIntervalInBackground: false, // Don't poll when tab is hidden
    staleTime: pollingIntervalMs / 2,
  });

  // Process reminders and trigger notifications
  const processReminders = useCallback((reminders: Reminder[]) => {
    const now = Date.now();

    for (const reminder of reminders) {
      // Skip if already notified
      if (notifiedIds.current.has(reminder.id)) {
        continue;
      }

      const reminderTime = new Date(reminder.reminderAt).getTime();

      // Only notify for reminders that are due now or in the past (within our window)
      if (reminderTime <= now) {
        notifiedIds.current.add(reminder.id);

        // Trigger callback
        onReminder?.(reminder);

        // Show browser notification if permitted
        if (notificationPermission === 'granted' && typeof window !== 'undefined') {
          try {
            new Notification('Task Reminder', {
              body: reminder.title,
              icon: '/icon-192.png', // You can add an icon later
              tag: `reminder-${reminder.id}`,
              requireInteraction: true,
            });
          } catch {
            // Notification may fail in some environments
          }
        }
      }
    }
  }, [onReminder, notificationPermission]);

  // Process reminders whenever data changes
  useEffect(() => {
    if (query.data?.reminders) {
      processReminders(query.data.reminders);
    }
  }, [query.data, processReminders]);

  // Clean up old notification IDs periodically (every hour)
  useEffect(() => {
    const cleanup = setInterval(() => {
      // Keep the set from growing indefinitely
      if (notifiedIds.current.size > 100) {
        notifiedIds.current.clear();
      }
    }, 60 * 60 * 1000);

    return () => clearInterval(cleanup);
  }, []);

  // Manually trigger a refetch
  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['reminders'] });
  }, [queryClient]);

  // Clear a specific reminder from the notified set (useful for snooze)
  const clearNotification = useCallback((reminderId: string) => {
    notifiedIds.current.delete(reminderId);
  }, []);

  return {
    ...query,
    notificationPermission,
    refetch,
    clearNotification,
    requestPermission: async () => {
      if (typeof window !== 'undefined' && 'Notification' in window) {
        const permission = await Notification.requestPermission();
        setNotificationPermission(permission);
        return permission;
      }
      return 'denied';
    },
  };
}

/**
 * Hook for fetching tasks with reminders (for the Reminders view)
 */
export function useTasksWithReminders() {
  return useQuery({
    queryKey: ['tasks', 'with-reminders'],
    queryFn: async () => {
      // Use the existing tasks API with a filter
      const response = await fetch('/api/tasks?hasReminder=true&isCompleted=false&isArchived=false');
      if (!response.ok) {
        throw new Error('Failed to fetch tasks with reminders');
      }
      return response.json();
    },
  });
}
