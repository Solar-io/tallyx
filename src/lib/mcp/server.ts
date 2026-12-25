/**
 * The MCP protocol, answered inside the app. The desktop shell is only a pipe: it hands over each
 * JSON-RPC message an AI program sent and writes back what `handleMcpMessage` returns.
 * The tools themselves are the ones in mcp-server/ (no second list).
 */
import type { Api } from '../../../mcp-server/src/api/client';
import { handleTaskTool, registerTaskTools } from '../../../mcp-server/src/tools/tasks';
import { handleCategoryTool, registerCategoryTools } from '../../../mcp-server/src/tools/categories';
import { handleTagTool, registerTagTools } from '../../../mcp-server/src/tools/tags';
import { handleSearchTool, registerSearchTools } from '../../../mcp-server/src/tools/search';
import { localApi } from './localApi';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export function listMcpTools() {
  return [...registerTaskTools(), ...registerCategoryTools(), ...registerTagTools(), ...registerSearchTools()];
}

function dispatch(name: string, args: unknown, api: Api) {
  if (!listMcpTools().some((t) => t.name === name)) throw new Error(`Unknown tool: ${name}`);
  if (name.startsWith('tallyx_task_')) return handleTaskTool(name, args, api);
  if (name.startsWith('tallyx_category_')) return handleCategoryTool(name, args, api);
  if (name.startsWith('tallyx_tag_')) return handleTagTool(name, args, api);
  return handleSearchTool(name, args, api);
}

/** One tool at a time, so two AI programs cannot interleave a read and its write. */
let queue: Promise<unknown> = Promise.resolve();

function callTool(name: string, args: unknown) {
  const run = queue.then(async () => {
    try {
      return await dispatch(name, args ?? {}, localApi);
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }], isError: true };
    }
  });
  queue = run;
  return run;
}

const reply = (id: unknown, body: { result: unknown } | { error: { code: number; message: string } }) =>
  JSON.stringify({ jsonrpc: '2.0', id, ...body });

/** One JSON-RPC message in, its response out; null when none is owed (a notification). */
export async function handleMcpMessage(message: string): Promise<string | null> {
  let msg: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(message);
  } catch {
    return reply(null, { error: { code: -32700, message: 'Parse error' } });
  }
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
    return reply(null, { error: { code: -32600, message: 'Invalid request' } });
  }
  const { id, method, params = {} } = msg;
  // A request has an id. Without one it is a notification: nothing runs and nothing is answered.
  if (id === undefined || id === null) return null;

  switch (method) {
    case 'initialize': {
      const asked = String(params.protocolVersion);
      return reply(id, {
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'tallyx', version: process.env.NEXT_PUBLIC_APP_VERSION ?? '0.0.0' },
        },
      });
    }
    case 'ping':
      return reply(id, { result: {} });
    case 'tools/list':
      return reply(id, { result: { tools: listMcpTools() } });
    case 'tools/call':
      return reply(id, { result: await callTool(String(params.name), params.arguments) });
    default:
      return reply(id, { error: { code: -32601, message: `Method not found: ${method}` } });
  }
}
