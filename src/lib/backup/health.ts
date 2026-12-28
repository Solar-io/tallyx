/**
 * When this library was last really backed up, kept across restarts so "no backup for a day" can
 * be told from "the app was closed for a day".
 *
 *  - okAt:  the last run that ended with every chosen destination holding the current tasks,
 *           whether it wrote a file or found it already there.
 *  - since: with no success yet, when there was first something of the user's to back up.
 */
export interface BackupHealth {
  okAt?: number;
  since?: number;
}

export const OVERDUE_MS = 24 * 3_600_000;
/** Not `tallyx-*`: the record is per library and outlives a sign-out of another one. */
export const HEALTH_PREFIX = 'txbackup-health:';

export function loadHealth(library: string): BackupHealth | null {
  try {
    const raw = localStorage.getItem(HEALTH_PREFIX + library);
    return raw ? (JSON.parse(raw) as BackupHealth) : null;
  } catch {
    return null;
  }
}

export function saveHealth(library: string, health: BackupHealth): void {
  try {
    localStorage.setItem(HEALTH_PREFIX + library, JSON.stringify(health));
  } catch {
    // no storage: the manager keeps its own copy until it stops
  }
}

export function forgetHealth(library: string): void {
  try {
    localStorage.removeItem(HEALTH_PREFIX + library);
  } catch {
    // nothing stored
  }
}

/** More than a day without a successful backup of tasks that need one. */
export function isOverdue(health: BackupHealth, now: number): boolean {
  const from = health.okAt ?? health.since;
  return from !== undefined && now - from > OVERDUE_MS;
}
