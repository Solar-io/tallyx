/**
 * Which backend this browser starts in (OSS_DEVICE_FIRST_PLAN 5.1).
 *
 * Device mode is only ever chosen when NO server is configured AND this browser holds no server
 * account data. An install that has Supabase configured, or that remembers a server account (the
 * `tallyx-<accountId>` copy, possibly with unsent edits), always starts in server mode, exactly
 * as before.
 */

import { readRememberedAccount } from '@/lib/offline/shell';
import { IS_STATIC_TARGET } from '@/lib/config/target';
import { getLoadedConfig, isServerConfigured as configHasServer } from '@/lib/config/tallyxConfig';
import { hasEmailCodeHint, hasNoLoginHint } from '@/lib/auth/client';
import { readNoLoginStore } from './noLogin';

export type StartMode = 'server' | 'device';

/**
 * Is a server configured for this build?
 *
 * Static build: the loaded `tallyx-config.json` decides (`ConfigProvider` sets it before `ready`;
 * callers must wait for that). Server build: the Supabase settings it bakes in. Next inlines the
 * literal `process.env.NEXT_PUBLIC_*` reads at build time, so keep them literal.
 */
export function isServerConfigured(): boolean {
  // The static build ignores the build machine's env; only its runtime config can name a server.
  if (IS_STATIC_TARGET) return configHasServer(getLoadedConfig());
  // A no-login server: use it, unless this browser holds a device library (see ./noLogin). Until
  // `useAccount` has settled that, nothing talks to the server.
  if (hasNoLoginHint()) return readNoLoginStore() === 'server';
  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return true;
  // An email-code server (C2) bakes in no Supabase settings; its middleware's hint cookie says a server is there.
  return hasEmailCodeHint();
}

export function decideStartMode(input: { serverConfigured: boolean; rememberedAccountId: string | null }): StartMode {
  if (input.serverConfigured) return 'server';
  if (input.rememberedAccountId) return 'server'; // server data on this browser: never default to device
  return 'device';
}

/**
 * True when this browser runs a device library (no server). Synchronous, so server-only code
 * (reminder polling, push, appearance sync, the session-expiry check) can gate on it before any
 * engine exists: `if (isDeviceMode()) return;` instead of calling /api or creating an auth client.
 * Reads the same two facts `useAccount` uses, so the two always agree.
 */
export function isDeviceMode(): boolean {
  return decideStartMode({ serverConfigured: isServerConfigured(), rememberedAccountId: readRememberedAccount() }) === 'device';
}
