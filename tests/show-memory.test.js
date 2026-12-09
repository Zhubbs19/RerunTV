// Show memory (docs/design/20 C12.1, main/library/show-memory.js): a profile learned from a show's
// episodes recognises a renamed copy by its sound (and knows which episode it is), a new episode by the
// show's theme, survives export and import on a clean library, and forgets what it is told to.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fp = require('../main/media/fingerprint.js');
const memory = require('../main/library/show-memory.js');
const { createLibraryService } = require('../main/library/service');

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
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
const copyOf = (x, seed, gain = 1) => { const r = rng(seed); return x.map((v) => v * gain + (r() - 0.5) * 1500); };
function join(...parts) {
  const out = new Int16Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  parts.forEach((p) => { for (let i = 0; i < p.length; i += 1) out[at + i] = Math.max(-32767, Math.min(32767, Math.round(p[i]))); at += p.length; });
  return out;
}

const THEME = synth(99, 30);
const CREDITS = synth(77, 30);
// An episode: a cold open, the theme, its own story, the credits.
const story = (seed) => synth(seed + 2, 240);
const episode = (seed, cold) => join(synth(seed, cold), copyOf(THEME, seed + 1, 0.9), story(seed), copyOf(CREDITS, seed + 3));

const SAMPLES = {
  '/shows/Harbor Days/S01E01.mkv': episode(10, 40),
  '/shows/Harbor Days/S01E02.mkv': episode(20, 70),
  '/shows/Harbor Days/S01E03.mkv': episode(30, 25),
  // The same episode 2, re-encoded and renamed: its story is the same sound.
  '/elsewhere/VIDEO_TS_01.mkv': join(synth(555, 15), copyOf(THEME, 556), copyOf(story(20), 557, 0.8), copyOf(CREDITS, 558)),
  // A new episode the show has never seen, with a meaningless name.
  '/elsewhere/Saturday tape 3.mkv': episode(40, 55),
  // Something else entirely.
  '/elsewhere/other show.mkv': join(synth(901, 60), synth(902, 200)),
};

function fakePrints() {
  const rows = new Map();
  const cache = { get: (k) => (rows.has(k) ? { value: rows.get(k) } : null), set: (k, v) => rows.set(k, v) };
  const fsImpl = { promises: { stat: async (ref) => { if (!SAMPLES[ref]) throw new Error('missing'); return { isFile: () => true, size: SAMPLES[ref].length, mtimeMs: 1 }; } } };
  return fp.createFingerprintService({
    cache, fsImpl, getFfmpegPath: () => 'ffmpeg',
    run: async (ff, ref) => fp.fingerprintSamples(SAMPLES[ref]), runTail: async () => null,
  });
}

function service(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reruntv-shows-'));
  return { dir, svc: createLibraryService({ dir, videoExtensions: new Set(['.mkv']), fingerprinter: fakePrints(), ...opts }) };
}

const HARBOR = [1, 2, 3].map((e) => ({ ref: `/shows/Harbor Days/S01E0${e}.mkv`, season: 1, episode: e, title: `Episode ${e}` }));

test('a learned show recognises a renamed copy by its sound, a new episode by its theme, and nothing else', async () => {
  const { svc } = service();
  const learned = await svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR }] });
  assert.equal(learned.learned.length, 1);
  const summary = learned.learned[0];
  assert.equal(summary.episodes, 3);
  assert.equal(summary.intro, true, 'its title sequence is remembered');
  assert.ok(Math.abs(summary.introLengthS - 30) <= 3);
  const { results } = await svc.api.recognizeFiles({ refs: Object.keys(SAMPLES).filter((r) => r.startsWith('/elsewhere')) });
  const copy = results['/elsewhere/VIDEO_TS_01.mkv'];
  assert.deepEqual([copy.name, copy.how, copy.season, copy.episode, copy.title], ['Harbor Days', 'episode', 1, 2, 'Episode 2']);
  const fresh = results['/elsewhere/Saturday tape 3.mkv'];
  assert.deepEqual([fresh.name, fresh.how], ['Harbor Days', 'theme']);
  assert.equal(fresh.episode, undefined, 'the show is known, the episode isn’t');
  assert.equal(results['/elsewhere/other show.mkv'], null);
  assert.deepEqual(svc.api.listShows().map((s) => s.name), ['Harbor Days']);
});

test('learning again grows a profile; the folder alone is a weak match', async () => {
  const { svc } = service();
  await svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR.slice(0, 2) }] });
  await svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR.slice(1) }] });
  assert.equal(svc.api.listShows()[0].episodes, 3, 'episodes 1-3, the second once');
  // A file learned without its season and number, then again with them, is one episode.
  const bare = service();
  await bare.svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR.map(({ ref }) => ({ ref })) }] });
  await bare.svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR.map(({ ref }) => ({ ref })) }] });
  assert.equal(bare.svc.api.listShows()[0].episodes, 3, 'the same files twice');
  await bare.svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR }] });
  assert.equal(bare.svc.api.listShows()[0].episodes, 3, 'and once more with their numbers');
  const profile = svc.store.load().shows['show-harbor-days'];
  const hit = memory.recognize([profile], { ref: '/shows/Harbor Days/S01E09.mkv', codes: null, duration: 0 });
  assert.deepEqual([hit.how, hit.confidence], ['folder', 0.6]);
});

