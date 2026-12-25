'use client';

import React, { useState } from 'react';
import { Check, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';
import type { CustomTheme } from '@/types/theme';

interface ThemeCardProps {
  theme: CustomTheme;
  isActive: boolean;
  onEdit: (theme: CustomTheme) => void;
  onDelete: (themeId: string) => void;
  onApply: (themeId: string) => void;
}

// Key colors to display in the preview swatches
const PREVIEW_COLORS = [
  '--background',
  '--primary',
  '--secondary',
  '--accent',
] as const;

export function ThemeCard({
  theme,
  isActive,
  onEdit,
  onDelete,
  onApply,
}: ThemeCardProps) {
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const handleCardClick = (e: React.MouseEvent) => {
    // Only trigger onApply if clicking the card itself, not buttons
    if (
      e.target === e.currentTarget ||
      (e.target as HTMLElement).closest('[data-card-content]')
    ) {
      onApply(theme.id);
    }
  };

  const handleEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    onEdit(theme);
  };

  const handleDeleteClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setDeleteDialogOpen(true);
  };

  const handleDeleteConfirm = () => {
    onDelete(theme.id);
    setDeleteDialogOpen(false);
  };

  // Use light mode colors for preview
  const previewColors = PREVIEW_COLORS.map(
    (key) => theme.light[key] || '#cccccc'
  );

  return (
    <>
      <div
        onClick={handleCardClick}
        className={cn(
          'group relative flex flex-col gap-3 rounded-lg border bg-card p-4 shadow-sm transition-all',
          'hover:border-primary/50 hover:shadow-md cursor-pointer',
          isActive && 'border-primary shadow-md ring-2 ring-primary/20',
        )}
      >
        {/* Active indicator */}
        {isActive && (
          <div className="absolute top-2 right-2 h-5 w-5 rounded-full bg-primary flex items-center justify-center">
            <Check className="h-3 w-3 text-primary-foreground" />
          </div>
        )}

        {/* Header with name */}
        <div data-card-content>
          <h3 className="font-medium text-sm text-card-foreground truncate pr-6">
            {theme.name}
          </h3>
        </div>

        {/* Color swatches preview */}
        <div className="flex gap-2" data-card-content>
          {previewColors.map((color, index) => (
            <div
              key={`${theme.id}-${index}`}
              className="h-8 w-8 rounded border border-border/50 shadow-sm shrink-0"
              style={{ backgroundColor: color }}
              title={PREVIEW_COLORS[index]}
            />
          ))}
        </div>

        {/* Action buttons */}
        <div className="flex items-center gap-2 pt-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleEdit}
            className="h-7 px-2 text-xs"
            aria-label={`Edit ${theme.name}`}
          >
            <Pencil className="h-3 w-3" />
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleDeleteClick}
            className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
            aria-label={`Delete ${theme.name}`}
          >
            <Trash2 className="h-3 w-3" />
            Delete
          </Button>
        </div>
      </div>

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Theme</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete &ldquo;{theme.name}&rdquo;? This
              action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirm}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
