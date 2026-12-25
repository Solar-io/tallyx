#!/usr/bin/env node
// Stage the static build (out/) into desktop/www, the files the desktop app embeds.
//   node desktop/scripts/stage-web.mjs          builds out/ first (npm run build:static)
//   node desktop/scripts/stage-web.mjs --no-build
// Differences from a web deploy: no service worker (the files are already local) and a
// Content-Security-Policy <meta> in every page.
//
// The policy is added here and NOT as tauri.conf.json's app.security.csp, so what the app
// enforces is in the files themselves and can be read there.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'out');
const DEST = path.join(ROOT, 'desktop/www');

if (!process.argv.includes('--no-build')) {
  execFileSync('npm', ['run', 'build:static'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, TALLYX_BASE_PATH: '' } });
}
if (!existsSync(path.join(OUT, 'index.html'))) throw new Error('out/index.html is missing: run npm run build:static');

// Task text is untrusted: scripts are the app's own files plus each page's own inline scripts,
// by hash, so an onerror= smuggled into a page is dead.
// connect-src: device sync calls its relay from the page, and a pairing code may name any relay
// (a self-hosted one), which a policy fixed at build time cannot list. So any https address
// is allowed. An iPhone on the same Wi-Fi is a plain-http host at a private address that changes, so any
// http address is allowed too (a policy cannot name private ranges; the app checks the address). What stops task text from using that is
// script-src: no script but the app's own runs. 'wasm-unsafe-eval' lets the app's own code compile
// WebAssembly (libsodium, which seals a problem report); it does not allow eval.
function policy(html) {
  const hashes = new Set([...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`));
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' ${[...hashes].join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' ipc: http://ipc.localhost blob: data: https: http:",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');
}

rmSync(DEST, { recursive: true, force: true });
cpSync(OUT, DEST, { recursive: true });
for (const f of ['sw.js', 'sw.js.map', '_headers']) rmSync(path.join(DEST, f), { force: true });
// The app's file loader answers a missing file with index.html, labelled by the name asked for.
// An absent tallyx-config.json would so read as a broken one, which turns sync off. Ship one that
// sets nothing (the shared relay stays offered); a file already in the build is left alone.
const config = path.join(DEST, 'tallyx-config.json');
if (!existsSync(config)) writeFileSync(config, '{}\n');

let pages = 0;
for (const f of readdirSync(DEST, { recursive: true })) {
  if (!f.endsWith('.html')) continue;
  const file = path.join(DEST, f);
  const html = readFileSync(file, 'utf8');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy(html)}">`;
  const stamped = html.replace(/<head\b[^>]*>/i, (head) => head + meta);
  if (stamped === html) throw new Error(`${f} has no <head> to carry the content policy`);
  writeFileSync(file, stamped);
  pages++;
}
console.log(`stage-web: ${pages} pages in desktop/www`);
