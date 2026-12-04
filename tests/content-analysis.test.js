// Content analysis, first slice (docs/design/20 C11, phase 2a): chapters and where the program really
// ends (main/media/breakdetect.js), what named chapters mean (library/break-marks.js), and a fitted
// slot skipping black at the end of a file (core/fit.js contentEndOf).
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');
const bd = require('../main/media/breakdetect.js');

test('parseChapters reads ffmpeg’s chapter lines and their titles', () => {
  const header = [
    '  Duration: 00:22:00.00, start: 0.000000, bitrate: 2000 kb/s',
    '    Chapter #0:0: start 0.000000, end 90.500000',
    '      Metadata:',
    '        title           : Intro',
    '    Chapter #0:1: start 90.500000, end 1240.000000',
    '    Chapter #0:2: start 1240.000000, end 1320.000000',
    '      Metadata:',
    '        title           : End Credits',
    '  Stream #0:0: Video: h264',
    '      Metadata:',
    '        title           : not a chapter',
  ].join('\n');
  assert.deepEqual(bd.parseChapters(header), [
    { start: 0, end: 90.5, title: 'Intro' },
    { start: 90.5, end: 1240, title: '' },
    { start: 1240, end: 1320, title: 'End Credits' },
  ]);
  assert.deepEqual(bd.parseChapters(''), []);
});

test('findContentEnd: after the last frame that isn’t black; nothing when the file ends on picture', () => {
  const frames = [{ t: 1300, yavg: 80 }, { t: 1310, yavg: 60 }, { t: 1310.5, yavg: 5 }, { t: 1319.5, yavg: 3 }];
  assert.equal(bd.findContentEnd(frames, 1320), 1310.5);
  assert.equal(bd.findContentEnd([{ t: 1319.5, yavg: 90 }], 1320), null);
  assert.equal(bd.findContentEnd([{ t: 1300, yavg: 2 }], 1320), null, 'all black: nothing to go on');
  assert.equal(bd.findContentEnd([], 1320), null);
});

test('a file read before chapters and content end existed gets only the short reads', async () => {
  let full = 0;
  let tail = 0;
  let probes = 0;
  const fsImpl = { promises: { stat: async () => ({ isFile: () => true, size: 10, mtimeMs: 5 }) }, readFileSync: () => { throw new Error('no cache'); } };
  const svc = bd.createBreakDetectService({
    dir: null, fsImpl, getFfmpegPath: () => 'ffmpeg',
    run: async () => { full += 1; return { duration: 1320, black: [], silence: [] }; },
    runCredits: async () => { tail += 1; return [{ t: 1300, yavg: 80 }, { t: 1316, yavg: 3 }]; },
    probe: async () => { probes += 1; return '    Chapter #0:0: start 0.000000, end 1320.000000\n'; },
  });
  const first = await svc.detect('C:/a.mp4');
  assert.equal(first.contentEnd, 1300.5);
  assert.equal(first.chapters.length, 1);
  assert.deepEqual([full, tail, probes], [1, 1, 1]);
  await svc.detect('C:/a.mp4');
  assert.deepEqual([full, tail, probes], [1, 1, 1], 'cached whole');
});

test('named chapters: a credits chapter beats the black-frame guess; the rest become strong marks', async () => {
  const marks = await fx.load('library/break-marks.js');
  const chapters = [
    { start: 0, end: 85, title: 'Opening Credits' },
    { start: 85, end: 600, title: 'Act One' },
    { start: 600, end: 1200, title: 'Act Two' },
    { start: 1200, end: 1320, title: 'End Credits' },
  ];
  const roles = marks.chapterRoles(chapters, 1320);
  assert.equal(roles.introEnd, 85);
  assert.equal(roles.creditsStart, 1200);
  assert.deepEqual(roles.boundaries, [600], 'between the intro and the credits');
  const fields = marks.analysisFields({ marks: [{ at: 610, strength: 0.4 }, { at: 900, strength: 0.6 }], credits: { at: 1250, leadS: 70, density: 0.5 }, contentEnd: 1315, chapters, duration: 1320 });
  assert.deepEqual(fields.creditsFound, { at: 1200, leadS: 120, density: 0.95, source: 'chapters' });
  assert.deepEqual(fields.contentMarks.intro, { startS: 0, endS: 85, source: 'chapters', confidence: 0.95 });
  assert.deepEqual(fields.contentMarks.credits, { startS: 1200, endS: 1320, source: 'chapters', confidence: 0.95 });
  assert.deepEqual(fields.breakMarks.map((m) => m.at), [600, 900], 'a chapter boundary moves the fade next to it onto the chapter');
  assert.equal(fields.breakMarks[0].chapter, true);
  assert.equal(fields.contentEndS, 1315);
  const plain = marks.analysisFields({ marks: [], credits: null, contentEnd: null, chapters: [{ start: 0, end: 700, title: 'Chapter 1' }, { start: 700, end: 1320, title: 'Chapter 2' }], duration: 1320 });
  assert.deepEqual(plain.breakMarks, [{ at: 700, strength: 1, chapter: true }]);
  assert.equal(plain.creditsFound, null);
  assert.equal(plain.contentEndS, null);
});

test('a fitted slot skips black at the end of a program, and its credits are counted without it', async () => {
  const m = await fx.modules();
  const ch = fx.channel(4);
  fx.use(m, fx.config({ channels: [ch], programFit: { enabled: true, solveBreaks: false } }));
  const cfg = m.fit.fitConfigFor(ch, null);
  const file = { path: 'e.mp4', duration: 1340, contentEndS: 1322, creditsLeadS: 50 };
  const plan = m.fit.planFit(file, 0, true, cfg, null);
  assert.equal(plan.contentS, 1322);
  assert.equal(plan.creditsAtS, 1322 - 32, 'the 50 s lead was from the end of the file, 18 s of it black');
  assert.equal(m.fit.plainFileEntry({ ...file, duration: plan.slotS, fit: plan }).duration, 1340, 'written back with the file’s own length');
  const off = m.fit.planFit(file, 0, true, { ...cfg, trimTail: false }, null);
  assert.equal(off.contentS, 1340);
  assert.equal(m.fit.contentEndOf({ ...file, outS: 600 }, 1340), null, 'a part of a file has its own out point');
  assert.equal(m.fit.contentEndOf({ ...file, contentEndS: 900 }, 1340), null, 'more than five minutes of "black" is a mistake');
});
