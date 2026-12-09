// Formats (docs/design/20 C3, core/formats.js) and part-of-a-file entries (in and out points):
// the built-ins, the format layer in fitConfigFor, the break shape in planFit, the station ID and
// kids' rules in fitted breaks, and the in point in playback offsets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const { HOUR, D0 } = fx;

test('built-in formats: unique ids, eras, and kids rules that follow the era', async () => {
  const f = await fx.load('core/formats.js');
  const ids = f.BUILT_IN_FORMATS.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('sitcom-1990s') && ids.includes('drama-1960s') && ids.includes('movie-120') && ids.includes('kids-1990s'));
  const kids = (era) => f.formatById(`kids-${era}`, {});
  assert.equal(kids('1970s').kidsBumpers, true, 'bumpers from 1974');
  assert.equal(kids('1970s').adLimitMinutesPerHour, 0, 'no ad limit before 1990');
  assert.equal(kids('1990s').adLimitMinutesPerHour, 12);
  assert.equal(f.formatById('sitcom-1960s', {}).programMinutes > f.formatById('sitcom-2000s', {}).programMinutes, true, 'older eras aired more program');
  // The bar adds up to the slot.
  for (const x of f.BUILT_IN_FORMATS) {
    const total = f.formatBar(x).reduce((a, p) => a + p.minutes, 0);
    assert.ok(Math.abs(total - x.slotMinutes) < 0.01, `${x.id}: ${total}`);
  }
  assert.equal(f.formatById('auto', {}), null);
  assert.equal(f.formatById('', {}), null);
});

test('the user’s own formats: listed after the built-ins, choosable, and accepted from a LAN client', async () => {
  const f = await fx.load('core/formats.js');
  const registry = await fx.load('core/settings-registry.js');
  const mine = f.copyFormat(f.formatById('sitcom-1990s', {}), 'fmt-mine');
  const config = { formats: [mine] };
  assert.equal(f.allFormats(config).at(-1).id, 'fmt-mine');
  assert.equal(mine.builtIn, undefined);
  const entry = registry.settingById('program-fit-format');
  assert.ok(registry.choicesFor(entry, config).some(([v]) => v === 'fmt-mine'));
  assert.deepEqual(registry.coerceSettingValue(entry, 'fmt-mine'), { ok: true, value: 'fmt-mine' });
  assert.equal(registry.coerceSettingValue(entry, 'no spaces allowed').ok, false);
});

test('fitConfigFor: a format sits between a channel’s own values and the box’s', async () => {
  const m = await fx.modules();
  const ch = fx.channel(4, { programFit: { format: 'sitcom-1990s', maxSpeedupPct: 1 } });
  fx.use(m, fx.config({ channels: [ch], programFit: { enabled: true, maxTrimMinutes: 9, gridMinutes: 60 } }));
  const cfg = m.fit.fitConfigFor(ch, null);
  assert.equal(cfg.format, 'sitcom-1990s');
  assert.equal(cfg.maxSpeedupPct, 1, 'the channel’s own value wins');
  assert.equal(cfg.maxTrimMinutes, 2.5, 'the format beats the box');
  assert.equal(cfg.gridMinutes, 30);
  assert.deepEqual(cfg.breakShares, [2, 2.5, 1.5]);
  assert.equal(cfg.stationIdBreak, 'last');
  // Auto: the box as it is.
  const plain = fx.channel(5);
  m.state.S.config.channels.push(plain);
  m.state.bumpConfigGeneration();
  const auto = m.fit.fitConfigFor(plain, null);
  assert.equal(auto.format, '');
  assert.equal(auto.maxTrimMinutes, 9);
  assert.equal(auto.breakShares, null);
  assert.equal(auto.stationIdBreak, 'none');
});

