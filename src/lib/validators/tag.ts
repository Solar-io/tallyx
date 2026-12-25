import { z } from 'zod';
import { clientIdSchema } from '@/lib/sync/clientIdSchema';

// Hex color validation
const hexColorSchema = z.string().regex(
  /^#[0-9a-fA-F]{6}$/,
  'Color must be a valid hex color (e.g., #10b981)'
);

// ============================================
// Tag Create Schema
// ============================================
export const tagCreateSchema = z.object({
  // Optional client-supplied id: makes the create idempotent (see src/lib/sync/clientId.ts).
  id: clientIdSchema,

  name: z.string()
    .min(1, 'Name is required')
    .max(50, 'Name must be 50 characters or less')
    .trim(),

  color: hexColorSchema.default('#10b981'),
});

// ============================================
// Tag Update Schema
// ============================================
export const tagUpdateSchema = z.object({
  name: z.string()
    .min(1, 'Name is required')
    .max(50, 'Name must be 50 characters or less')
    .trim()
    .optional(),

  color: hexColorSchema.optional(),
});

// ============================================
// Type Exports
// ============================================
export type TagCreateInput = z.infer<typeof tagCreateSchema>;
export type TagUpdateInput = z.infer<typeof tagUpdateSchema>;
