/**
 * @vitest-environment jsdom
 *
 * What each choice in Settings > Layout does to the task list and the details panel: the real
 * screen over a real device library, at desktop, tablet and phone widths.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { addDays, format } from 'date-fns';

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_TALLYX_TARGET = 'static';
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => '/' }));

import { AuthGate } from '@/components/session/AuthGate';
import { LocalSyncProvider } from '@/components/providers/LocalSyncProvider';
import { TaskDndProvider } from '@/components/dnd/TaskDndProvider';
import { ResponsiveLayout } from '@/components/layout/ResponsiveLayout';
import { ConfigProvider } from '@/lib/config/ConfigProvider';
import { ABOVE_IDS, COLUMN_IDS, LAYOUT_PRESETS, type AboveId, type ColumnId, type Layout } from '@/lib/layout';
import { getActiveEngine, readLocal, setActiveEngine } from '@/lib/localdb/engine';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import type { DeviceStore } from '@/lib/localdb/device/store';
import type { BackupFile } from '@/lib/backup/snapshot';
import { createCategoryLocal, createTagLocal, createTaskLocal, deleteTaskLocal, getWriteContext, updateTaskLocal } from '@/lib/localdb/writes';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';

const { simple: SIMPLE, full: FULL } = LAYOUT_PRESETS;
const day = (n: number) => format(addDays(new Date(), n), 'yyyy-MM-dd');

let root: Root | null = null;
let host: HTMLDivElement;
let width = 1440;

const tick = (ms = 25) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until<T>(read: () => T | null | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 120; i++) {
    const v = read();
    if (v) return v;
    await tick();
  }
  throw new Error(`timed out waiting for ${what}`);
}
const buttons = () => [...document.querySelectorAll('button')].map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim());
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name);
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const row = (title: string) =>
  [...document.querySelectorAll('.task-row, .tr-phone')].find((r) => r.textContent?.includes(title)) as HTMLElement;
/** The open details, whether beside the list, in the card, or as a phone page. */
const details = () => button('add subtask')?.closest('aside, [role="dialog"], .h-full');
const setLayout = (layout: Layout) => act(async () => { useLayoutStore.setState({ layout }); });

/** The list with one task that has something in every column, and one with nothing but a title. */
async function open(layout: Layout, atWidth = 1440) {
  width = atWidth;
  useLayoutStore.setState({ layout });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(ConfigProvider, null, createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(LocalSyncProvider),
      createElement(AuthGate, null, createElement(TaskDndProvider, null, createElement(ResponsiveLayout))))));
  });
  const ctx = await until(() => ready, 'the library');
  // The examples a new library starts with, and what the test before this one left.
  for (const t of (await readLocal())!.tasks) await deleteTaskLocal(ctx, t.id);
  const { category } = await createCategoryLocal(ctx, { name: 'Home', color: '#2f855a' });
  const { tag } = await createTagLocal(ctx, { name: 'phone', color: '#0e7490' });
  await createTaskLocal(ctx, {
    title: 'Call the dentist', categoryId: category.id as string, dueDate: day(1), dueTime: '15:00', duration: 15,
    reminderAt: new Date().toISOString(), recurrence: { pattern: 'weekly', interval: 1 }, difficulty: 'hard',
    priority: 'high', isImportant: true, tagIds: [tag.id as string],
  });
  await createTaskLocal(ctx, { title: 'Water the plants' });
  await until(() => row('Call the dentist') && row('Water the plants') && document.querySelectorAll('.task-row:not(.task-head), .tr-phone').length === 2, 'the two tasks');
}

let ready: Awaited<ReturnType<typeof getWriteContext>> = null;

beforeEach(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear(), key: () => null, length: 0,
  } as Storage);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0) <= width && width <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? 9999),
    media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('there is no server'))));
  useUIStore.setState(useUIStore.getInitialState(), true);
  ready = null;
  void (async () => { while (!ready) { ready = await getWriteContext().catch(() => null); await new Promise((r) => setTimeout(r, 20)); } })();
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host.remove();
  setActiveEngine(null);
  vi.unstubAllGlobals();
});

