import { describe, it, expect } from 'vitest';
import {
  analyzeTaskChanges,
  determineInvalidationStrategy,
  hasViewAffectingChanges,
} from '@/lib/cacheInvalidation';
import type { TaskWithRelations } from '@/types';

// Helper to create a mock task
function createMockTask(overrides: Partial<TaskWithRelations> = {}): TaskWithRelations {
  return {
    id: 'task-1',
    userId: 'user-1',
    title: 'Test Task',
    notes: null,
    categoryId: null,
    dueDate: null,
    dueTime: null,
    reminderAt: null,
    duration: null,
    priority: 'none',
    difficulty: null,
    isCompleted: false,
    isImportant: false,
    isArchived: false,
    sortOrder: 0,
    parentTaskId: null,
    recurrence: null,
    subtaskSettings: null,
    createdAt: new Date('2025-01-01'),
    updatedAt: new Date('2025-01-01'),
    category: null,
    tags: [],
    attachments: [],
    ...overrides,
  };
}

describe('analyzeTaskChanges', () => {
  it('should detect no changes when task is identical', () => {
    const task = createMockTask();
    const changes = analyzeTaskChanges(task, task);

    expect(changes.categoryChanged).toBe(false);
    expect(changes.completionChanged).toBe(false);
    expect(changes.dueDateChanged).toBe(false);
    expect(changes.importanceChanged).toBe(false);
    expect(changes.archiveChanged).toBe(false);
  });

  it('should detect category change', () => {
    const oldTask = createMockTask({ categoryId: 'cat-1' });
    const newTask = createMockTask({ categoryId: 'cat-2' });
    const changes = analyzeTaskChanges(oldTask, newTask);

    expect(changes.categoryChanged).toBe(true);
    expect(changes.oldCategoryId).toBe('cat-1');
    expect(changes.newCategoryId).toBe('cat-2');
  });

  it('should detect completion change', () => {
    const oldTask = createMockTask({ isCompleted: false });
    const newTask = createMockTask({ isCompleted: true });
    const changes = analyzeTaskChanges(oldTask, newTask);

    expect(changes.completionChanged).toBe(true);
    expect(changes.wasCompleted).toBe(false);
    expect(changes.isNowCompleted).toBe(true);
  });

  it('should detect due date change', () => {
    const oldTask = createMockTask({ dueDate: '2025-01-10' });
    const newTask = createMockTask({ dueDate: '2025-01-15' });
    const changes = analyzeTaskChanges(oldTask, newTask);

    expect(changes.dueDateChanged).toBe(true);
    expect(changes.oldDueDate).toBe('2025-01-10');
    expect(changes.newDueDate).toBe('2025-01-15');
  });

  it('should detect importance change', () => {
    const oldTask = createMockTask({ isImportant: false });
    const newTask = createMockTask({ isImportant: true });
    const changes = analyzeTaskChanges(oldTask, newTask);

    expect(changes.importanceChanged).toBe(true);
    expect(changes.wasImportant).toBe(false);
    expect(changes.isNowImportant).toBe(true);
  });

  it('should detect archive change', () => {
    const oldTask = createMockTask({ isArchived: false });
    const newTask = createMockTask({ isArchived: true });
    const changes = analyzeTaskChanges(oldTask, newTask);

    expect(changes.archiveChanged).toBe(true);
  });

  it('should detect parent change', () => {
    const oldTask = createMockTask({ parentTaskId: null });
    const newTask = createMockTask({ parentTaskId: 'parent-1' });
    const changes = analyzeTaskChanges(oldTask, newTask);

    expect(changes.parentChanged).toBe(true);
  });

  it('should assume all changes when no previous task', () => {
    const newTask = createMockTask({ categoryId: 'cat-1', isCompleted: true });
    const changes = analyzeTaskChanges(undefined, newTask);

    expect(changes.categoryChanged).toBe(true);
    expect(changes.completionChanged).toBe(true);
    expect(changes.dueDateChanged).toBe(true);
    expect(changes.importanceChanged).toBe(true);
  });

  it('should detect multiple simultaneous changes', () => {
    const oldTask = createMockTask({
      categoryId: 'cat-1',
      isCompleted: false,
      isImportant: false,
    });
    const newTask = createMockTask({
      categoryId: 'cat-2',
      isCompleted: true,
      isImportant: true,
    });
    const changes = analyzeTaskChanges(oldTask, newTask);

    expect(changes.categoryChanged).toBe(true);
    expect(changes.completionChanged).toBe(true);
    expect(changes.importanceChanged).toBe(true);
  });
});

