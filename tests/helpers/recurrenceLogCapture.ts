/**
 * Capture and parse the `[recurrence]` log stream.
 *
 * WHY THIS EXISTS
 *
 * The design's central anti-regression rule is that no code path may decline to
 * spawn a successor without emitting a named reason. Until now that rule was
 * enforced only by code review — a verifier deleted all 71 lines of
 * `logRecurrence` calls and the entire suite stayed green.
 *
 * That is the same failure the whole project is about. Twenty series died in
 * production for months precisely because the skipping was invisible; a suite
 * that cannot see the logging cannot tell the difference between "decided not
 * to spawn, and said so" and "silently did nothing". Those are the two states
 * this system most needs to distinguish, so the tests must assert on the
 * emitted events, not merely on the resulting rows.
 */

import { vi, type MockInstance } from 'vitest';

/** One parsed `[recurrence] key=value ...` line. */
export interface RecurrenceLogEntry {
  event: string;
  reason?: string;
  task?: string;
  series?: string;
  next?: string;
  nextDue?: string;
  via?: string;
  error?: string;
  /** The original line, for failure messages. */
  raw: string;
}

const PREFIX = '[recurrence] ';

function parseLine(raw: string): RecurrenceLogEntry | null {
  if (!raw.startsWith(PREFIX)) return null;

  const entry: Record<string, string> = {};
  // Values are unquoted except `error`, which is JSON.stringify'd and may contain
  // spaces. Split on spaces that precede a `key=`.
  for (const part of raw.slice(PREFIX.length).split(/ (?=[a-zA-Z]+=)/)) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    entry[part.slice(0, eq)] = part.slice(eq + 1);
  }

  if (!entry.event) return null;
  return { ...entry, event: entry.event, raw } as RecurrenceLogEntry;
}

export class RecurrenceLogCapture {
  private entries: RecurrenceLogEntry[] = [];
  private spies: MockInstance[] = [];

  /** Begin intercepting console output. */
  start(): void {
    const collect = (...args: unknown[]) => {
      const line = args.map(String).join(' ');
      const parsed = parseLine(line);
      if (parsed) this.entries.push(parsed);
    };

    // Both channels: skips go to console.log, errors to console.error.
    this.spies = [
      vi.spyOn(console, 'log').mockImplementation(collect),
      vi.spyOn(console, 'error').mockImplementation(collect),
    ];
  }

  /** Stop intercepting and restore the real console. */
  stop(): void {
    for (const spy of this.spies) spy.mockRestore();
    this.spies = [];
  }

  /** Discard everything captured so far. */
  clear(): void {
    this.entries = [];
  }

  /** Everything captured since the last `clear()`. */
  all(): RecurrenceLogEntry[] {
    return [...this.entries];
  }

  /** Entries matching an event name, e.g. `spawn.skip`. */
  ofEvent(event: string): RecurrenceLogEntry[] {
    return this.entries.filter((e) => e.event === event);
  }

  /** Did any entry carry this skip/retract reason? */
  hasReason(reason: string): boolean {
    return this.entries.some((e) => e.reason === reason);
  }

  /**
   * A readable dump for assertion failures.
   *
   * When the logging has been stripped entirely this renders as `(no
   * [recurrence] output captured)`, which names the actual problem instead of
   * leaving a bare `expected true to be false`.
   */
  describe(): string {
    if (this.entries.length === 0) return '(no [recurrence] output captured)';
    return this.entries.map((e) => `  ${e.raw}`).join('\n');
  }
}

/**
 * Run `fn` with logging captured, and return both its result and the log.
 *
 * Restores the console even when `fn` throws — a leaked console spy silently
 * swallows the output of every later test in the file.
 */
export async function withCapturedRecurrenceLog<T>(
  fn: () => Promise<T>
): Promise<{ result: T; log: RecurrenceLogCapture }> {
  const log = new RecurrenceLogCapture();
  log.start();
  try {
    const result = await fn();
    return { result, log };
  } finally {
    log.stop();
  }
}
