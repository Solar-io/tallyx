// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import sodium from 'libsodium-wrappers';
import { installErrorTap, recentErrors } from '@/lib/report/errorTap';
import { diagnostics, reportText, sendReport, flushReports } from '@/lib/report/report';
import { reportSettingsFromEnv, type ReportSettings } from '@/lib/report/settings';
import { buildStaticSecurityHeaders } from '@/lib/securityHeaders';
import { Outbox, MemoryOutboxStore } from '@/vendor/reporter/outbox';
import { readStoredZip } from '@/vendor/reporter/zip';

const ENV = {
  TALLYX_REPORT_ENDPOINT: 'https://reports.example.com/v1/reports',
  TALLYX_REPORT_PUBKEY: 'cHVibGljLWtleQ==',
  TALLYX_REPORT_KEY_ID: '3',
  TALLYX_REPORT_HMAC: 'ab'.repeat(32),
};

async function keys() {
  await sodium.ready;
  const pair = sodium.crypto_box_keypair();
  const settings: ReportSettings = {
    endpoint: ENV.TALLYX_REPORT_ENDPOINT,
    publicKey: sodium.to_base64(pair.publicKey, sodium.base64_variants.ORIGINAL),
    keyId: 3,
    signingKey: ENV.TALLYX_REPORT_HMAC,
  };
  /** What the receiving end sees: the files in the sealed zip. */
  const open = (envelope: Uint8Array) => {
    const zip = sodium.crypto_box_seal_open(envelope.slice(5), pair.publicKey, pair.privateKey);
    const dec = new TextDecoder();
    return Object.fromEntries(readStoredZip(zip).map((e) => [e.name, dec.decode(e.data)]));
  };
  return { settings, open };
}

const facts = { version: '1.2.3', platform: 'web; test', recentErrors: [] };
const input = { kind: 'bug' as const, notes: 'it broke', email: '', diagnostics: facts };

describe('report settings', () => {
  it('needs all four, well formed', () => {
    expect(reportSettingsFromEnv(ENV)).toEqual({
      endpoint: 'https://reports.example.com/v1/reports', publicKey: 'cHVibGljLWtleQ==', keyId: 3, signingKey: 'ab'.repeat(32),
    });
    for (const name of Object.keys(ENV)) expect(reportSettingsFromEnv({ ...ENV, [name]: '' })).toBeNull();
    expect(reportSettingsFromEnv({ ...ENV, TALLYX_REPORT_HMAC: 'short' })).toBeNull();
    expect(reportSettingsFromEnv({ ...ENV, TALLYX_REPORT_ENDPOINT: 'reports.example.com' })).toBeNull();
    expect(reportSettingsFromEnv({})).toBeNull();
  });

  it('adds only the report origin to what the static build may call', () => {
    const csp = buildStaticSecurityHeaders('https://reports.example.com').find((h) => h.key === 'Content-Security-Policy')!.value;
    expect(csp).toContain("connect-src 'self' https://reports.example.com;");
  });
});

describe('what a report holds', () => {
  it('seals the notes, version, platform and errors, and no screenshot', async () => {
    const { settings, open } = await keys();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: 'tallyx-7' }), { status: 201 }));
    const out = await sendReport(input, settings, { fetch });
    expect(out).toEqual({ ok: true, message: 'Sent. Your report ID is tallyx-7.' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://reports.example.com/v1/reports');
    expect((init.headers as Record<string, string>)['X-Report-App']).toBe('tallyx');
    const files = open(init.body as Uint8Array);
    expect(Object.keys(files).sort()).toEqual(['context.json', 'notes.md', 'report.json']);
    expect(files['notes.md']).toBe('it broke');
    expect(JSON.parse(files['context.json'])).toEqual(facts);
    expect(JSON.parse(files['report.json'])).toMatchObject({ app: 'tallyx', appVersion: '1.2.3', kind: 'bug', platform: 'web; test' });
  });

  it('queues the sealed report when the server does not answer, and sends it later', async () => {
    const { settings } = await keys();
    const outbox = new Outbox(new MemoryOutboxStore(), () => Date.now() + 0);
    const out = await sendReport(input, settings, { outbox, fetch: vi.fn(async () => { throw new TypeError('offline'); }) });
    expect(out.ok).toBe(true);
    expect(out.message).toContain('saved');
    expect(await outbox.count()).toBe(1);
    const later = new Outbox((outbox as unknown as { store: MemoryOutboxStore }).store, () => Date.now() + 3_600_000);
    await flushReports(settings, { outbox: later, fetch: vi.fn(async () => new Response('{"id":"tallyx-8"}', { status: 201 })) });
    expect(await later.count()).toBe(0);
  });

  it('says the server is limiting reports, not that it could not be reached', async () => {
    const { settings } = await keys();
    const outbox = new Outbox(new MemoryOutboxStore(), () => Date.now());
    const out = await sendReport(input, settings, { outbox, fetch: vi.fn(async () => new Response('{}', { status: 429 })) });
    expect(out).toEqual({ ok: true, message: 'Too many reports right now. Your report is saved and will be sent later.' });
    expect(await outbox.count()).toBe(1);
  });

  it('writes the same facts as copyable text', () => {
    expect(reportText({
      ...input,
      diagnostics: { ...facts, recentErrors: [{ at: '2026-01-02T03:04:05.000Z', source: 'window', name: 'TypeError', location: 'page-0a1b.js:2:30' }] },
    })).toBe(
      'Tallyx problem report\nVersion: 1.2.3\nPlatform: web; test\n\nit broke\n\nRecent errors:\n- 2026-01-02T03:04:05.000Z [window] TypeError at page-0a1b.js:2:30',
    );
    expect(diagnostics([]).recentErrors).toEqual([]);
  });
});

