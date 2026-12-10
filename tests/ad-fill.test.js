// Breaks filled to the second and how often each ad airs (docs/design/19 §14, §14.1):
// core/ad-fill.js (the solver), core/ad-weights.js (AIRS levels), and their use in buildPod,
// buildFitPod and the break plan.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const { HOUR, D0 } = fx;
const spot = (id, s, extra = {}) => ({ id, s, ...extra });
const lengthOf = (e) => e.s * 1000;

// ---------- The solver ----------

test('fillToLength: exact when any combination is, the remainder when none is', async () => {
  const { fillToLength } = await fx.load('core/ad-fill.js');
  const pool = [spot('a', 30), spot('b', 30), spot('c', 30), spot('d', 30), spot('e', 20), spot('f', 15), spot('g', 60)];
  for (const T of [15, 45, 95, 120, 135, 170, 215]) {
    const r = fillToLength(pool, T * 1000, { lengthOf, seed: `t${T}` });
    assert.equal(r.filledMs, T * 1000, `target ${T}`);
    assert.ok(r.exact);
    assert.equal(new Set(r.picks).size, r.picks.length, 'no spot twice in one break');
  }
  const over = fillToLength(pool, 300000, { lengthOf, seed: 'x' });
  assert.equal(over.filledMs, 215000, 'everything, the most it can make');
  assert.equal(over.remainderMs, 85000);
  assert.equal(over.exact, false);
  const odd = fillToLength([spot('a', 30), spot('b', 30)], 50000, { lengthOf, seed: 'x' });
  assert.equal(odd.filledMs, 30000, 'the closest under, never over');
  const tol = fillToLength([spot('a', 29.6), spot('b', 30.3)], 60000, { lengthOf, seed: 'x', toleranceMs: 1000 });
  assert.ok(tol.exact, 'within the tolerance counts as exact');
  assert.deepEqual(fillToLength([], 30000, { lengthOf }).picks, []);
  assert.deepEqual(fillToLength(pool, 0, { lengthOf }).picks, []);
});

test('fillToLength: the same seed gives the same picks; different seeds vary', async () => {
  const { fillToLength } = await fx.load('core/ad-fill.js');
  const pool = Array.from({ length: 12 }, (_, k) => spot(`s${k}`, [15, 30, 30, 60][k % 4]));
  const a = fillToLength(pool, 120000, { lengthOf, seed: 'same' }).picks.map((e) => e.id);
  const b = fillToLength(pool, 120000, { lengthOf, seed: 'same' }).picks.map((e) => e.id);
  assert.deepEqual(a, b);
  const combos = new Set();
  for (let k = 0; k < 60; k += 1) combos.add(fillToLength(pool, 120000, { lengthOf, seed: `v${k}` }).picks.map((e) => e.id).sort().join(','));
  assert.ok(combos.size >= 10, `${combos.size} different fills`);
});

test('fillToLength: an odd-length spot is only taken when the total needs it', async () => {
  const { fillToLength } = await fx.load('core/ad-fill.js');
  const pool = [...Array.from({ length: 8 }, (_, k) => spot(`t${k}`, 30)), spot('odd', 20)];
  let used = 0;
  for (let k = 0; k < 200; k += 1) {
    const r = fillToLength(pool, 120000, { lengthOf, seed: `o${k}` });
    assert.equal(r.filledMs, 120000);
    if (r.picks.some((e) => e.id === 'odd')) used += 1;
  }
  assert.equal(used, 0, '120 s is four 30 s spots; the 20 s one never needs to air');
  const r = fillToLength(pool, 110000, { lengthOf, seed: 'x' });
  assert.ok(r.picks.some((e) => e.id === 'odd') && r.exact, '110 s needs it');
});

