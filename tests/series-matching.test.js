// Content analysis, rest of phase 2a (docs/design/20 C11): matching a series' episodes by audio
// fingerprint (main/media/fingerprint.js), credits rolls (breakdetect.js findRollingCredits), which
// source wins (core/content-marks.js), the tag, the REVIEW decisions (library/break-marks.js) and the
// format's cut settings in a fitted plan (core/fit.js planFit).
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');
const fp = require('../main/media/fingerprint.js');
const bd = require('../main/media/breakdetect.js');

// ---------- Synthetic sound ----------

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// Chords that change every 0.15-0.55 s, with a little noise: different for every seed.
function synth(seed, seconds) {
  const r = rng(seed);
  const n = Math.round(seconds * fp.RATE);
  const out = new Float64Array(n);
  let i = 0;
  while (i < n) {
    const len = Math.round((0.15 + r() * 0.4) * fp.RATE);
    const freqs = [0, 1, 2, 3, 4].map(() => 150 + r() * 2200);
    const amps = freqs.map(() => 1000 + r() * 4000);
    for (let k = 0; k < len && i < n; k += 1, i += 1) {
      const t = i / fp.RATE;
      let v = 0;
      for (let q = 0; q < freqs.length; q += 1) v += amps[q] * Math.sin(2 * Math.PI * freqs[q] * t);
      out[i] = v + (r() - 0.5) * 800;
    }
  }
  return out;
}

// The same sound as re-encoded: a different level and its own noise.
function copyOf(x, seed, gain = 1) {
  const r = rng(seed);
  return x.map((v) => v * gain + (r() - 0.5) * 1500);
}

function join(...parts) {
  const out = new Int16Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  parts.forEach((p) => {
    for (let i = 0; i < p.length; i += 1) out[at + i] = Math.max(-32767, Math.min(32767, Math.round(p[i])));
    at += p.length;
  });
  return out;
}

const THEME = synth(99, 30);
const CREDITS = synth(77, 40);
const LOGO = synth(55, 12);

// An episode: a cold open of `coldS`, the theme, its own story, the credits music, a short scene, the logo.
function episode(seed, coldS, storyS = 200) {
  return join(synth(seed, coldS), copyOf(THEME, seed + 1, 0.9), synth(seed + 2, storyS), copyOf(CREDITS, seed + 3), synth(seed + 4, 8), copyOf(LOGO, seed + 5));
}

// ---------- Matching ----------

test('fingerprint matching finds a shared stretch at a known offset in synthetic audio', () => {
  const a = fp.fingerprintSamples(join(synth(1, 50.3), copyOf(THEME, 5), synth(2, 120)));
  const b = fp.fingerprintSamples(join(synth(3, 12.7), copyOf(THEME, 6, 0.8), synth(4, 140)));
  assert.equal(a.stepS, 0.1);
  const runs = fp.matchPair(a.codes, b.codes);
  assert.equal(runs.length, 1, 'one shared stretch and nothing else');
  const [r] = runs;
  assert.ok(Math.abs(r.aStart - 50.3) <= 1, `starts at 50.3 in a (${r.aStart})`);
  assert.ok(Math.abs(r.bStart - 12.7) <= 1, `starts at 12.7 in b (${r.bStart})`);
  assert.ok(r.aEnd - r.aStart >= 27, 'nearly all of the 30 s theme');
  assert.deepEqual(fp.matchPair(a.codes, fp.fingerprintSamples(synth(8, 150)).codes), [], 'unrelated sound shares nothing');
});

test('silence is masked: two silent stretches don’t match', () => {
  const quiet = new Float64Array(fp.RATE * 40);
  const a = fp.fingerprintSamples(join(synth(1, 20), quiet, synth(2, 20)));
  const b = fp.fingerprintSamples(join(synth(3, 30), quiet, synth(4, 20)));
  assert.deepEqual(fp.matchPair(a.codes, b.codes), []);
});

