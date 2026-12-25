import { APP_VERSION } from '@/lib/changelogBundle';
import { isDesktop } from '@/lib/desktop/bridge';
import { IS_STATIC_TARGET } from '@/lib/config/target';
import { saveTextFile } from '@/lib/saveFile';
import { logText } from './appLog';

export function logHeader(): string[] {
  const where = isDesktop() ? 'desktop app' : IS_STATIC_TARGET ? 'web app' : 'web app with server';
  return [`Tallyx ${APP_VERSION} log (${where})`, typeof navigator === 'undefined' ? '' : navigator.userAgent];
}

/** Save the log as a text file (the desktop app puts it in Downloads). */
export function saveLog(): void {
  const day = new Date().toISOString().slice(0, 10);
  saveTextFile(`tallyx-log-${day}.txt`, logText(logHeader()), 'text/plain');
}
