/**
 * What's New: version comparison, changelog parsing and the new-build popup
 * decision (src/lib/changelog.ts), plus a check that the changelog.json this
 * repo actually bundles is usable by the app.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  LAST_SEEN_VERSION_KEY,
  checkForNewBuild,
  compareVersions,
  decideWhatsNew,
  formatReleaseDate,
  parseChangelog,
  releasesSince,
  type Release,
} from '@/lib/changelog';

function release(version: string, features: string[] = [], fixes: string[] = []): Release {
  return { version, date: '2026-11-02', features, fixes };
}

const RELEASES: Release[] = [
  release('0.4.0', ['Four']),
  release('0.3.0', ['Three'], ['Three fix']),
  release('0.2.0', ['Two']),
  release('0.1.0', ['One']),
];

/** Minimal in-memory localStorage stand-in. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

describe('compareVersions', () => {
  it('orders by major, then minor, then patch, numerically', () => {
    expect(compareVersions('0.2.0', '0.10.0')).toBe(-1);
    expect(compareVersions('1.0.0', '0.99.99')).toBe(1);
    expect(compareVersions('1.2.10', '1.2.9')).toBe(1);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });

  it('accepts a leading v and ignores build metadata', () => {
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.2.3+build.7', '1.2.3')).toBe(0);
  });

  it('ranks a release above its own pre-releases', () => {
    expect(compareVersions('1.0.0', '1.0.0-beta.2')).toBe(1);
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBe(-1);
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1);
  });

  it('returns null for anything that is not a version', () => {
    expect(compareVersions('', '1.0.0')).toBeNull();
    expect(compareVersions('1.0', '1.0.0')).toBeNull();
    expect(compareVersions('1.0.0', 'latest')).toBeNull();
  });
});

describe('parseChangelog', () => {
  it('keeps valid releases, newest first', () => {
    const parsed = parseChangelog({
      releases: [
        { version: '0.2.0', date: '2026-11-02', features: ['B'], fixes: [] },
        { version: '0.10.0', date: '2026-12-01', features: [], fixes: ['C'] },
        { version: '0.1.0', date: '2026-10-01', features: ['A'], fixes: [] },
      ],
    });
    expect(parsed.map((r) => r.version)).toEqual(['0.10.0', '0.2.0', '0.1.0']);
    expect(parsed[0]).toEqual({ version: '0.10.0', date: '2026-12-01', features: [], fixes: ['C'] });
  });

  it('drops releases with no usable version and skips non-string or blank items', () => {
    const parsed = parseChangelog({
      releases: [
        { version: 'next', features: ['x'] },
        null,
        'nope',
        { version: '1.0.0', features: ['  Real  ', 42, '', null], fixes: 'not a list' },
      ],
    });
    expect(parsed).toEqual([{ version: '1.0.0', date: '', features: ['Real'], fixes: [] }]);
  });

  it('turns a missing or malformed changelog into an empty list', () => {
    expect(parseChangelog(undefined)).toEqual([]);
    expect(parseChangelog(null)).toEqual([]);
    expect(parseChangelog('{"releases": []}')).toEqual([]);
    expect(parseChangelog({})).toEqual([]);
    expect(parseChangelog({ releases: 'x' })).toEqual([]);
  });
});

describe('releasesSince', () => {
  it('returns releases after last-seen up to and including the running version', () => {
    expect(releasesSince(RELEASES, '0.1.0', '0.3.0').map((r) => r.version)).toEqual(['0.3.0', '0.2.0']);
  });
});

describe('decideWhatsNew', () => {
  it('first launch (nothing stored): stores the running version, no popup', () => {
    expect(decideWhatsNew({ currentVersion: '0.2.0', lastSeenVersion: null, releases: RELEASES })).toEqual({
      show: [],
      store: '0.2.0',
    });
  });

  it('same version: no popup and nothing to store', () => {
    expect(decideWhatsNew({ currentVersion: '0.2.0', lastSeenVersion: '0.2.0', releases: RELEASES })).toEqual({
      show: [],
      store: null,
    });
  });

  it('one release newer: shows just that release', () => {
    const d = decideWhatsNew({ currentVersion: '0.2.0', lastSeenVersion: '0.1.0', releases: RELEASES });
    expect(d.show.map((r) => r.version)).toEqual(['0.2.0']);
    expect(d.store).toBe('0.2.0');
  });

  it('several releases skipped: shows every release since last seen, not only the latest', () => {
    const d = decideWhatsNew({ currentVersion: '0.4.0', lastSeenVersion: '0.1.0', releases: RELEASES });
    expect(d.show.map((r) => r.version)).toEqual(['0.4.0', '0.3.0', '0.2.0']);
    expect(d.show[1]).toEqual(release('0.3.0', ['Three'], ['Three fix']));
    expect(d.store).toBe('0.4.0');
  });

  it('new build with no changelog entries: stores the version, no popup', () => {
    const d = decideWhatsNew({ currentVersion: '0.5.0', lastSeenVersion: '0.4.0', releases: RELEASES });
    expect(d).toEqual({ show: [], store: '0.5.0' });
  });

  it('downgrade (rollback): stores the running version, no popup', () => {
    const d = decideWhatsNew({ currentVersion: '0.2.0', lastSeenVersion: '0.4.0', releases: RELEASES });
    expect(d).toEqual({ show: [], store: '0.2.0' });
  });

  it('corrupt stored value is treated as a first launch', () => {
    const d = decideWhatsNew({ currentVersion: '0.3.0', lastSeenVersion: 'garbage', releases: RELEASES });
    expect(d).toEqual({ show: [], store: '0.3.0' });
  });

  it('unknown running version: does nothing', () => {
    expect(decideWhatsNew({ currentVersion: '', lastSeenVersion: '0.1.0', releases: RELEASES })).toEqual({
      show: [],
      store: null,
    });
  });
});

describe('checkForNewBuild', () => {
  it('first launch records the version and shows nothing; the next build shows what changed', () => {
    const storage = memoryStorage();
    expect(checkForNewBuild('0.2.0', RELEASES, storage)).toEqual([]);
    expect(storage.data.get(LAST_SEEN_VERSION_KEY)).toBe('0.2.0');

    // Reloading the same build: still nothing.
    expect(checkForNewBuild('0.2.0', RELEASES, storage)).toEqual([]);

    // Next build: the popup gets 0.4.0 and 0.3.0, and the new version is stored.
    expect(checkForNewBuild('0.4.0', RELEASES, storage).map((r) => r.version)).toEqual(['0.4.0', '0.3.0']);
    expect(storage.data.get(LAST_SEEN_VERSION_KEY)).toBe('0.4.0');
    expect(checkForNewBuild('0.4.0', RELEASES, storage)).toEqual([]);
  });

  it('never throws when storage is unavailable or broken', () => {
    expect(checkForNewBuild('0.2.0', RELEASES, null)).toEqual([]);
    const throwsOnRead = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {},
    };
    expect(checkForNewBuild('0.2.0', RELEASES, throwsOnRead)).toEqual([]);
    const throwsOnWrite = {
      getItem: () => '0.1.0',
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    // Cannot remember it was shown, so it stays quiet instead of repeating every load.
    expect(checkForNewBuild('0.2.0', RELEASES, throwsOnWrite)).toEqual([]);
  });
});

describe('formatReleaseDate', () => {
  it('formats YYYY-MM-DD without shifting the day across time zones', () => {
    expect(formatReleaseDate('2026-11-02')).toBe('Nov 2, 2026');
    expect(formatReleaseDate('2027-01-31')).toBe('Jan 31, 2027');
  });

  it('returns anything else unchanged', () => {
    expect(formatReleaseDate('')).toBe('');
    expect(formatReleaseDate('soon')).toBe('soon');
    expect(formatReleaseDate('2026-13-01')).toBe('2026-13-01');
  });
});

describe('bundled changelog.json', () => {
  const root = process.cwd();
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'changelog.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };

  it('parses into at least one release with every raw release kept', () => {
    const parsed = parseChangelog(raw);
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed.length).toBe(raw.releases.length);
    for (const r of parsed) expect(r.features.length + r.fixes.length).toBeGreaterThan(0);
  });

  it('has no release newer than the version the build reports', () => {
    // A release above package.json's version would never appear in the popup.
    for (const r of parseChangelog(raw)) {
      expect(compareVersions(r.version, pkg.version)).not.toBe(1);
    }
  });
});
