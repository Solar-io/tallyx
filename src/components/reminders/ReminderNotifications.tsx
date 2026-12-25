'use client';

import { useCallback } from 'react';
import { Bell, Clock, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import { useReminders } from '@/hooks/useReminders';
import { useUpdateTask } from '@/hooks/useTasks';
import { useUIStore } from '@/stores/uiStore';
import { format, formatDistanceToNow } from 'date-fns';
import { parseLocalDate } from '@/lib/utils';

interface Reminder {
  id: string;
  title: string;
  reminderAt: Date | string;
  dueDate: string | null;
  dueTime: string | null;
  isCompleted: boolean;
  categoryId: string | null;
}

/**
 * Component that handles reminder notifications
 * Should be placed in the app layout to run continuously
 */
export function ReminderNotifications() {
  const updateTask = useUpdateTask();
  const { selectParentTask } = useUIStore();

  const handleReminderTriggered = useCallback((reminder: Reminder) => {
    const reminderTime = new Date(reminder.reminderAt);
    const timeAgo = formatDistanceToNow(reminderTime, { addSuffix: true });

    toast.custom(
      (toastId) => (
        <div className="w-full max-w-md bg-background border border-border rounded-lg shadow-lg p-4">
          <div className="flex items-start gap-3">
            <div className="flex-shrink-0">
              <div className="w-10 h-10 bg-primary/10 rounded-full flex items-center justify-center">
                <Bell className="w-5 h-5 text-primary" />
              </div>
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground truncate">
                {reminder.title}
              </p>
              <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
                <Clock className="w-3 h-3" />
                <span>Reminder {timeAgo}</span>
              </div>
              {reminder.dueDate && (
                <p className="text-xs text-muted-foreground mt-1">
                  Due: {format(parseLocalDate(reminder.dueDate)!, 'PPP')}
                  {reminder.dueTime && ` at ${reminder.dueTime}`}
                </p>
              )}
            </div>
            <button
              onClick={() => toast.dismiss(toastId)}
              className="flex-shrink-0 text-muted-foreground hover:text-foreground"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex gap-2 mt-3">
            <button
              onClick={() => {
                selectParentTask(reminder.id);
                toast.dismiss(toastId);
              }}
              className="flex-1 text-xs py-1.5 px-3 bg-secondary text-secondary-foreground rounded hover:bg-secondary/80"
            >
              View Task
            </button>
            <button
              onClick={() => {
                updateTask.mutate({
                  id: reminder.id,
                  data: { isCompleted: true },
                  // Completions from the toast are indistinguishable from
                  // ordinary web edits at the API without this.
                  via: 'reminder',
                });
                toast.dismiss(toastId);
                toast.success('Task marked as complete');
              }}
              className="flex items-center gap-1 text-xs py-1.5 px-3 bg-primary text-primary-foreground rounded hover:bg-primary/90"
            >
              <Check className="w-3 h-3" />
              Complete
            </button>
          </div>
        </div>
      ),
      {
        duration: Infinity, // Don't auto-dismiss
        id: `reminder-${reminder.id}`,
      }
    );
  }, [updateTask, selectParentTask]);

  // Start polling for reminders
  useReminders({
    enabled: true,
    pollingIntervalMs: 30000, // Every 30 seconds
    minutesAhead: 1, // Check 1 minute ahead
    minutesBehind: 5, // Include reminders up to 5 minutes past
    onReminder: handleReminderTriggered,
  });

  // This component doesn't render anything visible
  // It just sets up the reminder polling
  return null;
}
