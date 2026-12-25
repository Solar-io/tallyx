/**
 * @vitest-environment jsdom
 *
 * Over the no-account static app (real components, real device library): a typed note survives
 * Escape and a reload, the phone menu is readable, and a long list can be read to its end.
 */
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_TALLYX_TARGET = 'static';
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/' }));

import { AuthGate } from '@/components/session/AuthGate';
import { LocalSyncProvider } from '@/components/providers/LocalSyncProvider';
import { AppShell } from '@/components/layout/AppShell';
import { ConfigProvider } from '@/lib/config/ConfigProvider';
import { setActiveEngine, readLocal, getActiveEngine } from '@/lib/localdb/engine';
import { createTaskLocal, getWriteContext, updateTaskLocal } from '@/lib/localdb/writes';
import { extractPlainText, buildLexicalStateFromText } from '@/lib/notes';
import { useUIStore } from '@/stores/uiStore';

let root: Root | null = null;
let host: HTMLDivElement;
let stored: Map<string, string>;
let phone = false;
const initialUi = useUIStore.getState();

const tick = (ms = 25) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until<T>(read: () => T | null | undefined | false | Promise<T | null | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const v = await read();
    if (v) return v;
    await tick();
  }
  throw new Error(`timed out waiting for ${what}`);
}
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });

async function mount(...extra: ReactNode[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(ConfigProvider, null, createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(LocalSyncProvider),
      createElement(AuthGate, null, createElement('div', { id: 'app' }, createElement(AppShell), ...extra)))));
  });
  await until(() => host.querySelector('#app'), 'the app');
}
async function unmount() {
  await act(async () => { root?.unmount(); });
  root = null;
  host.remove();
  setActiveEngine(null);
}

beforeEach(() => {
  stored = new Map();
  phone = false;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v); },
    removeItem: (k: string) => { stored.delete(k); }, clear: () => stored.clear(),
    key: (i: number) => [...stored.keys()][i] ?? null,
    get length() { return stored.size; },
  } as Storage);
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: phone && q === '(max-width: 767px)', addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('there is no server'))));
  useUIStore.setState(initialUi, true);
});
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

const noteOf = async (id: string) => extractPlainText((await readLocal())!.tasks.find((t) => t.id === id)!.notes);

/** A new task, open in the details panel with `text` typed into its note and nothing clicked since. */
async function typeNote(text: string): Promise<string> {
  const ctx = (await getWriteContext())!;
  const id = ((await createTaskLocal(ctx, { title: 'Pack' })).task as { id: string }).id;
  await act(async () => { useUIStore.getState().selectParentTask(id); });
  await click(await until(() => host.querySelector('.dp-notes'), 'the note'));
  const box = await until(() => host.querySelector<HTMLTextAreaElement>('.dp-notes-textarea'), 'the note box');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return id;
}

describe('a renamed task', () => {
  it('keeps its new title when Escape closes the panel without a blur', async () => {
    await mount();
    const id = await typeNote('x');
    const input = document.querySelector<HTMLInputElement>('input.dp-title')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'renamed');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { useUIStore.getState().clearEditContext(); });
    await until(async () => (await readLocal())!.tasks.find((t) => t.id === id)!.title === 'renamed', 'the new title');
  });
});

describe('a typed note', () => {
  it('is saved when Escape closes the panel without a blur', async () => {
    await mount();
    const id = await typeNote('passport\ncharger');
    // What a real Escape does: the panel is gone before anything can blur the box.
    await act(async () => { useUIStore.getState().clearEditContext(); });
    await until(async () => (await noteOf(id)) === 'passport\ncharger', 'the saved note');
  });

  it.each([
    ['', 'call Anna'],
    ['edited on the laptop', 'edited on the laptop\n\ncall Anna'],
  ])('is saved after a reload (note meanwhile %j)', async (meanwhile, expected) => {
    await mount();
    const id = await typeNote('call Anna');
    const atReload = new Map(stored); // a reload runs no cleanup: this is all the page leaves behind
    await act(async () => { useUIStore.getState().clearEditContext(); });
    await until(async () => (await noteOf(id)) === 'call Anna', 'the note');
    // Put the library back to what a page that never got to save would have left.
    await updateTaskLocal((await getWriteContext())!, id, { notes: meanwhile ? buildLexicalStateFromText(meanwhile) : null });
    await unmount();
    stored.clear();
    for (const [k, v] of atReload) stored.set(k, v);
    useUIStore.setState(initialUi, true);

    await mount();
    await until(async () => (await noteOf(id)) === expected, 'the recovered note');
    await until(() => ![...stored.keys()].some((k) => k.includes(id)), 'the draft to be dropped');
  });
});

