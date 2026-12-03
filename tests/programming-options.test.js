// The programming options of docs/design/18 §10: play order and a daily
// restart (core/play-order.js), one episode per day on a weekday block, a
// block's start mode, a block that carries another channel, moving start
// dates (core/schedule.js), and the break options. Each stays a pure function
// of (channel, timestamp).
process.env.TZ = 'America/New_York'; // before any Date use
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false }), api: {} };
const load = (name) => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', name)).href);

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const D0 = new Date(2026, 11, 1, 0, 0, 0, 0).getTime(); // Tuesday 1 Dec 2026

function ad(id, duration, type = 'commercial', extra = {}) {
  return { id, type, channelAffinity: 'any', weight: 1, file: { path: `${id}.mp4`, duration }, ...extra };
}

async function setup(extra = {}, pool = null) {
  const state = await load('core/state.js');
  const schedule = await load('core/schedule.js');
  const ib = await load('core/interstitials.js');
  const po = await load('core/play-order.js');
  state.S.config = {
    commercials: { enabled: false, pauseForBreaks: false, ...(extra.commercials || {}) },
    interstitials: { pool: pool || [], presets: [], flows: [] },
    stationId: { enabled: false, ...(extra.stationId || {}) },
    trivia: { enabled: false, ...(extra.trivia || {}) },
    channels: extra.channels || [],
  };
  state.bumpConfigGeneration();
  return { state, schedule, ib, po };
}

// Two shows of three episodes each, ten minutes apiece.
const files = () => ['A', 'B'].flatMap((show) => [1, 2, 3].map((n) => ({ path: `/tv/${show}/${show}${n}.mp4`, duration: 600 })));
const channel = (extra = {}) => ({ number: 5, name: 'ORDER', anchor: D0, adsEnabled: false, blocks: [], files: files(), ...extra });
const playing = (m, ch, t) => {
  const src = m.schedule.resolveActiveSource(ch, t);
  return m.schedule.computeSourcePosition(src, t, { ignoreContentLost: true }).file.path.split('/').pop().replace('.mp4', '');
};
const sequence = (m, ch, from, n = 6) => Array.from({ length: n }, (_, i) => playing(m, ch, from + i * 10 * MIN + 1000));

