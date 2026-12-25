import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_RELAY_URL, offeredModes, readConfig } from '@/lib/config/tallyxConfig';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Run the real staging script over a stand-in static build. */
function stage(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'tallyx-stage-'));
  made.push(root);
  mkdirSync(path.join(root, 'desktop/scripts'), { recursive: true });
  mkdirSync(path.join(root, 'out'));
  copyFileSync(path.resolve('desktop/scripts/stage-web.mjs'), path.join(root, 'desktop/scripts/stage-web.mjs'));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, 'out', name), text);
  execFileSync(process.execPath, [path.join(root, 'desktop/scripts/stage-web.mjs'), '--no-build']);
  return path.join(root, 'desktop/www');
}

/** What the desktop app's loader serves: a missing file is index.html, typed by the requested name. */
const appFetch = (www: string): typeof fetch => async (url) => {
  const read = (name: string) => { try { return readFileSync(path.join(www, name), 'utf8'); } catch { return null; } };
  const body = read(String(url).replace(/^\//, '')) ?? read('index.html')!;
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
};

const page = '<html><head></head><body></body></html>';

describe('the files staged for the Mac app', () => {
  it('offer sync through the shared relay when the build has no config file', async () => {
    const { config, known } = await readConfig('', appFetch(stage({ 'index.html': page })), DEFAULT_RELAY_URL);
    expect(known).toBe(true);
    expect(config.relay).toEqual({ url: 'https://relay.tallyx.io', builtIn: true });
    expect(offeredModes(config)).toContain('relay');
  });

  it('let the app reach an iPhone on the same network over plain http', () => {
    const html = readFileSync(path.join(stage({ 'index.html': page }), 'index.html'), 'utf8');
    const connect = /connect-src ([^;"]+)/.exec(html)![1].split(' ');
    expect(connect).toContain('http:');
  });

  // Report a problem seals with libsodium, which is WebAssembly; without this the app cannot compile it.
  it('let the app compile WebAssembly without allowing eval', () => {
    const html = readFileSync(path.join(stage({ 'index.html': page }), 'index.html'), 'utf8');
    const script = /script-src ([^;"]+)/.exec(html)![1].split(' ');
    expect(script).toContain("'wasm-unsafe-eval'");
    expect(script).not.toContain("'unsafe-eval'");
  });

  it('keep the config file the build already has', async () => {
    const www = stage({ 'index.html': page, 'tallyx-config.json': '{"relay": false}' });
    const { config } = await readConfig('', appFetch(www), DEFAULT_RELAY_URL);
    expect(offeredModes(config)).toEqual(['device']);
  });
});
