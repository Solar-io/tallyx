import { cn } from '@/lib/utils';
import { formatReleaseDate, type Release } from '@/lib/changelog';

interface ReleaseNotesProps {
  releases: Release[];
  /** Running build version; its release gets a "Current" tag. */
  currentVersion?: string;
  /** "page" puts version and date in a left column on wide screens. */
  layout?: 'page' | 'dialog';
  /** Hide the version/date row (the popup does this for a single release). */
  hideMeta?: boolean;
}

/** Written for the iPhone app: shown after what changed here, not mixed in front of it. */
const PHONE_ONLY = /^(on )?iphone\b/i;

/**
 * Release notes, newest first: version and date, then "New features" and
 * "Bug fixes" as separate sections. An empty section is left out.
 * Used by Settings > What's New and the new-build popup.
 */
export function ReleaseNotes({
  releases,
  currentVersion,
  layout = 'page',
  hideMeta = false,
}: ReleaseNotesProps) {
  return (
    <div className={cn('wn', layout === 'page' ? 'wn-page' : 'wn-in-dialog')}>
      {releases.map((release) => (
        <article
          key={release.version}
          className="wn-release"
          aria-label={`Version ${release.version}`}
        >
          {!hideMeta && (
            <header className="wn-meta">
              <h3 className="wn-version">{release.version}</h3>
              {release.date && (
                <time className="wn-date" dateTime={release.date}>
                  {formatReleaseDate(release.date)}
                </time>
              )}
              {currentVersion === release.version && (
                <span className="wn-tag">Current</span>
              )}
            </header>
          )}
          <div className="wn-sections">
            <NotesSection title="New features" items={release.features.filter((i) => !PHONE_ONLY.test(i))} kind="features" />
            <NotesSection title="Bug fixes" items={release.fixes.filter((i) => !PHONE_ONLY.test(i))} kind="fixes" />
            <NotesSection title="On iPhone" items={[...release.features, ...release.fixes].filter((i) => PHONE_ONLY.test(i))} kind="fixes" />
            {release.features.length === 0 && release.fixes.length === 0 && (
              <p className="wn-none">No listed changes in this update.</p>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

function NotesSection({
  title,
  items,
  kind,
}: {
  title: string;
  items: string[];
  kind: 'features' | 'fixes';
}) {
  if (items.length === 0) return null;
  return (
    <section className={cn('wn-section', `wn-${kind}`)}>
      <div className="wn-section-head">
        <h4>{title}</h4>
        <span className="wn-section-line" aria-hidden="true" />
        <span className="wn-section-count" aria-label={`${items.length} ${items.length === 1 ? 'item' : 'items'}`}>
          {items.length}
        </span>
      </div>
      <ul className="wn-list">
        {items.map((item, i) => (
          <li key={i} className="wn-item">
            {item}
          </li>
        ))}
      </ul>
    </section>
  );
}
