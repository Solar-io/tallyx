import { desktopInvoke, isDesktop } from '@/lib/desktop/bridge';

/** Whether reminders can be shown, from macOS in the app and from the browser elsewhere. */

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

export function reminderWarningTitle(state: NotificationPermission): string {
  return state === 'denied'
    ? 'Notifications are off, so reminders will not show'
    : 'Reminders will not show until you allow notifications';
}

/**
 * The warning on screen (components/sync/ProblemNotice draws it, at the bottom, clear of the
 * controls). "default" here means the question was put and closed without an answer.
 */
let warning: Exclude<NotificationPermission, 'granted'> | null = null;
const listeners = new Set<() => void>();
export const reminderWarning = () => warning;
export function subscribeReminderWarning(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function show(next: typeof warning): void {
  if (warning === next) return;
  warning = next;
  for (const l of listeners) l();
}

/** Not `tallyx-*`, so signing out does not bring the warning back. */
const DISMISSED_KEY = 'txreminders-warning-dismissed';
const QUIET_MS = 24 * 60 * 60 * 1000;

export function dismissReminderWarning(): void {
  try { localStorage.setItem(DISMISSED_KEY, String(Date.now())); } catch { /* shown again next start */ }
  show(null);
}

function recentlyDismissed(): boolean {
  try { return Date.now() - Number(localStorage.getItem(DISMISSED_KEY) ?? 0) < QUIET_MS; } catch { return false; }
}

/** Take the warning down once notifications have been allowed, or restate what is now true. */
export async function recheckReminderWarning(): Promise<void> {
  if (!warning) return;
  const state = await reminderPermission();
  show(state === 'granted' ? null : state);
}

/**
 * Say that reminders will not show, and how to fix it. Asks for permission first if never answered,
 * and says nothing while that question is still open. `atStart` (reminders that were already there
 * when Tallyx opened) stays quiet for a day after the warning was closed.
 */
export async function warnIfRemindersOff(atStart = false): Promise<void> {
  let state = await reminderPermission();
  if (state === 'default') {
    await requestReminderPermission().catch(() => {});
    state = await reminderPermission();
  }
  if (state === 'granted') show(null);
  else if (!atStart || !recentlyDismissed()) show(state);
}
