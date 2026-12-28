/**
 * "Sync through this Mac": the hosting computer's library (src/lib/devsync/host.ts) and the engine
 * that runs its host. The first block uses a stand-in for the Mac app's host control and runs
 * anywhere. The second runs the REAL host program and needs it built:
 *
 *   swift build -c release --package-path desktop/lanhost --scratch-path /tmp/yx-lanes/lanhost
 *   TALLYX_LANHOST_BIN=/tmp/yx-lanes/lanhost/release/tallyx-lanhost npx vitest run tests/unit/devsync-machost.test.ts
 */
import 'fake-indexeddb/auto';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createId } from '@paralleldrive/cuid2';
import { RelayClient, deriveKeys, generateLibraryKey } from '@/lib/devsync/core';
import { RelayDeviceEngine } from '@/lib/devsync/engine';
import { OtherHostError, setHostOrigins, turnOffHosting, turnOnHosting, webOrigin, WebAddressError } from '@/lib/devsync/host';
import { beginJoin, completeJoin, runJoin } from '@/lib/devsync/join';
import { readPairingCode } from '@/lib/devsync/pairing';
import { turnOffRelay } from '@/lib/devsync/relay';
import { SHARING_OFF } from '@/lib/devsync/hostWords';
import { readLanHost, readLanUrl, readLibraryKey, readRelayUrl, writeLanUrl, writeRelayUrl } from '@/lib/devsync/store';
import { pairingCodeFor } from '@/components/settings/relay/libraryActions';
import { commitDeviceOps } from '@/lib/localdb/device/commit';
import { DEVICE_USER_ID, TallyxDeviceDb } from '@/lib/localdb/device/db';
import { updateLibrary } from '@/lib/localdb/device/meta';
import { DeviceStore } from '@/lib/localdb/device/store';
import type { LanHostControl } from '@/lib/desktop/lanHost';
import type { Op } from '@/lib/localdb/outbox';
import { SyncDevice, completeTask, createTask, deleteTask, patchTask } from '../helpers/devsyncDevice';

const stores: DeviceStore[] = [];
const engines: RelayDeviceEngine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.stop();
  for (const s of stores.splice(0)) s.db.close();
});

async function library(title?: string): Promise<DeviceStore> {
  const store = new DeviceStore(createId());
  await store.init();
  stores.push(store);
  if (title) await commitDeviceOps(store.deviceDb, [createTask(createId(), { title })], DEVICE_USER_ID);
  return store;
}

/** Stands in for the Mac app: records what the page asks of it. */
function fakeControl(port = 4000) {
  const calls: string[] = [];
  const control: LanHostControl = {
    start: async (o) => { calls.push(`start ${o.port}`); return { port: o.port || port, name: 'Test-Mac.local' }; },
    stop: async () => { calls.push('stop'); },
    remove: async () => { calls.push('remove'); },
  };
  return { control, calls };
}