test('comparing a series finds each episode’s title sequence, credits and trailing cards', async () => {
  const colds = [40, 75, 20, 55];
  const eps = colds.map((c, i) => {
    const samples = episode(10 * (i + 1), c, 180 + i * 10);
    return { codes: fp.fingerprintSamples(samples).codes, duration: samples.length / fp.RATE };
  });
  const out = await fp.matchSeries(eps, { yieldNow: async () => {} });
  out.forEach((res, i) => {
    const { intro, credits, cards } = res.marks;
    assert.ok(intro, `episode ${i + 1} has an intro`);
    assert.ok(Math.abs(intro.startS - colds[i]) <= 1.5, `intro starts after the cold open (${intro.startS} vs ${colds[i]})`);
    assert.ok(Math.abs(intro.endS - (colds[i] + 30)) <= 2.5, `intro ends with the theme (${intro.endS})`);
    assert.equal(intro.source, 'series');
    assert.ok(intro.confidence >= 0.85, 'two or more partners agree');
    const creditsAt = colds[i] + 30 + 180 + i * 10;
    assert.ok(credits && Math.abs(credits.startS - creditsAt) <= 1.5, `credits at ${creditsAt} (${credits && credits.startS})`);
    assert.ok(cards && cards.startS > credits.endS, 'the logo after the credits is the trailing cards');
  });
});

test('classifyEpisode: a copy of the same episode says nothing; a recap is clips from another episode’s middle', () => {
  const copy = fp.classifyEpisode({ duration: 1300 }, [{ duration: 1300, runs: [{ aStart: 0, aEnd: 1290, bStart: 0, bEnd: 1290 }] }]);
  assert.deepEqual(copy, {});
  const marks = fp.classifyEpisode({ duration: 1300 }, [{
    duration: 1300,
    runs: [
      { aStart: 2, aEnd: 9, bStart: 500, bEnd: 507 },
      { aStart: 10, aEnd: 24, bStart: 800, bEnd: 814 },
      { aStart: 60, aEnd: 90, bStart: 30, bEnd: 60 },
    ],
  }]);
  assert.deepEqual(marks.intro, { startS: 60, endS: 90, source: 'series', confidence: 0.6 });
  assert.deepEqual(marks.recap, { startS: 2, endS: 24, source: 'series', confidence: 0.6 });
  // Two partners agree the credits run to 1290; one heard a separate "card" from 1270: cards start after the credits.
  const tail = (cards) => ({ duration: 1300, runs: cards ? [{ aStart: 1200, aEnd: 1265, bStart: 1200, bEnd: 1265 }, { aStart: 1270, aEnd: 1298, bStart: 1270, bEnd: 1298 }] : [{ aStart: 1200, aEnd: 1290, bStart: 1200, bEnd: 1290 }] });
  const split = fp.classifyEpisode({ duration: 1300 }, [tail(false), tail(false), tail(true)]);
  assert.equal(split.credits.endS, 1290);
  assert.ok(!split.cards || split.cards.startS >= split.credits.endS, 'never inside the credits');
});

let svc2 = null;
test('the fingerprint service decodes a file once and matches from the cache', async () => {
  const rows = new Map();
  const cache = { get: (k) => (rows.has(k) ? { value: rows.get(k) } : null), set: (k, v) => rows.set(k, v) };
  const samples = { a: join(synth(1, 20), copyOf(THEME, 2), synth(3, 60)), b: join(synth(4, 35), copyOf(THEME, 5), synth(6, 60)) };
  let runs = 0;
  const fsImpl = { promises: { stat: async () => ({ isFile: () => true, size: 10, mtimeMs: 5 }) } };
  let tails = 0;
  const svc = fp.createFingerprintService({
    cache, fsImpl, getFfmpegPath: () => 'ffmpeg',
    run: async (ff, file) => { runs += 1; return fp.fingerprintSamples(samples[file]); },
    runTail: async () => { tails += 1; return null; },
  });
  const first = await svc.fingerprint('a');
  assert.equal(first.cached, false);
  assert.equal((await svc.fingerprint('a')).cached, true);
  await svc.fingerprint('b');
  assert.equal(runs, 2);
  assert.equal(tails, 2, 'one picture pass per file too');
  // A print cached before the picture pass existed gets only that pass.
  rows.set('a', { ...rows.get('a') });
  delete rows.get('a').tail;
  svc2 = fp.createFingerprintService({ cache, fsImpl, getFfmpegPath: () => 'ffmpeg', run: async () => { runs += 1; return null; }, runTail: async () => { tails += 1; return null; } });
  await svc2.fingerprint('a');
  assert.deepEqual([runs, tails], [2, 3]);
  const { results, missing } = await svc.matchSeries([{ ref: 'a' }, { ref: 'b' }]);
  assert.equal(missing, 0);
  assert.ok(Math.abs(results.a.marks.intro.startS - 20) <= 1.5);
  assert.ok(Math.abs(results.b.marks.intro.startS - 35) <= 1.5);
  assert.deepEqual(Array.from(fp.unpackCodes(fp.packCodes(Uint16Array.from([1, 2, 0x8000])))), [1, 2, 0x8000]);
});

