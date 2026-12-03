// A channel's or schedule block's own value for the break settings that were
// box-only: station ID and trivia cadence (core/interstitials.js
// stationIdIntervalMs, triviaIntervalMs, channelIdTextDurationS), fit to time
// slots and the end-credits speed-up per block (core/fit.js fitConfigFor,
// creditsSpeedupFor), where breaks sit, ad variety, fades, no repeats, and the
// pod size (buildPod). Each reads block, then channel, then box.
process.env.TZ = 'America/New_York'; // before any Date use
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false }), api: {} };
const load = (name) => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', name)).href);

const MIN = 60000;
const HOUR = 60 * MIN;
const D0 = new Date(2026, 11, 1, 0, 0, 0, 0).getTime();

function ad(id, duration, type = 'commercial') {
  return { id, type, channelAffinity: 'any', weight: 1, file: { path: `${id}.mp4`, duration } };
}

async function setup(extra = {}, pool = null) {
  const state = await load('core/state.js');
  const schedule = await load('core/schedule.js');
  const ib = await load('core/interstitials.js');
  const fit = await load('core/fit.js');
  const fades = await load('core/fades.js');
  const registry = await load('core/settings-registry.js');
  state.S.config = {
    commercials: { timing: 'interval', intervalMinutes: 15, podMin: 2, podMax: 2, ...(extra.commercials || {}) },
    interstitials: { pool: pool || [ad('a', 30), ad('b', 30), ad('c', 30)], presets: [], flows: [] },
    stationId: { enabled: false, ...(extra.stationId || {}) },
    trivia: { enabled: false, ...(extra.trivia || {}) },
    ...(extra.programFit ? { programFit: extra.programFit } : {}),
  };
  state.bumpConfigGeneration();
  return { state, schedule, ib, fit, fades, registry };
}

// A block airing 22:00-02:00 every day.
function nightBlock(extra = {}) {
  return {
    id: 'night', priority: 5, mode: 'loop', anchor: D0,
    trigger: { type: 'dayOfWeek', startHour: 22, endHour: 2, days: [] },
    files: [{ path: 'n1.mp4', duration: 3000 }],
    ...extra,
  };
}

function channel(extra = {}) {
  return {
    number: 5, name: 'OPT', anchor: D0, adsEnabled: true, blocks: [],
    files: [{ path: 'm1.mp4', duration: 5400 }, { path: 'm2.mp4', duration: 4800 }],
    ...extra,
  };
}

const planOf = (m, ch, t = D0 + HOUR) => m.schedule.resolveActiveSource(ch, t);
const breaksOf = (src, i = 0) => src.files[i].fit.segments.filter((s) => s.kind === 'break');

// ---------- Station IDs and trivia ----------

test('station IDs: a channel can turn them on, set how often and how long', async () => {
  const m = await setup();
  assert.equal(m.ib.stationIdIntervalMs(channel(), null), null, 'box off');
  const ch = channel({ adsEnabled: false, stationIdCadence: { enabled: 'on', intervalMinutes: 20, textSeconds: 9 } });
  assert.equal(m.ib.stationIdIntervalMs(ch, null), 20 * MIN);
  assert.equal(m.ib.channelIdTextDurationS(ch, null), 9);
  // The generated ID airs at :20 on the wall clock, for 9 s.
  const at = new Date(2026, 11, 1, 13, 20, 4).getTime();
  const brk = m.ib.resolveBreakAt(ch, at);
  assert.equal(brk && brk.type, 'channelId');
  assert.equal(brk.windowEnd - brk.windowStart, 9000);
  assert.equal(m.ib.resolveBreakAt(channel(), at), null, 'a channel without its own follows the box (off)');
  // Every 20 minutes, not the box's 15.
  assert.equal(m.ib.resolveBreakAt(ch, new Date(2026, 11, 1, 13, 40, 1).getTime())?.type, 'channelId');
  assert.equal(m.ib.resolveBreakAt(ch, new Date(2026, 11, 1, 13, 15, 1).getTime()), null);
});

test('station IDs: a block can turn them off for its hours', async () => {
  const m = await setup({ stationId: { enabled: true, intervalMinutes: 15 } });
  const ch = channel({ blocks: [nightBlock({ stationIdCadence: { enabled: 'off' } })] });
  const day = new Date(2026, 11, 1, 13, 15, 2).getTime();
  const night = new Date(2026, 11, 1, 23, 15, 2).getTime();
  assert.equal(m.ib.resolveBreakAt(ch, day)?.type, 'channelId', 'outside the block: the box cadence');
  const brk = m.ib.resolveBreakAt(ch, night);
  assert.ok(!brk || brk.type !== 'channelId', 'inside the block: none');
  assert.equal(m.ib.stationIdIntervalMs(ch, ch.blocks[0]), null);
});

test('no stationId section at all still means no station IDs', async () => {
  const m = await setup();
  delete m.state.S.config.stationId;
  m.state.bumpConfigGeneration();
  assert.equal(m.ib.stationIdIntervalMs(channel(), null), null);
  assert.equal(m.ib.stationIdIntervalMs(channel({ stationIdCadence: { enabled: 'on' } }), null), 15 * MIN, 'a channel can still turn them on');
});

