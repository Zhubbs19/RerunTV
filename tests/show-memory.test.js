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

function service() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reruntv-shows-'));
  return { dir, svc: createLibraryService({ dir, videoExtensions: new Set(['.mkv']), fingerprinter: fakePrints() }) };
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
