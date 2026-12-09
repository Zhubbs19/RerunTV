// Dayparts (docs/design/20 C5, core/dayparts.js): the broadcast day from 6 a.m., Sunday's earlier prime
// time, the next change, and dayparts as a settings layer (block > channel's daypart > channel > box's
// daypart > box > default) for the settings the clock decides, with planned reads (no time) unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

// Local times in a known week: 2026-12-07 is a Monday, 2026-12-06 a Sunday.
const at = (day, h, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();

test('the default broadcast day: dayparts by the clock, Sunday’s prime time an hour early', async () => {
  const dp = await fx.load('core/dayparts.js');
  assert.equal(new Date(at(7, 12)).getDay(), 1);
  assert.equal(new Date(at(6, 12)).getDay(), 0);
  const rows = dp.boxDayparts({});
  const id = (t) => dp.daypartAt(rows, t).id;
  assert.equal(id(at(7, 6, 30)), 'early-morning');
  assert.equal(id(at(7, 12)), 'daytime');
  assert.equal(id(at(7, 19, 30)), 'prime-access');
  assert.equal(id(at(7, 20, 30)), 'prime');
  assert.equal(id(at(6, 19, 30)), 'prime', 'Sunday prime time starts at 7');
  assert.equal(id(at(6, 22, 15)), 'late-news', 'and the late news at 10');
  assert.equal(id(at(7, 23, 45)), 'late-night');
  assert.equal(id(at(8, 0, 30)), 'late-night', 'after midnight is still last night’s late night');
  assert.equal(id(at(8, 3)), 'overnight');
  assert.equal(dp.nextDaypartChange(rows, at(7, 20, 30)), at(7, 23));
  assert.equal(dp.nextDaypartChange(rows, at(6, 18, 30)), at(6, 19), 'Sunday: straight from early news into prime');
  assert.equal(dp.daypartTimeLabel(20 * 60), '8:00 p.m.');
});

test('a channel can move its dayparts; the box’s settings follow the daypart by id', async () => {
  const dp = await fx.load('core/dayparts.js');
  const config = { dayparts: dp.DEFAULT_DAYPARTS.map((d) => (d.id === 'prime' ? { ...d, settings: { 'stationid-interval': 30 } } : { ...d })) };
  const ch = { number: 4, dayparts: dp.DEFAULT_DAYPARTS.map((d) => (d.id === 'prime' ? { ...d, label: 'Night', startMin: 21 * 60, sundayStartMin: undefined } : { ...d })) };
  assert.equal(dp.daypartAt(dp.daypartsFor(config, ch), at(7, 20, 30)).id, 'prime-access');
  assert.equal(dp.daypartAt(dp.daypartsFor(config, ch), at(7, 21, 30)).label, 'Night');
  assert.equal(dp.daypartValue('stationid-interval', { ch, config, atMs: at(7, 21, 30) }, 'box'), 30);
  assert.equal(dp.daypartValue('stationid-interval', { ch, config, atMs: at(7, 20, 30) }, 'box'), undefined);
  // A list that can't be read falls back to the defaults.
  assert.equal(dp.boxDayparts({ dayparts: [{ nope: 1 }] }).length, dp.DEFAULT_DAYPARTS.length);
});

test('dayparts are a settings layer, only with a time and only for clock-decided settings', async () => {
  const registry = await fx.load('core/settings-registry.js');
  const dp = await fx.load('core/dayparts.js');
  const config = {
    stationId: { enabled: true, intervalMinutes: 15 },
    commercials: { podMin: 3 },
    dayparts: dp.DEFAULT_DAYPARTS.map((d) => (d.id === 'prime' ? { ...d, settings: { 'stationid-interval': 30, 'commercials-pod-min': 9 } } : { ...d })),
  };
  const prime = at(7, 21);
  const day = at(7, 10);
  assert.deepEqual(registry.settingSource('stationid-interval', { config, atMs: prime }), { value: 30, layer: 'daypart' });
  assert.deepEqual(registry.settingSource('stationid-interval', { config, atMs: day }), { value: 15, layer: 'box' });
  assert.deepEqual(registry.settingSource('stationid-interval', { config }), { value: 15, layer: 'box' }, 'no time, no daypart: plans stay the same');
  assert.equal(registry.settingFor('commercials-pod-min', { config, atMs: prime }), 3, 'a planned setting never reads a daypart');
  const ch = { number: 4, stationIdCadence: { intervalMinutes: 20 } };
  assert.deepEqual(registry.settingSource('stationid-interval', { ch, config, atMs: prime }), { value: 20, layer: 'channel' }, 'a channel’s own beats the box’s daypart');
  ch.daypartSettings = { prime: { 'stationid-interval': 60 } };
  assert.deepEqual(registry.settingSource('stationid-interval', { ch, config, atMs: prime }), { value: 60, layer: 'channel-daypart' });
  const block = { id: 'b', stationIdCadence: { intervalMinutes: 5 } };
  assert.equal(registry.settingSource('stationid-interval', { ch, block, config, atMs: prime }).layer, 'block');
  assert.ok(registry.daypartSettings().every((e) => e.override && e.override.channel));
  assert.ok(registry.daypartSettings().some((e) => e.id === 'logo-hide-breaks'));
  assert.ok(!registry.daypartSettings().some((e) => e.id === 'commercials-interval' || e.id === 'stationid-timing'));
});

test('station IDs on the clock follow the daypart: off in late night, every 30 minutes in prime', async () => {
  const m = await fx.modules();
  const dp = await fx.load('core/dayparts.js');
  const dayparts = dp.DEFAULT_DAYPARTS.map((d) => {
    if (d.id === 'prime') return { ...d, settings: { 'stationid-interval': 30 } };
    if (d.id === 'late-night') return { ...d, settings: { 'stationid-enabled': false } };
    return { ...d };
  });
  const ch = fx.channel(5, { adsEnabled: false, anchor: at(7, 0) });
  fx.use(m, fx.config({ channels: [ch], stationId: { enabled: true, intervalMinutes: 15, timing: 'clock' }, commercials: { enabled: false }, dayparts }));
  const idAt = (t) => { const b = m.ib.resolveBreakAt(ch, t); return b && b.type === 'channelId' ? b : null; };
  assert.ok(idAt(at(7, 12, 15) + 1000), 'daytime: every 15 minutes');
  assert.ok(idAt(at(7, 21, 0) + 1000), 'prime: on the half hour');
  assert.equal(idAt(at(7, 21, 15) + 1000), null, 'prime: not at a quarter past');
  assert.equal(idAt(at(7, 23, 45) + 1000), null, 'late night: none');
  assert.ok(idAt(at(8, 2, 0) + 1000), 'overnight: back to the box’s');
  // The break timer looks again at the daypart edge.
  const next = m.ib.nextBreakBoundary(ch, at(7, 22, 59));
  assert.ok(next <= at(7, 23) + 1000, `next boundary ${new Date(next).toISOString()}`);
  // Without dayparts nothing changes.
  fx.use(m, fx.config({ channels: [ch], stationId: { enabled: true, intervalMinutes: 15, timing: 'clock' }, commercials: { enabled: false } }));
  assert.ok(idAt(at(7, 21, 15) + 1000));
  assert.ok(idAt(at(7, 23, 45) + 1000));
});

test('daypart jumps: the next daypart’s start, and back one', async () => {
  const dp = await fx.load('core/dayparts.js');
  const rows = dp.boxDayparts({});
  const at = (h, m = 0) => new Date(2026, 11, 9, h, m).getTime(); // a Wednesday
  const next = dp.daypartJump(rows, at(17, 10), 1);
  assert.deepEqual([next.atMs, next.row.id], [at(18), 'early-news']);
  const back = dp.daypartJump(rows, at(17, 10), -1);
  assert.deepEqual([back.atMs, back.row.id], [at(16), 'early-fringe'], 'well into a daypart: back to its start');
  const again = dp.daypartJump(rows, at(16), -1);
  assert.deepEqual([again.atMs, again.row.id], [at(9), 'daytime'], 'at its start: the one before');
  assert.equal(dp.daypartJump([rows[0]], at(17), 1), null, 'one daypart: nowhere to jump');
});
