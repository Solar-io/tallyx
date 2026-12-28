'use client';

import { useEffect, useRef, useState } from 'react';
import { logEvent } from '@/lib/log/appLog';
import { useReportHold } from '@/lib/report/hold';
import { watchSync } from '@/lib/log/watch';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { setNewTaskDraftOwner } from '@/lib/noteDrafts';
import { useAccount } from '@/hooks/useCurrentUser';
import { LocalStore } from '@/lib/localdb/store';
import { SyncEngine, fetchFeedPage, setActiveEngine } from '@/lib/localdb/engine';
import { BackupManager, setActiveBackupManager } from '@/lib/backup/manager';
import { DeviceStore } from '@/lib/localdb/device/store';
import { DeviceEngine } from '@/lib/localdb/device/engine';
import { RelayDeviceEngine } from '@/lib/devsync/engine';
import { isSyncedLibrary } from '@/lib/devsync/store';
import { getLoadedConfig } from '@/lib/config/tallyxConfig';
import { startLocalReminders, type LocalReminders } from '@/lib/reminders/local';
import { notifyLibraryChanged } from '@/lib/localdb/device/libraryEvents';
import { takeBringMessage } from '@/lib/devsync/bringNote';
import { resumePendingJoin } from '@/lib/devsync/resumeJoin';
import { KEEP_OPEN } from '@/lib/devsync/joinStatus';
import { listLibraries } from '@/lib/localdb/device/meta';

/**
 * Starts the local-copy sync for the signed-in account (OFFLINE_FIRST_WEB_PLAN Phase 2).
 *
 * The store is keyed by the account id, so signing in as someone else opens a different
 * database; the previous account's engine is stopped and unset first. React Query's cache is
 * NOT keyed by account, so it is cleared whenever the account changes: one account's cached
 * rows must never render for another. Until the first full pull completes the views keep reading the REST endpoints.
 */
