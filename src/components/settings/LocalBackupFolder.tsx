'use client';

import { isSecondCopyFailure } from '@/lib/backup/desktopDir';
import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Loader2, HardDriveDownload, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { getActiveBackupManager, type BackupManager, type BackupState } from '@/lib/backup/manager';
import { getActiveEngine } from '@/lib/localdb/engine';
import { restoreMessage, type RestoreCounts } from '@/lib/backup/restoreMessage';
import { restoreBackupLocal } from '@/lib/localdb/device/restore';
import type { DeviceStore } from '@/lib/localdb/device/store';
import { BackupFormatError, buildRestoreRequest, describeBackup, parseBackup, type BackupFile } from '@/lib/backup/snapshot';
import { getLoadedConfig } from '@/lib/config/tallyxConfig';
import { desktopInvoke } from '@/lib/desktop/bridge';
import { logEvent } from '@/lib/log/appLog';
import { problemText } from '@/lib/problemText';
import { useHasServer } from '@/hooks/useHasServer';

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleString();
}

/** The one line that says whether backups are working. */
export function statusLine(s: BackupState): { text: string; tone: 'ok' | 'warn' | 'bad' } {
  if (s.lastError) return { text: isSecondCopyFailure(s.lastError) ? s.lastError : `Backup failed: ${s.lastError}`, tone: 'bad' };
  if (s.mode === 'none') {
    return { text: s.supportsPicker ? 'No backup folder chosen yet.' : 'Backups are unavailable in this browser.', tone: 'warn' };
  }
  if (s.permission === 'prompt') return { text: 'Backups paused: reconnect the folder to allow writing.', tone: 'warn' };
  if (s.lastBackupAt) return { text: `Backed up ${ago(s.lastBackupAt)}`, tone: 'ok' };
  return { text: 'Waiting for the first backup.', tone: 'ok' };
}

