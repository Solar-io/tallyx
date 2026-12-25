/**
 * The problem reporter's build-time settings. next.config.ts puts them in
 * NEXT_PUBLIC_TALLYX_REPORT from the four TALLYX_REPORT_* variables. All four or none: a build
 * without them has no settings, sends nothing and only offers "Copy report text".
 * Keep it plain TypeScript with no imports: Node loads it directly from scripts/build-static.sh.
 */

export interface ReportSettings {
  endpoint: string;
  publicKey: string;
  keyId: number;
  signingKey: string;
}

export function reportSettingsFromEnv(env: Record<string, string | undefined>): ReportSettings | null {
  const endpoint = env.TALLYX_REPORT_ENDPOINT?.trim();
  const publicKey = env.TALLYX_REPORT_PUBKEY?.trim();
  const keyId = Number(env.TALLYX_REPORT_KEY_ID?.trim());
  const signingKey = env.TALLYX_REPORT_HMAC?.trim();
  if (!endpoint || !publicKey || !signingKey) return null;
  if (!/^https?:\/\//.test(endpoint) || !URL.canParse(endpoint)) return null;
  if (!Number.isInteger(keyId) || keyId < 1 || keyId > 255) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(signingKey)) return null;
  return { endpoint, publicKey, keyId, signingKey };
}

/** The settings this build was given, or null. */
export function reportSettings(): ReportSettings | null {
  try {
    return JSON.parse(process.env.NEXT_PUBLIC_TALLYX_REPORT || 'null') as ReportSettings | null;
  } catch {
    return null;
  }
}
