// Base record types. Written out here so the apps need no database package; where the source has a
// database schema, tests/unit/recordTypes.test.ts holds these equal to it.
export interface User {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  lastActiveAt: Date | null;
}

export interface Category {
  id: string;
  userId: string;
  parentId: string | null;
  name: string;
  color: string;
  icon: string | null;
  sortOrder: number;
  depth: number;
  path: string;
  createdAt: Date | null;
  updatedAt: Date | null;
  rev: number;
}

export interface Tag {
  id: string;
  userId: string;
  name: string;
  color: string;
  createdAt: Date | null;
  rev: number;
}

// A task's columns are not typed: every field reads as `any`.
export type Task = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [column: string]: any;
};

export interface Attachment {
  id: string;
  taskId: string;
  filename: string;
  originalName: string;
  mimeType: string;
  size: number;
  path: string;
  createdAt: Date | null;
}

// Enums
export type Priority = 'high' | 'medium' | 'low' | 'none';
export type Difficulty = 'easy' | 'medium' | 'hard' | null;

// Extended types
export interface CategoryTreeNode extends Category {
  children: CategoryTreeNode[];
}

export interface TaskWithRelations extends Task {
  category: Category | null;
  tags: Tag[];
  attachments: Attachment[];
  /** Direct subtasks, set on list rows that have any. */
  subtaskCounts?: { total: number; completed: number };
}

// Filter types
export interface TaskFilters {
  view?: TaskView;
  categoryId?: string;
  categoryIds?: string[];
  tagIds?: string[];
  priority?: Priority;
  difficulty?: Difficulty;
  search?: string;
  isCompleted?: boolean;
  isArchived?: boolean;
  dueDateFrom?: string;
  dueDateTo?: string;
  sortBy?: 'sortOrder' | 'dueDate' | 'priority' | 'difficulty' | 'duration' | 'createdAt' | 'title';
  sortOrder?: 'asc' | 'desc';
  sortBy2?: 'none' | 'dueDate' | 'priority' | 'difficulty' | 'duration' | 'createdAt' | 'title';
  sortOrder2?: 'asc' | 'desc';
  groupBy?: 'none' | 'dueDate' | 'category' | 'priority' | 'difficulty';
  parentTaskId?: string | null; // null = root tasks only, string = children of that task, undefined = all
  includeSubtasks?: boolean;    // Include subtasks in flat list
  limit?: number;               // Root tasks to load; default one page
}

// Query result types
export interface TaskQueryResult {
  task: Task;
  category: Category | null;
}

export interface CategoryWithTaskCount extends Category {
  taskCount: number;
}

export interface TagWithTaskCount extends Tag {
  taskCount: number;
}

// Statistics types
export interface TaskStatistics {
  total: number;
  completed: number;
  overdue: number;
  dueToday: number;
  important: number;
  byPriority: Record<Priority, number>;
  byDifficulty: Record<NonNullable<Difficulty>, number>;
}

// Recurrence pattern for repeating tasks
export interface RecurrencePattern {
  pattern: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;        // Every N days/weeks/months/years
  endDate?: string;        // ISO date string
  weekDays?: number[];     // 0-6 for weekly (Sunday = 0)
  monthDay?: number | 'last'; // 1-31 or 'last' for monthly
  baseOnCompletion?: boolean;  // true = next from completion, false = next from due date
}

// Subtask settings for parent tasks
export interface SubtaskSettings {
  autoComplete?: boolean;  // Auto-complete parent when all subtasks done (default: false)
  showProgress?: boolean;  // Show progress indicator (default: true)
}

// Subtask progress information
export interface SubtaskProgress {
  total: number;
  completed: number;
  percentage: number;
}

// Task with subtask counts
export interface TaskWithSubtaskInfo extends Task {
  subtaskCount: number;
  completedSubtaskCount: number;
}

// Extended task with loaded subtasks
export interface TaskWithSubtasks extends TaskWithRelations {
  subtasks: TaskWithRelations[];
  subtaskCount: number;
  completedSubtaskCount: number;
  progress: number; // 0-100 percentage
}

