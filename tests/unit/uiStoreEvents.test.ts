import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useUIStore } from '@/stores/uiStore';
import { uiEventBus } from '@/lib/eventBus';

describe('UIStore Event Emission', () => {
  beforeEach(() => {
    // Reset store state
    useUIStore.setState({
      editContext: null,
      detailPanelOpen: false,
      currentView: 'all',
      selectedCategoryId: null,
      mobileActivePanel: 'center',
      sidebarCollapsed: false,
      searchQuery: '',
      isMultiSelectMode: false,
    });
    uiEventBus.clearHistory();
    uiEventBus.setLogging(false);
  });

  describe('editContextChanged', () => {
    it('should emit when selectParentTask is called', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('editContextChanged', handler);

      useUIStore.getState().selectParentTask('task-123');

      expect(handler).toHaveBeenCalledWith({
        oldContext: null,
        newContext: { type: 'parent', taskId: 'task-123' },
      });

      unsubscribe();
    });

    it('should emit when selectSubtask is called', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('editContextChanged', handler);

      useUIStore.getState().selectSubtask('subtask-1', 'parent-1', 'Parent Task');

      expect(handler).toHaveBeenCalledWith({
        oldContext: null,
        newContext: {
          type: 'subtask',
          taskId: 'subtask-1',
          parentId: 'parent-1',
          parentTitle: 'Parent Task',
        },
      });

      unsubscribe();
    });

    it('should emit when clearEditContext is called', () => {
      // First set a context
      useUIStore.getState().selectParentTask('task-123');

      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('editContextChanged', handler);

      useUIStore.getState().clearEditContext();

      expect(handler).toHaveBeenCalledWith({
        oldContext: { type: 'parent', taskId: 'task-123' },
        newContext: null,
      });

      unsubscribe();
    });

    it('should NOT emit when context is unchanged', () => {
      useUIStore.getState().selectParentTask('task-123');

      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('editContextChanged', handler);

      // Select same task again
      useUIStore.getState().selectParentTask('task-123');

      expect(handler).not.toHaveBeenCalled();

      unsubscribe();
    });
  });

  describe('viewChanged', () => {
    it('should emit when setCurrentView is called with different view', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('viewChanged', handler);

      useUIStore.getState().setCurrentView('today');

      expect(handler).toHaveBeenCalledWith({
        oldView: 'all',
        newView: 'today',
      });

      unsubscribe();
    });

    it('should NOT emit when view is unchanged', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('viewChanged', handler);

      useUIStore.getState().setCurrentView('all'); // Same as default

      expect(handler).not.toHaveBeenCalled();

      unsubscribe();
    });
  });

  describe('mobileActivePanelChanged', () => {
    it('should emit when setMobileActivePanel is called', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('mobileActivePanelChanged', handler);

      useUIStore.getState().setMobileActivePanel('right');

      expect(handler).toHaveBeenCalledWith({
        oldPanel: 'center',
        newPanel: 'right',
      });

      unsubscribe();
    });
  });

  describe('selectedCategoryChanged', () => {
    it('should emit when setSelectedCategoryId is called', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('selectedCategoryChanged', handler);

      useUIStore.getState().setSelectedCategoryId('cat-1', ['child-1', 'child-2']);

      expect(handler).toHaveBeenCalledWith({
        oldCategoryId: null,
        newCategoryId: 'cat-1',
        childIds: ['child-1', 'child-2'],
      });

      unsubscribe();
    });
  });

  describe('sidebarCollapsedChanged', () => {
    it('should emit when toggleSidebar is called', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('sidebarCollapsedChanged', handler);

      useUIStore.getState().toggleSidebar();

      expect(handler).toHaveBeenCalledWith({
        oldCollapsed: false,
        newCollapsed: true,
      });

      unsubscribe();
    });

    it('should emit when setSidebarCollapsed is called with different value', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('sidebarCollapsedChanged', handler);

      useUIStore.getState().setSidebarCollapsed(true);

      expect(handler).toHaveBeenCalledWith({
        oldCollapsed: false,
        newCollapsed: true,
      });

      unsubscribe();
    });
  });

  describe('searchQueryChanged', () => {
    it('should emit when setSearchQuery is called', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('searchQueryChanged', handler);

      useUIStore.getState().setSearchQuery('test query');

      expect(handler).toHaveBeenCalledWith({
        oldQuery: '',
        newQuery: 'test query',
      });

      unsubscribe();
    });
  });

  describe('multiSelectModeChanged', () => {
    it('should emit when enterMultiSelectMode is called', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('multiSelectModeChanged', handler);

      useUIStore.getState().enterMultiSelectMode();

      expect(handler).toHaveBeenCalledWith({
        oldMode: false,
        newMode: true,
        selectedIds: expect.any(Set),
      });

      unsubscribe();
    });

    it('should emit when exitMultiSelectMode is called', () => {
      // Enter multi-select mode first
      useUIStore.getState().enterMultiSelectMode();

      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('multiSelectModeChanged', handler);

      useUIStore.getState().exitMultiSelectMode();

      expect(handler).toHaveBeenCalledWith({
        oldMode: true,
        newMode: false,
        selectedIds: expect.any(Set),
      });

      unsubscribe();
    });
  });
});
