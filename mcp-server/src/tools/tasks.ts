import { z } from 'zod';
import type { Api } from '../api/client.js';

/** Ids come from an outside program and end up in request paths: nothing that could change one. */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'not a valid id');
const seg = encodeURIComponent;

// The Tallyx API stores notes as Lexical editor state ({ root: ... }), not a plain string.
// Accept either a plain string (wrapped here) or a pre-built Lexical object; null clears notes.
const LexicalStateSchema = z.object({ root: z.any() });
const NotesInputSchema = z.union([z.string(), LexicalStateSchema, z.null()]).optional();

function stringToLexicalState(text: string): { root: unknown } {
  const paragraphs = text.split(/\r?\n/);
  return {
    root: {
      type: 'root',
      version: 1,
      direction: 'ltr',
      format: '',
      indent: 0,
      children: paragraphs.map((line) => ({
        type: 'paragraph',
        version: 1,
        direction: 'ltr',
        format: '',
        indent: 0,
        children: line.length
          ? [
              {
                type: 'text',
                version: 1,
                detail: 0,
                format: 0,
                mode: 'normal',
                style: '',
                text: line,
              },
            ]
          : [],
      })),
    },
  };
}

function normalizeNotes(
  notes: string | { root?: unknown } | null | undefined
): { root: unknown } | null | undefined {
  if (notes === undefined) return undefined;
  if (notes === null) return null;
  if (typeof notes === 'string') return stringToLexicalState(notes);
  return { root: notes.root };
}

// Tool schemas
const ListTasksSchema = z.object({
  view: z.enum(['all', 'today', 'upcoming', 'important', 'completed']).optional(),
  categoryId: id.optional(),
  limit: z.number().min(1).max(100).optional().default(50),
});

const CreateTaskSchema = z.object({
  title: z.string().min(1),
  notes: NotesInputSchema,
  dueDate: z.string().optional(), // ISO date string
  reminderAt: z.string().optional(), // ISO datetime string
  isImportant: z.boolean().optional().default(false),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  categoryId: id.optional(),
  tags: z.array(id).optional(),
});

const UpdateTaskSchema = z.object({
  taskId: id,
  title: z.string().optional(),
  notes: NotesInputSchema,
  dueDate: z.string().nullable().optional(),
  reminderAt: z.string().nullable().optional(),
  isImportant: z.boolean().optional(),
  isCompleted: z.boolean().optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).nullable().optional(),
  categoryId: id.nullable().optional(),
});

const TaskIdSchema = z.object({
  taskId: id,
});

const CompleteTaskSchema = z.object({
  taskId: id,
  completed: z.boolean().default(true),
});

const AddTagSchema = z.object({
  taskId: id,
  tagId: id,
});

export function registerTaskTools() {
  return [
    {
      name: 'tallyx_task_list',
      description: 'List tasks with optional filtering by view or category',
      inputSchema: {
        type: 'object',
        properties: {
          view: {
            type: 'string',
            enum: ['all', 'today', 'upcoming', 'important', 'completed'],
            description: 'Filter tasks by view type',
          },
          categoryId: {
            type: 'string',
            description: 'Filter tasks by category ID',
          },
          limit: {
            type: 'number',
            description: 'Maximum number of tasks to return (1-100, default 50)',
          },
        },
      },
    },
    {
      name: 'tallyx_task_get',
      description: 'Get a specific task by ID',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'The task ID' },
        },
        required: ['taskId'],
      },
    },
    {
      name: 'tallyx_task_create',
      description: 'Create a new task',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Task title (required)' },
          notes: {
            description:
              'Task notes. Pass a plain string (newlines become paragraphs) and it will be converted to Lexical editor state. You may also pass a pre-built Lexical state ({ root: ... }) or null to clear.',
            oneOf: [
              { type: 'string' },
              { type: 'object', properties: { root: {} }, required: ['root'] },
              { type: 'null' },
            ],
          },
          dueDate: { type: 'string', description: 'Due date (ISO format: YYYY-MM-DD); defaults to today when omitted' },
          reminderAt: { type: 'string', description: 'Reminder datetime (ISO format)' },
          isImportant: { type: 'boolean', description: 'Mark as important' },
          difficulty: {
            type: 'string',
            enum: ['easy', 'medium', 'hard'],
            description: 'Task difficulty level',
          },
          categoryId: { type: 'string', description: 'Category ID to assign' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Array of tag IDs to assign',
          },
        },
        required: ['title'],
      },
    },
    {
      name: 'tallyx_task_update',
      description: 'Update an existing task',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'The task ID (required)' },
          title: { type: 'string', description: 'New task title' },
          notes: {
            description:
              'New task notes. Plain string (auto-converted to Lexical), pre-built Lexical state, or null to clear.',
            oneOf: [
              { type: 'string' },
              { type: 'object', properties: { root: {} }, required: ['root'] },
              { type: 'null' },
            ],
          },
          dueDate: { type: ['string', 'null'], description: 'New due date or null to clear' },
          reminderAt: { type: ['string', 'null'], description: 'New reminder or null to clear' },
          isImportant: { type: 'boolean', description: 'Set importance' },
          isCompleted: { type: 'boolean', description: 'Set completion status' },
          difficulty: {
            type: ['string', 'null'],
            enum: ['easy', 'medium', 'hard', null],
            description: 'New difficulty or null to clear',
          },
          categoryId: { type: ['string', 'null'], description: 'New category ID or null to clear' },
        },
        required: ['taskId'],
      },
    },
    {
      name: 'tallyx_task_complete',
      description: 'Mark a task as completed or uncompleted',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'The task ID' },
          completed: { type: 'boolean', description: 'Completion status (default: true)' },
        },
        required: ['taskId'],
      },
    },
    {
      name: 'tallyx_task_delete',
      description: 'Delete a task permanently',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'The task ID' },
        },
        required: ['taskId'],
      },
    },
    {
      name: 'tallyx_task_add_tag',
      description: 'Add a tag to a task',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'The task ID' },
          tagId: { type: 'string', description: 'The tag ID to add' },
        },
        required: ['taskId', 'tagId'],
      },
    },
    {
      name: 'tallyx_task_remove_tag',
      description: 'Remove a tag from a task',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'The task ID' },
          tagId: { type: 'string', description: 'The tag ID to remove' },
        },
        required: ['taskId', 'tagId'],
      },
    },
  ];
}