test('planFit with a format: its break count, shares, cold open and station ID break', async () => {
  const m = await fx.modules();
  const ch = fx.channel(4, { programFit: { format: 'sitcom-1990s', solveBreaks: false } });
  fx.use(m, fx.config({ channels: [ch], programFit: { enabled: true } }));
  const cfg = m.fit.fitConfigFor(ch, null);
  const plan = m.fit.planFit({ path: 'e.mp4', duration: 1320 }, 0, true, cfg, null);
  const breaks = plan.segments.filter((s) => s.kind === 'break');
  assert.equal(plan.slotS, 1800);
  assert.equal(breaks.length, 3);
  assert.equal(breaks[0].contentAt, 120, 'the first break waits for the 2-minute cold open');
  const lens = breaks.map((s) => s.airEnd - s.airStart);
  assert.ok(lens[1] > lens[0] && lens[0] > lens[2], `shares 2 : 2.5 : 1.5 → ${lens.map((l) => l.toFixed(0))}`);
  assert.equal(breaks[2].stationId, true);
  assert.ok(!breaks[0].stationId && !breaks[1].stationId);
  assert.equal(m.fit.mapFitAir(plan, breaks[2].airStart + 1).stationId, true);
});

test('fitted breaks: the station ID airs last; kids’ formats get bumpers both sides and the ad limit', async () => {
  const m = await fx.modules();
  const pool = Array.from({ length: 16 }, (_, k) => fx.ad(`a${k}`, [15, 30, 30, 60][k % 4]));
  const breaksOf = (format) => {
    const ch = fx.channel(4, { files: [{ path: 'e1.mp4', duration: 1335 }, { path: 'e2.mp4', duration: 1380 }], programFit: { format } });
    fx.use(m, fx.config({ channels: [ch], pool, programFit: { enabled: true, placeholders: false } }));
    const src = m.schedule.resolveActiveSource(ch, D0 + HOUR);
    const end = D0 + HOUR + src.files.reduce((a, f) => a + f.duration, 0) * 1000;
    const out = [];
    const seen = new Set();
    let t = D0 + HOUR;
    while (t < end) {
      const b = m.ib.resolveBreakAt(ch, t);
      if (b && b.fitBreakStart != null) {
        if (!seen.has(b.fitBreakStart)) { seen.add(b.fitBreakStart); out.push(b.segments); }
        t = b.fitBreakEnd;
      } else t += 3000;
    }
    return out;
  };
  const sitcom = breaksOf('sitcom-1990s');
  assert.equal(sitcom.length, 6);
  sitcom.forEach((segs, i) => {
    const idAt = segs.findIndex((s) => s.type === 'channelId');
    if (i % 3 === 2) assert.equal(idAt, segs.length - 1, 'the last break of each slot ends on the station ID (no bumpers here)');
    else assert.equal(idAt, -1);
  });
  const kids = breaksOf('kids-1990s');
  kids.forEach((segs) => {
    assert.equal(segs[0].type, 'adBreakIn');
    assert.equal(segs.at(-1).type, 'adBreakOut');
    const realAds = segs.filter((s) => s.type === 'commercial' && !s.entry.generated).reduce((a, s) => a + s.windowEnd - s.windowStart, 0);
    const length = segs.at(-1).windowEnd - segs[0].windowStart;
    assert.ok(realAds < length * 0.9, 'ads stay within the kids’ limit');
    assert.ok(segs.some((s) => s.entry && s.entry.generated && s.entry.kind === 'promo'), 'the network’s promos fill the rest');
  });
});

test('part of a file: the in point moves playback, marks and found credits follow the part', async () => {
  const fit = await fx.load('core/fit.js');
  const fades = await fx.load('core/fades.js');
  const util = await fx.load('core/util.js');
  const whole = { path: 'two-stories.mp4', duration: 1320, breakMarks: [{ at: 300, strength: 1 }, { at: 700, strength: 1 }, { at: 1000, strength: 1 }], creditsFound: { leadS: 40 } };
  const b = fit.segmentEntry(whole, 660, 1320);
  assert.equal(b.duration, 660);
  assert.equal(b.creditsFound, undefined);
  assert.equal(fit.seekOffsetOf({ file: b, offset: 10 }), 670);
  assert.equal(fit.seekOffsetOf({ file: whole, offset: 10 }), 10);
  assert.deepEqual(fades.fadesOf(b).map((f) => f.atMs), [40000, 340000], 'marks inside the part, from its start');
  assert.equal(fades.fadesOf(fit.segmentEntry(whole, 0, 200)), null);
  assert.equal(util.foundCreditsLead({ ...whole, outS: 600 }, {}), null);
  assert.equal(util.foundCreditsLead(whole, {}), 40);
});