test('findRollingCredits finds a steady upward roll of text, and nothing in a still picture', () => {
  const w = 96;
  const h = 54;
  const r = rng(3);
  // A tall page of white "text" on black that scrolls up two rows a frame.
  const page = new Uint8Array(w * 2000);
  for (let y = 0; y < 2000; y += 1) if (y % 6 < 2) for (let x = 10; x < 86; x += 1) page[y * w + x] = r() < 0.5 ? 230 : 0;
  const scene = () => { const f = new Uint8Array(w * h); for (let i = 0; i < f.length; i += 1) f[i] = 60 + (i % 7); return f; };
  const frames = [];
  for (let i = 0; i < 40; i += 1) frames.push(scene());
  for (let i = 0; i < 120; i += 1) frames.push(page.slice(i * 2 * w, i * 2 * w + w * h));
  const roll = bd.findRollingCredits(frames, { startS: 1000 });
  assert.ok(roll, 'found');
  assert.ok(Math.abs(roll.startS - 1020) <= 1, `starts when the roll does (${roll.startS})`);
  assert.ok(roll.confidence < 0.5, 'weaker than a series match: it waits in REVIEW');
  assert.equal(bd.findRollingCredits(frames.slice(0, 40), { startS: 1000 }), null);
});

// ---------- Which source wins, the tag, REVIEW ----------

test('the priority order: a hand mark stays; chapters beat a series match, which beats black frames', async () => {
  const cm = await fx.load('core/content-marks.js');
  const hand = { startS: 10, endS: 40, source: 'hand', confidence: 1 };
  const series = { startS: 12, endS: 41, source: 'series', confidence: 0.9 };
  const chapters = { startS: 11, endS: 40, source: 'chapters', confidence: 0.95 };
  assert.deepEqual(cm.mergeMarks({ intro: hand }, { intro: chapters }).intro, hand);
  assert.deepEqual(cm.mergeMarks({ intro: chapters }, { intro: series }).intro, chapters);
  assert.deepEqual(cm.mergeMarks({ intro: series }, { intro: { ...series, startS: 13 } }).intro.startS, 13, 'a re-run refreshes its own');
  assert.deepEqual(cm.mergeMarks({ intro: { rejected: true, source: 'hand' } }, { intro: series }).intro.rejected, true, 'a rejection holds');

  const marks = await fx.load('library/break-marks.js');
  const file = { path: 'e1.mp4', duration: 1320, creditsFound: { at: 1290, leadS: 30, density: 0.7, source: 'black' }, breakMarks: [{ at: 1180, strength: 0.8 }] };
  const fields = marks.seriesFields(file, { credits: { startS: 1230, endS: 1300, source: 'series', confidence: 0.9 } });
  assert.deepEqual(fields.creditsFound, { at: 1230, leadS: 90, density: 0.9, source: 'series' }, 'a series-matched credits start beats the black-frame one');
  assert.equal(fields.contentMarks.tag.startS, 1180, 'the tag runs from the last act break…');
  assert.equal(fields.contentMarks.tag.endS, 1230, '…to the credits');
  const chap = { ...file, creditsFound: { at: 1250, leadS: 70, density: 0.95, source: 'chapters' }, contentMarks: { credits: { startS: 1250, endS: 1320, source: 'chapters', confidence: 0.95 } } };
  assert.equal(marks.seriesFields(chap, { credits: { startS: 1230, endS: 1300, source: 'series', confidence: 0.9 } }).creditsFound.source, 'chapters');
});

test('REVIEW lists uncertain marks once per file, and accept, move and reject become hand marks', async () => {
  const marks = await fx.load('library/break-marks.js');
  const file = {
    path: 'show/e1.mp4', duration: 1320, breakMarks: [{ at: 1150, strength: 1, chapter: true }],
    contentMarks: {
      intro: { startS: 30, endS: 60, source: 'series', confidence: 0.45 },
      credits: { startS: 1240, endS: 1300, source: 'series', confidence: 0.95 },
      postCredits: { startS: 1300, endS: 1315, source: 'series', confidence: 0.4 },
    },
  };
  const config = { channels: [{ number: 4, files: [file] }, { number: 9, files: [{ ...file }] }] };
  const rows = marks.marksForReview(config, 0.5);
  assert.deepEqual(rows.map((r) => [r.kind, r.channels]), [['intro', [4, 9]], ['postCredits', [4, 9]]]);
  assert.deepEqual(marks.marksForReview(config, 0), [], 'never');
  assert.deepEqual(marks.reviewFields(file, 'intro', 'accept').contentMarks.intro, { startS: 30, endS: 60, source: 'hand', confidence: 1 });
  assert.deepEqual(marks.reviewFields(file, 'intro', 'move', { startS: 28, endS: 61 }).contentMarks.intro, { startS: 28, endS: 61, source: 'hand', confidence: 1 });
  assert.equal(marks.reviewFields(file, 'intro', 'move', { startS: 61, endS: 28 }), null, 'start after end');
  assert.equal(marks.reviewFields(file, 'postCredits', 'reject').contentMarks.postCredits.rejected, true);
  const moved = marks.reviewFields(file, 'credits', 'move', { startS: 1230, endS: 1300 });
  assert.equal(moved.creditsFound.at, 1230);
  assert.deepEqual([moved.contentMarks.tag.startS, moved.contentMarks.tag.endS], [1150, 1230], 'the tag follows the credits');
});