describe('the presets', () => {
  it('Simple is titles and due dates in words, and nothing else', async () => {
    await open(SIMPLE);
    expect(row('Call the dentist').textContent).toBe('Call the dentistTomorrow 3pm');
    expect(row('Water the plants').textContent).toBe('Water the plants');
    expect(document.querySelector('.task-head')).toBeNull();
    expect(document.querySelector('.section-head')).toBeNull();
    expect(document.querySelectorAll('.ce-chip')).toHaveLength(0);
    expect(buttons()).not.toContain('new task');
    expect(document.querySelector('header')!.textContent).toBe('All tasks Layout');
    expect(document.querySelector('a[href="/settings/layout"]')).not.toBeNull();
    expect(document.querySelector('.task-columns')!.classList.contains('is-roomy')).toBe(true);
  });

  it('Full is the table with every heading and control', async () => {
    await open(FULL);
    expect([...document.querySelectorAll('.task-head .th-label')].map((e) => e.textContent)).toEqual(
      ['TASK', 'LIST', 'DUE', 'TIME', 'DUR', 'R', '↻', 'DIFF', 'TAGS', '⚑★']);
    expect(row('Call the dentist').textContent).toBe('Call the dentistHometomorrow3:00pm15mphone');
    expect(row('Water the plants').textContent).toBe('Water the plants' + '—'.repeat(8));
    expect([...document.querySelectorAll('.ce-chip')].map((e) => e.textContent!.trim())).toEqual(
      ['Select all (2)', 'sort: manual ↑', 'then: none', 'filter', 'group: none']);
    expect(buttons()).toContain('new task');
    expect(document.querySelector('header')!.textContent).toContain('views/all tasks');
    expect(document.querySelector('header')!.textContent).toContain('2 open · 0 done');
    expect(document.querySelector('.section-head')!.textContent).toBe('All tasks2 15m');
    // Nothing new on screen for somebody who keeps the layout they always had.
    expect(document.querySelector('a[href="/settings/layout"]')).toBeNull();
    expect(document.querySelector('.task-columns')!.className).toBe('task-columns');
  });
});

/** Where each column shows in a row: in the table, and on a phone. */
const CELLS: Record<ColumnId, { desktop: string; phone: string }> = {
  list: { desktop: '.pill-cat', phone: '[title="Home"]' },
  due: { desktop: '.pill-date', phone: '.lucide-calendar' },
  time: { desktop: '.pill-time', phone: 'span:has(> .lucide-calendar)' },
  duration: { desktop: '.pill-dur', phone: '.lucide-timer' },
  reminder: { desktop: '[title="Reminder"]', phone: '[title^="Reminder"]' },
  repeat: { desktop: '[title="Recurring"]', phone: '.lucide-repeat' },
  difficulty: { desktop: '.tr-diff', phone: '.lucide-gauge' },
  tags: { desktop: '.tr-tags', phone: '.lucide-tag' },
  priority: { desktop: '.tr-flag', phone: '.lucide-flag' },
  important: { desktop: '.tr-star', phone: '.lucide-star' },
};

