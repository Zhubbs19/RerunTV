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
