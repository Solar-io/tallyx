import { describe, it, expect, vi } from 'vitest';
import {
  EMPTY_CONFIG, parseConfig, offeredModes, isServerConfigured, loadConfig,
} from '@/lib/config/tallyxConfig';
import { withBasePath } from '@/lib/config/target';

describe('parseConfig', () => {
  it('falls back to the empty device-only config for anything that is not a JSON object', () => {
    for (const bad of [null, undefined, 'x', 42, true, [], ['relay']]) {
      expect(parseConfig(bad)).toEqual(EMPTY_CONFIG);
    }
    expect(offeredModes(parseConfig('nope'))).toEqual(['device']);
  });

  it('drops invalid fields but never invents a network path', () => {
    const c = parseConfig({
      relay: { url: 'ftp://relay.example/x' },
      lan: { enabled: 'yes' },
      gate: 'sms',
      server: { url: 'not a url', auth: 'supabase' },
      backupFolderHint: 7,
    });
    expect(c).toEqual({ gate: 'none' });
    expect(offeredModes(c)).toEqual(['device']);
  });

  it('rejects relay urls that are not http(s) and non-object sections', () => {
    expect(parseConfig({ relay: { url: 'javascript:alert(1)' } }).relay).toBeUndefined();
    expect(parseConfig({ relay: 'https://r.example' }).relay).toBeUndefined();
    expect(parseConfig({ relay: { url: 5 } }).relay).toBeUndefined();
  });

  it('drops unknown modes and de-duplicates', () => {
    expect(parseConfig({ modes: ['device', 'carrier-pigeon', 'relay', 'relay', 7] }).modes).toEqual(['device', 'relay']);
  });

  it('accepts a full valid file', () => {
    const c = parseConfig({
      modes: ['device', 'lan', 'relay', 'server'],
      relay: { url: 'https://relay.example/relay' },
      lan: { enabled: true },
      gate: 'email-code',
      server: { url: 'https://tasks.example', auth: 'supabase', supabase: { url: 'https://p.example', anonKey: ' k ' } },
      backupFolderHint: ' Documents/Tallyx ',
    });
    expect(c.relay).toEqual({ url: 'https://relay.example/relay' });
    expect(c.lan).toEqual({ enabled: true });
    expect(c.gate).toBe('email-code');
    expect(c.server?.supabase).toEqual({ url: 'https://p.example/', anonKey: 'k' });
    expect(c.backupFolderHint).toBe('Documents/Tallyx');
    expect(offeredModes(c)).toEqual(['device', 'lan', 'relay', 'server']);
  });

  it('requires a valid auth kind for the server section', () => {
    expect(parseConfig({ server: { url: 'https://t.example', auth: 'magic' } }).server).toBeUndefined();
    expect(parseConfig({ server: { url: 'https://t.example', auth: 'email-code' } }).server).toEqual({ url: 'https://t.example/', auth: 'email-code' });
  });
});

describe('offeredModes', () => {
  it('empty config offers only this device', () => {
    expect(offeredModes(EMPTY_CONFIG)).toEqual(['device']);
  });

  it('a relay url adds the relay option; lan and server likewise', () => {
    expect(offeredModes(parseConfig({ relay: { url: 'https://r.example' } }))).toEqual(['device', 'relay']);
    expect(offeredModes(parseConfig({ lan: { enabled: true } }))).toEqual(['device', 'lan']);
    expect(offeredModes(parseConfig({ lan: { enabled: false } }))).toEqual(['device']);
    expect(offeredModes(parseConfig({ server: { url: 'https://t.example', auth: 'supabase' } }))).toEqual(['device', 'server']);
  });

  it('a modes allow-list hides a mode, and cannot offer one with no settings', () => {
    const relay = { relay: { url: 'https://r.example' } };
    expect(offeredModes(parseConfig({ ...relay, modes: ['device'] }))).toEqual(['device']);
    expect(offeredModes(parseConfig({ modes: ['relay', 'lan', 'server'] }))).toEqual(['device']);
  });

  it('this device is offered even when the allow-list omits it', () => {
    expect(offeredModes(parseConfig({ relay: { url: 'https://r.example' }, modes: ['relay'] }))).toEqual(['device', 'relay']);
  });
});

describe('isServerConfigured', () => {
  it('is true only with a valid server section', () => {
    expect(isServerConfigured(EMPTY_CONFIG)).toBe(false);
    expect(isServerConfigured(parseConfig({ server: { url: 'nope', auth: 'supabase' } }))).toBe(false);
    expect(isServerConfigured(parseConfig({ server: { url: 'https://t.example', auth: 'supabase' } }))).toBe(true);
  });
});

describe('loadConfig', () => {
  const json = (body: unknown, ok = true) =>
    ({ ok, json: async () => body }) as unknown as Response;

  it('fetches <basePath>/tallyx-config.json same-origin with no-store', async () => {
    const fetchImpl = vi.fn(async () => json({ relay: { url: 'https://r.example' } }));
    const c = await loadConfig('/tallyx', fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith('/tallyx/tallyx-config.json', { cache: 'no-store', credentials: 'same-origin' });
    expect(c.relay?.url).toBe('https://r.example/');
  });

  it('a 404, a network error and invalid JSON all give the empty config', async () => {
    const notFound = vi.fn(async () => json({ relay: { url: 'https://r.example' } }, false));
    expect(await loadConfig('', notFound as unknown as typeof fetch)).toEqual(EMPTY_CONFIG);
    const down = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    expect(await loadConfig('', down as unknown as typeof fetch)).toEqual(EMPTY_CONFIG);
    const badJson = vi.fn(async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response);
    expect(await loadConfig('', badJson as unknown as typeof fetch)).toEqual(EMPTY_CONFIG);
  });
});

describe('withBasePath', () => {
  it('prefixes absolute app paths only', () => {
    expect(withBasePath('/icon.svg', '/tallyx')).toBe('/tallyx/icon.svg');
    expect(withBasePath('/icon.svg', '')).toBe('/icon.svg');
    expect(withBasePath('https://x.example/a', '/tallyx')).toBe('https://x.example/a');
  });
});