describe('each column', () => {
  it('can be switched off on its own, with its heading', async () => {
    await open(FULL);
    const headings = () => document.querySelectorAll('.task-head .th-label').length;
    for (const id of COLUMN_IDS) {
      await setLayout(FULL);
      expect(row('Call the dentist').querySelector(CELLS[id].desktop), `${id} on`).not.toBeNull();
      await setLayout({ ...FULL, columns: { ...FULL.columns, [id]: false } });
      expect(row('Call the dentist').querySelector(CELLS[id].desktop), `${id} off`).toBeNull();
      for (const other of COLUMN_IDS.filter((c) => c !== id)) {
        expect(row('Call the dentist').querySelector(CELLS[other].desktop), `${other} with ${id} off`).not.toBeNull();
      }
      // The flag and the star share the last heading.
      expect(headings(), `headings without ${id}`).toBe(id === 'priority' || id === 'important' ? 10 : 9);
      // One track per cell, or the row's cells sit under the wrong headings.
      const cells = [...row('Call the dentist').children].filter((c) => !c.classList.contains('tr-grip')).length;
      const tracks = row('Call the dentist').style.gridTemplateColumns.replace(/, /g, ',').split(' ').length;
      expect(tracks, `tracks without ${id}`).toBe(cells);
    }
  });

  it('can be switched on in a plain list, where an empty field stays empty', async () => {
    await open(SIMPLE);
    for (const id of COLUMN_IDS.filter((c) => c !== 'due' && c !== 'time')) {
      await setLayout({ ...SIMPLE, columns: { ...SIMPLE.columns, [id]: true } });
      expect(row('Call the dentist').querySelector(CELLS[id].desktop), id).not.toBeNull();
      expect(row('Water the plants').textContent, id).toBe('Water the plants');
    }
  });

  it('is on or off on a phone too', async () => {
    await open(FULL, 390);
    for (const id of COLUMN_IDS.filter((c) => c !== 'due' && c !== 'time' && c !== 'repeat')) {
      await setLayout(FULL);
      expect(row('Call the dentist').querySelector(CELLS[id].phone), `${id} on`).not.toBeNull();
      await setLayout({ ...FULL, columns: { ...FULL.columns, [id]: false } });
      expect(row('Call the dentist').querySelector(CELLS[id].phone), `${id} off`).toBeNull();
    }
    const date = () => row('Call the dentist').querySelector('span:has(> .lucide-calendar)')?.textContent;
    const dayText = format(addDays(new Date(), 1), 'M/d');
    await setLayout(FULL);
    expect(date()).toBe(`${dayText} 3:00 PM`);
    await setLayout({ ...FULL, columns: { ...FULL.columns, time: false } });
    expect(date()).toBe(dayText);
    await setLayout({ ...FULL, columns: { ...FULL.columns, due: false, time: false } });
    expect(date()).toBeUndefined();
  });

  it('Simple on a phone is the title over the date', async () => {
    await open(SIMPLE, 390);
    expect(row('Call the dentist').textContent).toBe('Call the dentistTomorrow 3pm');
  });
});

describe('a list too narrow for its columns', () => {
  const headings = () => [...document.querySelectorAll('.task-head .th-label')].map((e) => e.textContent);
  const template = (el: Element) => (el as HTMLElement).style.gridTemplateColumns.replace(/, /g, ',');
  /** jsdom has no layout, so say how wide the list is, for what measures it. */
  const listIs = (px: number) => vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(px);
  afterEach(() => vi.restoreAllMocks());

  it('a window about 1,000 points wide gives the title its room and keeps the star', async () => {
    listIs(688);
    await open(FULL, 1000);
    expect(headings()).toEqual(['TASK', 'LIST', 'DUE', 'TIME', '⚑★']);
    const fitted = '14px 18px minmax(0px,1fr) 100px 58px 58px 50px';
    expect(template(document.querySelector('.task-head')!)).toBe(fitted);
    expect(template(row('Call the dentist'))).toBe(fitted);
    expect(row('Call the dentist').querySelector(CELLS.important.desktop)).not.toBeNull();
    expect(row('Call the dentist').querySelector(CELLS.tags.desktop)).toBeNull();
    // The list stays inside the window.
    expect(document.querySelector('main')!.className).toBe('flex-1 min-w-0');
    // The person's choice is untouched.
    expect(useLayoutStore.getState().layout).toEqual(FULL);
  });

  it('a wide list has every column that is on', async () => {
    listIs(1100);
    await open(FULL, 1440);
    expect(headings()).toEqual(['TASK', 'LIST', 'DUE', 'TIME', 'DUR', 'R', '↻', 'DIFF', 'TAGS', '⚑★']);
    for (const id of COLUMN_IDS) expect(row('Call the dentist').querySelector(CELLS[id].desktop), id).not.toBeNull();
  });

  it('a phone shows cards, which have no columns, so it has no headings either', async () => {
    await open(FULL, 390);
    expect(document.querySelector('.task-head')).toBeNull();
    expect(row('Call the dentist').className).toContain('tr-phone');
  });
});