test('two parts of one file air back to back in the loop, each from its own in point', async () => {
  const m = await fx.modules();
  const whole = { path: 'two-stories.mp4', duration: 1320 };
  const ch = fx.channel(4, { files: [m.fit.segmentEntry(whole, 0, 660), m.fit.segmentEntry(whole, 660, 1320)], adsEnabled: false });
  fx.use(m, fx.config({ channels: [ch], commercials: { enabled: false, pauseForBreaks: false } }));
  const src = m.schedule.resolveActiveSource(ch, ch.anchor);
  const at = (s) => m.schedule.computeSourcePosition(src, ch.anchor + s * 1000);
  assert.equal(m.fit.seekOffsetOf(at(100)), 100);
  assert.equal(m.fit.seekOffsetOf(at(700)), 700, '40 s into the second part is 700 s into the file');
  assert.equal(at(700).file.inS, 660);
});

test('formats are a command collection: copy, edit and remove are undoable', async () => {
  const { commands } = await fx.modules();
  const f = await fx.load('core/formats.js');
  const cfg = fx.config();
  const item = f.copyFormat(f.formatById('drama-1980s', {}), 'fmt-d');
  const undoInsert = commands.applyCommand(cfg, { type: 'item.insert', collection: 'formats', item });
  assert.equal(cfg.formats.length, 1);
  const undoSet = commands.applyCommand(cfg, { type: 'item.set', collection: 'formats', id: 'fmt-d', fields: { programMinutes: 45 } });
  assert.equal(cfg.formats[0].programMinutes, 45);
  undoSet.forEach((c) => commands.applyCommand(cfg, c));
  assert.equal(cfg.formats[0].programMinutes, 48);
  undoInsert.forEach((c) => commands.applyCommand(cfg, c));
  assert.equal(cfg.formats.length, 0);
});

test('a title’s own act breaks place its fitted breaks exactly, no snapping', async () => {
  const m = await fx.modules();
  const ch = fx.channel(4, { programFit: { format: 'sitcom-1990s', solveBreaks: false } });
  fx.use(m, fx.config({ channels: [ch], programFit: { enabled: true } }));
  const cfg = m.fit.fitConfigFor(ch, null);
  const file = { path: 'e.mp4', duration: 1320, actBreaks: [455, 990], breakMarks: [{ at: 300, strength: 1 }] };
  const plan = m.fit.planFit(file, 0, true, cfg, null);
  const breaks = plan.segments.filter((s) => s.kind === 'break');
  assert.deepEqual(breaks.slice(0, 2).map((s) => s.contentAt), [455, 990], 'exactly at the act breaks, not the cold open or a fade');
  assert.equal(breaks.length, 3, 'two act breaks plus the break after the program');
  // Out of range, too close together, or none: ignored.
  assert.deepEqual(m.fit.actBreaksOf({ actBreaks: [10, 400, 430, 900, 5000] }, 1300), [400, 900]);
  assert.equal(m.fit.actBreaksOf({ actBreaks: [] }, 1300), null);
  assert.equal(m.fit.actBreaksOf({}, 1300), null);
});

test('the station-ID break ends with the station’s own ads as its local time', async () => {
  const m = await fx.modules();
  const national = Array.from({ length: 12 }, (_, k) => fx.ad(`n${k}`, [15, 30, 30, 60][k % 4]));
  const local = Array.from({ length: 6 }, (_, k) => fx.ad(`l${k}`, 30, 'commercial', { channelAffinity: 4 }));
  const ch = fx.channel(4, { files: [{ path: 'e1.mp4', duration: 1335 }, { path: 'e2.mp4', duration: 1380 }], programFit: { format: 'sitcom-1990s' } });
  fx.use(m, fx.config({ channels: [ch], pool: [...national, ...local], programFit: { enabled: true, placeholders: false } }));
  const cfg = m.fit.fitConfigFor(ch, null);
  assert.equal(cfg.localSeconds, 60);
  const src = m.schedule.resolveActiveSource(ch, D0 + HOUR);
  const plan = src.files[0].fit;
  const last = plan.segments.filter((s) => s.kind === 'break').at(-1);
  assert.equal(last.localS, 60);
  // Find that break on the clock and read its segments.
  const fileStart = D0 + HOUR - m.schedule.computeSourcePosition(src, D0 + HOUR).offset * 1000;
  const brk = m.ib.resolveBreakAt(ch, fileStart + (last.airStart + 1) * 1000);
  const segs = brk.segments;
  const idAt = segs.findIndex((s) => s.type === 'channelId');
  assert.ok(idAt > 0, 'the station ID is in it');
  const localSegs = segs.filter((s) => s.local);
  assert.ok(localSegs.length > 0, 'some spots are marked local');
  assert.ok(segs.indexOf(localSegs[0]) < idAt && localSegs.every((s) => segs.indexOf(s) < idAt), 'local time comes just before the ID');
  const ownBeforeNational = segs.findIndex((s) => s.type === 'commercial' && s.entry.channelAffinity === 4);
  const nationalAfterOwn = segs.findIndex((s, i) => i > ownBeforeNational && ownBeforeNational >= 0 && s.type === 'commercial' && s.entry.channelAffinity === 'any');
  assert.equal(nationalAfterOwn, -1, 'the channel’s own ads come after the network’s');
  // A format without a station ID break has no local time.
  const f = await fx.load('core/formats.js');
  assert.equal(f.formatFitFields(f.formatById('music-video-hour', {})).localSeconds, 0);
});

