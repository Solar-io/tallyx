import { getActiveBackupManager } from '@/lib/backup/manager';
import { startMcpBridge } from '@/lib/mcp/desktopBridge';
import { desktopHooks, desktopInvoke, isDesktop } from './bridge';

/** Time for a focused field to save what was typed. The app gives the whole quit 3 seconds. */
const SETTLE_MS = 400;

export async function saveAndQuit(): Promise<void> {
  try {
    (document.activeElement as HTMLElement | null)?.blur?.();
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    await getActiveBackupManager()?.run();
  } finally {
    await desktopInvoke('quit_ready');
  }
}

/** Everything the app window needs that a browser tab does not. Returns how to stop it. */
export function startDesktop(): () => void {
  if (!isDesktop()) return () => {};
  desktopHooks().saveAndQuit = () => { void saveAndQuit(); };
  desktopHooks().saved = (name, ok) => {
    void import('sonner').then(({ toast }) => (ok ? toast.success(`Saved ${name} to Downloads`) : toast.error('The download failed')));
  };
  const stopMcp = startMcpBridge();
  return () => stopMcp();
}
