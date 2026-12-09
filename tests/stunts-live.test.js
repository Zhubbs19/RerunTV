// Stunt nights and live length (docs/design/20 C9): a stunt is several programs back to back, each fitted to its
// own part of the night, with the slots under it slipping; a live special (a sports feed) runs as long as its
// recording, unfitted and with no added breaks, pushing the rest of the night by exactly the overrun or giving
// time back when it ends early.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

// 2026-12-07 is a Monday.
const at = (day, h, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const eps = (show, n, mins = 22) => Array.from({ length: n }, (_, i) => ({ path: `/tv/${show}/${show}.S01E${String(i + 1).padStart(2, '0')}.mkv`, duration: mins * 60 + 5, title: `${show} ${i + 1}` }));
const strip = (id, start, extra = {}) => ({ id, label: id, days: [1, 2, 3, 4, 5], start, length: 30, files: eps(id, 10), rotation: { order: 'inOrder', from: '2026-12-07' }, ...extra });

test('a stunt night airs its parts in order, each fitted to its own length, and the slots under it slip', async () => {
  const m = await fx.modules();
  const g = await fx.load('core/grid.js');
  const stunt = {
    id: 'x-1', kind: 'stunt', label: 'Crossover Night', date: '2026-12-08', start: '20:00', length: 90,
    parts: [
      { label: 'Harbor', files: eps('Harbor', 1), length: 30 },
      { label: 'Docks', files: eps('Docks', 1, 44), length: 60 },
    ],
  };
  const a = strip('A', '20:00');
  const ch = fx.channel(4, { anchor: at(1, 0), grid: { slots: [a, strip('B', '20:30'), strip('C', '21:00')], exceptions: [stunt] } });
  fx.use(m, fx.config({ channels: [ch] }));
  const first = m.schedule.resolveActiveSource(ch, at(8, 20, 10));
  const second = m.schedule.resolveActiveSource(ch, at(8, 20, 50));
  assert.equal(first.files[0].title, 'Harbor 1');
  assert.equal(second.files[0].title, 'Docks 1');
  assert.equal(second.grid.startMs, at(8, 20, 30), 'the second part starts where the first ends');
  assert.equal(first.files[0].duration, 1800, 'each part is fitted to its own length');
  assert.equal(second.files[0].duration, 3600);
  assert.equal(g.nextGridEdge(ch, at(8, 20, 5)), at(8, 20, 30), 'a part boundary is a source edge');
  // Slot A slips: Tuesday's episode airs Wednesday.
  assert.deepEqual(g.nextAirings(ch, a, at(7, 0), 3).map((x) => (x.preemptedBy ? 'x' : x.files[0].title)), ['A 1', 'x', 'A 2']);
  // The guide says what it is part of.
  const model = await fx.load('guide/model.js');
  const listing = model.listingOf({ file: second.files[0], block: second.block }, (f) => f.title);
  assert.equal(listing.title, 'Docks');
  assert.match(model.listingNote(listing), /Part of Crossover Night\./);
  assert.match(model.listingNote(listing), /Preempted: A, B, C\./);
});

test('a live special runs its real length: a long game pushes the night exactly, unfitted and with no breaks', async () => {
  const m = await fx.modules();
  const g = await fx.load('core/grid.js');
  const game = { id: 'x-2', kind: 'special', label: 'The Big Game', date: '2026-12-08', start: '19:00', length: 180, live: true,
    files: [{ path: '/sports/game.mkv', duration: 197 * 60, title: 'Big Game' }] };
  const late = strip('News', '23:00');
  const ch = fx.channel(4, { anchor: at(1, 0), adsEnabled: true, grid: { slots: [strip('A', '20:00'), late], exceptions: [game] } });
  fx.use(m, fx.config({ channels: [ch] }));
  assert.equal(g.overrunMinutes(game), 17);
  const src = m.schedule.resolveActiveSource(ch, at(8, 21, 0));
  assert.equal(src.files[0].duration, 197 * 60, 'airs as it is: not fitted');
  assert.equal(src.block.commercials.enabled, false, 'no added breaks: its own are in the recording');
  assert.match(model().listingNote(model().listingOf({ file: src.files[0], block: src.block }, (f) => f.title)), /Live/);
  // The game is still on at 22:10; the 23:00 news starts at 23:17.
  assert.equal(m.schedule.resolveActiveSource(ch, at(8, 22, 10)).grid.exceptionId, 'x-2');
  assert.equal(g.airingWindow(ch, late, at(8, 0)).startMs, at(8, 23, 17));
});

test('a live special that ends early gives the rest of its time back to what is underneath', async () => {
  const m = await fx.modules();
  const g = await fx.load('core/grid.js');
  const game = { id: 'x-3', kind: 'special', label: 'Short Game', date: '2026-12-08', start: '19:00', length: 180, live: true,
    files: [{ path: '/sports/short.mkv', duration: 150 * 60, title: 'Short Game' }] };
  const a = strip('A', '19:00', { length: 180 });
  const ch = fx.channel(4, { anchor: at(1, 0), grid: { slots: [a, strip('After', '22:00')], exceptions: [game] } });
  fx.use(m, fx.config({ channels: [ch] }));
  assert.equal(g.overrunMinutes(game), 0);
  // 21:40: the game is over; the preempted slot does not come back for its tail, the loop airs.
  const src = m.schedule.resolveActiveSource(ch, at(8, 21, 40));
  assert.ok(!src.grid, JSON.stringify(src.key));
  assert.equal(m.schedule.resolveActiveSource(ch, at(8, 22, 5)).grid.slotId, 'After', 'the next slot is on time');
});

let modelCache = null;
function model() { return modelCache; }
test.before(async () => { modelCache = await fx.load('guide/model.js'); });
