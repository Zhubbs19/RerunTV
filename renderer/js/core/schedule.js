import { S, viewNow } from './state.js';
import { applyFit, mapFitAir } from './fit.js';
// A cycle (interstitials.js imports this file): applyBreakPlan is only called,
// never read at module load, so either file can load first.
import { applyBreakPlan } from './interstitials.js';
import { applyPlayOrder, restartHourFor } from './play-order.js';
import { settingFor } from './settings-registry.js';
import { channelByNumber as indexedChannel } from './config-index.js';
import { gridSourceAt, nextGridEdge, setDateRangeProvider } from './grid.js';

const DAY_MS = 86400000;
const DAILY_SAFETY_CAP = 400;

/**
 * Whether an hour of the day falls in a trigger's [startHour, endHour) range.
 * Exported for the setup screen's broadcast-hours UI/preview and for
 * isWithinBroadcastHours below — same wrap-safe (s > e means "wraps
 * midnight") hour-range check every trigger already uses internally.
 * @param {number} hour The hour, 0-23.
 * @param {object} t Any object with `startHour` and `endHour`.
 * @returns {boolean} True inside the range (start === end means all day).
 */
export function hourInRange(hour, t) {
  const s = t.startHour, e = t.endHour;
  if (s === e) return true; // full-day block
  if (s < e) return hour >= s && hour < e;
  return hour >= s || hour < e; // wraps midnight
}

/**
 * A dayOfWeek trigger matches a moment if its hour range matches AND (when
 * it carries a day-of-week filter) today is one of those days. `t.days`
 * unset/empty means "every day" — the backward-compatible default so every
 * block saved before the weekly grid existed keeps behaving exactly as it did.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} t The trigger ({ startHour, endHour, days?, ... }).
 * @returns {boolean} True when the trigger matches.
 */
function matchesDayOfWeek(atMs, t) {
  const d = new Date(atMs);
  if (t.days && t.days.length && !t.days.includes(new Date(ownerInstant(atMs, t)).getDay())) return false;
  return hourInRange(d.getHours(), t);
}

/**
 * An hour range that wraps midnight (e.g. 22-2) belongs, in its post-midnight tail, to the day
 * it STARTED on: Friday 22-2 airs through Saturday 01:59, and a day filter / date range naming
 * Friday must cover that tail while excluding Friday 00:00-01:59 (which is Thursday's tail).
 * Returns an instant on the day that owns atMs under trigger t (atMs's own day for anything
 * that isn't a wrapped tail). Midday, so DST edges can't roll it onto a neighbouring date.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} t The trigger ({ startHour, endHour, days?, ... }).
 * @returns {number} An instant on the owning day, in ms.
 */
export function ownerInstant(atMs, t) {
  const d = new Date(atMs);
  const wraps = t && t.startHour != null && t.endHour != null && t.startHour > t.endHour;
  if (wraps && d.getHours() < t.endHour) return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 12).getTime();
  return atMs;
}

/**
 * Calendar-date range check (month/day only, year-independent), mirroring
 * hourInRange's midnight-wrap trick but across the calendar year — so a
 * range like Dec 20 -> Jan 5 works. 2000 is a fixed reference year used
 * purely for ordering month/day pairs — must be a leap year (2000 is,
 * divisible by 400) since this is also fed Feb 29 as a real calendar date
 * (both `d` above, on an actual leap-year Feb 29, and any block's own
 * startDay/endDay of 29). A non-leap reference year silently overflows
 * `new Date(year, 1, 29)` to March 1, throwing off every date-range
 * comparison on the one real day it matters.
 * @param {number} month The month, 1-12.
 * @param {number} day The day of the month.
 * @returns {number} A sortable value for that month and day.
 */
function dateKey(month, day) {
  return new Date(2000, month - 1, day).getTime();
}
/**
 * The 4th Thursday of November — a start date that moves from year to year.
 * @param {number} year The full year.
 * @returns {number} The day of November.
 */
export function thanksgivingDay(year) {
  const firstThursday = 1 + ((4 - new Date(year, 10, 1).getDay() + 7) % 7);
  return firstThursday + 21;
}

/**
 * The day of the month of the nth `weekday` (0 = Sunday) in a month, or the last one for n = -1.
 * @param {number} year The full year.
 * @param {number} month The month, 1-12.
 * @param {number} weekday 0 (Sunday) to 6.
 * @param {number} n 1 for the first, 2 for the second, ..., -1 for the last.
 * @returns {number} The day of the month.
 */
export function nthWeekday(year, month, weekday, n) {
  if (n > 0) {
    const first = 1 + ((weekday - new Date(year, month - 1, 1).getDay() + 7) % 7);
    return first + (n - 1) * 7;
  }
  const lastDate = new Date(year, month, 0).getDate();
  const lastDay = new Date(year, month - 1, lastDate).getDay();
  return lastDate - ((lastDay - weekday + 7) % 7);
}

/**
 * Easter Sunday (Western), by the anonymous Gregorian algorithm.
 * @param {number} year The full year.
 * @returns {{month: number, day: number}} The date.
 */
export function easterDate(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return { month, day: ((h + l - 7 * m + 114) % 31) + 1 };
}

// Start dates that move from year to year (a dateRange trigger's `startRule`).
// Each returns { month, day } for a year.
export const START_RULES = {
  thanksgiving: { label: 'Thanksgiving', date: (y) => ({ month: 11, day: thanksgivingDay(y) }) },
  easter: { label: 'Easter Sunday', date: (y) => easterDate(y) },
  mothersDay: { label: 'Mother’s Day', date: (y) => ({ month: 5, day: nthWeekday(y, 5, 0, 2) }) },
  memorialDay: { label: 'Memorial Day', date: (y) => ({ month: 5, day: nthWeekday(y, 5, 1, -1) }) },
  fathersDay: { label: 'Father’s Day', date: (y) => ({ month: 6, day: nthWeekday(y, 6, 0, 3) }) },
  laborDay: { label: 'Labor Day', date: (y) => ({ month: 9, day: nthWeekday(y, 9, 1, 1) }) },
  superBowl: { label: 'Super Bowl Sunday (second Sunday of February)', date: (y) => ({ month: 2, day: nthWeekday(y, 2, 0, 2) }) },
};

/**
 * A dateRange trigger with a `startRule` (START_RULES: Thanksgiving, Easter, ...)
 * starts on that day of atMs's year instead of on its own startMonth/startDay
 * (which only hold the date to show when no year is in play). Everything that
 * reads a trigger's start date goes through this so the rule is honoured the
 * same way everywhere.
 * @param {object} t The dateRange trigger.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {object} The trigger, or a copy with its start moved to the rule's date.
 */
export function effectiveTrigger(t, atMs) {
  const rule = t && t.startRule && START_RULES[t.startRule];
  if (!rule) return t;
  const { month, day } = rule.date(new Date(atMs).getFullYear());
  return { ...t, startMonth: month, startDay: day };
}

/**
 * Whether an instant's month/day falls inside a dateRange trigger's inclusive range, which may wrap
 * New Year.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} t The dateRange trigger.
 * @returns {boolean} True inside the range.
 */
function inDateRange(atMs, t) {
  const d = new Date(atMs);
  const cur = dateKey(d.getMonth() + 1, d.getDate());
  const start = dateKey(t.startMonth, t.startDay);
  const end = dateKey(t.endMonth, t.endDay);
  return start <= end ? (cur >= start && cur <= end) : (cur >= start || cur <= end);
}

/**
 * A dateRange trigger can optionally *also* narrow to specific hours and/or
 * days of week — layered on top of the date match as an AND, e.g. "a December
 * countdown, but only 6-10pm" or "every Friday in October" (a Halloween
 * movie night). Reuses the exact same `days`/`startHour`/`endHour` fields
 * and hourInRange/day-filter logic dayOfWeek triggers already use — this
 * isn't a new trigger shape, just those fields being optionally present on
 * a dateRange trigger too. Unset (the default, and every block saved before
 * this existed) means "no narrowing," so this is purely additive.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} t The dateRange trigger.
 * @returns {boolean} True when the optional hours/days narrowing matches (or there is none).
 */
function matchesDateRangeNarrowing(atMs, t) {
  const d = new Date(atMs);
  if (t.days && t.days.length && !t.days.includes(new Date(ownerInstant(atMs, t)).getDay())) return false;
  if (t.startHour != null && t.endHour != null && !hourInRange(d.getHours(), t)) return false;
  return true;
}

// A takeover's days for the grid (core/grid.js can't import this file): the date range, and any days of the
// week it is narrowed to, judged on the day itself.
setDateRangeProvider((t, dayMs) => {
  const noon = dayMs + 12 * 3600000;
  if (t.days && t.days.length && !t.days.includes(new Date(noon).getDay())) return false;
  return inDateRange(noon, effectiveTrigger(t, noon));
});

/**
 * The channel's dateRange blocks (with content) that cover the calendar day atMs
 * falls on, whatever hours they are narrowed to — for marking days in a calendar.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {Array<object>} The matching blocks.
 */
export function dateBlocksOn(ch, atMs) {
  return (ch.blocks || []).filter((b) => b.files && b.files.length && b.trigger && b.trigger.type === 'dateRange'
    && inDateRange(atMs, effectiveTrigger(b.trigger, atMs)));
}