describe('determineInvalidationStrategy', () => {
  it('should invalidate all lists on archive change', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ isArchived: false }),
      createMockTask({ isArchived: true })
    );
    const task = createMockTask({ isArchived: true });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateAllLists).toBe(true);
    expect(strategy.invalidateDetail).toBe(true);
  });

  it('should invalidate old and new categories on category change', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ categoryId: 'cat-1' }),
      createMockTask({ categoryId: 'cat-2' })
    );
    const task = createMockTask({ categoryId: 'cat-2' });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateCategories).toContain('cat-1');
    expect(strategy.invalidateCategories).toContain('cat-2');
    expect(strategy.invalidateViews).toContain('all');
  });

  it('should invalidate completed view on completion change', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ isCompleted: false }),
      createMockTask({ isCompleted: true })
    );
    const task = createMockTask({ isCompleted: true });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateViews).toContain('completed');
  });

  it('should invalidate today view when task completed with today due date', () => {
    const now = new Date();
    const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    const changes = analyzeTaskChanges(
      createMockTask({ isCompleted: false, dueDate: today }),
      createMockTask({ isCompleted: true, dueDate: today })
    );
    const task = createMockTask({ isCompleted: true, dueDate: today });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateViews).toContain('completed');
    expect(strategy.invalidateViews).toContain('today');
  });

  it('should invalidate overdue view when task has past due date', () => {
    const pastDate = '2020-01-01';
    const changes = analyzeTaskChanges(
      createMockTask({ isCompleted: false, dueDate: pastDate }),
      createMockTask({ isCompleted: true, dueDate: pastDate })
    );
    const task = createMockTask({ isCompleted: true, dueDate: pastDate });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateViews).toContain('overdue');
  });

  it('should invalidate planned and date views on due date change', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ dueDate: '2025-01-10' }),
      createMockTask({ dueDate: '2025-01-15' })
    );
    const task = createMockTask({ dueDate: '2025-01-15' });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateViews).toContain('planned');
  });

  it('should invalidate important view on importance change', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ isImportant: false }),
      createMockTask({ isImportant: true })
    );
    const task = createMockTask({ isImportant: true });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateViews).toContain('important');
  });

  it('should invalidate reminders view on reminder change', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ reminderAt: null }),
      createMockTask({ reminderAt: new Date('2025-01-15') })
    );
    const task = createMockTask({ reminderAt: new Date('2025-01-15') });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateViews).toContain('reminders');
  });

  it('should set subtask invalidation when task has parent', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ parentTaskId: 'parent-1', isCompleted: false }),
      createMockTask({ parentTaskId: 'parent-1', isCompleted: true })
    );
    const task = createMockTask({ parentTaskId: 'parent-1', isCompleted: true });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateSubtasks).not.toBeNull();
    expect(strategy.invalidateSubtasks?.parentId).toBe('parent-1');
    expect(strategy.invalidateSubtasks?.invalidateList).toBe(true);
    expect(strategy.invalidateSubtasks?.invalidateProgress).toBe(true);
  });

  it('should invalidate parent progress only when subtask completion changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ parentTaskId: 'parent-1', title: 'Old Title' }),
      createMockTask({ parentTaskId: 'parent-1', title: 'New Title' })
    );
    const task = createMockTask({ parentTaskId: 'parent-1', title: 'New Title' });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateSubtasks).not.toBeNull();
    expect(strategy.invalidateSubtasks?.invalidateList).toBe(true);
    expect(strategy.invalidateSubtasks?.invalidateProgress).toBe(false);
  });

  it('should fallback to "all" view when no specific changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ title: 'Old Title' }),
      createMockTask({ title: 'New Title' })
    );
    const task = createMockTask({ title: 'New Title' });
    const strategy = determineInvalidationStrategy(changes, task);

    expect(strategy.invalidateViews).toContain('all');
    expect(strategy.invalidateAllLists).toBe(false);
  });
});

describe('hasViewAffectingChanges', () => {
  it('should return false for title-only changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ title: 'Old Title' }),
      createMockTask({ title: 'New Title' })
    );

    expect(hasViewAffectingChanges(changes)).toBe(false);
  });

  it('should return true for category changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ categoryId: 'cat-1' }),
      createMockTask({ categoryId: 'cat-2' })
    );

    expect(hasViewAffectingChanges(changes)).toBe(true);
  });

  it('should return true for completion changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ isCompleted: false }),
      createMockTask({ isCompleted: true })
    );

    expect(hasViewAffectingChanges(changes)).toBe(true);
  });

  it('should return true for due date changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ dueDate: '2025-01-10' }),
      createMockTask({ dueDate: '2025-01-15' })
    );

    expect(hasViewAffectingChanges(changes)).toBe(true);
  });

  it('should return true for importance changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ isImportant: false }),
      createMockTask({ isImportant: true })
    );

    expect(hasViewAffectingChanges(changes)).toBe(true);
  });

  it('should return true for archive changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ isArchived: false }),
      createMockTask({ isArchived: true })
    );

    expect(hasViewAffectingChanges(changes)).toBe(true);
  });

  it('should return true for parent changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ parentTaskId: null }),
      createMockTask({ parentTaskId: 'parent-1' })
    );

    expect(hasViewAffectingChanges(changes)).toBe(true);
  });

  it('should return false for priority/difficulty only changes', () => {
    const changes = analyzeTaskChanges(
      createMockTask({ priority: 'low', difficulty: 'easy' }),
      createMockTask({ priority: 'high', difficulty: 'hard' })
    );

    expect(hasViewAffectingChanges(changes)).toBe(false);
  });
});

describe('reminders as the local copy stores them (ISO strings)', () => {
  const at = (reminderAt: unknown) => createMockTask({ reminderAt: reminderAt as Date });

  it('sees a change, and no change, without throwing', () => {
    expect(analyzeTaskChanges(at('2099-05-10T09:00:00.000Z'), at('2099-05-11T09:00:00.000Z')).reminderChanged).toBe(true);
    expect(analyzeTaskChanges(at('2099-05-10T09:00:00.000Z'), at('2099-05-10T09:00:00.000Z')).reminderChanged).toBe(false);
    expect(analyzeTaskChanges(at('2099-05-10T09:00:00.000Z'), at(null)).reminderChanged).toBe(true);
    expect(analyzeTaskChanges(at('2099-05-10T09:00:00.000Z'), at(new Date('2099-05-10T09:00:00.000Z'))).reminderChanged).toBe(false);
  });
});
