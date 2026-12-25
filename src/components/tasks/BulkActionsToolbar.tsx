'use client';

import { useState } from 'react';
import { useUIStore } from '@/stores/uiStore';
import { selectedVisibleTaskIds } from '@/lib/taskSelection';
import {
  useBulkComplete,
  useBulkArchive,
  useBulkDelete,
  useBulkCategory,
  useBulkTags,
  useBulkPriority,
  useBulkDifficulty,
  useBulkDueDate,
} from '@/hooks/useBulkTasks';
import { useCategoriesQuery } from '@/hooks/useCategories';
import { useTagsQuery } from '@/hooks/useTags';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Check,
  X,
  Archive,
  Trash2,
  ChevronDown,
  Folder,
  Tag,
  Flag,
  Target,
  Calendar,
} from 'lucide-react';
import type { Priority, Difficulty, CategoryTreeNode } from '@/types';
import { BulkDueDateMenuItems, BulkDueDatePicker } from './BulkDueDateMenuItems';

export function BulkActionsToolbar({ visibleTaskIds }: { visibleTaskIds: string[] }) {
  const { selectedTaskIds, clearTaskSelection } = useUIStore();
  const bulkComplete = useBulkComplete();
  const bulkArchive = useBulkArchive();
  const bulkDelete = useBulkDelete();
  const bulkCategory = useBulkCategory();
  const bulkTags = useBulkTags();
  const bulkPriority = useBulkPriority();
  const bulkDifficulty = useBulkDifficulty();
  const bulkDueDate = useBulkDueDate();
  const [pickingDate, setPickingDate] = useState(false);

  const { data: categoriesData } = useCategoriesQuery();
  const { data: tagsData } = useTagsQuery();

  const taskIds = selectedVisibleTaskIds(visibleTaskIds, selectedTaskIds);
  if (taskIds.length === 0) return null;

  const handleDueDateChange = (dueDate: string | null) => bulkDueDate.mutate(
    { taskIds, action: 'setDueDate', payload: { dueDate } },
    { onSuccess: () => { setPickingDate(false); clearTaskSelection(); } }
  );

  const handleComplete = () => {
    bulkComplete.complete(taskIds);
    clearTaskSelection();
  };

  const handleArchive = () => {
    bulkArchive.archive(taskIds);
    clearTaskSelection();
  };

  const handleDelete = () => {
    bulkDelete.deleteTasks(taskIds);
    clearTaskSelection();
  };

  const handleCategoryChange = (categoryId: string | null) => {
    bulkCategory.setCategory(taskIds, categoryId);
    clearTaskSelection();
  };

  const handleAddTag = (tagId: string) => {
    bulkTags.addTags(taskIds, [tagId]);
  };

  const handlePriorityChange = (priority: Priority) => {
    bulkPriority.setPriority(taskIds, priority);
    clearTaskSelection();
  };

  const handleDifficultyChange = (difficulty: Difficulty) => {
    bulkDifficulty.setDifficulty(taskIds, difficulty);
    clearTaskSelection();
  };

  // Helper to render category tree recursively
  const renderCategoryItems = (categories: CategoryTreeNode[], depth = 0) => {
    return categories.map((category) => (
      <div key={category.id}>
        <DropdownMenuItem
          style={{ paddingLeft: `${12 + depth * 12}px` }}
          onClick={() => handleCategoryChange(category.id)}
        >
          <span
            className="w-2 h-2 rounded-full mr-2"
            style={{ backgroundColor: category.color }}
          />
          {category.name}
        </DropdownMenuItem>
        {category.children && category.children.length > 0 && (
          <div>{renderCategoryItems(category.children, depth + 1)}</div>
        )}
      </div>
    ));
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-primary text-primary-foreground border-b border-primary/20">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">
          {taskIds.length} task{taskIds.length !== 1 ? 's' : ''} selected
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {/* Complete */}
        <Button
          variant="ghost"
          size="sm"
          onClick={handleComplete}
          className="h-8 text-primary-foreground hover:bg-primary-foreground/10"
        >
          <Check className="h-4 w-4 mr-2" />
          Complete
        </Button>

        {/* Archive */}
        <Button
          variant="ghost"
          size="sm"
          onClick={handleArchive}
          className="h-8 text-primary-foreground hover:bg-primary-foreground/10"
        >
          <Archive className="h-4 w-4 mr-2" />
          Archive
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" disabled={bulkDueDate.isPending}
              className="h-8 text-primary-foreground hover:bg-primary-foreground/10">
              <Calendar className="h-4 w-4 mr-2" />Due date
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={(event) => {
            if (pickingDate) event.preventDefault();
          }}>
            <BulkDueDateMenuItems surface="dropdown" disabled={bulkDueDate.isPending}
              onPickDate={() => setPickingDate(true)} onChange={handleDueDateChange} />
          </DropdownMenuContent>
        </DropdownMenu>

        {/* More Actions */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-primary-foreground hover:bg-primary-foreground/10"
            >
              More
              <ChevronDown className="h-4 w-4 ml-1" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {/* Priority */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Flag className="h-4 w-4 mr-2" />
                Set Priority
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem onClick={() => handlePriorityChange('high')}>
                  <span className="text-red-500">High</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handlePriorityChange('medium')}>
                  <span className="text-amber-500">Medium</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handlePriorityChange('low')}>
                  <span className="text-blue-500">Low</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handlePriorityChange('none')}>
                  <span className="text-muted-foreground">None</span>
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* Difficulty */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Target className="h-4 w-4 mr-2" />
                Set Difficulty
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem onClick={() => handleDifficultyChange('easy')}>
                  <span className="text-green-500">Easy</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleDifficultyChange('medium')}>
                  <span className="text-amber-500">Medium</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleDifficultyChange('hard')}>
                  <span className="text-red-500">Hard</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleDifficultyChange(null)}>
                  <span className="text-muted-foreground">None</span>
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* Category */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Folder className="h-4 w-4 mr-2" />
                Move to List
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-60 overflow-y-auto">
                <DropdownMenuItem onClick={() => handleCategoryChange(null)}>
                  <span className="text-muted-foreground">(None)</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {categoriesData?.categories && renderCategoryItems(categoriesData.categories)}
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* Tags */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Tag className="h-4 w-4 mr-2" />
                Add Tags
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-60 overflow-y-auto">
                {tagsData?.tags && tagsData.tags.length > 0 ? (
                  tagsData.tags.map((tag) => (
                    <DropdownMenuItem key={tag.id} onClick={() => handleAddTag(tag.id)}>
                      <span
                        className="w-2 h-2 rounded-full mr-2"
                        style={{ backgroundColor: tag.color }}
                      />
                      {tag.name}
                    </DropdownMenuItem>
                  ))
                ) : (
                  <DropdownMenuItem disabled>No tags available</DropdownMenuItem>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSeparator />

            {/* Delete */}
            <DropdownMenuItem onClick={handleDelete} className="text-destructive">
              <Trash2 className="h-4 w-4 mr-2" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Clear Selection */}
        <Button
          variant="ghost"
          size="sm"
          onClick={clearTaskSelection}
          aria-label="Clear selection"
          className="h-8 text-primary-foreground hover:bg-primary-foreground/10"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      <BulkDueDatePicker open={pickingDate} onOpenChange={setPickingDate} disabled={bulkDueDate.isPending}
        onChange={handleDueDateChange} />
    </div>
  );
}