export function LocalSyncProvider() {
  const account = useAccount();
  const { accountId } = account;
  const mode = account.status === 'app' ? account.mode : undefined;
  // Turning relay on or off swaps the engine of the same library (plain device <-> relay).
  const relay = account.status === 'app' ? Boolean(account.relay) : false;
  const queryClient = useQueryClient();
  const lastAccountId = useRef<string | null>(null);
  // Thrown while rendering, so the recovery screen (app/error.tsx) takes over instead of an endless loader.
  const [openFailure, setOpenFailure] = useState<unknown>(null);
  const reportHeld = useReportHold();
  const unwatch = useRef<(() => void) | null>(null);

  // Runs before the sync effect below. A transient null (session loading or expired) keeps the
  // remembered account, so A -> null -> B still counts as a switch.
  useEffect(() => {
    if (!accountId) return;
    if (lastAccountId.current && lastAccountId.current !== accountId) queryClient.clear();
    lastAccountId.current = accountId;
    setNewTaskDraftOwner(accountId);
  }, [accountId, queryClient]);

  useEffect(() => {
    if (!accountId || mode !== 'device' || typeof indexedDB === 'undefined') return;

    // Device library (no server): read and write the local database only. The engine is published
    // once the library is ready, and AuthGate renders the app after that.
    const libraryId = accountId.slice('lib-'.length);
    const store = new DeviceStore(libraryId);
    const KEYS = ['tasks', 'categories', 'tags', 'subtasks'];
    const invalidate = () => { for (const key of KEYS) void queryClient.invalidateQueries({ queryKey: [key] }); };
    const backups = new BackupManager(store);
    let reminders: LocalReminders | null = null;
    const onChanged = () => { invalidate(); backups.schedule(); reminders?.poke(); };
    let engine: DeviceEngine = new DeviceEngine(store, onChanged);
    let disposed = false;
    // A join can wait a long time for the other device: stop it with this effect.
    const joining = new AbortController();
    let told = false;
    const onWaiting = () => {
      if (told) return;
      told = true;
      toast.info(KEEP_OPEN, { description: 'Your tasks arrive here when it sends them.' });
    };
    void listLibraries().then((libs) => store.init({ samples: libs.find((l) => l.libraryId === libraryId)?.samples })).then(async () => {
      if (disposed) return;
      // A library that syncs by relay (it has a `ds.state` row) gets the relay engine; every other
      // device library keeps the plain one, which never touches the network.
      if (await isSyncedLibrary(store.deviceDb)) engine = new RelayDeviceEngine(store, onChanged, { relayUrl: getLoadedConfig().relay?.url });
      if (disposed) return;
      setActiveBackupManager(backups);
      setActiveEngine(engine);
      unwatch.current = watchSync(engine);
      engine.start();
      void backups.start();
      reminders = startLocalReminders(engine);
      // What "Bring" added beside the tasks, said once in the library it went into.
      void takeBringMessage(store.deviceDb).then((message) => {
        if (message) toast.info(message, { duration: 20_000 });
      }).catch((error: unknown) => logEvent('open-failed', { error }));
      // A join whose download was interrupted resumes from its committed cursor; the library in
      // use stays active until the download ends, then the app switches to the joined one.
      void resumePendingJoin(getLoadedConfig().relay?.url, { signal: joining.signal, onWaiting }).then((joined) => {
        if (joined && !disposed) {
          toast.success('Your library finished downloading');
          notifyLibraryChanged();
        }
      });
    }).catch((error: unknown) => {
      if (disposed) return;
      logEvent('open-failed', { error });
      setOpenFailure(error ?? new Error('open failed'));
    });
    return () => {
      disposed = true;
      unwatch.current?.();
      joining.abort();
      reminders?.stop();
      engine.stop();
      backups.stop();
      setActiveEngine(null);
      setActiveBackupManager(null);
      store.db.close();
    };
  }, [accountId, mode, relay, queryClient]);

  useEffect(() => {
    if (!accountId || mode === 'device' || typeof indexedDB === 'undefined') return;

    const store = new LocalStore(accountId, fetchFeedPage);
    const KEYS = ['tasks', 'categories', 'tags', 'subtasks'];
    const invalidate = () => {
      for (const key of KEYS) void queryClient.invalidateQueries({ queryKey: [key] });
    };
    // A query's first fetch cannot be cancelled by invalidation (React Query returns the
    // in-flight promise when the query has no data yet). Views that began on the server
    // before this account was known therefore wait for those fetches to land, then re-read
    // the local copy.
    let disposed = false;
    const refresh = async () => {
      for (let i = 0; i < 50 && !disposed; i++) {
        if (queryClient.isFetching({ predicate: (q) => KEYS.includes(String(q.queryKey[0])) }) === 0) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!disposed) invalidate();
    };
    // Desktop backup folder (Phase 3): a snapshot a few seconds after the copy changes.
    const backups = new BackupManager(store);
    setActiveBackupManager(backups);
    const engine = new SyncEngine(store, () => { void refresh(); backups.schedule(); }, {
      // A queued write the server refused, or whose target was deleted elsewhere: tell the user once.
      onNotice: (n) => { if (n.kind === 'dropped') toast.error(n.message); else toast.warning(n.message); },
    });
    setActiveEngine(engine);
    // A copy completed in an earlier session is usable at once (and offline): views that
    // already fetched from the server before this account was known re-read it now.
    void store.isReady().then((ready) => { if (ready) void refresh(); }).catch((error: unknown) => {
      if (disposed) return;
      // The views still read from the server, so the app works; only offline use is lost.
      logEvent('offline-copy-failed', { error });
      toast.error('The offline copy on this device could not be read', {
        description: 'Tallyx still works while you are online. Use Start clean under Settings > Help to rebuild it.',
      });
    });
    const stopWatching = watchSync(engine);
    // The copy now holds unsent edits, so the engine asks the browser not to evict it
    // (navigator.storage.persist) when the first write is queued, not at boot.
    engine.start();
    void backups.start();

    return () => {
      disposed = true;
      stopWatching();
      engine.stop();
      backups.stop();
      setActiveEngine(null);
      setActiveBackupManager(null);
      store.db.close();
    };
  }, [accountId, mode, queryClient]);

  // The recovery screen replaces everything: not under a report being written.
  if (openFailure && !reportHeld) throw openFailure;
  return null;
}