test('an exported profile imported on a clean library recognises the same files; forgetting works', async () => {
  const first = service();
  await first.svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR }] });
  const file = first.svc.api.exportShow({ id: 'show-harbor-days' });
  assert.equal(file.kind, 'reruntv-show');
  assert.deepEqual(file.profile.naming.folders, [], 'folders are this computer’s and stay here');
  const text = JSON.stringify(file);
  assert.ok(!text.includes('/shows/'), 'no paths in the file');
  const second = service();
  const imported = second.svc.api.importShow({ data: JSON.parse(text) });
  assert.equal(imported.name, 'Harbor Days');
  const { results } = await second.svc.api.recognizeFiles({ refs: ['/elsewhere/VIDEO_TS_01.mkv', '/elsewhere/Saturday tape 3.mkv'] });
  assert.equal(results['/elsewhere/VIDEO_TS_01.mkv'].episode, 2);
  assert.equal(results['/elsewhere/Saturday tape 3.mkv'].how, 'theme');
  assert.throws(() => second.svc.api.importShow({ data: { kind: 'something-else' } }), /isn’t a RerunTV show profile/);
  second.svc.api.forgetShow({ id: 'show-harbor-days', part: 'sound' });
  assert.equal(second.svc.api.listShows()[0].intro, false);
  const again = await second.svc.api.recognizeFiles({ refs: ['/elsewhere/Saturday tape 3.mkv'] });
  assert.equal(again.results['/elsewhere/Saturday tape 3.mkv'], null, 'without its theme a new episode isn’t known');
  second.svc.api.forgetShow({ id: 'show-harbor-days' });
  assert.deepEqual(second.svc.api.listShows(), []);
});

// ---------- Two stories in a file ----------

const STING = synth(444, 5);
const quiet = (s) => new Float64Array(Math.round(s * fp.RATE));
// A half hour of two stories: theme, story one, a breath of quiet, the title-card sting, story two, credits.
const twoStories = (seed, storyOne) => join(
  synth(seed, 10), copyOf(THEME, seed + 1), synth(seed + 2, storyOne), quiet(1.5), copyOf(STING, seed + 3), synth(seed + 4, 300 - storyOne), copyOf(CREDITS, seed + 5),
);

test('two stories in a file: the second one’s sting is found, the split snapped to the quiet before it', async () => {
  const lengths = [140, 170, 155, 185];
  const eps = lengths.map((one, i) => {
    const samples = twoStories(1000 + i * 10, one);
    return { codes: fp.fingerprintSamples(samples).codes, duration: samples.length / fp.RATE };
  });
  const out = await fp.matchSeries(eps, { yieldNow: async () => {} });
  out.forEach((res, i) => {
    const story = res.marks.story2;
    const expected = 10 + 30 + lengths[i];
    assert.ok(story, `episode ${i + 1} has a second story`);
    assert.ok(Math.abs(story.atS - expected) <= 1, `split at ${story.atS}, the quiet starts at ${expected}`);
    assert.ok(story.startS >= expected - 1 && story.startS <= expected + 4, `the sting is found where it is (${story.startS})`);
  });
  // The show learns the shape, and finds the split in a new file of it by itself.
  const profile = memory.buildProfile({
    name: 'Fin and Friends',
    episodes: eps.map((ep, i) => ({ ref: `/cartoons/ep${i + 1}.mkv`, codes: ep.codes, duration: ep.duration, marks: out[i].marks, season: 1, episode: i + 1 })),
  });
  assert.equal(profile.shape.storiesPerFile, 2);
  assert.ok(profile.sound.sting && profile.sound.sting.lengthS >= 3);
  const fresh = twoStories(5000, 200);
  const hit = memory.recognize([profile], { ref: '/tapes/x.mkv', codes: fp.fingerprintSamples(fresh).codes, duration: fresh.length / fp.RATE });
  assert.equal(hit.how, 'theme');
  assert.ok(Math.abs(hit.storyAtS - 240) <= 1, `story two at ${hit.storyAtS}`);
});

test('a two-story file airs as two parts of the same file, in order, nothing re-encoded', async () => {
  const fx = require('./helpers/schedule-fixtures.js');
  const imp = await fx.load('library/importer.js');
  const files = [{ path: '/c/a.mkv', duration: 1320, title: 'A' }, { path: '/c/b.mkv', duration: 1320 }];
  const split = imp.splitStories(files, new Map([['/c/a.mkv', 650], ['/c/b.mkv', 30]]));
  assert.deepEqual(split.map((f) => [f.path, f.inS ?? null, f.outS ?? null, f.duration, f.title ?? null]), [
    ['/c/a.mkv', 0, 650, 650, 'A (1 of 2)'],
    ['/c/a.mkv', 650, 1320, 670, 'A (2 of 2)'],
    ['/c/b.mkv', null, null, 1320, null],
  ], 'a split too near an end is not a story');
});

