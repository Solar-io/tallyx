import { ReleaseNotes } from '@/components/changelog/ReleaseNotes';
import { APP_VERSION, BUNDLED_RELEASES } from '@/lib/changelogBundle';
import { UpdateSetting } from '@/lib/desktop/UpdateSetting';

export default function WhatsNewPage() {
  return (
    <div className="space-y-6">
      <div>
        <h2
          className="text-foreground"
          style={{
            fontFamily: "Georgia, 'Times New Roman', serif",
            fontSize: '19px',
            fontWeight: 300,
            textTransform: 'lowercase',
            letterSpacing: '-0.01em',
          }}
        >
          what&rsquo;s new
        </h2>
        <p
          className="text-muted-foreground mt-1"
          style={{ fontFamily: 'var(--font-inter)', fontSize: '13px' }}
        >
          Every tallyx update, newest first.
          {APP_VERSION && <> You&rsquo;re on version {APP_VERSION}.</>}
        </p>
      </div>

      <UpdateSetting />

      {BUNDLED_RELEASES.length > 0 ? (
        <ReleaseNotes releases={BUNDLED_RELEASES} currentVersion={APP_VERSION} />
      ) : (
        <p className="wn-empty">No release notes yet.</p>
      )}
    </div>
  );
}
