// Volume leveler math (renderer/js/playback/leveler-model.js) and the ffmpeg
// loudness parsing it depends on (main/media/loudness.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const fs = require('node:fs');
const os = require('node:os');

const { combineLoudness, createCurveReader, createLoudnessService, parseIntegratedLoudness, sampleStarts } = require('../main/media/loudness');
const { closeAll } = require('../main/util/db');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'playback', 'leveler-model.js')).href);

test('a loud file is turned down and a quiet one up, within limits', async () => {
  const { gainForLoudness } = await load();
  assert.equal(gainForLoudness(-28, -28), 1);
  assert.ok(Math.abs(gainForLoudness(-14, -28) - 10 ** (-14 / 20)) < 1e-9, 'fourteen dB too loud comes down fourteen dB');
  assert.ok(Math.abs(gainForLoudness(-34, -28) - 10 ** (6 / 20)) < 1e-9);
  assert.equal(gainForLoudness(-80, -28), 10 ** (12 / 20), 'a near-silent file is not boosted without limit');
  assert.equal(gainForLoudness(10, -28), 10 ** (-30 / 20), 'a broken reading is not cut without limit');
  assert.equal(gainForLoudness(null, -28), 1);
});

test('Auto puts the house level at the quieter shows, so nearly everything is turned down to it', async () => {
  const { houseLevel, loudnessStats, DEFAULT_HOUSE_LUFS } = await load();
  // The spread found in a real lineup: shows around -25, ads around -17.
  const shows = [-42, -31, -29.5, -29, -28, -27, -26, -25.5, -25, -24.8, -24, -23, -22, -20, -18, -12];
  const ads = [-26, -20, -18, -17.5, -17, -16.5, -16, -15, -13, -11];
  const stats = loudnessStats([...shows.map((lufs) => ({ lufs, ad: false })), ...ads.map((lufs) => ({ lufs, ad: true })), { lufs: null, ad: false }]);
  assert.equal(stats.shows, 16);
  assert.equal(stats.ads, 10);
  assert.equal(stats.showMedian, -25);
  assert.equal(stats.adMedian, -16.5);
  assert.equal(houseLevel(null, stats), -29, 'the 15th-percentile show');
  assert.equal(houseLevel(-24, stats), -24, 'a level set by hand wins');
  assert.equal(houseLevel(null, loudnessStats([{ lufs: -20, ad: false }])), DEFAULT_HOUSE_LUFS, 'too little measured: the default');
  assert.equal(houseLevel(null, loudnessStats(Array(10).fill({ lufs: -45, ad: false }))), -32, 'Auto stays in its range');
  assert.equal(houseLevel(null, loudnessStats(Array(10).fill({ lufs: -10, ad: false }))), -23);
});

test('a file not measured yet is leveled as what it is, never left at full volume', async () => {
  const { levelerDb, priorLoudness } = await load();
  assert.equal(priorLoudness(true, null), -16, 'an ad is assumed loud');
  assert.equal(priorLoudness(false, null), -24);
  assert.equal(priorLoudness(true, { adMedian: -18 }), -18, 'the lineup\'s own ads say how loud');
  assert.equal(levelerDb({ mode: 'on', lufs: null, prior: -16, target: -28 }), -12, 'an unmeasured ad is cut like a typical ad');
  assert.equal(levelerDb({ mode: 'on', lufs: -20, prior: -16, target: -28 }), -8, 'once measured, its own figure counts');
  assert.equal(levelerDb({ mode: 'off', lufs: -10, prior: -16, target: -28 }), 0);
  assert.equal(levelerDb({ mode: 'on', lufs: -24, prior: -24, target: -28, rideDb: -5 }), -4, 'ON does not ride');
  assert.equal(levelerDb({ mode: 'consistent', lufs: -24, prior: -24, target: -28, rideDb: -5 }), -9, 'SMOOTH adds the ride');
});

test('shows and ads from a real lineup land within a few dB of each other', async () => {
  const { levelerDb, houseLevel, loudnessStats, priorLoudness } = await load();
  const stats = loudnessStats([-29.2, -28, -27, -26, -25, -24.8, -24, -22, -20, -18.4].map((lufs) => ({ lufs, ad: false })));
  const target = houseLevel(null, stats);
  const out = (lufs, ad) => lufs + levelerDb({ mode: 'on', lufs, prior: priorLoudness(ad, stats), target });
  for (const lufs of [-28, -24.8, -18.4, -8.1, -17.2, -11.3, -4.1]) {
    const db = levelerDb({ mode: 'on', lufs, prior: -24, target });
    assert.ok(db <= 0, `${lufs} LUFS is turned down (${db} dB), so it needs no headroom`);
    assert.ok(Math.abs(out(lufs, false) - target) < 0.01);
  }
});

