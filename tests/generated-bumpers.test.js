// Generated bump-ins and bump-outs (core/interstitials.js generatedBumpers): off by default;
// switched on, a break with no bumper of its own in the pool gets a fixed-length generated one
// at each end, in the pure schedule (so the planned break grows by their length), and a pool
// bumper still wins. A channel or block can set it for itself.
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

async function setup(commercials = {}, pool = null) {
  const state = await load('core/state.js');
  const schedule = await load('core/schedule.js');
  const ib = await load('core/interstitials.js');
  state.S.config = {
    commercials: { timing: 'interval', intervalMinutes: 15, podMin: 2, podMax: 2, ...commercials },
    interstitials: { pool: pool || [ad('a', 30), ad('b', 30), ad('c', 30)], presets: [], flows: [] },
    stationId: { enabled: false },
  };
  state.bumpConfigGeneration();
  return { state, schedule, ib };
}

function channel(extra = {}) {
  return {
    number: 5, name: 'OPT', anchor: D0, adsEnabled: true, blocks: [],
    files: [{ path: 'm1.mp4', duration: 5400 }, { path: 'm2.mp4', duration: 4800 }],
    ...extra,
  };
}

// Every break segment of the first planned file's first break, in order.
function firstBreak(m, ch) {
  const src = m.schedule.resolveActiveSource(ch, D0 + HOUR);
  const plan = src.files[0].fit;
  const brk = plan.segments.find((s) => s.kind === 'break');
  return { brk, src };
}

test('off by default: breaks are just their ads', async () => {
  const m = await setup();
  const { brk } = firstBreak(m, channel());
  assert.ok(brk);
  assert.equal(Math.round((brk.airEnd - brk.airStart)), 60, 'two 30 s ads');
});

test('switched on: a generated bumper at each end, and the break grows by their length', async () => {
  const m = await setup({ autoBumpers: true, autoBumpSeconds: 5 });
  const { brk } = firstBreak(m, channel());
  assert.equal(Math.round(brk.airEnd - brk.airStart), 70, 'two 30 s ads plus two 5 s bumpers');
  // The pure resolver returns the generated bumper at the break's start and end.
  const atIn = m.ib.resolveBreakAt(channel(), D0 + 15 * MIN + 1000);
  if (atIn) {
    assert.equal(atIn.type, 'adBreakIn');
    assert.ok(atIn.entry.generated && atIn.entry.kind === 'in');
  }
});

test('only going in, only coming out', async () => {
  let m = await setup({ autoBumpers: true, autoBumpSeconds: 4, autoBumpWhere: 'in' });
  assert.equal(Math.round(firstBreak(m, channel()).brk.airEnd - firstBreak(m, channel()).brk.airStart), 64);
  m = await setup({ autoBumpers: true, autoBumpSeconds: 4, autoBumpWhere: 'out' });
  assert.equal(Math.round(firstBreak(m, channel()).brk.airEnd - firstBreak(m, channel()).brk.airStart), 64);
});

test('a bumper in the pool wins over a generated one', async () => {
  const m = await setup({ autoBumpers: true, autoBumpSeconds: 5 }, [ad('a', 30), ad('b', 30), ad('in1', 3, 'adBreakIn')]);
  const { brk } = firstBreak(m, channel());
  assert.equal(Math.round(brk.airEnd - brk.airStart), 68, '3 s pool bump-in, two ads, 5 s generated bump-out');
});

test('a channel can switch it on or off for itself', async () => {
  let m = await setup();
  assert.equal(Math.round(firstBreak(m, channel({ autoBumpers: 'on' })).brk.airEnd - firstBreak(m, channel({ autoBumpers: 'on' })).brk.airStart), 68, 'default 4 s each');
  m = await setup({ autoBumpers: true });
  assert.equal(Math.round(firstBreak(m, channel({ autoBumpers: 'off' })).brk.airEnd - firstBreak(m, channel({ autoBumpers: 'off' })).brk.airStart), 60);
});

test('generatedBumpers reads block, then channel, then box', async () => {
  const m = await setup({ autoBumpers: true, autoBumpSeconds: 6 });
  assert.deepEqual(m.ib.generatedBumpers(channel(), null), { in: true, out: true, durationS: 6 });
  assert.equal(m.ib.generatedBumpers(channel({ autoBumpers: 'off' }), null), null);
  assert.deepEqual(m.ib.generatedBumpers(channel({ autoBumpers: 'off' }), { autoBumpers: 'on', autoBumpSeconds: 3 }), { in: true, out: true, durationS: 3 });
});

test('no ads, no break: a generated bumper never makes a break on its own', async () => {
  const m = await setup({ autoBumpers: true, autoBumpSeconds: 5 }, [ad('x', 30, 'trivia')]);
  const src = m.schedule.resolveActiveSource(channel(), D0 + HOUR);
  const plan = src.files[0].fit;
  const breaks = plan ? plan.segments.filter((seg) => seg.kind === 'break') : [];
  assert.equal(breaks.length, 0);
});

// ---------- Generated network promos ----------

const breakLengths = (m, ch) => {
  const src = m.schedule.resolveActiveSource(ch, D0 + HOUR);
  return src.files[0].fit.segments.filter((s) => s.kind === 'break').map((b) => Math.round(b.airEnd - b.airStart));
};

test('network promos: in every break, the break grows by the promo', async () => {
  const m = await setup({ autoPromos: true, autoPromoEvery: 1, autoPromoSeconds: 15 });
  const lengths = breakLengths(m, channel());
  assert.ok(lengths.length >= 3);
  assert.ok(lengths.every((l) => l === 75), `two 30 s ads plus a 15 s promo: ${lengths}`);
});

test('network promos: every other break', async () => {
  const m = await setup({ autoPromos: true, autoPromoEvery: 2, autoPromoSeconds: 20 });
  const lengths = breakLengths(m, channel());
  assert.ok(lengths.includes(80) && lengths.includes(60), `${lengths}`);
});

test('network promos: first or last among the ads', async () => {
  const firstSpot = async (place) => {
    const m = await setup({ autoPromos: true, autoPromoEvery: 1, autoPromoSeconds: 10, autoPromoPlace: place });
    const ch = channel();
    const t = m.ib.nextBreakStart(ch, D0 + 60000, Date.now() + 5000);
    return m.ib.resolveBreakAt(ch, t + 100);
  };
  const atStart = await firstSpot('start');
  assert.ok(atStart.entry.generated && atStart.entry.kind === 'promo', 'start: the promo opens the break');
  const atEnd = await firstSpot('end');
  assert.ok(!atEnd.entry.generated, 'end: an ad opens the break');
});

test('network promos: off by default, and never on their own in an ad-less break', async () => {
  let m = await setup();
  assert.ok(breakLengths(m, channel()).every((l) => l === 60));
  m = await setup({ autoPromos: true, autoPromoEvery: 1 }, [ad('x', 30, 'trivia')]);
  const plan = m.schedule.resolveActiveSource(channel(), D0 + HOUR).files[0].fit;
  assert.equal(plan ? plan.segments.filter((s) => s.kind === 'break').length : 0, 0);
});