describe('a report when storage never answers', () => {
  it('stops waiting and says to copy the text instead', async () => {
    const { settings } = await keys();
    const outbox = { enqueue: () => new Promise<never>(() => {}) } as unknown as Outbox;
    const fetch = vi.fn(async () => { throw new TypeError('offline'); });
    const out = await sendReport(input, settings, { outbox, fetch, queueWaitMs: 20 });
    expect(out).toEqual({ ok: false, message: 'Could not send it, or save it to send later. Use Copy report text to keep it.' });
  });
});

describe('recent errors carry no free text', () => {
  const TITLE = 'Call-the-oncologist-about-results';
  const TOKEN = ['Bearer', 'planted', 'token', 'value'].join(' ');
  const HOST = 'https://nas.internal.example/api?key=hunter2';
  const EMAIL = 'someone.private@example.org';
  const PLANTED = [TITLE, TOKEN, 'planted token', HOST, 'nas.internal', 'hunter2', EMAIL];
  const ALL = `${TITLE} ${TOKEN} ${HOST} ${EMAIL}`;
  const CHUNK = 'https://app.example.com/_next/static/chunks/page-0a1b.js';

  function fakeWindow() {
    const win = new EventTarget() as unknown as Window & { console: Console };
    Object.assign(win, {
      console: { error: vi.fn() },
      location: new URL('https://app.example.com/'),
      document: { scripts: [{ src: `${CHUNK}` }] },
      performance: { getEntriesByType: () => [] },
    });
    return win;
  }

  function planted(Kind: ErrorConstructor = TypeError as ErrorConstructor) {
    const error = new Kind(ALL);
    error.name = ALL;
    error.stack = [
      `${ALL}: ${ALL}`,
      `    at ${TITLE} (${HOST}:1:1)`,
      `    at x (https://app.example.com/_next/static/chunks/${TITLE}.js:3:4)`,
      `    at ${EMAIL} (${CHUNK}:12:34)`,
    ].join('\n');
    return error;
  }

  const event = (type: string, fields: object) => Object.assign(new Event(type), fields);

  it('uploads nothing planted in a message, name, stack or logged string', async () => {
    const win = fakeWindow();
    const stop = installErrorTap(win);
    win.dispatchEvent(event('error', { error: planted(), message: ALL, filename: HOST, lineno: 1, colno: 1 }));
    win.dispatchEvent(event('error', { error: null, message: ALL, filename: `https://app.example.com/${TITLE}.js`, lineno: 1, colno: 1 }));
    win.dispatchEvent(event('unhandledrejection', { reason: planted() }));
    win.dispatchEvent(event('unhandledrejection', { reason: ALL }));
    win.console.error(ALL, { title: ALL });
    win.console.error(ALL, planted());

    const { settings, open } = await keys();
    const fetch = vi.fn(async () => new Response('{"id":"tallyx-9"}', { status: 201 }));
    await sendReport({ ...input, diagnostics: diagnostics(recentErrors()) }, settings, { fetch });
    stop();

    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const files = open(init.body as Uint8Array);
    const uploaded = JSON.stringify(files);
    for (const secret of PLANTED) expect(uploaded).not.toContain(secret);
    const errors = JSON.parse(files['context.json']).recentErrors;
    expect(errors.map((e: { at: string }) => ({ ...e, at: '' }))).toEqual([
      { at: '', source: 'window', name: 'Error', location: 'page-0a1b.js:12:34' },
      { at: '', source: 'window', name: 'Error' },
      { at: '', source: 'promise', name: 'Error', location: 'page-0a1b.js:12:34' },
      { at: '', source: 'promise', name: 'Error' },
      { at: '', source: 'console', name: 'Error', location: 'page-0a1b.js:12:34' },
    ]);
  });

  it('keeps a known class name and a WebKit-style location, and ignores logged strings', () => {
    const win = fakeWindow();
    const printed = win.console.error;
    const stop = installErrorTap(win);
    const error = new RangeError(ALL);
    error.stack = `render@${CHUNK}:7:8`;
    win.console.error('plain text only');
    expect(recentErrors()).toEqual([]);
    win.console.error(error);
    expect(recentErrors()).toEqual([expect.objectContaining({ source: 'console', name: 'RangeError', location: 'page-0a1b.js:7:8' })]);
    stop();
    expect(win.console.error).toBe(printed);
  });
});
