/**
 * The vendored devsync library is exactly what scripts/vendor-devsync.sh produced: an edited,
 * added or missing file fails the suite (B2_DESIGN section 1).
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it, expect } from 'vitest';

const DIR = join(process.cwd(), 'src/vendor/devsync');

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : [relative(DIR, p)];
});

describe('src/vendor/devsync', () => {
  it('pins a devsync commit and ships its Apache-2.0 licence', () => {
    expect(readFileSync(join(DIR, 'VERSION'), 'utf8').split('\n')[0]).toBe('devsync 4068ac66b96cc4ecb744762fe1b38f2bc2c23c81');
    expect(readFileSync(join(DIR, 'LICENSE'), 'utf8')).toContain('Apache License');
  });

  it('ships exactly the jsQR dist file pinned in the vendor script', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/vendor-devsync.sh'), 'utf8');
    expect(script).toContain('JSQR_SHA256=bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859');
    const shipped = readFileSync(join(DIR, 'jsqr.js'), 'utf8');
    expect(createHash('sha256').update(shipped.slice(shipped.indexOf('\n') + 1)).digest('hex'))
      .toBe('bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859');
  });

  it('every file matches SHA256SUMS and nothing else is in the directory', () => {
    const listed = readFileSync(join(DIR, 'SHA256SUMS'), 'utf8').trim().split('\n').map((l) => {
      const [sum, name] = l.split(/\s{2}/);
      return [sum!, name!] as const;
    });
    expect(listed.length).toBeGreaterThan(10);
    for (const [sum, name] of listed) {
      expect(createHash('sha256').update(readFileSync(join(DIR, name))).digest('hex'), name).toBe(sum);
    }
    expect(files(DIR).filter((f) => f !== 'SHA256SUMS').sort()).toEqual(listed.map(([, n]) => n).sort());
  });
});
