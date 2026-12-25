import { describe, it, expect, beforeEach } from 'vitest';
import { useUIStore } from '@/stores/uiStore';
import { isParentEditContext, isSubtaskEditContext } from '@/types';

describe('EditContext', () => {
  beforeEach(() => {
    // Reset store state before each test
    useUIStore.setState({
      editContext: null,
      detailPanelOpen: false,
    });
  });

  describe('selectParentTask', () => {
    it('should set editContext with type parent', () => {
      const store = useUIStore.getState();

      store.selectParentTask('task-123');

      const state = useUIStore.getState();
      expect(state.editContext).toEqual({
        type: 'parent',
        taskId: 'task-123',
      });
      expect(state.detailPanelOpen).toBe(true);
    });
  });

  describe('selectSubtask', () => {
    it('should set editContext with type subtask', () => {
      const store = useUIStore.getState();

      store.selectSubtask('subtask-456', 'parent-123', 'Parent Task');

      const state = useUIStore.getState();
      expect(state.editContext).toEqual({
        type: 'subtask',
        taskId: 'subtask-456',
        parentId: 'parent-123',
        parentTitle: 'Parent Task',
      });
      expect(state.detailPanelOpen).toBe(true);
    });

    it('should set editContext without parentTitle', () => {
      const store = useUIStore.getState();

      store.selectSubtask('subtask-456', 'parent-123');

      const state = useUIStore.getState();
      expect(state.editContext).toEqual({
        type: 'subtask',
        taskId: 'subtask-456',
        parentId: 'parent-123',
        parentTitle: undefined,
      });
    });
  });

  describe('clearEditContext', () => {
    it('should clear editContext and close detail panel', () => {
      const store = useUIStore.getState();

      store.selectParentTask('task-123');

      let state = useUIStore.getState();
      expect(state.editContext).not.toBeNull();

      store.clearEditContext();

      state = useUIStore.getState();
      expect(state.editContext).toBeNull();
      expect(state.detailPanelOpen).toBe(false);
    });
  });

  describe('Type guards', () => {
    it('isParentEditContext should return true for parent context', () => {
      const context = { type: 'parent' as const, taskId: 'task-123' };
      expect(isParentEditContext(context)).toBe(true);
      expect(isSubtaskEditContext(context)).toBe(false);
    });

    it('isSubtaskEditContext should return true for subtask context', () => {
      const context = {
        type: 'subtask' as const,
        taskId: 'subtask-456',
        parentId: 'parent-123',
        parentTitle: 'Parent Task'
      };
      expect(isSubtaskEditContext(context)).toBe(true);
      expect(isParentEditContext(context)).toBe(false);
    });

    it('type guards should return false for null', () => {
      expect(isParentEditContext(null)).toBe(false);
      expect(isSubtaskEditContext(null)).toBe(false);
    });
  });

  describe('setEditContext', () => {
    it('should set editContext directly', () => {
      const store = useUIStore.getState();

      store.setEditContext({ type: 'parent', taskId: 'task-789' });

      const state = useUIStore.getState();
      expect(state.editContext).toEqual({
        type: 'parent',
        taskId: 'task-789',
      });
      expect(state.detailPanelOpen).toBe(true);
    });

    it('should clear when passed null', () => {
      const store = useUIStore.getState();

      store.selectParentTask('task-123');
      store.setEditContext(null);

      const state = useUIStore.getState();
      expect(state.editContext).toBeNull();
      expect(state.detailPanelOpen).toBe(false);
    });
  });
});
