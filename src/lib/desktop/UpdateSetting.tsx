'use client';

import { useEffect, useState } from 'react';
import { Switch } from '@/components/ui/switch';
import { isDesktop } from './bridge';
import { setUpdateChecks, updateChecksOn } from './updates';

/** Settings > What's New, desktop app only: the switch for the new-version check. */
export function UpdateSetting() {
  // Read after mounting: the pre-rendered page has no window.
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { if (isDesktop()) setOn(updateChecksOn()); }, []);

  if (on === null) return null;

  return (
    <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-card px-4 py-3">
      <span className="text-sm">
        Tell me when a new version is available
        <span className="block text-muted-foreground" style={{ fontSize: '12px' }}>
          Tallyx asks GitHub what the latest version is. Your tasks are not sent.
        </span>
      </span>
      <Switch
        checked={on}
        onCheckedChange={(next) => { setOn(next); setUpdateChecks(next); }}
        aria-label="Tell me when a new version is available"
      />
    </label>
  );
}