// ---------- Corrections, teaching, the titles' picture, pairing ----------

test('frame hashes: near pictures match, flat ones say nothing', () => {
  const r = rng(7);
  const frame = () => Uint8Array.from({ length: 72 }, () => Math.floor(r() * 255));
  const a = frame();
  const nudged = a.map((v) => Math.min(255, v + 3));
  assert.equal(fp.hashDistance(fp.dhash(a), fp.dhash(nudged)), 0, 'a brighter copy is the same picture');
  assert.ok(fp.hashDistance(fp.dhash(a), fp.dhash(frame())) > 16, 'another picture is not');
  assert.equal(fp.hashHasDetail(fp.dhash(new Uint8Array(72).fill(9))), false, 'black');
  const sig = [frame(), frame(), frame(), frame()].map(fp.dhash);
  assert.equal(fp.pictureShare([...sig.slice(0, 3), fp.dhash(frame())], sig), 0.75);
});

test('a correction wins: a refused file (and a renamed copy of it) isn’t offered again; a name maps to the show', async () => {
  const { svc } = service();
  await svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR }] });
  let r = await svc.api.recognizeFiles({ refs: ['/elsewhere/VIDEO_TS_01.mkv'] });
  assert.equal(r.results['/elsewhere/VIDEO_TS_01.mkv'].how, 'episode');
  await svc.api.correctShow({ id: 'show-harbor-days', kind: 'not', ref: '/elsewhere/VIDEO_TS_01.mkv' });
  r = await svc.api.recognizeFiles({ refs: ['/elsewhere/VIDEO_TS_01.mkv', '/elsewhere/Saturday tape 3.mkv'] });
  assert.equal(r.results['/elsewhere/VIDEO_TS_01.mkv'], null, 'refused by its sound');
  assert.equal(r.results['/elsewhere/Saturday tape 3.mkv'].how, 'theme', 'the rest of the show still is');
  // The same episode under another name (episode 2 itself) is refused too: the correction is its sound.
  const again = await svc.api.recognizeFiles({ refs: ['/shows/Harbor Days/S01E02.mkv'] });
  assert.ok(!again.results['/shows/Harbor Days/S01E02.mkv'] || again.results['/shows/Harbor Days/S01E02.mkv'].how === 'folder');
  await svc.api.correctShow({ name: 'Harbor Days', kind: 'name', from: 'Harbour Days (US)' });
  assert.deepEqual(svc.api.showRenames(), [{ from: 'Harbour Days (US)', to: 'Harbor Days' }]);
  const d = svc.api.getShow({ id: 'show-harbor-days' });
  assert.equal(d.corrections.length, 2);
  assert.equal(d.episodeList.length, 3);
  // An exported profile keeps the name mapping, not the refused file.
  const exported = svc.api.exportShow({ id: 'show-harbor-days' });
  assert.deepEqual(exported.profile.corrections.map((c) => c.kind), ['name']);
});

test('teaching a show from one confirmed episode: its marks win, and the files that don’t fit are listed', async () => {
  const { svc } = service();
  const result = await svc.api.teachShow({
    name: 'Harbor Days', ref: '/shows/Harbor Days/S01E01.mkv',
    marks: { intro: { startS: 40, endS: 70 }, credits: { startS: 310, endS: 340 }, story2: null },
    entries: [...HARBOR, { ref: '/elsewhere/other show.mkv' }],
  });
  assert.equal(result.show.taught, true);
  assert.deepEqual(result.mismatches.map((m) => [m.ref, m.reason]), [['/elsewhere/other show.mkv', 'no title sequence or credits music found']]);
  const d = svc.api.getShow({ id: 'show-harbor-days' });
  assert.equal(d.sound.intro, 30);
  assert.equal(d.marks.introStartS, 40);
  assert.equal(d.taught.file, 'S01E01.mkv');
  // Learning again keeps what was taught.
  await svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR }] });
  assert.equal(svc.api.getShow({ id: 'show-harbor-days' }).marks.introStartS, 40);
});

test('a copy with other sound is known by its title sequence’s picture', async () => {
  const titles = ['a1b2c3d4e5f60718', '1f2e3d4c5b6a7980', 'f0e1d2c3b4a59687', '0f1e2d3c4b5a6978', '55aa55aa33cc33cc', 'aa55aa55cc33cc33'];
  const frameHasher = async (ref) => (ref.includes('dubbed') ? ['0000000000000000', ...titles, 'ffff0000ffff0000'] : titles);
  const { svc } = service({ frameHasher });
  await svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR }] });
  assert.equal(svc.api.getShow({ id: 'show-harbor-days' }).picture, true, 'learned from the best intro');
  SAMPLES['/elsewhere/dubbed.mkv'] = join(synth(777, 30), synth(778, 300));
  const { results } = await svc.api.recognizeFiles({ refs: ['/elsewhere/dubbed.mkv'] });
  assert.equal(results['/elsewhere/dubbed.mkv'].how, 'picture');
  delete SAMPLES['/elsewhere/dubbed.mkv'];
});

