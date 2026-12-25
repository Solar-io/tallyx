/**
 * The kept copies must not depend on how the writes arrived: one at a time, all at once, in any
 * order, on two or three devices. Pure replicas over the engine's own merge; expected values are
 * hardcoded.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { isVisible, mergeChange, reviveState, type Change, type Persisted } from '@/lib/devsync/core';
import { keepEdits } from '@/lib/devsync/keptEdits';
import { SCHEMA } from '@/lib/devsync/schema';
import { freshPersisted } from '@/lib/devsync/store';

const { batches } = JSON.parse(readFileSync(new URL('../fixtures/kept-edits.json', import.meta.url), 'utf8'));
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));

class Replica {
  readonly p: Persisted;
  constructor(device: string) {
    this.p = freshPersisted(device);
    this.p.state = reviveState(copy(batches.state));
  }
  /** One sync page: merge it all, then look for copies, as the store's commit does. */
  receive(changes: Change[]): void {
    const keys = new Map<string, [string, string]>();
    for (const c of changes) {
      mergeChange(this.p.state, copy(c), SCHEMA);
      keys.set(c.coll + '/' + c.id, [c.coll, c.id]);
    }
    keepEdits(this.p, [...keys.values()]);
  }
  /** Everything this device has made itself. */
  get made(): Change[] { return this.p.outbox.changes as Change[]; }
  listing() {
    const colls = this.p.state.colls;
    return Object.entries(colls).flatMap(([coll, records]) => Object.values(records).filter(isVisible).map((r) => {
      const v = (name: string) => r!.fields[name]?.[0] ?? null;
      const parent = v('parentTaskId') as string | null;
      return { coll, name: v('title') ?? v('name'), notes: v('notes'), priority: v('priority'), color: v('color'), parent: parent ? colls.tasks![parent]!.fields.title![0] : null };
    })).sort((a, b) => (a.coll + a.name + a.notes).localeCompare(b.coll + b.name + b.notes));
  }
}

/** Pass on what each made until nobody makes anything new. */
function settle(...rs: Replica[]): void {
  for (let round = 0; ; round++) {
    const before = rs.map((r) => r.made.length);
    for (const to of rs) for (const from of rs) if (from !== to) to.receive(copy(from.made));
    if (rs.every((r, i) => r.made.length === before[i])) return;
    if (round > 10) throw new Error('never settles');
  }
}

