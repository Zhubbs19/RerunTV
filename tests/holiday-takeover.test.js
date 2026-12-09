// Holiday takeovers (docs/design/19 §3, docs/design/20 C9): "while a block airs" seasons follow the block's own
// dates, a block's seasonal-ads mode puts in-season ads first or alone, and on a gridded channel a takeover block
// generates exceptions for its days, so it airs over the slots it covers and they slip.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

// 2026-11-26 is Thanksgiving (a Thursday); 2026-12-07 is a Monday.
const at = (month, day, h, m = 0) => new Date(2026, month - 1, day, h, m, 0, 0).getTime();
const eps = (show, n, mins = 22) => Array.from({ length: n }, (_, i) => ({ path: `/tv/${show}/${show}.S01E${String(i + 1).padStart(2, '0')}.mkv`, duration: mins * 60 + 5, title: `${show} ${i + 1}` }));
const thanksgiving = (extra = {}) => ({
  id: 'tg', name: 'Thanksgiving marathon', priority: 9, files: eps('Turkey', 8), anchor: at(11, 1, 0),
  trigger: { type: 'dateRange', startRule: 'thanksgiving', startMonth: 11, startDay: 26, endMonth: 11, endDay: 27 }, ...extra,
});

test('a "while the block airs" season is in season inside the block and out of it the day after', async () => {
  const m = await fx.modules();
  const ch = fx.channel(4, { anchor: at(11, 1, 0), blocks: [thanksgiving()] });
  fx.use(m, fx.config({ channels: [ch] }));
  const entry = { id: 'tg-ad', type: 'commercial', channelAffinity: 4, season: { rule: 'block:tg' } };
  assert.equal(m.ib.entryAirsOn(entry, at(11, 26, 15), ch), true);
  assert.equal(m.ib.entryAirsOn(entry, at(11, 27, 23), ch), true);
  assert.equal(m.ib.entryAirsOn(entry, at(11, 28, 12), ch), false, 'the day after');
  assert.equal(m.ib.entryAirsOn(entry, at(11, 28, 12)), false, 'found through the entry channel too');
});

test('seasonal ads during the block: only in-season ads leaves year-round ads out; normal keeps them', async () => {
  const m = await fx.modules();
  const pool = [
    fx.ad('year-a', 30, 'commercial', { channelAffinity: 4 }), fx.ad('year-b', 30, 'commercial', { channelAffinity: 4 }),
    fx.ad('turkey-a', 30, 'commercial', { channelAffinity: 4, season: { rule: 'block:tg' } }),
    fx.ad('turkey-b', 30, 'commercial', { channelAffinity: 4, season: { rule: 'thanksgiving', days: 1 } }),
  ];
  const idsIn = (adSeason) => {
    const ch = fx.channel(4, { anchor: at(11, 1, 0), adsEnabled: true, blocks: [thanksgiving(adSeason ? { adSeason } : {})] });
    fx.use(m, fx.config({ channels: [ch], pool }));
    const seen = new Set();
    m.ib.breakEntriesInWindow(ch, at(11, 26, 10), at(11, 26, 16)).forEach((b) => {
      const brk = m.ib.resolveBreakAt(ch, b.start + 500);
      (brk && brk.segments ? brk.segments : [brk]).forEach((s) => { if (s && s.type === 'commercial' && s.entry && s.entry.id) seen.add(s.entry.id); });
    });
    return [...seen].sort();
  };
  const only = idsIn('only');
  assert.ok(only.length && only.every((id) => id.startsWith('turkey-')), JSON.stringify(only));
  const first = idsIn('first');
  assert.ok(first.length && first.every((id) => id.startsWith('turkey-')), `in season ones are there, so they go first: ${JSON.stringify(first)}`);
  const normal = idsIn();
  assert.ok(normal.some((id) => id.startsWith('year-')), JSON.stringify(normal));
});

test('on a grid, a takeover block takes its days: the slots it covers are preempted and slip', async () => {
  const m = await fx.modules();
  const g = await fx.load('core/grid.js');
  const strip = { id: 'strip', days: [1, 2, 3, 4, 5], start: '16:00', length: 30, files: eps('Harbor', 10), rotation: { order: 'inOrder', from: '2026-11-23' } };
  const ch = fx.channel(4, { anchor: at(11, 1, 0), grid: { slots: [strip] }, blocks: [thanksgiving({ takeover: true })] });
  fx.use(m, fx.config({ channels: [ch] }));
  const gen = g.takeoverExceptionsIn(ch, 2026);
  assert.deepEqual(gen.map((x) => [x.date, x.start, x.length]), [['2026-11-26', '00:00', 1440], ['2026-11-27', '00:00', 1440]]);
  // Thanksgiving afternoon airs the takeover block, not the strip.
  const src = m.schedule.resolveActiveSource(ch, at(11, 26, 16, 10));
  assert.equal(src.block && src.block.id, 'tg');
  // The strip: Mon 1, Tue 2, Wed 3, Thu and Fri preempted, the next Monday picks up with 4.
  const airings = g.nextAirings(ch, strip, at(11, 23, 0), 6);
  assert.deepEqual(airings.map((a) => (a.preemptedBy ? 'x' : a.files[0].title)), ['Harbor 1', 'Harbor 2', 'Harbor 3', 'x', 'x', 'Harbor 4']);
  // Without the flag the block never wins over the grid.
  ch.blocks[0].takeover = false;
  m.state.bumpConfigGeneration();
  assert.notEqual((m.schedule.resolveActiveSource(ch, at(11, 26, 16, 10)).block || {}).id, 'tg');
});

test('MAKE IT A HOLIDAY TAKEOVER sets the whole bundle on the block, and the settings read it back', async () => {
  const m = await fx.modules();
  const si = await fx.load('core/station-ident.js');
  const block = thanksgiving();
  const ch = fx.channel(4, { anchor: at(11, 1, 0), blocks: [block] });
  fx.use(m, fx.config({ channels: [ch] }));
  const fields = si.applyHolidayTakeover(block);
  assert.ok(fields.includes('takeover') && fields.includes('stationIdAuto'));
  assert.equal(block.takeover, true);
  const read = (id) => m.ib.airingSetting(id, ch, block, at(11, 26, 12));
  assert.equal(read('block-ad-season'), 'first');
  assert.equal(read('commercials-auto-bump-out-text'), '{channel} HOLIDAY MARATHON CONTINUES');
  assert.equal(read('commercials-auto-promos'), true);
  assert.equal(Number(read('commercials-auto-promo-every')), 1);
  assert.equal(read('stationid-auto-style'), 'fullscreen');
  assert.equal(block.startMode, 'first');
});
