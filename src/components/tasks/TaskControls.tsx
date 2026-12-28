'use client';

import { Square, SquareCheck, SquareMinus } from 'lucide-react';
import { visibleSelectionState } from '@/lib/taskSelection';
import type { ListFilter } from '@/lib/listFilter';
import { useUIStore } from '@/stores/uiStore';
import { useLayoutStore } from '@/stores/layoutStore';
import type { TaskView } from '@/types';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
} from '@/components/ui/dropdown-menu';

// Sort options
const SORT_OPTIONS = [
  { value: 'sortOrder', label: 'Manual' },
  { value: 'dueDate', label: 'Due' },
  { value: 'priority', label: 'Priority' },
  { value: 'difficulty', label: 'Difficulty' },
  { value: 'duration', label: 'Duration' },
  { value: 'createdAt', label: 'Created' },
  { value: 'title', label: 'Title' },
] as const;

// Second-level sort options: everything except manual order, plus "none" (off)
const SORT2_OPTIONS = [
  { value: 'none', label: 'None' },
  ...SORT_OPTIONS.filter((o) => o.value !== 'sortOrder'),
] as const;

// Group options
const GROUP_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'dueDate', label: 'Due' },
  { value: 'category', label: 'List' },
  { value: 'priority', label: 'Priority' },
  { value: 'difficulty', label: 'Difficulty' },
] as const;

// Filter toggles
const FILTER_OPTIONS: Array<{ key: keyof ListFilter; label: string; chip: string }> = [
  { key: 'importantOnly', label: 'Important only', chip: 'important' },
  { key: 'overdueOnly', label: 'Overdue only', chip: 'overdue' },
];

type SortBy = typeof SORT_OPTIONS[number]['value'];
type SortBy2 = typeof SORT2_OPTIONS[number]['value'];
type GroupBy = typeof GROUP_OPTIONS[number]['value'];

interface TaskControlsProps {
  visibleTaskIds: string[];
  total: number;
  onSelectAll: () => void;
}

const OWN_ORDER_LABELS: Partial<Record<TaskView, string>> = {
  completed: 'Finished',
  today: 'Important first',
  reminders: 'Reminder time',
};

