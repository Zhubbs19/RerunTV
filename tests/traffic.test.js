// Traffic (docs/design/20 C6, core/traffic.js): flights, dayparts, ratings, daily frequency, separation in
// a break and across a window, unsold fill and position, and what they do to real planned breaks. A pool
// with no traffic fields books exactly as before (the golden check covers that across random configs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const at = (day, h, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();

test('the rules that look only at the break: flight, daypart, rating, frequency, window', async () => {
  const t = await fx.load('core/traffic.js');
  const dp = await fx.load('core/dayparts.js');
  const flight = { id: 'f', flight: { from: '2026-12-01', to: '2026-12-24' } };
  assert.ok(t.flightAllows(flight, at(10, 12)));
  assert.ok(!t.flightAllows(flight, at(26, 12)));
  assert.ok(t.flightAllows({ id: 'x', flight: { from: '2026-12-20' } }, at(31, 12)), 'an open end');
  const kids = { id: 'k', dayparts: ['early-fringe'] };
  assert.ok(t.daypartAllows(kids, { config: {}, atMs: at(7, 16, 30) }));
  assert.ok(!t.daypartAllows(kids, { config: {}, atMs: at(7, 21) }));
  assert.equal(dp.daypartAt(dp.boxDayparts({}), at(7, 16, 30)).id, 'early-fringe');
  const beer = { id: 'b', ratings: ['TV-14', 'TV-MA'] };
  assert.ok(!t.ratingAllows(beer, 'TV-Y'));
  assert.ok(t.ratingAllows(beer, 'tv-ma'));
  assert.ok(t.ratingAllows(beer, null), 'an unrated program doesn’t rule it out');
  // About four times a day, wherever 10-minute breaks fall.
  let n = 0;
  for (let m = 0; m < 24 * 60; m += 10) if (t.frequencyAllows({ id: 'four', perDay: 4 }, at(7, 0, m))) n += 1;
  assert.ok(n >= 4 && n <= 16, `${n} breaks`);
  // Across a 30-minute window a category gets one half: never both.
  const car = { id: 'c', category: 'auto' };
  for (let w = 0; w < 48; w += 1) {
    const start = at(7, 0, w * 30);
    assert.ok(!(t.windowAllows(car, start + 60000, 30) && t.windowAllows(car, start + 16 * 60000, 30)), `window ${w}`);
  }
  assert.ok(t.windowAllows(car, at(7, 12), 0));
  assert.ok(!t.hasTraffic({ id: 'plain', file: {} }));
  assert.ok(t.hasTraffic({ id: 'x', category: 'auto' }));
});

test('booking one break: separation, unsold fill, position, handpicked left alone', async () => {
  const t = await fx.load('core/traffic.js');
  const e = (id, extra = {}) => ({ id, ...extra });
  const carA = e('carA', { category: 'auto', advertiser: 'Harbor Motors' });
  const carB = e('carB', { category: 'auto' });
  const soda = e('soda', { category: 'food', position: 'last' });
  const toy = e('toy', { category: 'toys', position: 'first' });
  const old = e('old', { flight: { to: '2020-01-01' } });
  const psa = e('psa', { category: 'psa' });
  const promo = { generated: true, kind: 'promo', durationS: 30 };
  const spot = (entry, options = [], extra = {}) => ({ type: 'commercial', entry, durMs: 30000, options, ...extra });
  const helpers = { pick: (list) => list[0], psaFor: (d, ok) => (ok(psa) ? psa : null), promoFor: () => promo };
  const where = { config: {}, atMs: at(7, 12) };
  const rules = { separate: true, windowMin: 0, unsold: 'psa-promo' };
  let out = t.bookBreak([spot(carA), spot(carB, [carB, soda])], rules, where, helpers);
  assert.deepEqual(out.map((s) => s.entry.id), ['carA', 'soda'], 'the second car ad is swapped out');
  assert.equal(out[1].traffic, 'swapped');
  out = t.bookBreak([spot(old, [old])], rules, where, helpers);
  assert.equal(out[0].entry.id, 'psa', 'out of its flight, nothing else fits: a PSA');
  out = t.bookBreak([spot(old, [old])], { ...rules, unsold: 'promo' }, where, helpers);
  assert.equal(out[0].entry, promo);
  out = t.bookBreak([spot(old, [old])], { ...rules, unsold: 'keep' }, where, helpers);
  assert.equal(out[0].entry.id, 'old');
  out = t.bookBreak([spot(carB, [], { lead: true }), spot(carA)], rules, where, helpers);
  assert.deepEqual(out.map((s) => s.entry.id), ['carB', 'psa'], 'a handpicked ad stays; the one after it gives way');
  out = t.bookBreak([{ type: 'adBreakIn', entry: e('in'), durMs: 5000 }, spot(soda), spot(e('x')), spot(toy), { type: 'adBreakOut', entry: e('out'), durMs: 5000 }], rules, where, helpers);
  assert.deepEqual(out.map((s) => s.entry.id), ['in', 'toy', 'x', 'soda', 'out'], 'first and last in the run of ads; bumpers stay');
  out = t.bookBreak([spot(carA), spot(carB)], { ...rules, separate: false }, where, helpers);
  assert.deepEqual(out.map((s) => s.entry.id), ['carA', 'carB'], 'separation off');
});