test('stories paired at random: a new channel of split files plays its parts shuffled', async () => {
  const fx = require('./helpers/schedule-fixtures.js');
  const imp = await fx.load('library/importer.js');
  const commands = imp.importCommands({ channels: [{ name: 'Fin and Friends', kind: 'series', files: [{ path: '/c/a.mkv', duration: 600, inS: 0, outS: 600 }], playOrder: 'shuffle' }] },
    { makeChannel: () => ({ number: 40, files: [] }), config: { channels: [] }, atMs: 0 });
  assert.equal(commands[0].channel.playOrder, 'shuffle');
});

// ---------- Recordings and ad memory (C13) ----------

const rec = require('../main/library/recordings.js');

test('a recording’s pieces from its black-and-silence pass, sorted by length, acts grouped into episodes', () => {
  const pass = { duration: 1000, black: [{ from: 0, to: 0.2 }, { from: 300, to: 300.5 }, { from: 330, to: 330.5 }, { from: 345, to: 345.5 }, { from: 352, to: 352.5 }, { from: 700, to: 700.5 }, { from: 999.8, to: 1000 }], silence: [] };
  const pieces = rec.piecesFromPass(pass);
  assert.deepEqual(pieces.map((p) => p.kind), ['program', 'commercial', 'commercial', 'bumper', 'program', 'program'], 'a 15 s spot is an ad, 7 s a bumper');
  assert.equal(pieces[0].startS, 0.2, 'lead-in black trimmed');
  assert.ok(rec.looksLikeRecording(pieces));
  assert.equal(rec.looksLikeRecording([{ kind: 'program' }]), false);
  assert.ok(rec.namedLikeRecording('D:/Tapes/1993 Thursday night as aired.mkv'));
  assert.equal(rec.namedLikeRecording('D:/TV/Show/S01E01.mkv'), false);
  const grouped = rec.spreadShows(rec.groupEpisodes(pieces.map((p, i) => (i === 5 ? { ...p, show: { name: 'Harbor Days', how: 'theme' } } : p)), { episodeS: 650 }));
  assert.deepEqual(grouped.filter((p) => p.kind === 'program').map((p) => [p.episode, p.act, p.show ? p.show.name : null]), [[0, 1, null], [0, 2, null], [1, 1, 'Harbor Days']]);
  assert.equal(rec.widthFromHeader('  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1280x720 [SAR 1:1], 30 fps'), 1280);
});

test('ad memory: the same ad on another tape is known, a shorter cut is a version, a sharper copy is offered', async () => {
  const adA = synth(6001, 30);
  const adB = synth(6002, 30);
  const tape = (seed, ads) => join(synth(seed, 200), ...ads.map((a, i) => copyOf(a, seed + i)), synth(seed + 50, 200));
  const adC = synth(6004, 30);
  const t1 = tape(100, [adA, adB, adC]);
  const t2 = tape(200, [adB, adA.slice(0, Math.round(15 * fp.RATE)), synth(6003, 30)]);
  SAMPLES['/tapes/one.mkv'] = t1;
  SAMPLES['/tapes/two.mkv'] = t2;
  const black = (cuts, d) => ({ duration: d, black: cuts.map((t) => ({ from: t - 0.2, to: t + 0.2 })), silence: [] });
  const widths = { '/tapes/one.mkv': 640, '/tapes/two.mkv': 1280 };
  const recordingReader = {
    pass: async (ref) => (ref.endsWith('one.mkv') ? black([200, 230, 260, 290], 490) : black([200, 230, 245, 275], 475)),
    header: async (ref) => `  Stream #0:0: Video: h264, yuv420p, ${widths[ref]}x480`,
  };
  const { svc } = service({ recordingReader });
  const realStat = fs.statSync;
  fs.statSync = (p) => (String(p).startsWith('/tapes/') ? { size: 1, mtimeMs: 1, isFile: () => true } : realStat(p));
  try {
    const one = await svc.api.findPieces({ ref: '/tapes/one.mkv' });
    assert.deepEqual(one.pieces.map((p) => p.kind), ['program', 'commercial', 'commercial', 'commercial', 'program']);
    assert.ok(one.recording);
    const ads = one.pieces.filter((p) => p.kind === 'commercial');
    const { learned } = await svc.api.learnAds({ items: ads.map((p) => ({ ref: '/tapes/one.mkv', startS: p.startS, endS: p.endS })) });
    assert.deepEqual(learned.map((l) => l.how), ['new', 'new', 'new']);
    const two = await svc.api.findPieces({ ref: '/tapes/two.mkv' });
    const seen = two.pieces.filter((p) => p.kind === 'commercial').map((p) => (p.ad ? `${p.ad.how}${p.ad.better ? '+better' : ''}` : 'new'));
    assert.deepEqual(seen, ['same+better', 'version', 'new'], 'B again (sharper here), a 15 s cut of A, and a new ad');
    assert.equal(svc.api.listAds().length, 3);
  } finally {
    fs.statSync = realStat;
    delete SAMPLES['/tapes/one.mkv'];
    delete SAMPLES['/tapes/two.mkv'];
  }
});

