/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
let account: { status: string; accountId: string | null; user: null; offline: boolean } = { status: 'checking', accountId: null, user: null, offline: false };
vi.mock('@/hooks/useCurrentUser', () => ({ useAccount: () => account }));
import { AuthGate } from '@/components/session/AuthGate';

async function render() {
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => { root.render(createElement(AuthGate, null, createElement('p', null, 'APP'))); });
  return host;
}

beforeEach(() => replace.mockReset());

describe('AuthGate', () => {
  it('shows the app when the account is known (online or offline)', async () => {
    account = { status: 'app', accountId: 'A', user: null, offline: true };
    const host = await render();
    expect(host.textContent).toBe('APP');
    expect(replace).not.toHaveBeenCalled();
  });

  it('holds back the app and the redirect while the session is still being checked', async () => {
    account = { status: 'checking', accountId: null, user: null, offline: false };
    const host = await render();
    expect(host.textContent).not.toContain('APP');
    expect(replace).not.toHaveBeenCalled();
  });

  it('sends a signed-out visitor to sign-in without rendering the app', async () => {
    account = { status: 'login', accountId: null, user: null, offline: false };
    const host = await render();
    expect(host.textContent).not.toContain('APP');
    expect(replace).toHaveBeenCalledWith('/login');
  });
});