test('a station’s real format (C13.3): each whole slot measured, averaged, and reproduced to the second', async () => {
  const f = await fx.load('core/formats.js');
  assert.equal(f.daypartOf('Thursday night as aired.mkv'), 'prime');
  assert.equal(f.daypartOf('late_night_1991.mkv'), 'late');
  assert.equal(f.daypartOf('Saturday morning cartoons'), 'morning');
  assert.equal(f.daypartOf('tape 7'), 'any');
  // A half hour as aired (a 2 min cold open, breaks of 4, 5 and 3 minutes), then an episode the tape cuts off.
  const p = (startS, endS, kind, extra = {}) => ({ startS, endS, lengthS: endS - startS, kind, use: kind, ...extra });
  const pieces = [
    p(0, 120, 'program', { episode: 0 }), p(120, 360, 'commercial'),
    p(360, 780, 'program', { episode: 0 }), p(780, 1080, 'commercial'),
    p(1080, 1300, 'program', { episode: 0 }), p(1302, 1622, 'program', { episode: 0 }), p(1622, 1802, 'commercial'),
    p(1802, 2400, 'program', { episode: 1 }),
  ];
  const measured = f.breakPatterns(pieces);
  assert.equal(measured.length, 1, 'the cut-off episode isn’t measured');
  assert.deepEqual(measured[0], { slotMinutes: 30, programS: 1082, actsS: [120, 420, 542], breaksS: [240, 300, 180] }, 'a 2 s gap of black inside an act is no break');
  const other = { slotMinutes: 30, programS: 1090, actsS: [130, 420, 540], breaksS: [250, 290, 170] };
  const hour = { slotMinutes: 60, programS: 2640, actsS: [600, 600, 720, 720], breaksS: [240, 240, 240, 240] };
  const avg = f.formatFromPatterns([measured[0], other, hour], { id: 's1', label: 'Channel 9, prime time, as recorded', station: 'Channel 9', daypart: 'prime' });
  assert.equal(avg.slotMinutes, 30, 'the slot most of them share');
  assert.deepEqual(avg.fromStation.breaksS, [245, 295, 175]);
  assert.equal(avg.fromStation.samples, 2);
  assert.equal(avg.coldOpenMinutes, 125 / 60);
  assert.equal(f.formatFromPatterns([], { id: 'x' }), null);
  // One slot's pattern as a format: a fitted episode of the same length airs its breaks to the second.
  const m = await fx.modules();
  const format = f.formatFromPatterns(measured, { id: 'fmt-station', label: 'Channel 9 as recorded' });
  const ch = fx.channel(4, { programFit: { format: 'fmt-station', solveBreaks: false } });
  fx.use(m, fx.config({ channels: [ch], formats: [format], programFit: { enabled: true } }));
  const cfg = m.fit.fitConfigFor(ch, null);
  const plan = m.fit.planFit({ path: 'e.mp4', duration: 1082 }, 0, true, cfg, null);
  const breaks = plan.segments.filter((s) => s.kind === 'break');
  assert.equal(plan.slotS, 1800);
  assert.deepEqual(breaks.map((s) => Math.round(s.airEnd - s.airStart)), [239, 299, 180], 'each break as measured (the slot is 2 s short of the tape’s)');
  assert.equal(breaks[0].contentAt, 120, 'after the cold open');
});
