// schedule.js boundary math: the daily/weekly fast path must still notice a
// different block taking over, never return a time at/before fromMs, and the
// DST / wraparound edge cases of the broadcast-hours gate stay finite.
process.env.TZ = 'America/New_York'; // before any Date use
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false }), api: {} };
const load = (name) => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', name)).href);

const HOUR = 3600000;
const files = (n) => Array.from({ length: n }, (_, i) => ({ path: `f${i}.mp4`, duration: 1200 }));

function chan(extra = {}) {
  return { number: 5, name: 'T', anchor: new Date(2026, 0, 1).getTime(), blocks: [], files: files(3), ...extra };
}

test('nextSourceBoundary: DST fall-back day stays strictly after fromMs', async () => {
  const sched = await load('core/schedule.js');
  const ch = chan({
    blocks: [{
      id: 'd', mode: 'daily', priority: 1, anchor: new Date(2026, 9, 1).getTime(), files: files(40),
      trigger: { type: 'dateRange', startMonth: 10, startDay: 1, endMonth: 12, endDay: 31 },
    }],
  });
  const dayStart = new Date(2026, 10, 1, 0, 0, 0, 0).getTime(); // 25-hour day
  for (let h = 0; h < 26; h++) {
    const from = dayStart + h * HOUR;
    const next = sched.nextSourceBoundary(ch, from);
    assert.ok(next > from, `boundary after ${new Date(from).toISOString()}`);
  }
});

test('nextSourceBoundary: another block taking over before the daily unlock is detected', async () => {
  const sched = await load('core/schedule.js');
  const ch = chan({
    blocks: [
      {
        id: 'd', mode: 'daily', priority: 1, anchor: new Date(2026, 9, 1).getTime(), files: files(40),
        trigger: { type: 'dateRange', startMonth: 10, startDay: 1, endMonth: 12, endDay: 31 },
      },
      {
        id: 'hi', priority: 5, anchor: new Date(2026, 9, 1).getTime(), files: files(2),
        trigger: { type: 'dayOfWeek', startHour: 14, endHour: 16 },
      },
    ],
  });
  const from = new Date(2026, 9, 10, 9, 0, 0, 0).getTime();
  assert.equal(sched.resolveActiveSource(ch, from).key.toString().startsWith('d'), true);
  const next = sched.nextSourceBoundary(ch, from);
  assert.equal(next, new Date(2026, 9, 10, 14, 0, 0, 0).getTime());
});

test('nextBroadcastHoursBoundary: finite on the DST day and wraps midnight', async () => {
  const sched = await load('core/schedule.js');
  const ch = chan({ broadcastHours: { enabled: true, startHour: 6, endHour: 2 } });
  const dayStart = new Date(2026, 10, 1, 0, 0, 0, 0).getTime();
  for (let h = 0; h < 26; h++) {
    const from = dayStart + h * HOUR;
    const next = sched.nextBroadcastHoursBoundary(ch, from);
    assert.ok(Number.isFinite(next) && next > from, `finite boundary from ${new Date(from).toISOString()}`);
  }
  // 23:00 is on air; the next flip is the 02:00 sign-off the next day.
  const from = new Date(2026, 9, 10, 23, 0, 0, 0).getTime();
  assert.equal(sched.nextBroadcastHoursBoundary(ch, from), new Date(2026, 9, 11, 2, 0, 0, 0).getTime());
});

test('pickDeterministic: same args, same pick; negative slots wrap', async () => {
  const inter = await load('core/interstitials.js');
  const pool = [{ id: 'a', weight: 2 }, { id: 'b' }, { id: 'c', weight: 3 }];
  for (let slot = -7; slot < 20; slot++) {
    assert.equal(inter.pickDeterministic(pool, 'seed', slot), inter.pickDeterministic(pool, 'seed', slot));
    assert.ok(inter.pickDeterministic(pool, 'seed', slot));
  }
  assert.equal(inter.pickDeterministic([], 'seed', 3), null);
});

test('boundarySlot: ordinal wraps cleanly across the loop point', async () => {
  const inter = await load('core/interstitials.js');
  const A = 1000000;
  const source = { files: files(3), anchor: A };
  const total = 3 * 1200 * 1000;
  const last = inter.boundarySlot(source, A + total - 1000);
  const first = inter.boundarySlot(source, A + total + 1000);
  assert.equal(last.ordinal, 2);
  assert.equal(first.ordinal, 3);
  assert.ok(first.fileStartMs === A + total && last.fileEndMs === A + total);
});

test('getChannelSchedule: a source picked up mid-file starts at the takeover, never overlapping', async () => {
  // CH 67's guide stuck on 12/1: after a block ended, the folder resumed mid-movie and the entry
  // was listed from the movie's real start, overlapping the block's last program, so ▶ cycled.
  const sched = await load('core/schedule.js');
  const long = Array.from({ length: 3 }, (_, i) => ({ path: `m${i}.mp4`, duration: 7013 }));
  const ch = chan({
    files: long,
    blocks: [{
      id: 'hi', priority: 5, anchor: new Date(2026, 9, 1).getTime(), files: files(2),
      trigger: { type: 'dayOfWeek', startHour: 14, endHour: 16 },
    }],
  });
  const at16 = new Date(2026, 9, 10, 16, 0, 0, 0).getTime();
  for (const from of [new Date(2026, 9, 10, 10).getTime(), new Date(2026, 9, 10, 16, 5).getTime()]) {
    const entries = sched.getChannelSchedule(ch, from, from + 10 * HOUR);
    for (let i = 1; i < entries.length; i++) {
      assert.ok(entries[i].start >= entries[i - 1].end - 1, `entry ${i} overlaps the one before it`);
    }
    const resumed = entries.find((e) => e.start <= at16 && e.end > at16);
    assert.equal(resumed.start, at16, 'the resumed movie is listed from the block end');
    assert.ok(resumed.fileStart < at16, 'its real start is kept as fileStart');
  }
});

test('getChannelSchedule: an airing carried across a boundary by an identical block stays one entry', async () => {
  const sched = await load('core/schedule.js');
  const long = Array.from({ length: 3 }, (_, i) => ({ path: `m${i}.mp4`, duration: 7013 }));
  const anchor = new Date(2026, 9, 1).getTime();
  const ch = chan({
    blocks: [
      { id: 'a', priority: 5, anchor, files: long, trigger: { type: 'dayOfWeek', startHour: 14, endHour: 16 } },
      { id: 'b', priority: 5, anchor, files: long, trigger: { type: 'dayOfWeek', startHour: 16, endHour: 18 } },
    ],
  });
  const at16 = new Date(2026, 9, 10, 16, 0, 0, 0).getTime();
  for (const from of [new Date(2026, 9, 10, 13).getTime(), at16]) {
    const entries = sched.getChannelSchedule(ch, from, from + 4 * HOUR);
    const spanning = entries.filter((e) => e.start <= at16 && e.end >= at16);
    assert.equal(spanning.length, 1, 'one entry for the airing at the handover');
    assert.ok(spanning[0].start < at16 && spanning[0].fileStart === undefined, 'listed from its real start');
  }
});
