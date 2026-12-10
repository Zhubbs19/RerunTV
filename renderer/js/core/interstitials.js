// Deterministic tagged-interstitial resolution — a pure function of
// (channel, timestamp), mirroring how schedule.js resolves *content* purely
// from viewNow(). This is what lets the time machine "remember" past/future
// commercials: live playback and the VCR-shuttle preview both call
// resolveBreakAt() with whatever instant they're looking at, so they always
// agree, with no separate history to store.
//
// By default a program's own breaks are planned into its air time (see "Shows
// pause for breaks" below), so the program pauses for them. With that switched
// off, or for breaks tied to the clock, a break is an interruption laid over
// the content schedule instead, not something that shifts what plays after it.
import {
  commercialsForPlan, computeSourcePosition, effectiveTrigger, isWithinBroadcastHours, matchesTrigger, nextBlockStartMs,
  nextBroadcastHoursBoundary, prevBroadcastHoursBoundary, resolveActiveCommercials, resolveActiveSource, START_RULES,
} from './schedule.js';
import { S } from './state.js';
import { hashString, mulberry32 } from './util.js';
import { MIN_FIT_BREAK_S, creditsSpeedupFor, setBreakReachProvider } from './fit.js';
import { fadeSnapWindowMs, fadesOf, snapOffsetsToFades } from './fades.js';
import { overrideValue, settingById, settingFor, settingSource } from './settings-registry.js';
import { daypartAt, daypartsFor, nextDaypartChange } from './dayparts.js';
import { bookBreak, poolHasTraffic } from './traffic.js';
import { channelByNumber, poolEntriesOfType } from './config-index.js';
import { adAirs, entryAirs } from './ad-weights.js';
import { fillToLength, reachableLengths } from './ad-fill.js';

// The real US TV sweeps months — a pure function of atMs, no per-channel
// config needed for "which months" (see resolveBreakAt's sweepsPromo gate).
const SWEEPS_MONTHS = new Set([1, 4, 6, 10]); // Feb, May, Jul, Nov (0-indexed)
/**
 * Whether an instant falls in a sweeps month (Feb, May, Jul, Nov).
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {boolean} True in a sweeps month.
 */
function isSweepsMonth(atMs) {
  return SWEEPS_MONTHS.has(new Date(atMs).getMonth());
}

/**
 * The start of the local wall-clock hour containing atMs, for the station-ID
 * bumper's :00/:15/:30/:45 anchor below. Math.floor(atMs / 3600000) * 3600000
 * floors to a UTC hour boundary, which only equals the LOCAL hour boundary
 * when the machine's UTC offset is a whole number of hours — in a
 * half/quarter-hour-offset timezone (UTC+5:30, +9:30, +5:45) it drifts off
 * the advertised top-of-hour alignment. setMinutes/etc. use the Date's local
 * getters/setters, so this holds regardless of the offset's fractional part.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {number} The local hour start, in ms.
 */