test('trivia: a channel or block sets its own cadence and card length', async () => {
  const pool = [ad('a', 30), ad('b', 30), { id: 't1', type: 'trivia', channelAffinity: 'any', weight: 1, text: 'Q?' }];
  const m = await setup({ trivia: { enabled: true, intervalMinutes: 20 } }, pool);
  const block = nightBlock({ triviaCadence: { intervalMinutes: 7, cardSeconds: 12 } });
  const ch = channel({ triviaCadence: { enabled: 'off' }, blocks: [block] });
  assert.equal(m.ib.triviaIntervalMs(channel(), null), 20 * MIN, 'box');
  assert.equal(m.ib.triviaIntervalMs(ch, null), null, 'channel off');
  assert.equal(m.ib.triviaIntervalMs(ch, block), null, 'a block that only sets an interval follows the channel (off)');
  block.triviaCadence.enabled = 'on';
  m.state.bumpConfigGeneration();
  assert.equal(m.ib.triviaIntervalMs(ch, block), 7 * MIN, 'block on, its own interval');
  assert.equal(m.registry.settingFor('trivia-seconds', { ch, block, config: m.state.S.config }), 12);
  // Inside the block, a trivia card airs on the block's cadence, for its own length.
  const at = m.ib.nextBreakStart(ch, D0 + 22 * HOUR + 1000);
  const brk = m.ib.resolveBreakAt(ch, at + 1);
  assert.equal(brk && brk.type, 'trivia');
  assert.equal(brk.windowEnd - brk.windowStart, 12000);
});

// ---------- Fit to time slots and end credits per block ----------

test('fit to time slots: a block can switch it on or off and set its own fields', async () => {
  const m = await setup({ programFit: { enabled: false, gridMinutes: 30 } });
  const on = nightBlock({ programFit: { mode: 'on', gridMinutes: 15 } });
  assert.equal(m.fit.fitConfigFor(channel(), null), null, 'box off');
  assert.equal(m.fit.fitConfigFor(channel(), on).gridMinutes, 15, 'block on, its own grid');
  assert.equal(m.fit.fitConfigFor(channel({ programFit: { mode: 'on' } }), nightBlock({ programFit: { mode: 'off' } })), null, 'block off beats channel on');
  assert.equal(m.fit.fitConfigFor(channel({ programFit: { mode: 'on', breaksPerHalfHour: 3 } }), nightBlock()).breaksPerHalfHour, 3, 'block unset follows the channel');
  // The airing block's choice reaches the schedule.
  const ch = channel({ blocks: [on] });
  assert.ok(!planOf(m, ch, D0 + 12 * HOUR).fit, 'outside the block: not fitted');
  const src = planOf(m, ch, D0 + 23 * HOUR);
  assert.ok(src.fit, 'inside the block: fitted');
  assert.equal(new Date(src.anchor).getMinutes() % 15, 0);
});

test('end credits: a block can turn the speed-up on and change its settings', async () => {
  const m = await setup();
  const file = { path: 'f.mp4', duration: 3000 };
  const ch = channel({ creditsSpeedup: { enabled: false, leadSeconds: 90, rate: 3 } });
  assert.equal(m.fit.creditsSpeedupFor(ch, file, null), null, 'channel off');
  const block = nightBlock({ creditsSpeedup: { enabled: true, rate: 5 } });
  assert.deepEqual(m.fit.creditsSpeedupFor(ch, file, block), { leadS: 90, rate: 5 }, 'block on, the channel lead, its own rate');
  assert.equal(m.fit.creditsSpeedupFor(channel({ creditsSpeedup: { enabled: true, leadSeconds: 60 } }), file, nightBlock({ creditsSpeedup: { enabled: false } })), null, 'block off');
  assert.equal(m.fit.creditsAudioFor(ch, nightBlock({ creditsSpeedup: { enabled: true, audio: 'lower' } })), 'lower');
  // In the break plan: the airing block's speed-up shortens the file's credits.
  const withBlock = channel({ creditsSpeedup: { enabled: false }, blocks: [nightBlock({ creditsSpeedup: { enabled: true, leadSeconds: 120, rate: 4 } })] });
  const plan = planOf(m, withBlock, D0 + 23 * HOUR).files[0].fit;
  assert.ok(plan.segments.some((s) => s.kind === 'credits'), 'credits segment planned inside the block');
});

// ---------- Where breaks sit, variety, fades, no repeats, pod size ----------

test('a channel keeps breaks from show ends its own way', async () => {
  const files = [{ path: 'x.mp4', duration: 1800 + 90 }, { path: 'y.mp4', duration: 1800 }];
  const m = await setup({ commercials: { intervalMinutes: 30 } });
  assert.equal(breaksOf(planOf(m, channel({ files })))[1].contentAt, 1800, 'box 60 s');
  assert.equal(breaksOf(planOf(m, channel({ files, breakEdgeSeconds: 120 })))[1].contentAt, 1890, 'channel 120 s');
  const block = nightBlock({ files, breakEdgeSeconds: 120 });
  assert.equal(breaksOf(planOf(m, channel({ blocks: [block] }), D0 + 23 * HOUR))[1].contentAt, 1890, 'block 120 s');
});

