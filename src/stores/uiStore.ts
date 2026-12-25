import { create } from 'zustand';
import { LIST_PAGE } from '@/lib/listLimit';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { TaskView, TaskFilters, TaskWithRelations, EditContext } from '@/types';
import { uiEventBus } from '@/lib/eventBus';
import { NO_FILTER, type ListFilter } from '@/lib/listFilter';

// Sidebar view item configuration
interface SmartView {
  id: TaskView;
  label: string;
  icon: string; // Lucide icon name
  color?: string;
}

// Per-view settings (filters, sorting, grouping)
interface ViewSettings {
  filters: TaskFilters;
  sortBy?: 'sortOrder' | 'dueDate' | 'priority' | 'difficulty' | 'duration' | 'createdAt' | 'title';
  sortOrder?: 'asc' | 'desc';
  // Second sort level; 'none' = off. Ignored while sortBy is manual 'sortOrder'.
  sortBy2?: 'none' | 'dueDate' | 'priority' | 'difficulty' | 'duration' | 'createdAt' | 'title';
  sortOrder2?: 'asc' | 'desc';
  groupBy?: 'none' | 'dueDate' | 'category' | 'priority' | 'difficulty';
}

// UI State shape
interface UIState {
  // Sidebar
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;

  // Detail panel with EditContext
  detailPanelOpen: boolean;
  editContext: EditContext | null;
  setEditContext: (context: EditContext | null) => void;
  selectParentTask: (taskId: string) => void;
  /** Select a row without opening its details (Settings > Layout > Task details > Hidden). */
  highlightTask: (context: EditContext) => void;
  selectSubtask: (subtaskId: string, parentId: string, parentTitle?: string) => void;
  clearEditContext: () => void;
  closeDetailPanel: () => void;

  // Backward compatibility - computed from editContext
  selectedTaskId: string | null;

  /** Root tasks a list loads. Not persisted. */
  listLimit: number;
  showMoreTasks: () => void;

  // Mobile layout
  mobileActivePanel: 'left' | 'center' | 'right';
  setMobileActivePanel: (panel: 'left' | 'center' | 'right') => void;

  // Current view
  currentView: TaskView;
  setCurrentView: (view: TaskView) => void;

  // Category (list) selection — mutually exclusive with view selection.
  // When a category is selected, the task list is driven entirely by the
  // category (open + unarchived tasks in that category and its descendants)
  // and ignores per-view filter/sort/group settings.
  selectedCategoryId: string | null;
  selectedCategoryChildIds: string[] | null;
  setSelectedCategoryId: (id: string | null, childIds?: string[]) => void;

  // Per-view settings (replaces global filters)
  viewSettings: Record<TaskView, ViewSettings>;
  getViewSettings: (view: TaskView) => ViewSettings;
  setViewFilters: (view: TaskView, filters: Partial<TaskFilters>) => void;
  setViewSorting: (view: TaskView, sortBy: ViewSettings['sortBy'], sortOrder: ViewSettings['sortOrder']) => void;
  setViewSecondarySorting: (view: TaskView, sortBy2: ViewSettings['sortBy2'], sortOrder2: ViewSettings['sortOrder2']) => void;
  setViewGrouping: (view: TaskView, groupBy: ViewSettings['groupBy']) => void;
  resetViewSettings: (view: TaskView) => void;

  // Deprecated - kept for backward compatibility, delegates to current view
  filters: TaskFilters;
  setFilters: (filters: Partial<TaskFilters>) => void;
  resetFilters: () => void;

  // The filter chip above the list. Transient like search: opening another view or list clears it.
  listFilter: ListFilter;
  setListFilter: (change: Partial<ListFilter>) => void;

  // Search
  searchQuery: string;
  setSearchQuery: (query: string) => void;

  // Collapsed date groups (for task list)
  collapsedGroups: Set<string>;
  toggleGroup: (groupLabel: string) => void;

  // Multi-select
  selectedTaskIds: Set<string>;
  isMultiSelectMode: boolean;
  lastSelectedTaskId: string | null;

  // Multi-select actions
  toggleTaskSelection: (taskId: string, shiftKey?: boolean, tasks?: TaskWithRelations[]) => void;
  setSelectionAnchor: (taskId: string) => void;
  selectAllTasks: (taskIds: string[]) => void;
  clearTaskSelection: () => void;
  enterMultiSelectMode: () => void;
  exitMultiSelectMode: () => void;

}

