/**
 * What to tell a person when something failed: what happened in plain words and what to do.
 * Never the error's own message, which is written for programmers and can quote their data.
 */
const HELP = 'If it keeps happening, reload Tallyx, or save a log under Settings > Help.';

export function problemText(error: unknown, what = 'Your change was not saved.'): string {
  const name = (error as { name?: unknown } | null)?.name;
  const message = error instanceof Error ? error.message : '';
  if (name === 'QuotaExceededError' || /quota/i.test(message)) {
    return `${what} This device is out of storage space. Free some space, then try again.`;
  }
  if (name === 'LocalNotFoundError' || name === 'TaskNotFoundError' || name === 'NotFoundError') {
    return `${what} The item no longer exists, probably because it was deleted elsewhere. Reload Tallyx to refresh.`;
  }
  if (name === 'DatabaseClosedError' || name === 'VersionError' || name === 'InvalidStateError') {
    return `${what} The storage on this device was closed. Reload Tallyx and try again.`;
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `${what} Access was not allowed. Allow it when asked, or choose a different folder.`;
  }
  if (name === 'TypeError' && /fetch|network|load failed/i.test(message)) {
    return `${what} Tallyx could not reach the server. Check your connection, then try again.`;
  }
  return `${what} Try again. ${HELP}`;
}