test('REVIEW in the marks editor: its marks become its marks lane, and edits become decisions', async () => {
  const marks = await fx.load('library/break-marks.js');
  const plan = await fx.load('library/splice-plan.js');
  const file = {
    path: 'show/e1.mp4', duration: 1320,
    contentMarks: {
      intro: { startS: 30, endS: 60, source: 'series', confidence: 0.45 },
      credits: { startS: 1240, endS: 1300, source: 'series', confidence: 0.95 },
      postCredits: { startS: 1300, endS: 1315, source: 'series', confidence: 0.4 },
      cards: { startS: 1315, endS: 1320, source: 'hand', confidence: 1, rejected: true },
    },
  };
  const model = marks.reviewModel(file, 'C:/show/e1.mp4');
  const lane = plan.marksOf(model, { withDropped: true });
  assert.deepEqual(lane.map((m) => [m.kind, m.source, m.confidence, m.dropped]),
    [['intro', 'series', 0.45, false], ['credits', 'series', 0.95, false], ['postCredits', 'series', 0.4, false], ['cards', 'hand', 1, true]]);
  assert.equal(plan.clipsOf(model).length, 1, 'the file is one piece');
  assert.deepEqual(marks.reviewDecisions(file, model, 0.5), [{ kind: 'intro', decision: 'accept' }, { kind: 'postCredits', decision: 'accept' }], 'untouched marks to check are accepted');
  const id = (kind) => lane.find((m) => m.kind === kind).id;
  plan.moveMark(model, id('intro'), -2);
  plan.setMarkDropped(model, id('postCredits'), true);
  plan.setMarkDropped(model, id('cards'), false);
  plan.moveMark(model, id('credits'), 5, 'start');
  assert.deepEqual(marks.reviewDecisions(file, model, 0.5), [
    { kind: 'intro', decision: 'move', times: { startS: 28, endS: 58 } },
    { kind: 'credits', decision: 'move', times: { startS: 1245, endS: 1300 } },
    { kind: 'postCredits', decision: 'reject' },
    { kind: 'cards', decision: 'move', times: { startS: 1315, endS: 1320 } },
  ]);
});

// ---------- The format's cut settings ----------

async function fitted(programFit = {}) {
  const m = await fx.modules();
  const ch = fx.channel(4);
  fx.use(m, fx.config({ channels: [ch], programFit: { enabled: true, solveBreaks: false, creditsApplies: 'never', ...programFit } }));
  return { m, cfg: m.fit.fitConfigFor(ch, null) };
}

const MARKED = {
  path: 'e.mp4', duration: 1340,
  contentMarks: {
    recap: { startS: 0, endS: 45, source: 'series', confidence: 0.6 },
    intro: { startS: 70, endS: 130, source: 'series', confidence: 0.9 },
    tag: { startS: 1200, endS: 1240, source: 'black', confidence: 0.7 },
    credits: { startS: 1240, endS: 1310, source: 'series', confidence: 0.9 },
    cards: { startS: 1320, endS: 1340, source: 'series', confidence: 0.9 },
  },
};

test('a file with no marks plans exactly as before', async () => {
  const { m, cfg } = await fitted({ cutWhen: 'always', cutRecap: 'cut', cutTitles: 'cut' });
  const file = { path: 'p.mp4', duration: 1340 };
  const plain = m.fit.planFit(file, 0, true, { ...m.fit.normalizeFitConfig({}), ...cfg, cutWhen: 'time', cutRecap: 'keep', cutTitles: 'keep' }, null);
  assert.deepEqual(m.fit.planFit(file, 0, true, cfg, null), plain);
  assert.equal(plain.cuts, undefined);
});

