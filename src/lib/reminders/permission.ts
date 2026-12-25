import { toast } from 'sonner';
import { desktopInvoke, isDesktop } from '@/lib/desktop/bridge';

/** Whether reminders can be shown, from macOS in the app and from the browser elsewhere. */

const TOAST = 'reminders-off';
/** How long an unanswered permission question is waited for before saying reminders are off. */
export const ANSWER_WAIT_MS = 10_000;

export async function reminderPermission(): Promise<NotificationPermission> {
  if (isDesktop()) return desktopInvoke<NotificationPermission>('notify_status');
  return typeof Notification === 'undefined' ? 'denied' : Notification.permission;
}

export async function requestReminderPermission(): Promise<void> {
  if (isDesktop()) await desktopInvoke('notify_permission');
  else if (typeof Notification !== 'undefined') await Notification.requestPermission();
}

export function howToAllowReminders(): string {
  return isDesktop()
    ? 'Open System Settings > Notifications > Tallyx and turn on Allow notifications.'
    : 'Allow notifications for this site in your browser settings.';
}

/** Say that reminders will not show, and how to fix it. Asks for permission first if never answered. */
export async function warnIfRemindersOff(): Promise<void> {
  let state = await reminderPermission();
  if (state === 'default') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      requestReminderPermission().catch(() => {}),
      new Promise<void>((r) => { timer = setTimeout(r, ANSWER_WAIT_MS); }),
    ]);
    clearTimeout(timer);
    state = await reminderPermission();
  }
  if (state === 'granted') {
    toast.dismiss(TOAST);
    return;
  }
  toast.warning('Notifications are off, so reminders will not show', {
    id: TOAST,
    description: howToAllowReminders(),
    duration: Infinity,
  });
}