const permutations = <T>(a: T[]): T[][] => (a.length < 2 ? [a] : a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
const steps: Change[][] = batches.steps;

describe('kept copies across batches', () => {
  it('are one per deleted item, however one editor’s writes arrive', () => {
    for (const order of permutations(steps)) {
      const oneByOne = new Replica('DEVICE_A');
      for (const s of order) oneByOne.receive(s);
      const together = new Replica('DEVICE_C');
      together.receive(order.flat());
      expect(oneByOne.listing()).toEqual(batches.expected);
      expect(together.listing()).toEqual(batches.expected);
      const late = new Replica('DEVICE_D');
      late.receive(order[0]!);
      settle(oneByOne, together, late);
      for (const r of [oneByOne, together, late]) expect(r.listing()).toEqual(batches.expected);
    }
  });

  it('do not change on repeated syncs', () => {
    const a = new Replica('DEVICE_A'), c = new Replica('DEVICE_C');
    for (const s of steps) a.receive(s);
    settle(a, c);
    const n = a.made.length + c.made.length;
    for (let i = 0; i < 3; i++) { a.receive(steps.flat()); settle(a, c); }
    expect(a.made.length + c.made.length).toBe(n);
  });

  /** The user's own delete or edit of a copy, on device `r`. */
  const userOp = (r: Replica, name: string, fields: Record<string, unknown> | 'delete'): Change => {
    const [id, rec] = Object.entries(r.p.state.colls.tasks!).find(([, x]) => isVisible(x) && x.fields.title?.[0] === name)!;
    const stamp = (n: number) => (1_790_000_500_000 + n).toString(16).padStart(12, '0') + '0000-' + r.p.device;
    if (fields !== 'delete') return { coll: 'tasks', id, fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, [v, stamp(0)]])) } as Change;
    const seen: Record<string, string> = {};
    for (const [, hlc] of Object.values(rec.fields)) {
      const d = hlc.slice(17);
      if (!hlc.startsWith('0000000000000000-') && !(seen[d]! >= hlc)) seen[d] = hlc;
    }
    return { coll: 'tasks', id, alive: [false, stamp(1)], fields: { dx: [seen, stamp(2)] } } as Change;
  };
  const shopping = (r: Replica) => r.listing().filter((t) => String(t.name).startsWith('Shopping')).map((t) => `${t.name} | ${t.notes}`);
  const KEPT = 'Shopping (deleted, edit kept)';

  it('a deleted copy stays deleted when an older view of the task turns up', () => {
    const a = new Replica('DEVICE_A'), late = new Replica('DEVICE_C');
    a.receive(steps.flat());
    const del = userOp(a, KEPT, 'delete');
    a.receive([del]);
    late.receive(steps[0]!);
    settle(a, late); // the older copy `late` makes reaches A
    late.receive([del]);
    settle(a, late);
    expect(shopping(a)).toEqual([]);
    expect(shopping(late)).toEqual([]);
  });

  it('keeps an edit the deleter of a copy had not seen', () => {
    const a = new Replica('DEVICE_A'), c = new Replica('DEVICE_C');
    a.receive(steps[0]!);
    settle(a, c);
    const del = userOp(c, KEPT, 'delete');
    c.receive([del]);
    a.receive([del]);
    a.receive(steps[2]!);
    settle(a, c);
    for (const r of [a, c]) expect(shopping(r)).toEqual([`${KEPT} | milk and eggs`]);
  });

  it('leaves a copy the user changed, and keeps the later edit beside it', () => {
    const a = new Replica('DEVICE_A'), c = new Replica('DEVICE_C');
    a.receive(steps[0]!);
    settle(a, c);
    const edit = userOp(c, KEPT, { notes: 'mine' });
    c.receive([edit]);
    a.receive(steps[2]!); // before A hears of the change to the copy
    a.receive([edit]);
    settle(a, c);
    for (const r of [a, c]) expect(shopping(r)).toEqual([`${KEPT} | milk and eggs`, `${KEPT} | mine`]);
  });

  /** Three devices, each hearing the writes in its own order and grouping and passing its copies on at random times. */
  it('converge on three devices, whatever each hears first', () => {
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const all = steps.flat();
    for (let run = 0; run < 400; run++) {
      const rs = ['DEVICE_A', 'DEVICE_C', 'DEVICE_D'].map((d) => new Replica(d));
      const queues = rs.map(() => {
        const q = [...all];
        for (let i = q.length - 1; i > 0; i--) { const j = random(i + 1); [q[i], q[j]] = [q[j]!, q[i]!]; }
        return q;
      });
      while (queues.some((q) => q.length)) {
        const i = random(3);
        if (queues[i]!.length) rs[i]!.receive(queues[i]!.splice(0, 1 + random(3)));
        const from = rs[random(3)]!;
        if (random(2) && from !== rs[i]) rs[i]!.receive(copy(from.made));
      }
      settle(...rs);
      for (const r of rs) expect(r.listing(), `run ${run}`).toEqual(batches.expected);
    }
  });

  it('leaves the very item the user changed where it is, when this device already has the change', () => {
    const a = new Replica('DEVICE_A');
    a.receive(steps[0]!);
    const edit = userOp(a, KEPT, { notes: 'mine' });
    a.receive([edit]);
    a.receive(steps[2]!);
    expect(isVisible(a.p.state.colls.tasks![edit.id])).toBe(true);
    expect(shopping(a)).toEqual([`${KEPT} | milk and eggs`, `${KEPT} | mine`]);
  });

  it('makes nothing from a view of the task older than a copy it already has', () => {
    const a = new Replica('DEVICE_A'), late = new Replica('DEVICE_C');
    a.receive(steps.flat());
    late.receive(copy(a.made));
    late.receive(steps[0]!);
    expect(late.made.filter((c) => c.coll === 'tasks' && c.fields.title?.[0] === KEPT)).toEqual([]);
  });

  it('come out the same with a second editor and a subtask added elsewhere', () => {
    const at = (ms: number, d: string) => (1_790_000_000_000 + ms).toString(16).padStart(12, '0') + '0000-DEVICE_' + d;
    const all: Change[] = [...steps.flat(),
      { coll: 'tasks', id: 't', fields: { notes: ['from C', at(25, 'C')], 'nv.DEVICE_C': [{ t: 'from C', s: {} }, at(25, 'C')] } },
      { coll: 'tasks', id: 'n', alive: [true, at(15, 'B')], fields: { title: ['Tickets', at(15, 'B')], createdAt: ['x', at(15, 'B')], parentTaskId: ['p', at(15, 'B')] } },
      { coll: 'tasks', id: 'n', fields: { notes: ['two', at(40, 'B')] } },
    ] as Change[];
    for (const order of [all, [...all].reverse()]) {
      const a = new Replica('DEVICE_A'), c = new Replica('DEVICE_C');
      for (const change of order) a.receive([change]);
      c.receive(order);
      settle(a, c);
      for (const r of [a, c]) {
        // `n` itself is alive under the deleted `p`, so the app hides it; its copy shows.
        expect(r.listing().filter((t) => t.coll === 'tasks' && String(t.name).includes('kept')).map((t) => `${t.name} | ${t.notes}`)).toEqual([
          'Pack (deleted, edit kept) | passport',
          'Shopping (deleted, edit kept) | from C',
          'Shopping (deleted, edit kept) | milk and eggs',
          'Tickets (deleted, edit kept) | two',
          'Trip (deleted, edit kept) | Friday',
        ]);
      }
    }
  });
});