describe('each thing above the list', () => {
  const probes: Record<AboveId, () => boolean> = {
    breadcrumb: () => document.querySelector('header')!.textContent!.includes('views/'),
    newTask: () => buttons().includes('new task'),
    counts: () => document.querySelector('header')!.textContent!.includes('2 open') && document.body.textContent!.includes('overdue'),
    selectAll: () => buttons().includes('Select all (2)'),
    sort: () => buttons().includes('sort: manual ↑') && buttons().includes('Second sort'),
    filter: () => buttons().includes('filter'),
    group: () => buttons().includes('group: none'),
    headings: () => document.querySelector('.task-head') !== null,
  };

  it('can be switched off on its own, and on on its own', async () => {
    await open(FULL);
    for (const id of ABOVE_IDS) {
      await setLayout({ ...FULL, above: { ...FULL.above, [id]: false } });
      expect(ABOVE_IDS.filter((a) => probes[a]()), `only ${id} off`).toEqual(ABOVE_IDS.filter((a) => a !== id));
      await setLayout({ ...SIMPLE, above: { ...SIMPLE.above, [id]: true } });
      expect(ABOVE_IDS.filter((a) => probes[a]()), `only ${id} on`).toEqual([id]);
    }
  });
});

it('Row height is separate from the preset it came from', async () => {
  await open({ ...FULL, rows: 'roomy' });
  expect(document.querySelector('.task-columns')!.className).toBe('task-columns is-roomy');
  await setLayout({ ...SIMPLE, rows: 'compact' });
  expect(document.querySelector('.task-columns')!.className).toBe('task-columns is-plain');
});

it('a plain list leaves out groups with nothing in them; the table keeps them', async () => {
  await open(SIMPLE);
  const groups = () => [...document.querySelectorAll('.section-head h3')].map((e) => e.textContent);
  await act(async () => { useUIStore.getState().setCurrentView('planned'); });
  await until(() => groups().length > 0, 'the groups');
  expect(groups()).toEqual(['Tomorrow', 'No Date']);
  await setLayout(FULL);
  expect(groups()).toEqual(['Today', 'Tomorrow', 'This Week', 'Next Week', 'Later', 'No Date']);
});