test('play order: as listed, rotation, seasons, shuffle', async () => {
  const m = await setup();
  assert.deepEqual(sequence(m, channel(), D0), ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']);
  assert.deepEqual(sequence(m, channel({ playOrder: 'rotation' }), D0), ['A1', 'B1', 'A2', 'B2', 'A3', 'B3']);
  const seasons = sequence(m, channel({ playOrder: 'seasons' }), D0);
  assert.deepEqual(seasons.slice(0, 3).sort(), ['A1', 'A2', 'A3'], 'season A first, shuffled');
  assert.deepEqual(seasons.slice(3).sort(), ['B1', 'B2', 'B3']);
  const shuffled = sequence(m, channel({ playOrder: 'shuffle' }), D0);
  assert.deepEqual([...shuffled].sort(), ['A1', 'A2', 'A3', 'B1', 'B2', 'B3'], 'every file once per pass');
  assert.deepEqual(sequence(m, channel({ playOrder: 'shuffle' }), D0 + HOUR), shuffled, 'no restart: the same order every pass');
});

test('restart each day: the first show at the hour, a new shuffle each day', async () => {
  const m = await setup();
  const ch = channel({ restartHour: 6, anchor: D0 - 7 * MIN });
  assert.equal(playing(m, ch, D0 + 6 * HOUR + 1000), 'A1', 'the lineup starts over at 6');
  assert.equal(playing(m, ch, D0 + 6 * HOUR + 11 * MIN), 'A2');
  const shuffle = channel({ restartHour: 6, playOrder: 'shuffle' });
  const day = (d) => sequence(m, shuffle, D0 + d * DAY + 6 * HOUR).join(',');
  assert.ok([1, 2, 3, 4].some((d) => day(d) !== day(0)), 'a different order on some day');
  assert.equal(day(0), sequence(m, shuffle, D0 + 6 * HOUR).join(','), 'repeatable for the same day');
  // The boundary search sees the restart.
  const next = m.schedule.nextSourceBoundary(ch, D0 + 3 * HOUR);
  assert.equal(next, D0 + 6 * HOUR);
});

test('a weekday block can air one episode per day', async () => {
  const m = await setup();
  const block = { id: 'strip', priority: 5, mode: 'daily', anchor: D0, trigger: { type: 'dayOfWeek', startHour: 16, endHour: 17, days: [1, 2, 3, 4, 5] }, files: files() };
  const ch = channel({ blocks: [block] });
  const at = (d) => playing(m, ch, D0 + d * DAY + 16 * HOUR + 2 * MIN);
  // Tue 1 Dec is episode 1; Wed 2, Thu 3, Fri 4, (weekend off), Mon 7 is the 5th.
  assert.deepEqual([0, 1, 2, 3, 6].map(at), ['A1', 'A2', 'A3', 'B1', 'B2']);
  assert.equal(at(0), playing(m, ch, D0 + 16 * HOUR + 40 * MIN), 'the same episode all hour (it loops in its window)');
});

test('a block can start from its first show, or carry on where it left off', async () => {
  const m = await setup();
  const block = (startMode) => ({ id: 'b', priority: 5, anchor: D0 - 3 * MIN, startMode, trigger: { type: 'dayOfWeek', startHour: 20, endHour: 21, days: [] }, files: files() });
  const first = channel({ blocks: [block('first')] });
  assert.equal(playing(m, first, D0 + 20 * HOUR + 1000), 'A1');
  assert.equal(playing(m, first, D0 + DAY + 20 * HOUR + 1000), 'A1', 'again the next day');
  const carry = channel({ blocks: [block('continue')] });
  // An hour a day of a one-hour loop: each day picks up after the last... here exactly at A1 again;
  // with a 50-minute loop it moves on.
  const short = (startMode) => ({ ...block(startMode), files: files().slice(0, 5) });
  const carry2 = channel({ blocks: [short('continue')] });
  assert.equal(playing(m, carry2, D0 + 20 * HOUR + 1000), 'A1');
  assert.equal(playing(m, carry2, D0 + DAY + 20 * HOUR + 1000), 'A2', 'day 2 starts 60 min into a 50-minute loop');
  assert.equal(playing(m, carry2, D0 + 2 * DAY + 20 * HOUR + 1000), 'A3', 'day 3, 120 min in');
  // Clock mode: 2643 minutes after the anchor, 43 into the 50-minute loop: the fifth file.
  assert.equal(playing(m, channel({ blocks: [short('clock')] }), D0 + DAY + 20 * HOUR + 1000), 'B2', 'clock mode unchanged');
  assert.equal(playing(m, carry, D0 + 20 * HOUR + 1000), 'A1');
});

test('a block can carry another channel', async () => {
  const other = { number: 9, name: 'OTHER', anchor: D0, adsEnabled: false, blocks: [], files: [{ path: '/x/news.mp4', duration: 1800 }] };
  const block = { id: 'sim', priority: 5, simulcast: 9, trigger: { type: 'dayOfWeek', startHour: 1, endHour: 5, days: [] }, files: [] };
  const ch = channel({ blocks: [block] });
  const m = await setup({ channels: [other, ch] });
  assert.equal(playing(m, ch, D0 + 2 * HOUR), 'news', 'overnight it airs CH 9');
  assert.equal(playing(m, ch, D0 + 12 * HOUR), 'A1', 'otherwise its own');
  const src = m.schedule.resolveActiveSource(ch, D0 + 2 * HOUR);
  assert.equal(src.simulcast, 9);
  // Two channels carrying each other stop instead of looping forever.
  other.blocks = [{ ...block, id: 'back', simulcast: 5 }];
  m.state.bumpConfigGeneration();
  assert.ok(m.schedule.resolveActiveSource(ch, D0 + 2 * HOUR));
});

test('moving start dates', async () => {
  const m = await setup();
  assert.deepEqual(m.schedule.easterDate(2026), { month: 4, day: 5 });
  assert.deepEqual(m.schedule.easterDate(2027), { month: 3, day: 28 });
  assert.deepEqual(m.schedule.START_RULES.memorialDay.date(2026), { month: 5, day: 25 });
  assert.deepEqual(m.schedule.START_RULES.laborDay.date(2026), { month: 9, day: 7 });
  assert.deepEqual(m.schedule.START_RULES.mothersDay.date(2026), { month: 5, day: 10 });
  assert.deepEqual(m.schedule.START_RULES.fathersDay.date(2026), { month: 6, day: 21 });
  assert.deepEqual(m.schedule.START_RULES.thanksgiving.date(2026), { month: 11, day: 26 });
  const t = m.schedule.effectiveTrigger({ type: 'dateRange', startRule: 'easter', startMonth: 1, startDay: 1, endMonth: 4, endDay: 30 }, new Date(2027, 0, 5).getTime());
  assert.equal(t.startMonth, 3);
  assert.equal(t.startDay, 28);
});

// ---------- Breaks ----------

const movie = (extra = {}) => ({ number: 6, name: 'BREAKS', anchor: D0, adsEnabled: true, blocks: [], files: [{ path: '/m/one.mp4', duration: 3600 }, { path: '/m/two.mp4', duration: 3600 }], ...extra });
const planOf = (m, ch) => m.schedule.resolveActiveSource(ch, D0 + HOUR).files[0].fit;
const pods = (plan) => plan.segments.filter((s) => s.kind === 'break').map((s) => s.refs || []);
const adMs = (refs) => refs.filter((r) => r.type === 'commercial').reduce((sum, r) => sum + r.durMs, 0);
const pool = () => [ad('a', 30), ad('b', 30), ad('c', 30), ad('d', 15), ad('e', 15)];

test('fill each break to about a length, instead of a count', async () => {
  const m = await setup({ commercials: { enabled: true, pauseForBreaks: true, timing: 'interval', intervalMinutes: 15, podMin: 1, podMax: 1, breakSeconds: 90 } }, pool());
  const lengths = pods(planOf(m, movie())).map(adMs);
  assert.ok(lengths.length >= 3, `${lengths.length} breaks`);
  lengths.forEach((ms) => assert.ok(ms >= 60000 && ms <= 90500, `about 90 s: ${ms}`));
});

test('commercial minutes per hour, at most', async () => {
  const m = await setup({ commercials: { enabled: true, pauseForBreaks: true, timing: 'interval', intervalMinutes: 10, podMin: 3, podMax: 3, maxAdMinutesPerHour: 2 } }, pool());
  const total = pods(planOf(m, movie())).reduce((sum, refs) => sum + adMs(refs), 0);
  assert.ok(total > 0 && total <= 120000, `${total / 1000} s of ads in an hour`);
  const free = await setup({ commercials: { enabled: true, pauseForBreaks: true, timing: 'interval', intervalMinutes: 10, podMin: 3, podMax: 3 } }, pool());
  assert.ok(pods(planOf(free, movie())).reduce((sum, refs) => sum + adMs(refs), 0) > 120000, 'without the cap, more');
});

test('first break no earlier than: a cold open stays whole', async () => {
  const m = await setup({ commercials: { enabled: true, pauseForBreaks: true, timing: 'everyNMinutes', intervalMinutes: 4, podMin: 1, podMax: 1, firstBreakMinutes: 9, breakEdgeSeconds: 0 } }, pool());
  const breaks = planOf(m, movie()).segments.filter((s) => s.kind === 'break' && s.contentAt > 0);
  assert.ok(breaks.length, 'mid-show breaks');
  assert.ok(breaks[0].contentAt >= 540, `first at ${breaks[0].contentAt} s`);
});

test('station IDs and trivia between programs are in the plan; trivia can be a spot in each break', async () => {
  const trivia = { id: 't1', type: 'trivia', channelAffinity: 'any', weight: 1, text: 'Q?' };
  const m = await setup({
    commercials: { enabled: true, pauseForBreaks: true, timing: 'interval', intervalMinutes: 20, podMin: 1, podMax: 1 },
    stationId: { enabled: true, timing: 'between', textSeconds: 6 },
    trivia: { enabled: true, timing: 'inBreaks', cardSeconds: 7 },
  }, [...pool(), trivia]);
  const plan = planOf(m, movie());
  const start = plan.segments.find((s) => s.kind === 'break' && s.contentAt === 0);
  const id = start.refs.find((r) => r.type === 'channelId');
  assert.ok(id && id.entry.generated && id.entry.kind === 'ident' && id.durMs === 6000, 'a generated ident before the show, in the schedule');
  assert.ok(pods(plan).some((refs) => refs.some((r) => r.type === 'trivia' && r.durMs === 7000)), 'a trivia card inside a break');
  // Clock-tied station IDs don't also run.
  const t = new Date(2026, 11, 1, 1, 15, 2).getTime();
  const brk = m.ib.resolveBreakAt(movie(), t);
  assert.ok(!brk || brk.type !== 'channelId' || brk.planned, 'no clock station ID over the show');
});

test('seasonal pool entries air only in season', async () => {
  const m = await setup();
  const xmas = ad('x', 30, 'commercial', { season: { from: '12-01', to: '12-25' } });
  const nye = ad('n', 30, 'commercial', { season: { from: '12-26', to: '01-02' } });
  const tday = ad('t', 30, 'commercial', { season: { rule: 'thanksgiving', days: 3 } });
  const at = (y, mo, d) => new Date(y, mo - 1, d, 12).getTime();
  assert.equal(m.ib.entryAirsOn(xmas, at(2026, 12, 5)), true);
  assert.equal(m.ib.entryAirsOn(xmas, at(2026, 7, 5)), false);
  assert.equal(m.ib.entryAirsOn(nye, at(2027, 1, 1)), true, 'wraps New Year');
  assert.equal(m.ib.entryAirsOn(tday, at(2026, 11, 29)), true, 'Thanksgiving + 3 days');
  assert.equal(m.ib.entryAirsOn(tday, at(2026, 11, 30)), false);
  assert.equal(m.ib.entryAirsOn(ad('any', 30), at(2026, 7, 5)), true);
  // In a July break on a show that runs over its ads, only the year-round ad is picked.
  const july = await setup({ commercials: { enabled: true, pauseForBreaks: false, timing: 'interval', intervalMinutes: 10, podMin: 1, podMax: 1 } }, [xmas, ad('yr', 30)]);
  const anchor = new Date(2026, 6, 1).getTime();
  const ids = new Set();
  for (let k = 1; k < 20; k += 1) {
    const brk = july.ib.resolveBreakAt(movie({ anchor }), anchor + k * 10 * MIN + 1000);
    if (brk && brk.entry) ids.add(brk.entry.id);
  }
  assert.deepEqual([...ids], ['yr']);
});

// ---------- Filling and the overnight ----------

test('fitted breaks can fill with shorts and music videos first', async () => {
  const fillers = [ad('mv1', 200, 'filler'), ad('mv2', 180, 'filler')];
  const m = await setup({}, [...fillers, ad('a', 30)]);
  m.state.S.config.programFit = { enabled: true, fill: 'fillers', breakPlacement: 'end', bumpers: false, placeholders: true };
  m.state.bumpConfigGeneration();
  const ch = movie({ files: [{ path: '/m/short.mp4', duration: 20 * 60 }] });
  const src = m.schedule.resolveActiveSource(ch, D0 + HOUR);
  assert.ok(src.fit, 'fitted');
  const brk = src.files[0].fit.segments.find((s) => s.kind === 'break');
  const startOfBreak = src.anchor + brk.airStart * 1000;
  const first = m.ib.resolveBreakAt(ch, startOfBreak + 1000);
  assert.equal(first && first.type, 'filler', 'a filler opens the break');
  const types = new Set();
  for (let t = startOfBreak + 1000; t < src.anchor + brk.airEnd * 1000; t += 10000) {
    const b = m.ib.resolveBreakAt(ch, t);
    if (b) types.add(b.type);
  }
  assert.ok(types.has('filler'), [...types].join(','));
});

test('overnight a channel can carry another one, or show a test pattern', async () => {
  const other = { number: 9, name: 'OTHER', anchor: D0, adsEnabled: false, blocks: [], files: [{ path: '/x/news.mp4', duration: 1800 }] };
  const ch = channel({ broadcastHours: { enabled: true, startHour: 6, endHour: 0, offAir: 'simulcast', offAirChannel: 9 } });
  const m = await setup({ channels: [other, ch] });
  assert.equal(m.schedule.isWithinBroadcastHours(ch, D0 + 2 * HOUR), true, 'carrying keeps it on the air');
  assert.equal(playing(m, ch, D0 + 2 * HOUR), 'news', 'at 2 AM it airs CH 9');
  assert.equal(playing(m, ch, D0 + 10 * HOUR), playing(m, channel(), D0 + 10 * HOUR), 'by day its own');
  assert.equal(m.schedule.nextSourceBoundary(ch, D0 + 3 * HOUR), D0 + 6 * HOUR, 'it switches back at sign-on');
  const pattern = channel({ broadcastHours: { enabled: true, startHour: 6, endHour: 0, offAir: 'testPattern' } });
  assert.equal(m.schedule.isWithinBroadcastHours(pattern, D0 + 2 * HOUR), false, 'a test pattern night is still off the air');
});

test('NEW EPISODE again after the season starts', async () => {
  const m = await setup();
  const pos = (loopCount, offset, total) => ({ loopCount, offset, total });
  const sept = new Date(2026, 8, 3, 20, 0, 0).getTime();
  // A one-week loop: its previous airing was 7 days ago, before Sept 1.
  assert.equal(m.schedule.episodeStatusAt(pos(5, 60, 7 * 86400), sept, '09-01'), 'NEW EPISODE');
  assert.equal(m.schedule.episodeStatusAt(pos(5, 60, 7 * 86400), sept + 7 * DAY, '09-01'), 'REPEAT', 'a week later it repeats');
  assert.equal(m.schedule.episodeStatusAt(pos(5, 60, 7 * 86400), sept, 'off'), 'REPEAT', 'no season: only the first pass is new');
  assert.equal(m.schedule.episodeStatusAt(pos(0, 60, 7 * 86400), sept, 'off'), 'NEW EPISODE');
});

test('the old SHUFFLE ORDER switch becomes Play order "Shuffled"', async () => {
  const { migrateShuffleSwitch: normalizeChannel } = await load('core/play-order.js');
  const on = normalizeChannel({ number: 1, name: 'A', files: [], folders: [], shuffle: true });
  assert.equal(on.playOrder, 'shuffle');
  assert.ok(!('shuffle' in on));
  const off = normalizeChannel({ number: 2, name: 'B', files: [], folders: [], shuffle: false });
  assert.equal(off.playOrder, undefined);
  assert.ok(!('shuffle' in off));
  const own = normalizeChannel({ number: 3, name: 'C', files: [], folders: [], shuffle: true, playOrder: 'rotation' });
  assert.equal(own.playOrder, 'rotation', 'a channel that already has a play order keeps it');
});

test('renumbering a channel carries the blocks and overnight hours that carry it', async () => {
  const { remapChannelRefs } = await load('core/commands.js');
  const config = { channels: [
    { number: 5, blocks: [{ id: 'b', simulcast: 9 }, { id: 'c' }], broadcastHours: { enabled: true, offAir: 'simulcast', offAirChannel: 9 } },
    { number: 9, blocks: [] },
  ] };
  remapChannelRefs(config, new Map([[9, 12]]));
  assert.equal(config.channels[0].blocks[0].simulcast, 12);
  assert.equal(config.channels[0].blocks[1].simulcast, undefined);
  assert.equal(config.channels[0].broadcastHours.offAirChannel, 12);
});