test('fillToLength: weights lean the picks; a lead goes first only when the break still fills', async () => {
  const { fillToLength } = await fx.load('core/ad-fill.js');
  const pool = [spot('often', 30), ...Array.from({ length: 9 }, (_, k) => spot(`n${k}`, 30))];
  const weightOf = (e) => (e.id === 'often' ? 3 : 1);
  let hits = 0;
  for (let k = 0; k < 400; k += 1) if (fillToLength(pool, 60000, { lengthOf, weightOf, seed: `w${k}` }).picks.some((e) => e.id === 'often')) hits += 1;
  // Normal share of a two-spot break from ten: 20%; weighted 3x it should be clearly more.
  assert.ok(hits > 400 * 0.32, `often picked in ${hits} of 400`);
  const never = fillToLength(pool, 60000, { lengthOf, weightOf: (e) => (e.id === 'often' ? 0 : 1), seed: 'z' });
  assert.ok(!never.picks.some((e) => e.id === 'often'), 'weight 0 is left out');
  const lead = spot('lead', 15);
  const withLead = fillToLength([...pool, lead, spot('f2', 15)], 60000, { lengthOf, seed: 'l', lead: [lead] });
  assert.equal(withLead.picks[0], lead);
  assert.equal(withLead.filledMs, 60000);
  const cannot = fillToLength(pool.concat(lead), 60000, { lengthOf, seed: 'l', lead: [lead] });
  assert.ok(!cannot.picks.includes(lead) && cannot.exact, 'a lead that would leave a gap waits');
});

test('reachableLengths matches a brute-force check', async () => {
  const { reachableLengths } = await fx.load('core/ad-fill.js');
  const r = fx.rng(7);
  for (let trial = 0; trial < 30; trial += 1) {
    const n = 1 + Math.floor(r() * 6);
    const items = Array.from({ length: n }, (_, k) => spot(`i${k}`, [5, 10, 15, 20, 30, 45][Math.floor(r() * 6)]));
    const brute = new Set();
    for (let mask = 0; mask < 1 << n; mask += 1) {
      let s = 0;
      items.forEach((it, k) => { if (mask & (1 << k)) s += it.s; });
      if (s <= 90) brute.add(s * 1000);
    }
    assert.deepEqual(reachableLengths(items, 90000, lengthOf), [...brute].sort((a, b) => a - b));
  }
});

// ---------- AIRS levels ----------

test('entryAirs reads old weights unchanged; adAirs takes the block, then the channel, then the pool', async () => {
  const w = await fx.load('core/ad-weights.js');
  assert.deepEqual(w.entryAirs({ weight: 1 }), { airs: 'normal', weight: 1 });
  assert.deepEqual(w.entryAirs({}), { airs: 'normal', weight: 1 });
  assert.deepEqual(w.entryAirs({ weight: 3 }), { airs: 'often', weight: 3 });
  assert.deepEqual(w.entryAirs({ weight: 5 }), { airs: 'custom', weight: 5 });
  assert.deepEqual(w.entryAirs({ weight: 0.5 }), { airs: 'custom', weight: 1 }, 'as the old picker read it');
  assert.deepEqual(w.entryAirs({ airs: 'rarely', weight: 1 }), { airs: 'rarely', weight: 0.25 });
  assert.deepEqual(w.entryAirs({ airs: 'custom', weight: 0.5 }), { airs: 'custom', weight: 0.5 });
  assert.deepEqual(w.entryAirs({ airs: 'never' }), { airs: 'normal', weight: 1 }, 'never is a channel or block choice');
  const e = { id: 'x', airs: 'often' };
  const ch = { adWeights: { x: 'rarely' } };
  const block = { adWeights: { x: 'handpicked' } };
  assert.equal(w.adAirs(e, null, null).airs, 'often');
  assert.equal(w.adAirs(e, ch, null).airs, 'rarely');
  assert.equal(w.adAirs(e, ch, block).layer, 'block');
  assert.equal(w.adAirs(e, ch, block).lead, true);
  assert.deepEqual(w.adAirs(e, ch, block, false), { airs: 'normal', weight: 1, lead: false, layer: 'off' });
  assert.equal(w.adAirs(e, { adWeights: { x: 'never' } }, null).weight, 0);
});

