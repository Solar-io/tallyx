import { z } from 'zod';
import type { Api } from '../api/client.js';

/** Ids come from an outside program and end up in request paths: nothing that could change one. */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'not a valid id');
const seg = encodeURIComponent;

const CreateCategorySchema = z.object({
  name: z.string().min(1),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().default('#3b82f6'),
  icon: z.string().optional(),
  parentId: id.optional(),
});

const UpdateCategorySchema = z.object({
  categoryId: id,
  name: z.string().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  icon: z.string().nullable().optional(),
});

const CategoryIdSchema = z.object({
  categoryId: id,
});

export function registerCategoryTools() {
  return [
    {
      name: 'tallyx_category_list',
      description: 'List all categories with their hierarchy',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'tallyx_category_get',
      description: 'Get a specific category by ID',
      inputSchema: {
        type: 'object',
        properties: {
          categoryId: { type: 'string', description: 'The category ID' },
        },
        required: ['categoryId'],
      },
    },
    {
      name: 'tallyx_category_create',
      description: 'Create a new category',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Category name (required)' },
          color: { type: 'string', description: 'Hex color code (e.g., #3b82f6)' },
          icon: { type: 'string', description: 'Lucide icon name' },
          parentId: { type: 'string', description: 'Parent category ID for nesting' },
        },
        required: ['name'],
      },
    },
    {
      name: 'tallyx_category_update',
      description: 'Update a category',
      inputSchema: {
        type: 'object',
        properties: {
          categoryId: { type: 'string', description: 'The category ID (required)' },
          name: { type: 'string', description: 'New category name' },
          color: { type: 'string', description: 'New hex color code' },
          icon: { type: ['string', 'null'], description: 'New icon or null to clear' },
        },
        required: ['categoryId'],
      },
    },
    {
      name: 'tallyx_category_delete',
      description: 'Delete a category (tasks will be moved to uncategorized)',
      inputSchema: {
        type: 'object',
        properties: {
          categoryId: { type: 'string', description: 'The category ID' },
        },
        required: ['categoryId'],
      },
    },
  ];
}

export async function handleCategoryTool(
  name: string,
  args: unknown,
  api: Api
) {
  switch (name) {
    case 'tallyx_category_list': {
      const categories = await api.get('/categories');
      return {
        content: [{ type: 'text', text: JSON.stringify(categories, null, 2) }],
      };
    }

    case 'tallyx_category_get': {
      const { categoryId } = CategoryIdSchema.parse(args);
      const category = await api.get(`/categories/${seg(categoryId)}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(category, null, 2) }],
      };
    }

    case 'tallyx_category_create': {
      const data = CreateCategorySchema.parse(args);
      const category = await api.post('/categories', data);
      return {
        content: [{ type: 'text', text: JSON.stringify(category, null, 2) }],
      };
    }

    case 'tallyx_category_update': {
      const { categoryId, ...data } = UpdateCategorySchema.parse(args);
      const category = await api.patch(`/categories/${seg(categoryId)}`, data);
      return {
        content: [{ type: 'text', text: JSON.stringify(category, null, 2) }],
      };
    }

    case 'tallyx_category_delete': {
      const { categoryId } = CategoryIdSchema.parse(args);
      await api.del(`/categories/${seg(categoryId)}`);
      return {
        content: [{ type: 'text', text: `Category ${categoryId} deleted successfully` }],
      };
    }

    default:
      throw new Error(`Unknown category tool: ${name}`);
  }
}