describe('task details', () => {
  const EMPTY = 'Click a task to see its details here.';
  const press = (key: string, target: Element = document.body) =>
    act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });

  it('Open when I click a task: beside the list after a click, gone again when closed', async () => {
    await open(SIMPLE);
    expect(details()).toBeUndefined();
    expect(document.body.textContent).not.toContain(EMPTY);
    expect(button('Edit Water the plants')).toBeUndefined();
    await click(row('Water the plants'));
    expect((await until(details, 'the details')).tagName).toBe('ASIDE');
    await click(button('Close')!);
    await until(() => !details(), 'the details to close');
    expect(document.body.textContent).not.toContain(EMPTY);
  });

  it('Always open: the panel is there with no task picked, and after closing one', async () => {
    await open({ ...SIMPLE, details: 'always' });
    expect(document.body.textContent).toContain(EMPTY);
    await click(row('Water the plants'));
    expect((await until(details, 'the details')).tagName).toBe('ASIDE');
    expect(document.body.textContent).not.toContain(EMPTY);
    await click(button('Close')!);
    await until(() => !details(), 'the details to close');
    expect(document.body.textContent).toContain(EMPTY);
  });

  it('Always open on a tablet waits for a click: there is no room for an empty panel', async () => {
    await open({ ...SIMPLE, details: 'always' }, 820);
    expect(document.body.textContent).not.toContain(EMPTY);
    await click(row('Water the plants'));
    expect((await until(details, 'the details')).tagName).toBe('ASIDE');
  });

  it('Hidden: a click marks the row and opens nothing; the pencil opens the task', async () => {
    await open({ ...SIMPLE, details: 'hidden' });
    await click(row('Water the plants'));
    expect(row('Water the plants').classList.contains('is-selected')).toBe(true);
    await tick(100);
    expect(details()).toBeUndefined();
    expect(document.body.textContent).not.toContain(EMPTY);

    await click(button('Edit Water the plants')!);
    const card = await until(details, 'the card');
    expect(card.getAttribute('role')).toBe('dialog');
    expect([...card.querySelectorAll('input, textarea')].map((e) => (e as HTMLInputElement).value)).toContain('Water the plants');
    await press('Escape', card);
    await until(() => !details(), 'the card to close');
  });

  it('Hidden: a double-click opens the task', async () => {
    await open({ ...SIMPLE, details: 'hidden' });
    await act(async () => { row('Water the plants').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect((await until(details, 'the card')).getAttribute('role')).toBe('dialog');
  });

  it('Hidden: j and k only move the mark, Enter opens the marked task', async () => {
    await open({ ...SIMPLE, details: 'hidden' });
    await press('j');
    await until(() => document.querySelector('.task-row.is-selected'), 'a marked row');
    await tick(100);
    expect(details()).toBeUndefined();
    await press('Enter');
    expect((await until(details, 'the card')).getAttribute('role')).toBe('dialog');
  });

  it('Hidden on a phone: a tap still opens the task as a page', async () => {
    await open({ ...SIMPLE, details: 'hidden' }, 390);
    await click(row('Water the plants'));
    const page = await until(details, 'the page');
    expect(page.closest('[role="dialog"]')).toBeNull();
    expect(row('Call the dentist')).toBeUndefined();
  });
});

