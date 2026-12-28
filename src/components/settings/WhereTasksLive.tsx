'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, Pencil, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useTallyxConfig } from '@/lib/config/ConfigProvider';
import { IS_STATIC_TARGET } from '@/lib/config/target';
import { offeredModes, type StorageMode, type TallyxConfig } from '@/lib/config/tallyxConfig';
import { useAccount, DEFAULT_LIBRARY_NAME } from '@/hooks/useCurrentUser';
import { getActiveEngine } from '@/lib/localdb/engine';
import { updateLibrary } from '@/lib/localdb/device/meta';
import { notifyLibraryChanged } from '@/lib/localdb/device/libraryEvents';
import { RelayDeviceEngine } from '@/lib/devsync/engine';
import { renameLibrary } from '@/lib/devsync/relay';
import { useEngineStatus, useRelayLine } from '@/components/sync/SyncStatus';
import { clockWarning, skippedNote } from '@/components/sync/relayStatus';
import { RelayOption } from './relay/RelayOption';
import { LocalNetworkOption } from './relay/LocalNetworkOption';
import { MacHostOption } from './relay/MacHostOption';
import { desktopLanHost, type LanHostControl } from '@/lib/desktop/lanHost';
import { JoinLibrary } from './relay/JoinLibrary';
import { LibraryList } from './relay/LibraryList';
import { StatusTag } from './relay/StatusTag';
import { withLibraryDb } from './relay/libraryActions';
import { isDesktop } from '@/lib/desktop/bridge';
import { currentPageCrypto, syncContextProblem } from '@/lib/devsync/syncContext';

interface ModeRow {
  id: string;
  title: string;
  detail: string;
}

function describe(mode: Exclude<StorageMode, 'relay'>, config: TallyxConfig): ModeRow {
  switch (mode) {
    case 'device':
      return {
        id: mode,
        title: 'This device',
        detail: `Your tasks are stored ${isDesktop() ? 'on this Mac' : 'in this browser'} only. Nothing leaves the device and no account is needed.`,
      };
    case 'lan':
      return {
        id: mode,
        title: 'Devices on your local network',
        detail: 'Keep a copy on each of your devices and sync between them without leaving your network.',
      };
    case 'server':
      return {
        id: mode,
        title: 'A Tallyx server',
        detail: `Your tasks live on the server at ${config.server?.url ?? ''}.`,
      };
  }
}

const initialsOf = (name: string) => name.trim().slice(0, 2).toUpperCase() || 'TX';