// Smart view definitions (static)
export const SMART_VIEWS: SmartView[] = [
  { id: 'today', label: 'My Day', icon: 'Sun', color: 'text-yellow-500' },
  { id: 'important', label: 'Important', icon: 'Star', color: 'text-red-500' },
  { id: 'planned', label: 'Planned', icon: 'Calendar', color: 'text-blue-500' },
  { id: 'reminders', label: 'Reminders', icon: 'Bell', color: 'text-purple-500' },
  { id: 'all', label: 'All tasks', icon: 'List', color: 'text-gray-500' },
  { id: 'completed', label: 'Completed', icon: 'CheckCircle', color: 'text-green-500' },
  { id: 'archived', label: 'Archived', icon: 'Archive', color: 'text-gray-500' },
];

// Default filters for each view
const createDefaultViewSettings = (view: TaskView): ViewSettings => {
  // Use 'dueDate' grouping for 'planned' view to show date groups including 'No Date'
  const groupBy = view === 'planned' ? 'dueDate' : 'none';

  return {
    filters: {
      view,
      isArchived: view === 'archived',
    },
    sortBy: 'sortOrder',
    sortOrder: 'asc',
    sortBy2: 'none',
    sortOrder2: 'asc',
    groupBy,
  };
};

// Initialize default settings for all views
const createInitialViewSettings = (): Record<TaskView, ViewSettings> => {
  const views: TaskView[] = ['all', 'today', 'important', 'planned', 'reminders', 'next7days', 'overdue', 'completed', 'archived'];
  const settings = {} as Record<TaskView, ViewSettings>;

  views.forEach((view) => {
    settings[view] = createDefaultViewSettings(view);
  });

  return settings;
};

// Helper to compare EditContext (deep equality)
function editContextEqual(
  a: EditContext | null,
  b: EditContext | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.type !== b.type) return false;
  if (a.taskId !== b.taskId) return false;
  if (a.type === 'subtask' && b.type === 'subtask') {
    return a.parentId === b.parentId;
  }
  return true;
}

