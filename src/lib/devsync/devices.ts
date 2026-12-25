import {
  RelayClient, applyLocalWrite, deriveKeys, reviveState, type FetchLike, type RecordState,
} from './core';
import type { TallyxDeviceDb } from '@/lib/localdb/device/db';
import { validateRelayUrl } from './pairing';
import { DEVICES, SCHEMA, valuesOf } from './schema';
import { persistedOf, readLibraryKey, readStateRow, stateRowOf, syncTables } from './store';
import { txLockName, withLock } from './locks';

/**
 * The devices of a library. The relay knows only random ids; each device writes its own name as a
 * synced record, so names are encrypted like every task.
 */

export interface ListedDevice {
  device: string;
  /** Absent until that device's name has arrived here. */
  name?: string;
  seenAt: number;
  /** Changes it has not saved yet. */
  pending: number;
  self: boolean;
}

export function guessDeviceName(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows PC' : /Linux/.test(ua) ? 'Linux PC' : 'Computer';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${browser} on ${os}` : os;
}

/** Write this device's name record, once. A library that does not sync is left alone. */
export async function ensureDeviceName(db: TallyxDeviceDb, name: string = guessDeviceName(), now: () => number = Date.now): Promise<void> {
  await withLock(txLockName(db.libraryId), () => db.transaction('rw', syncTables(db), async () => {
    const row = await readStateRow(db);
    if (!row || (await db.ds_records.get([DEVICES, row.device]))) return;
    const p = persistedOf(row, reviveState({ v: 1, colls: {} as Record<string, Record<string, RecordState>> }));
    applyLocalWrite(p, SCHEMA, [{ type: 'create', coll: DEVICES, id: row.device, fields: { name } }], now());
    await db.ds.put({ key: 'state', value: stateRowOf(p, row.version + 1) });
    await db.ds_records.put({ coll: DEVICES, id: row.device, rec: p.state.colls[DEVICES]![row.device]! });
  }));
}

/** Names the relay's list with what this device has of each, and marks this device. */
export async function nameDevices(
  db: TallyxDeviceDb, list: Array<{ device: string; seenAt: number; pending: number }>,
): Promise<ListedDevice[]> {
  const self = (await readStateRow(db))?.device;
  return Promise.all(list.map(async (d) => {
    const name = valuesOf((await db.ds_records.get([DEVICES, d.device]))?.rec).name;
    return {
      device: d.device, seenAt: d.seenAt, pending: d.pending, self: d.device === self,
      ...(typeof name === 'string' && name ? { name } : {}),
    };
  }));
}

async function client(db: TallyxDeviceDb, relayUrl: string, fetchImpl?: FetchLike): Promise<RelayClient> {
  const key = await readLibraryKey(db);
  if (!key) throw new Error('This library does not sync');
  return new RelayClient({
    baseUrl: validateRelayUrl(relayUrl), keys: await deriveKeys(key), ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}

/** The relay's device list. Works for a device refused for being one too many. */
export async function listDevices(db: TallyxDeviceDb, relayUrl: string, fetchImpl?: FetchLike): Promise<ListedDevice[]> {
  const res = await (await client(db, relayUrl, fetchImpl)).listDevices();
  const devices = (res.body as { devices?: unknown } | null)?.devices;
  if (res.status !== 200 || !Array.isArray(devices)) throw new Error(`The sync service did not list the devices (${res.status})`);
  return nameDevices(db, devices);
}

/**
 * Take a device off the relay's list, which frees its place. Not revocation: a device that still
 * has the key can come back ("Remove a lost device" changes the key).
 */
export async function removeListedDevice(db: TallyxDeviceDb, relayUrl: string, device: string, fetchImpl?: FetchLike): Promise<void> {
  const res = await (await client(db, relayUrl, fetchImpl)).removeDevice(device);
  if (res.status !== 200) throw new Error(`The sync service did not remove the device (${res.status})`);
}
