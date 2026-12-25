'use client';

import { useState, KeyboardEvent } from 'react';
import { Plus } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useCreateSubtask } from '@/hooks/useSubtasks';
import { cn } from '@/lib/utils';

interface AddSubtaskInputProps {
  parentId: string;
  onAdded?: () => void;
  /**
   * Set by a parent that has its own "add subtask" button: the input opens at once (focused), stays
   * open after each add for the next one, and closing it hands back to the parent's button.
   */
  onClose?: () => void;
  className?: string;
}

export function AddSubtaskInput({ parentId, onAdded, onClose, className }: AddSubtaskInputProps) {
  const [title, setTitle] = useState('');
  const [isExpanded, setIsExpanded] = useState(!!onClose);
  const createSubtask = useCreateSubtask();

  const handleSubmit = () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle || createSubtask.isPending) return;

    createSubtask.mutate(
      {
        parentId,
        data: {
          title: trimmedTitle,
          priority: 'none',
        },
      },
      {
        onSuccess: () => {
          setTitle('');
          if (!onClose) setIsExpanded(false);
          onAdded?.();
        },
      }
    );
  };

  const close = () => {
    setIsExpanded(false);
    onClose?.();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    } else if (e.key === 'Escape') {
      setTitle('');
      close();
    }
  };

  if (!isExpanded) {
    return (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setIsExpanded(true)}
        className={cn('w-full justify-start text-muted-foreground', className)}
      >
        <Plus className="h-4 w-4 mr-2" />
        Add subtask
      </Button>
    );
  }

  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (!title.trim()) {
            close();
          }
        }}
        placeholder="Subtask title"
        className="text-sm h-8"
        autoFocus
      />
      <Button
        size="sm"
        onClick={handleSubmit}
        disabled={!title.trim() || createSubtask.isPending}
      >
        <Plus className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
