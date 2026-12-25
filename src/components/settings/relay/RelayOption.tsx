'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, QrCode as QrIcon, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { statusLine } from '@/components/settings/LocalBackupFolder';
import { getActiveBackupManager, subscribeActiveBackupManager, type BackupState } from '@/lib/backup/manager';
import { getActiveEngine } from '@/lib/localdb/engine';
import { notifyLibraryChanged } from '@/lib/localdb/device/libraryEvents';
import { RelayDeviceEngine } from '@/lib/devsync/engine';
import { JoinCodeError, readPairingCode, RelayUrlError } from '@/lib/devsync/pairing';
import type { TransportChanges } from '@/lib/devsync/codeTransports';
import { removeDevice, repairLibrary } from '@/lib/devsync/rekey';
import { currentPageCrypto, syncContextProblem } from '@/lib/devsync/syncContext';
import { deleteRelayCopy, leaveRelay, turnOffRelay, turnOnAgain, turnOnRelay } from '@/lib/devsync/relay';
import { chooseRelayForSignIn, relayInfo, signInTarget, writeGateToken, SignInNeededError, type RelayInfo, type SignInTarget } from '@/lib/devsync/gate';
import { removeListedDevice } from '@/lib/devsync/devices';
import { SignIn } from './SignIn';
import { DeviceList } from './DeviceList';
import { requireRelay } from '@/lib/devsync/store';
import { announceRestart } from '@/lib/devsync/announce';
import { useEngineStatus } from '@/components/sync/SyncStatus';
import { PairingCode } from './PairingCode';
import { StatusTag } from './StatusTag';
import { pairingCodeFor, relayLabel, transportChangesIn, withLibraryDb } from './libraryActions';

/**
 * The "Sync my devices" row of Where your tasks live: turn on (emailed code, key, seed, then the
 * pairing panel), add another device, the device list, turn off on this device, and under Advanced
 * the sync service's address and the confirmed delete of its copy.
 */

function useBackupState(): BackupState | null {
  const [state, setState] = useState<BackupState | null>(() => getActiveBackupManager()?.state ?? null);
  useEffect(() => {
    let unsub = () => {};
    const attach = () => {
      unsub();
      const m = getActiveBackupManager();
      setState(m ? { ...m.state } : null);
      unsub = m ? m.subscribe(() => setState({ ...m.state })) : () => {};
    };
    attach();
    const off = subscribeActiveBackupManager(attach);
    return () => { off(); unsub(); };
  }, []);
  return state;
}

/** What the relay announces about itself, in plain words. Nothing here is fixed by the app. */
function limitsText(info: RelayInfo): string {
  const parts: string[] = [];
  if (info.maxDevices) parts.push(`Up to ${info.maxDevices} devices.`);
  if (info.untilSynced && info.personMaxBytes) parts.push(`Up to ${Math.round(info.personMaxBytes / 1024 / 1024)} MB can wait to be picked up.`);
  if (info.retentionDays) parts.push(`If every device stays away ${info.retentionDays} days, the sync service forgets its copy and you turn sync on again. The tasks on your devices stay.`);
  return parts.join(' ');
}

/** Stop this tab's relay engine before the sync state goes (the relay seams expect it stopped). */
function stopRelayEngine(): void {
  const engine = getActiveEngine();
  if (engine instanceof RelayDeviceEngine) engine.stop();
}