test('“cut trailing cards” gains exactly their length', async () => {
  const { m, cfg } = await fitted({ cutWhen: 'always', strategy: 'extend' });
  const keep = m.fit.planFit(MARKED, 0, true, { ...cfg, cutCards: 'keep' }, null);
  const cut = m.fit.planFit(MARKED, 0, true, { ...cfg, cutCards: 'cut' }, null);
  assert.equal(keep.airS - cut.airS, 20);
  assert.equal(cut.breakS - keep.breakS, 20, 'the time goes to the breaks');
  assert.deepEqual(cut.cuts, [{ kind: 'cards', from: 1320, to: 1340 }]);
  const last = cut.segments.filter((s) => s.kind !== 'break').pop();
  assert.equal(last.contentStart + (last.airEnd - last.airStart) * last.rate, 1320, 'the program stops where the cards start');
});

test('shortening cuts in the format’s order before speeding up, and the tag is never cut', async () => {
  // 22:20 of program in a 30-minute grid with 8 minutes of breaks a half hour: 22:00 fits.
  const { m, cfg } = await fitted({ strategy: 'trim', minBreakMinutesPerHalfHour: 8, maxSpeedupPct: 4, cutRecap: 'cut' });
  const plan = m.fit.planFit(MARKED, 0, true, cfg, null);
  assert.equal(plan.slotS, 1800);
  assert.deepEqual(plan.cuts.map((c) => c.kind), ['cards'], 'the cards alone made the 20 s');
  assert.equal(plan.rateBody, 1, 'no speed-up was needed');
  const more = m.fit.planFit({ ...MARKED, duration: 1380, contentMarks: { ...MARKED.contentMarks, cards: { startS: 1360, endS: 1380, source: 'series', confidence: 0.9 } } }, 0, true, cfg, null);
  assert.deepEqual(more.cuts.map((c) => c.kind), ['recap', 'cards'], 'then the recap');
  const speedFirst = m.fit.planFit(MARKED, 0, true, { ...cfg, cutOrder: 'credits,speed,cards,recap,titles' }, null);
  assert.equal(speedFirst.cuts, undefined, 'speed first: nothing cut');
  assert.ok(speedFirst.rateBody > 1);
  // Credits cut to their last card, with the tag right before them: the tag stays whole.
  const pieces = (await fx.load('core/content-marks.js')).cutPieces({ contentMarks: { ...MARKED.contentMarks, credits: { startS: 1180, endS: 1310, source: 'series', confidence: 0.9 } } }, 1340, { ...cfg, cutCredits: 'cut' });
  const credits = pieces.filter((p) => p.kind === 'credits');
  assert.ok(credits.every((p) => p.to <= 1200 || p.from >= 1240), 'nothing over the tag is cut');
  assert.equal(credits[credits.length - 1].to, 1305, 'the last card stays');
});

test('shorten the title sequence keeps the theme’s first seconds; breaks never land in a cut or the tag', async () => {
  const { m, cfg } = await fitted({ cutWhen: 'always', cutTitles: 'shorten', titlesKeepSeconds: 10, cutCards: 'keep', breakPlacement: 'spread', breaksPerHalfHour: 4 });
  const plan = m.fit.planFit(MARKED, 0, true, cfg, null);
  assert.deepEqual(plan.cuts, [{ kind: 'titles', from: 80, to: 130 }]);
  const jump = plan.segments.find((s, i) => i > 0 && s.kind === 'content' && plan.segments[i - 1].kind === 'content');
  assert.equal(jump.contentStart, 130, 'the program jumps from 0:80 to 2:10');
  plan.segments.filter((s) => s.kind === 'break').forEach((s) => {
    assert.ok(!(s.contentAt > 80 && s.contentAt < 130), 'not in the cut');
    assert.ok(!(s.contentAt > 1200 && s.contentAt < 1240), 'not in the tag');
  });
  // mapFitAir lands after the cut.
  const air = jump.airStart + 1;
  assert.equal(m.fit.mapFitAir(plan, air).contentS, 131);
});

// ---------- Trailing cards by picture, formats' cuts, the background queue ----------

function frame(seed, flat = false) {
  const r = rng(seed);
  const f = new Uint8Array(fp.TAIL_PX * fp.TAIL_PX);
  for (let i = 0; i < f.length; i += 1) f[i] = flat ? 8 : Math.floor(r() * 255);
  return f;
}

