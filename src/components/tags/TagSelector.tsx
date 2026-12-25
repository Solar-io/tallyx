'use client';

import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { useTagsQuery, useCreateTag } from '@/hooks/useTags';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { TagBadge } from './TagBadge';

interface TagSelectorProps {
  selectedTagIds: string[];
  onTagsChange: (tagIds: string[]) => void;
  disabled?: boolean;
  /** When true, render only the popover trigger (no selected-tag chip list above).
   * The caller is responsible for rendering the selected tags externally. */
  triggerOnly?: boolean;
  /** Custom trigger element. Must forward refs/props — use a button-like element. */
  renderTrigger?: (open: boolean) => React.ReactNode;
}

export function TagSelector({
  selectedTagIds,
  onTagsChange,
  disabled = false,
  triggerOnly = false,
  renderTrigger,
}: TagSelectorProps) {
  const { data: tagsData } = useTagsQuery();
  const createTag = useCreateTag();
  const [open, setOpen] = useState(false);
  const [newTagName, setNewTagName] = useState('');

  const allTags = tagsData?.tags || [];
  const selectedTags = allTags.filter((tag) => selectedTagIds.includes(tag.id));

  const toggleTag = (tagId: string) => {
    if (selectedTagIds.includes(tagId)) {
      onTagsChange(selectedTagIds.filter((id) => id !== tagId));
    } else {
      onTagsChange([...selectedTagIds, tagId]);
    }
  };

  const handleCreateTag = async () => {
    if (!newTagName.trim()) return;

    try {
      const result = await createTag.mutateAsync({
        name: newTagName.trim(),
        color: '#10b981', // Default emerald color
      });
      onTagsChange([...selectedTagIds, result.tag.id]);
      setNewTagName('');
    } catch (error) {
      console.error('Failed to create tag:', error);
    }
  };

  const popover = (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {renderTrigger ? (
          renderTrigger(open)
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            className="h-7 text-xs"
          >
            <Plus className="h-3 w-3 mr-1" />
            Add tag
          </Button>
        )}
      </PopoverTrigger>
        <PopoverContent className="w-64 p-2" align="start">
          {/* Existing tags */}
          <div className="max-h-48 overflow-y-auto space-y-1 mb-2">
            {allTags.length === 0 ? (
              <p className="text-xs text-muted-foreground p-2">
                No tags yet. Create one below.
              </p>
            ) : (
              allTags.map((tag) => (
                <button
                  key={tag.id}
                  onClick={() => toggleTag(tag.id)}
                  className={cn(
                    'flex items-center gap-2 w-full px-2 py-1.5 rounded text-sm hover:bg-accent',
                    selectedTagIds.includes(tag.id) && 'bg-accent'
                  )}
                >
                  <div
                    className="w-3 h-3 rounded-full"
                    style={{ backgroundColor: tag.color }}
                  />
                  <span className="flex-1 text-left">{tag.name}</span>
                  {selectedTagIds.includes(tag.id) && (
                    <Check className="h-4 w-4" />
                  )}
                </button>
              ))
            )}
          </div>

          {/* Create new tag */}
          <div className="border-t pt-2">
            <div className="flex gap-1">
              <Input
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="New tag name"
                className="h-7 text-xs"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleCreateTag();
                  }
                }}
              />
              <Button
                size="sm"
                className="h-7"
                onClick={handleCreateTag}
                disabled={!newTagName.trim() || createTag.isPending}
              >
                <Plus className="h-3 w-3" />
              </Button>
            </div>
          </div>
      </PopoverContent>
    </Popover>
  );

  if (triggerOnly) return popover;

  return (
    <div className="space-y-2">
      {/* Selected tags */}
      {selectedTags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {selectedTags.map((tag) => (
            <TagBadge
              key={tag.id}
              name={tag.name}
              color={tag.color}
              size="sm"
              removable
              onRemove={() => toggleTag(tag.id)}
            />
          ))}
        </div>
      )}
      {popover}
    </div>
  );
}
