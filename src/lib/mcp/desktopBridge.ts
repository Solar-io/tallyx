/**
 * The page's side of Claude access in the desktop app. Called once when the app window loads, and
 * only there; returns how to stop. The other side is desktop/src-tauri/src/mcp.rs.
 *
 * Rust calls `window.__tallyxDesktop.mcp(id, message)`, repeating it until the page answers
 * `mcp_reply {id, reply: {received: true}}`, and then waits for `{response}`: the line to send back
 * to the AI program ('' when none is owed). `message` is one MCP JSON-RPC line as it came in.
 */
import { desktopHooks, desktopInvoke } from '@/lib/desktop/bridge';
import { handleMcpMessage } from './server';

/** Requests already taken: a repeat that crossed our acknowledgement must not run twice. */
const taken = new Set<string>();

export function startMcpBridge(): () => void {
  const answer = (id: string, reply: { received: true } | { response: string }) =>
    void desktopInvoke('mcp_reply', { id, reply }).catch((e) => console.error('mcp_reply failed', e));
  const handle = (id: string, message: string) => {
    if (taken.has(id)) return;
    taken.add(id);
    answer(id, { received: true });
    void handleMcpMessage(message).then((response) => answer(id, { response: response ?? '' }));
  };
  desktopHooks().mcp = handle;
  return () => {
    if (desktopHooks().mcp === handle) delete desktopHooks().mcp;
  };
}
