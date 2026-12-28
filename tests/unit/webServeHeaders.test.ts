// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildStaticSecurityHeaders, formatHeadersFile } from '@/lib/securityHeaders';

const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as { port: number };
    s.close(() => done(port));
  });
});

describe('deploy/web-serve.mjs', () => {
  let dir: string;
  let server: ChildProcess;
  let base: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'web-serve-'));
    writeFileSync(join(dir, 'index.html'), '<p>home</p>');
    writeFileSync(join(dir, '404.html'), '<p>missing</p>');
    writeFileSync(join(dir, '_headers'), formatHeadersFile(buildStaticSecurityHeaders('https://relay.example')));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, [resolve('deploy/web-serve.mjs'), dir, String(port)]);
    for (let i = 0; i < 100; i++) {
      try { await fetch(base); return; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
    throw new Error('web-serve did not start');
  });

  afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['/', '/nothing-here'])('sends the headers of _headers with %s', async (path) => {
    const res = await fetch(base + path);
    expect(res.headers.get('content-security-policy')).toContain("connect-src 'self' https://relay.example; frame-ancestors 'none';");
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('origin-when-cross-origin');
    expect(res.headers.get('strict-transport-security')).toBeNull();
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
  });
});