export function LocalBackupFolder() {
  const hasServer = useHasServer();
  const [manager, setManager] = useState<BackupManager | null>(getActiveBackupManager());
  const [state, setState] = useState<BackupState | null>(manager?.state ?? null);
  const [files, setFiles] = useState<string[]>([]);
  const [chosen, setChosen] = useState('');
  const [pending, setPending] = useState<BackupFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const picked = useRef(false); // true once the user chose a file; until then the newest is selected

  // The provider starts the manager after this page mounts: keep looking until it exists.
  useEffect(() => {
    const look = () => {
      const m = getActiveBackupManager();
      setManager((prev) => (prev === m ? prev : m));
    };
    look();
    const t = setInterval(look, 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!manager) { setState(null); return; }
    setState({ ...manager.state });
    return manager.subscribe(() => setState({ ...manager.state }));
  }, [manager]);

  useEffect(() => {
    if (!manager) return;
    let live = true;
    void manager.listFolder().then((names) => { if (live) { setFiles(names); setChosen((c) => (c && names.includes(c) && picked.current ? c : names[0] || '')); } });
    return () => { live = false; };
  }, [manager, state?.lastBackupAt, state?.permission, state?.mode]);

  useEffect(() => {
    setOnline(navigator.onLine);
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);

  if (!manager || !state) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FolderOpen className="h-5 w-5" />Backup folder</CardTitle>
          <CardDescription>Starts once your tasks have finished loading on this device.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const line = statusLine(state);
  const tone = { ok: 'text-green-600', warn: 'text-amber-600', bad: 'text-destructive' }[line.tone];

  const backUpNow = async () => {
    const ok = await manager.run(true);
    if (ok) toast.success('Backup is up to date');
    else if (!manager.state.lastError) toast.error('Nothing to back up yet', { description: 'The local copy is still loading, or no folder is connected.' });
  };

  const download = async () => {
    if (!(await manager.download())) toast.error('The local copy is still loading. Try again in a moment.');
  };

  const openText = async (text: string) => {
    try {
      setPending(parseBackup(text));
    } catch (e) {
      toast.error('Cannot restore from this file', { description: e instanceof BackupFormatError ? e.message : 'Unreadable file.' });
    }
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await openText(await file.text());
  };

  const fromFolder = async () => {
    const text = chosen ? await manager.readFromFolder(chosen) : null;
    if (text === null) { toast.error('Could not read that backup'); return; }
    await openText(text);
  };

  const report = (r: RestoreCounts) => {
    const m = restoreMessage(r);
    (m.ok ? toast.success : toast.error)(m.title, { description: m.description });
  };

  const restore = async () => {
    if (!pending) return;
    const backup = pending;
    setPending(null);
    setBusy(true);
    try {
      // Safety copy of the current state first; a failure here stops the restore.
      await manager.safetySnapshot();
      const engine = getActiveEngine();
      if (engine?.backend === 'device') {
        // Device library: no server, so the rows go straight into the local database.
        const r = await restoreBackupLocal((engine.store as DeviceStore).deviceDb, backup);
        engine.localWrite();
        logEvent('restore-done', { count: r.inserted.tasks });
        report(r);
        return;
      }
      const { url, init } = buildRestoreRequest(backup);
      const res = await fetch(url, init);
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
      const r = (await res.json()) as RestoreCounts;
      logEvent('restore-done', { count: r.inserted.tasks });
      report(r);
      void getActiveEngine()?.kick('manual');
    } catch (e) {
      logEvent('restore-failed', { error: e });
      toast.error('Restore failed', { description: problemText(e, 'Your tasks were not changed.') });
    } finally {
      setBusy(false);
    }
  };

  const desktop = state.mode === 'desktop';
  const secondFolder = async (command: 'backup_folder_pick' | 'backup_folder_clear') => {
    try {
      await desktopInvoke(command);
    } catch (e) {
      logEvent('backup-failed', { error: e });
      toast.error('Could not use that folder', { description: 'Choose a different folder, or check that the drive is connected.' });
    }
    await manager.refreshSecondFolder();
    void manager.run(true); // copy there now, and judge the day limit by the new choice
  };

  const folderHint = getLoadedConfig().backupFolderHint;
  const summary = pending ? describeBackup(pending) : null;

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FolderOpen className="h-5 w-5" />Backup folder</CardTitle>
          <CardDescription>
            A copy of your tasks is saved as dated JSON files a few seconds after anything changes
            (newest 30 kept, nothing older than 30 days), plus tallyx-live.json.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className={`text-sm ${tone}`} data-testid="backup-status">{line.text}</p>
          {desktop && (
            <p className="text-sm text-muted-foreground" data-testid="backup-desktop-hint">
              Tallyx keeps these backups on this Mac by itself. Choose a second folder that a cloud drive or backup
              tool copies somewhere else.{state.secondFolder && <> Also copying to: {state.secondFolder}</>}
            </p>
          )}
          {state.folderName && (
            <p className="text-sm text-muted-foreground" data-testid="backup-folder-name">Folder: {state.folderName}</p>
          )}
          {state.supportsPicker && (
            <p className="text-sm text-muted-foreground" data-testid="backup-keep-access-hint">
              To keep access without reconnecting, install Tallyx as an app, or choose &quot;Allow on every visit&quot; when the browser asks.
            </p>
          )}
          {desktop ? null : state.supportsPicker ? (
            <p className="text-sm text-muted-foreground">
              Pick a folder that a cloud drive or backup tool copies to somewhere else.
              {folderHint && <> Suggested folder: {folderHint}.</>}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              This browser cannot write to a folder you choose, so backups are kept in its private storage.
              Use Download backup to save a copy to disk.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {desktop && (
              <>
                <Button variant="outline" onClick={() => void secondFolder('backup_folder_pick')}>
                  {state.secondFolder ? 'Change second folder' : 'Choose a second folder'}
                </Button>
                {state.secondFolder && (
                  <Button variant="outline" onClick={() => void secondFolder('backup_folder_clear')}>Stop copying</Button>
                )}
                <Button variant="outline" onClick={() => void desktopInvoke('backup_reveal')}>Show backups in Finder</Button>
              </>
            )}
            {state.supportsPicker && state.permission === 'prompt' && (
              <Button onClick={() => void manager.reconnect()}>Reconnect folder</Button>
            )}
            {state.supportsPicker && (
              <Button variant="outline" onClick={() => void manager.pick()}>
                {state.mode === 'native' ? 'Change folder' : 'Choose backup folder'}
              </Button>
            )}
            <Button variant="outline" onClick={() => void backUpNow()} disabled={state.running || state.permission === 'prompt' || state.mode === 'none'}>
              {state.running ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Back up now
            </Button>
            <Button variant="outline" onClick={() => void download()}>
              <HardDriveDownload className="mr-2 h-4 w-4" />Download backup
            </Button>
          </div>

          <div className="border-t pt-4 space-y-2">
            <p className="text-sm font-medium flex items-center gap-2"><RotateCcw className="h-4 w-4" />Restore</p>
            <p className="text-sm text-muted-foreground">
              Adds anything missing from the backup. Nothing you changed is overwritten or deleted.{hasServer && ' Needs a connection.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {files.length > 0 && (
                <>
                  <select
                    className="h-9 rounded-md border bg-background px-2 text-sm"
                    value={chosen}
                    onChange={(e) => { picked.current = true; setChosen(e.target.value); }}
                    aria-label="Backup to restore"
                  >
                    {files.map((f) => <option key={f} value={f}>{f}</option>)}
                  </select>
                  <Button variant="outline" disabled={!online || busy} onClick={() => void fromFolder()}>Restore selected</Button>
                </>
              )}
              <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={(e) => void onFile(e)} />
              <Button variant="outline" disabled={!online || busy} onClick={() => fileRef.current?.click()}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Restore from file
              </Button>
              {!online && <span className="text-sm text-muted-foreground">Offline: restore is unavailable.</span>}
            </div>
          </div>
        </CardContent>
      </Card>

      <AlertDialog open={pending !== null} onOpenChange={(o) => { if (!o) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore this backup?</AlertDialogTitle>
            <AlertDialogDescription>
              {summary && (
                <>
                  The backup (from {new Date(summary.capturedAt).toLocaleString()}) has {summary.tasks} tasks,{' '}
                  {summary.categories} lists and {summary.tags} tags. Anything you do not already have is added;
                  what you have changed is left untouched and nothing is deleted. A snapshot of your current data is
                  saved first.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void restore()}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
