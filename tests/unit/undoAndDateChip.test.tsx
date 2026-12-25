/**
 * @vitest-environment jsdom
 *
 * Undo for delete and archive, "that is not a date", and a restore that keeps the layout: the real
 * components over a real device library.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast, Toaster } from 'sonner';

vi.hoisted(() => {
  // next.config.ts inlines this into the static build; it is read when modules load.
  process.env.NEXT_PUBLIC_TALLYX_TARGET = 'static';
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/' }));

import { AuthGate } from '@/components/session/AuthGate';
import { LocalSyncProvider } from '@/components/providers/LocalSyncProvider';
import { LeftSidebar } from '@/components/layout/LeftSidebar';
import { CenterPanel } from '@/components/layout/CenterPanel';
import { RightPanel } from '@/components/layout/RightPanel';
import { BackupSettings } from '@/components/settings/BackupSettings';
import { QuickAddTask } from '@/components/tasks/QuickAddTask';
import { BulkActionsToolbar } from '@/components/tasks/BulkActionsToolbar';
import { buildBackup } from '@/lib/backup/snapshot';
import { useLayoutStore } from '@/stores/layoutStore';
import { LAYOUT_PRESETS } from '@/lib/layout';
import { ConfigProvider } from '@/lib/config/ConfigProvider';
import { setActiveEngine, readLocal } from '@/lib/localdb/engine';
import { createTaskLocal, createCategoryLocal, getWriteContext } from '@/lib/localdb/writes';
import { useUIStore } from '@/stores/uiStore';
import { extractPlainText } from '@/lib/notes';

let root: Root | null = null;
let host: HTMLDivElement;
const initialUi = useUIStore.getState();

const tick = (ms = 25) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until<T>(read: () => T | null | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 80; i++) {
    const v = read();
    if (v) return v;
    await tick();
  }
  throw new Error(`timed out waiting for ${what}`);
}
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name);
const buttonStarting = (name: string) => [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim().startsWith(name));
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const press = (target: Element, key: string) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
const tasks = async () => (await readLocal())!.tasks;

async function mount(...children: ReactNode[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(ConfigProvider, null, createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(LocalSyncProvider),
      createElement(Toaster),
      createElement(AuthGate, null, createElement('div', { id: 'app' }, ...children)))));
  });
  await until(() => host.querySelector('#app'), 'the app');
  // Every test starts from an empty library (the database outlives a test, and a new one has samples).
  const ctx = (await getWriteContext())!;
  await act(async () => {
    await Promise.all([ctx.store.db.tasks.clear(), ctx.store.db.categories.clear(), ctx.store.db.tags.clear()]);
    ctx.engine.localWrite();
  });
  await tick(50);
}

beforeEach(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear(), key: () => null, length: 0,
  } as Storage);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('there is no server'))));
  vi.stubGlobal('confirm', vi.fn(() => { throw new Error('no browser pop-up: there is Undo'); }));
  useUIStore.setState(initialUi, true);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host.remove();
  setActiveEngine(null);
  act(() => { toast.dismiss(); });
  vi.unstubAllGlobals();
});

const make = async (input: Record<string, unknown>, parentId?: string) =>
  (await createTaskLocal((await getWriteContext())!, input, parentId)).task.id as string;
const byId = async () => [...await tasks()].sort((a, b) => a.id.localeCompare(b.id)).map(({ rev: _rev, updatedAt: _at, ...t }) => t);
const clickUndo = async () => click(await until(() => [...document.querySelectorAll('[data-sonner-toast] button')].find((b) => b.textContent === 'Undo'), 'the Undo button'));
const toastSays = (text: string) => until(() => [...document.querySelectorAll('[data-sonner-toast]')].some((t) => t.textContent?.includes(text)), `a toast saying ${text}`);
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const select = async (id: string) => act(async () => { useUIStore.getState().selectParentTask(id); });
const menu = async (item: string) => {
  const trigger = await until(() => document.querySelector('.detail [aria-haspopup="menu"]'), 'the task menu');
  await act(async () => { trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
  const entry = await until(() => [...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent?.trim() === item), item);
  await click(entry);
};

describe('undo', () => {
  it('a deleted task comes back with its subtasks, exactly as it was', async () => {
    await mount(createElement(RightPanel));
    const parent = await make({ title: 'Pack', priority: 'high', dueDate: '2027-01-05', notes: null });
    const child = await make({ title: 'Socks' }, parent);
    await make({ title: 'Wool socks' }, child);
    await make({ title: 'Bystander' });
    const before = await byId();

    await select(parent);
    await menu('Delete');
    await toastSays('Deleted “Pack” and 2 subtasks');
    expect((await tasks()).map((t) => t.title)).toEqual(['Bystander']);

    await clickUndo();
    await until(async () => true, 'undo');
    await tick(100);
    expect(await byId()).toEqual(before);
  });

  it('a title and a note still unsaved at delete time raise no error, and Undo brings them back', async () => {
    await mount(createElement(RightPanel));
    const id = await make({ title: 'Draft' });
    await select(id);
    const title = await until(() => document.querySelector<HTMLInputElement>('input.dp-title'), 'the title');
    await click(await until(() => document.querySelector('.dp-notes'), 'the notes'));
    const notes = await until(() => document.querySelector<HTMLTextAreaElement>('.dp-notes-textarea'), 'the note box');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, 'bring milk');
      notes.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await type(title, 'Draft, retitled');
    expect((await tasks())[0].title).toBe('Draft');

    await menu('Delete');
    await toastSays('Deleted “Draft”');
    await tick(200);
    expect(document.body.textContent).not.toContain('Failed to save');

    await clickUndo();
    await tick(200);
    const [back] = await tasks();
    expect([back.title, extractPlainText(back.notes)]).toEqual(['Draft, retitled', 'bring milk']);
  });

  it('Return in the title saves and leaves the field', async () => {
    await mount(createElement(RightPanel));
    const id = await make({ title: 'Before' });
    await select(id);
    const title = await until(() => document.querySelector<HTMLInputElement>('input.dp-title'), 'the title');
    await act(async () => { title.focus(); });
    await type(title, 'After');

    await press(title, 'Enter');
    await tick(200);
    expect(document.activeElement).not.toBe(title);
    expect((await tasks())[0].title).toBe('After');
  });

  it('an archive offers Undo', async () => {
    await mount(createElement(RightPanel));
    const id = await make({ title: 'Shelve me' });
    await select(id);
    await menu('Archive');
    await toastSays('Archived “Shelve me”');
    expect((await tasks())[0].isArchived).toBe(true);

    await clickUndo();
    await tick(100);
    expect((await tasks())[0]).toMatchObject({ isArchived: false, archivedAt: null });
  });

  it('a bulk delete and a bulk archive undo together', async () => {
    const ids: string[] = [];
    function Bar() {
      const picked = useUIStore((s) => s.selectedTaskIds);
      return picked.size ? createElement(BulkActionsToolbar, { visibleTaskIds: ids }) : null;
    }
    await mount(createElement(Bar));
    for (const title of ['one', 'two', 'three']) ids.push(await make({ title }));
    const before = await byId();
    const pick = () => act(async () => { useUIStore.setState({ selectedTaskIds: new Set(ids.slice(0, 2)) }); });

    await pick();
    const more = await until(() => buttonStarting('More'), 'More');
    await act(async () => { more.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
    await click(await until(() => [...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent?.trim().startsWith('Delete')), 'Delete'));
    await toastSays('Deleted 2 tasks');
    expect((await tasks()).map((t) => t.title)).toEqual(['three']);
    await clickUndo();
    await tick(100);
    expect(await byId()).toEqual(before);

    act(() => { toast.dismiss(); });
    await tick(300);
    await pick();
    await click(await until(() => buttonStarting('Archive'), 'Archive'));
    await toastSays('Archived 2 tasks');
    expect((await tasks()).filter((t) => t.isArchived)).toHaveLength(2);
    await clickUndo();
    await tick(100);
    expect((await tasks()).filter((t) => t.isArchived)).toHaveLength(0);
  });

  it('a deleted list comes back with its sublists and its tasks', async () => {
    await mount(createElement(LeftSidebar));
    const ctx = (await getWriteContext())!;
    const list = (await createCategoryLocal(ctx, { name: 'Trip' })).category.id as string;
    const sub = (await createCategoryLocal(ctx, { name: 'Gear', parentId: list })).category.id as string;
    await make({ title: 'Tent', categoryId: sub });
    await make({ title: 'Tickets', categoryId: list });
    const names = async () => (await readLocal())!.categories.map((c) => c.name).sort();
    const listed = async () => Object.fromEntries((await tasks()).map((t) => [t.title, t.categoryId]));

    const options = await until(() => {
      let row = [...document.querySelectorAll('span')].find((el) => el.textContent === 'Trip')?.parentElement;
      while (row && !row.querySelector('[aria-haspopup="menu"]')) row = row.parentElement;
      return row?.querySelector('[aria-haspopup="menu"]');
    }, 'the list menu');
    await act(async () => { options.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
    await click(await until(() => [...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent?.trim() === 'Delete'), 'Delete'));
    await toastSays('Deleted list “Trip”');
    expect(await names()).not.toContain('Trip');
    expect(await listed()).toMatchObject({ Tent: null, Tickets: null });

    await clickUndo();
    await tick(100);
    expect(await names()).toEqual(expect.arrayContaining(['Gear', 'Trip']));
    expect(await listed()).toMatchObject({ Tent: sub, Tickets: list });
  });
});

describe('that is not a date', () => {
  it('clicking the date in the preview keeps the words in the title', async () => {
    await mount(createElement(QuickAddTask));
    const box = await until(() => host.querySelector<HTMLInputElement>('input.qa-input'), 'quick add');
    await type(box, 'Shop Black Friday');
    const pill = await until(() => button('Remove date'), 'the date pill');
    expect(host.querySelector('.qa-parsed')?.textContent).toContain('“Shop Black”');

    await click(pill);
    await until(() => !button('Remove date'), 'the pill to go');
    expect(host.querySelector('.qa-parsed')?.textContent).toContain('“Shop Black Friday”');

    await press(box, 'Enter');
    await until(async () => true, 'save');
    await tick(100);
    const today = new Date();
    const ymd = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
    expect((await tasks()).map((t) => [t.title, t.dueDate])).toEqual([['Shop Black Friday', ymd]]);

    // The next task is read afresh.
    await type(box, 'gym friday 7am');
    await until(() => button('Remove date'), 'a date again');
  });
});

describe('restoring a backup', () => {
  it('keeps the layout a new browser is showing', async () => {
    await mount(createElement(CenterPanel), createElement(BackupSettings));
    await act(async () => { useLayoutStore.setState({ layout: LAYOUT_PRESETS.simple }); });

    const old = '2026-01-01T00:00:00.000Z';
    const backup = buildBackup({
      categories: [], tags: [],
      tasks: [{ id: 'old1', title: 'From long ago', createdAt: old, updatedAt: old, tagIds: [] }],
    }, new Date());
    const input = await until(() => host.querySelector<HTMLInputElement>('input[type="file"][accept*="json"]'), 'the file box');
    Object.defineProperty(input, 'files', { value: [{ name: 'b.json', size: 1, text: async () => JSON.stringify(backup) }] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await click(await until(() => button('Restore'), 'the confirm'));
    await until(() => host.textContent?.includes('From long ago'), 'the restored task');
    await tick(200);
    expect(useLayoutStore.getState().layout).toEqual(LAYOUT_PRESETS.simple);
  });
});

describe('saves for a task deleted here', () => {
  it('stays quiet only for typed text, and not at all once the delete failed', async () => {
    const { noteDeleted, forgetDeleted, keepTypedForUndo } = await import('@/lib/undoRemove');
    noteDeleted(['gone'], null);
    expect(keepTypedForUndo('gone', { title: 'x' })).toBe(true);
    expect(keepTypedForUndo('gone', { dueDate: '2027-01-01' } as never)).toBe(false);
    forgetDeleted(['gone'], null);
    expect(keepTypedForUndo('gone', { title: 'x' })).toBe(false);
  });
});
