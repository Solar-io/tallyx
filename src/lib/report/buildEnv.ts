/**
 * Where a build gets its TALLYX_REPORT_* settings: the environment, or else a file outside the
 * checkout (TALLYX_REPORT_ENV_FILE, default ~/.config/tallyx/report.env; KEY=value lines).
 * Build time only. Keep imports to Node built-ins: next.config.ts and build scripts load it.
 * The environment and the file are never mixed, so a key cannot be paired with another's ID.
 * `next dev` never reads the default file, so a dev build cannot file real reports by accident.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const NAMES = ['TALLYX_REPORT_ENDPOINT', 'TALLYX_REPORT_PUBKEY', 'TALLYX_REPORT_KEY_ID', 'TALLYX_REPORT_HMAC'];

export function reportBuildEnv(env: Record<string, string | undefined>, home: string = homedir()): Record<string, string | undefined> {
  // Any of the four in the environment, even empty (which turns reporting off), and the file is not read.
  if (NAMES.some((name) => env[name] !== undefined)) return env;
  if (env.NODE_ENV === 'development' && !env.TALLYX_REPORT_ENV_FILE) return env;
  let text: string;
  try {
    text = readFileSync(env.TALLYX_REPORT_ENV_FILE || join(home, '.config/tallyx/report.env'), 'utf8');
  } catch {
    return env;
  }
  const out: Record<string, string | undefined> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    const name = line.slice(0, at).trim();
    if (at > 0 && NAMES.includes(name)) out[name] = line.slice(at + 1).trim();
  }
  return out;
}
