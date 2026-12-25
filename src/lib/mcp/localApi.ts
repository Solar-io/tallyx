/**
 * The MCP tools' API (mcp-server/src/api/client.ts), answered from this app's local library.
 *
 * Reads come from the same views the screen uses and every write goes through
 * `src/lib/localdb/writes`, the functions the screen's own actions call: repeats, sync and the
 * re-render follow from that. Input is validated with the server's validators, because the
 * caller is an outside program.
 */
import type { Api } from '../../../mcp-server/src/api/client';
import { getWriteContext, createTaskLocal, updateTaskLocal, deleteTaskLocal, createCategoryLocal, updateCategoryLocal, deleteCategoryLocal, createTagLocal, updateTagLocal, deleteTagLocal, type WriteContext } from '@/lib/localdb/writes';
import { getTask, listCategories, listTags, listTasks, localDay } from '@/lib/localdb/views';
import type { Snapshot } from '@/lib/localdb/store';
import { taskCreateSchema, taskQuerySchema, taskUpdateSchema } from '@/lib/validators/task';
import { categoryCreateSchema, categoryUpdateSchema } from '@/lib/validators/category';
import { tagCreateSchema, tagUpdateSchema } from '@/lib/validators/tag';

type Body = Record<string, unknown>;

/** How long a request waits for the library to open (the app may have just been started). */
export const READY_WAIT_MS = 15_000;

async function context(): Promise<WriteContext> {
  const until = Date.now() + READY_WAIT_MS;
  for (;;) {
    const ctx = await getWriteContext();
    if (ctx) return ctx;
    if (Date.now() >= until) throw new Error('Tallyx has not finished opening your tasks. Try again.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function snapshot(ctx: WriteContext): Promise<Snapshot> {
  const snap = await ctx.store.snapshot();
  if (!snap) throw new Error('Tallyx has no local copy of your tasks yet');
  return snap;
}

function find<T extends { id: string }>(rows: T[], id: string, what: string): T {
  const row = rows.find((r) => r.id === id);
  if (!row) throw new Error(`${what} not found`);
  return row;
}

/** What the server's foreign keys would refuse. */
function checkRefs(snap: Snapshot, data: { categoryId?: string | null; tagIds?: string[]; parentTaskId?: string | null }) {
  if (data.categoryId) find(snap.categories, data.categoryId, 'Category');
  for (const id of data.tagIds ?? []) find(snap.tags, id, 'Tag');
  if (data.parentTaskId) find(snap.tasks, data.parentTaskId, 'Parent task');
}

function checkTagName(snap: Snapshot, name: string, exceptId?: string) {
  const lower = name.toLowerCase();
  if (snap.tags.some((t) => t.id !== exceptId && String(t.name ?? '').toLowerCase() === lower)) {
    throw new Error('A tag with this name already exists');
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/**
 * Split an endpoint without letting it be re-interpreted: an id holding `../`, `?` or `#` must be
 * refused, never resolved into a different route. Only the task list takes a query string.
 */
function parseEndpoint(method: Method, endpoint: string) {
  const url = new URL(endpoint, 'http://local');
  const [path] = endpoint.split('?');
  const [root, collection, id, ...rest] = url.pathname.split('/');
  const query = endpoint.length > path.length;
  if (
    url.pathname !== path || url.hash || endpoint.includes('#') || root !== '' || rest.length > 0 ||
    (id !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(id)) ||
    (query && !(method === 'GET' && collection === 'tasks' && id === undefined))
  ) {
    throw new Error('Invalid request path');
  }
  return { url, collection, id: id as string };
}

async function handle(method: Method, endpoint: string, body: Body): Promise<unknown> {
  const { url, collection, id } = parseEndpoint(method, endpoint);
  const route = `${method} /${collection}${id ? '/:id' : ''}`;
  const ctx = await context();
  const snap = await snapshot(ctx);

  switch (route) {
    case 'GET /tasks': {
      const q = taskQuerySchema.parse(Object.fromEntries(url.searchParams));
      return listTasks(snap, { ...q, tagIds: q.tagIds?.split(',').filter(Boolean), categoryIds: q.categoryIds?.split(',').filter(Boolean) }, new Date(), q.limit);
    }
    case 'GET /tasks/:id': {
      find(snap.tasks, id, 'Task');
      return getTask(snap, id);
    }
    case 'POST /tasks': {
      const { id: _id, ...data } = taskCreateSchema.parse(body);
      void _id; // the app always mints ids itself
      checkRefs(snap, data);
      return createTaskLocal(ctx, { ...data, dueDate: data.dueDate || localDay(new Date()) });
    }
    case 'PATCH /tasks/:id': {
      const data = taskUpdateSchema.parse(body);
      find(snap.tasks, id, 'Task');
      checkRefs(snap, data);
      return updateTaskLocal(ctx, id, data, 'mcp');
    }
    case 'DELETE /tasks/:id':
      find(snap.tasks, id, 'Task');
      await deleteTaskLocal(ctx, id);
      return { success: true };

    case 'GET /categories':
      return listCategories(snap);
    case 'GET /categories/:id':
      return { category: find(snap.categories, id, 'Category'), taskCount: snap.tasks.filter((t) => t.categoryId === id).length };
    case 'POST /categories': {
      const { id: _id, ...data } = categoryCreateSchema.parse(body);
      void _id;
      if (data.parentId) find(snap.categories, data.parentId, 'Parent category');
      return createCategoryLocal(ctx, data);
    }
    case 'PATCH /categories/:id': {
      const data = categoryUpdateSchema.parse(body);
      find(snap.categories, id, 'Category');
      return updateCategoryLocal(ctx, id, data);
    }
    case 'DELETE /categories/:id':
      find(snap.categories, id, 'Category');
      await deleteCategoryLocal(ctx, id);
      return { success: true };

    case 'GET /tags':
      return listTags(snap);
    case 'POST /tags': {
      const { id: _id, ...data } = tagCreateSchema.parse(body);
      void _id;
      checkTagName(snap, data.name);
      return createTagLocal(ctx, data);
    }
    case 'PATCH /tags/:id': {
      const data = tagUpdateSchema.parse(body);
      find(snap.tags, id, 'Tag');
      if (data.name) checkTagName(snap, data.name, id);
      return updateTagLocal(ctx, id, data);
    }
    case 'DELETE /tags/:id':
      find(snap.tags, id, 'Tag');
      await deleteTagLocal(ctx, id);
      return { success: true };

    default:
      throw new Error(`Not available in the app: ${route}`);
  }
}

/** JSON in and out, as over HTTP: `undefined` fields vanish and callers cannot share objects with the store. */
async function request<T>(method: Method, endpoint: string, data?: unknown): Promise<T> {
  const body = data === undefined ? {} : (JSON.parse(JSON.stringify(data)) as Body);
  return JSON.parse(JSON.stringify(await handle(method, endpoint, body))) as T;
}

export const localApi: Api = {
  get: (endpoint) => request('GET', endpoint),
  post: (endpoint, data) => request('POST', endpoint, data),
  patch: (endpoint, data) => request('PATCH', endpoint, data),
  del: (endpoint) => request('DELETE', endpoint),
};
