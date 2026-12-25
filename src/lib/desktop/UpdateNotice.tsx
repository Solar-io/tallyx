'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { APP_VERSION } from '@/lib/changelogBundle';
import { desktopInvoke, isDesktop } from './bridge';
import {
  CHECK_EVERY_MS, DOWNLOAD_PAGE, SETTING_CHANGED,
  findUpdate, skipVersion, skippedVersion, updateChecksOn,
} from './updates';

/** Desktop app only: a small card when a later version has been released. */
export function UpdateNotice({ current = APP_VERSION }: { current?: string }) {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    if (!isDesktop()) return;
    let stopped = false;
    const look = async () => {
      if (!updateChecksOn()) { setVersion(null); return; }
      const found = await findUpdate(current);
      if (stopped || !updateChecksOn()) return;
      // A failed look (found === null) leaves a notice already on screen alone.
      if (found && found !== skippedVersion()) setVersion(found);
    };
    void look();
    const timer = setInterval(() => void look(), CHECK_EVERY_MS);
    const changed = () => void look();
    window.addEventListener(SETTING_CHANGED, changed);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener(SETTING_CHANGED, changed);
    };
  }, [current]);

  if (!version) return null;

  return (
    <div
      role="status"
      data-testid="update-notice"
      className="fixed bottom-4 left-4 z-50 w-80 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg"
    >
      <p className="text-sm font-medium">Tallyx {version} is available</p>
      <p className="mt-1 text-muted-foreground" style={{ fontSize: '12px' }}>
        Download it, then drag it into Applications over this one. Your tasks stay.
      </p>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          onClick={() => void desktopInvoke('open_external', { url: DOWNLOAD_PAGE })
            .catch((e) => console.warn('[desktop] could not open the download page:', e))}
        >
          Download
        </Button>
        <Button size="sm" variant="ghost" onClick={() => { skipVersion(version); setVersion(null); }}>
          Later
        </Button>
      </div>
    </div>
  );
}