test('pickDeterministic: whole-number weights pick exactly as before; Rarely gets about a quarter', async () => {
  const { ib } = await fx.modules();
  const util = await fx.load('core/util.js');
  // The pre-AIRS picker, kept here as the reference.
  const old = (pool, seedKey, slotIndex) => {
    const expanded = [];
    pool.forEach((e) => {
      const wt = Number(e.weight);
      const copies = Number.isFinite(wt) ? Math.min(100, Math.max(1, wt)) : 1;
      for (let i = 0; i < copies; i++) expanded.push(e);
    });
    const cycleLen = expanded.length;
    const cycleIndex = Math.floor(slotIndex / cycleLen);
    const rand = util.mulberry32(util.hashString(`${seedKey}:${cycleIndex}`));
    const out = expanded.slice();
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out[((slotIndex % cycleLen) + cycleLen) % cycleLen];
  };
  const pool = [{ id: 'a', weight: 1 }, { id: 'b', weight: 3 }, { id: 'c' }, { id: 'd', weight: 2.5 }, { id: 'e', weight: 'x' }];
  // The live picker's shuffle is seededShuffle; compare the picks it makes over many slots with
  // the counts the old expansion implies (same multiset per cycle).
  const counts = (pick) => { const c = {}; for (let k = 0; k < 900; k += 1) { const e = pick(pool, 'seed', k); c[e.id] = (c[e.id] || 0) + 1; } return c; };
  assert.deepEqual(counts(ib.pickDeterministic), counts(old));
  const rare = [{ id: 'n1' }, { id: 'n2' }, { id: 'r', airs: 'rarely' }];
  const c = {};
  for (let k = 0; k < 900; k += 1) { const e = ib.pickDeterministic(rare, 'r', k); c[e.id] = (c[e.id] || 0) + 1; }
  assert.equal(c.r, 100, 'a quarter of a normal share: 1 in 9');
  assert.equal(ib.pickDeterministic([{ id: 'z' }], 'q', 0, () => 0), null, 'weight 0 everywhere: nothing');
});

// ---------- In the schedule ----------

/**
 * Every planned break in a window: its length and its segments.
 * @param {object} m modules().
 * @param {object} ch The channel.
 * @param {number} from Start, ms.
 * @param {number} to End, ms.
 * @returns {Array<object>} `{ start, end, segments }` per break.
 */
function breaksBetween(m, ch, from, to) {
  const out = [];
  let t = from;
  while (t < to) {
    const b = m.ib.resolveBreakAt(ch, t);
    const start = b && (b.breakStart != null ? b.breakStart : b.fitBreakStart);
    const end = b && (b.breakEnd != null ? b.breakEnd : b.fitBreakEnd);
    if (b && (b.planned || b.fit) && start != null) {
      if (!out.length || out[out.length - 1].start !== start) out.push({ start, end, segments: b.segments || [] });
      t = Math.max(t + 1000, end);
    } else t += 5000;
  }
  return out;
}