test('the ride track cuts loud scenes ahead of time, lifts quiet talk and leaves pauses alone', async () => {
  const { buildRideTrack, rideAt } = await load();
  assert.equal(buildRideTrack(null, -24), null);
  assert.equal(buildRideTrack([-24, -24], null), null);
  const flat = buildRideTrack([-24, -24, -24, -24], -24);
  assert.deepEqual(flat, [0, 0, 0, 0], 'a steady file is left alone');
  const curve = [-24, -24, -24, -24, -10, -10, -24, -24, -24, -24, -24, -24];
  const track = buildRideTrack(curve, -24);
  assert.equal(Math.min(...track), -7, 'a 14 dB louder scene is cut by half of that');
  assert.ok(track[3] < 0, 'the cut starts before the loud scene');
  assert.ok(track[2] <= 0 && track[2] > track[3], 'and eases in');
  for (let i = 7; i < track.length; i += 1) assert.ok(track[i] - track[i - 1] <= 1 + 1e-9, 'the level comes back slowly');
  const quiet = buildRideTrack([-24, -34, -34, -34], -24);
  assert.ok(quiet[2] > 0 && quiet[2] <= 6, 'quiet talk is lifted a little');
  const pause = buildRideTrack([-24, -70, -70, -24], -24);
  assert.deepEqual(pause, [0, 0, 0, 0], 'silence is never lifted into hiss');
  const capped = buildRideTrack([-24, 0, 0, -24], -24);
  assert.equal(Math.min(...capped), -10, 'a cut is capped');
  assert.equal(rideAt(track, 2, 0), track[0]);
  assert.ok(Math.abs(rideAt([0, -4], 2, 2) - -2) < 1e-9, 'between points it is interpolated');
  assert.equal(rideAt(track, 2, 10000), track[track.length - 1]);
  assert.equal(rideAt(null, 2, 5), 0);
});

test('break kinds that put an ad-like file on the player', async () => {
  const { isAdBreakKind } = await load();
  ['commercial', 'adBreakIn', 'adBreakOut', 'upNext', 'promo'].forEach((k) => assert.equal(isAdBreakKind(k), true, k));
  [null, undefined, 'stationId', 'trivia'].forEach((k) => assert.equal(isAdBreakKind(k), false, String(k)));
});

test('a loadstart lookup uses the lineup duration or waits for loadedmetadata', async () => {
  const { measureDurationAt } = await load();
  assert.equal(measureDurationAt('loadedmetadata', 1320.5, 0), 1320.5, 'the element knows best once metadata is in');
  assert.equal(measureDurationAt('loadstart', NaN, 1320), 1320, 'at loadstart the lineup figure stands in');
  assert.equal(measureDurationAt('loadstart', NaN, 0), null, 'no duration at loadstart: wait, so the start alone is not measured and cached');
  assert.equal(measureDurationAt('loadedmetadata', NaN, 0), 0, 'a stream with no duration at all is measured from the start');
});

test('only local app://media files are measured', async () => {
  const { mediaPathFromUrl } = await load();
  const url = `app://media/?p=${encodeURIComponent('J:\\TV\\Show S01E01.mp4')}`;
  assert.equal(mediaPathFromUrl(url), 'J:\\TV\\Show S01E01.mp4');
  assert.equal(mediaPathFromUrl(`app://media/?p=${encodeURIComponent('mediasource:jellyfin:abc')}`), null);
  assert.equal(mediaPathFromUrl('http://127.0.0.1:9000/media?x=1'), null);
  assert.equal(mediaPathFromUrl(''), null);
});

test('the lineup sweep covers bumper, channel and block files once each', async () => {
  const { lineupMediaItems } = await load();
  const items = lineupMediaItems({
    channels: [
      { files: [{ path: 'a.mp4', duration: 10 }, { path: 'mediasource:x:1' }], blocks: [{ files: [{ path: 'b.mp4' }, { path: 'a.mp4' }] }] },
    ],
    interstitials: { pool: [{ file: { path: 'c.mp4', duration: 30 } }, { bgFile: { path: 'd.mp4' } }, {}] },
  });
  assert.deepEqual(items.map((i) => i.path), ['c.mp4', 'd.mp4', 'a.mp4', 'b.mp4'], 'the ad pool first: short, and the loudest surprises');
  assert.equal(items[0].duration, 30);
  assert.deepEqual(items.map((i) => i.ad), [true, true, false, false]);
});