/** The library in use: its name (renameable) and, when it syncs by relay, how sync is going. */
function LibrarySummary({ libraryId, name, relayOn, hostJoin }: {
  libraryId: string;
  name: string;
  relayOn: boolean;
  /** "I already use Tallyx" below can join a computer that hosts. */
  hostJoin: boolean;
}) {
  const { status, relay: relayEngine } = useEngineStatus();
  const line = useRelayLine(status, relayOn && relayEngine);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (!editing) setDraft(name); }, [name, editing]);

  const save = async () => {
    const next = draft.trim();
    if (!next) return;
    if (next === name) { setEditing(false); return; }
    setSaving(true);
    try {
      if (relayOn) {
        // A synced edit: every paired device gets the new name.
        await withLibraryDb(libraryId, (db) => renameLibrary(db, next));
        void getActiveEngine()?.kick('write');
      } else {
        await updateLibrary(libraryId, { name: next });
      }
      notifyLibraryChanged();
      setEditing(false);
    } catch (e) {
      toast.error('The library could not be renamed', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const retry = () => {
    const e = getActiveEngine();
    if (e instanceof RelayDeviceEngine) void e.retry();
  };

  const clock = relayOn ? clockWarning(status) : null;
  const skipped = relayOn ? skippedNote(status) : null;
  const showStatus = relayOn && relayEngine;

  return (
    <section className="rounded-md border border-border/60 bg-card px-4 py-3.5" data-testid="library-summary" aria-label="Library in use">
      <div className="flex items-center gap-3">
        <div
          aria-hidden
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-white"
          style={{ background: 'var(--primary)', fontFamily: 'var(--font-mono)', fontSize: '12px', fontWeight: 600, letterSpacing: '0.02em' }}
        >
          {initialsOf(name)}
        </div>
        {editing ? (
          <form
            className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
          >
            <label htmlFor="rename-library" className="sr-only">Library name</label>
            <input
              id="rename-library"
              autoFocus
              value={draft}
              maxLength={60}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }}
              className="h-8 min-w-0 flex-1 basis-40 rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
            <Button type="submit" size="sm" disabled={saving || !draft.trim()}>
              {saving && <Loader2 className="animate-spin" />}Save
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
          </form>
        ) : (
          <>
            <div className="min-w-0 flex-1">
              <div className="truncate text-foreground" style={{ fontSize: '15px', fontWeight: 500 }} data-testid="library-name">{name}</div>
              <div className="text-muted-foreground" style={{ fontSize: '13px' }}>
                {!relayOn ? 'On this device only'
                  : line.cloudOff ? 'Kept on this device'
                  : status.lanOnly ? 'Synced on the local network' : 'Synced between your devices'}
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`Rename ${name}`}>
              <Pencil />Rename
            </Button>
          </>
        )}
      </div>

      {showStatus && (
        <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5" role="status" aria-live="polite" data-testid="relay-status" data-sync-state={status.state} data-sync-failures={status.failures}>
            <StatusTag tone={line.tone}>{line.tag}</StatusTag>
            <span className="text-sm text-foreground" data-testid="relay-status-text">{line.text}</span>
            {line.retry && (
              <Button size="sm" variant="outline" onClick={retry} className="h-7">
                <RefreshCw />Retry
              </Button>
            )}
          </div>
          {line.cloudOff && hostJoin && (
            <p className="text-muted-foreground" style={{ fontSize: '13px' }} data-testid="cloud-off-help">
              To sync with your Mac instead: under “I already use Tallyx” below, enter the code from your Mac and tick
              “Bring the tasks on this device too”. Anything you added separately on both will appear twice.
            </p>
          )}
          {status.relay?.mailboxGone && !status.lanOnly && (
            <p className="text-muted-foreground" style={{ fontSize: '13px' }}>
              The sync service no longer has this library. Your tasks are still here. Turn sync on again, or pair with
              a code from a device that already has, below.
            </p>
          )}
          {status.relay?.rotationUnknown && (
            <p className="text-amber-800 dark:text-amber-300" style={{ fontSize: '13px' }} data-testid="relay-restart-needed">
              A key change was interrupted, so this device may hold either key. Restart Tallyx before you do anything else with sync.
            </p>
          )}
          {clock && <p className="text-amber-800 dark:text-amber-300" style={{ fontSize: '13px' }} data-testid="relay-clock-warning">{clock}</p>}
          {skipped && <p className="text-muted-foreground" style={{ fontSize: '13px' }}>{skipped}</p>}
        </div>
      )}
    </section>
  );
}