/**
 * Exported so the setup screen can flag a block that matches its trigger
 * right now but has no content (see blockHasContent/matchingBlocksIncludingEmpty
 * in setup-schedule.js) — matchingBlocks below filters those out entirely,
 * which is correct for playback but would hide the "this block exists but
 * will never air" case from the calendar/timeline views too.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} block The schedule block.
 * @returns {boolean} True when the block's trigger matches.
 */
export function matchesTrigger(atMs, block) {
  const t = block.trigger;
  if (!t) return false;
  if (t.type === 'dateRange') {
    // The date range is judged on the day the occurrence started (see ownerInstant), so a wrapped
    // 22-2 window on the range's last day still airs its tail after midnight.
    const owner = ownerInstant(atMs, t);
    return inDateRange(owner, effectiveTrigger(t, owner)) && matchesDateRangeNarrowing(atMs, t);
  }
  return matchesDayOfWeek(atMs, t);
}

/**
 * ch.blocks[] entries whose trigger matches `atMs` and which actually carry
 * content, ranked highest-priority-first (ties broken by array order) —
 * the candidate order resolveActiveSource walks looking for a usable source.
 * Exported (in addition to being used internally) so the setup screen's
 * per-channel calendar can flag days where more than one block's trigger
 * overlaps, not just show the single winner resolveActiveSource picks.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {Array<object>} The matching blocks, highest priority first.
 */
export function matchingBlocks(ch, atMs) {
  return (ch.blocks || [])
    .map((b, idx) => ({ b, idx }))
    .filter(({ b }) => ((b.files && b.files.length > 0) || b.simulcast != null) && matchesTrigger(atMs, b))
    .sort((x, y) => (y.b.priority || 0) - (x.b.priority || 0) || x.idx - y.idx)
    .map(({ b }) => b);
}

/**
 * Exported so the setup screen's calendar can read/write the same
 * per-day dayOverrides key a daily/weekly block already uses internally,
 * without duplicating the "MM-DD" formatting rule in two places.
 * @param {number} dateMs An instant on the day, in ms.
 * @returns {string} The 'MM-DD' key.
 */
