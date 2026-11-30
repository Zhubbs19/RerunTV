// Where a title's end credits start, as the TITLES › DETAILS › END CREDITS
// card reads and writes it: parseTimecode (core/util.js) for what is typed,
// and creditsStartSummary (core/fit.js) for what will actually happen.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false }), api: {} };

const load = (name) => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', name)).href);

async function setup(config = {}) {
  const state = await load('core/state.js');
  const fit = await load('core/fit.js');
  const util = await load('core/util.js');
  state.S.config = { commercials: {}, interstitials: { pool: [], presets: [], flows: [] }, programFit: { enabled: false }, ...config };
  state.S.configGeneration += 1;
  return { fit, util };
}

const channel = (creditsSpeedup) => ({ number: 4, name: 'T', anchor: 1, blocks: [], folders: [], files: [], creditsSpeedup });

test('parseTimecode reads minutes:seconds, hours and plain seconds', async () => {
  const { util } = await setup();
  assert.equal(util.parseTimecode('21:35'), 21 * 60 + 35);
  assert.equal(util.parseTimecode(' 1:02:03 '), 3723);
  assert.equal(util.parseTimecode('95'), 95);
  assert.equal(util.parseTimecode('0:05.6'), 6);
  assert.equal(util.parseTimecode('1:5'), 65);
});

test('parseTimecode takes units too', async () => {
  const { util } = await setup();
  assert.equal(util.parseTimecode('90s'), 90);
  assert.equal(util.parseTimecode('1m30s'), 90);
  assert.equal(util.parseTimecode('1m 30s'), 90);
  assert.equal(util.parseTimecode('1h 2m'), 3720);
  assert.equal(util.parseTimecode('2 min'), 120);
  assert.equal(util.parseTimecode('1.5m'), 90);
});

test('parseTimecode refuses things that are not a time', async () => {
  const { util } = await setup();
  for (const bad of ['', '   ', 'abc', '1:75', '1:00:61', '12:30 text', '-5', ':30', null, undefined]) {
    assert.equal(util.parseTimecode(bad), null, String(bad));
  }
});

test('parseTimecode reads back what formatDuration writes', async () => {
  const { util } = await setup();
  for (const s of [0, 59, 60, 1295, 3599, 3600, 6130]) assert.equal(util.parseTimecode(util.formatDuration(s)), s);
});

test('a time typed for the title wins and is reported both ways', async () => {
  const { fit } = await setup();
  const s = fit.creditsStartSummary(channel({ enabled: true, leadSeconds: 90 }), { path: 'a', duration: 1380, creditsLeadS: 85 });
  assert.equal(s.source, 'file');
  assert.equal(s.leadS, 85);
  assert.equal(s.startS, 1295);
  assert.equal(s.applies, true);
});

test('a title set to 0 is never sped up', async () => {
  const { fit } = await setup();
  const s = fit.creditsStartSummary(channel({ enabled: true, leadSeconds: 90 }), { path: 'a', duration: 1380, creditsLeadS: 0 });
  assert.equal(s.source, 'never');
  assert.equal(s.applies, false);
});

test('blank uses where the credits were found, then the channel default', async () => {
  const { fit } = await setup();
  const ch = channel({ enabled: true, leadSeconds: 90 });
  const found = fit.creditsStartSummary(ch, { path: 'a', duration: 1380, creditsFound: { leadS: 70 } });
  assert.equal(found.source, 'found');
  assert.equal(found.leadS, 70);
  const plain = fit.creditsStartSummary(ch, { path: 'b', duration: 1380 });
  assert.equal(plain.source, 'channel');
  assert.equal(plain.startS, 1290);
});

test('found credits are ignored when "Speed up credits from where they start" is off', async () => {
  const { fit } = await setup({ commercials: { useFoundCredits: false } });
  const s = fit.creditsStartSummary(channel({ enabled: true, leadSeconds: 90 }), { path: 'a', duration: 1380, creditsFound: { leadS: 70 } });
  assert.equal(s.source, 'channel');
  assert.equal(s.leadS, 90);
});

test('with the channel speed-up off, only a title’s own time applies', async () => {
  const { fit } = await setup();
  const off = channel({ enabled: false, leadSeconds: 90 });
  const none = fit.creditsStartSummary(off, { path: 'a', duration: 1380, creditsFound: { leadS: 70 } });
  assert.equal(none.source, 'none');
  assert.equal(none.applies, false);
  assert.match(none.why, /off/);
  const own = fit.creditsStartSummary(off, { path: 'a', duration: 1380, creditsLeadS: 60 });
  assert.equal(own.applies, true);
  // It agrees with what playback does.
  assert.ok(fit.creditsSpeedupFor(off, { path: 'a', duration: 1380, creditsLeadS: 60 }));
});

test('"movies only" explains why a show is left alone', async () => {
  const { fit } = await setup();
  const ch = channel({ enabled: true, leadSeconds: 90, applies: 'movies' });
  const show = fit.creditsStartSummary(ch, { path: 'a', duration: 1380 });
  assert.equal(show.applies, false);
  assert.match(show.why, /movies/);
  const movie = fit.creditsStartSummary(ch, { path: 'm', duration: 6000, facets: { contentType: 'movie', genre: [], mood: [] } });
  assert.equal(movie.applies, true);
});

test('a file with no known length still reports its lead', async () => {
  const { fit } = await setup();
  const s = fit.creditsStartSummary(channel({ enabled: true, leadSeconds: 90 }), { path: 'a', creditsLeadS: 45 });
  assert.equal(s.leadS, 45);
  assert.equal(s.startS, null);
});
