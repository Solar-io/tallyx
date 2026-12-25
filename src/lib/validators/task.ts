import { LIST_MAX, LIST_PAGE } from '@/lib/listLimit';
import { z } from 'zod';
import { normalizeNotesInput } from '@/lib/notes';
import { clientIdSchema } from '@/lib/sync/clientIdSchema';

// Boolean from string (for URL query params)
// z.coerce.boolean() treats ANY non-empty string as true, so we need custom parsing
const booleanFromString = z.union([
  z.boolean(),
  z.string().transform((val) => val === 'true' || val === '1'),
]).optional();

// Date format: YYYY-MM-DD
const dateStringSchema = z.string().regex(
  /^\d{4}-\d{2}-\d{2}$/,
  'Date must be in YYYY-MM-DD format'
);

// Time format: HH:MM (24-hour)
const timeStringSchema = z.string().regex(
  /^([01]\d|2[0-3]):[0-5]\d$/,
  'Time must be in HH:MM format (24-hour)'
);

// Recurrence pattern schema
export const recurrenceSchema = z.object({
  pattern: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
  interval: z.number().int().positive().default(1),
  endDate: dateStringSchema.optional(),
  weekDays: z.array(z.number().int().min(0).max(6)).optional(),
  monthDay: z.union([
    z.number().int().min(1).max(31),
    z.literal('last'),
  ]).optional(),
  baseOnCompletion: z.boolean().optional(),
}).refine(
  (data) => {
    // weekDays only valid for weekly pattern
    if (data.weekDays && data.pattern !== 'weekly') {
      return false;
    }
    // monthDay only valid for monthly pattern
    if (data.monthDay && data.pattern !== 'monthly') {
      return false;
    }
    return true;
  },
  {
    message: 'weekDays requires weekly pattern; monthDay requires monthly pattern',
  }
);

// Subtask settings schema
const subtaskSettingsSchema = z.object({
  autoComplete: z.boolean().optional().default(false),
  showProgress: z.boolean().optional().default(true),
}).nullable().optional();

// ============================================
// Task Create Schema
// ============================================
export const taskCreateSchema = z.object({
  // Optional client-supplied id: makes the create idempotent (see src/lib/sync/clientId.ts).
  id: clientIdSchema,

  title: z.string()
    .min(1, 'Title is required')
    .max(500, 'Title must be 500 characters or less')
    .trim(),

  // Lexical editor state. Accepts the web's object form (`{ root: … }`),
  // `null`, OR a plain string (iOS pushes notes as a string — SYNC-001).
  // The `.transform` normalizes ALL forms to the canonical `{ root: … }`
  // object (or `null`) via the shared helper, so POST/PATCH/future consumers
  // are covered in one place. Absent `notes` on PATCH stays `undefined`
  // (transform not run) so the column is left unchanged.
  notes: z
    .union([z.object({ root: z.any() }), z.string(), z.null()])
    .transform(normalizeNotesInput)
    .optional(),

  categoryId: z.string().nullable().optional(),

  tagIds: z.array(z.string()).optional().default([]),

  dueDate: dateStringSchema.nullable().optional(),

  dueTime: timeStringSchema.nullable().optional(),

  reminderAt: z.string().datetime({
    message: 'reminderAt must be a valid ISO 8601 datetime'
  }).nullable().optional(),

  duration: z.number()
    .int()
    .positive('Duration must be positive')
    .max(1440, 'Duration cannot exceed 24 hours (1440 minutes)')
    .nullable()
    .optional(),

  priority: z.enum(['high', 'medium', 'low', 'none']).default('none'),

  difficulty: z.enum(['easy', 'medium', 'hard']).nullable().optional(),

  isImportant: z.boolean().default(false),

  recurrence: recurrenceSchema.nullable().optional(),

  parentTaskId: z.string().nullable().optional(),

  subtaskSettings: subtaskSettingsSchema,
});

