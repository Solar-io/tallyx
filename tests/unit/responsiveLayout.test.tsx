/**
 * @vitest-environment jsdom
 *
 * The three-panel layout with the real sidebar: the theme menu, and the room left for the list
 * in a 768-1023px window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
vi.mock('@/components/layout/CenterPanel', () => ({ CenterPanel: () => null }));
vi.mock('@/components/layout/RightPanel', () => ({ RightPanel: () => null }));
vi.mock('@/components/layout/TaskDetailsCard', () => ({ TaskDetailsCard: () => null }));
vi.mock('@/components/categories/DraggableCategoryTree', () => ({ DraggableCategoryTree: () => null }));
vi.mock('@/components/categories/CreateCategoryDialog', () => ({ CreateCategoryDialog: () => null }));
vi.mock('@/components/sync/SyncStatus', () => ({ SyncStatus: () => null, useEngineStatus: () => ({ status: {} }) }));
vi.mock('@/components/backup/BackupPausedChip', () => ({ BackupPausedChip: () => null }));
vi.mock('@/hooks/useTasks', () => ({ useTaskCounts: () => ({ data: {} }) }));
vi.mock('@/hooks/useSidebarDurations', () => ({ useSidebarDurations: () => ({ views: {} }), formatMinutes: String }));
vi.mock('@/hooks/useCurrentUser', () => ({
  useAccount: () => ({ status: 'checking' }),
  accountDisplay: () => ({ name: 'My tasks', subtitle: '', initials: 'MY' }),
}));

import { ResponsiveLayout } from '@/components/layout/ResponsiveLayout';
import { useUIStore } from '@/stores/uiStore';

let root: Root | null = null;
let host: HTMLDivElement;
let width = 900;
const initialUi = useUIStore.getState();

beforeEach(() => {
  window.matchMedia = ((query: string) => {
    const min = Number(/min-width:\s*(\d+)/.exec(query)?.[1] ?? 0);
    const max = Number(/max-width:\s*(\d+)/.exec(query)?.[1] ?? Infinity);
    return { matches: width >= min && width <= max, addEventListener() {}, removeEventListener() {} };
  }) as unknown as typeof window.matchMedia;
  useUIStore.setState(initialUi, true);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  document.body.innerHTML = '';
});

async function show(at: number) {
  width = at;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(createElement(ResponsiveLayout)));
}

const collapsed = () => host.querySelector('aside')!.className.includes('w-[54px]');
const toggle = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Toggle theme')!;
const hover = (el: Element) => act(async () => {
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
});
const openMenu = () => act(async () => {
  toggle().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});
const menuItem = () => document.querySelector('[role="menuitem"]');
const openDetails = () => act(async () => useUIStore.setState({ editContext: { type: 'task', taskId: 't1' } as never }));

describe('room for the list in a 768-1023px window', () => {
  it('folds the sidebar when details open beside the list', async () => {
    await show(768);
    expect(collapsed()).toBe(false);
    await openDetails();
    expect(collapsed()).toBe(true);
  });

  it('folds it when the window opens with details already showing, and can be opened again', async () => {
    useUIStore.setState({ editContext: { type: 'task', taskId: 't1' } as never });
    await show(1023);
    expect(collapsed()).toBe(true);
    await act(async () => useUIStore.getState().toggleSidebar());
    expect(collapsed()).toBe(false);
  });

  it('leaves the sidebar alone at 1024px', async () => {
    await show(1024);
    await openDetails();
    expect(collapsed()).toBe(false);
  });
});

describe('theme menu with the sidebar collapsed', () => {
  beforeEach(() => useUIStore.setState({ sidebarCollapsed: true }));

  it('stays where it is under the pointer, and its menu stays open', async () => {
    await show(900);
    const button = toggle();
    await hover(button);
    expect(collapsed()).toBe(true);
    expect(toggle()).toBe(button);
    await openMenu();
    await hover(menuItem()!);
    expect(collapsed()).toBe(true);
    expect(menuItem()).not.toBeNull();
  });

  it('still opens the sidebar on hovering the views', async () => {
    await show(1200);
    await hover(host.querySelector('nav button')!);
    expect(collapsed()).toBe(false);
  });

  it('does not block the page while open, so the hovered sidebar is not left and rebuilt', async () => {
    await show(1200);
    await hover(host.querySelector('nav button')!);
    await openMenu();
    expect(menuItem()).not.toBeNull();
    expect(document.body.style.pointerEvents).not.toBe('none');
  });
});