// Create the store with persist middleware
const useUIStoreBase = create<UIState>()(
  persist(
    (set, get) => ({
      // Sidebar
      sidebarCollapsed: false,
      setSidebarCollapsed: (collapsed) => {
        const oldCollapsed = get().sidebarCollapsed;
        set({ sidebarCollapsed: collapsed });

        if (oldCollapsed !== collapsed) {
          uiEventBus.emit('sidebarCollapsedChanged', {
            oldCollapsed,
            newCollapsed: collapsed,
          });
        }
      },

      toggleSidebar: () => {
        const oldCollapsed = get().sidebarCollapsed;
        const newCollapsed = !oldCollapsed;
        set({ sidebarCollapsed: newCollapsed });

        uiEventBus.emit('sidebarCollapsedChanged', {
          oldCollapsed,
          newCollapsed,
        });
      },

      // Detail panel with EditContext
      detailPanelOpen: false,
      editContext: null,

      setEditContext: (context) => {
        const oldContext = get().editContext;

        set({
          editContext: context,
          detailPanelOpen: context !== null,
        });

        if (!editContextEqual(oldContext, context)) {
          uiEventBus.emit('editContextChanged', {
            oldContext,
            newContext: context,
          });
        }
      },

      highlightTask: (context) => {
        const oldContext = get().editContext;
        set({ editContext: context, detailPanelOpen: false });
        if (!editContextEqual(oldContext, context)) {
          uiEventBus.emit('editContextChanged', { oldContext, newContext: context });
        }
      },

      selectParentTask: (taskId) => {
        console.log('[uiStore.selectParentTask] Called with taskId=', taskId);
        const oldContext = get().editContext;
        const newContext: EditContext = { type: 'parent', taskId };

        console.log('[uiStore.selectParentTask] Setting editContext to', newContext);

        set({
          editContext: newContext,
          detailPanelOpen: true,
        });

        if (!editContextEqual(oldContext, newContext)) {
          uiEventBus.emit('editContextChanged', {
            oldContext,
            newContext,
          });
        }
      },

      selectSubtask: (subtaskId, parentId, parentTitle) => {
        console.log('[uiStore.selectSubtask] Called with subtaskId=', subtaskId, 'parentId=', parentId, 'parentTitle=', parentTitle);
        const oldContext = get().editContext;
        const newContext: EditContext = {
          type: 'subtask',
          taskId: subtaskId,
          parentId,
          parentTitle,
        };

        console.log('[uiStore.selectSubtask] Setting editContext to', newContext);

        set({
          editContext: newContext,
          detailPanelOpen: true,
        });

        if (!editContextEqual(oldContext, newContext)) {
          uiEventBus.emit('editContextChanged', {
            oldContext,
            newContext,
          });
        }
      },

      clearEditContext: () => {
        const oldContext = get().editContext;

        set({
          editContext: null,
          detailPanelOpen: false,
        });

        if (oldContext !== null) {
          uiEventBus.emit('editContextChanged', {
            oldContext,
            newContext: null,
          });
        }
      },

      closeDetailPanel: () => {
        const oldContext = get().editContext;

        set({
          editContext: null,
          detailPanelOpen: false,
        });

        if (oldContext !== null) {
          uiEventBus.emit('editContextChanged', {
            oldContext,
            newContext: null,
          });
        }
      },

      // Backward compatibility - computed property
      get selectedTaskId() {
        return get().editContext?.taskId || null;
      },

      // Current view
      listLimit: LIST_PAGE,
      showMoreTasks: () => set((state) => ({ listLimit: state.listLimit + LIST_PAGE })),

      currentView: 'all',
      setCurrentView: (view) => {
        const state = get();
        const oldView = state.currentView;
        const oldCategoryId = state.selectedCategoryId;

        set({
          currentView: view,
          listFilter: NO_FILTER,
          selectedTaskIds: new Set(),
          isMultiSelectMode: false,
          lastSelectedTaskId: null,
          selectedCategoryId: null,
          selectedCategoryChildIds: null,
        });

        if (oldView !== view) {
          uiEventBus.emit('viewChanged', {
            oldView,
            newView: view,
          });

          // Also emit category cleared if needed
          if (oldCategoryId !== null) {
            uiEventBus.emit('selectedCategoryChanged', {
              oldCategoryId,
              newCategoryId: null,
            });
          }
        }
      },

      // Category (list) selection
      selectedCategoryId: null,
      selectedCategoryChildIds: null,
      setSelectedCategoryId: (id, childIds) => {
        const state = get();
        const oldCategoryId = state.selectedCategoryId;

        set({
          selectedCategoryId: id,
          listFilter: NO_FILTER,
          selectedTaskIds: new Set(),
          isMultiSelectMode: false,
          lastSelectedTaskId: null,
          selectedCategoryChildIds: id && childIds ? childIds : null,
        });

        if (oldCategoryId !== id) {
          uiEventBus.emit('selectedCategoryChanged', {
            oldCategoryId,
            newCategoryId: id,
            childIds,
          });
        }
      },

      // Per-view settings
      viewSettings: createInitialViewSettings(),

      getViewSettings: (view) => {
        const state = get();
        const stored = state.viewSettings[view];
        const defaults = createDefaultViewSettings(view);

        if (!stored) {
          return defaults;
        }

        return {
          filters: {
            ...defaults.filters,
            ...(stored.filters || {}),
          },
          sortBy: stored.sortBy ?? defaults.sortBy,
          sortOrder: stored.sortOrder ?? defaults.sortOrder,
          sortBy2: stored.sortBy2 ?? defaults.sortBy2,
          sortOrder2: stored.sortOrder2 ?? defaults.sortOrder2,
          groupBy: stored.groupBy ?? defaults.groupBy,
        };
      },

      setViewFilters: (view, filters) => set((state) => ({
        viewSettings: {
          ...state.viewSettings,
          [view]: {
            ...state.viewSettings[view],
            filters: {
              ...state.viewSettings[view].filters,
              ...filters,
            },
          },
        },
      })),

      setViewSorting: (view, sortBy, sortOrder) => set((state) => {
        const current = state.viewSettings[view];
        // Level 2 can't repeat level 1, and has no meaning under manual order.
        const clearSecondary = sortBy === 'sortOrder' || current.sortBy2 === sortBy;
        return {
          viewSettings: {
            ...state.viewSettings,
            [view]: {
              ...current,
              sortBy,
              sortOrder,
              ...(clearSecondary ? { sortBy2: 'none' as const } : {}),
            },
          },
        };
      }),

      setViewSecondarySorting: (view, sortBy2, sortOrder2) => set((state) => ({
        viewSettings: {
          ...state.viewSettings,
          [view]: {
            ...state.viewSettings[view],
            sortBy2: sortBy2 === state.viewSettings[view].sortBy ? 'none' : sortBy2,
            sortOrder2,
          },
        },
      })),

      setViewGrouping: (view, groupBy) => set((state) => ({
        viewSettings: {
          ...state.viewSettings,
          [view]: {
            ...state.viewSettings[view],
            groupBy,
          },
        },
      })),

      resetViewSettings: (view) => set((state) => ({
        viewSettings: {
          ...state.viewSettings,
          [view]: createDefaultViewSettings(view),
        },
      })),

      // Deprecated - kept for backward compatibility, delegates to current view
      get filters() {
        const state = get();
        const settings = state.viewSettings[state.currentView] || createDefaultViewSettings(state.currentView);
        return {
          view: state.currentView,
          ...settings.filters,
          sortBy: settings.sortBy,
          sortOrder: settings.sortOrder,
          sortBy2: settings.sortBy2,
          sortOrder2: settings.sortOrder2,
          groupBy: settings.groupBy,
        };
      },

      setFilters: (newFilters) => {
        const state = get();
        const currentView = state.currentView;
        set((s) => ({
          viewSettings: {
            ...s.viewSettings,
            [currentView]: {
              ...s.viewSettings[currentView],
              filters: {
                ...s.viewSettings[currentView].filters,
                ...newFilters,
              },
            },
          },
        }));
      },

      resetFilters: () => {
        const state = get();
        const currentView = state.currentView;
        set((s) => ({
          viewSettings: {
            ...s.viewSettings,
            [currentView]: createDefaultViewSettings(currentView),
          },
        }));
      },

      listFilter: NO_FILTER,
      setListFilter: (change) => set((state) => ({ listFilter: { ...state.listFilter, ...change } })),

      // Search — transient only. Never persisted into viewSettings.filters,
      // because those are persisted to localStorage and a stale search would
      // silently filter views forever (the search box reads from the
      // transient searchQuery and would appear empty).
      searchQuery: '',
      setSearchQuery: (query) => {
        const oldQuery = get().searchQuery;

        set({
          searchQuery: query,
          selectedTaskIds: new Set(),
          isMultiSelectMode: false,
          lastSelectedTaskId: null,
        });

        if (oldQuery !== query) {
          uiEventBus.emit('searchQueryChanged', {
            oldQuery,
            newQuery: query,
          });
        }
      },

      // Collapsed groups
      collapsedGroups: new Set<string>(),
      toggleGroup: (groupLabel) => set((state) => {
        const newGroups = new Set(state.collapsedGroups);
        if (newGroups.has(groupLabel)) {
          newGroups.delete(groupLabel);
        } else {
          newGroups.add(groupLabel);
        }
        return { collapsedGroups: newGroups };
      }),

      // Multi-select state
      selectedTaskIds: new Set<string>(),
      isMultiSelectMode: false,
      lastSelectedTaskId: null,

      toggleTaskSelection: (taskId, shiftKey = false, tasks = []) =>
        set((state) => {
          const newSelected = new Set(state.selectedTaskIds);

          if (shiftKey && state.lastSelectedTaskId && tasks.length > 0) {
            // Range selection
            const lastIndex = tasks.findIndex((t) => t.id === state.lastSelectedTaskId);
            const currentIndex = tasks.findIndex((t) => t.id === taskId);

            if (lastIndex !== -1 && currentIndex !== -1) {
              const start = Math.min(lastIndex, currentIndex);
              const end = Math.max(lastIndex, currentIndex);

              for (let i = start; i <= end; i++) {
                newSelected.add(tasks[i].id);
              }
            }
          } else {
            // Toggle single selection
            if (newSelected.has(taskId)) {
              newSelected.delete(taskId);
            } else {
              newSelected.add(taskId);
            }
          }

          return {
            selectedTaskIds: newSelected,
            lastSelectedTaskId: taskId,
            isMultiSelectMode: newSelected.size > 0,
          };
        }),

      // A plain click opens a task without selecting it, but still marks it as
      // the start of the next Shift-click range (click A, Shift-click D → A..D).
      setSelectionAnchor: (taskId) => set({ lastSelectedTaskId: taskId }),

      selectAllTasks: (taskIds) =>
        set({
          selectedTaskIds: new Set(taskIds),
          isMultiSelectMode: taskIds.length > 0,
        }),

      clearTaskSelection: () =>
        set({
          selectedTaskIds: new Set(),
          isMultiSelectMode: false,
          lastSelectedTaskId: null,
        }),

      enterMultiSelectMode: () => {
        const oldMode = get().isMultiSelectMode;

        set({ isMultiSelectMode: true });

        if (!oldMode) {
          uiEventBus.emit('multiSelectModeChanged', {
            oldMode: false,
            newMode: true,
            selectedIds: get().selectedTaskIds,
          });
        }
      },

      exitMultiSelectMode: () => {
        const oldMode = get().isMultiSelectMode;

        set({
          selectedTaskIds: new Set(),
          isMultiSelectMode: false,
          lastSelectedTaskId: null,
        });

        if (oldMode) {
          uiEventBus.emit('multiSelectModeChanged', {
            oldMode: true,
            newMode: false,
            selectedIds: new Set(),
          });
        }
      },

      // Mobile layout
      mobileActivePanel: 'center',
      setMobileActivePanel: (panel) => {
        const oldPanel = get().mobileActivePanel;

        set({ mobileActivePanel: panel });

        if (oldPanel !== panel) {
          uiEventBus.emit('mobileActivePanelChanged', {
            oldPanel,
            newPanel: panel,
          });
        }
      },
    }),
    {
      name: 'tallyx-ui',
      version: 7,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        currentView: state.currentView,
        selectedCategoryId: state.selectedCategoryId,
        selectedCategoryChildIds: state.selectedCategoryChildIds,
        mobileActivePanel: state.mobileActivePanel,
        viewSettings: state.viewSettings, // Persist per-view settings
        editContext: state.editContext, // Persist edit context
        // Don't persist multi-select state
        // Don't persist _hydrated - it's transient
      }),
      merge: (persistedState, currentState) => {
        const typedPersisted = persistedState as Partial<UIState> | undefined;
        if (!typedPersisted) {
          return currentState;
        }

        return {
          ...currentState,
          ...typedPersisted,
          viewSettings: {
            ...currentState.viewSettings,
            ...(typedPersisted.viewSettings || {}),
          },
        };
      },
      migrate: (persistedState: unknown, version: number) => {
        console.log(`Zustand migrate: Processing persisted state (version ${version})`);
        const state = persistedState as Partial<UIState>;

        // Migrate from v0 to v1: Ensure all views have proper viewSettings structure
        if (version === 0) {
          console.log('Applying migration v0 -> v1');
          if (!state.viewSettings || typeof state.viewSettings !== 'object') {
            state.viewSettings = createInitialViewSettings();
          } else {
            // Ensure all views exist with proper structure
            const views: TaskView[] = ['all', 'today', 'important', 'planned', 'reminders', 'next7days', 'overdue', 'completed'];
            views.forEach((view) => {
              if (!state.viewSettings![view]) {
                // View doesn't exist at all - create with defaults
                state.viewSettings![view] = createDefaultViewSettings(view);
              } else {
                // View exists - ensure all required fields are present
                // PRESERVE existing values, only fill in missing ones
                const existing = state.viewSettings![view];
                const defaults = createDefaultViewSettings(view);

                // Only set if undefined, preserving user's settings
                if (!existing.filters) {
                  existing.filters = defaults.filters;
                }
                if (existing.sortBy === undefined) {
                  existing.sortBy = defaults.sortBy;
                }
                if (existing.sortOrder === undefined) {
                  existing.sortOrder = defaults.sortOrder;
                }
                // groupBy is optional, but ensure consistency
                if (existing.groupBy === undefined) {
                  existing.groupBy = defaults.groupBy;
                }
              }
            });
          }
        }

        // Migrate from v1 to v2: Convert selectedTaskId to editContext
        if (version <= 1) {
          console.log('Applying migration v1 -> v2');
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const oldState = state as any;
          if (oldState.selectedTaskId) {
            // Convert old selectedTaskId to new editContext format
            // We assume it was a parent task since we didn't have subtask context before
            oldState.editContext = {
              type: 'parent',
              taskId: oldState.selectedTaskId,
            };
          }
          delete oldState.selectedTaskId;
        }

        // Migrate from v2/v3 to v4: Force re-validation of viewSettings
        // This handles cases where settings might have been corrupted or incomplete
        if (version <= 3) {
          console.log('Applying migration v3 -> v4');
          if (state.viewSettings && typeof state.viewSettings === 'object') {
            const views: TaskView[] = ['all', 'today', 'important', 'planned', 'reminders', 'next7days', 'overdue', 'completed'];
            views.forEach((view) => {
              const existing = state.viewSettings![view];
              if (existing) {
                const defaults = createDefaultViewSettings(view);
                
                // Ensure all fields exist
                if (existing.groupBy === undefined) existing.groupBy = defaults.groupBy;
                if (existing.sortBy === undefined) existing.sortBy = defaults.sortBy;
                if (existing.sortOrder === undefined) existing.sortOrder = defaults.sortOrder;
                if (!existing.filters) existing.filters = defaults.filters;
              }
            });
          }
        }

        // Post-migration: Always ensure viewSettings exist and are properly structured
        // This handles both new users and existing users who may have incomplete data
        if (!state.viewSettings || typeof state.viewSettings !== 'object') {
          console.log('No viewSettings found, creating defaults');
          state.viewSettings = createInitialViewSettings();
        } else {
          // Validate and fix existing viewSettings
          const views: TaskView[] = ['all', 'today', 'important', 'planned', 'reminders', 'next7days', 'overdue', 'completed'];
          views.forEach((view) => {
            const existing = state.viewSettings![view];
            if (!existing || typeof existing !== 'object') {
              // View doesn't exist or is invalid - create with defaults
              console.log(`View '${view}' missing or invalid, creating defaults`);
              state.viewSettings![view] = createDefaultViewSettings(view);
            } else {
              // View exists - ensure all required fields have valid values
              const defaults = createDefaultViewSettings(view);

              // Ensure filters exist and are valid
              if (existing.filters === undefined || existing.filters === null || typeof existing.filters !== 'object') {
                console.log(`View '${view}' filters invalid, using defaults`);
                existing.filters = defaults.filters;
              }

              // Ensure sortBy has a valid value (must be a string)
              if (existing.sortBy === undefined || existing.sortBy === null || typeof existing.sortBy !== 'string') {
                console.log(`View '${view}' sortBy invalid, using defaults`);
                existing.sortBy = defaults.sortBy;
              }

              // Ensure sortOrder has a valid value (must be a string)
              if (existing.sortOrder === undefined || existing.sortOrder === null || typeof existing.sortOrder !== 'string') {
                console.log(`View '${view}' sortOrder invalid, using defaults`);
                existing.sortOrder = defaults.sortOrder;
              }

              // Ensure groupBy has a valid value (must be a string)
              if (existing.groupBy === undefined || existing.groupBy === null || typeof existing.groupBy !== 'string') {
                console.log(`View '${view}' groupBy invalid, using defaults`);
                existing.groupBy = defaults.groupBy;
              }

              // Lists and views are mutually exclusive — category filtering
              // is never stored on a view. Search is transient and never
              // persisted. Strip any leftovers from prior store versions.
              if (
                existing.filters &&
                (existing.filters.categoryId ||
                  existing.filters.categoryIds ||
                  existing.filters.search)
              ) {
                existing.filters = {
                  ...existing.filters,
                  categoryId: undefined,
                  categoryIds: undefined,
                  search: undefined,
                };
              }
            }
          });
        }

        // v6 -> v7: second sort level. Backfill without touching existing values.
        if (version <= 6 && state.viewSettings && typeof state.viewSettings === 'object') {
          console.log('Applying migration v6 -> v7');
          const views: TaskView[] = ['all', 'today', 'important', 'planned', 'reminders', 'next7days', 'overdue', 'completed'];
          views.forEach((view) => {
            const existing = state.viewSettings![view];
            if (existing && typeof existing === 'object') {
              const defaults = createDefaultViewSettings(view);
              if (typeof existing.sortBy2 !== 'string') existing.sortBy2 = defaults.sortBy2;
              if (typeof existing.sortOrder2 !== 'string') existing.sortOrder2 = defaults.sortOrder2;
            }
          });
        }

        console.log('Migration complete, state:', {
          currentView: state.currentView,
          viewSettingsAll: state.viewSettings?.all,
        });

        return state as UIState;
      },
    }
  )
);

// Wrapper that ensures proper hydration handling
// This function automatically sets _hydrated to true after the store is created
export const useUIStore = useUIStoreBase;

// Export event bus for external use
export { uiEventBus } from '@/lib/eventBus';
