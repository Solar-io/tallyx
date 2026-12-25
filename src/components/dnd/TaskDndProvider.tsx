'use client';

import { createContext, useContext, useState, useCallback, useMemo, type ReactNode } from 'react';
import {
  DndContext,
  DragOverlay,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  PointerSensor,
  KeyboardSensor,
  DragStartEvent,
  DragEndEvent,
  DragOverEvent,
  MeasuringStrategy,
  type UniqueIdentifier,
  type CollisionDetection,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useUpdateTask } from '@/hooks/useTasks';
import { useReorderCategories, useMoveCategory } from '@/hooks/useCategories';
import type { TaskWithRelations, CategoryTreeNode } from '@/types';

// Type for drag data
export type TaskDragData = {
  type: 'task';
  task: TaskWithRelations;
};

export type CategoryDragData = {
  type: 'category-drag';
  category: CategoryTreeNode;
  depth: number;
  parentId: string | null;
};

export type CategoryDropData = {
  type: 'category';
  categoryId: string;
  categoryName: string;
};

interface DndContextValue {
  // Task drag state
  activeTask: TaskWithRelations | null;
  overCategoryId: string | null;
  // Category drag state
  activeCategory: CategoryTreeNode | null;
  overCategory: UniqueIdentifier | null;
  // Flattened category items for sortable context
  flattenedCategoryItems: FlattenedCategoryItem[];
  setFlattenedCategoryItems: (items: FlattenedCategoryItem[]) => void;
}

export interface FlattenedCategoryItem {
  id: string;
  category: CategoryTreeNode;
  parentId: string | null;
  depth: number;
  index: number;
}

const DndContextValue = createContext<DndContextValue>({
  activeTask: null,
  overCategoryId: null,
  activeCategory: null,
  overCategory: null,
  flattenedCategoryItems: [],
  setFlattenedCategoryItems: () => {},
});

export function useTaskDnd() {
  return useContext(DndContextValue);
}

interface TaskDndProviderProps {
  children: ReactNode;
}