test('trailing cards by picture: shared, non-blank frames at the very end, black after them ignored', () => {
  const logo = [frame(900), frame(901), frame(902), frame(903)];
  // 10 s of this episode's own picture, a 6 s logo (each card held 1.5 s), then 2 s of black.
  const tail = (seed) => [
    ...Array.from({ length: 20 }, (_, i) => frame(seed + i)),
    ...logo.flatMap((f) => [f, f, f]),
    ...Array.from({ length: 4 }, () => frame(0, true)),
  ];
  const seen = fp.matchTailPictures(tail(100), tail(300));
  assert.deepEqual(seen, { fromEndS: 8, toEndS: 2, cardsFromEndS: 8 });
  assert.equal(fp.matchTailPictures(tail(100), Array.from({ length: 30 }, (_, i) => frame(700 + i))), null, 'nothing shared');
  const black = Array.from({ length: 30 }, () => frame(0, true));
  assert.equal(fp.matchTailPictures(black, black), null, 'black matches black, but says nothing');
  const marks = fp.classifyEpisode({ duration: 1300 }, [
    { duration: 1300, runs: [{ aStart: 1240, aEnd: 1298, bStart: 1240, bEnd: 1298 }], cards: { startS: 1290, endS: 1298 } },
    { duration: 1300, runs: [{ aStart: 1240, aEnd: 1298, bStart: 1240, bEnd: 1298 }], cards: { startS: 1290, endS: 1298 } },
  ]);
  assert.deepEqual(marks.cards, { startS: 1290, endS: 1298, source: 'series', confidence: 0.85 });
  assert.equal(marks.credits.endS, 1290, 'the credits stop where the cards start');
  const roll = fp.classifyEpisode({ duration: 1300 }, [1, 2].map(() => ({ duration: 1300, runs: [{ aStart: 1260, aEnd: 1298, bStart: 1260, bEnd: 1298 }], cards: { startS: 1261, endS: 1298 } })));
  assert.equal(roll.cards, undefined, 'a credits roll over the same picture every week isn’t cards');
  const seenOnly = fp.classifyEpisode({ duration: 1300 }, [1, 2].map(() => ({ duration: 1300, runs: [], credits: { startS: 1262, endS: 1292 }, cards: { startS: 1292, endS: 1298 } })));
  assert.deepEqual([seenOnly.credits.startS, seenOnly.credits.endS, seenOnly.credits.confidence], [1262, 1292, 0.85], 'credits the sound missed, seen in the picture');
  const atEdge = fp.classifyEpisode({ duration: 1300 }, [1, 2].map(() => ({ duration: 1300, runs: [], credits: { startS: 1261, endS: 1292, edge: true } })));
  assert.equal(atEdge.credits.confidence, 0.45, 'may have started before the frames read: checked in REVIEW');
  assert.deepEqual([roll.credits.startS, roll.credits.endS], [1260, 1298]);
  const frames = [frame(1), frame(2)];
  assert.deepEqual(fp.unpackFrames(fp.packFrames(frames)).map((f) => Array.from(f)), frames.map((f) => Array.from(f)));
});

test('a format can set what it cuts; Auto and formats without cuts add nothing', async () => {
  const f = await fx.load('core/formats.js');
  const rerun = f.formatFitFields(f.formatById('cable-rerun', {}));
  assert.equal(rerun.cutRecap, 'cut');
  assert.equal(rerun.cutTitles, 'shorten');
  assert.equal(rerun.titlesKeepSeconds, 10);
  const sitcom = f.formatFitFields(f.formatById('sitcom-1990s', {}));
  assert.ok(!('cutRecap' in sitcom) && !('cutTitles' in sitcom) && !('cutCards' in sitcom));
  const { m } = await fitted({ format: 'cable-rerun' });
  const ch = fx.channel(4, { programFit: { mode: 'on', format: 'cable-rerun' } });
  fx.use(m, fx.config({ channels: [ch], programFit: { enabled: true, solveBreaks: false } }));
  const cfg = m.fit.fitConfigFor(ch, null);
  assert.equal(cfg.cutRecap, 'cut');
  const own = fx.channel(5, { programFit: { mode: 'on', format: 'cable-rerun', cutRecap: 'keep' } });
  assert.equal(m.fit.fitConfigFor(own, null).cutRecap, 'keep', 'the channel’s own setting wins over its format');
});

