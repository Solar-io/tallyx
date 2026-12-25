'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { checkForNewBuild, type Release } from '@/lib/changelog';
import { APP_VERSION, BUNDLED_RELEASES } from '@/lib/changelogBundle';
import { ReleaseNotes } from './ReleaseNotes';

/**
 * The new-build popup. On app load it compares the running build version
 * with the version this browser last saw (localStorage). First launch: it
 * only records the version. A newer build: it lists every release since the
 * last-seen version, features and fixes separated, and records the new
 * version. Any failure leaves the app alone.
 */
export function WhatsNewDialog() {
  const [releases, setReleases] = useState<Release[]>([]);
  const [open, setOpen] = useState(false);
  const doneRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try {
      const fresh = checkForNewBuild(APP_VERSION, BUNDLED_RELEASES);
      if (fresh.length > 0) {
        setReleases(fresh);
        setOpen(true);
      }
    } catch (error) {
      // Never let release notes get in the way of loading the app.
      console.warn("What's New check skipped:", error);
    }
  }, []);

  if (releases.length === 0) return null;

  const latest = releases[0].version;
  const several = releases.length > 1;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="wn-dialog sm:max-w-[540px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          doneRef.current?.focus();
        }}
      >
        <div className="wn-dialog-head">
          <DialogTitle className="wn-dialog-title">what&rsquo;s new</DialogTitle>
          <DialogDescription className="wn-dialog-desc">
            tallyx was updated to {latest}.{' '}
            {several
              ? `Here’s everything that changed in the ${releases.length} updates since you last opened it.`
              : 'Here’s what changed.'}
          </DialogDescription>
        </div>

        <div className="wn-dialog-body">
          <ReleaseNotes releases={releases} layout="dialog" hideMeta={!several} />
        </div>

        <div className="wn-dialog-foot">
          <Link
            href="/settings/whats-new"
            className="wn-link"
            onClick={() => setOpen(false)}
          >
            All updates
          </Link>
          <button
            ref={doneRef}
            type="button"
            className="wn-done"
            onClick={() => setOpen(false)}
          >
            Got it
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
