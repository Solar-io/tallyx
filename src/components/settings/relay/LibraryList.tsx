'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DEFAULT_LIBRARY_NAME, listLibraries, setActiveLibrary, type DeviceLibrary } from '@/lib/localdb/device/meta';
import { subscribeLibraryChanged } from '@/lib/localdb/device/libraryEvents';
import { finishJoin } from '@/lib/devsync/resumeJoin';
import { getJoinStatuses, KEEP_OPEN, subscribeJoinStatus } from '@/lib/devsync/joinStatus';
import { withBasePath } from '@/lib/config/target';

/**
 * The other libraries kept on this device: the one in use before a join (copy, never move) and a
 * join whose download has not finished yet. Hidden when there are none.
 */
export function LibraryList({ activeLibraryId, ownRelayUrl }: { activeLibraryId: string; ownRelayUrl: string | undefined }) {
  const [libs, setLibs] = useState<DeviceLibrary[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const joins = useSyncExternalStore(subscribeJoinStatus, getJoinStatuses, getJoinStatuses);

  useEffect(() => {
    let live = true;
    const read = () => { void listLibraries().then((l) => { if (live) setLibs(l); }).catch(() => {}); };
    read();
    const off = subscribeLibraryChanged(read);
    return () => { live = false; off(); };
  }, []);

  const others = libs.filter((l) => l.libraryId !== activeLibraryId);
  if (others.length === 0) return null;

  const reload = () => window.location.assign(withBasePath('/'));

  const switchTo = async (id: string) => {
    setBusy(id);
    await setActiveLibrary(id);
    reload();
  };

  const resume = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await finishJoin(id, { ownRelayUrl });
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The download did not finish');
      setBusy(null);
    }
  };

  return (
    <section className="space-y-2" aria-labelledby="other-libraries-title" data-testid="other-libraries">
      <h3 id="other-libraries-title" className="text-sm font-medium text-foreground">Other libraries on this device</h3>
      <div className="divide-y divide-border/60 rounded-md border border-border/60">
        {others.map((l) => (
          <div key={l.libraryId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
            <div className="min-w-0">
              <div className="truncate text-sm text-foreground">{l.name || DEFAULT_LIBRARY_NAME}</div>
              <div className="text-muted-foreground" style={{ fontSize: '12px' }}>
                {l.joining
                  ? (joins.get(l.libraryId)?.waiting ? `${KEEP_OPEN} until your tasks have arrived.` : 'Still downloading. It finishes the next time you open Tallyx.')
                  : `${l.mailboxId ? 'Synced between devices' : 'On this device only'} · added ${new Date(l.createdAt).toLocaleDateString()}`}
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void (l.joining ? resume(l.libraryId) : switchTo(l.libraryId))}
            >
              {busy === l.libraryId && <Loader2 className="animate-spin" />}
              {l.joining ? 'Finish download' : 'Switch to this library'}
            </Button>
          </div>
        ))}
      </div>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </section>
  );
}
