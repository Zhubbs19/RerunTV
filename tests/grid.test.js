// The grid (docs/design/20 C2, C4, core/grid.js): slots by day and time, the later slot cutting in, a
// slot past midnight, rotation counted from the calendar (in order, shared between slots, shuffled
// without repeats), NEW the first time round, and the schedule layer: a slot is fitted to its length,
// its edges are source boundaries, and hours no slot covers air the loop exactly as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

// 2026-12-07 is a Monday.
const at = (day, h, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const eps = (show, n, mins = 22) => Array.from({ length: n }, (_, i) => ({ path: `/tv/${show}/${show}.S01E${String(i + 1).padStart(2, '0')}.mkv`, duration: mins * 60 + 5, title: `${show} ${i + 1}` }));
const slot = (id, extra) => ({ id, days: [1, 2, 3, 4, 5], start: '16:00', length: 30, files: eps('Harbor', 10), rotation: { order: 'inOrder', from: '2026-12-07' }, ...extra });

test('which slot is on: days, times, the later start cutting in, and past midnight', async () => {
  const g = await fx.load('core/grid.js');
  const ch = { number: 4, grid: { slots: [slot('a'), slot('b', { start: '16:15', length: 30 }), slot('late', { days: [5], start: '23:30', length: 60 })] } };
  assert.equal(g.slotAt(ch, at(7, 16, 5)).slot.id, 'a');
  assert.equal(g.slotAt(ch, at(7, 16, 20)).slot.id, 'b', 'the later slot cuts in');
  assert.equal(g.slotAt(ch, at(6, 16, 5)), null, 'not on Sunday');
  assert.equal(g.slotAt(ch, at(12, 0, 15)).slot.id, 'late', 'Friday’s 11:30 runs into Saturday');
  assert.equal(g.nextGridEdge(ch, at(7, 16, 5)), at(7, 16, 15));
  assert.deepEqual(g.overlappingSlots(ch), [['a', 'b']]);
  assert.equal(g.hasGrid({ grid: { slots: [{ id: 'x', start: 'nope', length: 30, files: [] }] } }), false);
});

test('rotation: in order from its start, two episodes in an hour, shared between slots, shuffled without repeats', async () => {
  const g = await fx.load('core/grid.js');
  const strip = slot('strip');
  const ch = { number: 4, grid: { slots: [strip] } };
  const first = (day) => g.nextAirings(ch, strip, at(day, 0), 1)[0].files[0].title;
  assert.equal(first(7), 'Harbor 1');
  assert.equal(first(8), 'Harbor 2');
  assert.equal(first(14), 'Harbor 6', 'the next Monday: five a week');
  assert.equal(g.nextAirings(ch, strip, at(7, 0), 12)[10].files[0].title, 'Harbor 1', 'starts over after the package');
  assert.equal(g.nextAirings(ch, strip, at(7, 0), 12)[0].files[0].gridNew, true);
  assert.equal(g.nextAirings(ch, strip, at(7, 0), 12)[10].files[0].gridNew, false, 'second time round is a repeat');
  const hour = slot('hour', { length: 60 });
  assert.equal(g.episodesPerAiring(hour), 2);
  assert.deepEqual(g.nextAirings({ grid: { slots: [hour] } }, hour, at(8, 0), 1)[0].files.map((f) => f.title), ['Harbor 3', 'Harbor 4']);
  // A weekday strip and a Sunday night slot share one rotation.
  const weekday = slot('wk', { rotation: { order: 'inOrder', from: '2026-12-07', share: 'harbor' } });
  const sunday = slot('sun', { days: [0], start: '19:00', rotation: { order: 'inOrder', from: '2026-12-07', share: 'harbor' } });
  const shared = { grid: { slots: [weekday, sunday] } };
  assert.equal(g.nextAirings(shared, sunday, at(13, 0), 1)[0].files[0].title, 'Harbor 6', 'Sunday follows the five weekdays');
  assert.equal(g.nextAirings(shared, weekday, at(14, 0), 1)[0].files[0].title, 'Harbor 7', 'and Monday follows Sunday');
  // Shuffled: every episode once before any repeats.
  const mixed = slot('mix', { days: [], rotation: { order: 'shuffle', from: '2026-12-07' } });
  const titles = g.nextAirings({ grid: { slots: [mixed] } }, mixed, at(7, 0), 10).map((a) => a.files[0].title);
  assert.equal(new Set(titles).size, 10, titles.join(','));
});

test('the schedule: a slot airs its episode fitted to the slot; elsewhere the loop is unchanged', async () => {
  const m = await fx.modules();
  const plain = fx.channel(9, { anchor: at(7, 0) });
  const gridded = { ...fx.channel(9, { anchor: at(7, 0) }), grid: { slots: [slot('s')] } };
  fx.use(m, fx.config({ channels: [gridded] }));
  const src = m.schedule.resolveActiveSource(gridded, at(8, 16, 10));
  assert.ok(String(src.key).startsWith('grid:s:'));
  assert.equal(src.files[0].title, 'Harbor 2');
  assert.equal(src.files[0].duration, 1800, 'fitted to the half hour');
  assert.equal(src.anchor, at(8, 16));
  const pos = m.schedule.computeSourcePosition(src, at(8, 16, 10));
  assert.equal(m.schedule.episodeStatusAt(pos, at(8, 16, 10), null), 'NEW EPISODE');
  assert.equal(m.schedule.nextSourceBoundary(gridded, at(8, 16, 10)), at(8, 16, 30));
  // Outside the slot, exactly what the same channel without a grid airs.
  fx.use(m, fx.config({ channels: [plain] }));
  const loop = m.schedule.resolveActiveSource(plain, at(8, 12));
  const loopPos = m.schedule.computeSourcePosition(loop, at(8, 12));
  fx.use(m, fx.config({ channels: [gridded] }));
  const same = m.schedule.resolveActiveSource(gridded, at(8, 12));
  const samePos = m.schedule.computeSourcePosition(same, at(8, 12));
  assert.equal(samePos.file.path, loopPos.file.path);
  assert.equal(Math.round(samePos.offset), Math.round(loopPos.offset));
  // The guide sees the slot.
  const rows = m.schedule.getChannelSchedule(gridded, at(8, 15, 30), at(8, 17));
  assert.ok(rows.some((r) => r.file && r.file.title === 'Harbor 2' && Math.abs(r.start - at(8, 16)) < 2000), rows.map((r) => `${new Date(r.start).toTimeString().slice(0, 5)} ${r.file && r.file.title}`).join(' | '));
  // The airing copy's NEW mark never reaches config.
  const fit = await fx.load('core/fit.js');
  assert.equal(fit.plainFileEntry(src.files[0]).gridNew, undefined);
});
