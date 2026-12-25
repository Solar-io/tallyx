/**
 * @vitest-environment jsdom
 *
 * The no-account static app, with the real components over a real device library: what a
 * stranger clicks in the first minute.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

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
import { NotificationSettings } from '@/components/settings/NotificationSettings';
import { ConfigProvider } from '@/lib/config/ConfigProvider';
import { setActiveEngine, readLocal } from '@/lib/localdb/engine';
import { createTaskLocal, getWriteContext, updateTaskLocal } from '@/lib/localdb/writes';
import { useUIStore } from '@/stores/uiStore';
import { useRecoverNoteDrafts } from '@/hooks/useRecoverNoteDrafts';
import { readNewTaskDraft, newTaskDraftOwner, readNoteDraft, setNewTaskDraftOwner } from '@/lib/noteDrafts';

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
      createElement(AuthGate, null, createElement('div', { id: 'app' }, ...children)))));
  });
  await until(() => host.querySelector('#app'), 'the app');
}

beforeEach(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null, get length() { return mem.size; },
  } as Storage);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('there is no server'))));
  useUIStore.setState(initialUi, true);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host.remove();
  setActiveEngine(null);
  vi.unstubAllGlobals();
});

/** Type into a React input, as a keyboard would. */
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const unmount = async () => { await act(async () => { root?.unmount(); }); root = null; host.remove(); };
function Recover() { useRecoverNoteDrafts(); return null; }

describe('the no-account static app', () => {
  it('a half-typed new task is still in the box after a reload', async () => {
    const box = () => document.querySelector<HTMLInputElement>('input.qa-input');
    await mount(createElement(CenterPanel));
    await type(await until(box, 'the new task box'), 'call the plu');
    await unmount();
    await mount(createElement(CenterPanel));
    await until(() => box()?.value === 'call the plu', 'the typed title');

    // Another account or library never sees it.
    const mine = newTaskDraftOwner();
    expect(mine).toMatch(/^lib-/);
    await act(async () => { setNewTaskDraftOwner('lib-b'); });
    await until(() => box()?.value === '', 'an empty box in the other library');
    await act(async () => { setNewTaskDraftOwner(mine); });
    await until(() => box()?.value === 'call the plu', 'the title back in its own library');

    await press(box()!, 'Escape');
    expect(readNewTaskDraft()).toBe('');
  });

  it('a half-typed rename is saved after a reload', async () => {
    await mount(createElement(RightPanel));
    const ctx = (await getWriteContext())!;
    const { task } = await createTaskLocal(ctx, { title: 'Old name' });
    const id = task.id as string;
    await act(async () => { useUIStore.getState().selectParentTask(id); });
    await type(await until(() => document.querySelector<HTMLInputElement>('input.dp-title'), 'the title'), 'New na');
    // A reload runs nothing more: what is stored now is all the next start has.
    const stored = localStorage.getItem(`tallyx-title-draft:${id}`)!;
    expect((await tasks()).find((t) => t.id === id)?.title).toBe('Old name');
    // Leaving the page in a test saves the title; put both back to how a reload leaves them.
    await unmount();
    await tick(100);
    useUIStore.setState(initialUi, true);
    await mount();
    await updateTaskLocal((await getWriteContext())!, id, { title: 'Old name' });
    localStorage.setItem(`tallyx-title-draft:${id}`, stored);
    await unmount();
    await mount(createElement(Recover));
    for (let i = 0; i < 80 && readNoteDraft(id, 'title'); i++) await tick();
    expect((await tasks()).find((t) => t.id === id)?.title).toBe('New na');
    expect(readNoteDraft(id, 'title')).toBeNull();
  });

  it('the settings gear opens a page the static build has', async () => {
    await mount(createElement(LeftSidebar));
    const gear = await until(() => document.querySelector('a[aria-label="Settings"]'), 'the gear');
    expect(gear.getAttribute('href')).toBe('/settings/storage');
  });

  it('an archived task is found in the Archived view and can be restored', async () => {
    await mount(createElement(LeftSidebar), createElement(CenterPanel));
    const ctx = (await getWriteContext())!;
    const { task } = await createTaskLocal(ctx, { title: 'Shelved thing' });
    await updateTaskLocal(ctx, task.id as string, { isArchived: true });

    await click(await until(() => buttonStarting('Archived'), 'the Archived view'));
    await click(await until(() => button('Restore Shelved thing'), 'the restore button'));

    await until(() => host.textContent?.includes('No archived tasks'), 'the empty Archived view');
    expect((await tasks()).find((t) => t.id === task.id)?.isArchived).toBe(false);
  });

  it('one click on "add subtask" gives a focused input; typing spaces does not complete the parent', async () => {
    await mount(createElement(CenterPanel), createElement(RightPanel));
    const ctx = (await getWriteContext())!;
    const { task } = await createTaskLocal(ctx, { title: 'Parent' });
    await act(async () => { useUIStore.getState().selectParentTask(task.id as string); });

    const add = await until(() => buttonStarting('add subtask'), 'the add subtask button');
    add.focus();
    // Space on the focused button belongs to the button, not to "complete the selected task".
    await press(add, ' ');
    await tick(100);
    expect((await tasks()).find((t) => t.id === task.id)?.isCompleted).toBe(false);

    await click(add);
    const input = document.activeElement as HTMLInputElement;
    expect(input.getAttribute('placeholder')).toBe('Subtask title');
    await press(input, ' ');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'first step');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(input, 'Enter');
    await tick(100);

    const rows = await tasks();
    expect(rows.filter((t) => t.parentTaskId === task.id).map((t) => t.title)).toEqual(['first step']);
    expect(rows.find((t) => t.id === task.id)?.isCompleted).toBe(false);
    // Still typing into the subtask box, ready for the next one.
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('');
  });

  it('offers the spreadsheet export but no server backup file, and suggests no personal folder', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    await mount(createElement(BackupSettings));
    await until(() => host.textContent?.includes('Pick a folder'), 'the folder hint');
    expect(host.textContent).not.toContain('MEGA');
    expect(host.textContent).toContain('Export CSV');
    expect(host.textContent).not.toContain('Server backup file');
    expect(host.textContent).not.toContain('Restore Backup');
  });

  it('offers no Discord settings', async () => {
    await mount(createElement(NotificationSettings));
    await until(() => host.textContent?.includes('Reminders appear'), 'the reminders note');
    expect(host.textContent).not.toContain('Discord');
  });
});
