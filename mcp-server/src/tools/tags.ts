import { z } from 'zod';
import type { Api } from '../api/client.js';

/** Ids come from an outside program and end up in request paths: nothing that could change one. */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'not a valid id');
const seg = encodeURIComponent;

const CreateTagSchema = z.object({
  name: z.string().min(1),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().default('#6b7280'),
});

const UpdateTagSchema = z.object({
  tagId: id,
  name: z.string().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

const TagIdSchema = z.object({
  tagId: id,
});

export function registerTagTools() {
  return [
    {
      name: 'tallyx_tag_list',
      description: 'List all tags',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'tallyx_tag_create',
      description: 'Create a new tag',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Tag name (required)' },
          color: { type: 'string', description: 'Hex color code (e.g., #6b7280)' },
        },
        required: ['name'],
      },
    },
    {
      name: 'tallyx_tag_update',
      description: 'Update a tag',
      inputSchema: {
        type: 'object',
        properties: {
          tagId: { type: 'string', description: 'The tag ID (required)' },
          name: { type: 'string', description: 'New tag name' },
          color: { type: 'string', description: 'New hex color code' },
        },
        required: ['tagId'],
      },
    },
    {
      name: 'tallyx_tag_delete',
      description: 'Delete a tag (removes from all tasks)',
      inputSchema: {
        type: 'object',
        properties: {
          tagId: { type: 'string', description: 'The tag ID' },
        },
        required: ['tagId'],
      },
    },
  ];
}

export async function handleTagTool(
  name: string,
  args: unknown,
  api: Api
) {
  switch (name) {
    case 'tallyx_tag_list': {
      const tags = await api.get('/tags');
      return {
        content: [{ type: 'text', text: JSON.stringify(tags, null, 2) }],
      };
    }

    case 'tallyx_tag_create': {
      const data = CreateTagSchema.parse(args);
      const tag = await api.post('/tags', data);
      return {
        content: [{ type: 'text', text: JSON.stringify(tag, null, 2) }],
      };
    }

    case 'tallyx_tag_update': {
      const { tagId, ...data } = UpdateTagSchema.parse(args);
      const tag = await api.patch(`/tags/${seg(tagId)}`, data);
      return {
        content: [{ type: 'text', text: JSON.stringify(tag, null, 2) }],
      };
    }

    case 'tallyx_tag_delete': {
      const { tagId } = TagIdSchema.parse(args);
      await api.del(`/tags/${seg(tagId)}`);
      return {
        content: [{ type: 'text', text: `Tag ${tagId} deleted successfully` }],
      };
    }

    default:
      throw new Error(`Unknown tag tool: ${name}`);
  }
}
