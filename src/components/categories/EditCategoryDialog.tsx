'use client';

import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useUpdateCategory } from '@/hooks/useCategories';
import { categoryUpdateSchema, type CategoryUpdateInput } from '@/lib/validators/category';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Category } from '@/types';

// Predefined colors for categories — prototype muted palette
const CATEGORY_COLORS = [
  '#4a7fb5', // slate blue
  '#6ba3d6', // lighter slate blue
  '#8b5cf6', // violet
  '#9b7ec2', // muted lavender
  '#b49a6b', // muted olive
  '#c2845a', // muted orange
  '#d97757', // muted rust
  '#6b9a7a', // muted sage
];

interface EditCategoryDialogProps {
  category: Category;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function EditCategoryDialog({
  category,
  open,
  onOpenChange,
}: EditCategoryDialogProps) {
  const updateCategory = useUpdateCategory();

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<CategoryUpdateInput>({
    resolver: zodResolver(categoryUpdateSchema),
    defaultValues: {
      name: category.name,
      color: category.color,
    },
  });

  const selectedColor = watch('color');

  // Update form values when category changes
  useEffect(() => {
    if (category) {
      setValue('name', category.name);
      setValue('color', category.color);
    }
  }, [category, setValue]);

  const onSubmit = async (data: CategoryUpdateInput) => {
    try {
      await updateCategory.mutateAsync({ id: category.id, data });
      reset();
      onOpenChange(false);
    } catch (error) {
      console.error('Failed to update category:', error);
    }
  };

  const handleClose = () => {
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>Edit List</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {/* Name */}
          <div className="space-y-2">
            <Label htmlFor="name">List Name</Label>
            <Input
              id="name"
              placeholder="Enter list name"
              {...register('name')}
              autoFocus
            />
            {errors.name && (
              <p className="text-sm text-destructive">{errors.name.message}</p>
            )}
          </div>

          {/* Color */}
          <div className="space-y-2">
            <Label>Color</Label>
            <div className="flex flex-wrap gap-2">
              {CATEGORY_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => setValue('color', color)}
                  className={`w-8 h-8 rounded-full border-2 transition-all ${
                    selectedColor === color
                      ? 'border-foreground scale-110'
                      : 'border-transparent'
                  }`}
                  style={{ backgroundColor: color }}
                />
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
