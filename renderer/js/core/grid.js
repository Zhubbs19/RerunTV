// The grid (docs/design/20 C2, C4): a channel's booked slots and which episode each airing shows.
//
//   ch.grid = { slots: [ { id, days: [1,2,3,4,5], start: '16:00', length: 30, label?, files: [...],
//                          format?, perAiring?, rotation: { order, from: 'YYYY-MM-DD', share?, skip? } } ] }
//
// A slot airs on its days from its start for its length (minutes; it may run past midnight). Hours no
// slot covers fall back to the channel's blocks and loop exactly as before, and a channel with no grid
// behaves exactly as it did. Where two slots overlap, the one that starts later wins (it cuts in).
//
// Rotation is counted, never stored: the nth airing of a slot since its rotation's `from` date shows the
// nth group of `perAiring` episodes, in the rotation's order. Slots that share a rotation (`share`, the
// same key on each) count together in airing order, so a series stripped at 4 p.m. and repeated Sunday
// night moves on through one list. An episode's first time round is NEW (`gridNew` on the airing copy).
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
];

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
  return slotsOf(ch).length > 0;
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
      const w = slotWindowOn(slot, dayMs);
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
  if (!slots.length) return Infinity;
  const today = midnightOf(fromMs);
  let best = Infinity;
  for (let k = -1; k <= 8; k += 1) {
    const dayMs = addDays(today, k);
    for (const slot of slots) {
      const w = slotWindowOn(slot, dayMs);
      if (!w) continue;
      if (w.startMs > fromMs && w.startMs < best) best = w.startMs;
      if (w.endMs > fromMs && w.endMs < best) best = w.endMs;
    }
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
  if (Number(slot.perAiring) > 0) return Math.round(Number(slot.perAiring));
  const lengths = slot.files.map(lengthS).filter((n) => n > 0).sort((a, b) => a - b);
  if (!lengths.length) return 1;
  const median = lengths[Math.floor(lengths.length / 2)];
  if (median < 600) return Math.ceil((Number(slot.length) * 60) / median) + 1;
  const perEpisodeMin = Math.ceil(median / 60 / 0.85 / 30) * 30;
  return Math.max(1, Math.round(Number(slot.length) / perEpisodeMin));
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
  const share = slot.rotation && slot.rotation.share;
  const group = share ? slotsOf(ch).filter((s) => s.rotation && s.rotation.share === share) : [slot];
  const mine = minutesOf(slot.start);
  let k = 0;
  group.forEach((s) => {
    let airings = countDays(rotationStartDay(s), dayMs, s.days);
    if (s !== slot && slotWindowOn(s, dayMs) && minutesOf(s.start) < mine && dayMs >= rotationStartDay(s)) airings += 1;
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
    // Fitted to the slot (a format can shape the breaks), unless the slot is shorts played back to back.
    programFit: short ? { mode: 'off' } : { mode: 'on', gridMinutes, ...(slot.format ? { format: slot.format } : {}) },
  };
}

/**
 * What a slot airs at an instant: the source of the slot airing then, or null when no slot is on.
 * @param {object} ch The channel.
 * @param {number} atMs The instant.
 * @returns {?object} `{ files, anchor, key, block, single, grid }` for finishSource, or null.
 */
export function gridSourceAt(ch, atMs) {
  const airing = slotAt(ch, atMs);
  if (!airing) return null;
  if (memoGen !== S.configGeneration || memoConfig !== S.config) {
    memo = new WeakMap();
    memoGen = S.configGeneration;
    memoConfig = S.config;
  }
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
    files.push({ ...file, gridNew: started && cycle === 0 });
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
 * The next airings of a slot (its rotation preview): each one's start and its episodes.
 * @param {object} ch The channel.
 * @param {object} slot The slot.
 * @param {number} fromMs From when.
 * @param {number} [count=10] How many airings.
 * @returns {Array<{startMs: number, files: Array<object>}>} The airings.
 */
export function nextAirings(ch, slot, fromMs, count = 10) {
  const out = [];
  const list = rotationList(slot);
  const perAiring = episodesPerAiring(slot);
  let dayMs = midnightOf(fromMs);
  for (let i = 0; i < 400 && out.length < count; i += 1, dayMs = addDays(dayMs, 1)) {
    const w = slotWindowOn(slot, dayMs);
    if (!w || w.endMs <= fromMs) continue;
    const first = rotationPosition(ch, slot, dayMs);
    const started = dayMs >= rotationStartDay(slot);
    out.push({ startMs: w.startMs, files: Array.from({ length: perAiring }, (_, k) => { const e = episodeAt(slot, list, first + k); return { ...e.file, gridNew: started && e.cycle === 0 }; }) });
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
