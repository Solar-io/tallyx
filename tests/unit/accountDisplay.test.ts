import { describe, it, expect } from 'vitest';
import { accountDisplay, userDisplay, type AccountState } from '@/hooks/useCurrentUser';

const device = (libraryName?: string): AccountState =>
  ({ status: 'app', user: null, accountId: 'lib-1', offline: false, mode: 'device', libraryName });

describe('accountDisplay', () => {
  it('device mode shows the library, not a signed-in user', () => {
    expect(accountDisplay(device('My tasks'))).toEqual({ name: 'My tasks', subtitle: 'On this device', initials: 'MY' });
  });
  it('falls back to the default library name and takes a status override', () => {
    expect(accountDisplay(device(), 'Synced between devices')).toEqual({ name: 'My tasks', subtitle: 'Synced between devices', initials: 'MY' });
  });
  it('userDisplay(null) no longer invents the initials SG', () => {
    expect(userDisplay(null).initials).not.toBe('SG');
  });
  it('server mode still shows the user', () => {
    const user = { email: 'ann@example.com', user_metadata: { full_name: 'Ann Lee' } } as never;
    expect(accountDisplay({ status: 'app', user, accountId: 'u', offline: false, mode: 'server' }))
      .toEqual({ name: 'Ann Lee', subtitle: 'ann@example.com', initials: 'AL' });
  });
});