describe('turning a computer into the host', () => {
  it('a library that does not sync gets a key, no relay, and a code that names this computer, not loopback', async () => {
    const { deviceDb } = await library('kept');
    const { control, calls } = fakeControl();
    await turnOnHosting(deviceDb, control, { name: 'Home' });
    expect(calls).toEqual(['start 0']);
    expect(await readRelayUrl(deviceDb)).toBeUndefined();
    expect(await readLanUrl(deviceDb)).toBe('http://127.0.0.1:4000');
    const code = await pairingCodeFor(deviceDb, 'https://relay.example.test');
    const read = await readPairingCode(code, undefined);
    expect(read.lanUrl).toBe('http://test-mac.local:4000');
    expect(read.relayUrl).toBeUndefined();
    expect(Array.from(read.key)).toEqual(Array.from((await readLibraryKey(deviceDb))!));
  });

  it('off keeps the key and the port, so on again serves the same code; no code carries loopback meanwhile', async () => {
    const { deviceDb } = await library();
    const { control, calls } = fakeControl();
    await turnOnHosting(deviceDb, control);
    const code = await pairingCodeFor(deviceDb, undefined);
    await turnOffHosting(deviceDb, control);
    expect(await readLanUrl(deviceDb)).toBeUndefined();
    expect((await readLanHost(deviceDb))?.on).toBe(false);
    await turnOnHosting(deviceDb, control);
    expect(calls).toEqual(['start 0', 'stop', 'start 4000']);
    expect(await pairingCodeFor(deviceDb, undefined)).toBe(code);
  });

  it('nothing changes when the listener cannot start', async () => {
    const { deviceDb } = await library();
    const control: LanHostControl = { ...fakeControl().control, start: async () => { throw new Error('no'); } };
    await expect(turnOnHosting(deviceDb, control)).rejects.toThrow('no');
    expect(await deviceDb.ds.count()).toBe(0);
  });

  it('a library that joined another host cannot host', async () => {
    const { deviceDb } = await library();
    await writeLanUrl(deviceDb, 'http://10.0.1.9:8765');
    const { control, calls } = fakeControl();
    await expect(turnOnHosting(deviceDb, control)).rejects.toBeInstanceOf(OtherHostError);
    expect(calls).toEqual([]);
  });

  it('turning sync off altogether deletes the host copy', async () => {
    const { deviceDb } = await library();
    const { control } = fakeControl();
    await turnOnHosting(deviceDb, control);
    const remove = vi.fn(async (_: string, __?: unknown) => {});
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke: remove } });
    vi.stubGlobal('navigator', { ...navigator, userAgent: 'Macintosh', locks: navigator.locks });
    try {
      const { mailboxId } = await deriveKeys((await readLibraryKey(deviceDb))!);
      await turnOffRelay(deviceDb);
      expect(remove.mock.calls).toEqual([['lan_host_remove', { mailboxId }]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('nothing secret goes to the address a code names: no registration, no delete, no key, sealed content', async () => {
    const owner = await library('a secret title');
    await turnOnHosting(owner.deviceDb, fakeControl().control);
    const key = (await readLibraryKey(owner.deviceDb))!;
    const keys = await deriveKeys(key);
    // Another computer's view of it: whoever answers at the address gets exactly this.
    const seen: string[] = [];
    const methods = new Set<string>();
    const impostor = async (url: string, init: { method: string; headers?: unknown; body?: unknown }) => {
      methods.add(init.method);
      seen.push(`${url} ${JSON.stringify(init.headers)} ${String(init.body ?? '')}`);
      const body = url.includes('/e?') ? { envelopes: [], cursor: 'aaaaaaaa.0', more: false, oldest: 'aaaaaaaa.0', gap: false, sinceSnapshot: 0, snapshotAt: null, now: Date.now() } : { error: 'no_snapshot' };
      return new Response(JSON.stringify(url.includes('/e?') || init.method === 'GET' ? body : { ok: true }), { status: url.includes('/snapshot') && init.method === 'GET' ? 404 : init.method === 'PUT' && url.includes('/e/') ? 201 : 200 });
    };
    await writeLanUrl(owner.deviceDb, 'http://impostor.local:4000');
    await writeRelayUrl(owner.deviceDb, null);
    await owner.deviceDb.ds.delete('lanHost');
    const engine = new RelayDeviceEngine(owner, () => {}, { relayUrl: undefined, lanFetch: impostor as never, debounceMs: 20 });
    engines.push(engine);
    engine.start();
    await vi.waitFor(() => expect([...methods].sort()).toEqual(['GET', 'PUT']), { timeout: 8000 });
    await vi.waitFor(() => expect(seen.some((r) => r.includes('/snapshot') && r.includes('"ct"'))).toBe(true), { timeout: 8000 });
    const wire = seen.join('\n');
    for (const secret of [keys.authKey, Buffer.from(key).toString('base64url'), 'a secret title']) expect(wire).not.toContain(secret);
  }, 30_000);

  it('the engine starts the host, stops it with itself, and says when sharing is off', async () => {
    const store = await library();
    const { control, calls } = fakeControl();
    await turnOnHosting(store.deviceDb, control);
    const engine = new RelayDeviceEngine(store, () => {}, { relayUrl: undefined, lanHost: control, lanFetch: async () => { throw new TypeError('down'); } });
    engines.push(engine);
    engine.start();
    await vi.waitFor(() => expect(calls).toEqual(['start 0', 'start 4000']), { timeout: 8000 });
    engine.stop();
    expect(calls).toEqual(['start 0', 'start 4000', 'stop']);

    await turnOffHosting(store.deviceDb, control);
    const off = new RelayDeviceEngine(store, () => {}, { relayUrl: undefined, lanHost: control });
    engines.push(off);
    off.start();
    await vi.waitFor(() => expect(off.status.lastError).toBe(SHARING_OFF), { timeout: 8000 });
    expect(off.status.state).toBe('stopped');
    expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(2);
  });
});

describe('web pages allowed to connect', () => {
  it('none by default; kept, as browsers send them, through off and on', async () => {
    const { deviceDb } = await library();
    const asked: (string[] | undefined)[] = [];
    const { control } = fakeControl();
    const spy: LanHostControl = { ...control, start: (o) => { asked.push(o.origins); return control.start(o); } };
    await turnOnHosting(deviceDb, spy);
    expect(asked).toEqual([[]]);
    expect((await readLanHost(deviceDb))!.origins).toBeUndefined();
    await setHostOrigins(deviceDb, ['https://Tasks.Example.test:443/', 'http://localhost:3000', 'https://tasks.example.test']);
    const kept = ['https://tasks.example.test', 'http://localhost:3000'];
    expect((await readLanHost(deviceDb))!.origins).toEqual(kept);
    await turnOffHosting(deviceDb, spy);
    await turnOnHosting(deviceDb, spy);
    expect(asked.at(-1)).toEqual(kept);
    expect((await readLanHost(deviceDb))!.origins).toEqual(kept);
  });

  it('only a bare web origin is taken', () => {
    for (const bad of ['', '*', 'null', 'tasks.example.test', 'https://tasks.example.test/app', 'https://*.example.test',
      'https://me@10.0.0.2', 'https://example.test?x=1', 'file:///tmp', 'tauri://localhost']) {
      expect(() => webOrigin(bad), bad).toThrow(WebAddressError);
    }
  });

  it('plain http only for this computer or its network', () => {
    for (const bad of ['http://public.example.test', 'http://public.example.test:3000', 'http://8.8.8.8', 'http://localhost.example.test', 'http://[2001:db8::1]']) {
      expect(() => webOrigin(bad), bad).toThrow(WebAddressError);
    }
    for (const good of ['https://public.example.test', 'http://localhost:3000', 'http://127.0.0.1:5350', 'http://192.168.1.20', 'http://study.local:8765', 'http://[::1]:8']) {
      expect(webOrigin(good)).toBe(good);
    }
  });

  it('a host that cannot start is asked again until it does, with the same port', async () => {
    const store = await library();
    await turnOnHosting(store.deviceDb, fakeControl().control);
    const asked: number[] = [];
    const control: LanHostControl = {
      ...fakeControl().control,
      start: async (o) => {
        asked.push(o.port);
        if (asked.length < 3) throw 'port 4000 is in use';
        return { port: o.port, name: 'Test-Mac.local' };
      },
    };
    const engine = new RelayDeviceEngine(store, () => {}, {
      relayUrl: undefined, lanHost: control, hostRetryMs: 30, lanFetch: async () => { throw new TypeError('down'); },
    });
    engines.push(engine);
    engine.start();
    await vi.waitFor(() => expect(engine.status.lastError).toContain('port 4000 is in use'), { timeout: 8000 });
    await vi.waitFor(() => expect(asked).toEqual([4000, 4000, 4000, 4000]), { timeout: 8000 });
    expect((await readLanHost(store.deviceDb))!.port).toBe(4000);
  });
});

const BIN = process.env.TALLYX_LANHOST_BIN;

describe.skipIf(!BIN)('with the real host program', () => {
  const data = mkdtempSync(path.join(tmpdir(), 'tallyx-lanhost-'));
  // Both computers are this one, so the name is loopback: this Mac's own .local name also resolves to
  // network addresses that its firewall blocks for an unsigned program. The name itself, and the
  // refusal to register from the network, are checked between two Macs, not here.
  const name = process.env.TALLYX_HOST_NAME ?? 'localhost';
  let child: ChildProcess | undefined;

  const end = async () => {
    const c = child;
    child = undefined;
    if (!c || c.exitCode !== null) return;
    const gone = new Promise((r) => c.once('exit', r));
    c.stdin!.end(); // how the app ends it, and how it ends when the app dies
    await gone;
  };
  // the same steps as desktop/src-tauri/src/lanhost.rs
  const control: LanHostControl = {
    start: async ({ mailboxId, authKey, port, origins = [] }) => {
      await end();
      const args = ['--data', path.join(data, mailboxId), '--port', String(port), ...origins.flatMap((o) => ['--origin', o])];
      child = spawn(BIN!, args, { stdio: ['pipe', 'pipe', 'inherit'] });
      child.stdin!.write(`${mailboxId} ${authKey}\n`);
      const line = await new Promise<string>((resolve, reject) => {
        createInterface({ input: child!.stdout! }).once('line', resolve);
        child!.once('exit', (c) => reject(new Error(`host exited ${c}`)));
      });
      if (!line.startsWith('listening ')) throw new Error(line);
      return { port: Number(line.split(' ')[1]), name };
    },
    stop: end,
    remove: end,
  };
  afterAll(async () => { await end(); rmSync(data, { recursive: true, force: true }); });

  const titles = async (db: TallyxDeviceDb) =>
    (await db.tasks.toArray()).filter((t) => !(t as { isSample?: boolean }).isSample)
      .map((t) => `${t.title}${(t as { isCompleted?: boolean }).isCompleted ? ' (done)' : ''}`).sort();

  it('two computers converge on add, edit, complete and delete, both ways, through quit and relaunch of both', async () => {
    const host = await library();
    await turnOnHosting(host.deviceDb, control, { name: 'Home' });
    const code = await pairingCodeFor(host.deviceDb, undefined);
    const { port } = (await readLanHost(host.deviceDb))!;
    expect((await readPairingCode(code, undefined)).lanUrl).toBe(`http://${name.toLowerCase()}:${port}`);

    const run = (store: DeviceStore) => {
      const e = new RelayDeviceEngine(store, () => {}, { relayUrl: undefined, lanHost: control, debounceMs: 20, pollMs: 200 });
      engines.push(e);
      e.start();
      return e;
    };
    let a = run(host);

    // The second computer joins with the code, by the app's own join. Both live in this one process,
    // so the registry is told to forget that the host's library holds this mailbox.
    await updateLibrary(host.libraryId, { mailboxId: undefined });
    const begun = await beginJoin(code, { ownRelayUrl: undefined });
    expect(begun.kind).toBe('joined');
    await runJoin(begun.libraryId, { ownRelayUrl: undefined });
    await completeJoin(begun.libraryId);
    const other = new DeviceStore(begun.libraryId);
    await other.init({ samples: false });
    stores.push(other);
    let b = run(other);

    const write = async (store: DeviceStore, engine: RelayDeviceEngine, ops: Op[]) => {
      await commitDeviceOps(store.deviceDb, ops, DEVICE_USER_ID);
      await engine.kick('write');
    };
    const both = async (expected: string[]) => {
      await vi.waitFor(async () => {
        expect(await titles(host.deviceDb)).toEqual(expected);
        expect(await titles(other.deviceDb)).toEqual(expected);
      }, { timeout: 15_000, interval: 100 });
    };

    await write(host, a, [createTask('h1', { title: 'host one' }), createTask('h2', { title: 'host two' }), createTask('h3', { title: 'host three' })]);
    await write(other, b, [createTask('o1', { title: 'other one' }), createTask('o2', { title: 'other two' }), createTask('o3', { title: 'other three' })]);
    await both(['host one', 'host three', 'host two', 'other one', 'other three', 'other two']);

    // each side edits, completes and deletes the OTHER side's tasks
    await write(host, a, [patchTask('o1', { title: 'other one, edited on host' }), completeTask('o2', true), deleteTask('o3')]);
    await write(other, b, [patchTask('h1', { title: 'host one, edited on other' }), completeTask('h2', true), deleteTask('h3')]);
    const after = ['host one, edited on other', 'host two (done)', 'other one, edited on host', 'other two (done)'];
    await both(after);

    // Quit both. The host program ends with its app.
    a.stop();
    b.stop();
    await vi.waitFor(() => expect(child).toBeUndefined());

    // The other computer is used while the host is closed, then the host comes back.
    b = run(other);
    await write(other, b, [createTask('o4', { title: 'made while the host was closed' })]);
    a = run(host);
    await write(host, a, [createTask('h4', { title: 'host after relaunch' })]);
    await both(['host after relaunch', 'host one, edited on other', 'host two (done)', 'made while the host was closed', 'other one, edited on host', 'other two (done)']);
    expect((await readLanHost(host.deviceDb))!.port).toBe(port);
  }, 60_000);

  it('lets in only the paired: no browser page, no unsigned or wrongly signed request, no new mailbox', async () => {
    const key = generateLibraryKey();
    const keys = await deriveKeys(key);
    const { port } = await control.start({ mailboxId: keys.mailboxId, authKey: keys.authKey, port: 0 });
    const base = `http://127.0.0.1:${port}`;
    const page = `/v1/m/${keys.mailboxId}/e?limit=10`;

    expect((await fetch(`${base}${page}`, { headers: { origin: 'http://evil.example' } })).status).toBe(403);
    expect((await fetch(`${base}/v1/info`, { headers: { origin: 'tauri://localhost' } })).headers.get('access-control-allow-origin')).toBe('tauri://localhost');
    expect((await fetch(`${base}${page}`)).status).toBe(401);
    const paired = await new RelayClient({ baseUrl: base, keys, lan: true }).getPage(null, 10);
    expect(paired.status).toBe(200);
    const forged = await new RelayClient({ baseUrl: base, keys: { ...keys, hmacKey: (await deriveKeys(generateLibraryKey())).hmacKey }, lan: true }).getPage(null, 10);
    expect(forged.status).toBe(401);

    const stranger = await deriveKeys(generateLibraryKey());
    expect((await new RelayClient({ baseUrl: base, keys: stranger }).register()).status).toBe(429);

    await control.stop();
    await expect(fetch(`${base}/v1/info`)).rejects.toThrow();
  }, 30_000);

  it('a listed web page gets in with the key only; every other page and library is refused', async () => {
    const keys = await deriveKeys(generateLibraryKey());
    const listed = 'https://tasks.example.test';
    const { port } = await control.start({ mailboxId: keys.mailboxId, authKey: keys.authKey, port: 0, origins: [listed] });
    const base = `http://127.0.0.1:${port}`;
    const page = `/v1/m/${keys.mailboxId}/e?limit=10`;
    const from = (origin: string) => (url: string, init: { method: string; headers: Record<string, string>; body?: string }) =>
      fetch(url, { ...init, headers: { ...init.headers, origin } });
    const preflight = (origin: string) => fetch(`${base}${page}`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET' } });

    const allowed = await preflight(listed);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(listed);
    expect((await new RelayClient({ baseUrl: base, keys, lan: true, fetch: from(listed) as never }).getPage(null, 10)).status).toBe(200);
    for (const other of ['https://evil.example.test', 'http://tasks.example.test', 'https://tasks.example.test:8443', 'null']) {
      const refused = await preflight(other);
      expect(refused.status, other).toBe(403);
      expect(refused.headers.get('access-control-allow-origin'), other).toBeNull();
      expect((await new RelayClient({ baseUrl: base, keys, lan: true, fetch: from(other) as never }).getPage(null, 10)).status, other).toBe(403);
    }
    // the listed page, without the key
    for (const [method, target] of [['GET', page], ['GET', `/v1/m/${keys.mailboxId}/snapshot`], ['DELETE', `/v1/m/${keys.mailboxId}`]]) {
      expect((await fetch(`${base}${target}`, { method, headers: { origin: listed } })).status, `${method} ${target}`).toBe(401);
    }
    // the listed page, with another library's key
    const other = new RelayClient({ baseUrl: base, keys: await deriveKeys(generateLibraryKey()), fetch: from(listed) as never });
    expect((await other.getPage(null, 10)).status).toBe(404);
    expect((await other.register()).status).toBe(429);
    await control.stop();
  }, 30_000);

  it('a saved port that is taken is an error, never another port', async () => {
    const keys = await deriveKeys(generateLibraryKey());
    for (const address of ['127.0.0.1', '0.0.0.0']) {
      const squatter = createServer();
      const port = await new Promise<number>((r) => squatter.listen(0, address, () => r((squatter.address() as { port: number }).port)));
      try {
        await expect(control.start({ mailboxId: keys.mailboxId, authKey: keys.authKey, port }), address).rejects.toThrow('port-busy');
      } finally {
        await new Promise((r) => squatter.close(r));
      }
      // free again: the same port is taken up
      expect((await control.start({ mailboxId: keys.mailboxId, authKey: keys.authKey, port })).port).toBe(port);
      await control.stop();
    }
  }, 30_000);

  it('turning hosting on again with its port taken changes nothing: the port is never replaced', async () => {
    const { deviceDb } = await library();
    await turnOnHosting(deviceDb, control);
    const { port } = (await readLanHost(deviceDb))!;
    await turnOffHosting(deviceDb, control);
    const squatter = createServer();
    await new Promise<void>((r) => squatter.listen(port, '0.0.0.0', () => r()));
    try {
      await expect(turnOnHosting(deviceDb, control)).rejects.toThrow('port-busy');
      expect(await readLanHost(deviceDb)).toEqual({ on: false, port, name });
      expect(await readLanUrl(deviceDb)).toBeUndefined();
    } finally {
      await new Promise((r) => squatter.close(r));
    }
    await turnOnHosting(deviceDb, control);
    expect((await readLanHost(deviceDb))!.port).toBe(port);
    await control.stop();
  }, 30_000);

  it('a captured request cannot be turned into a change: stale, altered and repeated writes, and old answers', async () => {
    type Sent = { url: string; init: { method: string; headers: Record<string, string>; body?: string } };
    const sent: Sent[] = [];
    const answers: string[] = [];
    const record = async (url: string, init: Sent['init']) => {
      sent.push({ url, init });
      const res = await fetch(url, init);
      if (init.method === 'GET') answers.push(await res.clone().text());
      return res;
    };
    const one = await SyncDevice.create('', { seedWith: async (d) => { await d.write([createTask('t1', { title: 'first' }), createTask('t2', { title: 'doomed' })]); } });
    const keys = await deriveKeys(await one.key());
    const { port } = await control.start({ mailboxId: keys.mailboxId, authKey: keys.authKey, port: 0 });
    const base = `http://127.0.0.1:${port}`;
    const two = await SyncDevice.create('', { key: await one.key(), lanUrl: base });
    one.lanUrl = base;
    one.lanFetchImpl = record as never;
    two.lanFetchImpl = record as never;
    try {
      await one.sync();
      await two.sync();
      const early = { writes: sent.filter((r) => r.init.method === 'PUT'), answers: [...answers] };
      expect(early.writes.length).toBeGreaterThanOrEqual(2); // an envelope and a snapshot

      await one.write([patchTask('t1', { title: 'second' }), deleteTask('t2')]);
      await one.sync();
      await two.sync();
      const state = async (d: SyncDevice) => (await d.tasks()).map((t) => t.title).sort();
      expect(await state(two)).toEqual(['second']);
      const reader = new RelayClient({ baseUrl: base, keys, lan: true });
      const stored = async () => (await reader.getPage(null, 500)).body.envelopes.length;
      const count = await stored();

      // Repeated exactly, within the time window: the envelope is a duplicate. The snapshot is the one
      // already stored (an older one is refused, devsync's own tests), so nothing changes either.
      const replies: string[] = [];
      for (const w of early.writes) {
        const res = await fetch(w.url, w.init);
        replies.push(`${w.url.includes('/snapshot') ? 'snapshot' : 'envelope'} ${res.status} ${JSON.stringify(await res.json())}`);
      }
      expect([...new Set(replies)].sort()).toEqual(['envelope 200 {"ok":true,"dup":true}', 'snapshot 200 {"ok":true}']);
      expect(await stored()).toBe(count);
      const newcomer = await SyncDevice.create('', { key: await one.key(), lanUrl: base });
      try {
        await newcomer.sync();
        expect(await state(newcomer)).toEqual(['second']);
      } finally {
        newcomer.close();
      }

      // Altered, it no longer matches its signature.
      const env = early.writes.find((w) => w.url.includes('/e/'))!;
      const altered = await fetch(env.url, { ...env.init, body: env.init.body!.replace('"ct":"', '"ct":"AAAA') });
      expect([altered.status, (await altered.json()).error]).toEqual([401, 'bad_sig']);

      // Signed more than five minutes ago, it is refused. (The first answer: a client would then re-sign.)
      const first: number[] = [];
      const late = new RelayClient({
        baseUrl: base, keys, lan: true, now: () => Date.now() - 6 * 60_000,
        fetch: (async (url: string, init: Sent['init']) => { const res = await fetch(url, init); first.push(res.status); return res; }) as never,
      });
      await late.putEnvelope('AAAAAAAA', 1, env.init.body!);
      expect(first[0]).toBe(401);
      expect(await stored()).toBe(count);

      // Whoever answers in the host's place can only repeat what it once saw. Old envelopes and an
      // old snapshot, served again, neither undo the edit nor bring the deleted task back.
      const oldEnvelopes = early.writes.filter((w) => w.url.includes('/e/')).map((w) => JSON.parse(w.init.body!));
      const oldSnapshot = early.writes.find((w) => w.url.includes('/snapshot'))!.init.body!;
      let gap = true;
      const served = new Set<string>();
      two.restart();
      two.lanFetchImpl = (async (url: string, init: Sent['init']) => {
        if (init.method !== 'GET') return new Response('{"ok":true}', { status: url.includes('/snapshot') ? 200 : 201 });
        if (url.endsWith('/v1/info')) return new Response('{}');
        if (url.includes('/snapshot')) { served.add('snapshot'); return new Response(oldSnapshot); }
        served.add(gap ? 'gap' : 'envelopes');
        const page = { envelopes: gap ? [] : oldEnvelopes, cursor: 'bbbbbbbb.9', more: false, oldest: 'bbbbbbbb.0', gap, sinceSnapshot: 0, snapshotAt: Date.now(), now: Date.now() };
        gap = false;
        return new Response(JSON.stringify(page));
      }) as never;
      await two.sync();
      await two.sync();
      expect([...served].sort()).toEqual(['envelopes', 'gap', 'snapshot']);
      expect(await state(two)).toEqual(['second']);
    } finally {
      one.close();
      two.close();
      await control.stop();
    }
  }, 30_000);

  // The iPhone app (Debug, in a simulator, driven by its SimHarness) joins this host with the code.
  //   IOS_SIM_LANE=/tmp/yx-lanes/machost-ios scripts/ios-sim-harness.sh up --build
  //   TALLYX_SIM_DIR=/tmp/yx-lanes/machost-ios/sim TALLYX_LANHOST_BIN=... npx vitest run ... -t iPhone
  it.skipIf(!process.env.TALLYX_SIM_DIR)('an iPhone joins with the code and both converge', async () => {
    const dir = process.env.TALLYX_SIM_DIR!;
    let sent = 0;
    const phone = async (command: Record<string, unknown>) => {
      appendFileSync(path.join(dir, 'cmd.jsonl'), `${JSON.stringify(command)}\n`);
      const n = ++sent;
      await vi.waitFor(() => expect(readFileSync(path.join(dir, 'results.log'), 'utf8').split('\n').find((l) => l.startsWith(`${n} `)))
        .toBe(`${n} ${command.op} ok`), { timeout: 60_000, interval: 200 });
    };
    const phoneTasks = () => (JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).tasks as Array<{ title: string; completed: boolean }>)
      .map((t) => `${t.title}${t.completed ? ' (done)' : ''}`).sort();
    const store = await library('on the Mac');
    await turnOnHosting(store.deviceDb, control);
    const code = await pairingCodeFor(store.deviceDb, undefined);
    const engine = new RelayDeviceEngine(store, () => {}, { relayUrl: undefined, lanHost: control, debounceMs: 20, pollMs: 500 });
    engines.push(engine);
    engine.start();
    const write = async (ops: Op[]) => { await commitDeviceOps(store.deviceDb, ops, DEVICE_USER_ID); await engine.kick('write'); };
    const both = (expected: string[]) => vi.waitFor(async () => {
      expect(await titles(store.deviceDb)).toEqual(expected);
      expect(phoneTasks()).toEqual(expected);
    }, { timeout: 90_000, interval: 500 });

    await phone({ op: 'join', code, address: (await readPairingCode(code, undefined)).lanUrl!.replace('http://', '') });
    await write([createTask('m1', { title: 'mac edits me' }), createTask('m2', { title: 'mac completes me' })]);
    await phone({ op: 'createTask', title: 'phone task' });
    await phone({ op: 'createTask', title: 'phone second' });
    await both(['mac completes me', 'mac edits me', 'on the Mac', 'phone second', 'phone task']);

    const onMac = async (title: string) => (await store.deviceDb.tasks.toArray()).find((t) => t.title === title)!.id;
    await write([patchTask(await onMac('phone task'), { title: 'edited on the Mac' }), completeTask(await onMac('phone second'), true), deleteTask(await onMac('on the Mac'))]);
    await phone({ op: 'setTitle', from: 'mac edits me', to: 'edited on the phone' });
    await phone({ op: 'complete', title: 'mac completes me' });
    await both(['edited on the Mac', 'edited on the phone', 'mac completes me (done)', 'phone second (done)']);
    engine.stop();
    await control.stop();
  }, 300_000);
});