test('a break with a length to fill comes out at that length, and the plan repeats every pass', async () => {
  const m = await fx.modules();
  const pool = [15, 15, 30, 30, 30, 30, 45, 60, 20, 10].map((s, k) => fx.ad(`a${k}`, s));
  const ch = fx.channel(4, { files: [{ path: 'p1.mp4', duration: 1320 }, { path: 'p2.mp4', duration: 1290 }] });
  fx.use(m, fx.config({ channels: [ch], pool, commercials: { timing: 'interval', intervalMinutes: 8, breakSeconds: 120, podMin: undefined, podMax: undefined } }));
  delete m.state.S.config.commercials.podMin;
  delete m.state.S.config.commercials.podMax;
  m.state.bumpConfigGeneration();
  const breaks = breaksBetween(m, ch, D0 + HOUR, D0 + 2 * HOUR);
  assert.ok(breaks.length >= 4, `${breaks.length} breaks`);
  breaks.forEach((b) => assert.ok(Math.abs((b.end - b.start) - 120000) <= 1000, `break of ${(b.end - b.start) / 1000}s`));
  const src = m.schedule.resolveActiveSource(ch, D0 + HOUR);
  const total = src.files.reduce((s, f) => s + f.duration, 0);
  const later = m.schedule.resolveActiveSource(ch, D0 + HOUR + total * 1000 * 5);
  assert.deepEqual(later.files.map((f) => f.duration), src.files.map((f) => f.duration));
  // Off: the old "until the next would pass" picks, never longer than the target.
  m.state.S.config.commercials.exactFill = false;
  m.state.bumpConfigGeneration();
  breaksBetween(m, ch, D0 + HOUR, D0 + 2 * HOUR).forEach((b) => assert.ok(b.end - b.start <= 120500));
});

test('a fitted break is filled from the pool with no placeholder card when the pool can fill it', async () => {
  const m = await fx.modules();
  const pool = [15, 15, 30, 30, 30, 30, 30, 30, 60, 60, 45, 20].map((s, k) => fx.ad(`f${k}`, s));
  const ch = fx.channel(4, { files: [{ path: 'e1.mp4', duration: 1320 }, { path: 'e2.mp4', duration: 1350 }] });
  fx.use(m, fx.config({ channels: [ch], pool, programFit: { enabled: true, fill: 'pool', bumpers: false } }));
  const placeholders = (on) => {
    m.state.S.config.commercials.exactFill = on;
    m.state.bumpConfigGeneration();
    const all = breaksBetween(m, ch, D0 + 2 * HOUR, D0 + 4 * HOUR);
    return { count: all.length, cards: all.flatMap((b) => b.segments).filter((s) => s.type === 'fitPlaceholder').length };
  };
  const on = placeholders(true);
  assert.ok(on.count > 0, 'fitted breaks found');
  assert.equal(on.cards, 0, 'no placeholder with exact fill');
  const off = placeholders(false);
  assert.ok(off.count === on.count, 'the same breaks either way (the plan is the same)');
});

test('Never here leaves an ad out on that channel only; a handpicked ad leads within its hourly limit', async () => {
  const m = await fx.modules();
  const pool = Array.from({ length: 8 }, (_, k) => fx.ad(`n${k}`, 30));
  const star = fx.ad('star', 30);
  pool.push(star);
  const ch = fx.channel(4, { adWeights: { star: 'never' } });
  const other = fx.channel(5);
  fx.use(m, fx.config({ channels: [ch, other], pool, commercials: { timing: 'interval', intervalMinutes: 6, podMin: 2, podMax: 2 } }));
  const ids = (c) => breaksBetween(m, c, D0 + HOUR, D0 + 4 * HOUR).flatMap((b) => b.segments).map((s) => s.entry && s.entry.id);
  assert.ok(!ids(ch).includes('star'), 'never on CH 4');
  assert.ok(ids(other).includes('star'), 'still on CH 5');
  // Handpicked on CH 5: it leads breaks, at most twice per program hour (the default).
  other.adWeights = { star: 'handpicked' };
  m.state.bumpConfigGeneration();
  const src = m.schedule.resolveActiveSource(other, D0 + HOUR);
  const leads = src.files.map((f) => f.fit.segments.filter((s) => s.kind === 'break').flatMap((s) => s.refs).filter((r) => r.entry.id === 'star'));
  const perFile = leads.map((l) => l.length);
  perFile.forEach((n, i) => assert.ok(n >= 1 && n <= 2 * Math.ceil(src.files[i].duration / 3600), `file ${i}: ${n}`));
  leads.flat().forEach((r) => assert.equal(r.swaps, null, 'a handpicked spot is never swapped away'));
});

