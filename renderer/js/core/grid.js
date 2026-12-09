// The grid (docs/design/20 C2, C4): a channel's booked slots and which episode each airing shows.
//
//   ch.grid = { slots: [ { id, days: [1,2,3,4,5], start: '16:00', length: 30, label?, files: [...],
//                          format?, perAiring?, rotation: { order, from: 'YYYY-MM-DD', share?, skip? } } ] }
//
// A slot airs on its days from its start for its length (minutes; it may run past midnight). Hours no
// slot covers fall back to the channel's blocks and loop exactly as before, and a channel with no grid
// behaves exactly as it did. Where two slots overlap, the one that starts later wins (it cuts in).
//
// A slot whose rotation order is 'sequence' plays its whole list in order every airing, as the files are
// (no fitting, no ad breaks): a run of chosen clips at a time of day on chosen days.
//
// Rotation is counted, never stored: the nth airing of a slot since its rotation's `from` date shows the
// nth group of `perAiring` episodes, in the rotation's order. Slots that share a rotation (`share`, the
// same key on each) count together in airing order, so a series stripped at 4 p.m. and repeated Sunday
// night moves on through one list. An episode's first time round is NEW (`gridNew` on the airing copy).
//
// Exceptions (docs/design/20 C9, phase 6) replace the grid on one date: `ch.grid.exceptions[]` =
//   { id, kind: 'special' | 'preempt' | 'marathon', date: 'YYYY-MM-DD', start: 'HH:MM', length, label?,
//     files? (a special's programs, a marathon's series), fromEpisode? (marathon), format?, overrun? }
// An exception wins over every slot it covers. A preemption with no files lets the blocks and the loop air
// underneath. A slot airing whose start an exception covers is preempted: its episode slips to the slot's
// next airing (every later one moves on one), unless the slot's rotation says `onPreempt: 'lose'`. An
// exception's `overrun` (minutes) is a rolling delay: it runs that much longer, and every slot later that
// broadcast day (until 6 a.m.) starts that much later. A special's overrun counts in quarter hours, a
// marathon's in whole episodes (overrunMinutes).
//
// The slot's source is block-shaped (core/schedule.js finishSource finishes it): its files are the
// airing's episodes, its anchor the slot's start, `single` (no play order), and its `block` a stand-in
// that turns fit to time slots on, so the episodes fill the slot to the second with breaks. Pure: a
// function of (channel, time), memoised per slot and day on S.configGeneration.
import { S } from './state.js';
import { hashString, mulberry32 } from './util.js';
import { folderOf } from './play-order.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const ROTATION_ORDERS = [
  ['inOrder', 'In order'],
  ['seasons', 'Season by season, shuffled within a season'],
  ['shuffle', 'Shuffled, no repeat until all have aired'],
  // A sequence: every airing plays the whole list, in its order, as it is (no fitting, no ad breaks).
  ['sequence', 'The same list every airing, in order'],
];

/**
 * Whether a slot is a sequence: the same files every airing, in order, as they are.
 * @param {?object} slot The slot.
 * @returns {boolean} True when it is.
 */
export function isSequence(slot) {
  return !!(slot && slot.rotation && slot.rotation.order === 'sequence');
}

/**
 * A sequence's running time in minutes (exact, so the slot ends when the last file does).
 * @param {Array<object>} files Its files.
 * @returns {number} Minutes.
 */
export function sequenceMinutes(files) {
  const s = (files || []).reduce((sum, f) => sum + (Number(f && f.duration) > 0 ? Number(f.duration) : 0), 0);
  // Rounded down, so the slot never outlasts its last file (a rounded-up length would replay a few ms of the first).
  return Math.floor((s / 60) * 1000) / 1000;
}

/**
 * Minutes after midnight from 'HH:MM'.
 * @param {string} text The time.
 * @returns {?number} The minutes, or null.
 */
