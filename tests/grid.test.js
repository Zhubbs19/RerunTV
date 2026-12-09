// The grid (docs/design/20 C2, C4, core/grid.js): slots by day and time, the later slot cutting in, a
// slot past midnight, rotation counted from the calendar (in order, shared between slots, shuffled
// without repeats), NEW the first time round, and the schedule layer: a slot is fitted to its length,
// its edges are source boundaries, and hours no slot covers air the loop exactly as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

// 2026-12-07 is a Monday.
const at = (day, h, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const eps = (show, n, mins = 22) => Array.from({ length: n }, (_, i) => ({ path: `/tv/${show}/${show}.S01E${String(i + 1).padStart(2, '0')}.mkv`, duration: mins * 60 + 5, title: `${show} ${i + 1}` }));
const slot = (id, extra) => ({ id, days: [1, 2, 3, 4, 5], start: '16:00', length: 30, files: eps('Harbor', 10), rotation: { order: 'inOrder', from: '2026-12-07' }, ...extra });

test('which slot is on: days, times, the later start cutting in, and past midnight', async () => {
  const g = await fx.load('core/grid.js');
  const ch = { number: 4, grid: { slots: [slot('a'), slot('b', { start: '16:15', length: 30 }), slot('late', { days: [5], start: '23:30', length: 60 })] } };
  assert.equal(g.slotAt(ch, at(7, 16, 5)).slot.id, 'a');
  assert.equal(g.slotAt(ch, at(7, 16, 20)).slot.id, 'b', 'the later slot cuts in');
  assert.equal(g.slotAt(ch, at(6, 16, 5)), null, 'not on Sunday');
  assert.equal(g.slotAt(ch, at(12, 0, 15)).slot.id, 'late', 'Friday’s 11:30 runs into Saturday');
  assert.equal(g.nextGridEdge(ch, at(7, 16, 5)), at(7, 16, 15));
  assert.deepEqual(g.overlappingSlots(ch), [['a', 'b']]);
  assert.equal(g.hasGrid({ grid: { slots: [{ id: 'x', start: 'nope', length: 30, files: [] }] } }), false);
});

test('rotation: in order from its start, two episodes in an hour, shared between slots, shuffled without repeats', async () => {
  const g = await fx.load('core/grid.js');
  const strip = slot('strip');
  const ch = { number: 4, grid: { slots: [strip] } };
  const first = (day) => g.nextAirings(ch, strip, at(day, 0), 1)[0].files[0].title;
  assert.equal(first(7), 'Harbor 1');
  assert.equal(first(8), 'Harbor 2');
  assert.equal(first(14), 'Harbor 6', 'the next Monday: five a week');
  assert.equal(g.nextAirings(ch, strip, at(7, 0), 12)[10].files[0].title, 'Harbor 1', 'starts over after the package');
  assert.equal(g.nextAirings(ch, strip, at(7, 0), 12)[0].files[0].gridNew, true);
  assert.equal(g.nextAirings(ch, strip, at(7, 0), 12)[10].files[0].gridNew, false, 'second time round is a repeat');
  const hour = slot('hour', { length: 60 });
  assert.equal(g.episodesPerAiring(hour), 2);
  assert.deepEqual(g.nextAirings({ grid: { slots: [hour] } }, hour, at(8, 0), 1)[0].files.map((f) => f.title), ['Harbor 3', 'Harbor 4']);
  // A weekday strip and a Sunday night slot share one rotation.
  const weekday = slot('wk', { rotation: { order: 'inOrder', from: '2026-12-07', share: 'harbor' } });
  const sunday = slot('sun', { days: [0], start: '19:00', rotation: { order: 'inOrder', from: '2026-12-07', share: 'harbor' } });
  const shared = { grid: { slots: [weekday, sunday] } };
  assert.equal(g.nextAirings(shared, sunday, at(13, 0), 1)[0].files[0].title, 'Harbor 6', 'Sunday follows the five weekdays');
  assert.equal(g.nextAirings(shared, weekday, at(14, 0), 1)[0].files[0].title, 'Harbor 7', 'and Monday follows Sunday');
  // Shuffled: every episode once before any repeats.
  const mixed = slot('mix', { days: [], rotation: { order: 'shuffle', from: '2026-12-07' } });
  const titles = g.nextAirings({ grid: { slots: [mixed] } }, mixed, at(7, 0), 10).map((a) => a.files[0].title);
  assert.equal(new Set(titles).size, 10, titles.join(','));
});

test('the schedule: a slot airs its episode fitted to the slot; elsewhere the loop is unchanged', async () => {
  const m = await fx.modules();
  const plain = fx.channel(9, { anchor: at(7, 0) });
  const gridded = { ...fx.channel(9, { anchor: at(7, 0) }), grid: { slots: [slot('s')] } };
  fx.use(m, fx.config({ channels: [gridded] }));
  const src = m.schedule.resolveActiveSource(gridded, at(8, 16, 10));
  assert.ok(String(src.key).startsWith('grid:s:'));
  assert.equal(src.files[0].title, 'Harbor 2');
  assert.equal(src.files[0].duration, 1800, 'fitted to the half hour');
  assert.equal(src.anchor, at(8, 16));
  const pos = m.schedule.computeSourcePosition(src, at(8, 16, 10));
  assert.equal(m.schedule.episodeStatusAt(pos, at(8, 16, 10), null), 'NEW EPISODE');
  assert.equal(m.schedule.nextSourceBoundary(gridded, at(8, 16, 10)), at(8, 16, 30));
  // Outside the slot, exactly what the same channel without a grid airs.
  fx.use(m, fx.config({ channels: [plain] }));
  const loop = m.schedule.resolveActiveSource(plain, at(8, 12));
  const loopPos = m.schedule.computeSourcePosition(loop, at(8, 12));
  fx.use(m, fx.config({ channels: [gridded] }));
  const same = m.schedule.resolveActiveSource(gridded, at(8, 12));
  const samePos = m.schedule.computeSourcePosition(same, at(8, 12));
  assert.equal(samePos.file.path, loopPos.file.path);
  assert.equal(Math.round(samePos.offset), Math.round(loopPos.offset));
  // The guide sees the slot.
  const rows = m.schedule.getChannelSchedule(gridded, at(8, 15, 30), at(8, 17));
  assert.ok(rows.some((r) => r.file && r.file.title === 'Harbor 2' && Math.abs(r.start - at(8, 16)) < 2000), rows.map((r) => `${new Date(r.start).toTimeString().slice(0, 5)} ${r.file && r.file.title}`).join(' | '));
  // The airing copy's NEW mark never reaches config.
  const fit = await fx.load('core/fit.js');
  assert.equal(fit.plainFileEntry(src.files[0]).gridNew, undefined);
});

// ---------- Exceptions (docs/design/20 C9, phase 6) ----------

const special = (extra) => ({ id: 'sp', kind: 'special', date: '2026-12-09', start: '16:00', length: 60, label: 'Holiday Special', files: eps('Special', 1, 50), ...extra });

test('exceptions: a special takes the slot, the preempted episode slips, "lose" skips it, a bare preemption airs what is underneath', async () => {
  const g = await fx.load('core/grid.js');
  const strip = slot('strip');
  const ch = { number: 4, grid: { slots: [strip], exceptions: [special()] } };
  assert.equal(g.exceptionAt(ch, at(9, 16, 30)).exception.id, 'sp');
  assert.equal(g.slotAt(ch, at(9, 16, 10)).slot.id, 'strip', 'the slot is still booked underneath');
  assert.equal(g.preemptionOf(ch, strip, at(9, 0)).id, 'sp');
  const week = g.nextAirings(ch, strip, at(7, 0), 4);
  assert.deepEqual(week.map((a) => (a.preemptedBy ? `x:${a.preemptedBy.id}` : a.files[0].title)), ['Harbor 1', 'Harbor 2', 'x:sp', 'Harbor 3'], 'Wednesday’s episode slips to Thursday');
  const lose = slot('strip', { rotation: { order: 'inOrder', from: '2026-12-07', onPreempt: 'lose' } });
  const lost = g.nextAirings({ grid: { slots: [lose], exceptions: [special()] } }, lose, at(10, 0), 1);
  assert.equal(lost[0].files[0].title, 'Harbor 4', 'with lose, the rotation carries on as if it had aired');
  // Shared rotation: a preempted weekday strip slips the Sunday repeat too.
  const wk = slot('wk', { rotation: { order: 'inOrder', from: '2026-12-07', share: 'h' } });
  const sun = slot('sun', { days: [0], start: '19:00', rotation: { order: 'inOrder', from: '2026-12-07', share: 'h' } });
  assert.equal(g.nextAirings({ grid: { slots: [wk, sun], exceptions: [special()] } }, sun, at(13, 0), 1)[0].files[0].title, 'Harbor 5');
  // An exception before the rotation's start or on another day changes nothing.
  assert.equal(g.nextAirings({ grid: { slots: [strip], exceptions: [special({ date: '2026-12-01' })] } }, strip, at(10, 0), 1)[0].files[0].title, 'Harbor 4');
  const bare = { grid: { slots: [strip], exceptions: [{ id: 'p', kind: 'preempt', date: '2026-12-09', start: '16:00', length: 30 }] } };
  assert.equal(g.exceptionsOf(bare).length, 1);
  assert.equal(g.gridSourceAt(bare, at(9, 16, 10)), null, 'a preemption with nothing of its own lets the loop air');
  assert.equal(g.exceptionsOf({ grid: { exceptions: [{ id: 'q', kind: 'special', date: '2026-12-09', start: '16:00', length: 30 }] } }).length, 0, 'a special needs files');
});

test('exceptions: a marathon runs a series in order, an overrun pushes the rest of the night, and the schedule airs them', async () => {
  const g = await fx.load('core/grid.js');
  const strip = slot('strip', { days: [3], start: '20:00' });
  const late = slot('late', { days: [3], start: '21:00', files: eps('Late', 5) });
  const marathon = { id: 'm', kind: 'marathon', date: '2026-12-09', start: '17:00', length: 120, label: 'Harbor marathon', files: eps('Harbor', 10), fromEpisode: 3, overrun: 15 };
  const ch = { number: 4, grid: { slots: [strip, late], exceptions: [marathon] } };
  assert.equal(g.overrunMinutes(marathon), 30, 'a marathon runs over by whole episodes');
  assert.equal(g.overrunMinutes({ kind: 'special', overrun: 10 }), 15, 'a special by quarter hours');
  assert.equal(g.overrunDelayMs(ch, at(9, 21)), 30 * 60000);
  assert.deepEqual(g.airingWindow(ch, late, at(9, 0)), { startMs: at(9, 21, 30), endMs: at(9, 22) }, 'later that night starts 30 minutes late');
  assert.deepEqual(g.airingWindow(ch, late, at(16, 0)), { startMs: at(16, 21), endMs: at(16, 21, 30) }, 'the next week is on time');
  assert.equal(g.slotAt(ch, at(9, 20, 40)).slot.id, 'strip', 'the 8:00 strip runs 8:30 to 9:00');
  assert.equal(g.slotAt(ch, at(9, 21, 15)), null, 'and the 9:00 slot hasn’t started yet');
  assert.equal(g.nextGridEdge(ch, at(9, 18)), at(9, 19, 30), 'the marathon ends with its overrun');

  const m = await fx.modules();
  const gridded = { ...fx.channel(9, { anchor: at(7, 0) }), grid: ch.grid };
  fx.use(m, fx.config({ channels: [gridded] }));
  const src = m.schedule.resolveActiveSource(gridded, at(9, 17, 10));
  assert.equal(src.key, 'grid:x:m');
  assert.equal(src.files[0].title, 'Harbor 4', 'from episode 4 (index 3)');
  assert.equal(src.files.length, 5, '150 minutes holds five half-hour episodes');
  const rows = m.schedule.getChannelSchedule(gridded, at(9, 17), at(9, 19, 30));
  assert.deepEqual(rows.filter((r) => r.file).map((r) => r.file.title), ['Harbor 4', 'Harbor 5', 'Harbor 6', 'Harbor 7', 'Harbor 8']);
  // A special that runs long: 80 minutes booked into an hour, with a 30-minute overrun, airs whole.
  const sp = special({ files: eps('Special', 1, 80), overrun: 30 });
  const one = { ...fx.channel(9, { anchor: at(7, 0) }), grid: { slots: [], exceptions: [sp] } };
  fx.use(m, fx.config({ channels: [one] }));
  const spRows = m.schedule.getChannelSchedule(one, at(9, 16), at(9, 17, 30));
  assert.deepEqual(spRows.filter((r) => r.file).map((r) => [r.file.title, Math.round((r.end - r.start) / 60000)]), [['Special 1', 90]]);
});

// ---------- Promos from the grid (docs/design/20 C7, phase 7) ----------

test('promos: the next booked show or special, said the way a station says it, and what airs after a slot', async () => {
  const g = await fx.load('core/grid.js');
  const strip = slot('strip', { label: 'Harbor', days: [1, 2, 3, 4, 5], start: '20:00' });
  const ch = { number: 4, grid: { slots: [strip], exceptions: [special({ date: '2026-12-10', start: '20:00' })] } };
  const mon = g.nextBookedAiring(ch, at(7, 12));
  assert.deepEqual([mon.label, mon.kind, mon.startMs, mon.isNew, mon.files[0].title], ['Harbor', 'slot', at(7, 20), true, 'Harbor 1']);
  const thu = g.nextBookedAiring(ch, at(10, 12));
  assert.deepEqual([thu.label, thu.kind, thu.startMs], ['Holiday Special', 'special', at(10, 20)], 'a special over the slot is what is promoted');
  assert.equal(g.nextBookedAiring(ch, at(12, 12)), null, 'nothing booked within a day');
  assert.equal(g.nextBookedAiring({ number: 5 }, at(7, 12)), null, 'no grid, nothing to promote');
  const clock = (d) => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
  assert.equal(g.promoWhen(at(7, 20), at(7, 12), clock), 'TONIGHT AT 8:00');
  assert.equal(g.promoWhen(at(7, 13), at(7, 12), clock), 'TODAY AT 1:00');
  assert.equal(g.promoWhen(at(8, 1), at(7, 23), clock), 'TONIGHT AT 1:00', 'after midnight is still tonight');
  assert.equal(g.promoWhen(at(8, 20), at(7, 12), clock), 'TOMORROW AT 8:00');
  assert.match(g.promoWhen(at(10, 20), at(7, 12), clock), /^THURSDAY AT 8:00$/);

  const m = await fx.modules();
  const query = await fx.load('core/schedule-query.js');
  const gridded = { ...fx.channel(9, { anchor: at(7, 0) }), grid: { slots: [slot('s', { start: '16:00' })] } };
  fx.use(m, fx.config({ channels: [gridded] }));
  const next = query.programAfter(gridded, at(8, 15, 55));
  assert.equal(next.file.title, 'Harbor 2', 'the loop’s next file is not what airs: the slot is');
  assert.equal(next.start, at(8, 16));
  const after = query.programAfter(gridded, at(8, 16, 10));
  assert.ok(after.start >= at(8, 16, 30) - 1000 && !String(after.file.title).startsWith('Harbor'), 'after the slot, the loop again');
});

test('a network promo\'s other channel is a channel reference', async () => {
  const commands = await fx.load('core/commands.js');
  const config = { commercials: { autoPromoOtherChannel: 0 }, channels: [{ number: 4, autoPromoOtherChannel: 12, blocks: [{ id: 'b', autoPromoOtherChannel: 4 }] }] };
  assert.deepEqual(commands.danglingChannelRefs(config).map((d) => [d.ref.id, d.number]), [['promo-other-channel', 12]], '0 means none; 4 exists');
  commands.remapChannelRefs(config, { 4: 7 });
  assert.equal(config.channels[0].blocks[0].autoPromoOtherChannel, 7);
});

test('the listing: a slot is listed by its name, the episode after it, NEW, and a special says what it preempted', async () => {
  const model = await fx.load('guide/model.js');
  const m = await fx.modules();
  const titleOf = (f) => f.title || f.path;
  const strip = slot('strip', { label: 'Harbor Nights' });
  const gridded = { ...fx.channel(9, { anchor: at(7, 0) }), grid: { slots: [strip], exceptions: [special({ date: '2026-12-09' })] } };
  fx.use(m, fx.config({ channels: [gridded] }));
  const rows = m.schedule.getChannelSchedule(gridded, at(8, 15, 55), at(8, 16, 30)).filter((r) => r.file);
  const slotRow = rows.find((r) => r.start === at(8, 16));
  assert.deepEqual(model.listingOf(slotRow, titleOf), { title: 'Harbor Nights', episode: 'Harbor 2', isNew: true, kind: 'slot', preempted: [] });
  const loopRow = rows[0];
  assert.equal(model.listingOf(loopRow, titleOf).kind, null, 'off the grid: as before');
  const sp = m.schedule.getChannelSchedule(gridded, at(9, 16), at(9, 16, 30)).find((r) => r.file);
  const listing = model.listingOf(sp, titleOf);
  assert.deepEqual([listing.title, listing.kind, listing.isNew, listing.preempted], ['Holiday Special', 'special', true, ['Harbor Nights']]);
  assert.equal(model.listingNote(listing), 'Preempted: Harbor Nights.');
});

// ---------- Sequences: chosen media, in order, at a time of day on chosen days ----------

test('a sequence slot plays its whole list in order every airing, as the files are, with no ad breaks', async () => {
  const g = await fx.load('core/grid.js');
  const clips = [
    { path: '/clips/anthem.mp4', duration: 120, title: 'Anthem' },
    { path: '/clips/prayer.mp4', duration: 180, title: 'Prayer' },
    { path: '/clips/farm-report.mp4', duration: 60, title: 'Farm report' },
  ];
  assert.equal(g.sequenceMinutes(clips), 6);
  const seq = { id: 'morning', label: 'Morning open', days: [1, 2, 3, 4, 5], start: '06:00', length: g.sequenceMinutes(clips), files: clips, rotation: { order: 'sequence', from: '2026-12-07' } };
  const ch = { number: 4, grid: { slots: [seq] } };
  assert.equal(g.episodesPerAiring(seq), 3);
  const week = g.nextAirings(ch, seq, at(7, 0), 3);
  week.forEach((a) => assert.deepEqual(a.files.map((f) => f.title), ['Anthem', 'Prayer', 'Farm report'], 'the same list every day'));
  assert.ok(week.every((a) => a.files.every((f) => f.gridNew === false)), 'never NEW');

  const m = await fx.modules();
  const gridded = { ...fx.channel(9, { anchor: at(7, 0), adsEnabled: true }), grid: { slots: [seq] } };
  fx.use(m, fx.config({ channels: [gridded], pool: [fx.ad('ad-1', 30)] }));
  const rows = m.schedule.getChannelSchedule(gridded, at(8, 6), at(8, 6, 6)).filter((r) => r.file);
  assert.deepEqual(rows.map((r) => [r.file.title, Math.round((r.end - r.start) / 1000)]), [['Anthem', 120], ['Prayer', 180], ['Farm report', 60]], 'unfitted, back to back');
  assert.equal(m.ib.breakEntriesInWindow(gridded, at(8, 6), at(8, 6, 6)).filter((b) => b.breakType === 'commercial').length, 0, 'no ad breaks in it');
  const after = m.schedule.resolveActiveSource(gridded, at(8, 6, 7));
  assert.ok(!String(after.key).startsWith('grid:'), 'after it, the loop');
  assert.equal(String(m.schedule.resolveActiveSource(gridded, at(12, 6, 1)).key).startsWith('grid:'), false, 'not on Saturday');
});
