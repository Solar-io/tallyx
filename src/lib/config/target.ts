/**
 * Which build this is. `static` is the client-only bundle (scripts/build-static.sh): no server,
 * no API routes, hosted by anything that serves files, possibly under a base path. Both values are
 * inlined by next.config.ts at build time and are absent in the server target, so the server
 * build behaves exactly as it did before this module existed.
 */
export const IS_STATIC_TARGET = process.env.NEXT_PUBLIC_TALLYX_TARGET === 'static';

/** The path the static build is hosted under ('' or e.g. '/tallyx', never a trailing slash). */
export const BASE_PATH = process.env.NEXT_PUBLIC_TALLYX_BASE_PATH ?? '';

/** Prefix an absolute path of this app with the base path (for URLs Next does not rewrite). */
export function withBasePath(path: string, basePath: string = BASE_PATH): string {
  return path.startsWith('/') ? `${basePath}${path}` : path;
}

/** Where the settings gear goes. The static build has no profile page (it reads a server account). */
export const SETTINGS_HOME = IS_STATIC_TARGET ? '/settings/storage' : '/settings/profile';
