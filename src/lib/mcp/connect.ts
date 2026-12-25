/** The page's calls to desktop/src-tauri/src/connect.rs: one command, `connect(action, args)`. */
import { desktopInvoke } from '@/lib/desktop/bridge';

export type ClientId = 'claude-desktop' | 'claude-code' | 'codex';

export interface ConnectStatus {
  /** True while any program is connected; until then requests are refused. */
  enabled: boolean;
  /** Access was allowed for a program that was set up by hand. */
  other: boolean;
  /** Why connecting is refused right now (e.g. "Move Tallyx to Applications first"), else null. */
  blocked: string | null;
  clients: Array<{
    id: ClientId;
    /** `taken`: another entry is already called tallyx. `unreadable`: left untouched. */
    state: 'connected' | 'not_connected' | 'taken' | 'unreadable';
    configPath: string;
  }>;
  /** The exact command an AI program runs. */
  manual: { command: string; args: string[] };
}

/** `client` is a ClientId, `other` (set up by hand), or for disconnect `all`. */
export const connectCall = (action: 'status' | 'connect' | 'disconnect', client?: ClientId | 'other' | 'all') =>
  desktopInvoke<ConnectStatus>('connect', { action, args: client ? { client } : {} });
