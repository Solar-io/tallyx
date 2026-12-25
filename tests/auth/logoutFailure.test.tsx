/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh, replace: vi.fn() }) }));
// Run the real sign-out straight away (the unsynced-edits dialog is covered elsewhere).
vi.mock('@/components/auth/useGuardedSignOut', () => ({
  useGuardedSignOut: () => ({
    dialog: null,
    request: async (finish: () => Promise<void>) => {
      await finish();
      return true;
    },
  }),
}));
const supabaseSignOut = vi.fn(async () => ({ error: { message: 'boom' } }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { signOut: supabaseSignOut } }) }));

import { LogoutButton } from '@/components/auth/LogoutButton';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  push.mockClear();
  refresh.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.cookie = 'tallyx_auth=; Max-Age=0; Path=/';
  vi.unstubAllGlobals();
});

async function clickSignOut() {
  await act(async () => {
    root.render(createElement(LogoutButton));
  });
  await act(async () => {
    host.querySelector('button')!.click();
  });
}

describe('sign-out when the email-code logout call fails', () => {
  it.each([
    ['a 500', () => vi.fn(async () => new Response('{}', { status: 500 }))],
    [
      'a network error',
      () =>
        vi.fn(async () => {
          throw new TypeError('Failed to fetch');
        }),
    ],
  ])('%s: no navigation, an error is shown, the button works again', async (_name, makeFetch) => {
    document.cookie = 'tallyx_auth=email-code; Path=/';
    const f = makeFetch();
    vi.stubGlobal('fetch', f);
    await clickSignOut();
    expect(f).toHaveBeenCalledWith('/api/auth/email-code/logout', expect.objectContaining({ method: 'POST' }));
    expect(push).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not sign out');
    expect(host.querySelector('button')!.disabled).toBe(false);
  });

  it('a successful email-code logout navigates to /login', async () => {
    document.cookie = 'tallyx_auth=email-code; Path=/';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200 })));
    await clickSignOut();
    expect(push).toHaveBeenCalledWith('/login');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('the Supabase path is unchanged: it navigates even when signOut reports an error', async () => {
    await clickSignOut(); // no hint cookie
    expect(supabaseSignOut).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith('/login');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});