test("ffmpeg's ebur128 summary is read, and samples combine by energy", () => {
  const stderr = 'frame log...\n[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -19.7 LUFS\n    Threshold: -30.0 LUFS\n';
  assert.equal(parseIntegratedLoudness(stderr), -19.7);
  assert.equal(parseIntegratedLoudness('no audio here'), null);
  assert.equal(combineLoudness([-20, -20, -20]), -20);
  assert.equal(combineLoudness([-20, -70, null]), -20, 'silent and failed samples are ignored');
  assert.ok(combineLoudness([-10, -30]) > -20, 'the loud part dominates, as it does to the ear');
  assert.equal(combineLoudness([]), null);
  assert.deepEqual(sampleStarts(60), [0]);
  assert.deepEqual(sampleStarts(1000), [100, 450, 800]);
});

test('the house level setting is clamped, blank is Auto', async () => {
  const { levelerTargetFrom } = await load();
  assert.equal(levelerTargetFrom(null), null);
  assert.equal(levelerTargetFrom(''), null);
  assert.equal(levelerTargetFrom(-26), -26);
  assert.equal(levelerTargetFrom(-5), -20, 'too loud is clamped');
  assert.equal(levelerTargetFrom(-60), -36, 'too quiet is clamped');
});

test("ffmpeg's frame log becomes a curve, one point every two seconds", () => {
  const reader = createCurveReader(2);
  const line = (t, m, sh) => `[Parsed_ebur128_0 @ 000001] t: ${t}  TARGET:-23 LUFS    M:${m} S:${sh}     I: -70.0 LUFS       LRA:   0.0 LU\n`;
  // Split mid-line, as stderr chunks are.
  const text = line(0.1, -120.7, -120.7) + line(1.9, -30, -31.4) + line(2.5, -20, -22.6) + line(3.9, -20, -21.2) + line(7.9, -25, -25.4);
  reader.push(text.slice(0, 50));
  reader.push(text.slice(50));
  assert.deepEqual(reader.finish(), [-31, -21, -21, -25], 'silence floors at -70 then is overwritten; a gap repeats the last point');
});

test('an old three-sample reading answers at once and is measured again whole in the background', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-loud-test-'));
  t.after(() => { closeAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'ep.mkv');
  fs.writeFileSync(file, 'x');
  const st = fs.statSync(file);
  fs.writeFileSync(path.join(dir, 'loudness-cache.json'), JSON.stringify({
    version: 1, entries: { [file]: { size: st.size, mtimeMs: st.mtimeMs, lufs: -21.5, at: 1 } },
  }));
  const calls = [];
  const measure = async (ffmpegPath, filePath, duration) => { calls.push([filePath, duration]); return { lufs: -23.1, curve: [-24, -22] }; };
  const service = createLoudnessService({ userDataDir: dir, getFfmpegPath: () => 'ffmpeg', measure });
  assert.equal(await service.get(file, 1200), -21.5, 'the old figure, straight away');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(calls, [[file, 1200]], 'and a whole-file measurement was queued');
  assert.deepEqual(await service.profile(file, 1200), { lufs: -23.1, step: 2, curve: [-24, -22] });
  assert.deepEqual(await service.peek([file, 'C:\\missing.mkv', 7]), { [file]: -23.1 });
  assert.equal(await service.prefetch([{ path: file, duration: 1200 }]), 0, 'measured whole: nothing to sweep');
  assert.equal(calls.length, 1);
});

test('a new file is measured whole on first ask, silent files are remembered', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-loud-test-'));
  t.after(() => { closeAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  const loud = path.join(dir, 'ad.mp4');
  const silent = path.join(dir, 'slide.mp4');
  fs.writeFileSync(loud, 'a');
  fs.writeFileSync(silent, 'b');
  let count = 0;
  const measure = async (ffmpegPath, filePath) => { count += 1; return filePath === loud ? { lufs: -14, curve: [-14] } : { lufs: null, curve: null }; };
  const service = createLoudnessService({ userDataDir: dir, getFfmpegPath: () => 'ffmpeg', measure });
  assert.deepEqual(await service.profile(loud, 30), { lufs: -14, step: 2, curve: [-14] });
  assert.equal(await service.get(silent, 30), null);
  assert.equal(await service.get(silent, 30), null);
  assert.equal(count, 2, 'each file once');
  assert.equal(await service.get('mediasource:x:1', 30), null, 'plugin refs are never opened');
});