test('the background queue reads unread files first, then compares each series once', async () => {
  const q = await fx.load('library/analysis-queue.js');
  const read = { breakMarks: [], creditsFound: null, contentEndS: null, chapters: [] };
  const config = {
    analysis: { newFiles: true },
    channels: [{
      number: 4,
      files: [
        { path: 'C:/show/e1.mp4', duration: 1300, ...read },
        { path: 'C:/show/e2.mp4', duration: 1300 },
        { path: 'C:/show/e3.mp4', duration: 1300, ...read },
        { path: 'mediasource:cloud:x', duration: 1300 },
      ],
    }],
  };
  assert.equal(q.analysingNewFiles(config), true);
  assert.equal(q.analysingNewFiles({}), false, 'off unless switched on');
  assert.equal(q.nextAnalysisStep(config, new Set()).file.path, 'C:/show/e2.mp4');
  assert.equal(q.nextAnalysisStep(config, new Set(), new Set(['C:/show/e2.mp4'])).group.length, 3, 'a file that couldn’t be read waits');
  Object.assign(config.channels[0].files[1], read);
  const step = q.nextAnalysisStep(config, new Set());
  assert.deepEqual(step.group.map((f) => f.path), ['C:/show/e1.mp4', 'C:/show/e2.mp4', 'C:/show/e3.mp4']);
  assert.equal(q.nextAnalysisStep(config, new Set([step.key])), null, 'each series once a session');
  assert.equal(q.nextAnalysisStep({ ...config, analysis: { newFiles: true, matchSeries: false } }, new Set()), null);
});

// ---------- Recap end, cut orders, progress, the matching process ----------

test('a recap ends in a cut: its end moves to a fade within 5 s, or it waits in REVIEW', async () => {
  const marks = await fx.load('library/break-marks.js');
  const recap = { startS: 0, endS: 42, source: 'series', confidence: 0.6 };
  assert.equal(marks.snapRecapEnd(recap, [{ at: 45.5, strength: 0.4 }, { at: 300, strength: 1 }]).endS, 45.5);
  const lonely = marks.snapRecapEnd(recap, [{ at: 60, strength: 1 }]);
  assert.deepEqual([lonely.endS, lonely.confidence], [42, 0.45]);
  const file = { path: 'e.mp4', duration: 1300, breakMarks: [{ at: 39, strength: 0.5 }] };
  assert.equal(marks.seriesFields(file, { recap }).contentMarks.recap.endS, 39);
});

test('any order of the five steps is a cut order; formats and the choice list carry custom ones', async () => {
  const cm = await fx.load('core/content-marks.js');
  assert.equal(cm.normalizeCutOrder('speed, titles,credits,recap,cards'), 'speed,titles,credits,recap,cards');
  assert.equal(cm.normalizeCutOrder('speed,titles,credits,recap'), null, 'a step missing');
  assert.equal(cm.normalizeCutOrder('speed,speed,credits,recap,cards'), null, 'a step twice');
  assert.equal(cm.describeCutOrder('recap,cards,titles,credits,speed'), 'Recap, Trailing cards, Title sequence, Credits, Speed');
  const m = await fx.modules();
  assert.equal(m.fit.normalizeFitConfig({ cutOrder: 'recap,cards,titles,credits,speed' }).cutOrder, 'recap,cards,titles,credits,speed');
  assert.equal(m.fit.normalizeFitConfig({ cutOrder: 'nonsense' }).cutOrder, 'cards,recap,credits,titles,speed');
  const f = await fx.load('core/formats.js');
  assert.equal(f.formatFitFields({ ...f.formatById('sitcom-1990s', {}), cutOrder: 'recap,cards,titles,credits,speed' }).cutOrder, 'recap,cards,titles,credits,speed');
  const reg = await fx.load('core/settings-registry.js');
  const choices = reg.choicesFor(reg.settingById('program-fit-cutOrder'), { channels: [{ programFit: { cutOrder: 'titles,recap,cards,credits,speed' } }] });
  assert.equal(choices.length, 5, 'the four presets and the channel’s own');
  assert.equal(choices[4][1], 'Title sequence, Recap, Trailing cards, Credits, Speed');
  // A custom order changes what goes first.
  const { cfg } = await fitted({ strategy: 'trim', minBreakMinutesPerHalfHour: 8, cutRecap: 'cut' });
  // 40 s over: the cards (20 s) and then the recap by default, the recap (45 s) alone when it comes first.
  const over = { ...MARKED, duration: 1360, contentMarks: { ...MARKED.contentMarks, cards: { startS: 1340, endS: 1360, source: 'series', confidence: 0.9 } } };
  assert.deepEqual(m.fit.planFit(over, 0, true, cfg, null).cuts.map((c) => c.kind), ['recap', 'cards']);
  const recapFirst = m.fit.planFit(over, 0, true, { ...cfg, cutOrder: 'recap,cards,credits,titles,speed' }, null);
  assert.deepEqual(recapFirst.cuts.map((c) => c.kind), ['recap'], 'the recap alone made the time');
});