export function TaskControls({ visibleTaskIds, total, onSelectAll }: TaskControlsProps) {
  const { currentView, selectedCategoryId, getViewSettings, setViewSorting, setViewSecondarySorting, setViewGrouping, listFilter, setListFilter, selectedTaskIds, clearTaskSelection } = useUIStore();
  const above = useLayoutStore((s) => s.layout.above);
  const drawn = visibleSelectionState(visibleTaskIds, selectedTaskIds);
  const selectionState = drawn === 'all' && total > visibleTaskIds.length ? 'some' : drawn;
  const SelectionIcon = selectionState === 'all' ? SquareCheck : selectionState === 'some' ? SquareMinus : Square;

  const currentViewSettings = getViewSettings(currentView);
  const currentSort = currentViewSettings.sortBy || 'sortOrder';
  const currentSortOrder = currentViewSettings.sortOrder || 'asc';
  const currentGroup = currentViewSettings.groupBy || 'none';
  // Level 2 is meaningless under manual order, and can't repeat level 1.
  const secondaryDisabled = currentSort === 'sortOrder';
  const currentSort2 = secondaryDisabled || currentViewSettings.sortBy2 === currentSort
    ? 'none'
    : currentViewSettings.sortBy2 || 'none';
  const currentSortOrder2 = currentViewSettings.sortOrder2 || 'asc';
  const sort2Label = SORT2_OPTIONS.find((o) => o.value === currentSort2)?.label || 'None';

  // These views have their own default order, so it is not called Manual there (a list keeps Manual).
  const ownOrder = selectedCategoryId ? undefined : OWN_ORDER_LABELS[currentView];
  const optionLabel = (o: typeof SORT_OPTIONS[number]) =>
    o.value === 'sortOrder' && ownOrder ? ownOrder : o.label;
  const sortLabel = optionLabel(SORT_OPTIONS.find((o) => o.value === currentSort) ?? SORT_OPTIONS[0]);
  const groupLabel = GROUP_OPTIONS.find((o) => o.value === currentGroup)?.label || 'None';

  const activeFilters = FILTER_OPTIONS.filter((o) => listFilter[o.key]);

  const handleSortChange = (value: string) => {
    setViewSorting(currentView, value as SortBy, currentSortOrder);
  };

  const handleToggleDirection = () => {
    setViewSorting(
      currentView,
      currentSort,
      currentSortOrder === 'asc' ? 'desc' : 'asc',
    );
  };

  const handleSort2Change = (value: string) => {
    setViewSecondarySorting(currentView, value as SortBy2, currentSortOrder2);
  };

  const handleToggleDirection2 = () => {
    setViewSecondarySorting(
      currentView,
      currentSort2,
      currentSortOrder2 === 'asc' ? 'desc' : 'asc',
    );
  };

  const handleGroupChange =(value: string) => {
    setViewGrouping(currentView, value as GroupBy);
  };

  const sortOn = currentSort !== 'sortOrder';
  const groupOn = currentGroup !== 'none';
  const filterOn = activeFilters.length > 0;

  const arrow = currentSortOrder === 'asc' ? '↑' : '↓';
  const arrow2 = currentSortOrder2 === 'asc' ? '↑' : '↓';
  const sort2On = currentSort2 !== 'none';

  return (
    <div className="flex flex-wrap items-center gap-2">
      {above.selectAll && <button
        type="button"
        role="checkbox"
        aria-checked={selectionState === 'some' ? 'mixed' : selectionState === 'all'}
        disabled={visibleTaskIds.length === 0}
        className={cn('ce-chip flex items-center gap-1.5 disabled:opacity-50', selectionState !== 'none' && 'is-on')}
        onClick={() => selectionState === 'all' ? clearTaskSelection() : onSelectAll()}
      >
        <SelectionIcon className="h-3.5 w-3.5" />
        Select all ({total})
      </button>}
      {/* Sort chip — label + direction arrow combined */}
      {above.sort && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={cn('ce-chip', sortOn && 'is-on')}>
            sort: {sortLabel.toLowerCase()} {arrow}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={currentSort} onValueChange={handleSortChange}>
            {SORT_OPTIONS.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {optionLabel(option)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={currentSortOrder === 'desc'}
            onCheckedChange={handleToggleDirection}
          >
            Descending
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>}

      {/* Second-level sort chip — tie-breaker within the first sort */}
      {above.sort && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={secondaryDisabled}
            aria-label="Second sort"
            className={cn('ce-chip disabled:opacity-50', sort2On && 'is-on')}
          >
            then: {sort2Label.toLowerCase()}{sort2On ? ` ${arrow2}` : ''}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Then sort by</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={currentSort2} onValueChange={handleSort2Change}>
            {SORT2_OPTIONS.filter((option) => option.value !== currentSort).map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={currentSortOrder2 === 'desc'}
            disabled={!sort2On}
            onCheckedChange={handleToggleDirection2}
          >
            Descending
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>}

      {/* Filter chip */}
      {above.filter && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={cn('ce-chip', filterOn && 'is-on')}>
            filter{filterOn ? `: ${activeFilters.map((o) => o.chip).join(' + ')}` : ''}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Show</DropdownMenuLabel>
          {FILTER_OPTIONS.map((opt) => (
            <DropdownMenuCheckboxItem
              key={opt.key}
              checked={listFilter[opt.key]}
              onCheckedChange={(on) => setListFilter({ [opt.key]: on })}
            >
              {opt.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>}

      {/* Group chip */}
      {above.group && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={cn('ce-chip', groupOn && 'is-on')}>
            group: {groupLabel.toLowerCase()}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuRadioGroup value={currentGroup} onValueChange={handleGroupChange}>
            {GROUP_OPTIONS.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
  );
}