function localHourAnchorMs(atMs) {
  const d = new Date(atMs);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

/**
 * A recurring weekly preemption window (S.config.preemptionWindows entries
 * with kind:'weekly') — matches atMs's own weekday/time-of-day against
 * { weekday (0=Sun), startHour, startMinute, durationMin }, returning that
 * day's concrete { windowStart, windowEnd } in ms when it matches, or null.
 * Deliberately doesn't handle a window crossing midnight (durationMin
 * pushing past 24:00) — real standing special-event slots don't.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} w A `preemptionWindows` entry with `kind: 'weekly'`.
 * @returns {?{windowStart: number, windowEnd: number}} The matching window, or null.
 */
function matchesWeeklyPreemptionWindow(atMs, w) {
  const d = new Date(atMs);
  if (d.getDay() !== w.weekday) return null;
  const dayStart = new Date(d);
  dayStart.setHours(0, 0, 0, 0);
  dayStart.setHours(w.startHour, w.startMinute, 0, 0); // wall-clock, so DST Sundays don't shift it
  const windowStart = dayStart.getTime();
  const windowEnd = windowStart + Math.max(1, w.durationMin || 15) * 60000;
  if (atMs < windowStart || atMs >= windowEnd) return null;
  return { windowStart, windowEnd };
}

/**
 * A setting's effective value for the channel and block airing (settingFor: block, then channel,
 * then box, then default), read against S.config. Pure: config is part of the schedule. With `atMs`
 * (a clock-decided read: a station ID or trivia slot on the clock) a setting marked `daypart: true`
 * also reads the daypart on then (docs/design/20 C5); planned reads pass no time, so plans stay the
 * same whenever they air.
 * @param {string} id The registry id.
 * @param {?object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @param {?number} [atMs=null] The schedule time it airs at, for the daypart layers.
 * @returns {*} The value.
 */
export function airingSetting(id, ch, block, atMs = null) {
  const config = S.config || {};
  if (settingMemoGen !== S.configGeneration || settingMemoConfig !== config) {
    settingMemo = new WeakMap();
    settingMemoGen = S.configGeneration;
    settingMemoConfig = config;
  }
  const chKey = ch || NO_OWNER;
  let byBlock = settingMemo.get(chKey);
  if (!byBlock) { byBlock = new WeakMap(); settingMemo.set(chKey, byBlock); }
  const blockKey = block || NO_OWNER;
  let byId = byBlock.get(blockKey);
  if (!byId) { byId = new Map(); byBlock.set(blockKey, byId); }
  // A daypart-dependent read is memoised per daypart on, not per instant.
  const entry = atMs != null && Number.isFinite(atMs) ? settingById(id) : null;
  const daypart = entry && entry.daypart ? daypartAt(daypartsFor(config, ch), atMs) : null;
  const key = daypart ? `${id}@${daypart.id}` : id;
  if (byId.has(key)) return byId.get(key);
  const value = settingFor(id, { ch: ch || null, block: block || null, config, ...(daypart ? { atMs } : {}) });
  // Objects are handed out fresh each time (a caller may change its copy); only plain values are kept.
  if (value === null || typeof value !== 'object') byId.set(key, value);
  return value;
}

// The effective-settings memo (docs/design/19 G4): channel -> block -> id -> value, rebuilt whenever
// S.configGeneration moves or S.config is replaced, the same invalidation every config cache uses
// (CLAUDE.md, "Config mutation"). Keyed on the channel and block objects, so a proposed channel copy
// (core/schedule-query.js proposeEdit) never reads the live channel's values.
const NO_OWNER = {};
let settingMemo = new WeakMap();
let settingMemoGen = -1;
let settingMemoConfig = null;

/**
 * How long a trivia card stays on screen: PROGRAMMING › STATION PROGRAMMING › "Trivia card on screen"
 * (trivia.cardSeconds, 4-20, default 8), or the channel's or block's own. Part of the schedule.
 * @param {?object} [ch] The channel config.
 * @param {?object} [block] The schedule block airing.
 * @returns {number} The card's length in seconds.
 */
function triviaDurationS(ch, block, atMs = null) {
  const v = Number(airingSetting('trivia-seconds', ch, block, atMs));
  return Number.isFinite(v) && v >= 4 ? Math.min(20, v) : 8;
}
/**
 * How long a text-only station ID (a pool entry's text, or the generated one) stays on screen:
 * PROGRAMMING › STATION PROGRAMMING › "Generated station ID on screen" (stationId.textSeconds, 3-20,
 * default 5), or the channel's or block's own (PROGRAMMING › STATION BREAKS). Part of the schedule.
 * @param {?object} [ch] The channel config.
 * @param {?object} [block] The schedule block airing.
 * @param {?number} [atMs=null] When it airs on the clock (its daypart's own value), or null for a planned one.
 * @returns {number} Its length in seconds.
 */
export function channelIdTextDurationS(ch, block, atMs = null) {
  const v = Number(airingSetting('stationid-text-seconds', ch, block, atMs));
  return Number.isFinite(v) && v >= 3 ? Math.min(20, v) : 5;
}

/**
 * The station ID cadence for the channel and block airing: whether IDs run and how often
 * (PROGRAMMING › STATION BREAKS, or a channel's or block's own on its STATION ID page).
 * @param {?object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @param {?number} [atMs=null] When, for station IDs on the clock (the daypart on then); null for planned ones.
 * @returns {?number} The interval in ms, or null when station IDs are off.
 */
export function stationIdIntervalMs(ch, block, atMs = null) {
  const src = settingSource('stationid-enabled', { ch, block, config: S.config || {}, atMs });
  // The box's: on unless switched off, but a config with no stationId section at all has none.
  const sid = S.config && S.config.stationId;
  const on = src.layer === 'box' || src.layer === 'default' ? !!(sid && sid.enabled !== false) : !!src.value;
  if (!on) return null;
  return Math.max(1, Number(airingSetting('stationid-interval', ch, block, atMs)) || 15) * 60000;
}

/**
 * When station IDs air (PROGRAMMING › STATION BREAKS, or a channel's or block's own): 'clock' (on the
 * hour's cadence, over the show) or 'between' (between programs, the show waits).
 * @param {?object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @returns {string} 'clock' or 'between'.
 */
export function stationIdTiming(ch, block) {
  return airingSetting('stationid-timing', ch, block) === 'between' ? 'between' : 'clock';
}

/**
 * When trivia cards air: 'clock', 'between' programs, or 'inBreaks' (a card in each ad break).
 * @param {?object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @returns {string} The timing.
 */
export function triviaTiming(ch, block) {
  const v = airingSetting('trivia-timing', ch, block);
  return v === 'between' || v === 'inBreaks' ? v : 'clock';
}

/**
 * The trivia cadence for the channel and block airing, like stationIdIntervalMs.
 * @param {?object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @param {?number} [atMs=null] When, for cards on the clock (the daypart on then); null for planned ones.
 * @returns {?number} The interval in ms, or null when trivia cards are off.
 */
export function triviaIntervalMs(ch, block, atMs = null) {
  if (!airingSetting('trivia-enabled', ch, block, atMs)) return null;
  return Math.max(1, Number(airingSetting('trivia-interval', ch, block, atMs)) || 20) * 60000;
}
const SIGNOFF_DURATION_S = 20;
const SIGNON_DURATION_S = 20;
const PREMIERE_JINGLE_DURATION_S = 8;
// A LOCAL AVAIL / SPONSOR CARD entry stands in for a real ad slot (unlike
// upNext/stationId/promo/ident, which are quick bumpers a text-only entry
// rarely needs — those keep the generic bumper branch's 0-fallback below),
// so it needs a real ad-length default when the entry itself has no
// file/dynamic duration to fall back on.
const LOCAL_AVAIL_DURATION_S = 15;
const BOUNDARY_SAFETY_CAP = 500;
// Wall-clock backstop for nextBreakStart/prevBreakStart (below), on top of
// BOUNDARY_SAFETY_CAP's iteration count: a channel whose configured
// commercials never actually resolve to a real segment (e.g. every matching
// pool entry is gated by a contentTags requirement the airing files never
// satisfy — a real config someone can build) burns the full 500-iteration
// search on every single nextBreakStart call, and prevBreakStart nests a
// fresh nextBreakStart search per file walked backward, multiplying that
// into many seconds of synchronous work on the render thread — freezing the
// whole app, including unrelated keybinds, since JS is single-threaded and
// both are called directly from the '['/']' keydown handler. The iteration
// cap alone bounds the search to a *finite* number of relatively cheap
// resolveBreakAt calls, but says nothing about how long that takes in
// practice; this bounds it in real time instead, threaded through every
// nested call below so the total across all of them (not just each one
// individually) respects the same budget.
const JUMP_SEARCH_TIME_BUDGET_MS = 1200;
// The time machine's "end of break" jump lands this long before the show comes
// back, so the last seconds of the break and the cut back to the show are seen.
export const BREAK_END_LEAD_MS = 5000;
const DAY_MS = 86400000;

/**
 * Returns a copy of `arr` shuffled by a seeded PRNG, so the same seed always gives the same order.
 * @param {Array<*>} arr The items to shuffle; not modified.
 * @param {number} seed The PRNG seed (`mulberry32`).
 * @returns {Array<*>} The shuffled copy.
 */
function seededShuffle(arr, seed) {
  const rand = mulberry32(seed);
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * A channel can carry its own contentTags (setup-panels.js's ADS tab) that
 * apply to EVERY file airing on it, in addition to that file's own tags —
 * for a themed channel (e.g. a 24/7 Christmas Movies channel) where an
 * ad-pool preset/entry wants to target "this channel's content" by tag
 * without tagging every individual file. Every fileTags derivation below
 * (resolveBreakAt, nextCandidateBoundary) folds this in via this helper, so
 * pool/preset/flow content-tag matching sees both sources uniformly.
 * Exported for setup-aircheck.js's preview simulator and
 * channel-package.js's export-scoping, which need the exact same union.
 * @param {object} ch The channel config.
 * @param {?object} file The channel file entry airing, if any.
 * @returns {string[]} The file's tags plus the channel's `contentTags`.
 */
export function effectiveContentTags(ch, file) {
  const fromFile = (file && file.tags) || [];
  const fromChannel = (ch && ch.contentTags) || [];
  return fromChannel.length ? [...fromFile, ...fromChannel] : fromFile;
}

/**
 * Entries eligible for a break of this type on this channel/block right now.
 * fileTags (the tags — see setup-panels.js's TITLES tab — of whichever
 * content file is airing around this break, or [] when there isn't one, e.g.
 * an empty channel) additionally narrows to entries whose own contentTags
 * (setup-interstitials.js) are unset/empty (untargeted — eligible for any
 * content, today's default) or share at least one tag with the content, the
 * same "unset/'any' = wildcard, otherwise must match" pattern channelAffinity/
 * blockAffinity already use above. Entries with contentTiming set ('pre'/
 * 'post'/'both' — see setup-interstitials.js) are excluded here entirely:
 * they don't participate in ordinary cadence-driven breaks at all, only in
 * the dedicated forced-pre/post-roll resolution below, so they never get
 * double-counted between the two mechanisms.
 * Exported so a one-off consumer that just needs "which pool entries are
 * eligible, pick one" (e.g. playback.js's credits-squeeze video mode) can
 * reuse this exact filter/pick pair instead of re-deriving channel-
 * affinity/block-affinity/content-tag matching by hand.
 * @param {Array<object>} pool The ad-pool entries (`S.config.interstitials.pool`).
 * @param {string} type The pool entry type, e.g. `commercial` or `channelId`.
 * @param {object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @param {string[]} fileTags The airing content's tags (empty when nothing airs).
 * @param {string} [targetTiming] `pre` or `post` to include entries with a matching
 *   `contentTiming`; omitted, those entries are left out.
 * @returns {Array<object>} The eligible entries.
 */
export function poolFor(pool, type, ch, block, fileTags, targetTiming) {
  // Indexed by type (core/config-index.js), so the rest only looks at that type's entries.
  return poolEntriesOfType(pool, type).filter((e) => {
    if (targetTiming) {
      if (e.contentTiming && e.contentTiming !== 'any' && e.contentTiming !== 'both' && e.contentTiming !== targetTiming) {
        return false;
      }
    }
    return (e.channelAffinity === 'any' || e.channelAffinity === ch.number) &&
      (e.blockAffinity == null || (block && e.blockAffinity === block.id)) &&
      (!e.contentTags || !e.contentTags.length || (fileTags && fileTags.length && e.contentTags.some((t) => fileTags.includes(t))));
  });
}

/**
 * Unlike every other type, a promo's channelAffinity/blockAffinity name the
 * block being *promoted* (a dateRange-triggered block on this same
 * channel), not "which block this plays during" — so 'any'/unset simply
 * means the entry can never be eligible (see the type def's comment,
 * setup-interstitials.js), rather than falling back to a wildcard. Eligible
 * only inside the entry's own leadDays window counting down to that
 * target's next start.
 * @param {Array<object>} pool The ad-pool entries (`S.config.interstitials.pool`).
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {Array<object>} The promo entries that may air now.
 */
function eligiblePromoEntries(pool, ch, atMs) {
  return pool.filter((e) => {
    if (e.type !== 'promo' || e.channelAffinity !== ch.number || e.blockAffinity == null) return false;
    const target = (ch.blocks || []).find((b) => b.id === e.blockAffinity);
    if (!target || target.trigger.type !== 'dateRange') return false;
    const startMs = nextBlockStartMs(target, atMs);
    if (!isFinite(startMs)) return false;
    const leadMs = Math.max(0, e.leadDays || 0) * DAY_MS;
    return atMs >= startMs - leadMs && atMs < startMs;
  });
}

/**
 * Is `atMs`'s local calendar day the very first day of `target`'s dateRange
 * cycle? nextBlockStartMs is purely forward-looking (schedule.js): called
 * with fromMs pinned to the start of today, it returns today's own midnight
 * exactly when today IS the range's start day (fromMs <= startThisYear with
 * equality), and some other (later) date otherwise — so a straight equality
 * check against today's midnight is sufficient, no separate day-counting.
 * @param {?object} target The promoted schedule block.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {boolean} True on the first day of the block's date range.
 */
function isBlockPremiereDay(target, atMs) {
  if (!target || target.trigger.type !== 'dateRange') return false;
  const dayStart = new Date(atMs);
  dayStart.setHours(0, 0, 0, 0);
  const ds = dayStart.getTime();
  return nextBlockStartMs(target, ds) === ds;
}

/**
 * A one-shot "coming up now!" sting for a dateRange block's premiere —
 * distinct from `promo` (which counts down BEFORE the moment, via
 * leadDays) in that this fires exactly AT it. Scoped to daily/weekly
 * dateRange blocks specifically: that's the shape a "series premiere"
 * takes (a marathon/finale-style block airing day by day, see
 * resolveDailySource/schedule.js) — a plain dateRange block has no single
 * well-defined "first content boundary" of its own to anchor this to, so
 * it's left out rather than guessed at.
 * @param {Array<object>} pool The ad-pool entries (`S.config.interstitials.pool`).
 * @param {object} ch The channel config.
 * @param {?object} block The schedule block airing.
 * @returns {Array<object>} The premiere-jingle entries for that block.
 */
function eligiblePremiereJingleEntries(pool, ch, block) {
  if (!block || block.trigger.type !== 'dateRange' || (block.mode !== 'daily' && block.mode !== 'weekly')) return [];
  return pool.filter((e) => e.type === 'premiereJingle' && e.channelAffinity === ch.number && e.blockAffinity === block.id);
}

/**
 * Deterministically picks one entry for a given slot index, with no stored
 * state: an entry with weight N is expanded N times, the expanded list is
 * seeded-shuffled once per "cycle" (a full pass through it) so repeats can't
 * happen within a cycle — the same effect a configured min-repeat cooldown
 * would give, just derived instead of tracked — and re-shuffled (a new seed)
 * every cycle after that for variety over the long run. Same (pool, seedKey,
 * slotIndex) always produces the same result, whether slotIndex is in the
 * past or the future.
 * @param {Array<object>} pool The eligible entries; each may carry a numeric `weight` or an AIRS level.
 * @param {string} seedKey Seed that makes the pick repeatable for this break position.
 * @param {number} slotIndex The slot number the pick is for.
 * @param {Function} [weightOf] (entry) => its weight on this channel and block (core/ad-weights.js
 *   adAirs); default its own (entryAirs). 0 leaves an entry out.
 * @returns {?object} The picked entry, or null for an empty pool.
 */
export function pickDeterministic(pool, seedKey, slotIndex, weightOf = null) {
  if (!pool.length) return null;
  const weights = pool.map((e) => (weightOf ? Number(weightOf(e)) : entryAirs(e).weight) || 0);
  // Whole-number weights draw as they always did (that many copies). A fractional one (Rarely is
  // 0.25) scales every weight up until the smallest is a whole copy.
  const positive = weights.filter((w) => w > 0);
  if (!positive.length) return null;
  const smallest = Math.min(...positive);
  const fractional = positive.some((w) => !Number.isInteger(w));
  const scale = fractional ? Math.min(100, Math.ceil(1 / Math.min(1, smallest))) : 1;
  const expanded = [];
  pool.forEach((e, i) => {
    if (!(weights[i] > 0)) return;
    const copies = Math.min(100 * scale, Math.max(1, Math.round(weights[i] * scale)));
    for (let k = 0; k < copies; k++) expanded.push(e);
  });
  const cycleLen = expanded.length;
  const cycleIndex = Math.floor(slotIndex / cycleLen);
  const shuffled = seededShuffle(expanded, hashString(`${seedKey}:${cycleIndex}`));
  return shuffled[((slotIndex % cycleLen) + cycleLen) % cycleLen];
}

/**
 * Which fixed-cadence slot `atMs` falls in, anchored to a content source's
 * own anchor so the cadence is stable regardless of when you tuned in — same
 * day-index-style pattern schedule.js already uses for daily/weekly blocks.
 * @param {number} anchorMs The cadence anchor, in ms.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {number} intervalMs The cadence interval, in ms.
 * @returns {{slotIndex: number, slotStart: number}} The slot index and its start time.
 */
function intervalSlot(anchorMs, atMs, intervalMs) {
  const slotIndex = Math.floor((atMs - anchorMs) / intervalMs);
  return { slotIndex, slotStart: anchorMs + slotIndex * intervalMs };
}

/**
 * The content file "airing" at atMs, as a global ordinal (not just its index
 * within one loop of the folder) plus its exact absolute start/end — derived
 * entirely from computeSourcePosition's own output, no new position math.
 * knownPos lets a caller that already computed computeSourcePosition(source,
 * atMs, { ignoreContentLost: true }) — the exact call this function would
 * otherwise make internally — pass it straight through instead of paying
 * for the same linear file-list scan again. resolveBreakAt below is the
 * main beneficiary: it's on the hottest path in the app (every tune, every
 * break-boundary timer tick, every time-machine shuttle-drag frame) and
 * calls boundarySlot() up to twice per invocation, always for the same
 * (source, atMs) its own posNow already covers.
 * @param {object} source A content source from `resolveActiveSource` ({ files, anchor, ... }).
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} [knownPos] An already computed `computeSourcePosition(source, atMs)` result.
 * @returns {?{ordinal: number, fileStartMs: number, fileEndMs: number}} The file slot, or null when
 *   nothing airs.
 */
export function boundarySlot(source, atMs, knownPos) {
  const pos = knownPos || computeSourcePosition(source, atMs, { ignoreContentLost: true });
  if (!pos) return null;
  const elapsedRaw = (atMs - source.anchor) / 1000;
  const cyclesElapsed = Math.floor(elapsedRaw / pos.total);
  const ordinal = cyclesElapsed * pos.files.length + pos.fileIndex;
  const fileStartMs = atMs - pos.offset * 1000;
  const fileEndMs = fileStartMs + pos.file.duration * 1000;
  return { ordinal, fileStartMs, fileEndMs };
}

// ---------- Mid-show slots, lined up with fades ----------
// Every mid-show break position (an every-N-minutes cadence, % breakpoints,
// a flow's mid-show cadence) is listed by midSlots below, the one place
// that turns a cadence into positions inside a file — so resolveBreakAt and
// nextCandidateBoundary, and everything built on them (next/previous break,
// the guide's break marks), always agree on where a break is.
//
// PROGRAMMING › AD BREAKS › "Line up mid-show breaks with fades" moves each
// slot to the best nearby fade in the file's own `breakMarks` (found by
// main/media/breakdetect.js and saved on the playlist entry; core/fades.js).
// The marks are part of config, so this stays a pure function of (channel,
// timestamp) and a LAN viewer computing the same schedule gets the same
// breaks. Without marks, or with the switch off, slots are exactly the raw
// cadence.
export { snapOffsetsToFades };

/**
 * Raw slots for a cadence, inside the file bs describes, as [{ index, startMs }]:
 * `every` slots skip the file's own start (a boundary break's job) and stop
 * before its end; `percents` keep their position in the list as their index.
 * @param {{ordinal: number, fileStartMs: number, fileEndMs: number}} bs The file slot from
 *   `boundarySlot`.
 * @param {object} cadence The cadence.
 * @param {number} [cadence.everyMs=0] Interval between slots, in ms.
 * @param {?number[]} [cadence.percents=null] Slot positions as percents of the file.
 * @returns {Array<{index: number, startMs: number}>} The raw slots.
 */
function cadenceSlots(bs, { everyMs = 0, percents = null }) {
  const out = [];
  if (everyMs > 0) {
    for (let k = 1, t = bs.fileStartMs + everyMs; t < bs.fileEndMs; k += 1, t = bs.fileStartMs + k * everyMs) out.push({ index: k, startMs: t });
    return out;
  }
  const fileDurMs = bs.fileEndMs - bs.fileStartMs;
  (percents || []).forEach((p, i) => {
    const t = bs.fileStartMs + (p / 100) * fileDurMs;
    if (t > bs.fileStartMs && t < bs.fileEndMs) out.push({ index: i, startMs: t });
  });
  return out;
}

/**
 * The mid-show slots of one file for one cadence, lined up with its fades when enabled.
 * @param {{ordinal: number, fileStartMs: number, fileEndMs: number}} bs The file slot from
 *   `boundarySlot`.
 * @param {?object} file The channel file entry in that slot.
 * @param {object} cadence The cadence ({ everyMs } or { percents }).
 * @param {{ch: ?object, block: ?object}} [where] The channel and block airing, whose own
 *   "Line up mid-show breaks with fades" settings win over the box's.
 * @returns {Array<{index: number, startMs: number}>} The slots, snapped to fades when that is on.
 */
export function midSlots(bs, file, cadence, where) {
  const raw = cadenceSlots(bs, cadence);
  const windowMs = fadeSnapWindowMs(S.config, where);
  if (!windowMs || !raw.length || !file || !(file.duration > 0)) return raw;
  // A mark is seconds into the file; the file's slot in the schedule may be
  // stretched or squeezed, so marks map proportionally.
  const fades = fadesOf(file, (bs.fileEndMs - bs.fileStartMs) / (file.duration * 1000));
  if (!fades) return raw;
  const snapped = snapOffsetsToFades(raw.map((s) => s.startMs - bs.fileStartMs), fades, windowMs);
  return raw
    .map((slot, i) => (snapped[i] == null ? null : { index: slot.index, startMs: bs.fileStartMs + snapped[i] }))
    .filter((slot) => slot && slot.startMs > bs.fileStartMs && slot.startMs < bs.fileEndMs);
}

/**
 * The latest slot that has started by atMs (an every-N cadence's own
 * "which slot am I in").
 * @param {Array<{index: number, startMs: number}>} slots The slots, ascending.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {?object} The latest started slot, or null.
 */
function slotStartedBy(slots, atMs) {
  let found = null;
  slots.forEach((slot) => { if (slot.startMs <= atMs) found = slot; });
  return found;
}

/**
 * Keeps the percents strictly between 0 and 100, ascending.
 * @param {?number[]} list The configured percents.
 * @returns {number[]} The sorted, filtered list.
 */
function sortedPercents(list) {
  return (list || []).filter((p) => p > 0 && p < 100).sort((a, b) => a - b);
}

/**
 * A dynamic entry (live text templated over a looping background clip — see
 * setup-interstitials.js's DYNAMIC checkbox and startBreak's dynamic branch,
 * playback.js) has no `file` of its own (the background loops indefinitely,
 * so there's no natural "how long is this" the way a real file's probed
 * duration gives one) — its author-set durationS stands in instead. Centralized
 * here so windowFor/windowEndingAt/buildPod all agree on the same rule.
 * @param {object} entry The pool entry.
 * @param {number} fallbackDurationS Duration to use when the entry has no file.
 * @returns {number} The duration in seconds.
 */
function entryDurationS(entry, fallbackDurationS) {
  if (entry.dynamic || entry.generated) return entry.durationS || 15;
  return entry.file ? entry.file.duration : fallbackDurationS;
}

/**
 * An optional held beat on black AFTER this entry finishes (setup-
 * interstitials.js's WAIT AFTER field) — unlike fadeInMs/fadeOutMs (purely
 * visual, read only by playback.js, never touches window math), a wait has
 * no content to show during it, so it can't be a sub-range of the entry's
 * own dur — it has to extend the window itself. Folded directly into
 * windowFor/windowEndingAt/buildPod's own windowEnd (not a separate
 * synthetic segment) so segmentAt keeps resolving to this same entry
 * throughout the hold, keeping every window a pure function of
 * (channel, timestamp) exactly as before this existed.
 * @param {?object} entry The pool entry.
 * @returns {number} The wait after it, in ms (0 when unset).
 */
export function entryWaitMs(entry) {
  return (entry && entry.waitMs) || 0;
}

/**
 * Picks an entry for a break and returns its window starting at `windowStart`, including any wait
 * after it. `alts` on the result is the list the pick came from, which the planner keeps so a
 * later airing can swap in a different entry of the same length.
 * @param {Array<object>} pool The ad-pool entries (`S.config.interstitials.pool`).
 * @param {string} type The pool entry type, e.g. `commercial` or `channelId`.
 * @param {object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @param {string} seedKey Seed that makes the pick repeatable for this break position.
 * @param {number} slotIndex The slot number the pick is for.
 * @param {number} windowStart When the window starts, in ms.
 * @param {number} fallbackDurationS Duration for an entry with no file.
 * @param {string[]} fileTags The airing content's tags (empty when nothing airs).
 * @param {Set<object>} [exclude] Entries not to pick.
 * @param {Function} [lookup] An optional memoized poolFor (the break planner's), called with
 *   `(type, fileTags)` in place of poolFor.
 * @returns {?{entry: object, windowStart: number, windowEnd: number, alts: Array<object>}} The
 *   picked entry, its window and the candidates it came from, or null when none is eligible.
 */
function windowFor(pool, type, ch, block, seedKey, slotIndex, windowStart, fallbackDurationS, fileTags, exclude, lookup) {
  const candidates = lookup ? lookup(type, fileTags) : poolFor(pool, type, ch, block, fileTags);
  const entry = pickDeterministic(exclude ? candidates.filter((e) => !exclude.has(e)) : candidates, seedKey, slotIndex);
  if (!entry) return null;
  const durationS = entryDurationS(entry, fallbackDurationS);
  return { entry, windowStart, windowEnd: windowStart + durationS * 1000 + entryWaitMs(entry), alts: candidates };
}

/**
 * Same as windowFor but anchored to when the window *ends* rather than
 * starts — used for the sign-off bumper, which needs to finish exactly at
 * the broadcast-hours boundary rather than start there. The wait (if any)
 * still trails the entry's own content, so it's the CONTENT that's pulled
 * earlier to make room, not the wait itself shifted before windowEnd.
 * @param {Array<object>} pool The ad-pool entries (`S.config.interstitials.pool`).
 * @param {string} type The pool entry type, e.g. `commercial` or `channelId`.
 * @param {object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @param {string} seedKey Seed that makes the pick repeatable for this break position.
 * @param {number} slotIndex The slot number the pick is for.
 * @param {number} windowEnd When the window must end, in ms.
 * @param {number} fallbackDurationS Duration for an entry with no file.
 * @param {string[]} fileTags The airing content's tags (empty when nothing airs).
 * @returns {?{entry: object, windowStart: number, windowEnd: number}} The picked entry and its
 *   window, or null when none is eligible.
 */
function windowEndingAt(pool, type, ch, block, seedKey, slotIndex, windowEnd, fallbackDurationS, fileTags) {
  const entry = pickDeterministic(poolFor(pool, type, ch, block, fileTags), seedKey, slotIndex);
  if (!entry) return null;
  const durationS = entryDurationS(entry, fallbackDurationS);
  const waitMs = entryWaitMs(entry);
  return { entry, windowStart: windowEnd - durationS * 1000 - waitMs, windowEnd };
}

/**
 * The three SETTINGS › break cadence "no repeats" switches. The single
 * noRepeatInBreak switch that preceded them still applies to all three until
 * one of them is set explicitly.
 * @param {string} key The switch: `noRepeatCommercials`, `noRepeatBumpers` or
 *   `noRepeatInterstitials`.
 * @param {object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @returns {boolean} Whether the switch is on (block, then channel, then box-wide).
 */
function noRepeatSetting(key, ch, block) {
  // A block's or channel's own value (PROGRAMMING › AD BREAKS, a block's SETTINGS panel) can
  // force it on or off; so can the older switch inside its own ad override
  // (owner.commercials). Unset inherits: block, then channel, then the box.
  const entry = settingById(NO_REPEAT_IDS[key]);
  for (const [owner, level] of [[block, 'block'], [ch, 'channel']]) {
    const own = overrideValue(entry, owner, level);
    if (own === true || own === false) return own;
    const legacy = owner && owner.commercials && owner.commercials[key];
    if (legacy === true || legacy === false) return legacy;
  }
  const cm = S.config.commercials || {};
  return cm[key] != null ? !!cm[key] : !!cm.noRepeatInBreak;
}

// The registry ids of the three "no repeats" switches, by their config key.
const NO_REPEAT_IDS = { noRepeatCommercials: 'commercials-no-repeat', noRepeatBumpers: 'bumpers-no-repeat', noRepeatInterstitials: 'interstitials-no-repeat' };

// Generous upper bound on any realistic podMax — keeps each pod's N
// commercial picks referencing distinct, non-colliding pickDeterministic
// slot indices across consecutive pods (slotIndex increases by 1 per break
// occasion, so `slotIndex * POD_SLOT_STRIDE + i` never collides between one
// pod's spots and the next pod's).
const POD_SLOT_STRIDE = 8;

/**
 * A flow step's bumpInTags/commercialTags/bumpOutTags (setup-interstitials.js)
 * is [] — not null/undefined — whenever the user leaves that field blank
 * (''.split(',').filter(Boolean) => []), since an empty array is truthy in
 * JS a plain `step.bumpOutTags || cc.bumpOutTags || fileTags` fallback chain
 * stops at that first empty array instead of cascading to the next tier, so
 * a step with a blank BUMP-OUT TAGS field could only ever match an untagged
 * pool entry — any tagged bump-out ident (the whole point of leaving the
 * field blank: "match whatever this content is tagged") silently never
 * qualified, so the pod fell through to its last commercial as the final
 * segment instead. Treats an empty array the same as absent everywhere a
 * tag-list fallback chain is built.
 * @param {...?Array<*>} lists Candidate lists, in priority order.
 * @returns {Array<*>|undefined} The first non-empty list, or undefined.
 */
function firstNonEmpty(...lists) {
  for (const l of lists) if (l && l.length) return l;
  return undefined;
}

/**
 * Which generated bump-ins and bump-outs a break gets (PROGRAMMING › STATION PROGRAMMING › Generated
 * bump-ins and bump-outs, a channel's or block's own setting first): only where the pool has
 * no bumper of its own for that end of the break.
 * @param {object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @returns {?{in: boolean, out: boolean, durationS: number}} What to generate, or null when off.
 */
export function generatedBumpers(ch, block) {
  const config = S.config || {};
  if (!settingFor('commercials-auto-bumpers', { ch, block, config })) return null;
  const where = settingFor('commercials-auto-bump-where', { ch, block, config });
  const secs = Number(settingFor('commercials-auto-bump-seconds', { ch, block, config }));
  return {
    in: where !== 'out',
    out: where !== 'in',
    durationS: Number.isFinite(secs) ? Math.min(10, Math.max(2, secs)) : 4,
  };
}

/**
 * Whether a break gets a generated network promo, and how (PROGRAMMING › STATION PROGRAMMING › Generated
 * network promos, a channel's or block's own setting first). Every Nth break by its slot number.
 * @param {object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @param {number} slotIndex The break's slot number.
 * @returns {?{durationS: number, place: string}} The promo to lay in, or null.
 */
export function generatedPromoFor(ch, block, slotIndex) {
  const config = S.config || {};
  if (!settingFor('commercials-auto-promos', { ch, block, config })) return null;
  const every = Math.max(1, Math.round(Number(settingFor('commercials-auto-promo-every', { ch, block, config })) || 2));
  if (((Math.round(slotIndex) % every) + every) % every !== 0) return null;
  const secs = Number(settingFor('commercials-auto-promo-seconds', { ch, block, config }));
  return {
    durationS: Number.isFinite(secs) ? Math.min(30, Math.max(10, secs)) : 15,
    place: settingFor('commercials-auto-promo-place', { ch, block, config }) === 'start' ? 'start' : 'end',
  };
}

/**
 * The stand-in pool entry for a generated bump-in or bump-out: no file, a fixed length.
 * playback/station-ident.js draws it in the channel's station ID look.
 * @param {string} kind 'in', 'out' or 'promo' (a network promo, aired as a commercial).
 * @param {number} durationS Its length in seconds.
 * @returns {object} The entry (`generated`, `kind`, `durationS`).
 */
export function generatedBumperEntry(kind, durationS) {
  const names = { in: 'Generated bump-in', out: 'Generated bump-out', promo: 'Generated network promo', ident: 'Generated station ID' };
  return { generated: true, kind, durationS, name: names[kind] || 'Generated' };
}

/**
 * Whether a pool entry may air on the day of an instant: its own season (`entry.season`, docs/design/18
 * §10) is either { from: 'MM-DD', to: 'MM-DD' } (wrapping New Year allowed) or { rule, days }, a
 * moving date (core/schedule.js START_RULES) and the `days` after it (0 = that day only). No season
 * means any time.
 * @param {object} entry The pool entry.
 * @param {number} atMs The instant, in ms.
 * @returns {boolean} True when it may air then.
 */
export function entryAirsOn(entry, atMs, ch = null) {
  const season = entry && entry.season;
  if (!season || !atMs) return true;
  // "While a block airs" (docs/design/19 §3): the block's own dates (and hours) every year, so a Thanksgiving
  // ad needs no dates of its own. The entry's channel, or the one asked about, owns the block.
  if (typeof season.rule === 'string' && season.rule.startsWith('block:')) {
    const id = season.rule.slice(6);
    const owner = ch || channelByNumber(Number(entry.channelAffinity));
    const block = owner && (owner.blocks || []).find((b) => b && b.id === id);
    return !!(block && block.trigger && matchesTrigger(atMs, block));
  }
  const d = new Date(atMs);
  const key = (m, day) => m * 100 + day;
  const today = key(d.getMonth() + 1, d.getDate());
  if (season.rule && START_RULES[season.rule]) {
    const { month, day } = START_RULES[season.rule].date(d.getFullYear());
    const start = new Date(d.getFullYear(), month - 1, day).getTime();
    const end = start + (Math.max(0, Number(season.days) || 0) + 1) * DAY_MS;
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return dayStart >= start && dayStart < end;
  }
  const parse = (s) => { const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(s || '')); return m ? key(Number(m[1]), Number(m[2])) : null; };
  const from = parse(season.from);
  const to = parse(season.to);
  if (from == null || to == null) return true;
  return from <= to ? today >= from && today <= to : today >= from || today <= to;
}

/**
 * The entries of a list that may air at an instant (entryAirsOn). In a break plan (no instant), the
 * entries with no season of their own, unless the pool has nothing else: seasonal ones then join as
 * same-length swaps when they're in season (plannedSegments).
 * @param {Array<object>} list The eligible entries.
 * @param {number} atMs The break's start, or 0 in a plan.
 * @returns {Array<object>} The entries to pick from.
 */
function inSeason(list, atMs, ch = null, block = null) {
  const mode = block ? airingSetting('block-ad-season', ch, block, atMs || null) : 'normal';
  if (mode === 'first' || mode === 'only') {
    // Seasonal ads during this block (docs/design/19 §3): in-season ones first, or only those. A plan has no
    // instant, so it asks about the block's own first day; airing-time swaps check the real day again.
    const at = atMs || blockSeasonProbe(block);
    const seasonal = at ? list.filter((e) => e.season && entryAirsOn(e, at, ch)) : list.filter((e) => e.season);
    if (mode === 'only' || seasonal.length) return seasonal;
  }
  if (!list.some((e) => e.season)) return list;
  if (atMs) return list.filter((e) => entryAirsOn(e, atMs, ch));
  const yearRound = list.filter((e) => !e.season);
  return yearRound.length ? yearRound : list;
}

/**
 * An instant inside a date-range block, for judging seasons in a plan (which has no instant): its first day
 * in a fixed year (so the plan stays the same every pass), at its first hour.
 * @param {?object} block The block.
 * @returns {number} The instant, or 0 when the block has no dates.
 */
export function blockSeasonProbe(block) {
  const t = block && block.trigger;
  if (!t || t.type !== 'dateRange') return 0;
  const year = 2024;
  const eff = effectiveTrigger(t, new Date(year, 5, 15).getTime());
  return new Date(year, (Number(eff.startMonth) || 1) - 1, Number(eff.startDay) || 1, t.startHour != null ? Number(t.startHour) : 12, 1).getTime();
}

/**
 * How often each ad airs on a channel and block (core/ad-weights.js), resolved once per entry for
 * one break: its weight for the picker, whether it leads its break (Handpicked), and a filter that
 * leaves out the ones set to Never here.
 * @param {?object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @returns {{weight: Function, lead: Function, keep: Function}} The helpers.
 */
function adWeigher(ch, block) {
  const use = airingSetting('commercials-weights', ch, block) !== false;
  const memo = new Map();
  const airs = (e) => {
    if (!memo.has(e)) memo.set(e, adAirs(e, ch, block, use));
    return memo.get(e);
  };
  return {
    weight: (e) => airs(e).weight,
    lead: (e) => airs(e).lead,
    keep: (list) => list.filter((e) => airs(e).weight > 0),
  };
}

/**
 * A spot's length on air: its file (or text card) plus any wait after it, in ms.
 * @param {object} entry The pool entry.
 * @returns {number} The length in ms.
 */
const spotLengthMs = (entry) => entryDurationS(entry, 0) * 1000 + entryWaitMs(entry);

/**
 * Whether breaks with a target length are filled to it exactly (PROGRAMMING › AD BREAKS "Pick ads that
 * fill each break exactly"), and the gap that still counts as exact.
 * @param {?object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @returns {?number} The tolerance in ms, or null when exact fill is off.
 */
function exactFillToleranceMs(ch, block) {
  if (airingSetting('commercials-exact-fill', ch, block) === false) return null;
  const s = Number(airingSetting('commercials-exact-tolerance', ch, block));
  return Number.isFinite(s) && s >= 0 ? Math.min(10, s) * 1000 : 1000;
}

/**
 * A real ad "pod" — an optional bump-in ident, `podMin`-`podMax` `commercial`
 * entries chained back-to-back, an optional bump-out ident — instead of one
 * bumper per break. podMin===podMax===1 and no adBreakIn/adBreakOut pool
 * entries degenerates to exactly one commercial-length window, i.e. today's
 * pre-pod behavior, so this is purely additive. Deterministic in the same
 * sense as pickDeterministic: same (pool, seedKey, slotIndex) always
 * produces the same pod. Returns null when the pool has nothing playable at
 * all for this channel/block (mirrors windowFor's null-when-empty).
 * The last 4 conceptually-related values (an explicit bump-in/commercial/
 * bump-out tag override, plus which contentTiming this pod targets) are
 * bundled into one `opts` object rather than 4 more positional params —
 * every call site either supplies all of them together (a flow step's own
 * per-step overrides) or none at all (the ordinary interval/everyNMinutes/
 * breakpoints timing modes never override any of them), so they were
 * always conceptually one unit, not 4 independent choices a caller picks
 * separately.
 * @param {Array<object>} pool The ad-pool entries (`S.config.interstitials.pool`).
 * @param {object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @param {string} seedKey Seed that makes the pick repeatable for this break position.
 * @param {number} slotIndex The slot number the pick is for.
 * @param {number} windowStart When the pod starts, in ms.
 * @param {number} podMin Fewest commercials in the pod.
 * @param {number} podMax Most commercials in the pod.
 * @param {string[]} fileTags The airing content's tags (empty when nothing airs).
 * @param {object} [opts] Per-step overrides.
 * @param {string[]} [opts.inTags] Bump-in tag override.
 * @param {string[]} [opts.commTags] Commercial tag override.
 * @param {string[]} [opts.outTags] Bump-out tag override.
 * @param {string} [opts.targetTiming] The `contentTiming` this pod targets.
 * @param {number} [opts.fillS] A length to fill exactly, seconds (a tape's own break, refilled with fresh
 *   ads, docs/design/20 C13.5), in place of the box's "Fill each break to about".
 * @returns {?{segments: Array<object>, windowStart: number, windowEnd: number}} The pod's segments
 *   and overall window, or null when nothing was picked.
 */
function buildPod(pool, ch, block, seedKey, slotIndex, windowStart, podMin, podMax, fileTags, opts) {
  const { inTags: optInTags, commTags: optCommTags, outTags: optOutTags, targetTiming, lookup, fillS: optFillS } = opts || {};
  // The planner passes a memoized poolFor; each segment keeps the list its
  // entry was picked from (`alts`) for same-length swaps on later airings.
  const weigher = adWeigher(ch, block);
  const eligibleAll = (type, tags) => weigher.keep(lookup ? lookup(type, tags, targetTiming) : poolFor(pool, type, ch, block, tags, targetTiming));
  // Seasonal entries (entryAirsOn): only in season at a real instant; in a plan, kept for swaps.
  const eligible = (type, tags) => inSeason(eligibleAll(type, tags), windowStart, ch, block);
  // A preset, flow pod or block ad override passes its own size; otherwise the
  // "Commercials per break" settings, block then channel then box.
  const lo = Math.max(1, podMin || Number(airingSetting('commercials-pod-min', ch, block)) || 1);
  const hi = Math.max(lo, podMax || Number(airingSetting('commercials-pod-max', ch, block)) || lo);
  const sizeRand = mulberry32(hashString(`${seedKey}:podsize:${slotIndex}`))();
  const podSize = lo + Math.floor(sizeRand * (hi - lo + 1));

  const ccOverride = (ch.commercials && ch.commercials.commercialTags) ? ch.commercials : null;
  const inTags = firstNonEmpty(optInTags, ccOverride && ccOverride.bumpInTags, fileTags);
  const commTags = firstNonEmpty(optCommTags, ccOverride && ccOverride.commercialTags, fileTags);
  const outTags = firstNonEmpty(optOutTags, ccOverride && ccOverride.bumpOutTags, fileTags);

  // "No repeats in a break" (SETTINGS › break cadence): each commercial and
  // bump-in/out ident airs at most once per pod. Still a pure function of
  // (pool, seedKey, slotIndex) — the exclusion is derived from the pod's own
  // earlier picks, nothing tracked. A pod stops early when it runs out of
  // distinct commercials rather than repeating one.
  const noRepeatCommercials = noRepeatSetting('noRepeatCommercials', ch, block);
  const noRepeatBumpers = noRepeatSetting('noRepeatBumpers', ch, block);
  const used = new Set();
  const unusedIf = (on, list) => (on ? list.filter((e) => !used.has(e)) : list);

  const segments = [];
  let cursor = windowStart;

  // With none in the pool, a generated bumper (when switched on) stands in at either end.
  const generated = generatedBumpers(ch, block);
  const inList = eligible('adBreakIn', inTags);
  const inEntry = pickDeterministic(inList, `${seedKey}:in`, slotIndex, weigher.weight);
  if (inEntry) used.add(inEntry);
  if (inEntry) {
    const dur = entryDurationS(inEntry, 0);
    const windowEnd = cursor + dur * 1000 + entryWaitMs(inEntry);
    segments.push({ type: 'adBreakIn', entry: inEntry, windowStart: cursor, windowEnd, alts: inList });
    cursor = windowEnd;
  }

  const commList = eligible('commercial', commTags);
  const commAlts = eligibleAll('commercial', commTags);
  // "Fill each break to about" (PROGRAMMING › AD BREAKS): ads until the next would pass that length,
  // instead of a count; a preset, flow pod or block ad override keeps its own count.
  // A tape's own break is its whole length, bumpers included: the ads fill what the bump-in already
  // took and the bump-out will take leave (the same seeded out pick as below, which ads can't change).
  let reservedS = 0;
  if (optFillS > 0) {
    const outPeek = pickDeterministic(unusedIf(noRepeatBumpers, eligible('adBreakOut', outTags)), `${seedKey}:out`, slotIndex, weigher.weight);
    const outS = outPeek ? entryDurationS(outPeek, 0) + entryWaitMs(outPeek) / 1000 : (generated && generated.out ? generated.durationS : 0);
    const inS = inEntry ? (cursor - windowStart) / 1000 : (generated && generated.in ? generated.durationS : 0);
    reservedS = inS + outS;
  }
  const fillS = optFillS > 0 ? Math.max(1, optFillS - reservedS) : (podMin || podMax ? 0 : Math.max(0, Number(airingSetting('commercials-break-seconds', ch, block)) || 0));
  const spots = fillS ? POD_SLOT_STRIDE : podSize;
  let adMs = 0;
  const pushAd = (entry) => {
    const spotMs = spotLengthMs(entry);
    used.add(entry);
    segments.push({ type: 'commercial', entry, windowStart: cursor, windowEnd: cursor + spotMs, alts: commAlts });
    cursor += spotMs;
    adMs += spotMs;
  };
  // Handpicked ads lead the break (docs/design/19 §14.1); PLAN_SHAPERS keep them to their hourly limits.
  const leads = commList.filter((e) => weigher.lead(e) && !used.has(e));
  // A tape's own break is always filled exactly (to the second, or as near as the pool allows).
  const toleranceMs = optFillS > 0 ? Math.max(1000, exactFillToleranceMs(ch, block) || 0) : (fillS ? exactFillToleranceMs(ch, block) : null);
  if (toleranceMs != null) {
    // "Pick ads that fill each break exactly": the ads that add up to the break's length (core/ad-fill.js).
    const fill = fillToLength(unusedIf(noRepeatCommercials, commList), fillS * 1000, {
      lengthOf: spotLengthMs, weightOf: weigher.weight, seed: `${seedKey}:fill:${slotIndex}`, toleranceMs, lead: leads,
    });
    fill.picks.forEach((entry) => {
      pushAd(entry);
      if (weigher.lead(entry)) segments[segments.length - 1].lead = true;
    });
  } else {
    // Handpicked ads first, then the usual seeded picks for the rest of the count (or length).
    let led = 0;
    leads.slice(0, spots).forEach((entry) => {
      if (fillS && adMs > 0 && adMs + spotLengthMs(entry) > fillS * 1000 + 500) return;
      pushAd(entry);
      segments[segments.length - 1].lead = true;
      led += 1;
    });
    const rest = leads.length ? commList.filter((e) => !weigher.lead(e)) : commList;
    for (let i = 0; i < spots - led; i++) {
      const entry = pickDeterministic(unusedIf(noRepeatCommercials || leads.length > 0, rest), seedKey, slotIndex * POD_SLOT_STRIDE + i, weigher.weight);
      if (!entry) break;
      const spotMs = spotLengthMs(entry);
      if (fillS && adMs > 0 && adMs + spotMs > fillS * 1000 + 500) break;
      pushAd(entry);
    }
  }
  // Trivia "in breaks" (PROGRAMMING › STATION BREAKS): a card after the ads.
  if (adMs > 0 && triviaTiming(ch, block) === 'inBreaks' && triviaIntervalMs(ch, block)) {
    const trivia = pickDeterministic(eligible('trivia', fileTags), `${seedKey}:trivia`, slotIndex, weigher.weight);
    if (trivia) {
      const cardMs = entryDurationS(trivia, triviaDurationS(ch, block)) * 1000 + entryWaitMs(trivia);
      segments.push({ type: 'trivia', entry: trivia, windowStart: cursor, windowEnd: cursor + cardMs, alts: [] });
      cursor += cardMs;
    }
  }

  // A generated network promo, first or last among the ads (only in a break that has ads).
  const promo = segments.some((seg) => seg.type === 'commercial') ? generatedPromoFor(ch, block, slotIndex) : null;
  if (promo) {
    const promoMs = promo.durationS * 1000;
    const entry = generatedBumperEntry('promo', promo.durationS);
    if (promo.place === 'start') {
      const firstAd = segments.findIndex((seg) => seg.type === 'commercial');
      const at = segments[firstAd].windowStart;
      segments.slice(firstAd).forEach((seg) => { seg.windowStart += promoMs; seg.windowEnd += promoMs; });
      segments.splice(firstAd, 0, { type: 'commercial', entry, windowStart: at, windowEnd: at + promoMs, alts: [] });
    } else {
      segments.push({ type: 'commercial', entry, windowStart: cursor, windowEnd: cursor + promoMs, alts: [] });
    }
    cursor += promoMs;
  }

  // A generated bump-in only opens a break that has ads in it: with none, there's no break.
  if (!inEntry && generated && generated.in && segments.some((seg) => seg.type === 'commercial')) {
    const inMs = generated.durationS * 1000;
    segments.forEach((seg) => { seg.windowStart += inMs; seg.windowEnd += inMs; });
    segments.unshift({ type: 'adBreakIn', entry: generatedBumperEntry('in', generated.durationS), windowStart, windowEnd: windowStart + inMs, alts: [] });
    cursor += inMs;
  }

  const outList = eligible('adBreakOut', outTags);
  let outEntry = pickDeterministic(unusedIf(noRepeatBumpers, outList), `${seedKey}:out`, slotIndex, weigher.weight);
  // Only after a commercial: a pod that found no ads isn't a break to come back from.
  if (!outEntry && generated && generated.out && segments.some((seg) => seg.type === 'commercial')) {
    outEntry = generatedBumperEntry('out', generated.durationS);
  }
  if (outEntry) {
    const dur = entryDurationS(outEntry, 0);
    const windowEnd = cursor + dur * 1000 + entryWaitMs(outEntry);
    segments.push({ type: 'adBreakOut', entry: outEntry, windowStart: cursor, windowEnd, alts: outList });
    cursor = windowEnd;
  }

  if (!segments.length) return null;
  // At a real instant (a break over the show, not a plan), traffic decides which same-length ad fills
  // each spot (core/traffic.js); in a plan the airing-time pass (plannedSegments) does it.
  if (windowStart > 0 && poolHasTraffic(pool)) {
    const spots = segments.map((seg) => ({
      ...seg, durMs: seg.windowEnd - seg.windowStart, lead: !!seg.lead,
      options: seg.type === 'commercial' ? (seg.alts || []).filter((e) => Math.round(spotLengthMs(e) / 1000) === Math.round((seg.windowEnd - seg.windowStart) / 1000) && !weigher.lead(e)) : null,
    }));
    const booked = trafficPass(ch, block, spots, windowStart, (opts && opts.rating) || null, seedKey, slotIndex);
    let at = windowStart;
    booked.forEach((seg) => { seg.windowStart = at; seg.windowEnd = at + seg.durMs; at += seg.durMs; delete seg.durMs; delete seg.options; if (!seg.lead) delete seg.lead; });
    return { segments: booked, windowStart, windowEnd: at };
  }
  return { segments, windowStart, windowEnd: cursor };
}

/**
 * The pod segment showing at `atMs`. A gap between segments, or up to 3 s past the pod's end,
 * counts as the next segment so the pod plays through.
 * @param {?object} pod A pod from `buildPod`.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {?object} The segment ({ type, entry, windowStart, windowEnd }), or null.
 */
function segmentAt(pod, atMs) {
  if (!pod || !pod.segments.length) return null;
  const direct = pod.segments.find((s) => atMs >= s.windowStart && atMs < s.windowEnd);
  if (direct) return direct;
  if (atMs >= pod.windowStart && atMs < pod.windowEnd + 3000) {
    const nextSeg = pod.segments.find((s) => atMs < s.windowEnd);
    if (nextSeg) return nextSeg;
  }
  return null;
}

/**
 * Maps flow-builder step types (setup-interstitials.js) to the corresponding
 * pool entry type strings used throughout the interstitials pool. Keeps this
 * file consistent with normalizePoolType (setup-interstitials.js) without
 * creating a circular import.
 * @param {string} type The flow step type.
 * @returns {string} The pool entry type.
 */
function normalizeFlowStepType(type) {
  if (type === 'stationId') return 'channelId';
  if (type === 'bumpIn') return 'adBreakIn';   // legacy — kept for backward compat
  if (type === 'bumpOut') return 'adBreakOut';  // legacy — kept for backward compat
  // 'ident' is the merged bump-in/out type; handled inline in the flow resolver below
  // upNext, promo, commercial — same key in pool and flow builder
  return type;
}


// ---------- Fit to time slots (core/fit.js) ----------
// On a fitted channel the spare time in each program's slot is part of the
// schedule: the plan says exactly when each break starts and ends.

/**
 * A stand-in pool entry for a slot in a fitted break that no real ad or bumper fills: a text
 * card naming the slot and its length.
 * @param {string} role 'bumper', 'commercial' or anything else for a filler card.
 * @param {number} durationS The slot's length in seconds.
 * @param {number} [index] The commercial slot's number in the break, from 0.
 * @param {number} [count] How many commercial slots the break has.
 * @returns {object} The placeholder entry (`placeholder`, `role`, `text`, `durationS`).
 */
function placeholderEntry(role, durationS, index, count) {
  const mmss = `${Math.floor(durationS / 60)}:${String(Math.round(durationS % 60)).padStart(2, '0')}`;
  let text;
  if (role === 'bumper') text = `BUMPER SLOT · ${mmss}`;
  else if (role === 'commercial') text = `COMMERCIAL SLOT ${index + 1} OF ${count} · ${mmss}`;
  else text = 'WE’LL BE RIGHT BACK';
  return { placeholder: true, role, text, durationS };
}

// A kids' format's generated bumper when the channel has no generated bumper length of its own.
const KIDS_BUMPER_S = 4;
// A generated promo stretches to fill a fitted break's last few seconds, within these lengths.
const GENERATED_FILL_MIN_S = 3;
const GENERATED_FILL_MAX_S = 30;

let reachMemo = new WeakMap();
let reachMemoGen = -1;
let reachMemoConfig = null;

/**
 * Which fitted-break lengths a channel's pool can fill exactly (core/fit.js sizes breaks to them):
 * every total of untagged ads (and fillers, when breaks are filled with them) plus a bump-in and a
 * bump-out of the lengths the pool, the generated bumpers or the placeholder slots offer. Null when
 * exact fill is off, breaks use placeholders only, or there are no ads. Cached per channel and block
 * until config changes.
 * @param {object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @param {object} cfg The normalized fit config.
 * @returns {?Array<number>} The lengths in ms, ascending (no zero), or null.
 */
export function fitBreakReach(ch, block, cfg) {
  if (!ch || !cfg || cfg.fill === 'placeholders' || exactFillToleranceMs(ch, block) == null) return null;
  if (reachMemoGen !== S.configGeneration || reachMemoConfig !== S.config) {
    reachMemo = new WeakMap();
    reachMemoGen = S.configGeneration;
    reachMemoConfig = S.config;
  }
  const chKey = ch;
  let byBlock = reachMemo.get(chKey);
  if (!byBlock) { byBlock = new Map(); reachMemo.set(chKey, byBlock); }
  const key = `${block ? block.id : ''}|${cfg.fill}|${cfg.bumpers}|${cfg.placeholders}|${cfg.placeholderBumperSeconds}`;
  if (byBlock.has(key)) return byBlock.get(key);
  const pool = (S.config && S.config.interstitials && S.config.interstitials.pool) || [];
  const weigher = adWeigher(ch, block);
  const lengthOf = (e) => spotLengthMs(e);
  const untagged = (type) => weigher.keep(poolFor(pool, type, ch, block, [], null)).filter((e) => !e.season && lengthOf(e) > 0);
  const middle = [...untagged('commercial'), ...(cfg.fill === 'fillers' ? untagged('filler') : [])];
  let result = null;
  if (middle.length) {
    const capMs = 20 * 60 * 1000;
    const units = (ms) => Math.round(ms / 500);
    const mid = new Uint8Array(units(capMs) + 1);
    reachableLengths(middle, capMs, lengthOf).forEach((ms) => { mid[units(ms)] = 1; });
    const bumperUnits = (type, side) => {
      if (!cfg.bumpers) return [0];
      const lens = new Set(untagged(type).map((e) => units(lengthOf(e))));
      const generated = generatedBumpers(ch, block);
      if (generated && generated[side]) lens.add(units(generated.durationS * 1000));
      if (!lens.size && cfg.placeholders && cfg.placeholderBumperSeconds >= MIN_FIT_BREAK_S) lens.add(units(cfg.placeholderBumperSeconds * 1000));
      return lens.size ? [...lens] : [0];
    };
    const ins = bumperUnits('adBreakIn', 'in');
    const outs = bumperUnits('adBreakOut', 'out');
    const total = new Uint8Array(mid.length);
    for (let t = 1; t < mid.length; t += 1) {
      if (!mid[t]) continue;
      for (const a of ins) for (const b of outs) { const u = t + a + b; if (u < total.length) total[u] = 1; }
    }
    result = [];
    for (let u = 1; u < total.length; u += 1) if (total[u]) result.push(u * 500);
    // The lengths a station ID in the break can be (a format's station ID break): the pool's IDs with a
    // file, or the generated one.
    const ids = untagged('channelId').filter((e) => e.file).map(lengthOf);
    result.idMs = ids.length ? [...new Set(ids)] : [channelIdTextDurationS(ch, block) * 1000];
  }
  byBlock.set(key, result);
  return result;
}

// core/fit.js asks for these when it sizes a fitted channel's breaks.
setBreakReachProvider(fitBreakReach);

/**
 * Whether a handpicked ad leads this fitted break. Fitted breaks are found one at a time by the
 * clock, so the hourly limit is kept by share: with N breaks an hour and an "at most" of M, an ad
 * leads a break when a hash of (ad, break start) falls in the first M of N. Pure in its inputs.
 * @param {object} entry The handpicked entry.
 * @param {?object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @param {object} cfg The channel's fit config.
 * @param {string} seedKey The break's seed.
 * @param {number} windowStart When the break starts, in ms.
 * @returns {boolean} True when it leads.
 */
function handpickedLeadsHere(entry, ch, block, cfg, seedKey, windowStart) {
  const max = Number(entry.airsMaxPerHour != null ? entry.airsMaxPerHour : airingSetting('commercials-handpicked-max', ch, block));
  if (!(max > 0)) return true; // every break it fits
  const perHour = Math.max(1, Math.round((Number(cfg.breaksPerHalfHour) || 1) * 2));
  if (max >= perHour) return true;
  return hashString(`${seedKey}:lead:${entry.id}:${Math.floor(windowStart / 60000)}`) % perHour < max;
}

/**
 * Fills one fitted break, [windowStart, windowEnd), end to end: a bump-in, as many
 * pool commercials as fit, a bump-out, and placeholder slots for whatever the
 * pool can't cover ('placeholders' fill uses only placeholders, to show where
 * ads and bumpers would go). Pure in (pool, channel, seedKey, window).
 * @param {Array<object>} pool The ad-pool entries.
 * @param {object} ch The channel.
 * @param {?object} block The schedule block airing, or null.
 * @param {object} cfg The channel's fit config (core/fit.js).
 * @param {string} seedKey Seed that makes the picks repeatable for this break.
 * @param {number} windowStart When the break starts, in ms.
 * @param {number} windowEnd When the break ends, in ms.
 * @param {object} tags `{ in, comm, out }`: the tag lists each pick matches, the same way the
 *   channel's own breaks would pick them (see fitBreakAt).
 * @returns {Array<object>} The break's segments in order (`type`, `entry`, `windowStart`, `windowEnd`).
 */
function buildFitPod(pool, ch, block, cfg, seedKey, windowStart, windowEnd, tags, shape = {}) {
  const segments = [];
  const usePool = cfg.fill !== 'placeholders';
  const weigher = adWeigher(ch, block);
  const totalS = (windowEnd - windowStart) / 1000;
  const durOf = (entry) => entryDurationS(entry, 0) + entryWaitMs(entry) / 1000;
  const fits = (entry, roomS) => { const d = durOf(entry); return d > 0 && d <= roomS + 1e-6; };

  // Bumpers first, so the commercials know how much room is left between them.
  let inPick = null;
  let outPick = null;
  if (cfg.bumpers) {
    const roomS = totalS / 3;
    if (usePool) {
      const inEntry = pickDeterministic(weigher.keep(poolFor(pool, 'adBreakIn', ch, block, tags.in)).filter((e) => fits(e, roomS)), `${seedKey}:in`, 0, weigher.weight);
      const outEntry = pickDeterministic(weigher.keep(poolFor(pool, 'adBreakOut', ch, block, tags.out)).filter((e) => e !== inEntry && fits(e, roomS)), `${seedKey}:out`, 0, weigher.weight);
      if (inEntry) inPick = { type: 'adBreakIn', entry: inEntry, durS: durOf(inEntry) };
      if (outEntry) outPick = { type: 'adBreakOut', entry: outEntry, durS: durOf(outEntry) };
    }
    // Generated bumpers come before placeholder slots: they're real airings.
    const generated = generatedBumpers(ch, block);
    if (generated && generated.durationS <= roomS) {
      if (!inPick && generated.in) inPick = { type: 'adBreakIn', entry: generatedBumperEntry('in', generated.durationS), durS: generated.durationS };
      if (!outPick && generated.out) outPick = { type: 'adBreakOut', entry: generatedBumperEntry('out', generated.durationS), durS: generated.durationS };
    }
    // A kids' format (docs/design/20 C3): "we'll be right back" bumpers on both sides of every break,
    // generated when the pool has none, before a placeholder would be used.
    if (cfg.kidsBumpers) {
      const kidsS = Math.min(roomS, generated ? generated.durationS : KIDS_BUMPER_S);
      if (kidsS >= MIN_FIT_BREAK_S) {
        if (!inPick) inPick = { type: 'adBreakIn', entry: generatedBumperEntry('in', kidsS), durS: kidsS };
        if (!outPick) outPick = { type: 'adBreakOut', entry: generatedBumperEntry('out', kidsS), durS: kidsS };
      }
    }
    const placeholderS = Math.min(cfg.placeholderBumperSeconds, roomS);
    if (cfg.placeholders && placeholderS >= MIN_FIT_BREAK_S) {
      if (!inPick) inPick = { type: 'fitPlaceholder', entry: placeholderEntry('bumper', placeholderS), durS: placeholderS };
      if (!outPick) outPick = { type: 'fitPlaceholder', entry: placeholderEntry('bumper', placeholderS), durS: placeholderS };
    }
  }
  // A format's station ID rides the break after the program: a pool ID that fits, else the channel's
  // generated one. It airs last, before the bump-out.
  let idPick = null;
  if (shape.stationId) {
    const roomS = totalS / 3;
    const poolId = pickDeterministic(weigher.keep(poolFor(pool, 'channelId', ch, block, [])).filter((e) => e.file && fits(e, roomS)), `${seedKey}:id`, 0, weigher.weight);
    const textS = channelIdTextDurationS(ch, block);
    if (poolId) idPick = { type: 'channelId', entry: poolId, durS: durOf(poolId) };
    else if (textS <= roomS) idPick = { type: 'channelId', entry: generatedBumperEntry('ident', textS), durS: textS };
  }
  // Exact fill: when the bumpers picked would leave a middle no combination of ads can fill, try
  // other bumper pairs (pool ones that fit, in a seeded order) and keep the first that leaves an exact
  // middle (docs/design/19 §14). The same break always tries the same pairs.
  const toleranceMs = usePool ? exactFillToleranceMs(ch, block) : null;
  const kinds = cfg.fill === 'fillers' ? ['filler', 'commercial'] : ['commercial'];
  const listOf = (kind) => weigher.keep(inSeason(poolFor(pool, kind, ch, block, kind === 'filler' ? [] : tags.comm), windowStart, ch, block));
  if (toleranceMs != null && cfg.bumpers) {
    const middleCands = [...new Set(kinds.flatMap(listOf))];
    if (middleCands.length) {
      const reach = reachableLengths(middleCands, windowEnd - windowStart, (e) => durOf(e) * 1000);
      const exactWith = (a, b) => {
        const mid = windowEnd - windowStart - (a ? a.durS * 1000 : 0) - (b ? b.durS * 1000 : 0) - (idPick ? idPick.durS * 1000 : 0);
        if (mid < 0) return false;
        let best = 0;
        for (const r of reach) { if (r <= mid + 1) best = r; else break; }
        return mid - best <= toleranceMs + 250;
      };
      if (!exactWith(inPick, outPick)) {
        const roomS = totalS / 3;
        const rotate = (list) => { if (!list.length) return list; const k = hashString(`${seedKey}:bumpers`) % list.length; return [...list.slice(k), ...list.slice(0, k)]; };
        const ins = rotate(weigher.keep(poolFor(pool, 'adBreakIn', ch, block, tags.in)).filter((e) => fits(e, roomS))).map((e) => ({ type: 'adBreakIn', entry: e, durS: durOf(e) }));
        const outs = rotate(weigher.keep(poolFor(pool, 'adBreakOut', ch, block, tags.out)).filter((e) => fits(e, roomS))).map((e) => ({ type: 'adBreakOut', entry: e, durS: durOf(e) }));
        const inOptions = [inPick, ...ins].filter(Boolean).slice(0, 12);
        const outOptions = [outPick, ...outs].filter(Boolean).slice(0, 12);
        search: for (const a of inOptions) {
          for (const b of outOptions) {
            if (a.entry === b.entry || !exactWith(a, b)) continue;
            inPick = a;
            outPick = b;
            break search;
          }
        }
      }
    }
  }
  let cursor = windowStart;
  const push = (type, entry, durS) => {
    segments.push({ type, entry, windowStart: cursor, windowEnd: cursor + durS * 1000 });
    cursor += durS * 1000;
  };
  if (inPick) push(inPick.type, inPick.entry, inPick.durS);
  const middleEnd = windowEnd - (outPick ? outPick.durS * 1000 : 0) - (idPick ? idPick.durS * 1000 : 0);
  // The kids' ad limit: ads may fill only this much of the middle; the rest goes to generated promos.
  const adEnd = shape.adMaxMs != null ? Math.min(middleEnd, cursor + shape.adMaxMs) : middleEnd;

  if (usePool) {
    // A fitted break can be minutes long; an ad never repeats inside one, so
    // a small pool leaves placeholder slots rather than the same spot on a loop.
    const used = new Set();
    // "Fill breaks with: shorts and music videos": the pool's filler entries first, then ads.
    if (toleranceMs != null) {
      // Filled to the second (core/ad-fill.js): the fillers and ads whose lengths add up to the
      // break. A handpicked ad leads about as often as its hourly limit allows.
      const lists = kinds.map((kind) => ({ kind, list: listOf(kind) }));
      const kindOf = new Map();
      lists.forEach(({ kind, list }) => list.forEach((e) => { if (!kindOf.has(e)) kindOf.set(e, kind); }));
      const candidates = [...kindOf.keys()];
      const fill = fillToLength(candidates, adEnd - cursor, {
        lengthOf: (e) => durOf(e) * 1000, weightOf: weigher.weight, seed: `${seedKey}:${windowStart}`, toleranceMs,
        lead: candidates.filter((e) => weigher.lead(e) && handpickedLeadsHere(e, ch, block, cfg, seedKey, windowStart)),
      });
      const order = { filler: 0, commercial: 1 };
      // With local time in the break, the station's own ads (tied to this channel) air last, in it.
      const ownLast = (e) => (shape.localMs && e.channelAffinity === ch.number ? 1 : 0);
      fill.picks
        .map((e, k) => ({ e, k }))
        .sort((a, b) => (order[kindOf.get(a.e)] - order[kindOf.get(b.e)]) || (ownLast(a.e) - ownLast(b.e)) || (a.k - b.k))
        .forEach(({ e }) => push(kindOf.get(e), e, durOf(e)));
      // A few seconds the ads can't make up go to a generated network promo of exactly that length,
      // when the channel airs generated spots, before falling back to a placeholder.
      const leftS = (middleEnd - cursor) / 1000;
      const generatedOn = !!(settingFor('commercials-auto-promos', { ch, block, config: S.config || {} }) || generatedBumpers(ch, block));
      if (generatedOn && leftS >= GENERATED_FILL_MIN_S && leftS <= GENERATED_FILL_MAX_S && fill.picks.length) {
        push('commercial', generatedBumperEntry('promo', leftS), leftS);
      }
    } else {
      kinds.forEach((kind) => {
        for (let slot = 0; slot < 64; slot++) {
          const roomS = (middleEnd - cursor) / 1000;
          const candidates = listOf(kind).filter((e) => fits(e, roomS) && !used.has(e));
          const entry = pickDeterministic(candidates, `${seedKey}:${kind}`, slot, weigher.weight);
          if (!entry) break;
          used.add(entry);
          push(kind, entry, durOf(entry));
        }
      });
    }
  }
  // Time the kids' ad limit keeps from ads: the network's own promos, in spots of up to 30 s.
  if (shape.adMaxMs != null) {
    while ((middleEnd - cursor) / 1000 >= GENERATED_FILL_MIN_S) {
      const spotS = Math.min(GENERATED_FILL_MAX_S, (middleEnd - cursor) / 1000);
      push('commercial', generatedBumperEntry('promo', spotS), spotS);
    }
  }
  // Whatever the pool couldn't fill.
  const leftS = (middleEnd - cursor) / 1000;
  if (leftS >= MIN_FIT_BREAK_S) {
    if (cfg.placeholders) {
      const count = Math.max(1, Math.ceil(leftS / cfg.placeholderSpotSeconds - 1e-6));
      for (let i = 0; i < count; i++) {
        const d = i < count - 1 ? cfg.placeholderSpotSeconds : (middleEnd - cursor) / 1000;
        push('fitPlaceholder', placeholderEntry('commercial', d, i, count), d);
      }
    } else {
      push('fitPlaceholder', placeholderEntry('filler', leftS), leftS);
    }
  }
  cursor = Math.max(cursor, middleEnd);
  // The station's local time: the spots in the last `localMs` before the station ID (docs/design/20 C3).
  if (shape.localMs) {
    let left = shape.localMs;
    for (let k = segments.length - 1; k >= 0 && left > 0; k -= 1) {
      const seg = segments[k];
      if (seg.type === 'adBreakIn') break;
      if (seg.type !== 'commercial' && seg.type !== 'filler' && seg.type !== 'fitPlaceholder') continue;
      seg.local = true;
      left -= seg.windowEnd - seg.windowStart;
    }
  }
  if (idPick) push(idPick.type, idPick.entry, idPick.durS);
  if (outPick) push(outPick.type, outPick.entry, outPick.durS);
  // Traffic (core/traffic.js): which same-length ad fills each spot of the fitted break.
  if (poolHasTraffic(pool) && segments.some((seg) => seg.type === 'commercial')) {
    const ads = listOf('commercial');
    const spots = segments.map((seg) => {
      const durMs = seg.windowEnd - seg.windowStart;
      const sec = Math.round(durMs / 1000);
      return { ...seg, durMs, lead: !!seg.lead, options: seg.type === 'commercial' ? ads.filter((e) => Math.round(spotLengthMs(e) / 1000) === sec && !weigher.lead(e)) : null };
    });
    let at = windowStart;
    const booked = trafficPass(ch, block, spots, windowStart, shape.rating || null, seedKey, 0);
    booked.forEach((seg) => { seg.windowStart = at; seg.windowEnd = at + seg.durMs; at += seg.durMs; delete seg.durMs; delete seg.options; if (!seg.lead) delete seg.lead; });
    segments.splice(0, segments.length, ...booked);
  }
  // Float rounding: the last segment always ends exactly on the break's end.
  if (segments.length) segments[segments.length - 1].windowEnd = windowEnd;
  return segments;
}

// fitBreakAt's built breaks, reset when config changes (CLAUDE.md, "Config mutation").
let fitPodMemo = new Map();
let fitPodMemoGen = -1;
let fitPodMemoConfig = null;

/**
 * The fitted break segment airing at atMs on a fitted source, or null. Each
 * segment carries fit: true, which tells playback (breaks.js) that the break
 * is already in the schedule, so no lost time is credited back afterwards.
 * @param {object} ch The channel.
 * @param {object} source The fitted active source.
 * @param {number} atMs The instant, in ms.
 * @param {Array<object>} pool The ad-pool entries.
 * @param {?object} [knownPos] The source position at atMs, when the caller already has it.
 * @returns {?object} The segment airing, with the whole break's start, end and segments, or null.
 */
function fitBreakAt(ch, source, atMs, pool, knownPos) {
  const pos = knownPos || computeSourcePosition(source, atMs, { ignoreContentLost: true });
  if (!pos || !pos.fitAt || pos.fitAt.kind !== 'break') return null;
  const fileStartMs = atMs - pos.offset * 1000;
  const windowStart = fileStartMs + pos.fitAt.segAirStart * 1000;
  const windowEnd = fileStartMs + pos.fitAt.segAirEnd * 1000;
  if (windowEnd - windowStart < MIN_FIT_BREAK_S * 1000) return null;
  const bs = boundarySlot(source, atMs, pos);
  const fileTags = effectiveContentTags(ch, pos.file);
  // The channel's own ad policy (a flow's pod step, a preset, a block) says
  // which tags its ads and bumpers carry; the fitted break picks the same ones.
  const cc = resolveActiveCommercials(ch, atMs, fileTags).commercials || {};
  const tags = {
    in: firstNonEmpty(cc.bumpInTags, cc.midBumpInTags, fileTags),
    comm: firstNonEmpty(cc.commercialTags, cc.midCommercialTags, fileTags),
    out: firstNonEmpty(cc.bumpOutTags, cc.midBumpOutTags, fileTags),
  };
  const seedKey = `fit:${ch.number}:${bs ? bs.ordinal : 0}:${pos.fitAt.index}`;
  // One fitted break is looked up many times while it airs (every boundary check, the guide);
  // it's the same break each time, so it's built once per config change.
  const shape = {
    stationId: !!pos.fitAt.stationId,
    adMaxMs: pos.fitAt.adMaxS != null ? pos.fitAt.adMaxS * 1000 : null,
    localMs: pos.fitAt.localS ? pos.fitAt.localS * 1000 : 0,
    // The program's rating, for ads booked only in some ratings (traffic, core/traffic.js).
    rating: (pos.file && pos.file.rating) || ch.rating || null,
  };
  const memoKey = `${ch.number}|${source.block ? source.block.id : ''}|${seedKey}|${windowStart}|${windowEnd}|${tags.in}|${tags.comm}|${tags.out}|${shape.stationId}|${shape.adMaxMs}|${shape.localMs}|${shape.rating}`;
  if (fitPodMemoGen !== S.configGeneration || fitPodMemoConfig !== S.config) {
    fitPodMemo = new Map();
    fitPodMemoGen = S.configGeneration;
    fitPodMemoConfig = S.config;
  }
  let segments = fitPodMemo.get(memoKey);
  if (!segments) {
    segments = buildFitPod(pool, ch, source.block, source.fit, seedKey, windowStart, windowEnd, tags, shape);
    if (fitPodMemo.size > 2000) fitPodMemo.clear();
    fitPodMemo.set(memoKey, segments);
  }
  const seg = segments.find((s) => atMs >= s.windowStart && atMs < s.windowEnd);
  if (!seg) return null;
  return {
    type: seg.type, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd,
    fit: true, fitBreakStart: windowStart, fitBreakEnd: windowEnd, segments,
  };
}

// ---------- Shows pause for breaks (the break plan) ----------
// Left to itself, a break here is laid OVER the content timeline: the schedule
// keeps the program running underneath the ads, and only live playback, by
// crediting each break's length back (S.contentLostMs), makes the show resume
// where it stopped. Anything that reads the schedule fresh — a time-machine
// jump, tuning in, the guide — then finds the program minutes further on
// after every break, as if it had kept playing during the ads.
//
// With PROGRAMMING › AD BREAKS › "Shows pause for ad breaks" on (the
// default), every source that isn't fitted to time slots gets a break plan
// instead: each file is swapped for a copy whose `duration` is its AIR time
// (program plus its own breaks) and whose `fit` is a plan in core/fit.js's
// shape (segments of program, sped-up credits and break), so the same
// machinery fitted channels use — computeSourcePosition's fitAt/contentOffset,
// seekOffsetOf, playback holding the picture through a break — puts the ads
// in the schedule. Every break kind tied to the program goes in the plan: the
// commercial cadence in any timing mode (every N minutes counted in program
// time from the loop start for 'interval'), flow steps, pre/post pods, a
// file's up-next ident and its tag-forced pre/post roll. Breaks tied to the
// clock instead (station IDs, trivia, promos, sweeps, sign-off/on,
// preemption, the premiere jingle) stay laid over the program, and are also
// not credited back live, so live playback and the schedule never disagree.
//
// A plan is a pure function of the file list and config, never of which pass
// through the loop is airing, so each break is the same length every time and
// the position stays a single modulo. Variety comes back at airing time:
// plannedSegments swaps each spot for another eligible one of the same length
// to the second, seeded by when the break airs.
//
// A channel with a block that changes ads by the clock (an ad override on a
// block other than the airing source's own) can't be planned per file, so it
// keeps the overlay model.

/**
 * PROGRAMMING › AD BREAKS › "Shows pause for ad breaks" (default on),
 * which a channel (PROGRAMMING › AD BREAKS) or a schedule block can turn on or off for
 * itself: pauseForBreaks 'on' | 'off' | unset (follow the next level up).
 * @param {?object} ch The channel.
 * @param {?object} block The schedule block airing, or null.
 * @returns {boolean} True when shows pause for their breaks.
 */
export function breaksPauseProgram(ch, block) {
  for (const owner of [block, ch]) {
    const own = owner && owner.pauseForBreaks;
    if (own === 'on') return true;
    if (own === 'off') return false;
  }
  const cm = (S.config && S.config.commercials) || {};
  return cm.pauseForBreaks !== false;
}

// PROGRAMMING › AD BREAKS › "Keep breaks from a show's start and end":
// how close a planned break may sit to either edge before it moves onto that
// edge. 0 leaves every break where its cadence put it.
export const PLAN_EDGE_SNAP_DEFAULT_S = 60;
/**
 * How close, in seconds, a planned break may sit to a show's start or end before it moves onto
 * that edge (commercials.breakEdgeSeconds, 0-300), or the channel's or block's own.
 * @param {?object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @returns {number} The snap distance in seconds.
 */
function planEdgeSnapS(ch, block) {
  const raw = airingSetting('commercials-break-edge', ch, block);
  const v = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(v) && v >= 0 ? Math.min(300, v) : PLAN_EDGE_SNAP_DEFAULT_S;
}

/**
 * PROGRAMMING › AD BREAKS › "Ad variety": which other spots a planned
 * break may swap in when it airs again. 'same' (default) takes spots of the
 * same length to the second; 'shorter' also takes spots up to
 * adVarietySeconds shorter (the rest of the slot is held on black, breaks.js);
 * 'off' plays the planned spots every time. Never a longer spot: a planned
 * break's length is part of when everything after it airs.
 * A channel or block can set its own (PROGRAMMING › AD BREAKS).
 * @param {?object} ch The channel config.
 * @param {?object} block The schedule block airing, or null.
 * @returns {{mode: string, shorterS: number}} The variety mode and how much shorter a swap may be, in seconds.
 */
function adVarietyRule(ch, block) {
  const variety = airingSetting('commercials-ad-variety', ch, block);
  const mode = variety === 'off' || variety === 'shorter' ? variety : 'same';
  const n = Number(airingSetting('commercials-ad-variety-seconds', ch, block));
  return { mode, shorterS: Number.isFinite(n) && n > 0 ? Math.min(15, n) : 3 };
}

let planCacheGen = -1;
let planCaches = new WeakMap(); // channel -> WeakMap(files array -> { blockId, files })

/**
 * The source with its break plan applied, or unchanged (fitted, switched off,
 * nothing to plan, or ads that vary by the clock). Cached per channel object
 * and file list, thrown away when S.configGeneration moves on (CLAUDE.md,
 * "Config mutation").
 * @param {?object} ch The channel.
 * @param {?object} source The active source.
 * @returns {?object} A copy of the source with planned files and `breakPlan: true`, or the source itself.
 */
export function applyBreakPlan(ch, source) {
  if (!ch || !source || source.fit || !source.anchor || !source.files || !source.files.length) return source;
  if (!breaksPauseProgram(ch, source.block)) return source;
  if ((ch.blocks || []).some((b) => b && b.commercials && b !== source.block)) return source;
  if (S.configGeneration !== planCacheGen) {
    planCaches = new WeakMap();
    planCacheGen = S.configGeneration;
  }
  let perChannel = planCaches.get(ch);
  if (!perChannel) {
    perChannel = new WeakMap();
    planCaches.set(ch, perChannel);
  }
  const blockId = source.block ? source.block.id : null;
  // A daily/weekly run builds a fresh one-file list on every lookup, so a lone
  // file is the key there; every lookup then gets the same planned copy.
  const cacheKey = source.files.length === 1 ? source.files[0] : source.files;
  let hit = cacheKey && typeof cacheKey === 'object' ? perChannel.get(cacheKey) : null;
  if (!hit || hit.blockId !== blockId) {
    hit = { blockId, files: planFiles(ch, source) };
    if (cacheKey && typeof cacheKey === 'object') perChannel.set(cacheKey, hit);
  }
  return { ...source, files: hit.files, breakPlan: true };
}

/**
 * A channel's own file list as it airs (each file at its air length, breaks
 * included), for code that measures the loop itself, like re-anchoring a
 * changed playlist (library/reanchor.js). Unchanged when nothing is planned.
 * @param {?object} ch The channel.
 * @param {?Array<object>} files The channel's files.
 * @returns {?Array<object>} The files as they air.
 */
export function airFilesFor(ch, files) {
  if (!files || !files.length) return files;
  return applyBreakPlan(ch, { files, anchor: (ch && ch.anchor) || 1, key: -1, block: null }).files;
}

/**
 * A file's program length in seconds, or 0 when it is missing or not a positive number.
 * @param {?object} file The playlist file.
 * @returns {number} The duration in seconds.
 */
function planDurationS(file) {
  const d = Number(file && file.duration);
  return Number.isFinite(d) && d > 0 ? d : 0;
}

/**
 * One spot of a pod or window as the plan stores it: `{ type, label, entry, durMs, swaps }`.
 * `alts` (the entries the pick came from) become `swaps` when planFile files the spot
 * (varietySwaps), since which may swap in depends on the channel's and block's ad variety.
 * @param {string} type The pool entry type.
 * @param {string} [label] 'pre' or 'post' for a boundary pod, else undefined.
 * @param {object} entry The entry picked.
 * @param {number} durMs The spot's planned length, in ms.
 * @param {Array<object>} [alts] The entries the pick came from.
 * @returns {object} The plan reference.
 */
function planRef(type, label, entry, durMs, alts) {
  return { type, label, entry, durMs, alts: alts || null };
}

/**
 * The other eligible entries that may air in a planned spot's place (adVarietyRule), or null.
 * @param {{mode: string, shorterS: number}} rule The ad variety rule for the channel and block.
 * @param {object} ref The plan reference (planRef), with its `alts`.
 * @returns {?Array<object>} The swaps (the spot itself among them), or null for none.
 */
function varietySwaps(rule, ref) {
  if (rule.mode === 'off') return null;
  const { entry, durMs } = ref;
  const sec = Math.round(durMs / 1000);
  const fits = (e) => {
    const ms = entryDurationS(e, 0) * 1000 + entryWaitMs(e);
    if (Math.round(ms / 1000) === sec) return true;
    return rule.mode === 'shorter' && ms > 0 && ms <= durMs && durMs - ms <= rule.shorterS * 1000;
  };
  const swaps = (ref.alts || []).filter((e) => e === entry || fits(e));
  return swaps.length > 1 ? swaps : null;
}

/**
 * A built pod's segments as plan references (planRef), skipping any of zero length.
 * @param {?object} pod The pod from buildPod, or null.
 * @param {string} [label] 'pre' or 'post' for a boundary pod.
 * @returns {Array<object>} The plan references, in order.
 */
function podRefs(pod, label) {
  if (!pod) return [];
  return pod.segments
    .filter((s) => s.windowEnd > s.windowStart)
    .map((s) => Object.assign(planRef(s.type, label, s.entry, s.windowEnd - s.windowStart, s.alts), s.lead ? { lead: true } : {}));
}

/**
 * Every file of the source swapped for its planned copy.
 * @param {object} ch The channel.
 * @param {object} source The active source.
 * @returns {Array<object>} The planned files (a file with no length stays as is).
 */
function planFiles(ch, source) {
  const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
  const files = source.files;
  const block = source.block;
  const memo = new Map();
  const lookup = (type, tags, timing) => {
    const key = `${type}|${(tags || []).join(',')}|${timing || ''}`;
    let list = memo.get(key);
    if (!list) {
      list = poolFor(pool, type, ch, block, tags, timing);
      memo.set(key, list);
    }
    return list;
  };
  const forcedPool = pool.filter((e) => e.type === 'commercial' && e.contentTiming && e.contentTags && e.contentTags.length);
  let loopStartS = 0; // program seconds before this file in one pass of the loop
  let loopAirS = 0; // air seconds before it (computeSourcePosition's own running sum)
  return files.map((file, i) => {
    const d = planDurationS(file);
    const startS = loopStartS;
    loopStartS += d;
    if (d <= 0) {
      loopAirS += file.duration || 0;
      return file;
    }
    const plan = planFile(ch, block, pool, lookup, forcedPool, files, file, i, d, startS);
    plan.loopAirStartS = loopAirS;
    loopAirS += plan.slotS;
    return { ...file, duration: plan.slotS, fit: plan };
  });
}

/**
 * When a planned file's current airing started, from its fixed place in the
 * loop rather than from the instant asked about, so every lookup inside one
 * airing returns exactly the same windows (playback keys a break on its start).
 * @param {object} source The active source.
 * @param {object} pos The source position at atMs.
 * @param {number} atMs The instant, in ms.
 * @returns {number} When the airing started, in ms.
 */
function planFileStartMs(source, pos, atMs) {
  const plan = pos.file.fit;
  if (!plan || plan.loopAirStartS == null) return atMs - pos.offset * 1000;
  const cycles = Math.round(((atMs - source.anchor) / 1000 - pos.elapsed) / pos.total);
  return source.anchor + (cycles * pos.total + plan.loopAirStartS) * 1000;
}

// ---------- The plan as a pipeline (docs/design/19 G6) ----------
// A file's plan is built by CONTRIBUTORS, in order, that each add pods at program positions
// (ctx.addAt), then SHAPERS that adjust what was added. Each pod's position also passes through
// the POSITION SHAPERS as it is added. The order is part of the schedule (pods are numbered and
// seeded in the order they're added), so new steps go where they belong in these lists, and
// the golden check over generated configs must stay identical for anything that isn't meant to
// change what airs.

/**
 * The commercial cadence: interval, every N minutes, set points, a flow, or pre/post pods.
 * @param {object} ctx The plan context (planFile).
 */
function planCadence(ctx) {
  const { cc, ch, block, pool, seedKey, i, d, startS, tags, bs, file, podOpts, addAt, lookup } = ctx;
  if (!cc || cc.enabled === false) return;
  // An act from a recording aired with fresh ads keeps the tape's own breaks (planRecordedBreak).
  if (file.recordedBreakS != null) return;
  const timing = cc.timing || 'interval';
  if (timing === 'interval') {
    const intervalS = Math.max(1, cc.intervalMinutes || (S.config.commercials && S.config.commercials.intervalMinutes) || 10) * 60;
    for (let k = Math.ceil(startS / intervalS - 1e-9); k * intervalS < startS + d - 1e-6; k++) {
      const pod = buildPod(pool, ch, block, seedKey, k, 0, cc.podMin, cc.podMax, tags, podOpts());
      addAt(k * intervalS - startS, podRefs(pod));
    }
  } else if (timing === 'everyNMinutes') {
    const intervalMs = Math.max(1, cc.intervalMinutes || (S.config.commercials && S.config.commercials.intervalMinutes) || 10) * 60000;
    for (const slot of midSlots(bs, file, { everyMs: intervalMs }, { ch, block })) {
      const pod = buildPod(pool, ch, block, seedKey, i * 1000 + slot.index, 0, cc.podMin, cc.podMax, tags, podOpts());
      addAt(slot.startMs / 1000, podRefs(pod));
    }
  } else if (timing === 'breakpoints') {
    for (const { index: bi, startMs } of midSlots(bs, file, { percents: sortedPercents(cc.breakpoints) }, { ch, block })) {
      const podStep = (cc.adPodSteps && cc.adPodSteps[bi]) || cc;
      const pod = buildPod(pool, ch, block, seedKey, i * 1000 + bi, 0,
        podStep.podMin != null ? podStep.podMin : cc.podMin, podStep.podMax != null ? podStep.podMax : cc.podMax, tags, podOpts({
          inTags: firstNonEmpty(podStep.bumpInTags, cc.bumpInTags),
          commTags: firstNonEmpty(podStep.commercialTags, cc.commercialTags),
          outTags: firstNonEmpty(podStep.bumpOutTags, cc.bumpOutTags),
        }));
      addAt(startMs / 1000, podRefs(pod));
    }
  } else if (timing === 'flow') {
    planFlow(ch, block, pool, lookup, cc, seedKey, file, i, tags, bs, addAt, podOpts);
  } else {
    // 'pre' / 'post' / 'both': the pods between the previous file and this one.
    if (timing === 'post' || timing === 'both') addAt(0, podRefs(buildPod(pool, ch, block, seedKey, i * 2, 0, cc.podMin, cc.podMax, tags, podOpts({ targetTiming: 'post' })), 'post'));
    if (timing === 'pre' || timing === 'both') addAt(0, podRefs(buildPod(pool, ch, block, seedKey, i * 2 + 1, 0, cc.podMin, cc.podMax, tags, podOpts({ targetTiming: 'pre' })), 'pre'));
  }
}

/**
 * Tag-forced post-roll (for the file before this one) and pre-roll (for this one).
 * @param {object} ctx The plan context (planFile).
 */
function planTagRoll(ctx) {
  const { forcedPool, files, i, ch, tags, addAt } = ctx;
  if (!forcedPool.length) return;
  const prev = files[(i - 1 + files.length) % files.length];
  const prevTags = (prev && prev.tags) || [];
  const postEntries = forcedPool.filter((e) => (e.contentTiming === 'post' || e.contentTiming === 'both') && e.contentTags.some((t) => prevTags.includes(t)));
  const preEntries = forcedPool.filter((e) => (e.contentTiming === 'pre' || e.contentTiming === 'both') && e.contentTags.some((t) => tags.includes(t)));
  const post = pickDeterministic(postEntries, `tagPost:${ch.number}`, i);
  if (post) addAt(0, [planRef('commercial', 'post', post, entryDurationS(post, 0) * 1000 + entryWaitMs(post), postEntries)]);
  const pre = pickDeterministic(preEntries, `tagPre:${ch.number}`, i);
  if (pre) addAt(0, [planRef('commercial', 'pre', pre, entryDurationS(pre, 0) * 1000 + entryWaitMs(pre), preEntries)]);
}

/**
 * A video up-next ident between programs.
 * @param {object} ctx The plan context (planFile).
 */
function planUpNext(ctx) {
  const { pool, ch, block, i, tags, lookup, addAt } = ctx;
  const upNext = windowFor(pool, 'upNext', ch, block, `upNext:${ch.number}:plan`, i, 0, 0, tags, null, lookup);
  if (upNext && upNext.windowEnd > upNext.windowStart) addAt(0, [planRef('upNext', undefined, upNext.entry, upNext.windowEnd, upNext.alts)]);
}

/**
 * A station ID "between programs": in the schedule, so the show waits for it.
 * @param {object} ctx The plan context (planFile).
 */
function planBetweenStationId(ctx) {
  const { pool, ch, block, i, tags, lookup, addAt } = ctx;
  if (!(stationIdIntervalMs(ch, block) && stationIdTiming(ch, block) === 'between')) return;
  const win = windowFor(pool, 'channelId', ch, block, `channelId:${ch.number}:plan`, i, 0, 0, tags, null, lookup);
  if (win && win.entry && win.entry.file && win.windowEnd > win.windowStart) addAt(0, [planRef('channelId', undefined, win.entry, win.windowEnd, win.alts)]);
  else {
    const textS = channelIdTextDurationS(ch, block);
    addAt(0, [planRef('channelId', undefined, generatedBumperEntry('ident', textS), textS * 1000, null)]);
  }
}

/**
 * A trivia card "between programs".
 * @param {object} ctx The plan context (planFile).
 */
function planBetweenTrivia(ctx) {
  const { pool, ch, block, i, tags, lookup, addAt } = ctx;
  if (!(triviaIntervalMs(ch, block) && triviaTiming(ch, block) === 'between')) return;
  const win = windowFor(pool, 'trivia', ch, block, `trivia:${ch.number}:plan`, i, 0, triviaDurationS(ch, block), tags, null, lookup);
  if (win && win.windowEnd > win.windowStart) addAt(0, [planRef('trivia', undefined, win.entry, win.windowEnd - win.windowStart, null)]);
}

/**
 * A recording aired "with fresh ads" (docs/design/20 C13.5): after each of its acts, a break the length
 * of the one that followed it on the tape, filled from the pool to that length.
 * @param {object} ctx The plan context (planFile).
 */
function planRecordedBreak(ctx) {
  const lengthS = Number(ctx.file.recordedBreakS);
  if (!(lengthS > 0)) return;
  const pod = buildPod(ctx.pool, ctx.ch, ctx.block, `${ctx.seedKey}:recorded`, ctx.i, 0, 0, 0, ctx.tags, ctx.podOpts({ fillS: lengthS }));
  if (pod) ctx.addAt(ctx.d, podRefs(pod));
}

// What adds pods to a file's plan, in order (each is `run(ctx)`).
export const PLAN_CONTRIBUTORS = [
  { id: 'cadence', run: planCadence },
  { id: 'tag-roll', run: planTagRoll },
  { id: 'up-next', run: planUpNext },
  { id: 'between-station-id', run: planBetweenStationId },
  { id: 'between-trivia', run: planBetweenTrivia },
  { id: 'recorded-break', run: planRecordedBreak },
];

// What moves a pod's program position as it is added, in order (each is `at(atS, ctx)` → atS).
export const PLAN_POSITION_SHAPERS = [
  // Never past the end of the program body (the credits start, or the end).
  { id: 'clamp-to-body', at: (atS, ctx) => Math.min(atS, ctx.bodyEndS) },
  // "First break no earlier than": a cold open stays whole; the break moves to that minute.
  { id: 'first-break', at: (atS, ctx) => (atS > 0 && atS < ctx.firstBreakS && ctx.firstBreakS < ctx.bodyEndS ? ctx.firstBreakS : atS) },
  // A break too close to the program's start or end moves onto that edge (a program-time
  // cadence can otherwise land seconds from the end).
  { id: 'edge-snap', at: (atS, ctx) => (atS < ctx.edgeS ? 0 : (ctx.bodyEndS - atS < ctx.edgeS ? ctx.bodyEndS : atS)) },
];

// What adjusts the plan once every contributor has run, in order (each is `run(ctx)`).
export const PLAN_SHAPERS = [
  { id: 'handpicked-limits', run: limitHandpicked },
  { id: 'ad-cap', run: (ctx) => capAdMinutes(ctx.ch, ctx.block, ctx.d, ctx.atStart, ctx.mids) },
];

/**
 * Keeps handpicked ads (core/ad-weights.js) to their hourly limits, and any ad with its own traffic
 * "per hour" to that, counted per hour of program time in one pass of the loop: past "at most", the
 * spot is swapped for a same-length ad
 * from the same pick (or left out when there's none); short of "at least", a same-length ad is
 * swapped for it. An ad's own limits win over the channel's and block's.
 * @param {object} ctx The plan context (planFile).
 */
function limitHandpicked(ctx) {
  const pods = [{ atS: 0, refs: ctx.atStart }, ...ctx.mids.slice().sort((a, b) => a.atS - b.atS)];
  const refs = pods.flatMap((pod) => pod.refs.map((ref) => ({ ref, hour: Math.floor((ctx.startS + pod.atS) / 3600) })));
  const limit = (entry, own, id) => Number(entry[own] != null ? entry[own] : airingSetting(id, ctx.ch, ctx.block)) || 0;
  const sameLength = (a, b) => Math.round(spotLengthMs(a) / 1000) === Math.round(b / 1000);
  const counts = new Map();
  const key = (hour, entry) => `${hour}|${entry.id != null ? entry.id : ''}|${spotLengthMs(entry)}`;
  // At most: a handpicked ad's limit, and any ad's own "per hour" (traffic, docs/design/20 C6).
  refs.forEach(({ ref, hour }) => {
    if (!ref.entry || (!ref.lead && !(Number(ref.entry.perHour) > 0))) return;
    const k = key(hour, ref.entry);
    const n = (counts.get(k) || 0) + 1;
    const max = ref.lead ? limit(ref.entry, 'airsMaxPerHour', 'commercials-handpicked-max') : Number(ref.entry.perHour);
    if (!(max > 0) || n <= max) { counts.set(k, n); return; }
    const inPod = new Set(refs.filter((r) => r.ref.pod === ref.pod).map((r) => r.ref.entry));
    const options = (ref.limitAlts || []).filter((e) => !inPod.has(e) && !ctx.weigher.lead(e) && sameLength(e, ref.durMs));
    const alt = pickDeterministic(options, `${ctx.seedKey}:limit:${ref.pod}`, hour, ctx.weigher.weight);
    if (alt) {
      ref.entry = alt;
      ref.lead = false;
      ref.swaps = varietySwaps(ctx.variety, { entry: alt, durMs: ref.durMs, alts: options });
    } else {
      ref.drop = true;
    }
  });
  // At least: a handpicked ad seen in a pick's alternatives, short of its minimum in an hour, takes a
  // same-length spot.
  refs.forEach(({ ref, hour }) => {
    if (ref.lead || ref.drop || ref.type !== 'commercial' || !ref.limitAlts) return;
    const want = ref.limitAlts.find((e) => ctx.weigher.lead(e) && sameLength(e, ref.durMs)
      && (counts.get(key(hour, e)) || 0) < limit(e, 'airsMinPerHour', 'commercials-handpicked-min'));
    if (!want) return;
    counts.set(key(hour, want), (counts.get(key(hour, want)) || 0) + 1);
    ref.entry = want;
    ref.lead = true;
    ref.swaps = null;
  });
  pods.forEach((pod) => {
    const kept = pod.refs.filter((r) => !r.drop);
    kept.forEach((r) => { delete r.limitAlts; });
    pod.refs.splice(0, pod.refs.length, ...kept);
  });
  for (let k = ctx.mids.length - 1; k >= 0; k -= 1) if (!ctx.mids[k].refs.length) ctx.mids.splice(k, 1);
}

/**
 * One file's plan: the contributors in PLAN_CONTRIBUTORS add pods (breaks at its start first: the
 * commercial cadence's boundary pods, then tag-forced roll, the up-next ident, and station IDs and
 * trivia between programs; mid-show breaks at their program positions), each position passing
 * through PLAN_POSITION_SHAPERS, then PLAN_SHAPERS adjust the result. A position inside the
 * sped-up credits moves to where the credits start.
 * @param {object} ch The channel.
 * @param {?object} block The schedule block airing, or null.
 * @param {Array<object>} pool The ad-pool entries.
 * @param {Function} lookup The memoized poolFor, called with `(type, tags, timing)`.
 * @param {Array<object>} forcedPool The commercials forced before or after content by its tags.
 * @param {Array<object>} files The source's files.
 * @param {object} file The file being planned.
 * @param {number} i The file's index in `files`.
 * @param {number} d The file's length in seconds.
 * @param {number} startS Program seconds before this file in one pass of the loop.
 * @returns {object} The plan in core/fit.js's shape (assemblePlan).
 */
function planFile(ch, block, pool, lookup, forcedPool, files, file, i, d, startS) {
  const tags = effectiveContentTags(ch, file);
  const { commercials: cc, key } = commercialsForPlan(ch, block, tags);
  const credits = creditsSpeedupFor(ch, file, block);
  const useCredits = credits && credits.rate > 1 && credits.leadS < d ? credits : null;
  const ctx = {
    ch, block, pool, lookup, forcedPool, files, file, i, d, startS, tags, cc,
    // Not seeded by block: a break's length is part of when everything after it
    // airs, so the same files in a different block (an "Only this day" copy) must
    // plan the same breaks. Which spots play still varies per airing (plannedSegments).
    seedKey: `commercial:${ch.number}:${typeof key === 'string' && key.startsWith('preset:') ? key : 'plan'}`,
    bodyEndS: useCredits ? d - useCredits.leadS : d,
    edgeS: planEdgeSnapS(ch, block),
    firstBreakS: Math.max(0, Number(airingSetting('commercials-first-break', ch, block)) || 0) * 60,
    variety: adVarietyRule(ch, block),
    weigher: adWeigher(ch, block),
    traffic: poolHasTraffic(pool),
    // A file's slot in program time, for midSlots (which works in ms from a start).
    bs: { ordinal: i, fileStartMs: 0, fileEndMs: d * 1000 },
    podOpts: (extra) => ({ ...(extra || {}), lookup }),
    atStart: [],
    mids: [],
  };
  let podSeq = 0; // each addAt is one pod (or window); breaks.js and tests can tell them apart
  ctx.addAt = (atS, refs) => {
    if (!refs.length) return;
    const pod = podSeq++;
    refs.forEach((r) => {
      r.pod = pod;
      r.swaps = varietySwaps(ctx.variety, r);
      // Handpicked ads (core/ad-weights.js) stay put, and never swap into another spot's place.
      if (r.lead) r.swaps = null;
      else if (r.swaps && r.swaps.some((e) => e !== r.entry && ctx.weigher.lead(e))) {
        r.swaps = r.swaps.filter((e) => e === r.entry || !ctx.weigher.lead(e));
        if (r.swaps.length < 2) r.swaps = null;
      }
      if (r.alts && r.type === 'commercial') r.limitAlts = r.alts; // for the handpicked limits; removed by them
      // The same-length ads traffic may swap in at airing (core/traffic.js), only when the pool books by traffic.
      if (r.alts && r.type === 'commercial' && ctx.traffic) {
        const sec = Math.round(r.durMs / 1000);
        const same = r.alts.filter((e) => Math.round(spotLengthMs(e) / 1000) === sec && !ctx.weigher.lead(e));
        if (same.length > 1) r.trafficAlts = same;
      }
      delete r.alts;
    });
    const at = PLAN_POSITION_SHAPERS.reduce((pos, shaper) => shaper.at(pos, ctx), atS);
    if (at <= 0) ctx.atStart.push(...refs);
    else ctx.mids.push({ atS: at, refs });
  };
  PLAN_CONTRIBUTORS.forEach((step) => step.run(ctx));
  PLAN_SHAPERS.forEach((step) => step.run(ctx));
  return assemblePlan(d, ctx.atStart, ctx.mids, useCredits);
}

/**
 * "Commercial minutes per hour, at most" (PROGRAMMING › AD BREAKS): in a file's plan, ads past the cap for
 * its length are left out, in airing order; a pod left with no ads loses its bumpers too.
 * @param {?object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @param {number} d The file's length, in seconds.
 * @param {Array<object>} atStart The refs before the file (changed in place).
 * @param {Array<{atS: number, refs: Array<object>}>} mids The mid-show pods (changed in place).
 */
function capAdMinutes(ch, block, d, atStart, mids) {
  const perHour = Math.max(0, Number(airingSetting('commercials-ad-cap', ch, block)) || 0);
  if (!perHour) return;
  let allowance = perHour * 60000 * Math.max(1, d / 3600);
  const trim = (refs) => {
    const kept = refs.filter((r) => {
      if (r.type !== 'commercial') return true;
      if (r.durMs <= allowance) { allowance -= r.durMs; return true; }
      allowance = 0;
      return false;
    });
    // Bumpers around a pod with no ads left go too.
    const pods = new Set(kept.filter((r) => r.type === 'commercial').map((r) => r.pod));
    return kept.filter((r) => r.type !== 'adBreakIn' && r.type !== 'adBreakOut' ? true : pods.has(r.pod));
  };
  const startKept = trim(atStart);
  atStart.splice(0, atStart.length, ...startKept);
  mids.sort((a, b) => a.atS - b.atS).forEach((m) => { m.refs = trim(m.refs); });
  for (let k = mids.length - 1; k >= 0; k -= 1) if (!mids[k].refs.length) mids.splice(k, 1);
}

/**
 * Adds a flow's steps between episodes, then its mid-show cadence, to a file's plan — the same
 * selection resolveBreakAt's overlay path makes, with the file's place in one
 * pass of the loop (i) where that path uses its global ordinal.
 * @param {object} ch The channel.
 * @param {?object} block The schedule block airing, or null.
 * @param {Array<object>} pool The ad-pool entries.
 * @param {Function} lookup The memoized poolFor.
 * @param {object} cc The resolved commercial settings (the flow).
 * @param {string} seedKey Seed that makes the picks repeatable.
 * @param {object} file The file being planned.
 * @param {number} i The file's index in one pass of the loop.
 * @param {string[]} tags The file's content tags.
 * @param {object} bs The file's slot in program time, for midSlots.
 * @param {Function} addAt Adds plan references at a program position, called with `(atS, refs)`.
 * @param {Function} podOpts Builds buildPod's options with the lookup included.
 */
function planFlow(ch, block, pool, lookup, cc, seedKey, file, i, tags, bs, addAt, podOpts) {
  const cycleLen = Math.max(1, cc.segmentCount || 1);
  const isLastInCycle = i % cycleLen === cycleLen - 1;
  const groups = [];
  if (cc.hasPost && !isLastInCycle) groups.push({ slotIndex: i * 2, label: 'post', steps: cc.postSteps });
  if (cc.hasPre) groups.push({ slotIndex: i * 2 + 1, label: 'pre', steps: cc.preSteps });
  if (cc.hasCycleEnd && isLastInCycle) groups.push({ slotIndex: i * 2, label: 'post', steps: cc.cycleEndSteps });
  for (const group of groups) {
    const steps = group.steps || [];
    const usedSteps = noRepeatSetting('noRepeatInterstitials', ch, block) ? new Set() : null;
    for (let si = 0; si < steps.length; si++) {
      const step = steps[si];
      if (step.type === 'adPod') {
        const pod = buildPod(pool, ch, block, seedKey, group.slotIndex * 100 + si, 0,
          step.podMin || cc.podMin || 1, step.podMax || cc.podMax || 1, tags, podOpts({
            inTags: firstNonEmpty(step.bumpInTags, cc.bumpInTags),
            commTags: firstNonEmpty(step.commercialTags, cc.commercialTags),
            outTags: firstNonEmpty(step.bumpOutTags, cc.bumpOutTags),
            targetTiming: group.label,
          }));
        addAt(0, podRefs(pod, group.label));
        continue;
      }
      if (step.type === 'contentSegment') continue;
      const poolType = normalizeFlowStepType(step.type);
      const stepTags = step.tags && step.tags.length ? step.tags : tags;
      const typesToTry = poolType === 'ident' ? ['adBreakIn', 'adBreakOut'] : [poolType];
      const fallbackDurationS = poolType === 'localAvail' ? LOCAL_AVAIL_DURATION_S : 0;
      let win = null;
      for (const t of typesToTry) {
        win = windowFor(pool, t, ch, block, `${seedKey}:${group.label}:${si}`, group.slotIndex * 100 + si, 0, fallbackDurationS, stepTags, usedSteps, lookup);
        if (win) break;
      }
      if (!win) continue;
      if (usedSteps) usedSteps.add(win.entry);
      if (win.windowEnd > win.windowStart) addAt(0, [planRef(win.entry ? win.entry.type : poolType, group.label, win.entry, win.windowEnd, win.alts)]);
    }
  }
  if (!cc.hasMid) return;
  const inTags = firstNonEmpty(cc.midBumpInTags, cc.bumpInTags);
  const commTags = firstNonEmpty(cc.midCommercialTags, cc.commercialTags);
  const outTags = firstNonEmpty(cc.midBumpOutTags, cc.bumpOutTags);
  if (cc.midTiming === 'everyNMinutes' && cc.midIntervalMinutes) {
    for (const slot of midSlots(bs, file, { everyMs: Math.max(1, cc.midIntervalMinutes) * 60000 }, { ch, block })) {
      const pod = buildPod(pool, ch, block, seedKey, i * 1000 + slot.index, 0, cc.midPodMin || cc.podMin, cc.midPodMax || cc.podMax, tags, podOpts({ inTags, commTags, outTags }));
      addAt(slot.startMs / 1000, podRefs(pod));
    }
    return;
  }
  for (const { index: bi, startMs } of midSlots(bs, file, { percents: sortedPercents(cc.breakpoints) }, { ch, block })) {
    // Same legacy-breakpoint rule as the overlay path: only an auto-derived
    // breakpoint (segmentCount 0) borrows the same-index pod step's settings.
    const podStep = (!cc.segmentCount && cc.adPodSteps && cc.adPodSteps[bi]) || {};
    const pod = buildPod(pool, ch, block, seedKey, i * 1000 + bi, 0,
      podStep.podMin != null ? podStep.podMin : (cc.midPodMin || cc.podMin),
      podStep.podMax != null ? podStep.podMax : (cc.midPodMax || cc.podMax), tags, podOpts({
        inTags: firstNonEmpty(podStep.bumpInTags, inTags),
        commTags: firstNonEmpty(podStep.commercialTags, commTags),
        outTags: firstNonEmpty(podStep.bumpOutTags, outTags),
      }));
    addAt(startMs / 1000, podRefs(pod));
  }
}

/**
 * The plan in core/fit.js's shape (mode 'breaks'): program segments at normal
 * speed, a break segment per run of breaks (its `refs` are the pods in order),
 * and the sped-up credits last when END CREDITS applies.
 * @param {number} d The file's length in seconds.
 * @param {Array<object>} atStart Plan references for the break before the program.
 * @param {Array<object>} mids Mid-show breaks, each `{ atS, refs }`.
 * @param {?object} credits The END CREDITS speed-up (`{ leadS, rate }`), or null.
 * @returns {object} The plan.
 */
function assemblePlan(d, atStart, mids, credits) {
  const segments = [];
  let air = 0;
  let content = 0;
  let index = 0;
  let breakS = 0;
  const pushBreak = (refs) => {
    const len = refs.reduce((sum, r) => sum + r.durMs, 0) / 1000;
    if (len <= 0.001) return;
    segments.push({ kind: 'break', airStart: air, airEnd: air + len, contentAt: content, index: index++, refs });
    air += len;
    breakS += len;
  };
  const pushContent = (to) => {
    if (to <= content + 1e-9) return;
    segments.push({ kind: 'content', airStart: air, airEnd: air + (to - content), contentStart: content, rate: 1 });
    air += to - content;
    content = to;
  };
  pushBreak(atStart);
  mids.sort((a, b) => a.atS - b.atS);
  for (let m = 0; m < mids.length; m++) {
    // Breaks at the same program position play back to back as one break.
    const refs = mids[m].refs.slice();
    while (m + 1 < mids.length && mids[m + 1].atS - mids[m].atS < 0.001) refs.push(...mids[++m].refs);
    pushContent(mids[m].atS);
    pushBreak(refs);
  }
  const bodyEnd = credits ? d - credits.leadS : d;
  pushContent(bodyEnd);
  if (credits) {
    const len = credits.leadS / credits.rate;
    segments.push({ kind: 'credits', airStart: air, airEnd: air + len, contentStart: content, rate: credits.rate });
    air += len;
    content = d;
  }
  return {
    mode: 'breaks',
    slotS: air,
    contentS: d,
    airS: air - breakS,
    trimmed: false,
    savedS: credits ? credits.leadS - credits.leadS / credits.rate : 0,
    rateBody: 1,
    rateCredits: credits ? credits.rate : 1,
    creditsAtS: credits ? bodyEnd : null,
    breakS,
    segments,
  };
}

/**
 * The break segments airing for one planned break that starts at breakStart:
 * the plan's pods back to back at their planned lengths, each spot swapped for
 * another of the same length (to the second), seeded by when the break airs
 * so the same break differs from one airing to the next. A spot is never
 * swapped for one already in this break.
 * @param {object} ch The channel.
 * @param {object} seg The plan's break segment (its `refs` and `index`).
 * @param {number} breakStart When this airing of the break starts, in ms.
 * @param {number} breakEnd When it ends, in ms.
 * @param {?object} [block] The block airing, for its own ad levels.
 * @returns {Array<object>} The segments (`type`, `label`, `pod`, `entry`, `windowStart`, `windowEnd`).
 */
function plannedSegments(ch, seg, breakStart, breakEnd, block = null, rating = null) {
  const out = [];
  const used = new Set(seg.refs.map((r) => r.entry));
  const airing = Math.floor(breakStart / 1000);
  // A handpicked ad stays where the plan put it, and nothing else swaps into a handpicked ad's
  // place or into one set to Never here (core/ad-weights.js).
  const weigher = adWeigher(ch, block);
  // "Only in-season ads" during this block: a year-round ad never swaps in.
  const seasonMode = block ? airingSetting('block-ad-season', ch, block, breakStart) : 'normal';
  const onlySeasonal = seasonMode === 'only';
  let cursor = breakStart;
  seg.refs.forEach((ref, j) => {
    let entry = ref.entry;
    const seasonal = ref.entry && !entryAirsOn(ref.entry, breakStart, ch);
    if ((ref.swaps || seasonal) && !ref.lead && !(ref.entry && weigher.lead(ref.entry))) {
      const options = (ref.swaps || [ref.entry]).filter((e) => (e === ref.entry || (!used.has(e) && !weigher.lead(e))) && entryAirsOn(e, breakStart, ch)
        && (!onlySeasonal || e.season));
      // "In-season ads first": a year-round ad swaps in only when no in-season one can.
      if (seasonMode === 'first' && options.some((e) => e.season)) options.splice(0, options.length, ...options.filter((e) => e.season));
      const pick = pickDeterministic(options, `swap:${ch.number}:${seg.index}:${j}`, airing, weigher.weight);
      if (pick && pick !== ref.entry) {
        used.delete(ref.entry);
        used.add(pick);
        entry = pick;
      }
    }
    out.push({ type: ref.type, label: ref.label, pod: ref.pod, entry, windowStart: cursor, windowEnd: cursor + ref.durMs, durMs: ref.durMs, lead: !!ref.lead, options: ref.trafficAlts });
    cursor += ref.durMs;
  });
  const booked = trafficPass(ch, block, out, breakStart, rating, `swap:${ch.number}:${seg.index}`, airing);
  // Lengths never change; a spot booked first or last moves, so the windows are laid out again.
  let at = breakStart;
  booked.forEach((s) => { s.windowStart = at; s.windowEnd = at + s.durMs; at += s.durMs; delete s.durMs; delete s.lead; delete s.options; });
  if (booked.length) booked[booked.length - 1].windowEnd = breakEnd;
  return booked;
}

// One generated network promo per length, so a lookup of the same break returns the same entry.
const unsoldPromos = new Map();

/**
 * The traffic rules for a channel and block at a break's time (PROGRAMMING › AD BREAKS › Traffic, or the
 * channel's, block's or daypart's own).
 * @param {?object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @param {number} atMs The break's start.
 * @returns {{separate: boolean, windowMin: number, unsold: string}} The rules.
 */
export function trafficRulesFor(ch, block, atMs) {
  const win = Number(airingSetting('traffic-separation-window', ch, block, atMs));
  return {
    separate: airingSetting('traffic-separate', ch, block, atMs) !== false,
    windowMin: Number.isFinite(win) && win > 0 ? win : 0,
    unsold: String(airingSetting('traffic-unsold', ch, block, atMs) || 'psa-promo'),
  };
}

/**
 * A break's spots after traffic (core/traffic.js bookBreak), when the pool has any traffic fields; as
 * they are otherwise. Pure: the break's time, the program's rating and the config decide it.
 * @param {object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @param {Array<object>} spots `{ type, entry, durMs, lead, options }` in break order.
 * @param {number} atMs The break's start.
 * @param {?string} rating The program's rating.
 * @param {string} seedKey Seeds the swaps.
 * @param {number} slot The pick's slot number.
 * @returns {Array<object>} The spots.
 */
function trafficPass(ch, block, spots, atMs, rating, seedKey, slot) {
  const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
  if (!poolHasTraffic(pool)) return spots;
  const weigher = adWeigher(ch, block);
  const sameLength = (e, durMs) => Math.round(spotLengthMs(e) / 1000) === Math.round(durMs / 1000);
  return bookBreak(spots, trafficRulesFor(ch, block, atMs), { ch, config: S.config, atMs, rating }, {
    pick: (list, salt) => pickDeterministic(weigher.keep(list), `${seedKey}:${salt}`, slot, weigher.weight),
    psaFor: (durMs, ok) => {
      const list = poolEntriesOfType(pool, 'commercial').filter((e) => e.category === 'psa' && sameLength(e, durMs) && ok(e)
        && (e.channelAffinity === 'any' || e.channelAffinity === ch.number));
      return pickDeterministic(list, `${seedKey}:psa`, slot) || null;
    },
    promoFor: (durMs) => {
      const durS = Math.round(durMs / 1000);
      if (!(durS > 0)) return null;
      if (!unsoldPromos.has(durS)) unsoldPromos.set(durS, generatedBumperEntry('promo', durS));
      return unsoldPromos.get(durS);
    },
  });
}

/**
 * The planned break segment airing at atMs, or null. Carries fit: true (it's
 * in the schedule, so nothing is credited back live, breaks.js) and planned:
 * true (the Q key skips it by moving the view forward, breaks.js), plus the
 * whole break's start/end and segments.
 * @param {object} ch The channel.
 * @param {object} source The planned active source.
 * @param {number} atMs The instant, in ms.
 * @param {?object} [knownPos] The source position at atMs, when the caller already has it.
 * @returns {?object} The segment airing, or null.
 */
function planBreakAt(ch, source, atMs, knownPos) {
  const pos = knownPos || computeSourcePosition(source, atMs, { ignoreContentLost: true });
  if (!pos || !pos.file || !pos.file.fit || pos.file.fit.mode !== 'breaks') return null;
  // Decided on the break windows themselves (fixed instants, planFileStartMs),
  // not on pos.fitAt: the position's own float rounding can put the exact
  // first millisecond of a break a hair inside the program before it.
  const fileStartMs = planFileStartMs(source, pos, atMs);
  let seg = null;
  let breakStart = 0;
  let breakEnd = 0;
  for (const s of pos.file.fit.segments) {
    if (s.kind !== 'break') continue;
    breakStart = fileStartMs + s.airStart * 1000;
    breakEnd = fileStartMs + s.airEnd * 1000;
    if (atMs >= breakStart && atMs < breakEnd) {
      seg = s;
      break;
    }
  }
  if (!seg) return null;
  const segments = plannedSegments(ch, seg, breakStart, breakEnd, source.block || null, (pos.file && pos.file.rating) || ch.rating || null);
  if (!segments.length) return null;
  const hit = segments.find((s) => atMs >= s.windowStart && atMs < s.windowEnd) || segments[0];
  return {
    type: hit.type, label: hit.label, entry: hit.entry, windowStart: hit.windowStart, windowEnd: hit.windowEnd,
    pod: hit.pod, fit: true, planned: true, breakStart, breakEnd, segments,
  };
}

/**
 * When the program itself starts in a planned file: after its leading break.
 * @param {object} source The active source.
 * @param {?object} pos The source position at atMs.
 * @param {number} atMs The instant, in ms.
 * @returns {number} When the program starts, in ms.
 */
function planProgramStartMs(source, pos, atMs) {
  const first = pos && pos.file && pos.file.fit && pos.file.fit.segments[0];
  const fileStartMs = planFileStartMs(source, pos, atMs);
  return first && first.kind === 'break' ? fileStartMs + first.airEnd * 1000 : fileStartMs;
}

/**
 * Adds where a planned source's breaks can change: every segment edge of the
 * airing file's plan, its end (where the next file's leading break starts) and
 * every pod edge inside a planned break on screen. Exact instants: planBreakAt
 * decides on the same fixed windows, so no nudge past the edge is needed.
 * @param {object} ch The channel.
 * @param {object} source The active source.
 * @param {number} fromMs Only instants after this one are added, in ms.
 * @param {?object} pos The source position at fromMs.
 * @param {Array<number>} candidates The list the instants are pushed onto.
 */
function planCandidates(ch, source, fromMs, pos, candidates) {
  if (!pos || !pos.file || !pos.file.fit) return;
  const fileStartMs = planFileStartMs(source, pos, fromMs);
  for (const seg of pos.file.fit.segments) {
    const t = fileStartMs + seg.airStart * 1000;
    if (t > fromMs) candidates.push(t);
  }
  const fileEndMs = fileStartMs + pos.file.duration * 1000;
  if (fileEndMs > fromMs) candidates.push(fileEndMs);
  const brk = planBreakAt(ch, source, fromMs, pos);
  if (brk) brk.segments.forEach((s) => { if (s.windowStart > fromMs) candidates.push(s.windowStart); });
}

// ---------- The sign-off sequence (docs/design/19 §9) ----------

// How long the closing (and the good-morning) message stays up.
const SIGNOFF_MESSAGE_S = 10;
// The tone's level, from its setting: −24, −18 and −12 dBFS as a gain (−12 is the most it plays).
export const SIGNOFF_TONE_GAIN = { quiet: 0.063, medium: 0.126, loud: 0.251 };

/**
 * The classic sign-off (or sign-on) as segments in time: the message, an anthem from the pool, the test
 * pattern; or ('media') the channel's own Sign-off (Sign-on) clips from the pool in their order, then the pattern. A sign-off ends exactly at the boundary; a sign-on starts at it and runs the other way (pattern,
 * anthem, message). Null for the plain card (the setting's default), so nothing changes unless it's chosen.
 * @param {object} ch The channel.
 * @param {?object} block The block airing.
 * @param {number} boundaryMs The broadcast day's edge.
 * @param {string} which 'signOff' or 'signOn'.
 * @returns {?Array<{type: string, phase: string, entry: ?object, windowStart: number, windowEnd: number, tone?: object}>}
 *   The segments in time order, or null.
 */
export function signOffSequence(ch, block, boundaryMs, which = 'signOff') {
  const style = String(airingSetting(which === 'signOff' ? 'signoff-style' : 'signon-style', ch, block, boundaryMs) || 'card');
  if (style === 'card') return null;
  const pool = (S.config && S.config.interstitials && S.config.interstitials.pool) || [];
  const parts = [];
  if (style === 'media') {
    // The person's own clips (pool type signOff or signOn for this channel), in their ORDER IN SEQUENCE,
    // then the pool's order; with none, the closing message stands in.
    const clips = poolFor(pool, which, ch, block, [])
      .map((entry) => ({ entry, i: pool.indexOf(entry) }))
      .sort((a, b) => (Number(a.entry.sequenceOrder) || Infinity) - (Number(b.entry.sequenceOrder) || Infinity) || a.i - b.i)
      .map(({ entry }) => ({ phase: 'clip', entry, durMs: entryDurationS(entry, 0) * 1000 }))
      .filter((p) => p.durMs > 0);
    parts.push(...(clips.length ? clips : [{ phase: 'message', entry: null, durMs: SIGNOFF_MESSAGE_S * 1000 }]));
  } else {
    parts.push({ phase: 'message', entry: null, durMs: SIGNOFF_MESSAGE_S * 1000 });
  }
  if (style === 'classic' || style === 'media') {
    if (style === 'classic' && airingSetting('signoff-anthem', ch, block, boundaryMs) !== false) {
      const anthems = poolFor(pool, 'anthem', ch, block, []);
      const anthem = anthems.length ? pickDeterministic(anthems, `anthem:${ch.number}`, Math.floor(boundaryMs / 86400000)) : null;
      if (anthem && entryDurationS(anthem, 0) > 0) parts.push({ phase: 'anthem', entry: anthem, durMs: entryDurationS(anthem, 0) * 1000 });
    }
    const minutes = Math.max(0, Math.min(30, Number(airingSetting('signoff-pattern-minutes', ch, block, boundaryMs)) || 0));
    if (minutes > 0) {
      const tone = airingSetting('signoff-tone', ch, block, boundaryMs) !== false
        ? { pitch: Number(airingSetting('signoff-tone-pitch', ch, block, boundaryMs)) || 1000, gain: SIGNOFF_TONE_GAIN[airingSetting('signoff-tone-level', ch, block, boundaryMs)] || SIGNOFF_TONE_GAIN.quiet }
        : null;
      parts.push({ phase: 'pattern', entry: null, durMs: minutes * 60000, ...(tone ? { tone } : {}) });
    }
  }
  // Sign-on runs the other way round: the pattern first, then the rest (your own clips keep their order).
  const ordered = which === 'signOff' ? parts : [...parts.filter((p) => p.phase === 'pattern'), ...parts.filter((p) => p.phase === 'clip'), ...parts.filter((p) => p.phase === 'anthem'), ...parts.filter((p) => p.phase === 'message')];
  const total = ordered.reduce((sum, p) => sum + p.durMs, 0);
  let at = which === 'signOff' ? boundaryMs - total : boundaryMs;
  return ordered.map(({ durMs, ...p }) => {
    const seg = { type: which, ...p, windowStart: at, windowEnd: at + durMs };
    at += durMs;
    return seg;
  });
}

// ---------- Carried breaks: a network and its affiliates (docs/design/19 §5) ----------

/**
 * A break on a channel that is carrying another: with "ads come from this channel's own pool" the pod's
 * commercial time is refilled from this channel's own ads to the same length (so the network's next show
 * starts on time); with "station IDs are the carried channel's" this channel's own IDs give way to the
 * network's.
 * @param {object} ch The affiliate.
 * @param {object} source Its source (carried: `simulcast` set).
 * @param {?object} brk The break breakAtSource found.
 * @param {number} atMs The instant.
 * @returns {?object} The break to air.
 */
function carriedBreak(ch, source, brk, atMs) {
  const block = source.block || null;
  let out = brk;
  if (airingSetting('carry-ids', ch, block, atMs) === 'carried') {
    if (out && out.type === 'channelId') out = null;
    if (!out) {
      const other = channelByNumber(Number(source.simulcast));
      const theirs = other ? breakAtSource(other, source, atMs) : null;
      if (theirs && theirs.type === 'channelId') out = theirs;
    }
  }
  if (out && out.segments && airingSetting('carry-ads', ch, block, atMs) === 'own') out = localizeCarriedPod(ch, block, out, atMs);
  return out;
}

/**
 * Refills a carried pod's commercial run from the affiliate's own pool to the second (core/ad-fill.js), seeded
 * by the pod's start so every lookup inside it agrees. A remainder the ads can't make goes to a generated network
 * promo. Bumpers and IDs in the pod stay as they are.
 * @param {object} ch The affiliate.
 * @param {?object} block Its carry block, or null (overnight).
 * @param {object} brk The carried break (with its pod's `segments`).
 * @param {number} atMs The instant.
 * @returns {object} The break, from the refilled pod.
 */
function localizeCarriedPod(ch, block, brk, atMs) {
  const isAd = (x) => x && (x.type === 'commercial' || x.type === 'fitPlaceholder');
  const segs = brk.segments.slice().sort((a, b) => a.windowStart - b.windowStart);
  const out = [];
  let i = 0;
  const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
  const own = poolFor(pool, 'commercial', ch, block, []);
  while (i < segs.length) {
    if (!isAd(segs[i])) { out.push(segs[i]); i += 1; continue; }
    const from = segs[i].windowStart;
    let to = segs[i].windowEnd;
    let j = i + 1;
    while (j < segs.length && isAd(segs[j]) && Math.abs(segs[j].windowStart - to) < 5) { to = segs[j].windowEnd; j += 1; }
    const fill = fillToLength(own, to - from, { lengthOf: (e) => entryDurationS(e, 0) * 1000, seed: `local:${ch.number}:${Math.round(from)}`, toleranceMs: 500 });
    let cursor = from;
    fill.picks.forEach((e) => {
      const ms = entryDurationS(e, 0) * 1000;
      out.push({ type: 'commercial', entry: e, windowStart: cursor, windowEnd: cursor + ms, local: true });
      cursor += ms;
    });
    if (to - cursor >= 500) out.push({ type: 'commercial', entry: generatedBumperEntry('promo', Math.round((to - cursor) / 100) / 10), windowStart: cursor, windowEnd: to, local: true });
    else if (out.length && cursor < to) out[out.length - 1] = { ...out[out.length - 1], windowEnd: to };
    i = j;
  }
  const seg = out.find((x) => atMs >= x.windowStart && atMs < x.windowEnd) || out[out.length - 1];
  return { ...brk, type: seg.type, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd, segments: out, ...(seg.local ? { local: true } : {}) };
}

/**
 * Is a break showing on this channel at this exact instant? Checks
 * commercial (per its resolved timing mode), channelId, trivia, then upNext,
 * in that order — first one whose window contains atMs wins (two break
 * types are never meant to overlap in practice: they're spaced by
 * intervalMinutes/content-boundaries, not by design against each other, but
 * a fixed priority order keeps behavior well-defined on paper either way).
 * Returns null when nothing is airing at atMs (including "no content
 * scheduled at all," e.g. an empty channel).
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {?object} The break showing ({ type, entry, windowStart, windowEnd, and sometimes label
 *   }), or null for content.
 */
export function resolveBreakAt(ch, atMs) {
  const source = resolveActiveSource(ch, atMs);
  let brk = breakAtSource(ch, source, atMs);
  // Carrying another channel (an affiliate, docs/design/19 §5): its breaks keep the network's times, and may
  // carry this channel's own ads, and its station IDs may be the network's.
  if (source.simulcast != null) brk = carriedBreak(ch, source, brk, atMs);
  // On a planned source a break tied to the clock (a station ID, trivia, a
  // promo) still runs over the program, but it isn't credited back live
  // either (fit: true, breaks.js): with breaks in the schedule, any lag would
  // leave live playback out of step with the plan.
  if (brk && source.breakPlan && !brk.fit) return { ...brk, fit: true };
  return brk;
}

/**
 * The break showing on a channel at an instant, given the source already resolved for it
 * (resolveBreakAt's body). Checks preemption first, then every other break type in priority order.
 * @param {object} ch The channel config.
 * @param {object} source The active source at atMs.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {?object} The break showing, or null for content.
 */
function breakAtSource(ch, source, atMs) {
  const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
  if (!source.anchor) return null;
  const block = source.block;

  // Special-event preemption — checked before everything else below,
  // including the premiere jingle: a real special report cuts in regardless
  // of whatever else would otherwise be airing. Unlike every other break
  // type here, its window is an absolute real-clock range configured by the
  // user (S.config.preemptionWindows, setup-interstitials.js), not derived
  // from source.anchor/cadence — still a pure function of atMs, just against
  // a fixed window instead of a recurring one. See checkBreakState/
  // startBreak (playback.js) for the other half: this type must NOT set
  // S.activeBreakInterruptsContent, so content resumes via the plain,
  // un-lagged schedule position afterward instead of picking up where it
  // was paused — exactly like real broadcast TV, where the rest of the
  // world's schedule didn't wait for the preemption to end.
  const preemptionWindows = Array.isArray(S.config.preemptionWindows) ? S.config.preemptionWindows : [];
  for (const w of preemptionWindows) {
    if (!w) continue;
    if (w.channelNumber != null && w.channelNumber !== ch.number) continue;
    let windowStart;
    let windowEnd;
    let slotIndex;
    if (w.kind === 'weekly') {
      // A recurring standing window (e.g. a Sunday local-access hour) —
      // still a pure function of atMs: weekday/hour/minute/duration are
      // fixed calendar fields, no stored "which week already happened"
      // state needed. slotIndex is the week number so pickDeterministic
      // can vary the pick across occurrences if the pool has more than one
      // eligible entry.
      const match = matchesWeeklyPreemptionWindow(atMs, w);
      if (!match) continue;
      ({ windowStart, windowEnd } = match);
      slotIndex = Math.floor(windowStart / (7 * DAY_MS));
    } else {
      if (!isFinite(w.startMs) || !isFinite(w.endMs) || w.endMs <= w.startMs) continue;
      if (atMs < w.startMs || atMs >= w.endMs) continue;
      windowStart = w.startMs;
      windowEnd = w.endMs;
      slotIndex = 0;
    }
    // No matching pool entry (nothing configured, or none targets this
    // channel/block yet) — skip this window entirely rather than starting a
    // break with nothing to show, same "opt-in, no auto-synthesized content"
    // policy as localAvail above.
    const entry = pickDeterministic(poolFor(pool, 'preemption', ch, block, []), `preemption:${w.id}`, slotIndex);
    if (!entry) continue;
    return {
      type: 'preemption', entry, windowStart, windowEnd, preemptionLabel: w.label || 'SPECIAL REPORT',
    };
  }

  // A fitted channel's breaks are the ones its slot plan places (fitBreakAt
  // above). The ordinary cadence, station IDs, trivia and the rest would each
  // push the program late and undo the fit, so they don't run here.
  if (source.fit) return fitBreakAt(ch, source, atMs, pool);

  // Premiere jingle — checked next (ahead of the ordinary commercial
  // cadence below, after preemption above) since it's a rare,
  // one-day-per-block-lifetime moment that shouldn't lose out to a
  // commercial pod that happens to also start at the same instant.
  // source.anchor for a daily/weekly block is exactly
  // that day's own unlock instant (resolveDailySource, schedule.js), so it
  // doubles as this window's start with no extra lookup needed.
  if (block && isBlockPremiereDay(block, source.anchor)) {
    const eligibleJingles = eligiblePremiereJingleEntries(pool, ch, block);
    if (eligibleJingles.length) {
      const entry = pickDeterministic(eligibleJingles, `premiereJingle:${ch.number}:${block.id}`, Math.floor(source.anchor / DAY_MS));
      if (entry) {
        const durationS = entryDurationS(entry, PREMIERE_JINGLE_DURATION_S);
        const windowStart = source.anchor;
        const windowEnd = windowStart + durationS * 1000 + entryWaitMs(entry);
        if (atMs >= windowStart && atMs < windowEnd) return { type: 'premiereJingle', entry, windowStart, windowEnd };
      }
    }
  }

  // Tags (see the TITLES tab, setup-panels.js) of whichever content file is
  // airing right now — threaded into every poolFor call below so an entry's
  // optional contentTags (setup-interstitials.js) can target ads at specific
  // tagged content instead of only channel/block.
  const posNow = computeSourcePosition(source, atMs, { ignoreContentLost: true });
  const fileTags = effectiveContentTags(ch, posNow && posNow.file);

  // A planned source's commercial cadence, flow steps, up-next idents and
  // tag-forced roll are all in its plan (planBreakAt above), not run below.
  if (source.breakPlan) {
    const planned = planBreakAt(ch, source, atMs, posNow);
    if (planned) return planned;
  }

  const activeCommercials = source.breakPlan ? null : resolveActiveCommercials(ch, atMs, fileTags);
  const cc = activeCommercials && activeCommercials.commercials; // this channel's effective commercials config (block/preset override already resolved) — short name, used constantly below
  if (cc && cc.enabled !== false) {
    const timing = cc.timing || 'interval';
    // Keyed on the preset id when a preset governs (so ad selection travels
    // with the tagged show, independent of which block happens to be airing
    // it), otherwise unchanged from before presets existed — block.id or
    // 'default' — so existing configs with no presets keep picking exactly
    // the same ads they always have.
    const seedKey = `commercial:${ch.number}:${typeof activeCommercials.key === 'string' && activeCommercials.key.startsWith('preset:') ? activeCommercials.key : (block ? block.id : 'default')}`;
    if (timing === 'interval') {
      const intervalMs = Math.max(1, cc.intervalMinutes || (S.config.commercials && S.config.commercials.intervalMinutes) || 10) * 60000;
      const { slotIndex, slotStart } = intervalSlot(source.anchor, atMs, intervalMs);
      const pod = buildPod(pool, ch, block, seedKey, slotIndex, slotStart, cc.podMin, cc.podMax, fileTags);
      const seg = segmentAt(pod, atMs);
      if (seg) return { type: seg.type, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd };
    } else if (timing === 'everyNMinutes') {
      // Mid-video ad breaks — breakpoints WITHIN the currently-playing file,
      // not just at whole-file boundaries. Slots every intervalMinutes
      // starting from the file's own real start (bs.fileStartMs), skipping
      // slot 0 (the file's own start — already the domain of the boundary-
      // tied timing modes above, not a "mid-show" break) and any slot that
      // would spill past the file's real end. Needs zero changes to the
      // resume mechanism: endBreak (playback.js) already credits real
      // elapsed break time back via S.contentLostMs regardless of *why*
      // content stopped, so "resume the show where it left off" works
      // identically whether the break happened between files or mid-file.
      const bs = boundarySlot(source, atMs, posNow);
      if (bs) {
        const intervalMs = Math.max(1, cc.intervalMinutes || (S.config.commercials && S.config.commercials.intervalMinutes) || 10) * 60000;
        const slot = slotStartedBy(midSlots(bs, posNow.file, { everyMs: intervalMs }, { ch, block }), atMs);
        if (slot) {
          const pod = buildPod(pool, ch, block, seedKey, bs.ordinal * 1000 + slot.index, slot.startMs, cc.podMin, cc.podMax, fileTags);
          const seg = segmentAt(pod, atMs);
          if (seg) return { type: seg.type, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd };
        }
      }
    } else if (timing === 'flow') {
      const bs = boundarySlot(source, atMs, posNow);
      if (bs) {
        // For multi-segment flows, the cycle length is how many episodes constitute
        // one full "block" of the flow. Inter-episode steps (postSteps/interSteps)
        // fire at every boundary EXCEPT the last episode of each cycle;
        // cycleEndSteps fire only at the last episode of each cycle.
        const cycleLen = Math.max(1, cc.segmentCount || 1);
        const posInCycle = bs.ordinal % cycleLen; // 0-based position within the current cycle
        const isLastInCycle = posInCycle === cycleLen - 1;

        const flowSegsToProcess = [];
        // Inter-episode interstitials: only fire between episodes, not at the cycle end
        if (cc.hasPost && !isLastInCycle) {
          flowSegsToProcess.push({ slotIndex: bs.ordinal * 2, label: 'post', steps: cc.postSteps });
        }
        // Pre-episode steps fire at every boundary (before the next episode begins)
        if (cc.hasPre) {
          flowSegsToProcess.push({ slotIndex: bs.ordinal * 2 + 1, label: 'pre', steps: cc.preSteps });
        }
        // Cycle-end steps: only fire after the last episode of each N-episode cycle
        if (cc.hasCycleEnd && isLastInCycle) {
          flowSegsToProcess.push({ slotIndex: bs.ordinal * 2, label: 'post', steps: cc.cycleEndSteps });
        }

        let cursor = bs.fileStartMs;
        for (const segMeta of flowSegsToProcess) {
          const steps = segMeta.steps || [];
          // Interstitials already aired earlier in this flow segment.
          const usedSteps = noRepeatSetting('noRepeatInterstitials', ch, block) ? new Set() : null;
          for (let si = 0; si < steps.length; si++) {
            const step = steps[si];
            if (step.type === 'adPod') {
              // Full ad pod with its own bump-in/commercial/bump-out tags and pod size.
              const pod = buildPod(
                pool, ch, block, seedKey,
                segMeta.slotIndex * 100 + si,
                cursor,
                step.podMin || cc.podMin || 1,
                step.podMax || cc.podMax || 1,
                fileTags,
                {
                  inTags: firstNonEmpty(step.bumpInTags, cc.bumpInTags),
                  commTags: firstNonEmpty(step.commercialTags, cc.commercialTags),
                  outTags: firstNonEmpty(step.bumpOutTags, cc.bumpOutTags),
                  targetTiming: segMeta.label,
                }
              );
              if (pod) {
                const seg = segmentAt(pod, atMs);
                if (seg) return { type: seg.type, label: segMeta.label, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd };
                cursor = pod.windowEnd;
              }
            } else {
              // Bumper step (upNext, stationId, bumpIn, bumpOut, ident, promo, etc.) —
              // look up the matching pool entry by its normalized type and step tags.
              // contentSegment steps (flow markers, not real break content) are skipped.
              if (step.type === 'contentSegment') continue;
              const poolType = normalizeFlowStepType(step.type);
              const stepTags = step.tags && step.tags.length ? step.tags : fileTags;
              // 'ident' tries adBreakIn first, falls back to adBreakOut — unified bump pool
              const typesToTry = poolType === 'ident' ? ['adBreakIn', 'adBreakOut'] : [poolType];
              const fallbackDurationS = poolType === 'localAvail' ? LOCAL_AVAIL_DURATION_S : 0;
              let win = null;
              for (const t of typesToTry) {
                win = windowFor(pool, t, ch, block, `${seedKey}:${segMeta.label}:${si}`, segMeta.slotIndex * 100 + si, cursor, fallbackDurationS, stepTags, usedSteps);
                if (win) break;
              }
              if (win) {
                if (usedSteps) usedSteps.add(win.entry);
                if (atMs >= win.windowStart && atMs < win.windowEnd) {
                  return { type: win.entry ? win.entry.type : poolType, label: segMeta.label, entry: win.entry, windowStart: win.windowStart, windowEnd: win.windowEnd };
                }
                cursor = win.windowEnd;
              }
            }
          }
        }

        if (cc.hasMid) {
          if (cc.midTiming === 'everyNMinutes' && cc.midIntervalMinutes) {
            // "Every N minutes" mid-show cadence — same slot math as the
            // top-level 'everyNMinutes' commercial timing mode above, just
            // scoped to whatever content segment/file is airing right now
            // instead of being the channel's only ad cadence.
            const intervalMs = Math.max(1, cc.midIntervalMinutes) * 60000;
            const slot = slotStartedBy(midSlots(bs, posNow.file, { everyMs: intervalMs }, { ch, block }), atMs);
            if (slot) {
              const podMin = cc.midPodMin || cc.podMin;
              const podMax = cc.midPodMax || cc.podMax;
              const inTags = firstNonEmpty(cc.midBumpInTags, cc.bumpInTags);
              const commTags = firstNonEmpty(cc.midCommercialTags, cc.commercialTags);
              const outTags = firstNonEmpty(cc.midBumpOutTags, cc.bumpOutTags);
              const pod = buildPod(pool, ch, block, seedKey, bs.ordinal * 1000 + slot.index, slot.startMs, podMin, podMax, fileTags, { inTags, commTags, outTags });
              const seg = segmentAt(pod, atMs);
              if (seg) return { type: seg.type, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd };
            }
          } else {
            for (const { index: i, startMs: slotStart } of midSlots(bs, posNow.file, { percents: sortedPercents(cc.breakpoints) }, { ch, block })) {
              // A legacy auto-derived breakpoint (no explicit cadence panel
              // set, cc.segmentCount === 0 — see schedule.js's legacyBreakpoints)
              // has a same-index adPodSteps entry with its own pod settings,
              // built 1:1 from that same array. An explicit cadence-panel
              // breakpoint (segmentCount > 0) has no such correspondence —
              // cc.adPodSteps there is whichever adPod-type steps the flow's
              // own authored sequence happens to contain (e.g. the between-
              // episode pod), completely unrelated to the cadence panel's own
              // % list — so indexing into it by breakpoint position would
              // silently borrow that unrelated step's tags/pod-size instead
              // of falling through to the cadence panel's own mid* settings.
              const podStep = (!cc.segmentCount && cc.adPodSteps && cc.adPodSteps[i]) || {};
              const podMin = podStep.podMin != null ? podStep.podMin : (cc.midPodMin || cc.podMin);
              const podMax = podStep.podMax != null ? podStep.podMax : (cc.midPodMax || cc.podMax);
              const inTags = firstNonEmpty(podStep.bumpInTags, cc.midBumpInTags, cc.bumpInTags);
              const commTags = firstNonEmpty(podStep.commercialTags, cc.midCommercialTags, cc.commercialTags);
              const outTags = firstNonEmpty(podStep.bumpOutTags, cc.midBumpOutTags, cc.bumpOutTags);
              const pod = buildPod(pool, ch, block, seedKey, bs.ordinal * 1000 + i, slotStart, podMin, podMax, fileTags, { inTags, commTags, outTags });
              const seg = segmentAt(pod, atMs);
              if (seg) return { type: seg.type, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd };
            }
          }
        }
      }
    } else if (timing === 'breakpoints') {
      // Explicit % positions through the currently-playing file (cc.breakpoints,
      // e.g. [20, 50, 80]) instead of a fixed N-minute cadence — this is what
      // lets an ad preset line breaks up with a show's actual structure (two
      // 11-minute cartoon episodes back to back might want a break only at
      // the midpoint, a 2-hour movie might want four evenly-spread breaks)
      // rather than wall-clock timing that ignores it. Each breakpoint gets
      // its own pod, keyed by its index so a pod's contents stay stable
      // regardless of how many other breakpoints exist.
      const bs = boundarySlot(source, atMs, posNow);
      if (bs) {
        for (const { index: i, startMs: slotStart } of midSlots(bs, posNow.file, { percents: sortedPercents(cc.breakpoints) }, { ch, block })) {
          const podStep = (cc.adPodSteps && cc.adPodSteps[i]) || cc;
          const podMin = podStep.podMin != null ? podStep.podMin : cc.podMin;
          const podMax = podStep.podMax != null ? podStep.podMax : cc.podMax;
          const inTags = firstNonEmpty(podStep.bumpInTags, cc.bumpInTags);
          const commTags = firstNonEmpty(podStep.commercialTags, cc.commercialTags);
          const outTags = firstNonEmpty(podStep.bumpOutTags, cc.bumpOutTags);
          const pod = buildPod(pool, ch, block, seedKey, bs.ordinal * 1000 + i, slotStart, podMin, podMax, fileTags, { inTags, commTags, outTags });
          const seg = segmentAt(pod, atMs);
          if (seg) return { type: seg.type, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd };
        }
      }
    } else {
      // 'pre'/'post'/'both' don't shift content, so "after show K ends" and
      // "before show K+1 starts" are the same instant — the two pods just
      // play back to back starting there when both are requested, sharing
      // one boundary-ordinal-derived seed key so a standalone 'pre' or
      // 'post' picks the same pod 'both' would.
      //
      // Anchored to bs.fileStartMs, not bs.fileEndMs — fileEndMs is always
      // in the *future* relative to whatever atMs computed it (it's "when
      // the file atMs is currently inside of will end"), so a break window
      // built from it can only ever be satisfied by exact floating-point
      // equality, which real polling essentially never hits (confirmed via
      // a live test: this made upNext/pre/post never fire in practice).
      // fileStartMs = atMs - offset*1000 is always <= atMs by construction,
      // so it correctly anchors "how long ago did the most recent boundary
      // pass" regardless of how far re-querying has drifted past it.
      const bs = boundarySlot(source, atMs, posNow);
      if (bs) {
        const segments = [];
        if (timing === 'post' || timing === 'both') segments.push({ slotIndex: bs.ordinal * 2, label: 'post' });
        if (timing === 'pre' || timing === 'both') segments.push({ slotIndex: bs.ordinal * 2 + 1, label: 'pre' });
        let cursor = bs.fileStartMs;
        for (const segMeta of segments) {
          const pod = buildPod(pool, ch, block, seedKey, segMeta.slotIndex, cursor, cc.podMin, cc.podMax, fileTags, { targetTiming: segMeta.label });
          if (!pod) continue;
          const seg = segmentAt(pod, atMs);
          if (seg) return { type: seg.type, label: segMeta.label, entry: seg.entry, windowStart: seg.windowStart, windowEnd: seg.windowEnd };
          cursor = pod.windowEnd;
        }
      }
    }
  }

  // Between programs on a show that doesn't pause for breaks: over the show's first seconds.
  if (!source.breakPlan) {
    const boundary = boundarySlot(source, atMs, posNow);
    const fileStart = boundary && boundary.fileStartMs;
    if (fileStart != null) {
      if (stationIdIntervalMs(ch, block) && stationIdTiming(ch, block) === 'between') {
        const textS = channelIdTextDurationS(ch, block);
        const win = windowFor(pool, 'channelId', ch, block, `channelId:${ch.number}:between`, boundary.ordinal, fileStart, textS, fileTags);
        const end = win ? win.windowEnd - win.windowStart + fileStart : fileStart + textS * 1000;
        if (atMs >= fileStart && atMs < end) return { type: 'channelId', entry: win ? win.entry : null, windowStart: fileStart, windowEnd: end };
      }
      if (triviaIntervalMs(ch, block) && triviaTiming(ch, block) === 'between') {
        const win = windowFor(pool, 'trivia', ch, block, `trivia:${ch.number}:between`, boundary.ordinal, fileStart, triviaDurationS(ch, block), fileTags);
        if (win) {
          const end = fileStart + (win.windowEnd - win.windowStart);
          if (atMs >= fileStart && atMs < end) return { type: 'trivia', entry: win.entry, windowStart: fileStart, windowEnd: end };
        }
      }
    }
  }

  // Station IDs: the box's cadence, or the channel's or block's own (PROGRAMMING › STATION BREAKS).
  // On the clock, the daypart on decides (docs/design/20 C5): read at the instant asked about.
  const sidIntervalMs = stationIdTiming(ch, block) === 'clock' ? stationIdIntervalMs(ch, block, atMs) : null;
  if (sidIntervalMs) {
    const intervalMs = sidIntervalMs;
    const textS = channelIdTextDurationS(ch, block, atMs);
    // Real US stations legally ID at/near the top of the clock hour — anchor
    // this slot to the wall-clock hour (NOT source.anchor, the content
    // loop's own arbitrary start time, which every other intervalSlot call
    // in this file correctly keeps using) so IDs land on :00/:15/:30/:45
    // instead of drifting to whatever offset the channel happened to start
    // looping at.
    const hourAnchorMs = localHourAnchorMs(atMs);
    const { slotIndex, slotStart } = intervalSlot(hourAnchorMs, atMs, intervalMs);
    const seedKey = `channelId:${ch.number}`;
    const win = windowFor(pool, 'channelId', ch, block, seedKey, slotIndex, slotStart, textS, fileTags);
    if (win) {
      if (atMs >= win.windowStart && atMs < win.windowEnd) return { type: 'channelId', ...win };
    } else if (atMs >= slotStart && atMs < slotStart + textS * 1000) {
      // No authored channelId entries — auto-generated "YOU'RE WATCHING <channel>"
      // text bar, same cadence, matching today's zero-config behavior.
      return { type: 'channelId', entry: null, windowStart: slotStart, windowEnd: slotStart + textS * 1000 };
    }
  }

  // Trivia cards: the box's cadence, or the channel's or block's own.
  const triviaMs = triviaTiming(ch, block) === 'clock' ? triviaIntervalMs(ch, block, atMs) : null;
  if (triviaMs) {
    const intervalMs = triviaMs;
    const { slotIndex, slotStart } = intervalSlot(source.anchor, atMs, intervalMs);
    const seedKey = `trivia:${ch.number}`;
    const win = windowFor(pool, 'trivia', ch, block, seedKey, slotIndex, slotStart, triviaDurationS(ch, block, atMs), fileTags);
    if (win && atMs >= win.windowStart && atMs < win.windowEnd) return { type: 'trivia', ...win };
  }

  // Optional video "up next" idents — additive to the existing automatic
  // text banner (untouched, unrelated), fires at every content boundary only
  // if the pool actually has eligible entries. Anchored to bs2.fileStartMs,
  // not fileEndMs — see the long comment on the commercial 'pre'/'post'
  // branch above for why (fileEndMs is always in the future from whatever
  // atMs computed it, so the window could only ever be hit by exact
  // floating-point equality — confirmed via a live test that this made
  // upNext never actually fire through real polling before this fix).
  const bs2 = boundarySlot(source, atMs, posNow);
  // On a planned source the program starts after the file's leading break,
  // which is where a promo or sweeps bumper (still laid over the program) goes.
  const programStartMs = bs2 && source.breakPlan ? planProgramStartMs(source, posNow, atMs) : bs2 && bs2.fileStartMs;
  if (bs2 && !source.breakPlan) {
    const seedKey = `upNext:${ch.number}:${block ? block.id : 'default'}`;
    const win = windowFor(pool, 'upNext', ch, block, seedKey, bs2.ordinal, bs2.fileStartMs, 0, fileTags);
    if (win && atMs >= win.windowStart && atMs < win.windowEnd) return { type: 'upNext', ...win };
  }

  // Forced pre-/post-roll for content-tag-targeted commercials
  // (contentTiming set — see setup-interstitials.js) — independent of the
  // channel's own commercial cadence/timing mode entirely (poolFor excludes
  // these from ordinary cadence-driven breaks above), so "always run this ad
  // right before/after anything tagged X" fires exactly at that content's
  // boundary even on a channel using interval-mode ads, or none at all. Both
  // segments start at bs2.fileStartMs and chain forward (post first, then
  // pre) rather than pre ending AT the boundary — same reason as the
  // long comment on the commercial 'pre'/'post'/'both' branch above: a
  // window that only *starts* before an enumerated candidate boundary is
  // never discovered by nextBreakBoundary's forward candidate scan, so it
  // would silently never fire through real polling. 'pre' checks the file
  // about to start (fileTags — already the tags of whatever's airing at/
  // after this boundary); 'post' checks the file that just ended, one slot
  // back in the same files[] loop.
  if (bs2 && !source.breakPlan) {
    const forcedPool = pool.filter((e) => e.type === 'commercial' && e.contentTiming && e.contentTags && e.contentTags.length);
    if (forcedPool.length) {
      const prevFile = posNow.files[(posNow.fileIndex - 1 + posNow.files.length) % posNow.files.length];
      const prevTags = (prevFile && prevFile.tags) || [];
      const postEntries = forcedPool.filter((e) =>
        (e.contentTiming === 'post' || e.contentTiming === 'both') && e.contentTags.some((t) => prevTags.includes(t)));
      const preEntries = forcedPool.filter((e) =>
        (e.contentTiming === 'pre' || e.contentTiming === 'both') && e.contentTags.some((t) => fileTags.includes(t)));

      let cursor = bs2.fileStartMs;
      if (postEntries.length) {
        const entry = pickDeterministic(postEntries, `tagPost:${ch.number}`, bs2.ordinal);
        if (entry) {
          const durationS = entryDurationS(entry, 0);
          const windowStart = cursor, windowEnd = cursor + durationS * 1000 + entryWaitMs(entry);
          if (atMs >= windowStart && atMs < windowEnd) return { type: 'commercial', label: 'post', entry, windowStart, windowEnd };
          cursor = windowEnd;
        }
      }
      if (preEntries.length) {
        const entry = pickDeterministic(preEntries, `tagPre:${ch.number}`, bs2.ordinal);
        if (entry) {
          const durationS = entryDurationS(entry, 0);
          const windowStart = cursor, windowEnd = cursor + durationS * 1000 + entryWaitMs(entry);
          if (atMs >= windowStart && atMs < windowEnd) return { type: 'commercial', label: 'pre', entry, windowStart, windowEnd };
        }
      }
    }
  }

  // "This Saturday: [movie]" — a promo counting down to an upcoming
  // dateRange block's premiere, fired at content boundaries like upNext but
  // filtered to entries currently inside their own leadDays window (see
  // eligiblePromoEntries above).
  if (bs2) {
    const eligible = eligiblePromoEntries(pool, ch, atMs);
    if (eligible.length) {
      const entry = pickDeterministic(eligible, `promo:${ch.number}`, bs2.ordinal);
      if (entry) {
        const durationS = entryDurationS(entry, 0);
        const windowStart = programStartMs;
        const windowEnd = windowStart + durationS * 1000 + entryWaitMs(entry);
        if (atMs >= windowStart && atMs < windowEnd) return { type: 'promo', entry, windowStart, windowEnd };
      }
    }
  }

  // Nielsen sweeps stunt bumper — Feb/May/Jul/Nov are the real US TV sweeps
  // months, a pure function of atMs (isSweepsMonth below), same shape as
  // isWithinBroadcastHours gating signOff/signOn further down. Fires at
  // ordinary content boundaries like promo/upNext, using the plain
  // channel/block/tag pool targeting every other type uses (not promo's
  // special "names the block being promoted" semantics) — a curator opts a
  // channel in simply by adding a sweepsPromo pool entry; an empty pool for
  // this type is just "off," same as every other opt-in type here.
  if (bs2 && isSweepsMonth(atMs)) {
    const eligible = poolFor(pool, 'sweepsPromo', ch, block, fileTags);
    if (eligible.length) {
      const entry = pickDeterministic(eligible, `sweepsPromo:${ch.number}`, bs2.ordinal);
      if (entry) {
        const durationS = entryDurationS(entry, 0);
        const windowStart = programStartMs;
        const windowEnd = windowStart + durationS * 1000 + entryWaitMs(entry);
        if (atMs >= windowStart && atMs < windowEnd) return { type: 'sweepsPromo', entry, windowStart, windowEnd };
      }
    }
  }

  // signOff/signOn idents, right at the broadcast-hours boundary — only
  // meaningful when broadcastHours is on (see isWithinBroadcastHours,
  // schedule.js), and only while currently on the air (off-air itself shows
  // the static sign-off card, not a break — see showSignOffCard,
  // playback.js). Both bumpers only ever matter during the "on" state: a
  // sign-off plays in the closing seconds approaching the *next* boundary,
  // a sign-on plays in the opening seconds just after the *previous*
  // boundary (checked separately since a few seconds after sign-on the
  // channel already reads as "on," so the forward-only boundary lookup
  // alone can't find the instant just crossed). The boundary timestamp
  // itself doubles as a per-day-unique pickDeterministic slot index
  // (pickDeterministic only needs distinct integers, not a compact
  // ordinal), so no separate day-counting is needed.
  if (ch.broadcastHours && ch.broadcastHours.enabled && ch.broadcastHours.offAir !== 'simulcast' && isWithinBroadcastHours(ch, atMs)) {
    const nextB = nextBroadcastHoursBoundary(ch, atMs);
    if (isFinite(nextB)) {
      // No custom sign-off bumper configured (windowEndingAt returns null
      // with no matching pool entry) still gets a window — a built-in
      // default test-pattern-into-static sequence renders in startBreak
      // (playback.js) when entry is null, instead of the channel silently
      // jumping straight from content to the static SIGN-OFF card below.
      // The classic sequence (docs/design/19 §9), when chosen, instead of the single bumper.
      const seq = signOffSequence(ch, block, nextB, 'signOff');
      if (seq) {
        const seg = seq.find((x) => atMs >= x.windowStart && atMs < x.windowEnd);
        if (seg) return seg;
      } else {
        const win = windowEndingAt(pool, 'signOff', ch, block, `signOff:${ch.number}`, nextB, nextB, SIGNOFF_DURATION_S)
          || { entry: null, windowStart: nextB - SIGNOFF_DURATION_S * 1000, windowEnd: nextB };
        if (atMs >= win.windowStart && atMs < win.windowEnd) return { type: 'signOff', ...win };
      }
    }
    const prevB = prevBroadcastHoursBoundary(ch, atMs);
    if (isFinite(prevB)) {
      const seq = signOffSequence(ch, block, prevB, 'signOn');
      if (seq) {
        const seg = seq.find((x) => atMs >= x.windowStart && atMs < x.windowEnd);
        if (seg) return seg;
      } else {
        // Same built-in-default reasoning as signOff above, for the opening
        // seconds just after sign-on.
        const win = windowFor(pool, 'signOn', ch, block, `signOn:${ch.number}`, prevB, prevB, SIGNON_DURATION_S)
          || { entry: null, windowStart: prevB, windowEnd: prevB + SIGNON_DURATION_S * 1000 };
        if (atMs >= win.windowStart && atMs < win.windowEnd) return { type: 'signOn', ...win };
      }
    }
  }

  return null;
}

// A raw file-boundary instant (bs.fileEndMs) is derived one way here
// (fileStartMs + this file's own probed duration) but, when nextBreakBoundary
// immediately re-queries resolveBreakAt at that exact millisecond, the
// content position there is recomputed the OTHER way — modulo the channel's
// *entire* lineup's summed duration (277 files' worth of non-round
// floating-point seconds, for a channel like this). Those two paths agree
// almost always, but not bit-for-bit every time, and the rare mismatch
// tips the exact-equality check either side of the boundary: resolveBreakAt
// at that instant can come back "still the old file" (the break gets missed
// entirely — nextBreakBoundary's search loop then has to hunt for the next
// candidate after it, which is often a much later boundary, i.e. "commercial
// played later than expected" or seemingly not at all) or "already past this
// segment into the next" (the currently-airing bumper/ad gets judged over
// before it should be — "commercial cut off early"). Nudging every
// file-boundary candidate a few ms past the raw instant sidesteps the
// ambiguity entirely: a few ms is far larger than the float drift in play,
// and trivially small next to any real break's multi-second window.
const BOUNDARY_EPSILON_MS = 50;

/**
 * The earliest candidate boundary >= fromMs across every break-producing
 * type, ignoring whether a break actually resolves there — used internally
 * by nextBreakBoundary to avoid scanning.
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search from, in ms.
 * @returns {?number} The earliest candidate boundary, or null when there is none.
 */
function nextCandidateBoundary(ch, fromMs) {
  const source = resolveActiveSource(ch, fromMs);
  if (!source.anchor) return null;
  if (source.fit) return nextFitCandidate(ch, source, fromMs);
  const block = source.block;
  const candidates = [];
  // ignoreContentLost: true — same as boundarySlot/resolveBreakAt's own
  // posNow lookups in this file. Without it, this folds in S.contentLostMs,
  // a global value scoped to whichever channel is currently live-tuned;
  // applied here it would leak the tuned channel's accumulated ad-break lag
  // into every other channel's candidate-boundary computation too.
  const posNow = computeSourcePosition(source, fromMs, { ignoreContentLost: true });
  const fileTags = effectiveContentTags(ch, posNow && posNow.file);

  // A planned source's program breaks are its plan's segment edges; the clock-
  // tied kinds below (station IDs, trivia, file ends, sign-off) still apply.
  if (source.breakPlan) planCandidates(ch, source, fromMs, posNow, candidates);
  const cc = source.breakPlan ? null : resolveActiveCommercials(ch, fromMs, fileTags).commercials;
  if (cc && cc.enabled !== false) {
    const timing = cc.timing || 'interval';
    if (timing === 'interval') {
      const intervalMs = Math.max(1, cc.intervalMinutes || (S.config.commercials && S.config.commercials.intervalMinutes) || 10) * 60000;
      const { slotStart } = intervalSlot(source.anchor, fromMs, intervalMs);
      candidates.push(slotStart + intervalMs);
    } else if (timing === 'everyNMinutes') {
      const bs = boundarySlot(source, fromMs, posNow);
      if (bs) {
        const intervalMs = Math.max(1, cc.intervalMinutes || (S.config.commercials && S.config.commercials.intervalMinutes) || 10) * 60000;
        const next = midSlots(bs, posNow.file, { everyMs: intervalMs }, { ch, block }).find((slot) => slot.startMs > fromMs);
        candidates.push(next ? next.startMs : bs.fileEndMs + BOUNDARY_EPSILON_MS);
      }
    } else if (timing === 'breakpoints') {
      const bs = boundarySlot(source, fromMs, posNow);
      if (bs) {
        const next = midSlots(bs, posNow.file, { percents: sortedPercents(cc.breakpoints) }, { ch, block }).find((slot) => slot.startMs > fromMs);
        candidates.push(next ? next.startMs : bs.fileEndMs + BOUNDARY_EPSILON_MS);
      }
    } else if (timing === 'flow') {
      const bs = boundarySlot(source, fromMs);
      if (bs) {
        // Flow mid-breakpoints — exactly parallel to the 'breakpoints' branch above.
        // Without these, nextCandidateBoundary falls through to the generic bs2.fileEndMs
        // below and the timer fires at the wrong instant (end of the whole file instead
        // of the intermediate adPod slot), causing in-show pod breaks to be missed or
        // heavily delayed when nextBreakBoundary's scan loop must brute-force past them.
        if (cc.hasMid && cc.midTiming === 'everyNMinutes' && cc.midIntervalMinutes) {
          const intervalMs = Math.max(1, cc.midIntervalMinutes) * 60000;
          const next = midSlots(bs, posNow.file, { everyMs: intervalMs }, { ch, block }).find((slot) => slot.startMs > fromMs);
          candidates.push(next ? next.startMs : bs.fileEndMs + BOUNDARY_EPSILON_MS);
        } else if (cc.hasMid) {
          const next = midSlots(bs, posNow.file, { percents: sortedPercents(cc.breakpoints) }, { ch, block }).find((slot) => slot.startMs > fromMs);
          candidates.push(next ? next.startMs : bs.fileEndMs + BOUNDARY_EPSILON_MS);
        } else {
          candidates.push(bs.fileEndMs + BOUNDARY_EPSILON_MS);
        }
      }
    } else {
      const bs = boundarySlot(source, fromMs);
      if (bs) candidates.push(bs.fileEndMs + BOUNDARY_EPSILON_MS);
    }
  }
  const sidIntervalMs = stationIdTiming(ch, source.block) === 'clock' ? stationIdIntervalMs(ch, source.block, fromMs) : null;
  if (sidIntervalMs) {
    const intervalMs = sidIntervalMs;
    // Same wall-clock-hour anchor as the real resolution above (not
    // source.anchor) so this candidate boundary agrees with what
    // resolveBreakAt will actually find there.
    const hourAnchorMs = localHourAnchorMs(fromMs);
    const { slotStart } = intervalSlot(hourAnchorMs, fromMs, intervalMs);
    candidates.push(slotStart + intervalMs);
  }
  const triviaMs = triviaTiming(ch, source.block) === 'clock' ? triviaIntervalMs(ch, source.block, fromMs) : null;
  if (triviaMs) {
    const intervalMs = triviaMs;
    const { slotStart } = intervalSlot(source.anchor, fromMs, intervalMs);
    candidates.push(slotStart + intervalMs);
  }
  // A daypart edge, when a daypart sets its own station ID or trivia cadence: the clock slots change there.
  if (daypartsMatter(ch)) {
    const edge = nextDaypartChange(daypartsFor(S.config || {}, ch), fromMs);
    if (Number.isFinite(edge)) candidates.push(edge);
  }
  const bs2 = boundarySlot(source, fromMs);
  if (bs2) candidates.push(bs2.fileEndMs + BOUNDARY_EPSILON_MS);

  if (ch.broadcastHours && ch.broadcastHours.enabled) {
    const boundary = nextBroadcastHoursBoundary(ch, fromMs);
    if (isFinite(boundary)) candidates.push(boundary);
    // The sign-off bumper ENDS at the boundary, so the boundary alone is never
    // a moment it's on screen (the channel is already off the air there).
    // Its own start has to be a candidate too, worked out the same way
    // resolveBreakAt does, or it's only ever seen by tuning in during it.
    if (isFinite(boundary) && isWithinBroadcastHours(ch, fromMs)) {
      const seq = signOffSequence(ch, source.block, boundary, 'signOff');
      if (seq) {
        // Each part of the classic sequence starts a break of its own.
        seq.forEach((x) => { if (x.windowStart >= fromMs) candidates.push(x.windowStart); });
      } else {
        const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
        const win = windowEndingAt(pool, 'signOff', ch, source.block, `signOff:${ch.number}`, boundary, boundary, SIGNOFF_DURATION_S);
        const signOffStart = win ? win.windowStart : boundary - SIGNOFF_DURATION_S * 1000;
        if (signOffStart >= fromMs) candidates.push(signOffStart);
      }
    }
    // A classic sign-on's later parts start breaks too (its first starts at the boundary itself).
    const prevB = prevBroadcastHoursBoundary(ch, fromMs);
    if (isFinite(prevB) && isWithinBroadcastHours(ch, fromMs)) {
      const seq = signOffSequence(ch, source.block, prevB, 'signOn');
      if (seq) seq.forEach((x) => { if (x.windowStart > fromMs) candidates.push(x.windowStart); });
    }
  }

  return candidates.length ? Math.min(...candidates) : null;
}

/**
 * Whether any daypart (the box's or the channel's own) sets a station ID or trivia setting, so the break
 * timer must look again at each daypart edge.
 * @param {object} ch The channel.
 * @returns {boolean} True when one does.
 */
function daypartsMatter(ch) {
  const ids = ['stationid-enabled', 'stationid-interval', 'stationid-text-seconds', 'trivia-enabled', 'trivia-interval', 'trivia-seconds'];
  const sets = (settings) => !!settings && ids.some((id) => Object.prototype.hasOwnProperty.call(settings, id) && settings[id] !== '' && settings[id] != null);
  if (daypartsFor(S.config || {}, ch).some((d) => sets(d.settings))) return true;
  return !!(ch && ch.daypartSettings && Object.values(ch.daypartSettings).some(sets));
}

/**
 * The next instant a fitted source's break state can change. Its candidates: every segment edge
 * of the airing file's plan (program/credits/break), every pod segment edge inside a break on
 * screen, the file's end, and the broadcast-hours edges.
 * @param {object} ch The channel.
 * @param {object} source The fitted active source.
 * @param {number} fromMs Where to search from, in ms.
 * @returns {?number} The earliest candidate, in ms, or null when there is none.
 */
function nextFitCandidate(ch, source, fromMs) {
  const candidates = [];
  const pos = computeSourcePosition(source, fromMs, { ignoreContentLost: true });
  if (pos) {
    const fileStartMs = fromMs - pos.offset * 1000;
    const plan = pos.file.fit;
    if (plan) {
      for (const seg of plan.segments) {
        const t = fileStartMs + seg.airStart * 1000 + BOUNDARY_EPSILON_MS;
        if (t > fromMs) candidates.push(t);
      }
      const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
      const brk = fitBreakAt(ch, source, fromMs, pool, pos);
      if (brk) brk.segments.forEach((s) => { if (s.windowStart > fromMs) candidates.push(s.windowStart); });
    }
    candidates.push(fileStartMs + pos.file.duration * 1000 + BOUNDARY_EPSILON_MS);
  }
  if (ch.broadcastHours && ch.broadcastHours.enabled) {
    const boundary = nextBroadcastHoursBoundary(ch, fromMs);
    if (isFinite(boundary)) candidates.push(boundary);
  }
  return candidates.length ? Math.min(...candidates) : null;
}

/**
 * Next wall-clock instant where the break state changes — either the end of
 * a break already showing at fromMs, or the start of the next one. Mirrors
 * schedule.js's nextSourceBoundary (Infinity when nothing's ever scheduled),
 * but computed analytically per-type instead of scanned, since a candidate
 * boundary is cheap to derive exactly for every type here.
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search from, in ms.
 * @returns {number} The next change in break state, in ms, or Infinity.
 */
export function nextBreakBoundary(ch, fromMs) {
  const current = resolveBreakAt(ch, fromMs);
  if (current) {
    // Another break can start inside this one's window — a pod longer than its
    // interval, a station ID or trivia slot that falls inside an ad run — and
    // resolveBreakAt switches to it at once, so the timer has to fire then too,
    // not only when the one on screen ends (the time machine, the guide and live
    // playback would otherwise disagree about what is airing). Candidates that
    // leave the same break on screen (a station-ID slot under an ad) are skipped.
    let cursor = fromMs;
    for (let i = 0; i < 24; i += 1) {
      const candidate = nextCandidateBoundary(ch, cursor);
      if (candidate == null || !(candidate > cursor) || candidate >= current.windowEnd) break;
      const there = resolveBreakAt(ch, candidate);
      if (there && (there.windowStart !== current.windowStart || there.entry !== current.entry || there.type !== current.type)) return candidate;
      cursor = candidate;
    }
    return current.windowEnd;
  }
  let t = fromMs, safety = 0;
  while (safety < BOUNDARY_SAFETY_CAP) {
    const candidate = nextCandidateBoundary(ch, t);
    if (candidate == null) return Infinity;
    if (resolveBreakAt(ch, candidate)) return candidate;
    t = candidate + 1;
    safety++;
  }
  return Infinity;
}

/**
 * A text-only "YOU'RE WATCHING <channel>" station-ID bar (channelId with no
 * real pool entry file — see startBreak's isTextOnlyChannelId, playback.js)
 * never interrupts content or changes anything on screen: startBreak skips
 * swapping player.src for it entirely, it's just an overlay bar on top of
 * whatever's already playing. nextBreakStart/prevBreakStart below exist
 * specifically for the time machine's "jump to break" control (the VCR
 * OSD's [ / ] keys, timemachine.js) — landing on a station-ID instant is a
 * no-op from the viewer's perspective ("the clock jumped but nothing
 * visibly happened"), and since it fires far more often than real ad
 * content (every 15 min by default, wall-clock-aligned), it was winning
 * almost every jump. Everything else (commercial, adBreakIn/Out, trivia,
 * upNext, promo, signOff/signOn, premiereJingle, localAvail, or a channelId
 * that DOES have a real video entry) is a real, visible interruption and
 * stays a valid jump target.
 * @param {object} brk A break from `resolveBreakAt` ({ type, entry, windowStart, windowEnd }).
 * @returns {boolean} False for a text-only station-ID bar.
 */
function isJumpableBreak(brk) {
  return !(brk.type === 'channelId' && !(brk.entry && brk.entry.file));
}

/**
 * Walks forward from the end of an already-found break through every
 * directly back-to-back segment that follows it (e.g. an adBreakIn bumper's
 * end is exactly where the next commercial in the same pod begins, chained
 * straight through to the bump-out — see buildPod above), stopping at the
 * first real gap. Used by nextBreakStart/prevBreakStart so "jump to next/
 * prev break" treats a whole multi-segment ad pod as ONE break to land on,
 * not a chain of individually-jumpable segments — without it, repeated ']'
 * presses just stepped commercial-by-commercial through the pod you're
 * already in instead of ever reaching a break meaningfully later in time.
 * Also used directly by breakEntriesInWindow below to size a pod's guide
 * block to its real full span.
 * @param {object} ch The channel config.
 * @param {object} brk A break from `resolveBreakAt` ({ type, entry, windowStart, windowEnd }).
 * @returns {number} When the back-to-back run ends, in ms.
 */
export function endOfBreakRun(ch, brk) {
  let end = brk.windowEnd;
  let safety = 0;
  while (safety < BOUNDARY_SAFETY_CAP) {
    const next = resolveBreakAt(ch, end);
    if (!next) return end;
    end = next.windowEnd;
    safety++;
  }
  return end;
}

/**
 * Symmetric counterpart for prevBreakStart — walks backward through every
 * segment directly preceding an already-found break to the start of the
 * whole run, so probing "just before this break" lands ahead of the entire
 * pod instead of ahead of just its current segment.
 * @param {object} ch The channel config.
 * @param {object} brk A break from `resolveBreakAt` ({ type, entry, windowStart, windowEnd }).
 * @returns {number} When the back-to-back run starts, in ms.
 */
export function startOfBreakRun(ch, brk) {
  let start = brk.windowStart;
  let safety = 0;
  while (safety < BOUNDARY_SAFETY_CAP) {
    const prev = resolveBreakAt(ch, start - 1);
    if (!prev) return start;
    start = prev.windowStart;
    safety++;
  }
  return start;
}

/**
 * Start of the next break strictly after fromMs — for the time machine's
 * "jump to next break" control (timemachine.js), not live scheduling.
 * Deliberately distinct from nextBreakBoundary: that function answers "when
 * does the break STATE next change" (so if fromMs is already inside a break,
 * it returns that break's *end*); this one always answers "where's the next
 * (jumpable) break's *start*," skipping past the ENTIRE pod currently
 * playing (endOfBreakRun, above — not just its current segment) — and past
 * any non-interrupting station-ID bars in between — so repeated presses
 * keep landing meaningfully further ahead in time instead of stepping
 * segment-by-segment through the pod they're already in.
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search from, in ms.
 * @param {number} [deadlineMs] Real-time (`Date.now()`) cutoff; defaults to a 1.2 s budget from
 *   now.
 * @returns {number} The next break's start in ms, or Infinity when none is found.
 */
export function nextBreakStart(ch, fromMs, deadlineMs) {
  const deadline = deadlineMs != null ? deadlineMs : Date.now() + JUMP_SEARCH_TIME_BUDGET_MS;
  const current = resolveBreakAt(ch, fromMs);
  let t = current ? endOfBreakRun(ch, current) : fromMs;
  let safety = 0;
  while (safety < BOUNDARY_SAFETY_CAP) {
    if (Date.now() > deadline) return Infinity;
    // A non-jumpable station-ID bar is stepped over by its own window only,
    // not its whole run: a pod that starts while the bar is still up is
    // contiguous with it, and skipping the run skipped the pod too.
    const atT = resolveBreakAt(ch, t);
    if (atT) {
      if (isJumpableBreak(atT)) return t;
      t = atT.windowEnd;
      safety++;
      continue;
    }
    const candidate = nextCandidateBoundary(ch, t);
    if (candidate == null) return Infinity;
    const atCandidate = resolveBreakAt(ch, candidate);
    if (atCandidate && isJumpableBreak(atCandidate)) return candidate;
    t = atCandidate ? atCandidate.windowEnd : candidate + 1;
    safety++;
  }
  return Infinity;
}

/**
 * Where the time machine's "end of break" jump (\ key, TV menu › TIME MACHINE ›
 * END OF BREAK) lands: a few seconds before the show comes back from the break
 * airing at fromMs, or from the next break when none is on (or the one on is
 * already that close to its end). Walks the whole back-to-back run of
 * interrupting segments, like endOfBreakRun, but stops at a text-only
 * station-ID bar, which plays over the show rather than instead of it.
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search from, in ms.
 * @param {number} [leadMs=BREAK_END_LEAD_MS] How long before the break's end to land.
 * @returns {?{target: number, breakEnd: number}} The landing time and the break's end in ms, or
 *   null when no break is found.
 */
export function breakEndAt(ch, fromMs, leadMs = BREAK_END_LEAD_MS) {
  const runEnd = (brk) => {
    let end = brk.windowEnd;
    for (let i = 0; i < BOUNDARY_SAFETY_CAP; i++) {
      const next = resolveBreakAt(ch, end);
      if (!next || !isJumpableBreak(next)) break;
      end = next.windowEnd;
    }
    return end;
  };
  const current = resolveBreakAt(ch, fromMs);
  if (current && isJumpableBreak(current)) {
    const end = runEnd(current);
    // Pressing again in the last few seconds moves on to the next break instead of standing still.
    if (end - leadMs > fromMs + 500) return { target: end - leadMs, breakEnd: end };
  }
  const start = nextBreakStart(ch, current ? runEnd(current) : fromMs);
  if (!isFinite(start)) return null;
  const brk = resolveBreakAt(ch, start);
  if (!brk) return null;
  const end = runEnd(brk);
  return { target: Math.max(start, end - leadMs), breakEnd: end };
}

/**
 * The latest break start strictly before `beforeMs`, within the single file
 * bs describes — needed because 'interval'/'everyNMinutes'/'breakpoints'
 * timing (and the flow mid-show cadence panel built on the same mechanism)
 * can land a break anywhere inside a file, not just at its start/end, unlike
 * every other break type prevBreakStart otherwise only has to anchor to file
 * boundaries for. Rather than re-deriving each timing mode's slot math
 * backward (error-prone to keep in sync with the forward math in
 * resolveBreakAt/nextCandidateBoundary above), this just re-walks forward
 * with the already-correct nextBreakStart, one break at a time, and keeps
 * the last one found before beforeMs — cheap since a single file only ever
 * holds a handful of breaks. Bounded by BOUNDARY_SAFETY_CAP as a backstop,
 * though a real file's break count within itself will never come close.
 * @param {object} ch The channel config.
 * @param {{ordinal: number, fileStartMs: number, fileEndMs: number}} bs The file slot from
 *   `boundarySlot`.
 * @param {number} beforeMs Only breaks starting before this count, in ms.
 * @param {number} deadlineMs Real-time (`Date.now()`) cutoff for the search.
 * @returns {?number} The latest break start, or null when the file has none before `beforeMs`.
 */
function latestBreakStartInFile(ch, bs, beforeMs, deadlineMs) {
  let latest = null;
  let t = bs.fileStartMs;
  let guard = 0;
  while (t < beforeMs && t < bs.fileEndMs && guard < BOUNDARY_SAFETY_CAP) {
    if (Date.now() > deadlineMs) break;
    const start = nextBreakStart(ch, t, deadlineMs);
    if (!isFinite(start) || start >= bs.fileEndMs || start >= beforeMs) break;
    latest = start;
    t = start + 1;
    guard++;
  }
  return latest;
}

/**
 * Start of the previous break at or before fromMs — the time machine's
 * "jump to previous break" control. No cheap analytical form exists walking
 * backward (candidates are naturally derived forward from a source's
 * anchor), so this walks file boundaries backward instead: each step moves
 * to the start of the file immediately before the current probe position
 * (bs.fileStartMs - 1 lands 1ms into the previous file) and checks whether
 * a break is showing anywhere from a bit before that boundary (a 'pre'/
 * signOff-style break, which ends AT the boundary) through a bit after it
 * (a 'post'/flow/interval-style break, which starts AT the boundary), plus
 * anywhere strictly inside the file itself (latestBreakStartInFile, for the
 * timing modes that aren't boundary-anchored at all) — bs.fileEndMs itself
 * needs the same BOUNDARY_EPSILON_MS nudge nextBreakStart relies on, for the
 * same float-precision reason (see BOUNDARY_EPSILON_MS). Bounded to
 * BOUNDARY_SAFETY_CAP files back so a channel with no breaks configured at
 * all can't spin forever.
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search back from, in ms.
 * @returns {number} The previous break's start in ms, or -Infinity when none is found.
 */
export function prevBreakStart(ch, fromMs) {
  const deadline = Date.now() + JUMP_SEARCH_TIME_BUDGET_MS;
  const current = resolveBreakAt(ch, fromMs);
  // startOfBreakRun (see nextBreakStart above): if fromMs lands inside a
  // multi-segment pod, probe from ahead of the WHOLE pod, not just whatever
  // segment fromMs happens to be in — otherwise probing "1ms before" would
  // land inside the pod's own previous segment and this would just walk
  // backward through the same pod one segment at a time.
  let probeMs = current ? startOfBreakRun(ch, current) : fromMs;
  let safety = 0;
  while (safety < BOUNDARY_SAFETY_CAP) {
    if (Date.now() > deadline) return -Infinity;
    // Querying at probeMs - 1 (not probeMs) guarantees landing inside the
    // file *before* probeMs even when probeMs itself sits exactly on a
    // boundary — otherwise this could loop on the same boundary forever.
    const source = resolveActiveSource(ch, probeMs - 1);
    if (!source.anchor) return -Infinity;
    const bs = boundarySlot(source, probeMs - 1);
    if (!bs) return -Infinity;
    // This file's own end (a 'post'/flow-interstep break anchors there), its
    // own start (a 'pre'-timing break, or the previous cycle's cycle-end
    // step, anchors there), and any interior mid-file break (interval/
    // everyNMinutes/breakpoints/flow-mid-cadence) are all real candidate
    // boundaries — checked nearest-to-probeMs first so the *closest* prior
    // break wins.
    const interior = latestBreakStartInFile(ch, bs, probeMs, deadline);
    const candidates = [interior, bs.fileEndMs + BOUNDARY_EPSILON_MS, bs.fileStartMs + BOUNDARY_EPSILON_MS]
      .filter((c) => c != null && c < probeMs)
      .sort((a, b) => b - a);
    for (const candidate of candidates) {
      // Returns the nudged candidate itself, not hit.windowStart — that raw
      // value is (for most break types) exactly the same kind of unnudged
      // file-boundary instant BOUNDARY_EPSILON_MS exists to avoid landing
      // on; re-querying resolveBreakAt at it later (e.g. when the time
      // machine reads viewNow() a moment after this jump) can hit that same
      // ambiguity again. candidate is already past it and safely inside the
      // break's window, at most BOUNDARY_EPSILON_MS later than the true start.
      // isJumpableBreak (see nextBreakStart above) skips a non-interrupting
      // station-ID bar the same way forward jumps do — `interior` already
      // comes pre-filtered via latestBreakStartInFile's own nextBreakStart
      // call, but these other two candidates (file end/start) are checked
      // directly against resolveBreakAt and need the same filter here.
      const hit = resolveBreakAt(ch, candidate);
      if (hit && isJumpableBreak(hit)) return candidate;
    }
    probeMs = bs.fileStartMs;
    safety++;
  }
  return -Infinity;
}

// Generous upper bound on breaks enumerated in one guide window — a busy
// channel might show a dozen or so across several hours; this is just a
// runaway-loop backstop, not a realistic ceiling.
const GUIDE_BREAK_SCAN_CAP = 200;

/**
 * Every break's [start, end) inside [windowStart, windowEnd) — for the
 * on-screen guide (guide.js), which otherwise only ever shows real content
 * entries (getChannelSchedule, schedule.js) and silently absorbs any ad
 * break into whichever program it interrupts. Deliberately NOT folded into
 * getChannelSchedule itself, since that function has other callers
 * (program-search.js, the guide-channel plugin, setup-channels-diagnostics.js)
 * that want content-only entries — this is guide.js's own concern. Reuses
 * nextBreakStart/resolveBreakAt (both already boundary-driven/analytic —
 * see their own comments — not a per-second scan), so this costs one call
 * per actual break in the window, not one per second of it.
 * @param {object} ch The channel config.
 * @param {number} windowStart Window start, in ms.
 * @param {number} windowEnd Window end, in ms.
 * @returns {Array<object>} Break entries ({ start, end, isBreak: true, breakType }), clamped to the
 *   window.
 */
export function breakEntriesInWindow(ch, windowStart, windowEnd) {
  const entries = [];
  const current = resolveBreakAt(ch, windowStart);
  let t = windowStart;
  // isJumpableBreak here too, not only in the nextBreakStart loop below: a
  // text-only station-ID bar is an overlay on the program, not a break, and
  // the loop already skips every one of them — except the one that happened
  // to be on screen exactly at windowStart, which used to be listed. With a
  // top-of-hour ID cadence that meant one phantom break per guide window
  // (and one per day in SCHEDULE > ON AIR) on channels with no breaks at all.
  if (current && isJumpableBreak(current)) {
    // windowStart can land anywhere inside a pod (it's an arbitrary guide-
    // window boundary, not break-aware) — startOfBreakRun/endOfBreakRun
    // (above) give the WHOLE pod's true bounds so this shows one block per
    // pod (bump-in through bump-out), not just whichever segment happened
    // to be sitting at windowStart.
    entries.push({
      start: Math.max(startOfBreakRun(ch, current), windowStart),
      end: Math.min(endOfBreakRun(ch, current), windowEnd),
      isBreak: true,
      breakType: current.type,
    });
    t = endOfBreakRun(ch, current);
  }
  let safety = 0;
  while (t < windowEnd && safety < GUIDE_BREAK_SCAN_CAP) {
    const start = nextBreakStart(ch, t);
    if (!isFinite(start) || start >= windowEnd) break;
    const brk = resolveBreakAt(ch, start);
    if (!brk) break; // shouldn't happen given nextBreakStart's own contract, but avoid ever looping forever
    const runEnd = endOfBreakRun(ch, brk);
    // nextBreakStart can hand back a moment just after a station-ID bar ends,
    // partway into a pod that began under it; walk back to the pod's first
    // real segment (not into the bar).
    let podStart = brk.windowStart;
    for (let back = 0; back < BOUNDARY_SAFETY_CAP; back++) {
      const prev = resolveBreakAt(ch, podStart - 1);
      if (!prev || !isJumpableBreak(prev) || prev.windowStart >= podStart) break;
      podStart = prev.windowStart;
    }
    entries.push({
      start: Math.max(podStart, windowStart),
      end: Math.min(runEnd, windowEnd),
      isBreak: true,
      breakType: brk.type,
    });
    t = runEnd;
    safety++;
  }
  return entries.filter((entry) => entry.end > entry.start);
}