// ---------- Second slice: breaks sized to the pool, credits absorbing, generated remainders ----------

test('sizeBreaksToPool moves each break to a fillable length within the room it is given', async () => {
  const { sizeBreaksToPool } = await fx.load('core/fit.js');
  const reach = [60, 75, 90, 120, 135, 150, 240].map((s) => s * 1000);
  const r = sizeBreaksToPool([118, 133], reach, { creditsUp: 10, creditsDown: 0, compressUp: 0, compressDown: 0 });
  assert.deepEqual(r.lengths, [120, 135]);
  assert.equal(r.credits, 4, 'two seconds each, paid by the credits');
  assert.equal(r.compress, 0);
  // No room to grow, room to shrink: down to 90 and 120, given back to a squeezed program first.
  const down = sizeBreaksToPool([92, 122], reach, { creditsUp: 0, creditsDown: 3, compressUp: 0, compressDown: 2 });
  assert.deepEqual(down.lengths, [90, 120]);
  assert.equal(down.compress, -2);
  assert.equal(down.credits, -2);
  // Not enough room: a break keeps its length.
  assert.equal(sizeBreaksToPool([100], reach, { creditsUp: 1, creditsDown: 1, compressUp: 0, compressDown: 0 }), null);
  assert.equal(sizeBreaksToPool([120], reach, { creditsUp: 5, creditsDown: 5, compressUp: 0, compressDown: 0 }), null, 'already fillable');
});

/**
 * A fitted channel's plans and the placeholder seconds its breaks show over one pass.
 * @param {object} m modules().
 * @param {object} ch The channel.
 * @returns {{plans: Array<object>, placeholderS: number}} The plans and placeholder seconds.
 */
function fittedPass(m, ch) {
  const src = m.schedule.resolveActiveSource(ch, D0 + HOUR);
  const total = src.files.reduce((a, f) => a + f.duration, 0) * 1000;
  let t = D0 + HOUR;
  let placeholderS = 0;
  const seen = new Set();
  while (t < D0 + HOUR + total) {
    const b = m.ib.resolveBreakAt(ch, t);
    if (b && b.fitBreakStart != null) {
      if (!seen.has(b.fitBreakStart)) {
        seen.add(b.fitBreakStart);
        b.segments.forEach((s) => { if (s.type === 'fitPlaceholder') placeholderS += (s.windowEnd - s.windowStart) / 1000; });
      }
      t = b.fitBreakEnd;
    } else t += 3000;
  }
  return { plans: src.files.map((f) => f.fit), placeholderS };
}

test('fitted breaks are sized to what the pool fills: no placeholder, the program barely moves', async () => {
  const m = await fx.modules();
  const pool = [15, 15, 30, 30, 30, 30, 30, 30, 60, 60].map((s, k) => fx.ad(`f${k}`, s));
  const ch = fx.channel(4, { files: [{ path: 'e1.mp4', duration: 1327 }, { path: 'e2.mp4', duration: 1311 }] });
  fx.use(m, fx.config({ channels: [ch], pool, programFit: { enabled: true, fill: 'pool', bumpers: false, solveBreaks: false } }));
  const before = fittedPass(m, ch);
  assert.ok(before.placeholderS > 0, 'without sizing, a 15 s pool leaves gaps');
  m.state.S.config.programFit.solveBreaks = true;
  m.state.bumpConfigGeneration();
  const after = fittedPass(m, ch);
  assert.equal(after.placeholderS, 0);
  after.plans.forEach((p, i) => {
    assert.equal(p.slotS, before.plans[i].slotS, 'the slot is the same');
    assert.ok(p.rateBody >= 1 && p.rateBody < 1.01, `program speed ${p.rateBody}`);
    p.segments.filter((s) => s.kind === 'break').forEach((s) => assert.equal(Math.round(s.airEnd - s.airStart) % 15, 0));
  });
  // Exact fill off: no sizing either.
  m.state.S.config.commercials.exactFill = false;
  m.state.bumpConfigGeneration();
  assert.equal(m.ib.fitBreakReach(ch, null, m.fit.fitConfigFor(ch, null)), null);
});

