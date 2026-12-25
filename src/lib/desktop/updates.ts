/**
 * "A new version is available" for the desktop app. Nothing is downloaded or installed: the app
 * asks the public releases page what the latest version is and offers the link. The request
 * carries no task data.
 */

/** The public repository whose releases carry the installer. Release tags are `v<version>`. */
export const RELEASES_REPO = 'solar-io/tallyx';
export const LATEST_RELEASE_API = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`;
/** Fixed here, never taken from the response: this is the only address the notice opens. */
export const DOWNLOAD_PAGE = `https://github.com/${RELEASES_REPO}/releases/latest`;

/** The app stays open for days (closing the window only hides it), so look again while it runs. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

const OFF_KEY = 'tallyx.updates.off';
const SKIPPED_KEY = 'tallyx.updates.skipped';
export const SETTING_CHANGED = 'tallyx:updates-setting';

function parts(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return match ? match.slice(1).map(Number) : null;
}

/** Whether `candidate` is a later release than `current`. Anything unreadable is not. */
export function isNewer(candidate: string, current: string): boolean {
  const a = parts(candidate);
  const b = parts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** The newer version to tell the user about, or null. Offline and errors are silent: null. */
export async function findUpdate(current: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetcher(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const { tag_name: tag } = (await response.json()) as { tag_name?: unknown };
    if (typeof tag !== 'string' || !isNewer(tag, current)) return null;
    return tag.trim().replace(/^v/, '');
  } catch {
    return null;
  }
}

// Storage can be unavailable; the notice then simply behaves as if nothing was saved.
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* nothing to remember it in */ }
};

export const updateChecksOn = () => read(OFF_KEY) !== '1';
export function setUpdateChecks(on: boolean): void {
  write(OFF_KEY, on ? null : '1');
  window.dispatchEvent(new Event(SETTING_CHANGED));
}

/** "Later" hides this version only; the next one is announced again. */
export const skippedVersion = () => read(SKIPPED_KEY);
export const skipVersion = (version: string) => write(SKIPPED_KEY, version);
