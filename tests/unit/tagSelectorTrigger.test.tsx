// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagSelector } from '@/components/tags/TagSelector';

vi.mock('@/hooks/useTags', () => ({
  useTagsQuery: () => ({ data: { tags: [{ id: 't1', name: 'Home', color: '#10b981' }] } }),
  useCreateTag: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

afterEach(cleanup);

describe('TagSelector custom trigger', () => {
  it('opens the tag list when the custom trigger is clicked and toggles a tag', async () => {
    const onTagsChange = vi.fn();
    render(
      <TagSelector
        selectedTagIds={[]}
        onTagsChange={onTagsChange}
        triggerOnly
        renderTrigger={() => <button type="button">tag</button>}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'tag' }));
    const item = await waitFor(() => screen.getByText('Home'));
    fireEvent.click(item);
    expect(onTagsChange).toHaveBeenCalledWith(['t1']);
  });
});