test('applying a recording: episodes as parts of the tape, ads and bumpers as parts in the pool, known ads not twice', async () => {
  const fx = require('./helpers/schedule-fixtures.js');
  const imp = await fx.load('library/importer.js');
  let n = 0;
  const item = { id: 'tape', ref: '/tapes/thursday 1993 as aired.mkv', duration: 2400 };
  assert.equal(imp.recordingCandidate(item), 'named');
  assert.equal(imp.recordingCandidate({ ...item, ref: '/TV/x/S01E01.mkv' }), null);
  assert.equal(imp.recordingCandidate({ ...item, ref: '/Movies/Lost River (1994).mkv', duration: 6000 }), null, 'a film by its name');
  assert.equal(imp.recordingCandidate({ ...item, ref: '/Misc/capture 7.mkv', duration: 6000 }), 'maybe');
  const pieces = [
    { startS: 0, endS: 400, lengthS: 400, kind: 'program', episode: 0, act: 1, show: { name: 'Harbor Days', how: 'episode', season: 1, episode: 2, title: 'Two' } },
    { startS: 400, endS: 430, lengthS: 30, kind: 'commercial' },
    { startS: 430, endS: 460, lengthS: 30, kind: 'commercial', ad: { id: 'ad-1', how: 'same', better: true } },
    { startS: 460, endS: 468, lengthS: 8, kind: 'bumper' },
    { startS: 468, endS: 900, lengthS: 432, kind: 'program', episode: 0, act: 2 },
    { startS: 900, endS: 930, lengthS: 30, kind: 'commercial', use: 'skip' },
  ];
  const config = { channels: [], interstitials: { pool: [{ id: 'p1', memoryId: 'ad-1', file: { path: '/tapes/old.mkv', inS: 5, outS: 35, duration: 30 } }] } };
  const plan = imp.recordingSuggestions(item, pieces, config, () => `new-${++n}`);
  assert.equal(plan.channels.length, 1);
  assert.deepEqual(plan.channels[0].files.map((f) => [f.inS, f.outS, f.title]), [[0, 400, 'Harbor Days 1x2 Two (part 1 of 2)'], [468, 900, 'Harbor Days 1x2 Two (part 2 of 2)']]);
  assert.deepEqual(plan.ads.map((a) => [a.type, a.file.inS, a.file.outS]), [['commercial', 400, 430], ['adBreakIn', 460, 468]]);
  assert.deepEqual(plan.learn, [
    { ref: item.ref, startS: 400, endS: 430, kind: 'commercial', station: null, adId: 'new-1' },
    { ref: item.ref, startS: 460, endS: 468, kind: 'bumper', station: null, adId: 'new-2' },
  ], 'bumpers are remembered too (station memory), each row naming its pool entry');
  const withStation = imp.recordingSuggestions(item, pieces, config, () => `s-${++n}`, { station: 'Channel 9' });
  assert.ok(withStation.learn.every((l) => l.station === 'Channel 9'));
  assert.equal(withStation.ads[1].station, 'Channel 9');
  const noStations = imp.recordingSuggestions(item, pieces, config, () => `n-${++n}`, { station: 'Channel 9', stationMemory: false });
  assert.deepEqual(noStations.learn.map((l) => [l.kind, l.station]), [['commercial', null]], 'station memory off: bumpers aren’t remembered');
  assert.equal(noStations.ads[1].station, undefined);
  assert.equal(imp.recordingSuggestions(item, pieces, config, () => 'k', { betterCopy: 'keep' }).better.length, 0, 'keep the old copy');
  assert.equal(imp.recordingSuggestions(item, pieces, config, () => 'a', { betterCopy: 'ask' }).better.length, 1, 'ask: ticked by default');
  const unticked = pieces.map((x) => (x.ad && x.ad.better ? { ...x, useBetter: false } : x));
  assert.equal(imp.recordingSuggestions(item, unticked, config, () => 'u', { betterCopy: 'ask' }).better.length, 0, 'ask: the tick cleared');
  assert.deepEqual(plan.better.map((b) => [b.id, b.file.path, b.file.inS]), [['p1', item.ref, 430]]);
});