// ============================================
// Task Update Schema
// ============================================
export const taskUpdateSchema = taskCreateSchema.omit({ id: true }).partial().extend({
  // `.partial()` keeps the create schema's defaults in zod 4, so a PATCH that omitted these would
  // reset them (completing a task wiped its priority, importance and tags). Re-declare them with
  // no default: absent means "leave unchanged".
  tagIds: z.array(z.string()).optional(),
  priority: z.enum(['high', 'medium', 'low', 'none']).optional(),
  isImportant: z.boolean().optional(),
  isCompleted: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  // Client-reported completion time (offline sync). Bounded server-side.
  completedAt: z.string().datetime({ offset: true }).optional(),
});

/**
 * Optional body of POST /api/tasks/:id/complete. No body = toggle.
 * With a body the target state is absolute and the call is idempotent.
 */
export const taskCompleteBodySchema = z.object({
  completed: z.boolean(),
  completedAt: z.string().datetime({ offset: true }).optional(),
});

// ============================================
// Task Query Schema (URL params)
// ============================================
export const taskQuerySchema = z.object({
  // View presets
  view: z.enum([
    'all',
    'today',
    'important',
    'planned',
    'next7days',
    'overdue',
    'completed',
    'reminders',
    'archived',
  ]).optional(),

  // Filters
  categoryId: z.string().optional(),
  categoryIds: z.string().optional(), // Comma-separated IDs (for parent+children)
  tagIds: z.string().optional(), // Comma-separated IDs
  priority: z.enum(['high', 'medium', 'low', 'none']).optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  isImportant: booleanFromString,
  isCompleted: booleanFromString,
  isArchived: booleanFromString,
  dueDateFrom: dateStringSchema.optional(),
  dueDateTo: dateStringSchema.optional(),
  search: z.string().max(200).optional(),

  // Subtask filtering
  parentTaskId: z.union([
    z.literal('null').transform(() => null),
    z.string(),
  ]).optional(), // null = root tasks only, string = children of that task
  includeSubtasks: booleanFromString,

  // Sorting
  sortBy: z.enum([
    'dueDate',
    'priority',
    'difficulty',
    'duration',
    'createdAt',
    'title',
    'sortOrder',
  ]).default('sortOrder'),
  sortOrder: z.enum(['asc', 'desc']).default('asc'),
  // Second sort level ('none' = off)
  sortBy2: z.enum([
    'dueDate',
    'priority',
    'difficulty',
    'duration',
    'createdAt',
    'title',
    'none',
  ]).default('none'),
  sortOrder2: z.enum(['asc', 'desc']).default('asc'),

  // Grouping (for UI purposes - not implemented in query)
  groupBy: z.enum([
    'none',
    'category',
    'dueDate',
    'priority',
    'difficulty',
  ]).default('none'),

  // Pagination: the app asks for one page of root tasks, then a longer one on "Show more".
  limit: z.coerce.number().int().positive().max(LIST_MAX).default(LIST_PAGE),
  offset: z.coerce.number().int().nonnegative().default(0),
});

// ============================================
// Bulk Action Schema
// ============================================
export const bulkActionSchema = z.object({
  // Match the task-list page limit so Select all can submit one atomic delete.
  taskIds: z.array(z.string()).min(1, 'At least one task is required').max(500, 'Cannot perform bulk action on more than 500 tasks'),
  action: z.enum(['complete', 'uncomplete', 'archive', 'delete', 'setCategory', 'addTags', 'removeTags', 'setPriority', 'setDifficulty', 'setDueDate']),
  payload: z.record(z.string(), z.any()).optional(),
}).superRefine((data, ctx) => {
  if (data.action !== 'setDueDate') return;
  const result = z.object({ dueDate: dateStringSchema.length(10).nullable() }).safeParse(data.payload);
  if (!result.success) {
    for (const issue of result.error.issues) {
      ctx.addIssue({ ...issue, path: ['payload', ...issue.path] });
    }
  }
});

// ============================================
// Type Exports
// ============================================
export type TaskCreateInput = z.infer<typeof taskCreateSchema>;
export type TaskUpdateInput = z.infer<typeof taskUpdateSchema>;
export type TaskQueryInput = z.infer<typeof taskQuerySchema>;
export type BulkActionInput = z.infer<typeof bulkActionSchema>;