test('background analysis progress reads in words', async () => {
  const q = await fx.load('library/analysis-queue.js');
  assert.equal(q.analysisStatusText({ done: 0 }, false), '');
  assert.equal(q.analysisStatusText({ done: 0, left: null }, true), 'Waiting to start.');
  assert.equal(q.analysisStatusText({ running: true, done: 3, compared: 1, left: 40, current: ['C:', 'shows', 'a', 'e04.mp4'].join(String.fromCharCode(92)) }, true), '40 to read · 3 read this session · 1 series compared · now: e04.mp4');
});

test('matching runs in its own process when it can, and here when that process fails', async () => {
  const rows = new Map();
  const cache = { get: (k) => (rows.has(k) ? { value: rows.get(k) } : null), set: (k, v) => rows.set(k, v) };
  const fsImpl = { promises: { stat: async () => ({ isFile: () => true, size: 10, mtimeMs: 5 }) } };
  const samples = { a: join(synth(1, 20), copyOf(THEME, 2), synth(3, 60)), b: join(synth(4, 35), copyOf(THEME, 5), synth(6, 60)) };
  const base = { cache, fsImpl, getFfmpegPath: () => 'ffmpeg', run: async (ff, file) => fp.fingerprintSamples(samples[file]), runTail: async () => null };
  const local = fp.createFingerprintService(base);
  await local.fingerprint('a');
  await local.fingerprint('b');
  const expected = (await local.matchSeries([{ ref: 'a' }, { ref: 'b' }])).results;
  // A stand-in for utilityProcess.fork that runs the worker's job on what it is sent.
  const { EventEmitter } = require('node:events');
  let sent = null;
  const fork = (modulePath) => {
    assert.match(modulePath, /fingerprint-worker\.js$/);
    const child = new EventEmitter();
    child.pid = process.pid;
    child.kill = () => {};
    child.postMessage = async (msg) => {
      sent = msg;
      const episodes = msg.episodes.map((ep) => ({ ...ep, codes: ep.codes ? fp.unpackCodes(ep.codes) : null, tail: null }));
      child.emit('message', { results: await fp.matchSeries(episodes, { yieldNow: async () => {} }) });
    };
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  const viaWorker = await fp.createFingerprintService({ ...base, fork }).matchSeries([{ ref: 'a' }, { ref: 'b' }]);
  assert.equal(typeof sent.episodes[0].codes, 'string', 'the process gets the packed codes');
  assert.deepEqual(viaWorker.results, expected);
  const broken = await fp.createFingerprintService({ ...base, fork: () => { throw new Error('no'); } }).matchSeries([{ ref: 'a' }, { ref: 'b' }]);
  assert.deepEqual(broken.results, expected, 'a process that can’t start falls back to matching here');
});

test('still text credits over a scene: lines of text card after card, and not a busy picture', () => {
  const w = 96;
  const h = 54;
  // A quiet scene that drifts slowly.
  const scene = (t) => { const f = new Uint8Array(w * h); for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) f[y * w + x] = 40 + ((x + y + t) % 40); return f; };
  // A card: three lines of bright strokes at rows that change every 3 s.
  const card = (t) => {
    const f = scene(t);
    const top = 12 + (Math.floor(t / 6) % 3) * 6;
    [top, top + 4, top + 8].forEach((y) => { for (let x = 20 + (y % 5); x < 76; x += 3) { f[y * w + x] = 230; f[y * w + x + 1] = 230; } });
    return f;
  };
  const frames = [...Array.from({ length: 60 }, (_, i) => scene(i)), ...Array.from({ length: 70 }, (_, i) => card(60 + i))];
  const found = bd.findStillTextCredits(frames, { startS: 1000 });
  assert.ok(found, 'found');
  assert.ok(Math.abs(found.startS - 1030) <= 1, `starts with the first card (${found.startS})`);
  assert.equal(found.confidence, 0.35, 'always checked in REVIEW');
  assert.equal(bd.findStillTextCredits(frames.slice(0, 60), { startS: 1000 }), null, 'a quiet scene has no text');
  const r = rng(4);
  const busy = Array.from({ length: 80 }, () => Uint8Array.from({ length: w * h }, () => Math.floor(r() * 255)));
  assert.equal(bd.findStillTextCredits(busy, { startS: 1000 }), null, 'detail everywhere isn’t lines of text');
});