test('station memory: bumpers are remembered under a station, and a later tape is recognised by them', async () => {
  const bump = synth(7001, 8);
  const adA = synth(7002, 30);
  const tape = (seed, parts) => join(synth(seed, 200), ...parts.map((a, i) => copyOf(a, seed + i)), synth(seed + 50, 200));
  SAMPLES['/tapes/s1.mkv'] = tape(300, [adA, bump]);
  SAMPLES['/tapes/s2.mkv'] = tape(400, [bump, synth(7003, 30)]);
  const black = (cuts, d) => ({ duration: d, black: cuts.map((t) => ({ from: t - 0.2, to: t + 0.2 })), silence: [] });
  const recordingReader = {
    pass: async (ref) => (ref.endsWith('s1.mkv') ? black([200, 230, 238], 438) : black([200, 208, 238], 438)),
    header: async () => '  Stream #0:0: Video: h264, yuv420p, 640x480',
  };
  const { svc } = service({ recordingReader });
  const realStat = fs.statSync;
  fs.statSync = (p) => (String(p).startsWith('/tapes/') ? { size: 1, mtimeMs: 1, isFile: () => true } : realStat(p));
  try {
    const one = await svc.api.findPieces({ ref: '/tapes/s1.mkv' });
    assert.deepEqual(one.pieces.map((p) => p.kind), ['program', 'commercial', 'bumper', 'program']);
    assert.equal(one.station, null, 'nothing known yet');
    const items = one.pieces.filter((p) => p.kind !== 'program').map((p) => ({ ref: '/tapes/s1.mkv', startS: p.startS, endS: p.endS, kind: p.kind, station: '  Channel   9 ' }));
    await svc.api.learnAds({ items });
    const kept = svc.api.listAds();
    assert.deepEqual(kept.map((a) => [a.kind, a.station]).sort(), [['bumper', 'Channel 9'], ['commercial', 'Channel 9']]);
    const two = await svc.api.findPieces({ ref: '/tapes/s2.mkv' });
    const bumper = two.pieces.find((p) => p.kind === 'bumper');
    assert.equal(bumper.ad && bumper.ad.kind, 'bumper');
    assert.deepEqual(two.station, { name: 'Channel 9', bumpers: 1, byPicture: 0 }, 'the tape is from the station its bumper belongs to');
  } finally {
    fs.statSync = realStat;
    delete SAMPLES['/tapes/s1.mkv'];
    delete SAMPLES['/tapes/s2.mkv'];
  }
  assert.equal(rec.stationOf([{ ad: { station: 'A' } }, { ad: { station: 'B' } }, { ad: { station: 'B' } }, {}]).name, 'B');
  assert.equal(rec.stationName('   '), null);
});

