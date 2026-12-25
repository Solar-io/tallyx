#!/usr/bin/env node
// Writes the licence texts the apps carry (Settings, About). Run it after any dependency change:
//   npm ci && node scripts/gen-licences.mjs
// Needs node_modules, cargo (the Mac app's crates) and git with network access (Swift packages).
// A dependency that ships no licence file needs one in scripts/licence-texts/ (see textsFor).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => path.join(ROOT, ...p);
const read = (file) => readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const WEB_OUT = at('public/third-party-licences.txt');
const IOS_OUT = at('tallyx-ios/TallyxApp/Resources/ThirdPartyLicences.txt');
const CARGO_LOCK = at('desktop/src-tauri/Cargo.lock');
const RESOLVED = at('tallyx-ios/Tallyx.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved');
const LICENCE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense)/i;

const missing = [];

/** The licence files of an installed package, else the kept copy `<kind>-<name>.txt`. */
function textsFor(kind, name, dir) {
  const own = dir && existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => LICENCE_FILE.test(f) && !/\.(js|ts|json|rs)$/i.test(f) && statSync(path.join(dir, f)).isFile())
        .sort()
        .map((f) => read(path.join(dir, f)))
    : [];
  // A NOTICE alone is not a licence.
  if (own.some((t) => /permission|licen[cs]e|public domain|copyright/i.test(t) && t.length > 400)) return own.join('\n\n');
  const kept = at('scripts/licence-texts', `${kind}-${name.replace('/', '__')}.txt`);
  if (existsSync(kept)) return [read(kept), ...own].join('\n\n');
  missing.push(`${kind} ${name} (${dir})`);
  return '';
}

function npmEntries() {
  const lock = JSON.parse(readFileSync(at('package-lock.json'), 'utf8'));
  const found = new Map();
  for (const [key, p] of Object.entries(lock.packages)) {
    if (!key.includes('node_modules/')) continue;
    const name = p.name ?? key.slice(key.lastIndexOf('node_modules/') + 13);
    // tailwindcss is a build tool whose base stylesheet ends up in the app.
    if (p.dev && name !== 'tailwindcss') continue;
    // Native binaries of build tools and Next's optional image library (sharp): none is in an app.
    if (p.os || p.cpu || p.optional) continue;
    const id = `npm: ${name} ${p.version}`;
    if (found.has(id)) continue;
    if (!existsSync(at(key))) throw new Error(`${key} is not installed: run npm ci`);
    found.set(id, { id: `${id} (${p.license ?? 'see text'})`, text: textsFor('npm', name, at(key)) });
  }
  return [...found.values()];
}

function crateEntries() {
  const manifest = ['--manifest-path', at('desktop/src-tauri/Cargo.toml'), '--locked'];
  const cargo = (args) => execFileSync('cargo', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  const meta = JSON.parse(cargo(['metadata', '--format-version', '1', ...manifest]));
  const used = new Set();
  for (const target of ['aarch64-apple-darwin', 'x86_64-apple-darwin']) {
    const tree = cargo(['tree', ...manifest, '--target', target, '-e', 'normal,build', '--prefix', 'none', '--format', '{p}']);
    for (const line of tree.split('\n')) {
      const m = line.match(/^(\S+) v(\S+)/);
      if (m) used.add(`${m[1]} ${m[2]}`);
    }
  }
  return meta.packages
    .filter((p) => p.source && used.has(`${p.name} ${p.version}`))
    .map((p) => {
      // MPL-2.0 asks for the source's whereabouts.
      const source = /MPL/.test(p.license) ? `, source: https://crates.io/crates/${p.name}/${p.version}` : '';
      return {
        id: `crate: ${p.name} ${p.version} (${p.license}${source})`,
        text: textsFor('crate', p.name, path.dirname(p.manifest_path)),
      };
    });
}

function swiftEntries() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'licences-'));
  try {
    return JSON.parse(readFileSync(RESOLVED, 'utf8')).pins.map((pin) => {
      const dir = path.join(tmp, pin.identity);
      mkdirSync(dir);
      const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
      git('init', '-q');
      git('fetch', '-q', '--depth', '1', pin.location, pin.state.revision);
      git('checkout', '-q', 'FETCH_HEAD');
      return { id: `swift: ${pin.identity} ${pin.state.version} (${pin.location})`, text: textsFor('swift', pin.identity, dir) };
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Work that no package manager lists (THIRD_PARTY_NOTICES.md, first table). */
function ownEntries() {
  const kept = (name) => read(at('scripts/licence-texts', name));
  const ofl = read(at('THIRD_PARTY_NOTICES.md')).match(/SIL Open Font License, Version 1\.1\n\n```\n([\s\S]*?)\n```/)[1];
  const font = (name, copyright) => ({ id: `font: ${name} (SIL OFL 1.1)`, text: `${copyright}\n\n${ofl}` });
  return {
    both: [
      { id: 'included: devsync (Apache-2.0)', text: `Copyright solar.io\n\n${read(at('src/vendor/devsync/LICENSE'))}` },
      { id: 'included: Report package (GPL-3.0-or-later)', text: `Copyright solar.io\n\n${kept('gpl-3.0.txt')}` },
    ],
    web: [
      { id: 'included: jsQR 1.4.0 (Apache-2.0)', text: `Copyright the jsQR authors\n\n${read(at('src/vendor/devsync/LICENSE.jsqr'))}` },
      font('IBM Plex Sans and IBM Plex Mono', 'Copyright 2017 IBM Corp. with Reserved Font Name "Plex" (https://github.com/IBM/plex)'),
    ],
    ios: [
      { id: 'included: TweetNaCl 20140427 and BLAKE2b reference code (public domain, CC0)', text: kept('csealedbox.txt') },
      font('Hanken Grotesk', 'Copyright 2021 The Hanken Grotesk Project Authors (https://github.com/marcologous/hanken-grotesk)'),
      font('JetBrains Mono', 'Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)'),
      font('Space Grotesk', 'Copyright 2020 The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk)'),
    ],
  };
}

/** One block per distinct text: a `====` line, the names it covers, a `----` line, the text. */
function write(file, head, entries) {
  const byText = new Map();
  for (const e of entries.sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    byText.set(e.text, [...(byText.get(e.text) ?? []), e.id]);
  }
  const blocks = [...byText].map(([text, ids]) => `${ids.join('\n')}\n${'-'.repeat(72)}\n${text}`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${[head, ...blocks].join(`\n\n${'='.repeat(72)}\n`)}\n`);
  console.log(`${path.relative(ROOT, file)}: ${entries.length} components, ${blocks.length} texts`);
}

const own = ownEntries();
const web = [...npmEntries(), ...crateEntries(), ...own.both, ...own.web];
const ios = [...swiftEntries(), ...own.both, ...own.ios];
if (missing.length) {
  console.error(`No licence text for:\n  ${missing.join('\n  ')}\nAdd each to scripts/licence-texts/.`);
  process.exit(1);
}
const intro = 'Third-party software in Tallyx, under its own licences.\nGenerated by scripts/gen-licences.mjs. Do not edit.';
write(WEB_OUT, `${intro}\nCargo.lock sha256: ${sha256(CARGO_LOCK)}`, web);
write(IOS_OUT, intro, ios);