/** The API has no per-tag route: read the task's tags and write the whole list back. */
async function setTags(api: Api, taskId: string, change: (ids: string[]) => string[]) {
  const { task } = await api.get<{ task: { tags: Array<{ id: string }> } }>(`/tasks/${seg(taskId)}`);
  return api.patch(`/tasks/${seg(taskId)}`, { tagIds: change(task.tags.map((t) => t.id)) });
}

export async function handleTaskTool(
  name: string,
  args: unknown,
  api: Api
) {
  switch (name) {
    case 'tallyx_task_list': {
      const params = ListTasksSchema.parse(args);
      const query = new URLSearchParams();
      // The API calls "upcoming" next7days.
      if (params.view) query.set('view', params.view === 'upcoming' ? 'next7days' : params.view);
      if (params.categoryId) query.set('categoryId', params.categoryId);
      if (params.limit) query.set('limit', params.limit.toString());

      const tasks = await api.get(`/tasks?${query}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(tasks, null, 2) }],
      };
    }

    case 'tallyx_task_get': {
      const { taskId } = TaskIdSchema.parse(args);
      const task = await api.get(`/tasks/${seg(taskId)}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(task, null, 2) }],
      };
    }

    case 'tallyx_task_create': {
      const { tags, ...parsed } = CreateTaskSchema.parse(args);
      // The API field is tagIds; `tags` would be silently dropped.
      const data = { ...parsed, tagIds: tags, notes: normalizeNotes(parsed.notes) };
      const task = await api.post('/tasks', data);
      return {
        content: [{ type: 'text', text: JSON.stringify(task, null, 2) }],
      };
    }

    case 'tallyx_task_update': {
      const { taskId, ...rest } = UpdateTaskSchema.parse(args);
      const data = { ...rest, notes: normalizeNotes(rest.notes) };
      const task = await api.patch(`/tasks/${seg(taskId)}`, data);
      return {
        content: [{ type: 'text', text: JSON.stringify(task, null, 2) }],
      };
    }

    case 'tallyx_task_complete': {
      const { taskId, completed } = CompleteTaskSchema.parse(args);
      const task = await api.patch(`/tasks/${seg(taskId)}`, { isCompleted: completed });
      return {
        content: [{ type: 'text', text: JSON.stringify(task, null, 2) }],
      };
    }

    case 'tallyx_task_delete': {
      const { taskId } = TaskIdSchema.parse(args);
      await api.del(`/tasks/${seg(taskId)}`);
      return {
        content: [{ type: 'text', text: `Task ${taskId} deleted successfully` }],
      };
    }

    case 'tallyx_task_add_tag': {
      const { taskId, tagId } = AddTagSchema.parse(args);
      const result = await setTags(api, taskId, (ids) => (ids.includes(tagId) ? ids : [...ids, tagId]));
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }

    case 'tallyx_task_remove_tag': {
      const { taskId, tagId } = AddTagSchema.parse(args);
      await setTags(api, taskId, (ids) => ids.filter((id) => id !== tagId));
      return {
        content: [{ type: 'text', text: `Tag ${tagId} removed from task ${taskId}` }],
      };
    }

    default:
      throw new Error(`Unknown task tool: ${name}`);
  }
}
