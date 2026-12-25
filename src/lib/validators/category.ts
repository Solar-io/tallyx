import { z } from 'zod';
import { clientIdSchema } from '@/lib/sync/clientIdSchema';

// Hex color validation
const hexColorSchema = z.string().regex(
  /^#[0-9a-fA-F]{6}$/,
  'Color must be a valid hex color (e.g., #6366f1)'
);

// ============================================
// Category Create Schema
// ============================================
export const categoryCreateSchema = z.object({
  // Optional client-supplied id: makes the create idempotent (see src/lib/sync/clientId.ts).
  id: clientIdSchema,

  name: z.string()
    .min(1, 'Name is required')
    .max(100, 'Name must be 100 characters or less')
    .trim(),

  color: hexColorSchema.default('#4a7fb5'),

  icon: z.string()
    .max(50, 'Icon name must be 50 characters or less')
    .nullable()
    .optional(),

  parentId: z.string()
    .nullable()
    .optional(),
});

// ============================================
// Category Update Schema
// ============================================
export const categoryUpdateSchema = z.object({
  name: z.string()
    .min(1, 'Name is required')
    .max(100, 'Name must be 100 characters or less')
    .trim()
    .optional(),

  color: hexColorSchema.optional(),

  icon: z.string()
    .max(50)
    .nullable()
    .optional(),

  sortOrder: z.number()
    .nonnegative('Sort order must be non-negative')
    .optional(),
});

// ============================================
// Category Move Schema
// ============================================
export const categoryMoveSchema = z.object({
  parentId: z.string().nullable(),
});

// ============================================
// Type Exports
// ============================================
export type CategoryCreateInput = z.infer<typeof categoryCreateSchema>;
export type CategoryUpdateInput = z.infer<typeof categoryUpdateSchema>;
export type CategoryMoveInput = z.infer<typeof categoryMoveSchema>;