// Tree node for hierarchical display
export interface TaskTreeNode extends TaskWithRelations {
  children: TaskTreeNode[];
  depth: number;
}

// View preset names
export type TaskView =
  | 'all'        // All non-archived tasks
  | 'today'      // My Day - tasks due today
  | 'important'  // isImportant = true
  | 'planned'    // Has due date
  | 'reminders'  // Tasks with reminders set
  | 'next7days'  // Due within 7 days
  | 'overdue'    // Past due, not completed
  | 'completed'  // Completed tasks
  | 'archived';  // Archived tasks, with restore

// API response types
export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

export interface PaginatedApiResponse<T> extends ApiResponse<T[]> {
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
}

// Task API response wrapper
export interface TaskResponse {
  task: TaskWithRelations;
}

// Task list API response
export interface TaskListResponse {
  tasks: TaskWithRelations[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
}

// Simple success response
export interface SuccessResponse {
  success: boolean;
}

// Error response
export interface ErrorResponse {
  error: string;
  code?: string;
  details?: Record<string, string[]>;
}

// Task input types for create and update operations
export type TaskCreateInput = {
  title: string;
  notes?: unknown;
  categoryId?: string | null;
  tagIds?: string[];
  dueDate?: string | null;
  dueTime?: string | null;
  reminderAt?: string | null;
  duration?: number | null;
  priority?: Priority;
  difficulty?: Difficulty;
  isImportant?: boolean;
  recurrence?: RecurrencePattern | null;
  parentTaskId?: string | null;
  subtaskSettings?: SubtaskSettings | null;
};

export type TaskUpdateInput = Partial<TaskCreateInput> & {
  isCompleted?: boolean;
  isArchived?: boolean;
};

// Edit Context types for separating parent and subtask editing modes
export interface ParentEditContext {
  type: 'parent';
  taskId: string;
}

export interface SubtaskEditContext {
  type: 'subtask';
  taskId: string;
  parentId: string;
  parentTitle?: string;
}

export type EditContext = ParentEditContext | SubtaskEditContext;

// Type guards for EditContext
export function isParentEditContext(context: EditContext | null): context is ParentEditContext {
  return context !== null && context.type === 'parent';
}

export function isSubtaskEditContext(context: EditContext | null): context is SubtaskEditContext {
  return context !== null && context.type === 'subtask';
}

// Cache Invalidation types for targeted query invalidation
/**
 * Represents what changed between old and new task state
 */
export interface TaskChanges {
  categoryChanged: boolean;
  completionChanged: boolean;
  dueDateChanged: boolean;
  importanceChanged: boolean;
  reminderChanged: boolean;
  archiveChanged: boolean;
  priorityChanged: boolean;
  difficultyChanged: boolean;
  parentChanged: boolean;
  // Preserve values for more specific invalidation
  oldCategoryId: string | null;
  newCategoryId: string | null;
  oldDueDate: string | null;
  newDueDate: string | null;
  wasCompleted: boolean;
  isNowCompleted: boolean;
  wasImportant: boolean;
  isNowImportant: boolean;
}

/**
 * Result of invalidation analysis
 */
export interface InvalidationStrategy {
  invalidateDetail: boolean;      // Always true
  invalidateAllLists: boolean;    // Fallback/archive changes
  invalidateCategories: string[]; // Specific category IDs to invalidate
  invalidateViews: TaskView[];    // Specific views to invalidate
  invalidateSubtasks: {
    parentId: string;
    invalidateList: boolean;
    invalidateProgress: boolean;
  } | null;
}

// Event System Types

/**
 * All possible UI store events
 */
export type UIStoreEventType =
  | 'editContextChanged'
  | 'viewChanged'
  | 'mobileActivePanelChanged'
  | 'selectedCategoryChanged'
  | 'sidebarCollapsedChanged'
  | 'searchQueryChanged'
  | 'multiSelectModeChanged';

/**
 * Payload types for each event
 */
export interface UIStoreEventPayloads {
  editContextChanged: {
    oldContext: EditContext | null;
    newContext: EditContext | null;
  };
  viewChanged: {
    oldView: TaskView;
    newView: TaskView;
  };
  mobileActivePanelChanged: {
    oldPanel: 'left' | 'center' | 'right';
    newPanel: 'left' | 'center' | 'right';
  };
  selectedCategoryChanged: {
    oldCategoryId: string | null;
    newCategoryId: string | null;
    childIds?: string[];
  };
  sidebarCollapsedChanged: {
    oldCollapsed: boolean;
    newCollapsed: boolean;
  };
  searchQueryChanged: {
    oldQuery: string;
    newQuery: string;
  };
  multiSelectModeChanged: {
    oldMode: boolean;
    newMode: boolean;
    selectedIds: Set<string>;
  };
}

/**
 * Event handler signature
 */
export type UIStoreEventHandler<T extends UIStoreEventType> = (
  payload: UIStoreEventPayloads[T]
) => void;

/**
 * Unsubscribe function returned by subscribe
 */
export type Unsubscribe = () => void;

// ============================================
// Mutation Isolation Types (Phase 2 Week 4)
// ============================================

/**
 * Defines what cache entries a mutation affects, enabling conflict detection
 */
export interface ResourceScope {
  /** Primary task ID being mutated */
  taskId: string;