/** WCAG contrast of `fg` at `alpha` over `bg`, both "#rrggbb". */
function contrast(fg: string, bg: string, alpha: number): number {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lum = (c: number[]) => {
    const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const under = rgb(bg);
  const over = rgb(fg).map((v, i) => alpha * v + (1 - alpha) * under[i]);
  const [hi, lo] = [lum(over), lum(under)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

describe('a note or title open while the other device\'s text arrives', () => {
  /** What a sync does under an open editor: the row changes and the lists are told. */
  const arrive = async (id: string, data: Record<string, unknown>) => {
    await act(async () => { await updateTaskLocal((await getWriteContext())!, id, data); });
    await tick(100);
  };
  let before = new Set<string>();
  beforeEach(async () => { await mount(); before = new Set((await readLocal())!.tasks.map((t) => t.id)); });
  const listing = async () => (await readLocal())!.tasks
    .filter((t) => !before.has(t.id)).map((t) => `${t.title} | ${extractPlainText(t.notes)}`).sort();
  const blur = (el: Element) => act(async () => { el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

  it('keeps both notes when the typed one is saved', async () => {
    const id = await typeNote('typed here');
    await arrive(id, { notes: buildLexicalStateFromText('from the phone') });
    await blur(host.querySelector('.dp-notes-textarea')!);
    await tick(300);
    expect(await listing()).toEqual(['Pack (conflict copy) | from the phone', 'Pack | typed here']);
  });

  it('keeps both titles when the typed one is saved', async () => {
    const id = await typeNote('');
    const input = document.querySelector<HTMLInputElement>('input.dp-title')!;
    await type(input, 'Pack bags');
    await arrive(id, { title: 'Pack the car' });
    expect(input.value).toBe('Pack bags');
    await blur(input);
    await tick(300);
    expect(await listing()).toEqual(['Pack bags | ', 'Pack the car (conflict copy) | ']);
  });

  it('takes the arrived text, with no copy, when nothing was typed; and copies nothing on later saves', async () => {
    const id = await typeNote('');
    await arrive(id, { notes: buildLexicalStateFromText('from the phone') });
    const box = host.querySelector<HTMLTextAreaElement>('.dp-notes-textarea')!;
    expect(box.value).toBe('from the phone');
    await type(box, 'from the phone, and here');
    await blur(box);
    await until(async () => (await noteOf(id)) === 'from the phone, and here', 'the note');
    await click(await until(() => host.querySelector('.dp-notes'), 'the note'));
    const again = await until(() => host.querySelector<HTMLTextAreaElement>('.dp-notes-textarea'), 'the box');
    await type(again, 'once more');
    await blur(again);
    await until(async () => (await noteOf(id)) === 'once more', 'the note');
    expect(await listing()).toEqual(['Pack | once more']);
  });
});

describe('the phone menu in light mode', () => {
  it('draws every label and the gear at 4.5:1 or better', async () => {
    const light = readFileSync('src/app/globals.css', 'utf8').match(/:root \{([\s\S]*?)\n\}/)![1];
    const token = (name: string) => light.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))![1];
    phone = true;
    useUIStore.setState({ mobileActivePanel: 'left' });
    await mount();
    const gear = await until(() => host.querySelector('a[aria-label="Settings"] button'), 'the gear');
    const menu = gear.closest('.flex.flex-col.h-full')!;
    const texts = [...menu.querySelectorAll('*')].filter((el) =>
      [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()));
    expect(texts.map((el) => el.textContent)).toEqual(expect.arrayContaining(['tallyx', 'VIEWS', 'All tasks', 'LISTS']));

    for (const el of [...texts, gear]) {
      // The selected row is white on its own wash and the initials sit on the accent colour.
      if (el.closest('.sidebar-active, .text-white, .sr-only')) continue;
      let faded: Element | null = el;
      while (faded && !/(^|\s)text-sidebar-foreground(\/\d+)?(\s|$)/.test(faded.getAttribute('class') ?? '')) faded = faded.parentElement;
      const alpha = Number(faded?.getAttribute('class')!.match(/(?:^|\s)text-sidebar-foreground\/(\d+)/)?.[1] ?? 100) / 100;
      const ground = el.closest('.bg-sidebar') ? token('sidebar') : token('background');
      expect(contrast(token('sidebar-foreground'), ground, alpha), el.textContent || 'gear').toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('a list longer than one page', () => {
  it('says how many are not shown and loads them', async () => {
    await mount();
    const ctx = (await getWriteContext())!;
    const first = ((await createTaskLocal(ctx, { title: 'Item 0001' })).task as { id: string }).id;
    const db = getActiveEngine()!.store.db;
    const row = await db.table('tasks').get(first);
    await db.table('tasks').where('id').notEqual(first).delete(); // the sample tasks
    await db.table('tasks').bulkAdd(Array.from({ length: 999 }, (_, i) => ({
      ...row, id: `bulk-${i}`, title: `Item ${String(i + 2).padStart(4, '0')}`, sortOrder: row.sortOrder + i + 1,
    })));
    await unmount();
    await mount();

    await until(() => host.textContent!.includes('Item 0500'), 'the first page');
    expect(host.textContent).not.toContain('Item 0501');
    expect(host.textContent).toContain('500 more tasks not shown.');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Show 500 more')!);
    await until(() => host.textContent!.includes('Item 1000'), 'the last task');
    expect(host.textContent).not.toContain('not shown');
  }, 120_000);
});
