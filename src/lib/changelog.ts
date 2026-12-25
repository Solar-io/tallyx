/**
 * What's New: version comparison and release selection for the bundled
 * changelog (repo-root changelog.json, written by scripts/release.sh).
 *
 * Pure functions, so they test without a DOM. The bundled data and the
 * running build version live in ./changelogBundle.ts.
 *
 * Nothing here throws on bad input. A missing or malformed changelog, or
 * blocked or corrupt localStorage, must never stop the app from loading.
 */

export interface Release {
  version: string;
  /** YYYY-MM-DD the release was cut, or "" if unknown. */
  date: string;
  features: string[];
  fixes: string[];
}

/** localStorage key holding the build version this browser last saw. */
export const LAST_SEEN_VERSION_KEY = 'tallyx:whats-new:last-seen-version';

interface ParsedVersion {
  core: [number, number, number];
  pre: string[] | null;
}

const VERSION_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseVersion(value: unknown): ParsedVersion | null {
  if (typeof value !== 'string') return null;
  const m = VERSION_RE.exec(value.trim());
  if (!m) return null;
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split('.') : null,
  };
}

export function isValidVersion(value: unknown): value is string {
  return parseVersion(value) !== null;
}

function comparePre(a: string[] | null, b: string[] | null): number {
  // A release outranks its own pre-releases: 1.0.0 > 1.0.0-beta.
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Semver order: -1 if a < b, 0 if equal, 1 if a > b.
 * null when either side is not a version string.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1;
  }
  return comparePre(pa.pre, pb.pre) as -1 | 0 | 1;
}

function cleanItems(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * Validate the bundled changelog. Releases without a usable version are
 * dropped, non-string items are skipped, and the result is newest first.
 * Anything unusable gives an empty list, never an error.
 */
export function parseChangelog(raw: unknown): Release[] {
  if (!raw || typeof raw !== 'object') return [];
  const releases = (raw as { releases?: unknown }).releases;
  if (!Array.isArray(releases)) return [];

  const out: Release[] = [];
  for (const entry of releases) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Record<string, unknown>;
    if (!isValidVersion(r.version)) continue;
    out.push({
      version: r.version.trim(),
      date: typeof r.date === 'string' ? r.date.trim() : '',
      features: cleanItems(r.features),
      fixes: cleanItems(r.fixes),
    });
  }
  return out.sort((a, b) => compareVersions(b.version, a.version) ?? 0);
}

/** Releases newer than `lastSeen` and no newer than `current`, newest first. */
export function releasesSince(
  releases: Release[],
  lastSeen: string,
  current: string,
): Release[] {
  return releases.filter(
    (r) =>
      compareVersions(r.version, lastSeen) === 1 &&
      (compareVersions(r.version, current) ?? 1) <= 0,
  );
}

export interface WhatsNewDecision {
  /** Releases the popup shows. Empty means no popup. */
  show: Release[];
  /** Version to store as last seen, or null to leave storage alone. */
  store: string | null;
}

/**
 * What the new-build popup should do on app load.
 *
 * - Running version unknown: nothing.
 * - Nothing stored (first launch) or a corrupt stored value: store the
 *   running version, no popup.
 * - Same version: nothing.
 * - Different version: show every release newer than the last-seen version,
 *   up to the running one, and store the running version. A downgrade, or an
 *   update with no changelog entries, stores the version with no popup.
 */
export function decideWhatsNew(input: {
  currentVersion: string;
  lastSeenVersion: string | null;
  releases: Release[];
}): WhatsNewDecision {
  const current = input.currentVersion.trim();
  if (!isValidVersion(current)) return { show: [], store: null };

  const lastSeen = input.lastSeenVersion?.trim() ?? '';
  if (!isValidVersion(lastSeen)) return { show: [], store: current };

  const order = compareVersions(lastSeen, current);
  if (order === 0) return { show: [], store: null };
  if (order === 1) return { show: [], store: current };

  return {
    show: releasesSince(input.releases, lastSeen, current),
    store: current,
  };
}

type VersionStorage = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): VersionStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // Reading window.localStorage throws when site data is blocked.
    return null;
  }
}

/**
 * One new-build check: read the last-seen version, decide, store the running
 * version, and return what the popup should show. Storage that cannot be
 * read counts as a first launch, so it never produces a popup.
 */
export function checkForNewBuild(
  currentVersion: string,
  releases: Release[],
  storage: VersionStorage | null = browserStorage(),
): Release[] {
  if (!storage) return [];
  let lastSeen: string | null;
  try {
    lastSeen = storage.getItem(LAST_SEEN_VERSION_KEY);
  } catch {
    return [];
  }
  const decision = decideWhatsNew({
    currentVersion,
    lastSeenVersion: lastSeen,
    releases,
  });
  if (decision.store) {
    try {
      storage.setItem(LAST_SEEN_VERSION_KEY, decision.store);
    } catch {
      // Quota or private mode: the popup cannot remember, so stay quiet
      // rather than show the same notes on every load.
      return [];
    }
  }
  return decision.show;
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/**
 * "2026-11-02" -> "Nov 2, 2026". Formatted by hand so the server and the
 * browser agree and the day never shifts with the time zone. Anything that
 * is not a YYYY-MM-DD date comes back unchanged.
 */
export function formatReleaseDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return date;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return date;
  return `${MONTHS[month - 1]} ${day}, ${m[1]}`;
}