test('station memory by picture: a bumper with a new soundtrack still names its station; promos name their show', async () => {
  // The station's logo card: the same frames on both tapes, over different sound.
  const logo = ['a1b2c3d4e5f60718', '1f2e3d4c5b6a7980', 'f0e1d2c3b4a59687', '0f1e2d3c4b5a6978', '55aa55aa33cc33cc', 'aa55aa55cc33cc33'];
  const other = ['0123456789abcdef', 'fedcba9876543210', '3c3c3c3cc3c3c3c3', '5a5a5a5aa5a5a5a5'];
  const frameHasher = async (ref, startS) => ((ref.endsWith('p1.mkv') && startS >= 229 && startS < 231) || (ref.endsWith('p2.mkv') && startS >= 199 && startS < 201) ? logo : other);
  const tape = (seed, parts) => join(synth(seed, 200), ...parts.map((a, i) => copyOf(a, seed + i)), synth(seed + 50, 200));
  // The second tape's promo plays 8 s of the show's theme under an announcer.
  const promo = join(synth(8101, 10), copyOf(THEME.slice(0, Math.round(8 * fp.RATE)), 8102), synth(8103, 12));
  SAMPLES['/tapes/p1.mkv'] = tape(500, [synth(8001, 30), synth(8002, 8)]);
  SAMPLES['/tapes/p2.mkv'] = tape(600, [synth(8003, 8), promo]);
  const black = (cuts, d) => ({ duration: d, black: cuts.map((t) => ({ from: t - 0.2, to: t + 0.2 })), silence: [] });
  const recordingReader = {
    pass: async (ref) => (ref.endsWith('p1.mkv') ? black([200, 230, 238], 438) : black([200, 208, 238], 438)),
    header: async () => '  Stream #0:0: Video: h264, yuv420p, 640x480',
  };
  const { svc } = service({ recordingReader, frameHasher });
  await svc.api.learnShows({ shows: [{ name: 'Harbor Days', entries: HARBOR }] });
  const realStat = fs.statSync;
  fs.statSync = (p) => (String(p).startsWith('/tapes/') ? { size: 1, mtimeMs: 1, isFile: () => true } : realStat(p));
  try {
    const one = await svc.api.findPieces({ ref: '/tapes/p1.mkv' });
    assert.ok(!one.pieces.some((p) => p.promoFor), 'an ordinary ad promotes nothing');
    const bump = one.pieces.find((p) => p.kind === 'bumper');
    await svc.api.learnAds({ items: [{ ref: '/tapes/p1.mkv', startS: bump.startS, endS: bump.endS, kind: 'bumper', station: 'Channel 9' }] });
    assert.equal(svc.api.listAds()[0].picture, true, 'the bumper keeps its picture');
    const two = await svc.api.findPieces({ ref: '/tapes/p2.mkv' });
    const seen = two.pieces.find((p) => p.kind === 'bumper');
    assert.deepEqual([seen.ad.how, seen.ad.station], ['picture', 'Channel 9'], 'known by its picture, not its sound');
    assert.deepEqual(two.station, { name: 'Channel 9', bumpers: 1, byPicture: 1 });
    const ad = two.pieces.find((p) => p.kind === 'commercial');
    assert.deepEqual([ad.promoFor.name, ad.promoFor.how], ['Harbor Days', 'theme'], 'a promo for the show its theme is from');
    // Applying the second tape: the bumper's new sound is remembered as a version under the station, the
    // promo under its show, and the promo airs where the show does.
    const fx = require('./helpers/schedule-fixtures.js');
    const imp = await fx.load('library/importer.js');
    let n = 0;
    const config = { channels: [{ number: 12, name: 'Harbor Days', files: [] }], interstitials: { pool: [] } };
    const plan = imp.recordingSuggestions({ id: 't2', ref: '/tapes/p2.mkv', duration: 438 }, two.pieces.map((p) => ({ ...p, use: p.kind })), config, () => `p-${++n}`);
    const learnRows = plan.learn.map(({ kind, station, promotes, pictureOf }) => [kind, station, promotes || null, pictureOf ? 'twin' : null]);
    assert.deepEqual(learnRows, [['bumper', 'Channel 9', null, 'twin'], ['commercial', null, 'Harbor Days', null]]);
    assert.equal(plan.ads[1].promotes, 'Harbor Days');
    const { learned } = await svc.api.learnAds({ items: plan.learn });
    const kept = svc.api.listAds();
    const twin = kept.find((a) => a.id === learned[0].id);
    assert.deepEqual([twin.station, !!twin.versionOf, twin.picture], ['Channel 9', true, true]);
    assert.equal(kept.find((a) => a.id === learned[1].id).promotes.name, 'Harbor Days');
    const commands = imp.importCommands({ channels: [], ads: plan.ads }, { makeChannel: () => ({}), config, atMs: 0 });
    assert.deepEqual(commands.map((c) => c.item.channelAffinity), ['any', 12], 'the promo airs on the show’s channel');
    // A bumper seen before by its sound is remembered again (its copy, and its picture if it had none).
    const again = imp.recordingSuggestions({ id: 't3', ref: '/tapes/p3.mkv', duration: 438 }, [{ startS: 1, endS: 8, lengthS: 7, kind: 'bumper', use: 'bumper', ad: { id: 'ad-x', how: 'same', station: 'Channel 9' } }], config, () => 'z');
    assert.deepEqual([again.ads.length, again.learn.map((l) => [l.kind, l.station, l.adId])], [0, [['bumper', 'Channel 9', null]]]);
    // A promo marked by hand, named for a show the box has a channel for.
    assert.equal(imp.promotedShowOf({ type: 'promo', name: 'Next week on Harbor Days' }, config.channels), 'Harbor Days');
    assert.equal(imp.promotedShowOf({ type: 'commercial', name: 'Harbor Days soap' }, config.channels), null);
    // A promo for a show this import makes a channel for.
    const made = imp.importCommands({ channels: [{ name: 'Fin and Friends', kind: 'series', files: [] }], ads: [{ id: 'x', channelAffinity: 'any', promotes: 'fin and friends' }] },
      { makeChannel: () => ({ number: 41, files: [] }), config: { channels: [] }, atMs: 0 });
    assert.equal(made[1].item.channelAffinity, 41);
  } finally {
    fs.statSync = realStat;
    delete SAMPLES['/tapes/p1.mkv'];
    delete SAMPLES['/tapes/p2.mkv'];
  }
  assert.equal(rec.pictureOf(['0000000000000000', 'zz']), null, 'flat frames aren’t kept');
  assert.equal(rec.pictureOf(Array.from({ length: 60 }, (_, i) => (i % 2 ? logo[0] : logo[1]))).length, 24);
});

test('a format measured from a tape, and a tape’s pieces as Splicer clips', async () => {
  const fx = require('./helpers/schedule-fixtures.js');
  const formats = await fx.load('core/formats.js');
  const imp = await fx.load('library/importer.js');
  // A half hour as aired: a 2 min cold open, three more acts, breaks of 2, 2.5 and 1.5 min (the last
  // after the program, up to the next episode).
  const p = (startS, endS, kind, extra = {}) => ({ startS, endS, lengthS: endS - startS, kind, use: kind, ...extra });
  const pieces = [
    p(0, 120, 'program', { episode: 0, act: 1, show: { name: 'Harbor Days', season: 1, episode: 4 } }),
    p(120, 180, 'commercial'), p(180, 240, 'commercial'),
    p(240, 640, 'program', { episode: 0, act: 2 }),
    p(640, 790, 'commercial'),
    p(790, 1290, 'program', { episode: 0, act: 3 }),
    p(1290, 1380, 'commercial'),
    p(1380, 1800, 'program', { episode: 1, act: 1 }),
  ];
  const f = formats.formatFromRecording(pieces, { id: 'f1', label: 'Channel 9 as aired' });
  assert.equal(f.slotMinutes, 30);
  assert.equal(f.programMinutes, 17);
  assert.deepEqual(f.breakShares, [2, 2.5, 1.5]);
  assert.equal(f.coldOpenMinutes, 2);
  assert.equal(f.breaksPerHalfHour, 3);
  assert.ok(!f.builtIn && f.fromRecording);
  assert.ok(formats.formatFitFields(f).breakShares.length === 3, 'it works as a format');
  assert.equal(formats.formatFromRecording([p(0, 1300, 'program', { episode: 0 })], { id: 'x' }), null, 'no break to measure');
  const endsOnAct = formats.formatFromRecording(pieces.slice(0, 6), { id: 'y' });
  assert.deepEqual(endsOnAct.breakShares, [2, 2.5, 2.5], 'a tape ending on the last act: the last break is the average of the others');
  const clips = imp.piecesAsClips({ ref: '/tapes/thu: night.mkv' }, [...pieces.slice(0, 3), { ...pieces[3], use: 'skip' }]);
  assert.deepEqual(clips.map((c) => [c.start, c.category]), [[0, 'episodes'], [120, 'commercials'], [180, 'commercials']]);
  assert.equal(clips[0].name, 'thu  night - Harbor Days 1x4 act 1');
  assert.equal(clips[2].name, 'thu  night - commercial 2');
});

