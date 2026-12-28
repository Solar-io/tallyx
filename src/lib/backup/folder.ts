import {
  DATED_PATTERN,
  LIVE_NAME,
  backupFileName,
  buildBackup,
  contentKey,
  ownRowCount,
  parseBackup,
  planPrune,
  type BackupFile,
  type BackupRows,
} from './snapshot';

/**
 * Writing snapshots into a directory. The same code serves a folder the user picked
 * (File System Access API) and the browser's private storage (OPFS), because both hand out
 * FileSystemDirectoryHandle objects. Only the subset below is used, so tests can pass a fake.
 */
export interface FileLike { getFile(): Promise<{ text(): Promise<string> }>; createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }> }
export interface DirLike {
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileLike>;
  removeEntry(name: string): Promise<void>;
  entries(): AsyncIterable<[string, { kind: string }]>;
}

export async function writeText(dir: DirLike, name: string, text: string): Promise<void> {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(text);
  await w.close();
}

async function readText(dir: DirLike, name: string): Promise<string | null> {
  try {
    return await (await (await dir.getFileHandle(name)).getFile()).text();
  } catch {
    return null;
  }
}

/** Dated snapshot names in the folder, newest first. Other files are never listed. */
export async function listBackupNames(dir: DirLike): Promise<string[]> {
  const names: string[] = [];
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind === 'file' && DATED_PATTERN.test(name)) names.push(name);
  }
  return names.sort().reverse();
}

export async function readBackupText(dir: DirLike, name: string): Promise<string | null> {
  return readText(dir, name);
}

export interface RunResult {
  wrote: boolean;
  name?: string;
  pruned: string[];
}

/**
 * Write a snapshot of `rows` unless the folder already holds the same content.
 *
 * "Same content" is judged against tallyx-live.json as it is ON DISK (parsed and re-encoded),
 * not against a copy in memory, so a second tab, a reload or a restart cannot write a
 * duplicate. `force` skips that check (the safety copy before a restore). Retention runs only
 * after a write.
 */
export async function runBackup(
  dir: DirLike,
  rows: BackupRows,
  now: Date,
  opts: { force?: boolean } = {},
): Promise<RunResult> {
  const backup = buildBackup(rows, now);
  if (!opts.force) {
    const live = await readText(dir, LIVE_NAME);
    if (live !== null) {
      try {
        if (contentKey(JSON.parse(live) as BackupFile) === contentKey(JSON.parse(JSON.stringify(backup)))) {
          return { wrote: false, pruned: [] };
        }
      } catch {
        // unreadable live file: write a fresh snapshot
      }
    }
  }
  const text = JSON.stringify(backup);
  const name = backupFileName(now);
  await writeText(dir, name, text);
  await writeText(dir, LIVE_NAME, text);
  const pruned = await prune(dir, now);
  return { wrote: true, name, pruned };
}

/**
 * The files retention must not take from `doomed`: the newest of the most complete snapshots (a
 * lost database followed by a few new tasks must not age the full backup out), and any that
 * could not be read just now.
 */
async function protectedNames(dir: DirLike, doomed: string[]): Promise<Set<string>> {
  const keep = new Set<string>();
  let best: string | null = null;
  let most = 0;
  for (const name of await listBackupNames(dir)) {
    const text = await readText(dir, name);
    if (text === null) {
      if (doomed.includes(name)) keep.add(name);
      continue;
    }
    try {
      const count = ownRowCount(parseBackup(text));
      if (count > most) [best, most] = [name, count];
    } catch {
      // damaged: nothing to protect
    }
  }
  if (best) keep.add(best);
  return keep;
}

/** Delete what retention says to. Only files matching the dated pattern are ever touched. */
export async function prune(dir: DirLike, now: Date): Promise<string[]> {
  const gone: string[] = [];
  try {
    const names: string[] = [];
    for await (const [name] of dir.entries()) names.push(name);
    const doomed = planPrune(names, now);
    if (!doomed.length) return gone;
    const keep = await protectedNames(dir, doomed);
    for (const name of doomed) {
      if (keep.has(name)) continue;
      try { await dir.removeEntry(name); gone.push(name); } catch { /* keep going */ }
    }
  } catch {
    // retention is best effort; the backup itself was written
  }
  return gone;
}
