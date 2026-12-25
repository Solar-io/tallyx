import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LocalReminderScheduler, MISSED_WINDOW_MS, type ReminderDeps, type ReminderTask } from '@/lib/reminders/local';

const T0 = Date.parse('2026-11-19T12:00:00.000Z');
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();
const MIN = 60_000;

let clock = T0;
let tasks: ReminderTask[] = [];
let fired: Record<string, number> = {}; // this "device's" marker store, outliving a scheduler
let shown: string[] = [];
let leaderGranted = true;

const task = (id: string, reminderAt: string | null, over: Partial<ReminderTask> = {}): ReminderTask =>
  ({ id, title: `Task ${id}`, reminderAt, isCompleted: false, isArchived: false, ...over });

const deps = (backend: 'device' | 'server'): ReminderDeps => ({
  backend,
  getTasks: async () => tasks,
  notify: async (t) => { shown.push(t.id); return true; },
  loadFired: async () => ({ ...fired }),
  saveFired: async (m) => { fired = { ...m }; },
  now: () => clock,
  acquireLeader: async () => { if (!leaderGranted) await new Promise(() => {}); return () => {}; },
});

const advance = async (ms: number) => { clock += ms; await vi.advanceTimersByTimeAsync(ms); };

beforeEach(() => {
  vi.useFakeTimers();
  clock = T0; tasks = []; fired = {}; shown = []; leaderGranted = true;
});
afterEach(() => { vi.useRealTimers(); });

describe('B1 criterion 5: local reminders', () => {
  it('a reminder set 1 minute ahead fires once while the app is open', async () => {
    tasks = [task('a', iso(MIN))];
    const s = new LocalReminderScheduler(deps('device'));
    await s.start();
    expect(shown).toEqual([]); // not yet

    await advance(59_000);
    expect(shown).toEqual([]);
    await advance(2_000);
    expect(shown).toEqual(['a']);

    await advance(5 * MIN); // and never again
    expect(shown).toEqual(['a']);
    s.stop();
  });

  it('a reminder added while open (poke) fires on time', async () => {
    const s = new LocalReminderScheduler(deps('device'));
    await s.start();
    tasks = [task('late', iso(MIN))];
    s.poke();
    await advance(MIN + 1_000);
    expect(shown).toEqual(['late']);
    s.stop();
  });

  it('a reminder missed within 24 h shows once on the next boot, and not on the boot after', async () => {
    tasks = [task('missed', iso(-3 * 60 * MIN)), task('ancient', iso(-MISSED_WINDOW_MS - MIN))];
    const boot1 = new LocalReminderScheduler(deps('device'));
    await boot1.start();
    expect(shown).toEqual(['missed']); // the one inside the window; the 24h+ one is not news
    boot1.stop();

    const boot2 = new LocalReminderScheduler(deps('device'));
    await boot2.start();
    expect(shown).toEqual(['missed']);
    boot2.stop();
  });

  it('changing a reminder re-arms it; completed, archived and reminder-less tasks never fire', async () => {
    tasks = [
      task('done', iso(-MIN), { isCompleted: true }),
      task('arch', iso(-MIN), { isArchived: true }),
      task('none', null),
      task('moved', iso(-MIN)),
    ];
    const s = new LocalReminderScheduler(deps('device'));
    await s.start();
    expect(shown).toEqual(['moved']);
    tasks = [task('moved', iso(2 * MIN))];
    s.poke();
    await advance(2 * MIN + 1_000);
    expect(shown).toEqual(['moved', 'moved']);
    s.stop();
  });

  it('a notification that could not be shown (no permission) is retried, not marked fired', async () => {
    tasks = [task('p', iso(-MIN))];
    let allowed = false;
    const d = { ...deps('device'), notify: async (t: ReminderTask) => { if (!allowed) return false; shown.push(t.id); return true; } };
    const s = new LocalReminderScheduler(d);
    await s.start();
    expect(shown).toEqual([]);
    allowed = true;
    await advance(20_000);
    expect(shown).toEqual(['p']);
    s.stop();
  });

  it('only the leader tab fires: a second tab waits for the lock and fires nothing', async () => {
    tasks = [task('x', iso(-MIN))];
    leaderGranted = false;
    const follower = new LocalReminderScheduler(deps('device'));
    void follower.start();
    await advance(60_000);
    expect(shown).toEqual([]);
    follower.stop();
  });

  it('in server mode the local scheduler fires nothing, however overdue the reminder is', async () => {
    tasks = [task('s1', iso(-MIN)), task('s2', iso(MIN))];
    const s = new LocalReminderScheduler(deps('server'));
    await s.start();
    s.poke();
    await advance(10 * MIN);
    expect(shown).toEqual([]);
    expect(fired).toEqual({});
    s.stop();
  });
});