test('a movie with a known credits start makes up the seconds in its credits, never slower than real time', async () => {
  const m = await fx.modules();
  const pool = [15, 15, 30, 30, 30, 30, 30, 30, 60, 60, 60, 60].map((s, k) => fx.ad(`f${k}`, s));
  const plan = (file, extra = {}) => {
    const ch = fx.channel(4, { files: [file] });
    fx.use(m, fx.config({ channels: [ch], pool, programFit: { enabled: true, fill: 'pool', bumpers: false, creditsLeadSeconds: 240, ...extra } }));
    return m.schedule.resolveActiveSource(ch, D0 + HOUR).files[0].fit;
  };
  const known = plan({ path: 'mv.mp4', duration: 5123, creditsLeadS: 240, facets: { contentType: 'movie' } });
  assert.ok(known.rateCredits > 1, 'the credits take the seconds');
  assert.equal(known.rateBody, 1, 'the film itself is untouched');
  const unknown = plan({ path: 'mv.mp4', duration: 5123, facets: { contentType: 'movie' } });
  assert.equal(unknown.rateCredits, 1, 'no known credits start: the credits are left alone');
  const episode = plan({ path: 'ep.mp4', duration: 5123, creditsLeadS: 240 });
  assert.equal(episode.rateCredits, 1, 'not a movie: movies only by default');
  const any = plan({ path: 'ep.mp4', duration: 5123, creditsLeadS: 240 }, { creditsAbsorb: 'any' });
  assert.ok(any.rateCredits > 1, '"anything with a known credits start"');
  [known, unknown, episode, any].forEach((p) => assert.ok(p.rateCredits >= 1 && p.rateBody >= 1));
});

test('a few seconds the ads cannot make up go to a generated promo of exactly that length', async () => {
  const m = await fx.modules();
  const pool = Array.from({ length: 12 }, (_, k) => fx.ad(`t${k}`, 30));
  const ch = fx.channel(4, { files: [{ path: 'e1.mp4', duration: 1320 }, { path: 'e2.mp4', duration: 1350 }] });
  fx.use(m, fx.config({
    channels: [ch], pool, programFit: { enabled: true, fill: 'pool', bumpers: false, solveBreaks: false },
    commercials: { autoPromos: true },
  }));
  const pass = fittedPass(m, ch);
  const src = m.schedule.resolveActiveSource(ch, D0 + HOUR);
  let generated = 0;
  let t = D0 + HOUR;
  const end = D0 + HOUR + src.files.reduce((a, f) => a + f.duration, 0) * 1000;
  while (t < end) {
    const b = m.ib.resolveBreakAt(ch, t);
    if (b && b.fitBreakStart != null) {
      generated += b.segments.filter((s) => s.entry && s.entry.generated && s.entry.kind === 'promo').length;
      t = b.fitBreakEnd;
    } else t += 3000;
  }
  assert.ok(generated > 0, 'a generated promo fills a remainder');
  assert.equal(pass.placeholderS, 0);
});

test('config schema 3: every pool entry gets an id', async () => {
  const schema = await fx.load('core/config-schema.js');
  const cfg = { schemaVersion: 2, interstitials: { pool: [{ type: 'commercial' }, { id: 'keep', type: 'commercial' }, { id: '', type: 'commercial' }] } };
  schema.runConfigMigrations(cfg);
  assert.equal(cfg.schemaVersion, schema.CONFIG_SCHEMA_VERSION);
  const ids = cfg.interstitials.pool.map((e) => e.id);
  assert.equal(ids[1], 'keep');
  assert.ok(ids.every((id) => typeof id === 'string' && id.length > 0));
  assert.equal(new Set(ids).size, 3);
});
