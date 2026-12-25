// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';

afterEach(cleanup);

function openMenu(onSelect: () => void) {
  render(
    <ContextMenu>
      <ContextMenuTrigger>row</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onSelect}>Mark Important</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByText('row'));
  return screen.getByText('Mark Important');
}

// QA-MS-20261003-RIGHTUP: the right-button release that opened the menu landed on a
// repositioned item and Radix activated it (unintended Mark Important write).
describe('context menu item release guard', () => {
  it('does not activate an item on the right-button release that opened the menu', () => {
    const onSelect = vi.fn();
    fireEvent.pointerUp(openMenu(onSelect), { button: 2 });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not activate an item on a ctrl-click release (macOS secondary click)', () => {
    const onSelect = vi.fn();
    fireEvent.pointerUp(openMenu(onSelect), { button: 0, ctrlKey: true });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('still activates an item on a plain primary release', () => {
    const onSelect = vi.fn();
    fireEvent.pointerUp(openMenu(onSelect), { button: 0 });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