test('planned breaks follow traffic: no two car ads in a break, no beer in a kids show, flights end', async () => {
  const m = await fx.modules();
  const pool = [
    fx.ad('car1', 30, 'commercial', { category: 'auto' }),
    fx.ad('car2', 30, 'commercial', { category: 'auto' }),
    fx.ad('car3', 30, 'commercial', { category: 'auto' }),
    fx.ad('beer', 30, 'commercial', { category: 'beer', ratings: ['TV-14', 'TV-MA'] }),
    fx.ad('xmas', 30, 'commercial', { flight: { from: '2026-12-01', to: '2026-12-02' } }),
    fx.ad('soap', 30, 'commercial', { category: 'household' }),
    fx.ad('bank', 30, 'commercial', { category: 'finance' }),
    fx.ad('psa1', 30, 'commercial', { category: 'psa' }),
  ];
  const ch = fx.channel(7, { rating: 'TV-Y', anchor: at(7, 0) });
  fx.use(m, fx.config({ channels: [ch], pool, commercials: { podMin: 3, podMax: 3, adVariety: 'same' } }));
  let breaks = 0;
  for (let s = 0; s < 6 * 3600; s += 20) {
    const b = m.ib.resolveBreakAt(ch, at(7, 8) + s * 1000);
    if (!b || !b.segments) continue;
    const ads = b.segments.filter((x) => x.type === 'commercial').map((x) => x.entry);
    const cars = ads.filter((e) => e.category === 'auto').length;
    assert.ok(cars <= 1, `${cars} car ads in one break at ${new Date(b.breakStart).toISOString()}`);
    assert.ok(!ads.some((e) => e.id === 'beer'), 'no beer in a TV-Y show');
    assert.ok(!ads.some((e) => e.id === 'xmas'), 'its flight is over');
    breaks += 1;
  }
  assert.ok(breaks > 50, `${breaks} break lookups`);
  // The same break looked up twice books the same ads (pure).
  const probe = (() => { for (let s = 0; s < 3600; s += 10) { const b = m.ib.resolveBreakAt(ch, at(7, 9) + s * 1000); if (b && b.segments) return at(7, 9) + s * 1000; } return null; })();
  assert.deepEqual(m.ib.resolveBreakAt(ch, probe).segments.map((x) => x.entry.id), m.ib.resolveBreakAt(ch, probe).segments.map((x) => x.entry.id));
  // Separation can be switched off for a channel.
  assert.equal(m.ib.trafficRulesFor({ ...ch, traffic: { separate: 'off' } }, null, at(7, 9)).separate, false);
});

test('an ad’s own "at most an hour" is kept in the plan', async () => {
  const m = await fx.modules();
  const pool = [fx.ad('often', 30, 'commercial', { perHour: 1, weight: 50 }), fx.ad('a', 30), fx.ad('b', 30), fx.ad('c', 30), fx.ad('d', 30)];
  const ch = fx.channel(8, { anchor: at(7, 0), files: [{ path: 'long.mp4', duration: 3600 }] });
  fx.use(m, fx.config({ channels: [ch], pool, commercials: { podMin: 2, podMax: 2, adVariety: 'off' } }));
  const src = m.schedule.resolveActiveSource(ch, at(7, 0, 30));
  const plan = src.files[0].fit;
  const ids = plan.segments.filter((sg) => sg.kind === 'break').flatMap((sg) => sg.refs.map((r) => r.entry && r.entry.id));
  assert.ok(ids.filter((id) => id === 'often').length <= 1, ids.join(','));
});
