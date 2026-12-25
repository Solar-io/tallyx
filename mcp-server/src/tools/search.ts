import { z } from 'zod';
import type { Api } from '../api/client.js';

/** Ids come from an outside program: nothing that could change the request. */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'not a valid id');

const SearchTasksSchema = z.object({
  query: z.string().min(1),
  includeCompleted: z.boolean().optional().default(false),
  categoryId: id.optional(),
  tagIds: z.array(id).optional(),
  limit: z.number().min(1).max(100).optional().default(20),
});

const DueTodaySchema = z.object({
  includeOverdue: z.boolean().optional().default(true),
});

const UpcomingSchema = z.object({
  days: z.number().min(1).max(30).optional().default(7),
});

/** The calendar date `offset` days from today, on this computer's clock. */
function day(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function registerSearchTools() {
  return [
    {
      name: 'tallyx_search',
      description: 'Search tasks and subtasks by title, notes or tag name',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query (required)' },
          includeCompleted: { type: 'boolean', description: 'Include completed tasks' },
          categoryId: { type: 'string', description: 'Filter by category' },
          tagIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Filter by tag IDs',
          },
          limit: { type: 'number', description: 'Max results (1-100, default 20)' },
        },
        required: ['query'],
      },
    },
    {
      name: 'tallyx_search_due_today',
      description: 'Get tasks due today (optionally including overdue)',
      inputSchema: {
        type: 'object',
        properties: {
          includeOverdue: { type: 'boolean', description: 'Include overdue tasks (default: true)' },
        },
      },
    },
    {
      name: 'tallyx_search_upcoming',
      description: 'Get tasks due within the next N days',
      inputSchema: {
        type: 'object',
        properties: {
          days: { type: 'number', description: 'Number of days to look ahead (1-30, default 7)' },
        },
      },
    },
    {
      name: 'tallyx_search_overdue',
      description: 'Get all overdue tasks',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'tallyx_search_important',
      description: 'Get all important/starred tasks',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
  ];
}

export async function handleSearchTool(
  name: string,
  args: unknown,
  api: Api
) {
  switch (name) {
    case 'tallyx_search': {
      const params = SearchTasksSchema.parse(args);
      const query = new URLSearchParams();
      query.set('search', params.query);
      query.set('includeSubtasks', 'true');
      if (!params.includeCompleted) query.set('isCompleted', 'false');
      if (params.categoryId) query.set('categoryId', params.categoryId);
      if (params.tagIds) query.set('tagIds', params.tagIds.join(','));
      query.set('limit', params.limit.toString());

      const { tasks } = await api.get<{ tasks: unknown[] }>(`/tasks?${query}`);
      // The server's limit does not apply to subtasks, so apply it here.
      const results = { tasks: tasks.slice(0, params.limit) };
      return {
        content: [{ type: 'text', text: JSON.stringify(results, null, 2) }],
      };
    }

    case 'tallyx_search_due_today': {
      const params = DueTodaySchema.parse(args);
      const query = new URLSearchParams();
      // Dates from this computer's clock: the server's "today" view goes by the UTC date, and no
      // view covers "today or earlier".
      if (!params.includeOverdue) query.set('dueDateFrom', day(0));
      query.set('dueDateTo', day(0));
      query.set('isCompleted', 'false');

      const tasks = await api.get(`/tasks?${query}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(tasks, null, 2) }],
      };
    }

    case 'tallyx_search_upcoming': {
      const params = UpcomingSchema.parse(args);
      const query = new URLSearchParams();
      query.set('dueDateFrom', day(0));
      query.set('dueDateTo', day(params.days));
      query.set('isCompleted', 'false');

      const tasks = await api.get(`/tasks?${query}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(tasks, null, 2) }],
      };
    }

    case 'tallyx_search_overdue': {
      const tasks = await api.get('/tasks?view=overdue');
      return {
        content: [{ type: 'text', text: JSON.stringify(tasks, null, 2) }],
      };
    }

    case 'tallyx_search_important': {
      const tasks = await api.get('/tasks?view=important');
      return {
        content: [{ type: 'text', text: JSON.stringify(tasks, null, 2) }],
      };
    }

    default:
      throw new Error(`Unknown search tool: ${name}`);
  }
}