export function TaskDndProvider({ children }: TaskDndProviderProps) {
  // Task drag state
  const [activeTask, setActiveTask] = useState<TaskWithRelations | null>(null);
  const [overCategoryId, setOverCategoryId] = useState<string | null>(null);

  // Category drag state
  const [activeCategory, setActiveCategory] = useState<CategoryTreeNode | null>(null);
  const [overCategory, setOverCategory] = useState<UniqueIdentifier | null>(null);
  const [flattenedCategoryItems, setFlattenedCategoryItems] = useState<FlattenedCategoryItem[]>([]);

  // Mutations
  const updateTask = useUpdateTask();
  const reorderCategories = useReorderCategories();
  const moveCategory = useMoveCategory();

  // Configure sensors for drag detection
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8, // 8px movement required to start drag
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Custom collision detection:
  // - For task drags: use pointerWithin to find category droppables
  // - For category drags: use rectIntersection for better sorting
  const customCollisionDetection: CollisionDetection = useCallback(
    (args) => {
      // When dragging a task, prioritize category drop zones
      if (activeTask) {
        // First try pointerWithin for precise detection
        const pointerCollisions = pointerWithin(args);

        // Filter to only category droppables (they start with 'category-drop-')
        const categoryCollisions = pointerCollisions.filter(
          (collision) => String(collision.id).startsWith('category-drop-')
        );

        if (categoryCollisions.length > 0) {
          return categoryCollisions;
        }

        // Fall back to rectIntersection for larger hit areas
        const rectCollisions = rectIntersection(args);
        return rectCollisions.filter(
          (collision) => String(collision.id).startsWith('category-drop-')
        );
      }

      // For category drags, use rectIntersection
      return rectIntersection(args);
    },
    [activeTask]
  );

  // Check if target is descendant of source (prevent circular nesting)
  const isDescendant = useCallback(
    (sourceId: string, targetId: string): boolean => {
      const findInChildren = (
        nodes: CategoryTreeNode[],
        id: string
      ): boolean => {
        for (const node of nodes) {
          if (node.id === id) return true;
          if (findInChildren(node.children, id)) return true;
        }
        return false;
      };

      const sourceItem = flattenedCategoryItems.find((i) => i.id === sourceId);
      if (!sourceItem) return false;

      return findInChildren(sourceItem.category.children, targetId);
    },
    [flattenedCategoryItems]
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current;

    if (data?.type === 'task') {
      setActiveTask((data as TaskDragData).task);
    } else if (data?.type === 'category-drag') {
      setActiveCategory((data as CategoryDragData).category);
    }
  }, []);

  const handleDragOver = useCallback((event: DragOverEvent) => {
    const overData = event.over?.data.current;

    if (activeTask && overData?.type === 'category') {
      setOverCategoryId((overData as CategoryDropData).categoryId);
    } else if (activeCategory) {
      setOverCategory(event.over?.id || null);
    } else {
      setOverCategoryId(null);
    }
  }, [activeTask, activeCategory]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;

      // Handle task drop on category
      const activeData = active.data.current;
      const overData = over?.data.current;

      if (
        activeData?.type === 'task' &&
        overData?.type === 'category'
      ) {
        const taskData = activeData as TaskDragData;
        const categoryData = overData as CategoryDropData;

        if (taskData.task.categoryId !== categoryData.categoryId) {
          updateTask.mutate({
            id: taskData.task.id,
            data: { categoryId: categoryData.categoryId },
          });
        }
      }

      // Handle category reordering
      if (
        activeData?.type === 'category-drag' &&
        over &&
        active.id !== over.id
      ) {
        const activeItem = flattenedCategoryItems.find((i) => i.id === active.id);
        const overItem = flattenedCategoryItems.find((i) => i.id === over.id);

        if (activeItem && overItem) {
          // Prevent dropping into own descendant
          if (!isDescendant(activeItem.id, overItem.id)) {
            if (activeItem.parentId === overItem.parentId) {
              // Same parent: reorder operation
              const siblings = flattenedCategoryItems.filter(
                (i) => i.parentId === activeItem.parentId
              );

              const activeIndex = siblings.findIndex((i) => i.id === active.id);
              const overIndex = siblings.findIndex((i) => i.id === over.id);

              if (activeIndex !== -1 && overIndex !== -1) {
                const reorderedSiblings = [...siblings];
                const [moved] = reorderedSiblings.splice(activeIndex, 1);
                reorderedSiblings.splice(overIndex, 0, moved);

                const items = reorderedSiblings.map((sibling, index) => ({
                  id: sibling.id,
                  sortOrder: index * 1000,
                }));

                reorderCategories.mutate(items);
              }
            } else {
              // Different parent: move operation
              moveCategory.mutate({
                id: activeItem.id,
                data: { parentId: overItem.parentId },
              });
            }
          }
        }
      }

      // Reset state
      setActiveTask(null);
      setOverCategoryId(null);
      setActiveCategory(null);
      setOverCategory(null);
    },
    [updateTask, flattenedCategoryItems, isDescendant, reorderCategories, moveCategory]
  );

  const handleDragCancel = useCallback(() => {
    setActiveTask(null);
    setOverCategoryId(null);
    setActiveCategory(null);
    setOverCategory(null);
  }, []);

  const contextValue = useMemo(
    () => ({
      activeTask,
      overCategoryId,
      activeCategory,
      overCategory,
      flattenedCategoryItems,
      setFlattenedCategoryItems,
    }),
    [activeTask, overCategoryId, activeCategory, overCategory, flattenedCategoryItems]
  );

  return (
    <DndContextValue.Provider value={contextValue}>
      <DndContext
        sensors={sensors}
        collisionDetection={customCollisionDetection}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
        measuring={{
          droppable: {
            strategy: MeasuringStrategy.Always,
          },
        }}
      >
        {children}
        <DragOverlay dropAnimation={null}>
          {activeTask ? (
            <div className="bg-background border border-primary shadow-lg rounded-md px-3 py-2 opacity-90">
              <span className="text-sm font-medium">{activeTask.title}</span>
            </div>
          ) : activeCategory ? (
            <div className="bg-background border border-primary shadow-lg rounded-md px-3 py-2 opacity-90">
              <div className="flex items-center gap-2">
                <div
                  className="w-3 h-3 rounded-full"
                  style={{ backgroundColor: activeCategory.color }}
                />
                <span className="text-sm font-medium">{activeCategory.name}</span>
              </div>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </DndContextValue.Provider>
  );
}