export function minutesOf(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * A channel's usable slots: a start, a length, at least one file.
 * @param {?object} ch The channel.
 * @returns {Array<object>} The slots.
 */
export function slotsOf(ch) {
  const list = ch && ch.grid && Array.isArray(ch.grid.slots) ? ch.grid.slots : [];
  return list.filter((s) => s && s.id && minutesOf(s.start) != null && Number(s.length) > 0 && Array.isArray(s.files) && s.files.length);
}

/**
 * Whether a channel has a grid with any usable slot.
 * @param {?object} ch The channel.
 * @returns {boolean} True when it does.
 */
export function hasGrid(ch) {
  return slotsOf(ch).length > 0 || exceptionsOf(ch).length > 0;
}

/**
 * Local midnight of the day an instant is in.
 * @param {number} ms The instant.
 * @returns {number} Local midnight.
 */
function midnightOf(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Local midnight `n` days from a local midnight (DST-safe).
 * @param {number} dayMs A local midnight.
 * @param {number} n Days.
 * @returns {number} That day's local midnight.
 */
function addDays(dayMs, n) {
  const d = new Date(dayMs);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/**
 * A slot's window on a day, when it airs that day.
 * @param {object} slot The slot.
 * @param {number} dayMs Local midnight of the day it starts.
 * @returns {?{startMs: number, endMs: number}} The window, or null when it doesn't air that day.
 */
export function slotWindowOn(slot, dayMs) {
  const days = Array.isArray(slot.days) && slot.days.length ? slot.days : [0, 1, 2, 3, 4, 5, 6];
  if (!days.includes(new Date(dayMs).getDay())) return null;
  const start = new Date(dayMs);
  const min = minutesOf(slot.start);
  start.setHours(Math.floor(min / 60), min % 60, 0, 0);
  return { startMs: start.getTime(), endMs: start.getTime() + Number(slot.length) * 60000 };
}

// The broadcast day starts here (the board's rows and the rolling delay of an overrun end at it).
const BROADCAST_DAY_START_MIN = 6 * 60;
export const EXCEPTION_KINDS = [
  ['special', 'Special'],
  ['preempt', 'Preempted (what is underneath airs)'],
  ['marathon', 'Marathon'],
  ['stunt', 'Stunt night (several programs, one after another)'],
];

/**
 * A stunt night's parts that can air: each a label, its files and a length in minutes.
 * @param {object} ex The exception.
 * @returns {Array<object>} The parts.
 */
export function stuntParts(ex) {
  return ex && ex.kind === 'stunt' && Array.isArray(ex.parts)
    ? ex.parts.filter((p) => p && Array.isArray(p.files) && p.files.length && Number(p.length) > 0) : [];
}

/**
 * How long a live exception's programs really run, in seconds (a sports feed runs as long as it runs).
 * @param {object} ex The exception.
 * @returns {number} Seconds, or 0 when it isn't live or has nothing to air.
 */
export function liveSeconds(ex) {
  if (!ex || !ex.live || !Array.isArray(ex.files)) return 0;
  return ex.files.reduce((sum, f) => sum + lengthS(f), 0);
}

/**
 * Local midnight of a 'YYYY-MM-DD' date, or null.
 * @param {string} text The date.
 * @returns {?number} Local midnight.
 */
function dayOfDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
}

/**
 * A channel's usable exceptions: an id, a date, a start, a length; a special or a marathon has files.
 * @param {?object} ch The channel.
 * @returns {Array<object>} The exceptions.
 */
export function exceptionsOf(ch) {
  const list = ch && ch.grid && Array.isArray(ch.grid.exceptions) ? ch.grid.exceptions : [];
  return list.filter((e) => e && e.id && dayOfDate(e.date) != null && minutesOf(e.start) != null && Number(e.length) > 0
    && (e.kind === 'preempt' || (e.kind === 'stunt' ? stuntParts(e).length > 0 : Array.isArray(e.files) && e.files.length)));
}

// ---------- Holiday takeovers (docs/design/20 C9, doc 19 §3) ----------

// Whether a dateRange trigger covers a local day (core/schedule.js hands it in: it imports this file).
let dateRangeCoversDay = () => false;

/**
 * Lets core/schedule.js hand in its date-range test (it can't be imported from here).
 * @param {Function} fn (trigger, dayMs) => boolean.
 */
export function setDateRangeProvider(fn) {
  dateRangeCoversDay = fn;
}

/**
 * The channel's takeover blocks: date-range blocks marked `takeover` that have something to air.
 * @param {?object} ch The channel.
 * @returns {Array<object>} The blocks.
 */
export function takeoverBlocks(ch) {
  return ((ch && ch.blocks) || []).filter((b) => b && b.takeover && b.trigger && b.trigger.type === 'dateRange'
    && ((Array.isArray(b.files) && b.files.length) || b.simulcast != null));
}

let takeoverMemo = new Map();
let takeoverGen = -1;
let takeoverConfig = null;

/**
 * The exceptions a channel's holiday takeovers make in one year: one per day each takeover block covers,
 * over its hours (all day when it has none), as a preemption with nothing of its own, so the takeover block
 * airs underneath and the slots it covers slip. Generated, never stored (`generated: true`).
 * @param {?object} ch The channel.
 * @param {number} year The year.
 * @returns {Array<object>} The exceptions.
 */
export function takeoverExceptionsIn(ch, year) {
  const blocks = takeoverBlocks(ch);
  if (!blocks.length) return [];
  if (takeoverGen !== S.configGeneration || takeoverConfig !== S.config) {
    takeoverMemo = new Map();
    takeoverGen = S.configGeneration;
    takeoverConfig = S.config;
  }
  const key = `${ch.number}:${year}:${JSON.stringify(blocks.map((b) => [b.id, b.trigger]))}`;
  const hit = takeoverMemo.get(key);
  if (hit) return hit;
  const out = [];
  const pad = (n) => String(n).padStart(2, '0');
  blocks.forEach((b) => {
    const t = b.trigger;
    const hours = t.startHour != null && t.endHour != null;
    const startH = hours ? Number(t.startHour) : 0;
    const lengthH = hours ? ((Number(t.endHour) - startH + 24) % 24) || 24 : 24;
    for (let day = new Date(year, 0, 1).getTime(); new Date(day).getFullYear() === year; day = addDays(day, 1)) {
      if (!dateRangeCoversDay(t, day)) continue;
      const d = new Date(day);
      const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      out.push({ id: `takeover-${b.id}-${date}`, kind: 'preempt', date, start: `${pad(startH)}:00`, length: lengthH * 60, label: b.name || 'Holiday takeover', takeover: b.id, generated: true });
    }
  });
  if (takeoverMemo.size > 200) takeoverMemo.clear();
  takeoverMemo.set(key, out);
  return out;
}

/**
 * The exceptions that can touch a day: the channel's own, and its takeovers' around that day.
 * @param {?object} ch The channel.
 * @param {number} ms An instant on the day.
 * @returns {Array<object>} The exceptions.
 */
export function exceptionsNear(ch, ms) {
  const own = exceptionsOf(ch);
  if (!takeoverBlocks(ch).length) return own;
  const years = new Set([new Date(ms - DAY_MS).getFullYear(), new Date(ms + DAY_MS).getFullYear()]);
  const lo = ms - 2 * DAY_MS;
  const hi = ms + 2 * DAY_MS;
  const generated = [...years].flatMap((y) => takeoverExceptionsIn(ch, y)).filter((ex) => { const d = dayOfDate(ex.date); return d >= lo && d <= hi; });
  return generated.length ? own.concat(generated) : own;
}

/**
 * When an exception airs: its scheduled end (start + length) and its real end (plus any overrun).
 * @param {object} ex The exception.
 * @returns {{startMs: number, endMs: number, scheduledEndMs: number, dayMs: number}} The window.
 */
export function exceptionWindow(ex) {
  const dayMs = dayOfDate(ex.date);
  const start = new Date(dayMs);
  const min = minutesOf(ex.start);
  start.setHours(Math.floor(min / 60), min % 60, 0, 0);
  const scheduledEndMs = start.getTime() + Number(ex.length) * 60000;
  // A live one ends when its programs do, early or late: an early end gives the rest of its time back.
  const live = liveSeconds(ex);
  if (live > 0) return { startMs: start.getTime(), scheduledEndMs, endMs: start.getTime() + Math.round(live * 1000), dayMs };
  return { startMs: start.getTime(), scheduledEndMs, endMs: scheduledEndMs + overrunMinutes(ex) * 60000, dayMs };
}

/**
 * How long an exception runs over, in minutes: as given for a special (it stretches to fit), rounded up
 * to whole episodes for a marathon (an episode can't be cut to fill the odd minutes).
 * @param {object} ex The exception.
 * @returns {number} Minutes.
 */
export function overrunMinutes(ex) {
  const live = liveSeconds(ex);
  if (live > 0) return Math.max(0, Math.ceil(live / 60 - Number(ex.length)));
  const raw = Math.max(0, Math.round(Number(ex.overrun) || 0));
  if (!raw) return 0;
  if (ex.kind === 'marathon') {
    const lengths = (ex.files || []).map(lengthS).filter((n) => n >= 600).sort((a, b) => a - b);
    const per = lengths.length ? slotMinutesFor(lengths[Math.floor(lengths.length / 2)]) : 15;
    return Math.ceil(raw / per) * per;
  }
  return Math.ceil(raw / 15) * 15;
}

/**
 * The broadcast day an instant belongs to: from 6 a.m. to 6 a.m. (late Sunday night is Sunday's).
 * @param {number} ms The instant.
 * @returns {{fromMs: number, toMs: number}} The broadcast day.
 */
function broadcastDayOf(ms) {
  let day = midnightOf(ms);
  const d = new Date(ms);
  if (d.getHours() * 60 + d.getMinutes() < BROADCAST_DAY_START_MIN) day = addDays(day, -1);
  const from = new Date(day); from.setHours(BROADCAST_DAY_START_MIN / 60, 0, 0, 0);
  const to = new Date(addDays(day, 1)); to.setHours(BROADCAST_DAY_START_MIN / 60, 0, 0, 0);
  return { fromMs: from.getTime(), toMs: to.getTime() };
}

/**
 * How late a slot starting at `startMs` runs because of overruns earlier the same broadcast day.
 * @param {?object} ch The channel.
 * @param {number} startMs The slot's scheduled start.
 * @returns {number} The delay in ms.
 */
export function overrunDelayMs(ch, startMs) {
  let delay = 0;
  const bday = broadcastDayOf(startMs);
  exceptionsOf(ch).forEach((ex) => {
    // Exact for a live one (a game that runs 17 minutes long pushes the night 17 minutes).
    const w = exceptionWindow(ex);
    const over = w.endMs - w.scheduledEndMs;
    if (over <= 0) return;
    if (w.scheduledEndMs <= startMs && w.startMs >= bday.fromMs && w.startMs < bday.toMs) delay += over;
  });
  return delay;
}

/**
 * A slot's window on a day as it really airs: moved later by any overrun before it that broadcast day.
 * @param {?object} ch The channel.
 * @param {object} slot The slot.
 * @param {number} dayMs Local midnight of the day it starts.
 * @returns {?{startMs: number, endMs: number}} The window, or null when it doesn't air that day.
 */
export function airingWindow(ch, slot, dayMs) {
  const w = slotWindowOn(slot, dayMs);
  if (!w) return null;
  const delay = overrunDelayMs(ch, w.startMs);
  return delay ? { startMs: w.startMs + delay, endMs: w.endMs + delay } : w;
}

/**
 * The exception that takes a slot's airing that day, if one covers its start: the airing is preempted.
 * @param {?object} ch The channel.
 * @param {object} slot The slot.
 * @param {number} dayMs Local midnight of the day the airing starts.
 * @returns {?object} The exception, or null.
 */
export function preemptionOf(ch, slot, dayMs) {
  const w = airingWindow(ch, slot, dayMs);
  if (!w) return null;
  return exceptionsNear(ch, w.startMs).find((ex) => { const e = exceptionWindow(ex); return w.startMs >= e.startMs && w.startMs < e.endMs; }) || null;
}

/**
 * The exception on the air at an instant (the later start wins where two overlap).
 * @param {?object} ch The channel.
 * @param {number} atMs The instant.
 * @returns {?{exception: object, startMs: number, endMs: number}} It, or null.
 */
export function exceptionAt(ch, atMs) {
  let best = null;
  exceptionsNear(ch, atMs).forEach((ex) => {
    const w = exceptionWindow(ex);
    if (atMs >= w.startMs && atMs < w.endMs && (!best || w.startMs > best.startMs)) best = { exception: ex, startMs: w.startMs, endMs: w.endMs };
  });
  return best;
}

/**
 * How many airings of a slot an exception preempted on days in [fromDay, toDay).
 * @param {?object} ch The channel.
 * @param {object} slot The slot.
 * @param {number} fromDay Local midnight (inclusive).
 * @param {number} toDay Local midnight (exclusive).
 * @returns {number} The count.
 */
function preemptedBetween(ch, slot, fromDay, toDay) {
  const days = new Set();
  // The takeovers of every year in the span count too.
  const generated = [];
  if (takeoverBlocks(ch).length && toDay > fromDay) {
    for (let y = new Date(fromDay).getFullYear(); y <= new Date(toDay).getFullYear(); y += 1) generated.push(...takeoverExceptionsIn(ch, y));
  }
  exceptionsOf(ch).concat(generated).forEach((ex) => {
    const exDay = dayOfDate(ex.date);
    for (const d of [addDays(exDay, -1), exDay, addDays(exDay, 1)]) {
      if (d >= fromDay && d < toDay && !days.has(d) && preemptionOf(ch, slot, d)) days.add(d);
    }
  });
  return days.size;
}

/**
 * The slot airing at an instant, with its window and the day it started on.
 * @param {?object} ch The channel.
 * @param {number} atMs The instant.
 * @returns {?{slot: object, startMs: number, endMs: number, dayMs: number}} The airing, or null.
 */
export function slotAt(ch, atMs) {
  const slots = slotsOf(ch);
  if (!slots.length || !Number.isFinite(atMs)) return null;
  const today = midnightOf(atMs);
  let best = null;
  for (const dayMs of [addDays(today, -1), today]) {
    for (const slot of slots) {
      const w = airingWindow(ch, slot, dayMs);
      if (w && atMs >= w.startMs && atMs < w.endMs && (!best || w.startMs > best.startMs)) best = { slot, ...w, dayMs };
    }
  }
  return best;
}

/**
 * The next instant after `fromMs` when a slot starts or ends (for the source boundary scan, which looks
 * only on the hour otherwise).
 * @param {?object} ch The channel.
 * @param {number} fromMs The instant.
 * @returns {number} The next edge, or Infinity with no slots.
 */
export function nextGridEdge(ch, fromMs) {
  const slots = slotsOf(ch);
  const exceptions = exceptionsOf(ch);
  if (!slots.length && !exceptions.length && !takeoverBlocks(ch).length) return Infinity;
  const today = midnightOf(fromMs);
  let best = Infinity;
  const consider = (w) => {
    if (!w) return;
    if (w.startMs > fromMs && w.startMs < best) best = w.startMs;
    if (w.endMs > fromMs && w.endMs < best) best = w.endMs;
  };
  for (let k = -1; k <= 8; k += 1) {
    const dayMs = addDays(today, k);
    for (const slot of slots) consider(airingWindow(ch, slot, dayMs));
  }
  exceptions.forEach((ex) => {
    const w = exceptionWindow(ex);
    consider(w);
    if (ex.kind === 'stunt') stuntWindows(ex, w.startMs, w.endMs).forEach(consider);
  });
  for (let k = -1; k <= 8; k += 1) {
    exceptionsNear(ch, addDays(today, k)).forEach((ex) => { if (ex.generated) consider(exceptionWindow(ex)); });
  }
  return best;
}

/**
 * Days from `fromDay` (inclusive) to `toDay` (exclusive) that fall on one of `days` (all days when empty).
 * @param {number} fromDay Local midnight.
 * @param {number} toDay Local midnight.
 * @param {?Array<number>} days Weekdays, 0 = Sunday.
 * @returns {number} The count (negative when toDay is before fromDay).
 */
export function countDays(fromDay, toDay, days) {
  const num = (ms) => { const d = new Date(ms); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS); };
  const total = num(toDay) - num(fromDay);
  if (!days || !days.length || days.length >= 7) return total;
  if (total < 0) return -countDays(toDay, fromDay, days);
  const weeks = Math.floor(total / 7);
  let count = weeks * days.length;
  const startDay = new Date(fromDay).getDay();
  for (let i = 0; i < total % 7; i += 1) if (days.includes((startDay + weeks * 7 + i) % 7)) count += 1;
  return count;
}

/**
 * Local midnight of a slot's rotation start ('YYYY-MM-DD'; none: 2000-01-01, so it still turns).
 * @param {object} slot The slot.
 * @returns {number} Local midnight.
 */
function rotationStartDay(slot) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(slot.rotation && slot.rotation.from || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : new Date(2000, 0, 1).getTime();
}

/**
 * A file's length in seconds (0 when unknown).
 * @param {object} f A playlist entry.
 * @returns {number} Seconds.
 */
const lengthS = (f) => (Number(f && f.duration) > 0 ? Number(f.duration) : 0);

/**
 * The episodes that play in one airing of a slot: its own `perAiring`, else as many as its length holds
 * once each is fitted to the half hour (a 60-minute slot of 22-minute episodes airs two). Files under 10
 * minutes (shorts, videos) fill the slot back to back.
 * @param {object} slot The slot.
 * @returns {number} Episodes per airing.
 */
export function episodesPerAiring(slot) {
  if (isSequence(slot)) return Math.max(1, rotationList(slot).length);
  if (Number(slot.perAiring) > 0) return Math.round(Number(slot.perAiring));
  const lengths = slot.files.map(lengthS).filter((n) => n > 0).sort((a, b) => a - b);
  if (!lengths.length) return 1;
  const median = lengths[Math.floor(lengths.length / 2)];
  if (median < 600) return Math.ceil((Number(slot.length) * 60) / median) + 1;
  return Math.max(1, Math.round(Number(slot.length) / slotMinutesFor(median)));
}

/**
 * The grid time one episode of this length takes once fitted: whole half hours.
 * @param {number} seconds The episode's length.
 * @returns {number} Minutes.
 */
function slotMinutesFor(seconds) {
  return Math.ceil(seconds / 60 / 0.85 / 30) * 30;
}

/**
 * The season and episode a file says it is (its series fields, else S01E02 in its title or path).
 * @param {object} f A playlist entry.
 * @returns {{season: number, episode: number}} Numbers (large when unknown, so they sort last).
 */
function seasonOf(f) {
  if (f.series && f.series.season != null) return { season: Number(f.series.season), episode: Number(f.series.episode) || 0 };
  const m = /s(\d{1,4})[ ._-]?e(\d{1,3})/i.exec(`${f.title || ''} ${f.path || ''}`);
  return m ? { season: Number(m[1]), episode: Number(m[2]) } : { season: 9999, episode: 0 };
}

/**
 * A seeded shuffle of 0..n-1.
 * @param {number} n The count.
 * @param {string} seed The seed.
 * @returns {Array<number>} The order.
 */
function shuffledIndexes(n, seed) {
  const out = Array.from({ length: n }, (_, i) => i);
  const rand = mulberry32(hashString(seed));
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * The slot's episode list after its rotation's skip list, in its base order (season order for 'seasons').
 * @param {object} slot The slot.
 * @returns {Array<object>} The files.
 */
function rotationList(slot) {
  const skip = new Set(Array.isArray(slot.rotation && slot.rotation.skip) ? slot.rotation.skip : []);
  const files = slot.files.filter((f) => !skip.has(f.path));
  const list = files.length ? files : slot.files;
  if ((slot.rotation && slot.rotation.order) !== 'seasons') return list;
  return list.map((f, i) => ({ f, i, s: seasonOf(f) })).sort((a, b) => a.s.season - b.s.season || a.s.episode - b.s.episode || a.i - b.i).map((x) => x.f);
}

/**
 * The episode a rotation puts at position `k` of its endless sequence (in order, by season with each
 * season shuffled per time round, or shuffled with no repeat until every episode has aired).
 * @param {object} slot The slot (its rotation order and id seed it).
 * @param {Array<object>} list rotationList.
 * @param {number} k The position (0 = the rotation's first episode).
 * @returns {{file: object, cycle: number}} The episode and which time round it is.
 */
export function episodeAt(slot, list, k) {
  const n = list.length;
  const cycle = Math.floor(k / n);
  const at = ((k % n) + n) % n;
  const order = slot.rotation && slot.rotation.order;
  const seed = `${slot.rotation && slot.rotation.share ? `share:${slot.rotation.share}` : `slot:${slot.id}`}:${cycle}`;
  if (order === 'shuffle') return { file: list[shuffledIndexes(n, seed)[at]], cycle };
  if (order === 'seasons') {
    // Each season keeps its place; its episodes are shuffled anew each time round.
    const seasons = [];
    list.forEach((f, i) => { const s = seasonOf(f).season; if (!seasons.length || seasons[seasons.length - 1].s !== s) seasons.push({ s, from: i, items: [] }); seasons[seasons.length - 1].items.push(f); });
    const group = seasons.find((g) => at >= g.from && at < g.from + g.items.length);
    const inSeason = shuffledIndexes(group.items.length, `${seed}:s${group.s}`);
    return { file: group.items[inSeason[at - group.from]], cycle };
  }
  return { file: list[at], cycle };
}

/**
 * How many episodes the rotation has moved through before an airing: this slot's airings since its
 * rotation started, times its episodes per airing, plus, for a shared rotation, the other slots'
 * airings before it (earlier days, or earlier the same day).
 * @param {object} ch The channel.
 * @param {object} slot The slot.
 * @param {number} dayMs Local midnight of the day the airing starts.
 * @returns {number} The position of the airing's first episode.
 */
export function rotationPosition(ch, slot, dayMs) {
  // A sequence starts from its first file every airing.
  if (isSequence(slot)) return 0;
  const share = slot.rotation && slot.rotation.share;
  const group = share ? slotsOf(ch).filter((s) => s.rotation && s.rotation.share === share) : [slot];
  const mine = minutesOf(slot.start);
  let k = 0;
  const hasExceptions = exceptionsOf(ch).length > 0 || takeoverBlocks(ch).length > 0;
  group.forEach((s) => {
    let airings = countDays(rotationStartDay(s), dayMs, s.days);
    const earlierToday = s !== slot && slotWindowOn(s, dayMs) && minutesOf(s.start) < mine && dayMs >= rotationStartDay(s);
    if (earlierToday) airings += 1;
    // A preempted airing didn't happen: its episode slips to the next one (unless the slot loses it).
    if (hasExceptions && !(s.rotation && s.rotation.onPreempt === 'lose') && airings > 0) {
      airings -= preemptedBetween(ch, s, rotationStartDay(s), dayMs);
      if (earlierToday && preemptionOf(ch, s, dayMs)) airings -= 1;
    }
    // Another slot's airings count only once its rotation has started.
    k += (s === slot ? airings : Math.max(0, airings)) * episodesPerAiring(s);
  });
  return k;
}

// Per slot: the day's source (its file copies), so fit's caches see the same array every lookup.
let memo = new WeakMap();
let memoGen = -1;
let memoConfig = null;

/**
 * The stand-in block a slot's source carries: fit on, at the slot's length per episode, with the slot's
 * format; settings read through it as a block's would.
 * @param {object} slot The slot.
 * @param {number} perAiring Episodes per airing.
 * @returns {object} The block.
 */
function slotBlock(slot, perAiring) {
  const min = minutesOf(slot.start);
  const lengths = slot.files.map(lengthS).filter((n) => n > 0).sort((a, b) => a - b);
  const short = lengths.length && lengths[Math.floor(lengths.length / 2)] < 600;
  const perEpisode = Number(slot.length) / perAiring;
  const gridMinutes = perEpisode % 60 === 0 && min % 60 === 0 ? 60 : min % 30 === 0 && perEpisode % 30 === 0 ? 30 : 15;
  return {
    id: `grid:${slot.id}`,
    grid: slot.id,
    label: slot.label || null,
    trigger: { type: 'dayOfWeek', days: slot.days || [], startHour: Math.floor(min / 60), endHour: Math.ceil((min + Number(slot.length)) / 60) % 24 },
    files: slot.files,
    playOrder: 'asListed',
    // Fitted to the slot (a format can shape the breaks), unless the slot is shorts played back to back, or a
    // sequence, which plays its files as they are with no ad breaks.
    // A live feed (a sports special) airs as it is too: its own breaks are in the recording.
    programFit: short || isSequence(slot) || slot.asIs ? { mode: 'off' } : { mode: 'on', gridMinutes, ...(slot.format ? { format: slot.format } : {}) },
    ...(isSequence(slot) || slot.asIs ? { commercials: { enabled: false } } : {}),
  };
}

/**
 * What a slot airs at an instant: the source of the slot airing then, or null when no slot is on.
 * @param {object} ch The channel.
 * @param {number} atMs The instant.
 * @returns {?object} `{ files, anchor, key, block, single, grid }` for finishSource, or null.
 */
export function gridSourceAt(ch, atMs) {
  if (!ch || !ch.grid) return null;
  if (memoGen !== S.configGeneration || memoConfig !== S.config) {
    memo = new WeakMap();
    memoGen = S.configGeneration;
    memoConfig = S.config;
  }
  // An exception wins over every slot it covers; a preemption with nothing of its own airs what's underneath.
  const ex = exceptionAt(ch, atMs);
  if (ex) return ex.exception.kind === 'preempt' && !(Array.isArray(ex.exception.files) && ex.exception.files.length) ? null : exceptionSource(ch, ex, atMs);
  const airing = slotAt(ch, atMs);
  if (!airing) return null;
  // A preempted airing doesn't come back for its last minutes when the exception ends early (a short game):
  // its episode slipped, so what's underneath airs.
  if (preemptionOf(ch, airing.slot, airing.dayMs)) return null;
  let byDay = memo.get(airing.slot);
  if (!byDay) { byDay = new Map(); memo.set(airing.slot, byDay); }
  const hit = byDay.get(airing.dayMs);
  if (hit) return hit;
  const { slot } = airing;
  const perAiring = episodesPerAiring(slot);
  const list = rotationList(slot);
  const first = rotationPosition(ch, slot, airing.dayMs);
  const started = airing.dayMs >= rotationStartDay(slot);
  const files = [];
  for (let i = 0; i < perAiring; i += 1) {
    const { file, cycle } = episodeAt(slot, list, first + i);
    // An airing copy (never written into config): NEW the first time round.
    files.push({ ...file, gridNew: !isSequence(slot) && started && cycle === 0 });
  }
  const source = {
    files, anchor: airing.startMs, key: `grid:${slot.id}:${airing.dayMs}`, block: slotBlock(slot, perAiring), single: true,
    grid: { slotId: slot.id, startMs: airing.startMs, endMs: airing.endMs, position: first },
  };
  if (byDay.size > 400) byDay.clear();
  byDay.set(airing.dayMs, source);
  return source;
}

/**
 * What an exception airs: a special's programs in order, or a marathon's episodes in order from its
 * first, as many as its length (with any overrun) holds, fitted like a slot's.
 * @param {object} ch The channel (for the slots it preempts).
 * @param {{exception: object, startMs: number, endMs: number}} airing exceptionAt's answer.
 * @returns {object} The source, like a slot's (with `grid.exceptionId`, and its block's `exception`).
 */
function exceptionSource(ch, airing, atMs) {
  const ex = airing.exception;
  if (ex.kind === 'stunt') return stuntPartSource(ch, airing, atMs);
  const hit = memo.get(ex);
  if (hit) return hit;
  const minutes = (airing.endMs - airing.startMs) / 60000;
  const asSlot = { id: `x-${ex.id}`, days: [new Date(airing.startMs).getDay()], start: ex.start, length: minutes, label: ex.label || null, files: ex.files, format: ex.format, asIs: !!ex.live };
  let files;
  if (ex.kind === 'marathon') {
    const lengths = ex.files.map(lengthS).filter((n) => n > 0).sort((a, b) => a - b);
    const median = lengths.length ? lengths[Math.floor(lengths.length / 2)] : 0;
    const per = Number(ex.perAiring) > 0 ? Math.round(Number(ex.perAiring))
      : median >= 600 ? Math.max(1, Math.floor(minutes / slotMinutesFor(median))) : episodesPerAiring(asSlot);
    const from = Math.max(0, Math.round(Number(ex.fromEpisode) || 0));
    files = Array.from({ length: per }, (_, i) => ex.files[(from + i) % ex.files.length]);
  } else {
    files = ex.files.slice();
  }
  const preempts = preemptedBy(ch, ex, airing.startMs);
  const block = { ...slotBlock({ ...asSlot, files }, files.length), exception: { id: ex.id, kind: ex.kind, preempts, ...(ex.live ? { live: true } : {}) } };
  const source = {
    files: files.map((f) => ({ ...f })), anchor: airing.startMs, key: `grid:x:${ex.id}`, block, single: true,
    grid: { exceptionId: ex.id, kind: ex.kind, startMs: airing.startMs, endMs: airing.endMs },
  };
  memo.set(ex, source);
  return source;
}

/**
 * What an exception takes the place of, for the listing ("Preempted: …"): the slots whose airing it covers.
 * @param {object} ch The channel.
 * @param {object} ex The exception.
 * @param {number} startMs Its start.
 * @returns {Array<string>} The slots' names.
 */
function preemptedBy(ch, ex, startMs) {
  const preempts = [];
  const day = midnightOf(startMs);
  slotsOf(ch).forEach((slot) => {
    for (const d of [addDays(day, -1), day]) {
      const taken = preemptionOf(ch, slot, d);
      if (taken && taken.id === ex.id && !preempts.includes(slot.label || slot.id)) preempts.push(slot.label || slot.id);
    }
  });
  return preempts;
}

/**
 * The windows of a stunt night's parts, back to back from its start; the last takes any overrun.
 * @param {object} ex The stunt.
 * @param {number} startMs Its start.
 * @param {number} endMs Its real end.
 * @returns {Array<{part: object, index: number, startMs: number, endMs: number}>} The parts' windows.
 */
export function stuntWindows(ex, startMs, endMs) {
  let cursor = startMs;
  const parts = stuntParts(ex);
  return parts.map((part, index) => {
    const from = cursor;
    cursor += Number(part.length) * 60000;
    return { part, index, startMs: from, endMs: index === parts.length - 1 ? Math.max(cursor, endMs) : cursor };
  });
}

/**
 * What a stunt night airs at an instant: the part on then, fitted to its own length like a slot.
 * @param {object} ch The channel.
 * @param {{exception: object, startMs: number, endMs: number}} airing exceptionAt's answer.
 * @param {number} atMs The instant.
 * @returns {?object} The source, or null past its parts.
 */
function stuntPartSource(ch, airing, atMs) {
  const ex = airing.exception;
  const w = stuntWindows(ex, airing.startMs, airing.endMs).find((x) => atMs >= x.startMs && atMs < x.endMs);
  if (!w) return null;
  const hit = memo.get(w.part);
  if (hit && hit.anchor === w.startMs) return hit;
  const minutes = (w.endMs - w.startMs) / 60000;
  const d = new Date(w.startMs);
  const start = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const label = w.part.label || ex.label || null;
  const asSlot = { id: `x-${ex.id}-${w.index}`, days: [d.getDay()], start, length: minutes, label, files: w.part.files, format: ex.format };
  const files = w.part.files.slice();
  const block = { ...slotBlock(asSlot, files.length), exception: { id: ex.id, kind: 'stunt', stunt: ex.label || null, part: w.index, preempts: preemptedBy(ch, ex, airing.startMs) } };
  const source = {
    files: files.map((f) => ({ ...f })), anchor: w.startMs, key: `grid:x:${ex.id}:${w.index}`, block, single: true,
    grid: { exceptionId: ex.id, kind: 'stunt', part: w.index, startMs: w.startMs, endMs: w.endMs },
  };
  memo.set(w.part, source);
  return source;
}

/**
 * The next airings of a slot (its rotation preview): each one's start and its episodes.
 * @param {object} ch The channel.
 * @param {object} slot The slot.
 * @param {number} fromMs From when.
 * @param {number} [count=10] How many airings.
 * @returns {Array<{startMs: number, files: Array<object>, preemptedBy?: object}>} The airings; a preempted one has no files.
 */
export function nextAirings(ch, slot, fromMs, count = 10) {
  const out = [];
  const list = rotationList(slot);
  const perAiring = episodesPerAiring(slot);
  let dayMs = midnightOf(fromMs);
  for (let i = 0; i < 400 && out.length < count; i += 1, dayMs = addDays(dayMs, 1)) {
    const w = airingWindow(ch, slot, dayMs);
    if (!w || w.endMs <= fromMs) continue;
    const taken = preemptionOf(ch, slot, dayMs);
    if (taken) { out.push({ startMs: w.startMs, files: [], preemptedBy: { id: taken.id, kind: taken.kind, label: taken.label || null } }); continue; }
    const first = rotationPosition(ch, slot, dayMs);
    const started = dayMs >= rotationStartDay(slot);
    out.push({ startMs: w.startMs, files: Array.from({ length: perAiring }, (_, k) => { const e = episodeAt(slot, list, first + k); return { ...e.file, gridNew: !isSequence(slot) && started && e.cycle === 0 }; }) });
  }
  return out;
}

/**
 * Slots that overlap another on some day (for the GRID's warning): pairs of ids.
 * @param {object} ch The channel.
 * @returns {Array<[string, string]>} The overlapping pairs.
 */
export function overlappingSlots(ch) {
  const slots = slotsOf(ch);
  const out = [];
  const week = midnightOf(new Date(2026, 0, 4).getTime()); // a Sunday
  for (let a = 0; a < slots.length; a += 1) {
    for (let b = a + 1; b < slots.length; b += 1) {
      let hit = false;
      for (let d = 0; d < 8 && !hit; d += 1) {
        const wa = slotWindowOn(slots[a], addDays(week, d));
        for (const e of [d - 1, d]) {
          const wb = e >= 0 ? slotWindowOn(slots[b], addDays(week, e)) : null;
          if (wa && wb && wa.startMs < wb.endMs && wb.startMs < wa.endMs) hit = true;
        }
      }
      if (hit) out.push([slots[a].id, slots[b].id]);
    }
  }
  return out;
}

// ---------- What can be booked (the GRID editor and the MCP server's book_grid_slot) ----------

/**
 * What a channel can book into a slot: each folder of its own files and of its blocks' files.
 * @param {object} ch The channel.
 * @returns {Array<{key: string, label: string, files: Array<object>}>} The programs.
 */
export function programsFor(ch) {
  const groups = new Map();
  const add = (files, where) => (files || []).forEach((f) => {
    if (!f || !f.path || !(Number(f.duration) > 0)) return;
    const folder = folderOf(f) || '(no folder)';
    const key = `${where}|${folder}`;
    if (!groups.has(key)) groups.set(key, { key, label: `${folderName(folder)}${where === 'channel' ? '' : ` (${where})`}`, files: [] });
    if (!groups.get(key).files.some((x) => x.path === f.path)) groups.get(key).files.push(f);
  });
  add(ch.files, 'channel');
  (ch.blocks || []).forEach((b) => add(b.files, b.label || b.id));
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * A folder's name for a program: a season folder ("S02", "Season 2") is named with its show's folder.
 * @param {string} folder The folder path.
 * @returns {string} The name.
 */
export function folderName(folder) {
  const parts = String(folder).split(/[\\/]/).filter(Boolean);
  const last = parts[parts.length - 1] || folder;
  const parent = parts[parts.length - 2];
  const tidy = (t) => String(t).replace(/[._]+/g, ' ').trim();
  return /^(s\d{1,4}|season[ ._-]?\d{1,4}|specials?)$/i.test(last) && parent ? `${tidy(parent)} ${tidy(last)}` : tidy(last);
}

/**
 * A playlist entry as a slot keeps it: path, length and what describes it, nothing airing-only.
 * @param {object} f The entry.
 * @returns {object} The copy.
 */
export function slotFile(f) {
  const { fit, gridNew, ...rest } = f;
  void fit; void gridNew;
  return JSON.parse(JSON.stringify(rest));
}

// ---------- What's booked next (promos from the grid, docs/design/20 C7) ----------

/**
 * The next booked airing after an instant: a slot's next airing (not preempted) or an exception with
 * something of its own, whichever starts first, within a horizon.
 * @param {?object} ch The channel.
 * @param {number} fromMs After when.
 * @param {number} [withinMs=24h] How far ahead to look.
 * @returns {?{startMs: number, label: ?string, kind: string, files: Array<object>, isNew: boolean, id: string}} It, or null.
 */
export function nextBookedAiring(ch, fromMs, withinMs = DAY_MS) {
  let best = null;
  const consider = (cand) => { if (cand.startMs > fromMs && cand.startMs <= fromMs + withinMs && (!best || cand.startMs < best.startMs)) best = cand; };
  slotsOf(ch).forEach((slot) => {
    const next = nextAirings(ch, slot, fromMs, 3).find((a) => !a.preemptedBy && a.startMs > fromMs);
    if (next) consider({ startMs: next.startMs, label: slot.label || null, kind: 'slot', files: next.files, isNew: next.files.some((f) => f.gridNew), id: slot.id });
  });
  exceptionsOf(ch).forEach((ex) => {
    if (!(Array.isArray(ex.files) && ex.files.length)) return;
    const w = exceptionWindow(ex);
    consider({ startMs: w.startMs, label: ex.label || null, kind: ex.kind, files: ex.files, isNew: ex.kind === 'special', id: ex.id });
  });
  return best;
}

/**
 * How a promo says when something airs, from the moment it airs: TONIGHT AT 9, TOMORROW AT 8, or the
 * weekday (the broadcast day: up to 6 a.m. still counts as tonight).
 * @param {number} startMs When it airs.
 * @param {number} nowMs When the promo airs.
 * @param {Function} clock Formats a Date as a clock time.
 * @returns {string} The words.
 */
export function promoWhen(startMs, nowMs, clock) {
  const bday = (ms) => midnightOf(ms - BROADCAST_DAY_START_MIN * 60000);
  const days = Math.round((bday(startMs) - bday(nowMs)) / DAY_MS);
  const hour = clock(new Date(startMs));
  if (days <= 0) return new Date(startMs).getHours() >= 17 || new Date(startMs).getHours() < 6 ? `TONIGHT AT ${hour}` : `TODAY AT ${hour}`;
  if (days === 1) return `TOMORROW AT ${hour}`;
  return `${new Date(startMs).toLocaleDateString(undefined, { weekday: 'long' }).toUpperCase()} AT ${hour}`;
}