export function RelayOption({
  configRelayUrl,
  libraryId,
  libraryName,
  relayOn,
  deviceMode,
}: {
  configRelayUrl: string;
  libraryId: string | null;
  libraryName: string;
  relayOn: boolean;
  /** The app runs a device library (the controls need one). */
  deviceMode: boolean;
}) {
  const [turningOn, setTurningOn] = useState(false);
  const [name, setName] = useState(libraryName);
  const [busy, setBusy] = useState<null | 'on' | 'off' | 'delete' | 'repair' | 'remove'>(null);
  const [error, setError] = useState<string | null>(null);
  const [freshCode, setFreshCode] = useState<string | null>(null);
  // True when the code on screen is the new one after a removal (the devices that stay must pair with it).
  const [rotated, setRotated] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [confirm, setConfirm] = useState<null | 'off' | 'delete' | 'remove' | 'repair' | 'sign-in'>(null);
  const [repairOpen, setRepairOpen] = useState(false);
  const [repairCode, setRepairCode] = useState('');
  const [repairError, setRepairError] = useState<string | null>(null);
  // What the repair code changes (a relay that differs, a local network host that is new or different): shown and confirmed first.
  const [repairChanges, setRepairChanges] = useState<TransportChanges>({});
  // The relay this library syncs through, and whether an email may be sent there. Null until read:
  // no sign-in is offered before it is known.
  const [target, setTarget] = useState<SignInTarget | null>(null);
  const [targetVersion, setTargetVersion] = useState(0);
  const [info, setInfo] = useState<RelayInfo | null>(null);
  // Why an emailed code is being asked for after sync was turned on.
  const [signInFor, setSignInFor] = useState<null | 'remove' | 'again' | 'resume'>(null);
  const backup = useBackupState();
  const { status, relay: relayEngine } = useEngineStatus();
  // The relay deleted this library: there is nothing left to pair with or delete, only turning off.
  const gone = relayOn && relayEngine && Boolean(status.relay?.mailboxGone);

  useEffect(() => { if (!turningOn) setName(libraryName); }, [libraryName, turningOn]);

  // A library joined through another relay keeps using that one: show the relay it really uses.
  const signInNeeded = relayOn && relayEngine && Boolean(status.relay?.signInNeeded);
  useEffect(() => {
    setTarget(null);
    if (!libraryId || !relayOn) return;
    let live = true;
    void withLibraryDb(libraryId, (db) => signInTarget(db, configRelayUrl))
      .then((t) => { if (live) setTarget(t ?? null); })
      .catch(() => {});
    return () => { live = false; };
  }, [libraryId, relayOn, configRelayUrl, signInNeeded, targetVersion]);

  const host = relayLabel(target?.url ?? configRelayUrl);
  const signInBlocked = relayOn && target !== null && !target.allowed;

  // The first request to the sync service is made by this click.
  const start = async () => {
    setTurningOn(true);
    setError(null);
    setInfo(null);
    try {
      setInfo(await relayInfo(configRelayUrl));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The sync service could not be reached');
    }
  };

  const turnOn = async (token?: string) => {
    if (!libraryId) return;
    const page = syncContextProblem(currentPageCrypto());
    if (page) { setError(page); return; }
    setBusy('on');
    setError(null);
    try {
      const { code } = await withLibraryDb(libraryId, (db) => turnOnRelay(db, { relayUrl: configRelayUrl }, { name, ...(token ? { token } : {}) }));
      setFreshCode(code);
      setRotated(false);
      setTurningOn(false);
      setPairing(true);
      notifyLibraryChanged(); // the provider swaps in the relay engine, which registers and uploads
    } catch (e) {
      setError(e instanceof RelayUrlError ? `The sync address in this app's settings cannot be used: ${e.message}.` : e instanceof Error ? e.message : 'Sync could not be turned on');
    } finally {
      setBusy(null);
    }
  };

  const turnOff = async () => {
    if (!libraryId) return;
    setBusy('off');
    try {
      stopRelayEngine();
      await withLibraryDb(libraryId, async (db) => {
        await leaveRelay(db, { relayUrl: configRelayUrl });
        await turnOffRelay(db);
      });
      setPairing(false);
      setFreshCode(null);
      notifyLibraryChanged();
      toast.success('Sync is off on this device', { description: 'Your tasks stay here. Your other devices keep syncing.' });
    } catch (e) {
      toast.error('Sync could not be turned off', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const deleteCopy = async () => {
    if (!libraryId) return;
    setBusy('delete');
    try {
      await withLibraryDb(libraryId, async (db) => {
        const url = await requireRelay(db, configRelayUrl);
        const status = await deleteRelayCopy(db, { relayUrl: url });
        if (status !== 200 && status !== 404) throw new Error(`The sync service answered ${status}`);
      });
      stopRelayEngine();
      await withLibraryDb(libraryId, (db) => turnOffRelay(db));
      setPairing(false);
      setFreshCode(null);
      notifyLibraryChanged();
      toast.success('The copy on the sync service is deleted', { description: 'This device keeps its tasks and no longer syncs.' });
    } catch (e) {
      toast.error('The copy could not be deleted', { description: e instanceof Error ? e.message : 'Check the connection and try again.' });
    } finally {
      setBusy(null);
    }
  };

  /** Checks the typed code, then asks for the confirmation that says what re-pairing does. */
  const checkRepairCode = async () => {
    setRepairError(null);
    try {
      const read = await readPairingCode(repairCode, configRelayUrl);
      setRepairChanges(libraryId ? await transportChangesIn(libraryId, read, configRelayUrl) : {});
      setConfirm('repair');
    } catch (e) {
      setRepairError(e instanceof JoinCodeError ? e.message : e instanceof Error ? e.message : 'That code cannot be used');
    }
  };

  const repair = async () => {
    if (!libraryId) return;
    const page = syncContextProblem(currentPageCrypto());
    if (page) { setRepairError(page); return; }
    setBusy('repair');
    try {
      const changed = Boolean(repairChanges.relayUrl || repairChanges.lanUrl);
      await withLibraryDb(libraryId, (db) => repairLibrary(db, repairCode, configRelayUrl, { confirmChange: changed }));
      setRepairCode('');
      setRepairChanges({});
      setRepairOpen(false);
      setTargetVersion((v) => v + 1);
      notifyLibraryChanged();
      toast.success('Paired again', { description: 'Your tasks are kept. Edits made while offline are sent now.' });
    } catch (e) {
      setRepairError(e instanceof Error ? e.message : 'This device could not pair again');
    } finally {
      setBusy(null);
    }
  };

  /** Remove a lost device: a new key for the library. The new code is shown so the devices that stay can pair again. */
  const removeLost = async () => {
    if (!libraryId) return;
    const page = syncContextProblem(currentPageCrypto());
    if (page) { toast.error('The device could not be removed', { description: page }); return; }
    setBusy('remove');
    try {
      const { code } = await withLibraryDb(libraryId, (db) => removeDevice(db, { relayUrl: configRelayUrl }));
      setFreshCode(code);
      setRotated(true);
      setPairing(true);
      notifyLibraryChanged();
      toast.success('Device removed', { description: 'Pair your other devices with the new code. Until they do, they cannot sync.' });
    } catch (e) {
      // Nothing changed yet: ask for the emailed code and try again.
      if (e instanceof SignInNeededError) setSignInFor('remove');
      else toast.error('The device could not be removed', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  /** The sync service forgot this library: a fresh copy from this device's tasks, under a new code. */
  const syncAgain = async () => {
    if (!libraryId) return;
    setBusy('on');
    try {
      stopRelayEngine();
      const { code } = await withLibraryDb(libraryId, (db) => turnOnAgain(db, { relayUrl: configRelayUrl }));
      setFreshCode(code);
      setRotated(true);
      setPairing(true);
      notifyLibraryChanged();
      // The engine was stopped above and the library's mode has not changed: start over on a fresh one.
      window.location.reload();
    } catch (e) {
      if (e instanceof SignInNeededError) setSignInFor('again');
      else toast.error('Sync could not be turned on again', { description: e instanceof Error ? e.message : undefined });
      announceRestart(libraryId);
    } finally {
      setBusy(null);
    }
  };

  const signedIn = async (token: string) => {
    if (!libraryId || !target?.allowed) return;
    const why = signInFor;
    // Bound to the relay that issued it, so it is never handed to another.
    await withLibraryDb(libraryId, (db) => writeGateToken(db, token, target.url));
    setSignInFor(null);
    if (why === 'remove') await removeLost();
    else if (why === 'again') await syncAgain();
    else announceRestart(libraryId); // the leader picks up the token
  };

  const chooseForSignIn = async () => {
    if (!libraryId || !target) return;
    try {
      await withLibraryDb(libraryId, (db) => chooseRelayForSignIn(db, configRelayUrl, target.url));
    } catch (e) {
      toast.error('The address could not be chosen', { description: e instanceof Error ? e.message : undefined });
    }
    setTargetVersion((v) => v + 1);
  };

  const removeFromList = async (device: string) => {
    if (!libraryId) return;
    await withLibraryDb(libraryId, async (db) => removeListedDevice(db, await requireRelay(db, configRelayUrl), device));
    const engine = getActiveEngine();
    if (engine instanceof RelayDeviceEngine) await engine.retry();
  };

  const backupLine = backup ? statusLine(backup) : null;
  const backupsOk = backupLine?.tone === 'ok';

  const lanOnly = relayOn && relayEngine && Boolean(status.lanOnly);
  const devices = relayOn && relayEngine ? status.relay?.devices : undefined;

  return (
    <li
      data-mode="relay"
      className={`rounded-md border px-4 py-3 ${relayOn ? 'border-primary/35 bg-primary/[0.03]' : 'border-border/60'}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">Sync my devices</div>
          <div className="text-muted-foreground mt-0.5" style={{ fontSize: '13px' }}>
            {lanOnly
              ? 'This library syncs over your local network, not through the online service.'
              : 'Keep the same tasks on all your computers. Each device keeps its own copy, and changes are locked before they leave it, so nobody in between can read them.'}
          </div>
        </div>
        {relayOn ? (
          <StatusTag tone="accent" testId="relay-in-use">In use</StatusTag>
        ) : deviceMode && !turningOn ? (
          <Button size="sm" variant="outline" onClick={() => void start()}>Sync my devices</Button>
        ) : null}
      </div>

      {turningOn && !relayOn && (
        <div className="mt-4 space-y-4 border-t border-border/60 pt-4" data-testid="relay-turn-on">
          <div className="space-y-1.5">
            <label htmlFor="library-name" className="block text-sm font-medium text-foreground">Library name</label>
            <input
              id="library-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
            <p className="text-muted-foreground" style={{ fontSize: '12px' }}>Every device you add shows this name.</p>
          </div>

          {info && <p className="text-muted-foreground" style={{ fontSize: '13px' }} data-testid="sync-limits">{limitsText(info)}</p>}

          <div className="rounded-md border border-amber-700/30 bg-amber-50 px-3 py-2.5 dark:border-amber-400/30 dark:bg-amber-950/30" data-testid="relay-onboarding-warning">
            <p className="flex items-start gap-2 text-sm font-medium text-amber-900 dark:text-amber-200">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              Losing every device means losing your tasks
            </p>
            <p className="mt-1 pl-6 text-amber-900/90 dark:text-amber-200/90" style={{ fontSize: '13px' }}>
              Sync passes changes between your devices. It is not a backup, nobody else can read your tasks, and nobody
              can recover them for you. Keep a backup.
            </p>
            <p className="mt-2 pl-6 text-amber-900/90 dark:text-amber-200/90" style={{ fontSize: '13px' }}>
              {backupLine ? <>Backups: {backupLine.text} </> : null}
              {!backupsOk && (
                <Link href="/settings/backup" className="font-medium underline underline-offset-2">Set up backups</Link>
              )}
            </p>
          </div>

          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

          {info?.requireGate ? (
            <SignIn
              relayUrl={configRelayUrl}
              explain="Enter your email to start. You get a 6-digit code, and are asked only once."
              onToken={(token) => turnOn(token)}
              onCancel={() => setTurningOn(false)}
            />
          ) : (
            <div className="flex flex-wrap gap-2">
              {info ? (
                <Button size="sm" onClick={() => void turnOn()} disabled={busy !== null || !name.trim()}>
                  {busy === 'on' && <Loader2 className="animate-spin" />}Turn on sync
                </Button>
              ) : error ? (
                <Button size="sm" onClick={() => void start()}>Try again</Button>
              ) : (
                <p className="text-sm text-muted-foreground" role="status">Contacting the sync service…</p>
              )}
              <Button type="button" size="sm" variant="ghost" onClick={() => setTurningOn(false)}>Cancel</Button>
            </div>
          )}
        </div>
      )}

      {relayOn && libraryId && (
        <div className="mt-4 space-y-3 border-t border-border/60 pt-4">
          {freshCode && (
            <p className="text-sm text-foreground" role="status">
              {rotated
                ? 'Add your other devices again with the new code below. Until you do, they cannot sync.'
                : 'Sync is on. Use the code below to add your other devices.'}
            </p>
          )}
          {(signInFor || signInNeeded) && target ? (
            target.allowed ? (
              <div className="space-y-2">
                {!target.own && (
                  <p className="text-muted-foreground break-all" style={{ fontSize: '13px' }} data-testid="sign-in-address">
                    Your email is sent to {target.url}
                  </p>
                )}
                <SignIn
                  key={target.url}
                  relayUrl={target.url}
                  explain={signInFor === 'remove'
                    ? 'Removing a lost device needs your email once more.'
                    : 'Sign in again with your email to keep syncing. Your tasks are safe here.'}
                  onToken={(token) => signedIn(token)}
                  onCancel={() => setSignInFor(null)}
                />
              </div>
            ) : (
              <p className="text-sm text-foreground" data-testid="sign-in-blocked">
                This library syncs through <span className="break-all font-semibold">{target.url}</span>, which needs
                your email. To send it there, choose it under Advanced.
              </p>
            )
          ) : null}
          {pairing && !gone ? (
            <PairingCode
              key={freshCode ?? 'on-request'}
              initialCode={freshCode ?? undefined}
              load={() => withLibraryDb(libraryId, (db) => pairingCodeFor(db, configRelayUrl))}
              onClose={() => { setPairing(false); setFreshCode(null); }}
            />
          ) : gone ? (
            <div className="space-y-3" data-testid="pair-again">
              <p className="text-sm text-foreground">
                If another device has already turned sync on again, pair this one with its code. Otherwise turn sync on
                again here. Your tasks stay either way.
              </p>
              {!repairOpen ? (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setRepairOpen(true)}>Pair again</Button>
                  {!lanOnly && (
                    <Button size="sm" variant="outline" onClick={() => void syncAgain()} disabled={busy !== null}>
                      {busy === 'on' && <Loader2 className="animate-spin" />}Turn sync on again
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setConfirm('off')} disabled={busy !== null}>
                    {busy === 'off' && <Loader2 className="animate-spin" />}Turn off on this device
                  </Button>
                </div>
              ) : (
                <form
                  className="space-y-3"
                  method="post"
                  action="#"
                  onSubmit={(e) => { e.preventDefault(); void checkRepairCode(); }}
                >
                  <div className="space-y-1.5">
                    <label htmlFor="repair-code" className="block text-sm font-medium text-foreground">Pairing code</label>
                    <input
                      id="repair-code"
                      value={repairCode}
                      onChange={(e) => setRepairCode(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 font-mono text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    />
                  </div>
                  {repairError && <p className="text-sm text-destructive" role="alert">{repairError}</p>}
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" size="sm" disabled={busy !== null || !repairCode.trim()}>Continue</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => { setRepairOpen(false); setRepairError(null); }}>Cancel</Button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setPairing(true)}>
                <QrIcon />Add another device
              </Button>
              {!lanOnly && (
                <Button size="sm" variant="ghost" onClick={() => setConfirm('remove')} disabled={busy !== null}>
                  {busy === 'remove' && <Loader2 className="animate-spin" />}Remove a lost device
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setConfirm('off')} disabled={busy !== null}>
                {busy === 'off' && <Loader2 className="animate-spin" />}Turn off on this device
              </Button>
            </div>
          )}
          {devices && !gone && <DeviceList devices={devices} onRemove={removeFromList} />}
          {!lanOnly && (!gone || signInBlocked) && (
            <details className="text-sm" data-testid="sync-advanced">
              <summary className="cursor-pointer text-muted-foreground">Advanced</summary>
              <div className="mt-2 space-y-2">
                <p className="text-muted-foreground" style={{ fontSize: '13px' }}>
                  Sync service (relay): <span className="break-all">{host}</span>
                </p>
                {signInBlocked && (
                  <Button size="sm" variant="outline" onClick={() => setConfirm('sign-in')}>Sign in to {host}</Button>
                )}
                {!gone && (
                  <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setConfirm('delete')} disabled={busy !== null}>
                    {busy === 'delete' && <Loader2 className="animate-spin" />}Delete the copy on the sync service
                  </Button>
                )}
              </div>
            </details>
          )}
        </div>
      )}

      <AlertDialog open={confirm === 'off'} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off sync on this device?</AlertDialogTitle>
            <AlertDialogDescription>
              {gone ? (
                <>
                  This device stops syncing and forgets the library key. Every task stays here. To sync again, turn
                  sync on, then add your other devices with its code.
                </>
              ) : (
                <>
                  This device stops syncing and forgets the library key. Every task stays here, and your other devices
                  keep syncing with each other. To sync again later you need a code from one of them: if this is your
                  only device, keep a backup.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void turnOff()}>Turn off</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm === 'remove'} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove a lost device?</AlertDialogTitle>
            <AlertDialogDescription>
              The library gets a new key, and a new code is shown next. Devices that stay must pair again with that code
              before they can sync. A removed device cannot read what changes after this.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void removeLost()}>Remove device</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm === 'sign-in'} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send your email to this address?</AlertDialogTitle>
            <AlertDialogDescription>
              Your email address and the sign-in code will be sent to <span className="font-semibold break-all">{target?.url}</span>.
              Only continue if you know who runs it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void chooseForSignIn()}>Use this address</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm === 'repair'} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Pair this device again?</AlertDialogTitle>
            <AlertDialogDescription>
              This device takes the library key from the code. Every task stays here, and edits made while offline are sent again.
              {repairChanges.relayUrl && (
                <> The code names a different sync address, and this library will sync through <span className="font-semibold break-all">{repairChanges.relayUrl}</span>.</>
              )}
              {repairChanges.lanUrl && (
                <> The code adds the local network host <span className="font-semibold">{repairChanges.lanUrl.replace(/^http:\/\//, '')}</span>, which keeps a copy of your tasks and syncs over your Wi-Fi.</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void repair()}>Pair again</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm === 'delete'} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the copy on the sync service?</AlertDialogTitle>
            <AlertDialogDescription>
              The sync service deletes what it holds of “{libraryName}”. Your other devices stop syncing and will say it
              no longer has this library. The tasks already on each device stay there. This device stops
              syncing too.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction className={buttonVariants({ variant: 'destructive' })} onClick={() => void deleteCopy()}>
              Delete the copy
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