test('a channel can set ad variety off', async () => {
  const m = await setup({ commercials: { podMin: 1, podMax: 1 } });
  const spots = (ch) => planOf(m, ch).files[0].fit.segments.filter((s) => s.kind === 'break').flatMap((s) => s.refs || []);
  const box = spots(channel());
  assert.ok(box.some((r) => r.swaps && r.swaps.length > 1), 'box: same-length swaps');
  assert.ok(spots(channel({ adVariety: 'off' })).every((r) => !r.swaps), 'channel off: none');
});

test('fade snapping: a channel or block can switch it on and set its window', async () => {
  const m = await setup();
  const cfg = m.state.S.config;
  assert.equal(m.fades.fadeSnapWindowMs(cfg), 0, 'box off');
  assert.equal(m.fades.fadeSnapWindowMs(cfg, { ch: { snapToFades: 'on' } }), 3 * MIN, 'channel on, default window');
  assert.equal(m.fades.fadeSnapWindowMs(cfg, { ch: { snapToFades: 'on', snapWindowMinutes: 5 } }), 5 * MIN);
  assert.equal(m.fades.fadeSnapWindowMs(cfg, { ch: { snapToFades: 'on' }, block: { snapToFades: 'off' } }), 0, 'block off');
});

test('no repeats: a channel or block switch beats the box', async () => {
  const pool = [ad('a', 30)];
  const m = await setup({ commercials: { podMin: 3, podMax: 3 } }, pool);
  const podIds = (ch) => {
    const brk = breaksOf(planOf(m, ch))[0];
    return (brk.refs || []).filter((r) => r.type === 'commercial').map((r) => r.entry.id);
  };
  assert.equal(podIds(channel()).length, 3, 'box off: the one ad three times');
  assert.equal(podIds(channel({ noRepeatCommercials: 'on' })).length, 1, 'channel on: once');
  assert.equal(podIds(channel({ commercials: undefined, noRepeatCommercials: 'on', blocks: [] })).length, 1);
  const reg = m.registry;
  assert.equal(reg.settingFor('commercials-no-repeat', { ch: { noRepeatCommercials: 'on' }, block: { noRepeatCommercials: 'off' }, config: m.state.S.config }), false, 'block beats channel');
});

test('pod size: box, then channel, then block; a preset keeps its own', async () => {
  const m = await setup({ commercials: { podMin: 1, podMax: 1 } });
  const podLen = (ch, t) => (breaksOf(planOf(m, ch, t))[0].refs || []).filter((r) => r.type === 'commercial').length;
  assert.equal(podLen(channel()), 1, 'box: one');
  assert.equal(podLen(channel({ podMin: 3, podMax: 3 })), 3, 'channel: three');
  const block = nightBlock({ files: [{ path: 'n1.mp4', duration: 3000 }], podMin: 2, podMax: 2 });
  assert.equal(podLen(channel({ podMin: 3, podMax: 3, blocks: [block] }), D0 + 23 * HOUR), 2, 'block: two');
  m.state.S.config.interstitials.presets = [{ id: 'p', enabled: true, channels: [5], contentTags: [], timing: 'interval', intervalMinutes: 15, podMin: 1, podMax: 1 }];
  m.state.bumpConfigGeneration();
  assert.equal(podLen(channel({ podMin: 3, podMax: 3 })), 1, 'a preset keeps its own size');
});

test('the registry lists the new overrides with a TV item where a remote can step them', async () => {
  const { settingById, tvSettings } = await load('core/settings-registry.js');
  for (const id of ['stationid-enabled', 'stationid-interval', 'stationid-text-seconds', 'trivia-enabled', 'trivia-interval', 'trivia-seconds',
    'commercials-break-edge', 'commercials-snap-fades', 'commercials-snap-window', 'commercials-ad-variety', 'commercials-ad-variety-seconds',
    'commercials-no-repeat', 'bumpers-no-repeat', 'interstitials-no-repeat', 'break-fade-ms', 'commercials-pod-min', 'commercials-pod-max']) {
    const e = settingById(id);
    assert.ok(e.override && e.override.channel && e.override.block, `${id}: channel and block overrides`);
  }
  for (const e of [settingById('program-fit-enabled'), settingById('program-fit-gridMinutes'), settingById('program-fit-creditsRate')]) {
    assert.ok(e.override.block, `${e.id}: block override`);
  }
  const tv = tvSettings('breaks').map((e) => e.id);
  for (const id of ['commercials-pod-min', 'commercials-pod-max', 'commercials-no-repeat', 'trivia-interval', 'stationid-text-seconds', 'program-fit-enabled']) {
    assert.ok(tv.includes(id), `${id} is in the TV menu`);
  }
});
