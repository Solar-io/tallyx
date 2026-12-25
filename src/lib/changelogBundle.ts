/**
 * The changelog and build version this bundle was built with.
 *
 * changelog.json (repo root) is collated by scripts/release.sh and imported
 * here so it ships inside the build. APP_VERSION is package.json's version,
 * inlined by next.config.ts at build time; release.sh bumps both together.
 */
import rawChangelog from '../../changelog.json';
import { parseChangelog, type Release } from './changelog';

export const APP_VERSION: string = process.env.NEXT_PUBLIC_APP_VERSION ?? '';

export const BUNDLED_RELEASES: Release[] = parseChangelog(rawChangelog);