describe('the filter chip', () => {
  const titles = () => [...document.querySelectorAll('.task-row:not(.task-head) .tr-title, .tr-phone .tr-title')].map((e) => e.textContent);
  const chip = () => [...document.querySelectorAll('.ce-chip')].find((e) => e.textContent!.startsWith('filter'));
  const pick = async (option: string) => {
    await act(async () => { chip()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await click(await until(() => [...document.querySelectorAll('[role="menuitemcheckbox"]')].find((e) => e.textContent === option), option));
  };
  async function openWithThree(layout: Layout = FULL) {
    await open(layout);
    await createTaskLocal(ready!, { title: 'Pay the water bill', dueDate: day(-2) });
    await until(() => titles().length === 3, 'three tasks');
  }

  it('shows only important tasks, only overdue ones, or only those that are both', async () => {
    await openWithThree();
    await pick('Important only');
    expect(titles()).toEqual(['Call the dentist']);
    expect(chip()!.textContent).toBe('filter: important');
    // The rest of the screen counts what is on it.
    expect(button('Select all (1)')).toBeDefined();
    await pick('Overdue only');
    expect(titles()).toEqual([]);
    expect(chip()!.textContent).toBe('filter: important + overdue');
    await pick('Important only');
    expect(titles()).toEqual(['Pay the water bill']);
    expect(chip()!.textContent).toBe('filter: overdue');
    await pick('Overdue only');
    expect(titles()).toHaveLength(3);
    expect(chip()!.textContent).toBe('filter');
  });

  it('says so when nothing matches, and clears from there', async () => {
    await open(FULL);
    await pick('Overdue only');
    expect(document.body.textContent).toContain('No tasks here match the filter.');
    await click(button('Clear filter')!);
    expect(titles()).toHaveLength(2);
  });

  it('is dropped when another view opens, so tasks are never missing without a reason on screen', async () => {
    await openWithThree();
    await pick('Important only');
    await act(async () => { useUIStore.getState().setCurrentView('planned'); });
    await until(() => titles().length === 3, 'every planned task');
    expect(chip()!.textContent).toBe('filter');
  });

  it('does nothing while its switch in Layout is off', async () => {
    await openWithThree();
    await pick('Important only');
    await setLayout({ ...FULL, above: { ...FULL.above, filter: false } });
    expect(chip()).toBeUndefined();
    expect(titles()).toHaveLength(3);
  });
});

describe('a task with subtasks', () => {
  async function openWithSubtasks(layout: Layout, atWidth = 1440) {
    await open(layout, atWidth);
    const { task: parent } = await createTaskLocal(ready!, { title: 'Plan the trip' });
    const { task: done } = await createTaskLocal(ready!, { title: 'Book flights', parentTaskId: parent.id as string });
    await createTaskLocal(ready!, { title: 'Reserve a hotel', parentTaskId: parent.id as string });
    await createTaskLocal(ready!, { title: 'Pack', parentTaskId: parent.id as string });
    await updateTaskLocal(ready!, done.id as string, { isCompleted: true });
    await until(() => row('Plan the trip')?.textContent?.includes('1/3'), 'the count');
  }

  it('Full: an arrow in its column opens and closes them, and a task without any has no arrow', async () => {
    await openWithSubtasks(FULL);
    expect(buttons().filter((b) => b.startsWith('Show subtasks'))).toHaveLength(1);
    const arrow = row('Plan the trip').querySelector('[aria-label="Show subtasks"]')!;
    expect(arrow.getAttribute('aria-expanded')).toBe('false');
    expect(row('Pack')).toBeUndefined();

    await click(arrow);
    await until(() => row('Pack'), 'the subtasks');
    expect(document.querySelectorAll('.tr-nested .task-row')).toHaveLength(3);
    expect(details()).toBeUndefined(); // the arrow is not a click on the task
    await click(button('Hide subtasks')!);
    expect(row('Pack')).toBeUndefined();
  });

  it.each([['Simple', SIMPLE, 1440], ['Simple on a phone', SIMPLE, 390], ['Full on a phone', FULL, 390]])(
    '%s: the count opens them', async (_name, layout, atWidth) => {
      await openWithSubtasks(layout, atWidth);
      await click(button('Show subtasks, 1 of 3 done')!);
      await until(() => row('Pack'), 'the subtasks');
      expect(details()).toBeUndefined();
      await click(button('Hide subtasks, 1 of 3 done')!);
      expect(row('Pack')).toBeUndefined();
    });
});

describe('a long list', () => {
  const header = () => document.querySelector('header')!.textContent!;

  it('counts and selects every task, not only the 500 drawn, and Esc clears the selection', async () => {
    await open(FULL);
    const engine = getActiveEngine()!;
    const tasks = Array.from({ length: 508 }, (_, i) => ({ id: `filler${i}`, title: `filler ${i}` }));
    await act(async () => {
      await restoreBackupLocal((engine.store as DeviceStore).deviceDb, { tasks, categories: [], tags: [] } as unknown as BackupFile);
      engine.localWrite();
    });
    await act(async () => { useUIStore.getState().setCurrentView('all'); });
    await until(() => header().includes('510 open'), 'the whole count');
    expect(document.querySelectorAll('.task-row:not(.task-head)')).toHaveLength(500);
    const all = button('Select all (510)')!;
    await click(all);
    await until(() => useUIStore.getState().selectedTaskIds.size === 510, 'every task selected');
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(useUIStore.getState().selectedTaskIds.size).toBe(0);
    expect(useUIStore.getState().isMultiSelectMode).toBe(false);
  }, 120_000);
});
