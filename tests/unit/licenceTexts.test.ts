import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (file: string) => readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
const WEB = 'public/third-party-licences.txt';
const IOS = 'tallyx-ios/TallyxApp/Resources/ThirdPartyLicences.txt';
const STALE = 'run: npm ci && node scripts/gen-licences.mjs';

/** Component name ("npm: react 19.0.0") to the length of the licence text it is listed with. */
function texts(file: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const block of read(file).split(`\n${'='.repeat(72)}\n`).slice(1)) {
    const [names, ...rest] = block.split(`\n${'-'.repeat(72)}\n`);
    const length = rest.join('').trim().length;
    for (const line of names.split('\n')) found.set(line.replace(/ \(.*\)$/, ''), length);
  }
  return found;
}

/** The names with no licence text. The shortest real ones (a pointer to CC0, say) pass 150 characters. */
const without = (file: string, names: string[]) => {
  const have = texts(file);
  return names.filter((n) => (have.get(n) ?? 0) < 150);
};

const notices = read('THIRD_PARTY_NOTICES.md');
const lock = JSON.parse(read('package-lock.json')) as {
  packages: Record<string, { name?: string; version: string; dev?: boolean; optional?: boolean; os?: string[]; cpu?: string[] }>;
};
const npm = Object.entries(lock.packages)
  .filter(([key, p]) => key.includes('node_modules/') && !p.dev && !p.optional && !p.os && !p.cpu)
  .map(([key, p]) => `npm: ${p.name ?? key.split('node_modules/').pop()} ${p.version}`);
const crates = [...notices.matchAll(/^\*\*[^*]+\*\* \(\d+\): (.+)$/gm)].flatMap((m) =>
  m[1].split(', ').map((c) => `crate: ${c}`));
const pins = (JSON.parse(read('tallyx-ios/Tallyx.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved')) as {
  pins: { identity: string; state: { version: string } }[];
}).pins.map((p) => `swift: ${p.identity} ${p.state.version}`);

const FONTS = ['font: Hanken Grotesk', 'font: JetBrains Mono', 'font: Space Grotesk'];
const SHARED = ['included: devsync', 'included: Report package'];

describe('third-party licence texts', () => {
  it('lists the dependencies it checks', () => {
    expect(npm.length).toBeGreaterThan(200);
    expect(crates.length).toBe(230);
    expect(pins.length).toBe(7);
  });

  it('has a text for every npm package, Rust crate and included work in the web and Mac apps', () => {
    expect(without(WEB, [...npm, 'npm: tailwindcss ' + lock.packages['node_modules/tailwindcss'].version,
      ...crates, ...SHARED, 'included: jsQR 1.4.0', 'font: IBM Plex Sans and IBM Plex Mono']), STALE).toEqual([]);
  });

  it('has a text for every Swift package, font and included work in the iPhone app', () => {
    expect(without(IOS, [...pins, ...FONTS, ...SHARED,
      'included: TweetNaCl 20140427 and BLAKE2b reference code']), STALE).toEqual([]);
  });

  it('was generated from the current Cargo.lock', () => {
    const hash = createHash('sha256').update(readFileSync(path.resolve(__dirname, '../../desktop/src-tauri/Cargo.lock'))).digest('hex');
    expect(read(WEB), STALE).toContain(`Cargo.lock sha256: ${hash}`);
  });
});
