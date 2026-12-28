// @vitest-environment jsdom
/** The web quick add box: its own example works in a fresh copy, and #name adds an existing tag. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickAddTask } from '@/components/tasks/QuickAddTask';

// The query results keep their identity between renders, as the real ones do.
const mocks = vi.hoisted(() => ({ create: vi.fn(), lists: { flat: [] }, tags: { tags: [] as Array<{ id: string; name: string; color: string }> } }));
vi.mock('@/hooks/useTasks', () => ({ useCreateTask: () => ({ mutateAsync: mocks.create, isPending: false }) }));
vi.mock('@/hooks/useCategories', () => ({ useCategoriesQuery: () => ({ data: mocks.lists }) }));
vi.mock('@/hooks/useTags', () => ({ useTagsQuery: () => ({ data: mocks.tags }) }));

beforeEach(() => { mocks.create.mockReset(); mocks.tags = { tags: [] }; });
afterEach(cleanup);

const box = () => screen.getByPlaceholderText(/^Add a task/) as HTMLInputElement;
async function add(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: 'Enter' });
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
  return mocks.create.mock.calls[0][0];
}

describe('web quick add', () => {
  it('reads the whole of its own example in a fresh copy', async () => {
    render(<QuickAddTask />);
    const example = box().placeholder.split('try: ')[1];
    const saved = await add(example);
    expect(saved.title).toBe('write quarterly review');
    expect(saved.priority).toBe('high');
  });

  it('adds an existing tag typed as #name, and shows it before saving', async () => {
    mocks.tags = { tags: [{ id: 't_green', name: 'green', color: '#10b981' }] };
    render(<QuickAddTask />);
    fireEvent.change(box(), { target: { value: 'Buy milk #green' } });
    expect(await screen.findByText('green')).toBeTruthy();
    const saved = await add('Buy milk #green');
    expect(saved.title).toBe('Buy milk');
    expect(saved.tagIds).toEqual(['t_green']);
  });

  it('keeps a task that is only a tag named as typed', async () => {
    mocks.tags = { tags: [{ id: 't_green', name: 'green', color: '#10b981' }] };
    render(<QuickAddTask />);
    const saved = await add('#green');
    expect(saved.title).toBe('#green');
    expect(saved.tagIds).toEqual(['t_green']);
  });
});