  /** Parent task ID if this is a subtask operation */
  parentTaskId: string | null;

  /** Category IDs affected (for list invalidation) */
  categoryIds: string[];

  /** Views that will be invalidated */
  views: TaskView[];

  /** Whether this affects subtask lists */
  affectsSubtaskList: boolean;

  /** Whether this affects task detail cache */
  affectsTaskDetail: boolean;
}

/**
 * Types of conflicts between mutations
 */
export type ConflictType =
  | 'same-task'           // Two mutations on exact same task
  | 'parent-child'        // One mutation on parent, one on child
  | 'sibling-subtasks'    // Two mutations on subtasks of same parent
  | 'overlapping-lists'   // Both affect same category/view lists
  | 'none';               // No conflict

/**
 * Cache snapshot captured before optimistic update
 */
export interface CacheSnapshot {
  /** Timestamp of snapshot */
  snapshotTime: number;

  /** Resource scope this snapshot covers */
  resourceScope: ResourceScope;

  /** Task detail cache entry */
  taskDetail: TaskWithRelations | null;

  /** Affected list cache entries (keyed by query key string) */
  taskLists: Map<string, TaskWithRelations[]>;

  /** Subtask list if applicable */
  subtaskList: TaskWithRelations[] | null;

  /** Progress data if applicable */
  progress: SubtaskProgress | null;
}

/**
 * Metadata for a mutation instance
 */
export interface MutationMetadata<TVariables = unknown, TContext = unknown> {
  /** Unique identifier for this mutation instance */
  id: string;

  /** Timestamp when mutation was initiated */
  timestamp: number;

  /** Resources this mutation will read/write */
  affectedResources: ResourceScope;

  /** Snapshot of affected cache entries before optimistic update */
  cacheSnapshot: CacheSnapshot;

  /** Current state in the lifecycle */
  state: 'pending' | 'optimistic' | 'executing' | 'settled' | 'rolled-back';

  /** Original mutation variables */
  variables: TVariables;

  /** Context returned by onMutate */
  context: TContext | undefined;
}

/**
 * Result of conflict analysis
 */
export interface ConflictAnalysis {
  /** Whether a conflict exists */
  hasConflict: boolean;

  /** Type of conflict detected */
  conflictType: ConflictType;

  /** IDs of conflicting mutations */
  conflictingMutationIds: string[];

  /** Recommended action */
  action: 'proceed' | 'queue' | 'reject';

  /** Human-readable reason */
  reason: string;
}

/**
 * Queued mutation waiting to execute
 */
export interface QueuedMutation<TVariables = unknown> {
  id: string;
  variables: TVariables;
  resourceScope: ResourceScope;
  execute: () => Promise<unknown>;
  priority: number;
  enqueuedAt: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * Custom error for mutation conflicts
 */
export class MutationConflictError extends Error {
  constructor(
    public readonly analysis: ConflictAnalysis,
    message?: string
  ) {
    super(message || `Mutation conflict: ${analysis.conflictType}`);
    this.name = 'MutationConflictError';
  }
}