export function mdKey(dateMs) {
  const d = new Date(dateMs);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Calendar-day step (not +/-24h): a DST day is 23 or 25 hours long.
 * @param {number} dayStartMs A local midnight, in ms.
 * @param {number} n Days to add; may be negative.
 * @returns {number} The resulting instant, in ms.
 */
function addLocalDays(dayStartMs, n) {
  const d = new Date(dayStartMs);
  d.setDate(d.getDate() + n);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Local midnight of the day containing `dateMs`.
 * @param {number} dateMs An instant, in ms.
 * @returns {number} Local midnight, in ms.
 */
function startOfLocalDay(dateMs) {
  const d = new Date(dateMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Local timestamp of the actual calendar date (this cycle, handling a range
 * that wraps New Year like Dec 20 -> Jan 5) that a dateRange trigger's
 * `start` falls on — i.e. "day 0" for daily/weekly mode's day-index.
 * @param {number} dayStartMs Local midnight of a day in the cycle, in ms.
 * @param {object} t The dateRange trigger.
 * @returns {number} Local midnight of the cycle's start day, in ms.
 */
function cycleStartMs(dayStartMs, t) {
  const d = new Date(dayStartMs);
  const year = d.getFullYear();
  const startThisYear = new Date(year, t.startMonth - 1, t.startDay, 0, 0, 0, 0).getTime();
  const endThisYear = new Date(year, t.endMonth - 1, t.endDay, 0, 0, 0, 0).getTime();
  if (startThisYear <= endThisYear) return startThisYear; // non-wrapping range
  const curKey = dateKey(d.getMonth() + 1, d.getDate());
  const startKey = dateKey(t.startMonth, t.startDay);
  return curKey >= startKey ? startThisYear : new Date(year - 1, t.startMonth - 1, t.startDay, 0, 0, 0, 0).getTime();
}

/**
 * Exported for the promo/leadDays bumper (interstitials.js's
 * eligiblePromoEntries) — the next upcoming instant a dateRange block's own
 * range begins, purely forward-looking (unlike cycleStartMs above, which
 * finds the cycle *containing* a given day, including a cycle that already
 * started). If fromMs is already inside or past this year's occurrence,
 * rolls to next year's — a promo naturally shouldn't fire once the thing
 * it's promoting has already started airing (resolveActiveSource would
 * already be showing the block itself by then).
 * @param {object} block The schedule block.
 * @param {number} fromMs Where to search from, in ms.
 * @returns {number} The next range start in ms, or Infinity for a block without a dateRange
 *   trigger.
 */
export function nextBlockStartMs(block, fromMs) {
  if (block.trigger.type !== 'dateRange') return Infinity;
  const year = new Date(fromMs).getFullYear();
  const startIn = (y) => {
    const t = effectiveTrigger(block.trigger, new Date(y, 5, 15).getTime()); // a Thanksgiving start depends on the year
    return new Date(y, t.startMonth - 1, t.startDay, 0, 0, 0, 0).getTime();
  };
  const startThisYear = startIn(year);
  if (fromMs <= startThisYear) return startThisYear;
  return startIn(year + 1);
}

/**
 * For a block marked `anchorToRange`: the anchor is its date range's own start in
 * the year being viewed (plus the block's start hour), not one fixed timestamp, so
 * a daily block begins with its first title every year and a Thanksgiving weekend
 * begins at midnight on Thanksgiving whatever the date is. Without the flag the
 * block's stored anchor is used as before.
 * @param {object} block The schedule block.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {number} The anchor, in ms.
 */
function rangeAnchorMs(block, atMs) {
  const t = effectiveTrigger(block.trigger, atMs);
  const start = new Date(cycleStartMs(startOfLocalDay(atMs), t));
  start.setHours(Number.isInteger(t.startHour) ? t.startHour : 0, 0, 0, 0);
  return start.getTime();
}

/**
 * Whole local calendar days since a fixed epoch, so a difference between two of
 * these is a day count that a 23- or 25-hour DST day cannot throw off.
 * @param {number} ms An instant, in ms.
 * @returns {number} The local day number.
 */
function localDayNumber(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
}

/**
 * Counters for dynamic bumper text ({dayNumber}, {daysLeft} — playback/breaks.js),
 * e.g. "DAY 7 OF 25". `month`/`day` name a calendar date in atMs's own year:
 *   dayNumber  1 on that date, 2 the next day, …; null before it
 *   daysLeft   days remaining until that date (0 on it); null after it
 * With no date they use the active dateRange block's own range instead (a daily
 * block run, or any multi-day block) — which is useless for a run of one-day
 * blocks, hence the explicit date. Pure: depends only on (ch, atMs).
 * @param {string} kind `dayNumber` or `daysLeft`.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {number} [month] The target date's month, 1-12.
 * @param {number} [day] The target date's day.
 * @returns {?number} The counter, or null when it does not apply.
 */
export function dayCounter(kind, ch, atMs, month, day) {
  let startMs = null;
  let endMs = null;
  if (month && day) {
    const target = new Date(new Date(atMs).getFullYear(), month - 1, day).getTime();
    if (kind === 'dayNumber') startMs = target; else endMs = target;
  } else {
    const block = resolveActiveSource(ch, atMs).block;
    const t = block && effectiveTrigger(block.trigger, atMs);
    if (!t || t.type !== 'dateRange') return null;
    startMs = cycleStartMs(startOfLocalDay(atMs), t);
    if (kind === 'daysLeft') {
      const year = new Date(startMs).getFullYear();
      endMs = new Date(year, t.endMonth - 1, t.endDay).getTime();
      if (endMs < startMs) endMs = new Date(year + 1, t.endMonth - 1, t.endDay).getTime();
    }
  }
  const today = localDayNumber(atMs);
  if (kind === 'dayNumber') {
    const n = today - localDayNumber(startMs) + 1;
    return n >= 1 ? n : null;
  }
  const left = localDayNumber(endMs) - today;
  return left >= 0 ? left : null;
}

/**
 * Fills {dayNumber[:M/D]} and {daysLeft[:M/D]} in a bumper template; a counter
 * that does not apply right now becomes empty text rather than a wrong number.
 * @param {string} template The bumper text template.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {string} The filled text.
 */
export function fillDayCounters(template, ch, atMs) {
  const fill = (kind) => (_m, month, day) => {
    const n = dayCounter(kind, ch, atMs, month ? Number(month) : null, day ? Number(day) : null);
    return n == null ? '' : String(n);
  };
  return template
    .replace(/\{dayNumber(?::(\d{1,2})\/(\d{1,2}))?\}/g, fill('dayNumber'))
    .replace(/\{daysLeft(?::(\d{1,2})\/(\d{1,2}))?\}/g, fill('daysLeft'));
}

/**
 * Whether a day is the last day of a dateRange trigger's range.
 * @param {number} dayStartMs Local midnight of the day, in ms.
 * @param {object} t The dateRange trigger.
 * @returns {boolean} True on the range's end date.
 */
function isLastDayOfRange(dayStartMs, t) {
  const d = new Date(dayStartMs);
  return dateKey(d.getMonth() + 1, d.getDate()) === dateKey(t.endMonth, t.endDay);
}

/**
 * Local timestamp a given day unlocks at — that day's own
 * dayOverrides[key].unlockTime ("HH:MM") if set, else midnight.
 * @param {object} block The schedule block.
 * @param {number} dayStartMs Local midnight of the day, in ms.
 * @returns {number} The unlock instant, in ms.
 */
function unlockMsFor(block, dayStartMs) {
  const ov = block.dayOverrides && block.dayOverrides[mdKey(dayStartMs)];
  if (!ov || !ov.unlockTime) return dayStartMs;
  const [h, m] = ov.unlockTime.split(':').map(Number);
  const d = new Date(dayStartMs);
  d.setHours(h || 0, m || 0, 0, 0);
  return d.getTime();
}

/**
 * Which single file (or, on the block's finale day, a signal to marathon
 * the whole folder) is "current" for a given local day within a
 * daily/weekly block — walking backward through `skip` blackout days so the
 * previous day's item stays current. Returns null once it walks back before
 * the block's own start (caller falls through to the next candidate/default).
 * @param {object} block The schedule block.
 * @param {number} dayStartMs Local midnight of the day, in ms.
 * @param {number} safety How many more days it may walk back; null once it reaches 0.
 * @returns {?object} { file } for the day's file, { finale: true } on the finale day, or null.
 */
function resolveDayContent(block, dayStartMs, safety) {
  if (safety <= 0) return null;
  const t = effectiveTrigger(block.trigger, dayStartMs);
  if (dayStartMs < cycleStartMs(dayStartMs, t)) return null;
  const ov = block.dayOverrides && block.dayOverrides[mdKey(dayStartMs)];
  if (ov && ov.skip) return resolveDayContent(block, addLocalDays(dayStartMs, -1), safety - 1);
  if (block.finale && isLastDayOfRange(dayStartMs, t)) {
    return { finale: true };
  }
  if (ov && ov.file) {
    const pinned = block.files.find((f) => f.path === ov.file);
    if (pinned) return { file: ov.title ? { ...pinned, title: ov.title } : pinned };
  }
  const stepDays = block.mode === 'weekly' ? 7 : 1;
  const dayIndex = Math.floor(Math.round((dayStartMs - cycleStartMs(dayStartMs, t)) / DAY_MS) / stepDays);
  const base = block.files[dayIndex % block.files.length];
  return { file: ov && ov.title ? { ...base, title: ov.title } : base };
}

/**
 * Resolves a daily/weekly-mode block to the same {files, anchor, key} shape
 * computeSourcePosition already understands: a single "today's" file (or,
 * on a finale day, the whole block folder) looping against its unlock
 * instant — so no new position math is needed, only new source selection.
 * Returns null if there's nothing to show yet (walked back past the
 * block's own start), so resolveActiveSource tries the next candidate.
 * @param {object} block The schedule block.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {?object} The source ({ files, anchor, key, block }), or null.
 */
function resolveDailySource(block, atMs) {
  const today = startOfLocalDay(atMs);
  const effectiveDay = atMs < unlockMsFor(block, today) ? addLocalDays(today, -1) : today;
  const content = resolveDayContent(block, effectiveDay, DAILY_SAFETY_CAP);
  if (!content) return null;
  if (content.finale) {
    return { files: block.files, anchor: effectiveDay, key: `${block.id}-finale`, block };
  }
  return {
    files: [content.file], anchor: unlockMsFor(block, effectiveDay),
    key: `${block.id}-${mdKey(effectiveDay)}`, block,
  };
}

/**
 * The calendar day a dayOfWeek trigger's current occurrence "belongs to" —
 * normally just atMs's own local day, but for a midnight-wrapping hour range
 * (e.g. 22-2) the post-midnight tail (hour < startHour) still belongs to the
 * occurrence that started the evening before, so weekly-occurrence counting
 * doesn't see it as a separate, discontinuous day.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} t The trigger ({ startHour, endHour, days?, ... }).
 * @returns {number} Local midnight of the owning day, in ms.
 */
function occurrenceDayFor(atMs, t) {
  return startOfLocalDay(ownerInstant(atMs, t));
}

/**
 * Next (or same-day) local-midnight timestamp on which `weekday` (0=Sun..
 * 6=Sat) falls, on or after dateMs — so a block's first real occurrence
 * (the first time its day/hour trigger actually matches after creation)
 * lands at occurrence index 0, not some earlier date the block never aired.
 * @param {number} dateMs The earliest allowed instant, in ms.
 * @param {number} weekday The weekday, 0 (Sunday) to 6.
 * @returns {number} Local midnight of that weekday, in ms.
 */
function alignToWeekday(dateMs, weekday) {
  const d = new Date(dateMs);
  const diff = (weekday - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Weekly-rotation mode for a standing dayOfWeek block (e.g. every Friday
 * 8-10pm) — a different file from the block's folder each week instead of
 * looping the whole folder, the weekly "movie premiere night" pattern. Mirrors
 * resolveDailySource's shape (one file, anchored to when this occurrence's
 * window opened) but keyed by weekly occurrence count instead of calendar
 * date, since a dayOfWeek trigger has no calendar "day 1" of its own — the
 * block's own `anchor` (set when its folder was assigned) stands in for
 * that, aligned to the trigger's weekday so occurrence counting starts from
 * a real occurrence of that day rather than an arbitrary scan date. Only
 * meaningful (and only offered in the setup UI) for a trigger with exactly
 * one day selected — a multi-day trigger has no single "once a week" cadence
 * to rotate against. Returns null if there's nothing to show yet (the
 * current occurrence is before the block's own first occurrence), mirroring
 * resolveDailySource's same null-on-not-started-yet contract.
 * @param {object} block The schedule block.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {?object} The source ({ files, anchor, key, block }), or null.
 */
function resolveWeeklyOccurrenceSource(block, atMs) {
  const t = block.trigger;
  const weekday = t.days[0];
  // Falls back to atMs (not Date.now()) for a block missing its anchor —
  // keeps this consistent with the viewNow() discipline (time-machine scrubs
  // would otherwise resolve against real wall time) and, since atMs tracks
  // the query instant itself, resolves deterministically to occurrence 0
  // every call instead of drifting with whatever moment Date.now() happened
  // to be evaluated at.
  const anchorMs = block.anchor || atMs;
  const alignedAnchorDay = alignToWeekday(anchorMs, weekday);
  const occurrenceDay = occurrenceDayFor(atMs, t);
  const occurrenceIndex = Math.round((occurrenceDay - alignedAnchorDay) / (7 * DAY_MS));
  if (occurrenceIndex < 0 || !block.files.length) return null;
  const file = block.files[occurrenceIndex % block.files.length];
  const windowStart = new Date(occurrenceDay);
  windowStart.setHours(t.startHour, 0, 0, 0);
  return { files: [file], anchor: windowStart.getTime(), key: `${block.id}-w${occurrenceIndex}`, block };
}

/**
 * How many days from `fromDay` (inclusive) to `toDay` (exclusive) fall on one of `days`
 * (0 = Sunday; empty means every day). Both are local midnights.
 * @param {number} fromDay Local midnight, in ms.
 * @param {number} toDay Local midnight, in ms.
 * @param {?number[]} days The weekdays that count.
 * @returns {number} The count (negative when toDay is before fromDay).
 */
export function countMatchingDays(fromDay, toDay, days) {
  const total = localDayNumber(toDay) - localDayNumber(fromDay);
  if (!days || !days.length || days.length >= 7) return total;
  if (total < 0) return -countMatchingDays(toDay, fromDay, days);
  const weeks = Math.floor(total / 7);
  let count = weeks * days.length;
  const startDay = new Date(fromDay).getDay();
  for (let i = 0; i < total % 7; i += 1) if (days.includes((startDay + weeks * 7 + i) % 7)) count += 1;
  return count;
}

/**
 * When the current occurrence of a block's window opened (its start hour on the day the
 * occurrence belongs to), for a block with hours; null for one with none (a whole-day range).
 * @param {object} t The trigger.
 * @param {number} atMs The instant, in ms.
 * @returns {?number} The window start, in ms.
 */
function windowStartMs(t, atMs) {
  if (t.startHour == null || t.endHour == null) return null;
  const d = new Date(occurrenceDayFor(atMs, t));
  d.setHours(t.startHour, 0, 0, 0);
  return d.getTime();
}

/**
 * The block's first day that counts: the first day, on or after its anchor, that matches its
 * weekdays and whose window hasn't already ended by the anchor.
 * @param {object} block The block.
 * @param {number} atMs Fallback when the block has no anchor.
 * @returns {number} Local midnight, in ms.
 */
function firstMatchingDay(block, atMs) {
  const t = block.trigger;
  const days = t.days || [];
  const anchor = block.anchor || atMs;
  let day = startOfLocalDay(anchor);
  if (t.startHour != null && t.endHour != null) {
    const end = new Date(day);
    end.setHours(t.startHour, 0, 0, 0);
    const windowH = (((t.endHour - t.startHour) % 24) + 24) % 24 || 24;
    if (end.getTime() + windowH * 3600000 <= anchor) day = addLocalDays(day, 1);
  }
  for (let i = 0; i < 7 && days.length && !days.includes(new Date(day).getDay()); i += 1) day = addLocalDays(day, 1);
  return day;
}

/**
 * "Air one episode per day" (docs/design/18 §10) for a day-of-week block: the nth day it airs since
 * its anchor shows the nth file, counted from the calendar, never from what aired.
 * @param {object} block The schedule block (mode 'daily', dayOfWeek trigger).
 * @param {number} atMs The instant, in ms.
 * @returns {?object} The source ({ files, anchor, key, block, single }), or null before it starts.
 */
function resolveStrippedSource(block, atMs) {
  const t = block.trigger;
  const occurrenceDay = occurrenceDayFor(atMs, t);
  const index = countMatchingDays(firstMatchingDay(block, atMs), occurrenceDay, t.days);
  if (index < 0 || !block.files.length) return null;
  const start = new Date(occurrenceDay);
  start.setHours(t.startHour || 0, 0, 0, 0);
  return { files: [block.files[index % block.files.length]], anchor: start.getTime(), key: `${block.id}-s${index}`, block, single: true };
}

/**
 * A block's "When the block comes on" (docs/design/18 §10): pick up where the clock says (as
 * always), start from its first show each time it comes on, or carry on where it left off,
 * counting only the block's own airtime. Only for a block with hours; a loop block otherwise.
 * @param {object} source The block's source.
 * @param {number} atMs The instant, in ms.
 * @returns {object} The source, or a copy with its anchor (and key) moved.
 */
function applyBlockStart(source, atMs) {
  const block = source && source.block;
  if (!block || source.single || source.simulcast != null) return source;
  const mode = settingFor('block-start', { block, config: S.config || {} });
  if (mode !== 'first' && mode !== 'continue') return source;
  const t = block.trigger;
  const start = windowStartMs(t, atMs);
  if (start == null) {
    // A whole-day date range: its first show at the range's own start each year.
    return t.type === 'dateRange' && mode === 'first' ? { ...source, anchor: rangeAnchorMs(block, atMs) } : source;
  }
  if (mode === 'first') return { ...source, anchor: start, key: `${source.key}@w${start}` };
  const windowMs = ((((t.endHour - t.startHour) % 24) + 24) % 24 || 24) * 3600000;
  const fromDay = t.type === 'dateRange' ? cycleStartMs(occurrenceDayFor(atMs, t), effectiveTrigger(t, atMs)) : firstMatchingDay(block, atMs);
  const before = Math.max(0, countMatchingDays(fromDay, occurrenceDayFor(atMs, t), t.days));
  return { ...source, anchor: start - before * windowMs, key: `${source.key}@w${start}` };
}

/**
 * The channel a channel number names, from the config.
 * @param {number} number The channel number.
 * @returns {?object} The channel, or null.
 */
function channelByNumber(number) {
  return indexedChannel(number);
}

/**
 * Play order and restart (core/play-order.js), then a block's start mode, fit to time slots and the
 * break plan, in that order, on whichever source won.
 * @param {object} ch The channel.
 * @param {object} source The raw source.
 * @param {number} atMs The instant, in ms.
 * @returns {object} The source as it airs.
 */
export function finishSource(ch, source, atMs) {
  return applyBreakPlan(ch, applyFit(ch, applyPlayOrder(ch, applyBlockStart(source, atMs), atMs)));
}

/**
 * Which file list + anchor is broadcasting on this channel at a given
 * moment: highest-priority matching block wins (daily/weekly dateRange
 * blocks resolve via resolveDailySource, weekly-mode dayOfWeek blocks via
 * resolveWeeklyOccurrenceSource, instead of playing their folder straight
 * through), else the channel's default folder.
 * Fit to time slots (core/fit.js) is applied last, to whichever source won,
 * so every caller sees programs on the grid when the channel has it on. A
 * source that isn't fitted gets its break plan instead (interstitials.js
 * applyBreakPlan): each file's ad breaks laid into its own air time, so the
 * program pauses for them rather than running on underneath.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {object} The source ({ files, anchor, key, block }, plus `fit` or `breakPlan` when applied).
 */
export function resolveActiveSource(ch, atMs, depth = 0) {
  // Overnight, a channel can carry another one (BROADCAST HOURS › off the air).
  if (depth < 2 && carryingOvernight(ch, atMs)) {
    const other = overnightCarry(ch);
    const carried = resolveActiveSource(other, atMs, depth + 1);
    return { ...carried, block: null, key: `overnight:${carried.key}`, simulcast: other.number };
  }
  // A booked slot of the grid (docs/design/20 C2) wins over blocks and the loop; hours no slot covers
  // fall through to them as before.
  const slotted = gridSourceAt(ch, atMs);
  if (slotted) return finishSource(ch, slotted, atMs);
  const candidates = matchingBlocks(ch, atMs);
  for (let i = 0; i < candidates.length; i++) {
    const b = candidates[i];
    // A block that carries another channel airs that channel's schedule as it
    // stands (its own fit and breaks); a loop of channels carrying each other stops here.
    if (b.simulcast != null) {
      const other = channelByNumber(Number(b.simulcast));
      if (!other || other === ch || depth >= 2) continue;
      const carried = resolveActiveSource(other, atMs, depth + 1);
      return { ...carried, block: b, key: `${b.id}-sim:${carried.key}`, simulcast: other.number };
    }
    const source = sourceFromBlock(b, atMs);
    if (source) return finishSource(ch, source, atMs); // null: walked back past this block's own start — try the next candidate
  }
  return finishSource(ch, { files: ch.files, anchor: ch.anchor, key: -1, block: null }, atMs);
}

/**
 * What one matching block airs at atMs, or null when it has nothing yet (a
 * daily/weekly run that hasn't started). The caller has already decided the
 * block matches and has content. Exported so the rule-stack resolver
 * (programming-rules.js) plays a block exactly the way this file does.
 * @param {object} b The matching schedule block.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {?object} The source ({ files, anchor, key, block }), or null.
 */
export function sourceFromBlock(b, atMs) {
  if (b.trigger.type === 'dateRange' && (b.mode === 'daily' || b.mode === 'weekly')) {
    const daily = resolveDailySource(b, atMs);
    return daily && !daily.key.endsWith('-finale') ? { ...daily, single: true } : daily;
  }
  if (b.trigger.type === 'dayOfWeek' && b.mode === 'daily') {
    return resolveStrippedSource(b, atMs);
  }
  if (b.trigger.type === 'dayOfWeek' && b.mode === 'weekly' && b.trigger.days && b.trigger.days.length === 1) {
    const weekly = resolveWeeklyOccurrenceSource(b, atMs);
    return weekly && { ...weekly, single: true };
  }
  const anchor = b.anchorToRange && b.trigger.type === 'dateRange' ? rangeAnchorMs(b, atMs) : b.anchor;
  return { files: b.files, anchor, key: b.id, block: b };
}

// Next wall-clock instant where the channel's active source changes, or
// Infinity if it never does within the scan window. For a daily/weekly
// block (outside its finale day) this is computed exactly — the next
// unlock instant — rather than scanned, so a custom (non-hour-aligned)
// unlockTime retunes at the right minute instead of drifting up to an hour
// late. Everything else falls back to an hourly scan up to 35 days ahead: a
// day-of-week-scoped block can be up to a week out, and a date-range block
// can be much further (e.g. checked from Nov 1 for a Dec 1 start) — 35 days
// covers "coming up soon" while staying cheap (840 hourly steps). Anything
// further out isn't wrong, it just won't self-correct proactively until the
// next tune/retune brings it into this window.
const BOUNDARY_SCAN_HOURS = 24 * 35;

/**
 * Next instant at or after `fromMs` where the channel's active source can change.
 * capMs (optional): a caller that only cares whether a boundary falls
 * before some known instant — getChannelSchedule below is the main one,
 * which immediately clamps this function's return value to its own
 * windowEnd via Math.min() either way — can pass that instant here so the
 * scan itself stops there too, instead of always walking up to the full
 * 35-day/840-hour range only to have most of that precision thrown away by
 * the caller's own clamp a moment later. Returning Infinity for "nothing
 * found before capMs" produces the exact same Math.min(boundary, windowEnd)
 * result a full scan would have, since a true boundary beyond windowEnd
 * clamps to windowEnd either way — this is a pure performance change, the
 * visible result for that caller is identical. Omit capMs for the original
 * "give me the real next boundary" behavior (e.g. arming a retune timer).
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search from, in ms.
 * @param {number} [capMs] Stop scanning at this instant.
 * @returns {number} The boundary in ms, or Infinity when none is found.
 */
export function nextSourceBoundary(ch, fromMs, capMs) {
  // A grid's slots start and end on any minute; the hourly scan below wouldn't see a :30 edge.
  const gridEdge = nextGridEdge(ch, fromMs);
  if ((!ch.blocks || ch.blocks.length === 0) && restartHourFor(ch, null) == null && !overnightCarry(ch)) return gridEdge;
  if (Number.isFinite(gridEdge)) capMs = capMs != null ? Math.min(capMs, gridEdge) : gridEdge;
  const from = resolveActiveSource(ch, fromMs);
  const b = from.block;
  const isDailyRollover = b && b.trigger.type === 'dateRange' && (b.mode === 'daily' || b.mode === 'weekly') &&
    !from.key.endsWith('-finale');
  let fast = null;
  if (isDailyRollover) {
    const today = startOfLocalDay(fromMs);
    const todayUnlock = unlockMsFor(b, today);
    const t = b.trigger;
    // An hour-window narrowing (see matchesDateRangeNarrowing) also cuts the
    // day off early, at endHour, not just at the next day's unlock — same
    // "same-day window only" assumption an advent-mode block's daily airtime
    // already makes elsewhere (no midnight-wrap support here).
    if (t.startHour != null && t.endHour != null) {
      const windowEnd = new Date(today);
      windowEnd.setHours(t.endHour, 0, 0, 0);
      if (fromMs < todayUnlock) fast = todayUnlock;
      else if (fromMs < windowEnd.getTime()) fast = windowEnd.getTime();
    }
    if (fast == null) fast = fromMs < todayUnlock ? todayUnlock : unlockMsFor(b, addLocalDays(today, 1));
    // Never hand back a time at/before fromMs (DST oddities): fall through to the scan.
    if (!(fast > fromMs)) fast = null;
  }
  // The scan also runs for the fast path, capped at its value, so a different
  // block taking over before the unlock/window end is still noticed.
  const scanCap = fast != null ? (capMs != null ? Math.min(capMs, fast) : fast) : capMs;
  const d = new Date(fromMs);
  d.setMinutes(0, 0, 0);
  for (let i = 1; i <= BOUNDARY_SCAN_HOURS; i++) {
    const hourStart = d.getTime() + i * 3600000;
    if (scanCap != null && hourStart > scanCap) break;
    if (hourStart > fromMs && resolveActiveSource(ch, hourStart).key !== from.key) {
      return Math.min(fast != null ? Math.min(hourStart, fast) : hourStart, gridEdge);
    }
  }
  return Math.min(fast != null ? fast : Infinity, gridEdge);
}

/**
 * A channel's broadcast day — outside these hours it goes off the air
 * entirely (a sign-off card, see showSignOffCard in playback.js) rather
 * than playing content, independent of blocks/default folder. Disabled
 * (the default, and every channel before this existed) means "broadcasts
 * around the clock," so this is purely additive.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {boolean} True when the channel is on the air.
 */
export function isWithinBroadcastHours(ch, atMs) {
  const bh = ch.broadcastHours;
  if (!bh || !bh.enabled) return true;
  // Carrying another channel overnight keeps this one on the air (overnightCarry).
  if (bh.offAir === 'simulcast' && overnightCarry(ch)) return true;
  return hourInRange(new Date(atMs).getHours(), bh);
}

/**
 * The channel a channel carries outside its broadcast hours (broadcastHours.offAir 'simulcast'),
 * or null when it signs off or shows a test pattern instead.
 * @param {object} ch The channel config.
 * @returns {?object} The carried channel, or null.
 */
export function overnightCarry(ch) {
  const bh = ch && ch.broadcastHours;
  if (!bh || !bh.enabled || bh.offAir !== 'simulcast' || bh.offAirChannel == null) return null;
  const other = channelByNumber(Number(bh.offAirChannel));
  return other && other !== ch ? other : null;
}

/**
 * Whether an instant is outside a channel's broadcast hours that carry another channel.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms.
 * @returns {boolean} True while it carries the other channel.
 */
function carryingOvernight(ch, atMs) {
  return !!overnightCarry(ch) && !hourInRange(new Date(atMs).getHours(), ch.broadcastHours);
}

/**
 * Next wall-clock instant the broadcast-hours gate flips (sign-on or
 * sign-off). Unlike nextSourceBoundary/nextCommercialsBoundary above, this
 * gate is a single flat hour-range check with no per-block priority
 * interactions to reconcile — it flips at exactly two local wall-clock
 * instants per day (startHour:00 and endHour:00), so the next flip is
 * computed directly instead of scanned, same "exact instant, not scanned"
 * treatment nextSourceBoundary already gives a daily/weekly block's unlock
 * time above. Using Date#setHours (not raw ms arithmetic) for the candidate
 * instants means this self-handles DST the same way that fast path does.
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search from, in ms.
 * @returns {number} The next flip in ms, or Infinity when broadcast hours are off or cover the
 *   whole day.
 */
export function nextBroadcastHoursBoundary(ch, fromMs) {
  const bh = ch.broadcastHours;
  if (!bh || !bh.enabled) return Infinity;
  if (bh.startHour === bh.endHour) return Infinity; // full-day (hourInRange always true) — never flips
  const fromState = isWithinBroadcastHours(ch, fromMs);
  const dayStart = startOfLocalDay(fromMs);
  for (let day = 0; day <= 1; day++) {
    const base = new Date(addLocalDays(dayStart, day));
    const candidates = [bh.startHour, bh.endHour]
      .map((h) => { const d = new Date(base); d.setHours(h, 0, 0, 0); return d.getTime(); })
      .filter((t) => t > fromMs)
      .sort((a, b) => a - b);
    for (const t of candidates) {
      if (isWithinBroadcastHours(ch, t) !== fromState) return t;
    }
  }
  return Infinity; // unreachable in practice (a non-degenerate gate always flips within 24h) — same "never found" contract as the scan it replaces
}

/**
 * Backward counterpart of nextBroadcastHoursBoundary — the most recent
 * instant at/before fromMs where the gate flipped *into* fromMs's current
 * state. Needed for the sign-on bumper (interstitials.js): a few seconds
 * after sign-on, the channel is already back "within broadcast hours," so
 * the forward-only function above can't find the boundary just crossed —
 * this one looks the other direction for exactly that case. -Infinity (not
 * found within the scan window) mirrors nextBroadcastHoursBoundary's
 * Infinity sentinel, both meant to be checked with isFinite().
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search from, in ms.
 * @returns {number} The last flip in ms, or -Infinity when broadcast hours are off.
 */
export function prevBroadcastHoursBoundary(ch, fromMs) {
  const bh = ch.broadcastHours;
  if (!bh || !bh.enabled) return -Infinity;
  const fromState = isWithinBroadcastHours(ch, fromMs);
  const d = new Date(fromMs);
  d.setMinutes(0, 0, 0);
  let hourStart = d.getTime();
  for (let i = 0; i <= BOUNDARY_SCAN_HOURS; i++) {
    const prevHourStart = hourStart - 3600000;
    if (isWithinBroadcastHours(ch, prevHourStart) !== fromState) return hourStart;
    hourStart = prevHourStart;
  }
  return -Infinity;
}

// Which commercials config applies to a channel at a given moment. An ad
// preset (S.config.interstitials.presets — setup-interstitials.js's AD
// PRESETS panel) wins over everything else whenever it matches: a preset can
// be scoped to specific channels, specific content tags, or both (AND'd when
// both are set) — a tag-scoped preset exists to give a specific *show* its
// own break structure (a 30-min cartoon's 2-episode pod layout, a 2-hour
// movie's spread-out breaks) regardless of which channel/block it airs on; a
// channel-scoped preset exists to give a whole channel its own break
// structure without having to tag every file on it. Falling short of a preset match,
// falls back to the highest-priority block that both matches its trigger
// right now AND carries its own `commercials` override, else the channel's
// default. Deliberately independent of resolveActiveSource for the
// block/channel fallback — a block can override ad settings for its hours
// without also overriding content (a "quiet hours" block with no folder).
// Memoized on (channel, exact atMs, fileTags) — this function is pure given
// those inputs, but nextCommercialsBoundary below calls it in an hour-by-hour
// scan, and the guide/setup-schedule preview paths re-query the same handful
// of (channel, hour) pairs on every tick even when nothing changed. Keyed on
// S.configGeneration rather than any object identity, since config is
// mutated in place with no version field of its own (see CLAUDE.md's "Config
// mutation" section) — the cache is simply thrown away whenever that
// generation counter shows config has moved on, so a stale entry can never
// outlive the edit that invalidated it. Capped in size so a long session
// scanning many distinct timestamps within one generation can't grow this
// unbounded.
//
// Per channel OBJECT, not ch.number: an edit preview (schedule-query.js
// diffSchedules) resolves a proposed copy of a channel that shares its number,
// and a number key would hand the copy the live channel's ad policy.
const RAC_CACHE_MAX = 2000;
let racCaches = new WeakMap();
let racCacheGen = -1;

/**
 * The ad policy in effect on a channel at an instant: flow, preset, block override or channel
 * default. Memoized per channel object and keyed on `S.configGeneration`; see the comment above
 * `RAC_CACHE_MAX`.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {string[]} [fileTags] The airing file's tags.
 * @returns {{commercials: object, key: *}} The ad policy and a key naming where it came from.
 */
export function resolveActiveCommercials(ch, atMs, fileTags) {
  if (S.configGeneration !== racCacheGen) {
    racCaches = new WeakMap();
    racCacheGen = S.configGeneration;
  }
  let racCache = racCaches.get(ch);
  if (!racCache) {
    racCache = new Map();
    racCaches.set(ch, racCache);
  } else if (racCache.size > RAC_CACHE_MAX) {
    racCache.clear();
  }
  const tagKey = fileTags && fileTags.length ? fileTags.join(',') : '';
  const cacheKey = `${atMs}|${tagKey}`;
  const cached = racCache.get(cacheKey);
  if (cached) return cached;
  const result = computeActiveCommercials(ch, atMs, fileTags);
  racCache.set(cacheKey, result);
  return result;
}

/**
 * The uncached work behind `resolveActiveCommercials`.
 * @param {object} ch The channel config.
 * @param {?number} atMs The instant, in ms since the epoch (null from commercialsForPlan).
 * @param {string[]} [fileTags] The airing file's tags.
 * @param {?object} [planBlock] Set by commercialsForPlan: the source's own block (or null), the
 *   only block whose ad override counts. Left undefined, the block is looked up by the clock.
 * @returns {{commercials: object, key: *}} The ad policy and a key naming where it came from.
 */
function computeActiveCommercials(ch, atMs, fileTags, planBlock) {
  // ch.adsEnabled is the channel-level kill-switch — false means no breaks at
  // all on this channel regardless of flows, presets, or block overrides.
  if (ch.adsEnabled === false) return { commercials: { enabled: false }, key: 'disabled' };

  const tags = fileTags || [];
  const flow = matchingFlows(ch, tags)[0];

  // Channel and content-tag constraints are independent gates, both applied
  // whenever set (AND, not "tags only matter if there's no channel scope") —
  // matching flowStepPreviewPaths' own channel+tag filtering (setup-
  // interstitials-flowbuilder.js) and the flow status banner's "FLOW ACTIVE
  // FOR CH X // SHOWS: #tag" wording, both of which already treat the two as
  // independently AND'd. Every flow's editor always shows both a channel
  // picker and a contentTags field, so a flow scoped to specific channels
  // that ALSO sets contentTags needs the tags enforced too — otherwise two
  // different show-specific flows aimed at the same channel would collapse
  // to "whichever comes first in the array wins for all of that channel's
  // content," with contentTags silently doing nothing.
  //
  // A file carrying NO tags at all is treated as "unknown," not "known
  // mismatch" — only rejected when it DOES carry tags and none of them
  // overlap with f.contentTags. Tagging every single file is real, optional
  // manual work (TITLES tab, setup-panels.js) that most libraries never
  // fully do; both of ensureFlowsConfig's own seeded default flows ship with
  // contentTags set (['cartoon','cartoon-30'], ['prime-show','drama-1h']),
  // so treating an untagged file as an automatic reject made mid-show
  // cadence (and every other flow-driven break) silently never fire for
  // untagged libraries — this is what "mid-show cadence never plays" turned
  // out to be. A flow's contentTags still fully differentiates once files
  // ARE tagged; it just no longer excludes content nobody has tagged yet.
  // (The matching itself is matchingFlows, below.)
  if (flow) return flowCommercials(flow, tags);
  // Channel and content-tag constraints are independent gates here — a
  // preset can be scoped to specific channels, specific content tags, or
  // both (AND'd when both are set). Unlike the flow match above, an untagged
  // file does NOT satisfy a tag scope here (it only skips the tag check when
  // there's no channel scope to fall back on — see below): almost all
  // content in a typical library is untagged, so treating "untagged" as "any
  // tag" the way flows do would make the first tag-scoped preset in the list
  // hijack commercials resolution for every untagged file on every channel,
  // silently replacing normal channel/block ad behavior (this actually
  // happened — it's what broke the time machine's break navigation). A
  // channel-only preset (no contentTags at all) is unaffected by this and
  // still always matches its channel regardless of tags, same as before.
  // (The matching itself is matchingPresets, below.)
  const preset = matchingPresets(ch, tags)[0];
  if (preset) return { commercials: preset, key: `preset:${preset.id}` };
  // planBlock: commercialsForPlan below, where the only block that can carry
  // ads is the source's own (the plan is never built when another one could).
  const adBlock = planBlock !== undefined ? (planBlock && planBlock.commercials ? planBlock : null) : matchingAdBlocks(ch, atMs)[0];
  if (adBlock) return { commercials: adBlock.commercials, key: adBlock.id };
  // Post-migration ch.commercials is deleted; fall back to the global default
  // cadence (S.config.commercials) so channels without a flow still get
  // interval-mode breaks, using the interval the Programming tab's GLOBAL
  // DEFAULT AD CADENCE panel configures. ch.adsEnabled was already verified
  // true (not false) at the top of this function, so force enabled: true —
  // the global config's own enabled flag is a legacy field (no UI exposes it
  // anymore) and would suppress ads for everyone if left as the default false.
  return { commercials: channelDefaultCommercials(ch, S.config.commercials), key: -1 };
}

/**
 * The ad policy a channel falls back to when no flow, preset or block sets one:
 * its own legacy commercials object, else the box-wide cadence with the
 * channel's own "Ad break every" (PROGRAMMING › AD BREAKS, ch.adIntervalMinutes) on top.
 * Exported for the rule-stack resolver (programming-rules.js).
 * @param {object} ch The channel config.
 * @param {?object} boxCommercials The box-wide cadence (`S.config.commercials`).
 * @returns {object} The ad policy.
 */
export function channelDefaultCommercials(ch, boxCommercials) {
  if (ch.commercials) return ch.commercials;
  const own = Number(ch.adIntervalMinutes);
  // Pod size is left out: buildPod reads "Commercials per break" itself, so a
  // channel's or block's own size (PROGRAMMING › AD BREAKS) wins over the box's.
  const { podMin: _podMin, podMax: _podMax, ...box } = boxCommercials || {};
  return { ...box, enabled: true, ...(own > 0 ? { intervalMinutes: own } : {}) };
}

/**
 * The ad policy for one file of a source whose breaks are planned into the
 * schedule (interstitials.js planBreaks): the same answer resolveActiveCommercials
 * gives while that source airs, but without a clock. The plan is only built when
 * no block other than the source's own carries an ad override, so the answer
 * can't depend on the time of day.
 * @param {object} ch The channel config.
 * @param {?object} block The source's own schedule block, or null.
 * @param {string[]} [fileTags] The file's tags.
 * @returns {{commercials: object, key: *}} The ad policy and a key naming where it came from.
 */
export function commercialsForPlan(ch, block, fileTags) {
  return computeActiveCommercials(ch, null, fileTags, block || null);
}

/**
 * The ad policy a matching flow sets for content carrying fileTags — the flow
 * branch of resolveActiveCommercials, exported so the rule-stack resolver
 * (programming-rules.js) builds exactly the same object.
 * @param {object} flow The interstitial flow.
 * @param {string[]} [fileTags] The airing file's tags.
 * @returns {{commercials: object, key: string}} The ad policy and its key.
 */
export function flowCommercials(flow, fileTags) {
  const tags = fileTags || [];
  const steps = flow.steps || [];
  const contentIndices = steps.map((s, i) => (s.type === 'contentSegment' ? i : -1)).filter((i) => i >= 0);
  const firstContentIdx = contentIndices.length > 0 ? contentIndices[0] : -1;
  const lastContentIdx = contentIndices.length > 0 ? contentIndices[contentIndices.length - 1] : -1;
  const segmentCount = contentIndices.length;

  const preSteps = firstContentIdx > 0 ? steps.slice(0, firstContentIdx) : (firstContentIdx === -1 ? steps : []);

  // For multi-segment flows (e.g. [bumpIn, content, adPod, content, bumpIn]):
  // - interSteps = steps strictly between the first and last contentSegment.
  //   These are the inter-episode interstitials (commercials, idents between
  //   episodes) and fire at every file boundary EXCEPT the last episode of
  //   each N-episode cycle.
  // - cycleEndSteps = steps after the last contentSegment (e.g. a trailing
  //   bump-in/station-id) that only fire once per full N-episode cycle —
  //   i.e. after episode N, 2N, 3N, … not after every single episode.
  // For single-segment flows (segmentCount <= 1), every boundary IS the
  // cycle end, so interSteps is empty and cycleEndSteps covers all post steps.
  let interSteps = [];
  let cycleEndSteps;
  if (segmentCount > 1) {
    // Between first and last content segment: inter-episode interstitials
    interSteps = steps.slice(firstContentIdx + 1, lastContentIdx);
    // After last content segment: end-of-cycle bumpers
    cycleEndSteps = lastContentIdx + 1 < steps.length ? steps.slice(lastContentIdx + 1) : [];
  } else {
    // Single-segment: everything after the content is a "cycle end" (fires every boundary)
    const postIdx = lastContentIdx >= 0 ? lastContentIdx + 1 : (firstContentIdx === -1 ? steps.length : 0);
    cycleEndSteps = postIdx < steps.length ? steps.slice(postIdx) : [];
  }

  // Exposed on the returned object as `postSteps` — interstitials.js's flow
  // builder reads that exact property name (its own "post" segment is the
  // inter-episode path, gated by hasPost below) — `interSteps` above is
  // just this function's own more descriptive local name for the same steps.
  const postSteps = interSteps;

  const adPodSteps = steps.filter((s) => s.type === 'adPod');

  // Legacy auto-derived percentage breakpoints from bare adPod steps when a
  // flow has no contentSegment markers at all (single-file breakpoint
  // model) — unchanged from before the explicit cadence panel (below)
  // existed, so old flows built this way keep behaving identically.
  let legacyBreakpoints = [];
  if (segmentCount === 0 && adPodSteps.length > 0) {
    for (let i = 1; i <= adPodSteps.length; i++) {
      legacyBreakpoints.push(Math.round((i / (adPodSteps.length + 1)) * 100 * 10) / 10);
    }
  }

  // Explicit mid-show ad cadence (flow.cadence — setup-interstitials-
  // flowbuilder.js's "MID-SHOW AD CADENCE" panel): the cadence-preset
  // functionality (a fixed "every N minutes" timer, or breaks "at set %
  // points") folded directly into the flow itself, so a flow no longer has
  // to give up per-show/per-movie cadence in exchange for its own bumper/
  // pod sequence — preSteps/postSteps/cycleEndSteps above still fire at
  // episode/file boundaries exactly as before; this additionally fires
  // *within* whichever content segment (or bare file, for a segment-less
  // flow) is currently airing, mirroring what resolveActiveCommercials'
  // own 'everyNMinutes'/'breakpoints' timing modes gave a channel/block/
  // preset before flows existed.
  const cadence = flow.cadence && flow.cadence.enabled ? flow.cadence : null;
  const midTiming = cadence ? (cadence.timing === 'everyNMinutes' ? 'everyNMinutes' : 'breakpoints') : 'breakpoints';
  const midBreakpoints = cadence ? (cadence.breakpoints || []) : legacyBreakpoints;
  const midIntervalMinutes = cadence ? cadence.intervalMinutes : null;
  // The cadence panel can additionally be scoped to only fire for certain
  // tagged content (cadence.contentTags — e.g. run mid-show breaks for
  // movies/specials but not shorts, within one flow that otherwise applies
  // to all of them) — unset/empty means "any content this flow already
  // applies to", the same wildcard convention every other contentTags gate
  // in the app uses (poolFor, interstitials.js; the flow's own contentTags
  // match above). Gated on `tags` (the CURRENTLY AIRING file's tags, passed
  // in by the caller), not the flow's own contentTags, so two differently-
  // tagged pieces of content under the same flow can get different cadence
  // treatment from tick to tick. An untagged file is "unknown," not a known
  // mismatch — same reasoning as the flow's own contentTags match above —
  // so it still gets cadence rather than silently losing it just because
  // nobody has tagged that particular file yet.
  const midTagsMatch = !cadence || !cadence.contentTags || !cadence.contentTags.length ||
    tags.length === 0 || cadence.contentTags.some((t) => tags.includes(t));
  const hasMid = cadence
    ? (midTagsMatch && (midTiming === 'everyNMinutes' ? !!midIntervalMinutes : midBreakpoints.length > 0))
    : midBreakpoints.length > 0;

  const podStep = adPodSteps[0] || {};
  return {
    commercials: {
      timing: 'flow',
      flowId: flow.id,
      breakpoints: midBreakpoints,
      segmentCount,
      podMin: podStep.podMin || 1,
      podMax: podStep.podMax || 3,
      bumpInTags: podStep.bumpInTags,
      commercialTags: podStep.commercialTags,
      bumpOutTags: podStep.bumpOutTags,
      adPodSteps,
      preSteps,
      postSteps,
      cycleEndSteps,
      hasPre: preSteps.length > 0,
      hasPost: postSteps.length > 0,
      hasCycleEnd: cycleEndSteps.length > 0,
      hasMid,
      midTiming,
      midIntervalMinutes,
      midPodMin: cadence ? (cadence.podMin || 1) : null,
      midPodMax: cadence ? (cadence.podMax || cadence.podMin || 1) : null,
      midBumpInTags: cadence ? cadence.bumpInTags : null,
      midCommercialTags: cadence ? cadence.commercialTags : null,
      midBumpOutTags: cadence ? cadence.bumpOutTags : null,
    },
    key: `flow:${flow.id}`
  };
}

/**
 * The ad layers resolveActiveCommercials walks, each in its own precedence
 * order, so the winner is always element 0. Exported for the schedule
 * explanation (schedule-query.js explainLayers), which lists the losers too.
 * See computeActiveCommercials above for why flows and presets treat an
 * untagged file differently.
 * @param {object} ch The channel config.
 * @param {string[]} [fileTags] The airing file's tags.
 * @returns {Array<object>} The matching flows, winner first.
 */
export function matchingFlows(ch, fileTags) {
  const tags = fileTags || [];
  const flows = (S.config.interstitials && S.config.interstitials.flows) || [];
  return flows.filter((f) => {
    if (f.enabled === false) return false;
    if (f.channels && f.channels.length > 0 && !f.channels.includes(ch.number)) return false;
    if (f.contentTags && f.contentTags.length > 0 && tags.length > 0) {
      if (!f.contentTags.some((t) => tags.includes(t))) return false;
    }
    return true;
  });
}

/**
 * The ad presets that apply to this channel and content, winner first.
 * @param {object} ch The channel config.
 * @param {string[]} [fileTags] The airing file's tags.
 * @returns {Array<object>} The matching presets.
 */
export function matchingPresets(ch, fileTags) {
  const tags = fileTags || [];
  const presets = (S.config.interstitials && S.config.interstitials.presets) || [];
  return presets.filter((p) => {
    if (p.enabled === false) return false;
    const hasChannelScope = p.channels && p.channels.length > 0;
    const hasTagScope = p.contentTags && p.contentTags.length > 0;
    if (!hasChannelScope && !hasTagScope) return false;
    if (hasChannelScope && !p.channels.includes(ch.number)) return false;
    if (hasTagScope && !p.contentTags.some((t) => tags.includes(t))) return false;
    return true;
  });
}

/**
 * Blocks carrying their own ad override whose trigger matches — content or
 * not, unlike matchingBlocks.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in ms since the epoch.
 * @returns {Array<object>} The matching blocks, highest priority first.
 */
export function matchingAdBlocks(ch, atMs) {
  return (ch.blocks || [])
    .map((b, idx) => ({ b, idx }))
    .filter(({ b }) => b.commercials && matchesTrigger(atMs, b))
    .sort((x, y) => (y.b.priority || 0) - (x.b.priority || 0) || x.idx - y.idx)
    .map(({ b }) => b);
}

/**
 * Next wall-clock instant where the active commercials config changes —
 * mirrors nextSourceBoundary's hourly scan but keyed on
 * resolveActiveCommercials instead, since a block can change the ad
 * schedule at a boundary where the content itself doesn't change. Ad
 * overrides aren't day-indexed, so there's no daily/weekly fast path here.
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to search from, in ms.
 * @returns {number} The boundary in ms, or Infinity.
 */
export function nextCommercialsBoundary(ch, fromMs) {
  if (!ch.blocks || ch.blocks.length === 0) return Infinity;
  const fromKey = resolveActiveCommercials(ch, fromMs).key;
  const d = new Date(fromMs);
  d.setMinutes(0, 0, 0);
  for (let i = 1; i <= BOUNDARY_SCAN_HOURS; i++) {
    const hourStart = d.getTime() + i * 3600000;
    if (resolveActiveCommercials(ch, hourStart).key !== fromKey) return hourStart;
  }
  return Infinity;
}

/**
 * Compute the live position within a specific source at a specific time.
 * @param {object} source A content source ({ files, anchor, key, block }).
 * @param {number} atMs The instant, in ms since the epoch.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.ignoreContentLost] Skip the accumulated ad-break lag (required for a pure
 *   result).
 * @returns {?object} { fileIndex, offset, total, elapsed, loopCount, files, file }, or null when
 *   the source has nothing to play.
 */
export function computeSourcePosition(source, atMs, opts) {
  opts = opts || {};
  const files = source && source.files;
  if (!files || !files.length) return null;
  const total = files.reduce((sum, f) => sum + (f.duration || 0), 0);
  if (total <= 0 || !source.anchor) return null;
  let lostMs = 0;
  if (!opts.ignoreContentLost) {
    lostMs = S.contentLostMs || 0;
    if (S.activeBreakKey && S.activeBreakInterruptsContent && S.breakEnteredAtMs) {
      lostMs += (atMs - S.breakEnteredAtMs);
    }
  }
  const effectiveMs = atMs - lostMs;
  const elapsedRaw = (effectiveMs - source.anchor) / 1000;
  const elapsed = ((elapsedRaw % total) + total) % total;
  // Which pass through the content pool is airing right now — 0 for the
  // very first loop since source.anchor, 1+ once the pool has repeated at
  // least once. Exposed on the result (rather than a separate resolver) so
  // it stays free with every existing caller's already-computed elapsedRaw/
  // total, with the same purity/opts contract as the rest of this function.
  // Used by the NEW EPISODE/REPEAT bug (playback.js) and progressive tape
  // wear (power.js) — deliberately NOT a stored play-count: a block
  // reassignment resets source.anchor, so pre-reassignment history is
  // unreachable by design, same as everywhere else in this file.
  const loopCount = Math.max(0, Math.floor(elapsedRaw / total));
  let acc = 0;
  for (let i = 0; i < files.length; i++) {
    const d = files[i].duration || 0;
    if (elapsed < acc + d) {
      const pos = { fileIndex: i, offset: elapsed - acc, total, elapsed, loopCount, files, file: files[i] };
      // A fitted file's offset is time into its airing slot; contentOffset is
      // where that is in the video itself, and fitAt says whether it's the
      // program, its sped-up credits or a break (core/fit.js).
      if (files[i].fit) {
        pos.fitAt = mapFitAir(files[i].fit, pos.offset);
        pos.contentOffset = pos.fitAt.contentS;
      }
      return pos;
    }
    acc += d;
  }
  return { fileIndex: 0, offset: 0, total, elapsed, loopCount, files, file: files[0] };
}

/**
 * NEW EPISODE or REPEAT for the program at a position (docs/design/18 §10): REPEAT once it has aired
 * before. With a season start (Look › Program cards, or a channel's own), it is NEW again on its
 * first airing after the most recent one: its previous airing, one loop earlier, came before it. An
 * episode added to a running channel (`file.addedAt`) is NEW on its first airing after that.
 * Pure: computed from the anchor and the loop length, no history.
 * @param {object} pos A position from computeSourcePosition.
 * @param {number} atMs The instant, in ms.
 * @param {?string} seasonStart 'MM-DD', or null/'off' for none.
 * @returns {string} 'NEW EPISODE' or 'REPEAT'.
 */
export function episodeStatusAt(pos, atMs, seasonStart) {
  // A grid slot's rotation knows: its first time round is NEW (core/grid.js).
  if (pos && pos.file && typeof pos.file.gridNew === 'boolean') return pos.file.gridNew ? 'NEW EPISODE' : 'REPEAT';
  if (!pos || typeof pos.loopCount !== 'number') return 'NEW EPISODE';
  if (pos.loopCount === 0) return 'NEW EPISODE';
  // An episode added to a running channel (an import, docs/design/20 C12.1) is NEW on its first airing
  // after it was added: this airing came after `addedAt`, its previous one (a loop earlier) before.
  const addedAt = pos.file && Number(pos.file.addedAt);
  if (addedAt > 0) {
    const airedAtMs = atMs - pos.offset * 1000;
    if (airedAtMs >= addedAt && airedAtMs - pos.total * 1000 < addedAt) return 'NEW EPISODE';
  }
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(seasonStart || ''));
  if (!m) return 'REPEAT';
  const d = new Date(atMs);
  let start = new Date(d.getFullYear(), Number(m[1]) - 1, Number(m[2])).getTime();
  if (start > atMs) start = new Date(d.getFullYear() - 1, Number(m[1]) - 1, Number(m[2])).getTime();
  const airedAt = atMs - pos.offset * 1000;
  const previous = airedAt - pos.total * 1000;
  return previous < start ? 'NEW EPISODE' : 'REPEAT';
}

/**
 * Compute { file, fileIndex, offset, ... } for a channel at this instant,
 * as if it has been broadcasting continuously since its anchor — routed
 * through whichever block (or the default folder) is active now. Pure by
 * contract (per this comment) — ignoreContentLost is required to keep that
 * promise: without it, computeSourcePosition would silently subtract
 * S.contentLostMs/breakEnteredAtMs, a *global*, single-channel value that
 * playback.js's own computeLiveContentPosition owns and correctly key-scopes
 * to whichever channel/source is actually live-tuned right now. This
 * function is called for channels that AREN'T the tuned one (every row of
 * setup-channels.js's CHANNELS list) and for timestamps that AREN'T real
 * "now" (the time machine's VCR OSD readout and shuttle content-preview,
 * at whatever instant is being scrubbed to) — applying the tuned channel's
 * currently-accumulated ad-break lag to a different channel or a different
 * moment in time was wrong in both cases, and broke the "pure function of
 * (channel, timestamp)" contract every other schedule.js resolver relies on.
 * @param {object} ch The channel config.
 * @returns {?object} The position from `computeSourcePosition`, or null.
 */
export function computeLivePosition(ch) {
  return computeSourcePosition(resolveActiveSource(ch, viewNow()), viewNow(), { ignoreContentLost: true });
}

/**
 * A usable duration in seconds: a finite positive number, else 0. A NaN, negative or missing
 * duration (a probe that failed, a hand-edited config) used to poison the playlist total (NaN
 * compares false against everything, so the `total <= 0` guard let it through) or, worse, walk the
 * cursor backwards.
 * @param {object} file A channel file entry.
 * @returns {number} The duration in seconds, or 0.
 */
export function safeDurationS(file) {
  const d = Number(file && file.duration);
  return Number.isFinite(d) && d > 0 ? d : 0;
}

const SAFETY_FILES_PER_SEGMENT = 1000;

/**
 * Lists what one source airs over [segStart, segEnd), as { file, start, end, block } entries.
 * Returns the entries; when the per-segment cap cut the walk short, the returned array also
 * carries `truncated: true` (additive: absent otherwise, so existing callers and deep-equals
 * are unaffected).
 * @param {object} source A content source ({ files, anchor, key, block }).
 * @param {number} segStart Segment start, in ms.
 * @param {number} segEnd Segment end, in ms.
 * @returns {Array<object>} The entries.
 */
export function walkSourceSchedule(source, segStart, segEnd) {
  const files = source.files;
  const durs = files.map(safeDurationS);
  const total = durs.reduce((sum, d) => sum + d, 0);
  if (total <= 0 || !source.anchor) return [];
  const elapsedRaw = (segStart - source.anchor) / 1000;
  const elapsed = ((elapsedRaw % total) + total) % total;
  let acc = 0, idx = 0;
  for (; idx < files.length; idx++) {
    const d = durs[idx];
    if (elapsed < acc + d) break;
    acc += d;
  }
  if (idx >= files.length) idx = 0;

  const entries = [];
  let cursor = segStart - (elapsed - acc) * 1000;
  let i = idx, safety = 0;
  while (cursor < segEnd && safety < SAFETY_FILES_PER_SEGMENT) {
    const k = i % files.length;
    const dMs = durs[k] * 1000;
    i++;
    safety++;
    if (dMs <= 0) continue; // zero-length / invalid file: nothing airs, nothing to list
    const start = cursor;
    const end = Math.min(cursor + dMs, segEnd);
    entries.push({ file: files[k], start, end, block: source.block });
    cursor += dMs;
  }
  if (cursor < segEnd) {
    entries.truncated = true;
    warnTruncatedOnce('a source segment', SAFETY_FILES_PER_SEGMENT);
  }
  return entries;
}

let warnedTruncation = false;
/**
 * Logs a one-time console warning that a schedule listing hit its safety cap.
 * @param {string} what What was cut short.
 * @param {number} cap The cap that was hit.
 */
function warnTruncatedOnce(what, cap) {
  if (warnedTruncation) return;
  warnedTruncation = true;
  console.warn(`[schedule] ${what} hit its safety cap of ${cap}; the listing is cut short (very short files or a very long window)`);
}

/**
 * Channel schedule across [windowStart, windowEnd), segmented wherever the
 * active source changes (a block starting/ending, or a daily/weekly block's
 * day rollover) so each stretch reads from its own source.
 * @param {object} ch The channel config.
 * @param {number} windowStart Window start, in ms.
 * @param {number} windowEnd Window end, in ms.
 * @returns {Array<object>} { file, start, end, block } entries; the array carries `truncated: true`
 *   when a cap cut it short.
 */
export function getChannelSchedule(ch, windowStart, windowEnd) {
  const entries = [];
  let segStart = windowStart;
  let safety = 0;
  let truncated = false;
  while (segStart < windowEnd && safety < SAFETY_SEGMENTS) {
    const boundary = nextSourceBoundary(ch, segStart, windowEnd);
    const segEnd = Math.min(boundary, windowEnd);
    const source = resolveActiveSource(ch, segStart);
    const walked = walkSourceSchedule(source, segStart, segEnd);
    if (walked.truncated) truncated = true;
    const prev = entries[entries.length - 1];
    if (prev && walked.length && sameAiring(prev, walked[0])) {
      // Both sides of the boundary air the same airing (a block handing over to a copy
      // of itself): one program, not two.
      prev.end = walked[0].end;
      walked.shift();
    } else {
      clipToSourceStart(ch, walked, segStart, segStart > windowStart);
    }
    entries.push(...walked);
    // A non-advancing boundary would spin to the cap; step past it instead.
    segStart = segEnd > segStart ? segEnd : windowEnd;
    safety++;
  }
  if (segStart < windowEnd) {
    truncated = true;
    warnTruncatedOnce('getChannelSchedule', SAFETY_SEGMENTS);
  }
  // Additive flag: present (true) only when the listing was cut short, so callers that never
  // look for it, and tests that deep-equal the array, see exactly what they always did.
  if (truncated) entries.truncated = true;
  return entries;
}

const SAFETY_SEGMENTS = 30;

// Two sources' walks of one airing agree on its start only to float noise (each walks
// from its own anchor), so "same start" is within a millisecond.
const SAME_AIRING_MS = 1;

/**
 * True when two entries are the same airing of the same file (same file, same start).
 * @param {object} a A schedule entry.
 * @param {object} b A schedule entry.
 * @returns {boolean} Whether they are one airing.
 */
function sameAiring(a, b) {
  const aStart = a.fileStart != null ? a.fileStart : a.start;
  return !!(a.file && b.file && a.file.path === b.file.path && Math.abs(aStart - b.start) < SAME_AIRING_MS);
}

/**
 * Starts a segment's first entry where its source took over, not where its file began.
 * A source picked up mid-file (the folder resuming after a block) walks back to the file's
 * real start, which lies inside the previous source's airtime: the entry overlapped the
 * previous program, and the guide's ▶ jumped back into it and cycled there. The file's real
 * start is kept as `fileStart` for anything that maps a time into the video.
 * @param {object} ch The channel config.
 * @param {Array<object>} walked The segment's entries, changed in place.
 * @param {number} segStart Where the segment starts, in ms.
 * @param {boolean} atBoundary True when segStart is itself a source change.
 */
function clipToSourceStart(ch, walked, segStart, atBoundary) {
  const first = walked[0];
  if (!first || !(first.start < segStart)) return;
  let takeover = null;
  if (atBoundary) takeover = segStart;
  else {
    // The window's first segment: the file may have started under another source,
    // possibly one that ended exactly at the window start (a day listing at midnight).
    // The takeover is the last source change before the window whose earlier side was
    // airing something else; a change between two sources airing this same airing
    // (a block handing over to a copy of itself) doesn't start it.
    let cur = first.start;
    for (let n = 0; n < SAFETY_SEGMENTS; n++) {
      const b = nextSourceBoundary(ch, cur, segStart);
      if (!(b <= segStart) || !(b > cur)) break;
      const before = walkSourceSchedule(resolveActiveSource(ch, b - 1), b - 1, b)[0];
      if (!before || !sameAiring(before, first)) takeover = b;
      cur = b;
    }
  }
  if (takeover == null || !(takeover > first.start)) return;
  first.fileStart = first.start;
  first.start = takeover;
}
