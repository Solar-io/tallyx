import { describe, it, expect } from 'vitest';
import { taskUpdateSchema, taskCreateSchema } from '@/lib/validators/task';

describe('taskUpdateSchema', () => {
  it('leaves priority, importance and tags absent when a PATCH only completes the task', () => {
    const data = taskUpdateSchema.parse({ isCompleted: true });
    expect(data).toEqual({ isCompleted: true });
    expect('priority' in data).toBe(false);
    expect('isImportant' in data).toBe(false);
    expect('tagIds' in data).toBe(false);
  });

  it('still carries the fields the client does send', () => {
    expect(taskUpdateSchema.parse({ priority: 'high', isImportant: true, tagIds: ['a'] })).toEqual({
      priority: 'high',
      isImportant: true,
      tagIds: ['a'],
    });
  });

  it('rejects an invalid priority', () => {
    expect(taskUpdateSchema.safeParse({ priority: 'urgent' }).success).toBe(false);
  });

  it('create still defaults them', () => {
    const data = taskCreateSchema.parse({ title: 'x' });
    expect(data.priority).toBe('none');
    expect(data.isImportant).toBe(false);
    expect(data.tagIds).toEqual([]);
  });
});