function PlainRow({ row, inUse, disabled }: { row: ModeRow; inUse?: boolean; disabled?: boolean }) {
  return (
    <li
      data-mode={row.id}
      data-unavailable={disabled || undefined}
      className={`rounded-md border px-4 py-3 ${inUse ? 'border-primary/35 bg-primary/[0.03]' : 'border-border/60'}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className={`min-w-0 flex-1 ${disabled ? 'opacity-60' : ''}`}>
          <div className="text-sm font-medium text-foreground">{row.title}</div>
          <div className="text-muted-foreground mt-0.5" style={{ fontSize: '13px' }}>{row.detail}</div>
        </div>
        {inUse && <StatusTag tone="accent">In use</StatusTag>}
        {disabled && <StatusTag tone="muted">Not available yet</StatusTag>}
      </div>
    </li>
  );
}

/**
 * Settings › Where your tasks live (B2_DESIGN section 4). Static build: the library in use and
 * its sync status first, then the places it can live (this device always; the relay only when
 * tallyx-config.json names one; LAN shown as not available yet when switched on), joining a
 * library from another device, and any other library kept on this device. Server build: the
 * server row only, as before.
 */
export function WhereTasksLive() {
  const { config, ready } = useTallyxConfig();
  const account = useAccount();
  const deviceMode = account.status === 'app' && account.mode === 'device';
  // Read in an effect: the static build renders this on the server, where there is no page yet.
  const [needsHttps, setNeedsHttps] = useState<string | undefined>(undefined);
  useEffect(() => { setNeedsHttps(syncContextProblem(currentPageCrypto())); }, []);
  const [hostControl, setHostControl] = useState<LanHostControl | undefined>(undefined);
  useEffect(() => { setHostControl(() => desktopLanHost()); }, []);
  const libraryId = deviceMode ? account.accountId.slice('lib-'.length) : null;
  const libraryName = (deviceMode && account.libraryName) || DEFAULT_LIBRARY_NAME;
  const relayOn = deviceMode && Boolean(account.relay);

  const modes = IS_STATIC_TARGET ? offeredModes(config) : [];
  const relayUrl = modes.includes('relay') ? config.relay?.url : undefined;
  // Joining needs somewhere to sync through: the app's relay, or the local network (a code from a phone can carry only that).
  const canJoin = deviceMode && (Boolean(relayUrl) || modes.includes('lan'));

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
          where your tasks live
        </h2>
        <p
          className="text-muted-foreground mt-1"
          style={{ fontFamily: 'var(--font-inter)', fontSize: '13px' }}
        >
          The places this copy of Tallyx can keep your tasks.
        </p>
      </div>

      {!ready ? (
        <p className="text-sm text-muted-foreground" role="status">Loading...</p>
      ) : !IS_STATIC_TARGET ? (
        <ul className="space-y-3" aria-label="Storage options">
          <PlainRow
            row={{ id: 'server', title: 'This Tallyx server', detail: 'Your tasks live on the server you signed in to, with a copy on this device.' }}
            inUse
          />
        </ul>
      ) : (
        <>
          {needsHttps && (
            <p className="text-sm text-amber-800 dark:text-amber-300" role="alert" data-testid="sync-needs-https">{needsHttps}</p>
          )}
          {libraryId && <LibrarySummary libraryId={libraryId} name={libraryName} relayOn={relayOn} hostJoin={modes.includes('lan') && !isDesktop()} />}

          <ul className="space-y-3" aria-label="Storage options">
            {modes.map((m) => {
              if (m === 'relay' && relayUrl) {
                return (
                  <RelayOption
                    key={m}
                    configRelayUrl={relayUrl}
                    libraryId={libraryId}
                    libraryName={libraryName}
                    relayOn={relayOn}
                    deviceMode={deviceMode}
                  />
                );
              }
              if (m === 'relay') return null;
              if (m === 'lan' && deviceMode && (relayUrl || !isDesktop())) {
                return <LocalNetworkOption key={m} libraryId={libraryId} relayOn={relayOn} relayAvailable={Boolean(relayUrl)} />;
              }
              return (
                <PlainRow
                  key={m}
                  row={describe(m, config)}
                  inUse={m === 'device' && deviceMode && !relayOn}
                  disabled={m === 'lan'}
                />
              );
            })}
            {hostControl && libraryId && (
              <MacHostOption key={libraryId} control={hostControl} libraryId={libraryId} libraryName={libraryName} configRelayUrl={relayUrl} />
            )}
          </ul>

          {canJoin && (
            <JoinLibrary ownRelayUrl={relayUrl} hostField={modes.includes('lan') && !isDesktop()} currentLibraryName={libraryName} currentLibraryId={libraryId ?? undefined} />
          )}

          {libraryId && <LibraryList activeLibraryId={libraryId} ownRelayUrl={relayUrl} />}
        </>
      )}

      <p className="text-muted-foreground" style={{ fontSize: '13px' }}>
        Backups to a file are always available, whichever you use: see{' '}
        <Link href="/settings/backup" className="underline underline-offset-2 hover:text-foreground">Backup &amp; Restore</Link>.
        {config.backupFolderHint && <> Suggested backup folder: {config.backupFolderHint}.</>}
      </p>
    </div>
  );
}
