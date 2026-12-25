import { describe, it, expect, afterEach, vi } from 'vitest';
import { isServerConfigured, isDeviceMode } from '@/lib/localdb/device/mode';

// C2: a server build running TALLYX_AUTH=email-code bakes in no Supabase settings. Without this
// rule the browser started a device library and the signed-in user's tasks never reached the server.
describe('start mode on an email-code server build', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('the email-code hint cookie means a server is configured, so the browser starts in server mode', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
    vi.stubGlobal('document', { cookie: 'a=1; tallyx_auth=email-code' });
    expect(isServerConfigured()).toBe(true);
    expect(isDeviceMode()).toBe(false);
  });

  it('no Supabase settings and no hint cookie still means device mode', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
    vi.stubGlobal('document', { cookie: 'a=1' });
    expect(isServerConfigured()).toBe(false);
  });

  it('Supabase settings alone still mean server mode, as before', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://x.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
    vi.stubGlobal('document', { cookie: '' });
    expect(isServerConfigured()).toBe(true);
  });
});