test('after the marks editor: unchanged pieces keep their recognitions, a split act keeps its episode and show', async () => {
  const fx = require('./helpers/schedule-fixtures.js');
  const imp = await fx.load('library/importer.js');
  const show = { name: 'Harbor Days', how: 'episode', season: 1, episode: 2 };
  const original = [
    { startS: 0, endS: 600, lengthS: 600, kind: 'program', use: 'program', episode: 0, act: 1, show },
    { startS: 600, endS: 630, lengthS: 30, kind: 'commercial', use: 'commercial', ad: { id: 'ad-1', how: 'same' } },
    { startS: 630, endS: 1200, lengthS: 570, kind: 'program', use: 'program', episode: 0, act: 2, show },
  ];
  const edited = [
    { startS: 0, endS: 250, lengthS: 250, kind: 'program', use: 'program', type: 'episode', name: '' },
    { startS: 250, endS: 600, lengthS: 350, kind: 'program', use: 'program', type: 'episode', name: '' },
    { startS: 600, endS: 630, lengthS: 30, kind: 'commercial', use: 'commercial', type: 'promo', name: 'Next week' },
    { startS: 630, endS: 1200, lengthS: 570, kind: 'program', use: 'skip', type: 'skip', name: '' },
  ];
  const after = imp.piecesAfterEdit(original, edited);
  assert.deepEqual(after.map((p) => [p.use, p.episode, p.act, p.show ? p.show.name : null]), [
    ['program', 0, 1, 'Harbor Days'], ['program', 0, 2, 'Harbor Days'], ['commercial', undefined, undefined, null], ['skip', undefined, undefined, null],
  ]);
  assert.deepEqual([after[2].ad.id, after[2].type, after[2].name], ['ad-1', 'promo', 'Next week'], 'the ad keeps its memory match');
  assert.equal(after[3].show, undefined, 'left out: no longer that show');
});

test('station memory keeps each tape’s measured slots by daypart and decade; a tape again replaces its own', () => {
  const { svc } = service();
  const slot = (b) => ({ slotMinutes: 30, programS: 1320, actsS: [600, 720], breaksS: [b, 240] });
  svc.api.learnStation({ name: ' Channel  9 ', file: '/tapes/a.mkv', daypart: 'prime', decade: '1990s', patterns: [slot(200), slot(210)] });
  svc.api.learnStation({ name: 'Channel 9', file: '/tapes/b.mkv', daypart: 'prime', decade: '1980s', patterns: [slot(150)] });
  svc.api.learnStation({ name: 'Channel 9', file: '/tapes/c.mkv', daypart: 'late', patterns: [slot(300)] });
  const again = svc.api.learnStation({ name: 'channel 9', file: '/tapes/a.mkv', daypart: 'prime', decade: '1990s', patterns: [slot(220)] });
  assert.equal(again.samples, 3, 'tape a counted once, as measured the second time');
  assert.deepEqual(svc.api.listStations().map((s) => [s.id, s.name]), [['station-channel-9', 'Channel 9']]);
  const take = (want) => svc.api.stationSamples({ name: 'Channel 9', ...want }).samples.map((x) => x.breaksS[0]);
  assert.deepEqual(take({ daypart: 'prime', decade: '1990s' }), [220]);
  assert.deepEqual(take({ daypart: 'prime', decade: '1970s' }), [150, 220], 'no tape from that decade: the daypart’s');
  assert.deepEqual(take({ daypart: 'any' }).sort(), [150, 220, 300]);
  assert.equal(svc.api.stationSamples({ name: 'Elsewhere' }).known, false);
  assert.throws(() => svc.api.learnStation({ name: ' ', file: 'x', patterns: [] }), /station name/);
  assert.equal(svc.api.forgetStation({ id: 'station-channel-9' }).removed, true);
  assert.equal(svc.store.stats().stations, 0);
});
