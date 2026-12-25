/**
 * The MCP tools against the app's own library (src/lib/mcp): real DeviceStore on fake-indexeddb,
 * driven only through JSON-RPC lines as the desktop shell delivers them. Expected values are
 * hardcoded.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createId } from '@paralleldrive/cuid2';
import { DeviceStore } from '@/lib/localdb/device/store';
import { DeviceEngine } from '@/lib/localdb/device/engine';
import { setActiveEngine } from '@/lib/localdb/engine';
import { getWriteContext, createTaskLocal, toggleCompleteLocal } from '@/lib/localdb/writes';
import { handleMcpMessage } from '@/lib/mcp/server';
import { startMcpBridge } from '@/lib/mcp/desktopBridge';
import { localApi } from '@/lib/mcp/localApi';
import { handleTaskTool } from '../../mcp-server/src/tools/tasks';
import { handleCategoryTool } from '../../mcp-server/src/tools/categories';
import { handleTagTool } from '../../mcp-server/src/tools/tags';
import { handleSearchTool } from '../../mcp-server/src/tools/search';
import { httpApi } from '../../mcp-server/src/api/client';

const open: Array<{ store: DeviceStore; engine: DeviceEngine }> = [];
const called = new Set<string>();
let rerenders = 0;

async function boot() {
  const store = new DeviceStore(createId());
  await store.init({ samples: false });
  const engine = new DeviceEngine(store, () => { rerenders++; });
  engine.start();
  setActiveEngine(engine);
  open.push({ store, engine });
  vi.stubGlobal('fetch', () => { throw new Error('the app must not use the network'); });
  return { store, ctx: (await getWriteContext())! };
}

afterEach(() => {
  for (const o of open.splice(0)) { o.engine.stop(); o.store.db.close(); }
  setActiveEngine(null);
  vi.unstubAllGlobals();
  rerenders = 0;
});

let nextId = 1;
async function rpc(method: string, params?: unknown): Promise<any> {
  const line = await handleMcpMessage(JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }));
  return JSON.parse(line!);
}

async function tool(name: string, args: Record<string, unknown> = {}): Promise<any> {
  called.add(name);
  const { result } = await rpc('tools/call', { name, arguments: args });
  if (result.isError) throw new Error(result.content[0].text);
  const text: string = result.content[0].text;
  return text.startsWith('{') ? JSON.parse(text) : text;
}

const ymd = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const titles = (r: { tasks: Array<{ title: string }> }) => r.tasks.map((t) => t.title).sort();
const rows = async (store: DeviceStore) => { store.invalidate(); return (await store.snapshot())!.tasks; };

describe('MCP protocol in the app', () => {
  it('initializes, pings, lists exactly the 22 tools and ignores notifications', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26' });
    expect(init.result.protocolVersion).toBe('2025-03-26');
    expect(init.result.serverInfo.name).toBe('tallyx');
    expect((await rpc('ping')).result).toEqual({});
    expect((await rpc('tools/list')).result.tools).toHaveLength(22);
    expect(await handleMcpMessage('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toBeNull();
    expect((await rpc('resources/list')).error.code).toBe(-32601);
    expect(JSON.parse((await handleMcpMessage('not json'))!).error.code).toBe(-32700);
    expect(JSON.parse((await handleMcpMessage('null'))!).error.code).toBe(-32600);
  });
});

describe('every tool against the local library', () => {
  it('reads and writes tasks, lists and tags, and re-renders the screen', async () => {
    const { store } = await boot();
    called.clear();

    const list = (await tool('tallyx_category_create', { name: 'Home' })).category;
    expect(list.name).toBe('Home');
    expect((await tool('tallyx_category_update', { categoryId: list.id, name: 'House' })).category.name).toBe('House');
    expect((await tool('tallyx_category_get', { categoryId: list.id })).category.name).toBe('House');
    expect((await tool('tallyx_category_list')).flat.map((c: any) => c.name)).toEqual(['House']);

    const tag = (await tool('tallyx_tag_create', { name: 'shop' })).tag;
    await expect(tool('tallyx_tag_create', { name: 'SHOP' })).rejects.toThrow('A tag with this name already exists');
    expect((await tool('tallyx_tag_update', { tagId: tag.id, name: 'errand' })).tag.name).toBe('errand');
    expect((await tool('tallyx_tag_list')).tags.map((g: any) => g.name)).toEqual(['errand']);

    const before = rerenders;
    const milk = (await tool('tallyx_task_create', { title: 'milk', categoryId: list.id, tags: [tag.id], notes: 'two litres', isImportant: true })).task;
    expect(rerenders).toBe(before + 1);
    expect(milk.dueDate).toBe(ymd(0));
    expect(milk.category.name).toBe('House');
    expect(milk.tags.map((g: any) => g.name)).toEqual(['errand']);
    expect(milk.notes.root.children[0].children[0].text).toBe('two litres');
    await tool('tallyx_task_create', { title: 'late', dueDate: ymd(-1) });
    await tool('tallyx_task_create', { title: 'soon', dueDate: ymd(3) });
    await tool('tallyx_task_create', { title: 'far', dueDate: ymd(20) });

    expect((await tool('tallyx_task_get', { taskId: milk.id })).task.title).toBe('milk');
    expect(titles(await tool('tallyx_task_list'))).toEqual(['far', 'late', 'milk', 'soon']);
    expect(titles(await tool('tallyx_task_list', { view: 'upcoming' }))).toEqual(['milk', 'soon']);
    expect(titles(await tool('tallyx_task_list', { categoryId: list.id }))).toEqual(['milk']);
    expect(titles(await tool('tallyx_search', { query: 'litres' }))).toEqual(['milk']);
    expect(titles(await tool('tallyx_search_due_today'))).toEqual(['late', 'milk']);
    expect(titles(await tool('tallyx_search_due_today', { includeOverdue: false }))).toEqual(['milk']);
    expect(titles(await tool('tallyx_search_upcoming', { days: 2 }))).toEqual(['milk']);
    expect(titles(await tool('tallyx_search_upcoming'))).toEqual(['milk', 'soon']);
    expect(titles(await tool('tallyx_search_overdue'))).toEqual(['late']);
    expect(titles(await tool('tallyx_search_important'))).toEqual(['milk']);

    const updated = (await tool('tallyx_task_update', { taskId: milk.id, title: 'oat milk' })).task;
    expect(updated.title).toBe('oat milk');
    // A one-field edit leaves everything else as it was.
    expect([updated.isImportant, updated.dueDate, updated.categoryId, updated.tags.length]).toEqual([true, ymd(0), list.id, 1]);

    await tool('tallyx_task_remove_tag', { taskId: milk.id, tagId: tag.id });
    expect((await tool('tallyx_task_get', { taskId: milk.id })).task.tags).toEqual([]);
    await tool('tallyx_task_add_tag', { taskId: milk.id, tagId: tag.id });
    expect((await tool('tallyx_task_get', { taskId: milk.id })).task.tags.map((g: any) => g.name)).toEqual(['errand']);

    await tool('tallyx_task_complete', { taskId: milk.id });
    expect(titles(await tool('tallyx_task_list', { view: 'completed' }))).toEqual(['oat milk']);

    await tool('tallyx_category_delete', { categoryId: list.id });
    await tool('tallyx_tag_delete', { tagId: tag.id });
    const kept = (await tool('tallyx_task_get', { taskId: milk.id })).task;
    expect([kept.categoryId, kept.tags]).toEqual([null, []]);
    await tool('tallyx_task_delete', { taskId: milk.id });
    expect((await rows(store)).map((t) => t.title).sort()).toEqual(['far', 'late', 'soon']);

    expect(called.size).toBe(22);
  });

  it('refuses bad input from the outside program and writes nothing', async () => {
    const { store } = await boot();
    await expect(tool('tallyx_task_create', { title: 'x', categoryId: 'nope' })).rejects.toThrow('Category not found');
    await expect(tool('tallyx_task_create', { title: 'x', tags: ['nope'] })).rejects.toThrow('Tag not found');
    await expect(tool('tallyx_task_create', { title: 'x', dueDate: 'tomorrow' })).rejects.toThrow('YYYY-MM-DD');
    await expect(tool('tallyx_task_create', { title: 'x'.repeat(5000) })).rejects.toThrow();
    await expect(tool('tallyx_task_update', { taskId: 'nope', title: 'y' })).rejects.toThrow('Task not found');
    await expect(tool('tallyx_task_delete', { taskId: 'nope' })).rejects.toThrow('Task not found');
    await expect(tool('tallyx_tag_delete', { tagId: '../tasks' })).rejects.toThrow();
    await expect(tool('tallyx_task_wipe')).rejects.toThrow('Unknown tool');
    expect(await rows(store)).toEqual([]);
  });

  it('two programs tagging one task at once lose nothing', async () => {
    await boot();
    const task = (await tool('tallyx_task_create', { title: 't' })).task;
    const a = (await tool('tallyx_tag_create', { name: 'a' })).tag;
    const b = (await tool('tallyx_tag_create', { name: 'b' })).tag;
    await Promise.all([
      tool('tallyx_task_add_tag', { taskId: task.id, tagId: a.id }),
      tool('tallyx_task_add_tag', { taskId: task.id, tagId: b.id }),
    ]);
    expect((await tool('tallyx_task_get', { taskId: task.id })).task.tags.map((g: any) => g.name).sort()).toEqual(['a', 'b']);
  });
});

describe('an id cannot redirect a request to something else', () => {
  const HOSTILE = ['../tags/abc', 'x/../../tags/abc', '..', '.', 'abc?view=all', 'abc#x', '%2e%2e', 'a/b', 'a\\b'];

  it('server mode sends nothing for a hostile id', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => { sent.push(url); return Response.json({ task: { tags: [] } }); });
    const api = httpApi({ baseUrl: 'http://server/api', token: 'k' });
    for (const bad of HOSTILE) {
      await expect(handleTaskTool('tallyx_task_delete', { taskId: bad }, api)).rejects.toThrow('not a valid id');
      await expect(handleTaskTool('tallyx_task_get', { taskId: bad }, api)).rejects.toThrow('not a valid id');
      await expect(handleTaskTool('tallyx_task_update', { taskId: bad, title: 't' }, api)).rejects.toThrow('not a valid id');
      await expect(handleTaskTool('tallyx_task_complete', { taskId: bad }, api)).rejects.toThrow('not a valid id');
      await expect(handleTaskTool('tallyx_task_add_tag', { taskId: bad, tagId: 'ok' }, api)).rejects.toThrow('not a valid id');
      await expect(handleTaskTool('tallyx_task_remove_tag', { taskId: 'ok', tagId: bad }, api)).rejects.toThrow('not a valid id');
      await expect(handleCategoryTool('tallyx_category_delete', { categoryId: bad }, api)).rejects.toThrow('not a valid id');
      await expect(handleCategoryTool('tallyx_category_update', { categoryId: bad }, api)).rejects.toThrow('not a valid id');
      await expect(handleTagTool('tallyx_tag_delete', { tagId: bad }, api)).rejects.toThrow('not a valid id');
      await expect(handleSearchTool('tallyx_search', { query: 'q', tagIds: [bad] }, api)).rejects.toThrow('not a valid id');
    }
    expect(sent).toEqual([]);
  });

  it('the app refuses it too, at the tool and at the path', async () => {
    await boot();
    const tag = (await tool('tallyx_tag_create', { name: 'keep' })).tag;
    await expect(tool('tallyx_task_delete', { taskId: `../tags/${tag.id}` })).rejects.toThrow('not a valid id');
    for (const path of [`/tasks/../tags/${tag.id}`, `/tasks/%2e%2e/tags/${tag.id}`, `/tasks\\..\\tags\\${tag.id}`, `/tags/${tag.id}?x=1`, `/tags/${tag.id}#x`, `/tags/${tag.id}/.`, `/tags/${tag.id}/extra`]) {
      await expect(localApi.del(path), path).rejects.toThrow('Invalid request path');
    }
    expect((await tool('tallyx_tag_list')).tags.map((g: any) => g.name)).toEqual(['keep']);
    // The list route still takes its query string.
    await expect(localApi.get('/tasks?view=all&limit=5')).resolves.toMatchObject({ tasks: [] });
  });
});

describe('each id guard holds on its own', () => {
  // No separator in these: nothing but the id format refuses them.
  it('the app path check', async () => {
    await boot();
    await expect(localApi.get('/tasks/a.b')).rejects.toThrow('Invalid request path');
  });

  it('the task tool schema, before anything is sent', async () => {
    const send = vi.fn(async () => ({}));
    const api = { get: send, post: send, patch: send, del: send } as unknown as Parameters<typeof handleTaskTool>[2];
    await expect(handleTaskTool('tallyx_task_delete', { taskId: 'a.b' }, api)).rejects.toThrow('not a valid id');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('completing a repeating task creates exactly one next task, as clicking does', () => {
  const DAILY = { pattern: 'daily', interval: 1, baseOnCompletion: false };
  const shape = async (store: DeviceStore) =>
    (await rows(store)).map((t) => [t.title, t.dueDate, t.isCompleted]).sort((x, y) => String(x[1]).localeCompare(String(y[1])));
  const expected = [['water', ymd(0), true], ['water', ymd(1), false]];

  it('clicked on screen', async () => {
    const { store, ctx } = await boot();
    const { task } = await createTaskLocal(ctx, { title: 'water', dueDate: ymd(0), recurrence: DAILY });
    await toggleCompleteLocal(ctx, task.id);
    expect(await shape(store)).toEqual(expected);
  });

  for (const [name, args] of [['tallyx_task_complete', {}], ['tallyx_task_update', { isCompleted: true }]] as const) {
    it(`through ${name}, even when asked twice at once and again later`, async () => {
      const { store, ctx } = await boot();
      const { task } = await createTaskLocal(ctx, { title: 'water', dueDate: ymd(0), recurrence: DAILY });
      await Promise.all([tool(name, { taskId: task.id, ...args }), tool(name, { taskId: task.id, ...args })]);
      await tool(name, { taskId: task.id, ...args });
      expect(await shape(store)).toEqual(expected);
    });
  }
});

describe('the desktop bridge', () => {
  it('acknowledges, answers once however often it is called, and stops', async () => {
    const replies: unknown[] = [];
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: { invoke: async (command: string, args: unknown) => { replies.push([command, args]); } },
    });
    const stop = startMcpBridge();
    const call = window.__tallyxDesktop!.mcp as (id: string, message: string) => void;
    call('7', '{"jsonrpc":"2.0","id":1,"method":"ping"}');
    call('7', '{"jsonrpc":"2.0","id":1,"method":"ping"}');
    call('8', '{"jsonrpc":"2.0","method":"notifications/initialized"}');
    await vi.waitFor(() => expect(replies).toHaveLength(4));
    expect(replies).toEqual([
      ['mcp_reply', { id: '7', reply: { received: true } }],
      ['mcp_reply', { id: '8', reply: { received: true } }],
      ['mcp_reply', { id: '7', reply: { response: '{"jsonrpc":"2.0","id":1,"result":{}}' } }],
      ['mcp_reply', { id: '8', reply: { response: '' } }],
    ]);
    stop();
    expect(window.__tallyxDesktop!.mcp).toBeUndefined();
  });
});
