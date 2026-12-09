// Dayparts (docs/design/20 A1, C5): a station's broadcast day, which starts at 6 a.m., cut into named
// spans. The box defines them (`config.dayparts`, these defaults until edited); a channel can rename or
// move its own (`ch.dayparts`). Each daypart can carry settings of its own: the box's in its row's
// `settings`, a channel's in `ch.daypartSettings[daypartId]`. core/settings-registry.js reads them as a
// settings layer for the settings marked `daypart: true`, which are the ones decided by the clock (station
// IDs and trivia on the clock's cadence, the logo bug, how generated IDs, bumpers and promos look).
//
// Pure: a function of (config, channel, timestamp), so the time machine and the guide see the daypart
// that was on at any moment. Times are local wall-clock minutes after midnight.

// The US defaults (Part A1). Prime time runs 8-11 p.m., 7-10 on Sunday (`sundayStartMin`); on a Sunday
// prime access is gone, the way it was on the air.
export const DEFAULT_DAYPARTS = [
  { id: 'early-morning', label: 'Early morning', startMin: 6 * 60 },
  { id: 'daytime', label: 'Daytime', startMin: 9 * 60 },
  { id: 'early-fringe', label: 'Early fringe', startMin: 16 * 60 },
  { id: 'early-news', label: 'Early news', startMin: 18 * 60 },
  { id: 'prime-access', label: 'Prime access', startMin: 19 * 60 },
  { id: 'prime', label: 'Prime time', startMin: 20 * 60, sundayStartMin: 19 * 60 },
  { id: 'late-news', label: 'Late news', startMin: 23 * 60, sundayStartMin: 22 * 60 },
  { id: 'late-night', label: 'Late night', startMin: 23 * 60 + 30, sundayStartMin: 22 * 60 + 30 },
  { id: 'overnight', label: 'Overnight', startMin: 2 * 60 },
];

const DAY_MIN = 24 * 60;
// The broadcast day starts here: a time before it belongs to the day before (late Sunday night is Sunday's).
const BROADCAST_DAY_START_MIN = 6 * 60;

/**
 * A daypart row made safe: an id, a label, whole minutes inside the day.
 * @param {*} row A stored row.
 * @returns {?object} `{ id, label, startMin, sundayStartMin?, settings? }`, or null when unusable.
 */
function cleanRow(row) {
  if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) return null;
  const min = (v) => (Number.isFinite(Number(v)) ? ((Math.round(Number(v)) % DAY_MIN) + DAY_MIN) % DAY_MIN : null);
  const startMin = min(row.startMin);
  if (startMin == null) return null;
  const out = { id: row.id, label: typeof row.label === 'string' && row.label.trim() ? row.label.trim() : row.id, startMin };
  const sunday = row.sundayStartMin == null || row.sundayStartMin === '' ? null : min(row.sundayStartMin);
  if (sunday != null) out.sundayStartMin = sunday;
  if (row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings)) out.settings = row.settings;
  return out;
}

/**
 * The box's dayparts: its own list when it has a usable one, else the defaults.
 * @param {?object} config The box config.
 * @returns {Array<object>} The rows, as stored (settings included).
 */
export function boxDayparts(config) {
  const own = config && Array.isArray(config.dayparts) ? config.dayparts.map(cleanRow).filter(Boolean) : [];
  return own.length ? own : DEFAULT_DAYPARTS.map((d) => ({ ...d }));
}

/**
 * The dayparts a channel airs by: its own list when it moved or renamed them, else the box's. A channel's
 * own list keeps the box's ids, so the box's settings for a daypart still apply on it.
 * @param {?object} config The box config.
 * @param {?object} ch The channel.
 * @returns {Array<object>} The rows.
 */
export function daypartsFor(config, ch) {
  const own = ch && Array.isArray(ch.dayparts) ? ch.dayparts.map(cleanRow).filter(Boolean) : [];
  if (!own.length) return boxDayparts(config);
  // The box's settings travel with the id; the channel's list only says when and what it's called.
  const box = new Map(boxDayparts(config).map((d) => [d.id, d]));
  return own.map((d) => ({ ...d, settings: (box.get(d.id) || {}).settings }));
}

/**
 * Local minutes after midnight, the weekday, and the broadcast day's weekday (before 6 a.m. it is still
 * the day before on the air).
 * @param {number} atMs The instant.
 * @returns {{min: number, broadcastSunday: boolean}} Where in the day it is.
 */
function clockOf(atMs) {
  const d = new Date(atMs);
  const min = d.getHours() * 60 + d.getMinutes();
  const day = min < BROADCAST_DAY_START_MIN ? (d.getDay() + 6) % 7 : d.getDay();
  return { min, broadcastSunday: day === 0 };
}

/**
 * Each row's start for one broadcast day (Sunday's own starts where a row has them), in day order from
 * 6 a.m. Rows that start at the same minute keep the later one (an emptied span, like Sunday's prime access).
 * @param {Array<object>} rows The dayparts.
 * @param {boolean} sunday Whether it is a Sunday on the air.
 * @returns {Array<{row: object, start: number}>} Starts, as minutes after 6 a.m.
 */
function startsFor(rows, sunday) {
  const rel = (m) => (m - BROADCAST_DAY_START_MIN + DAY_MIN) % DAY_MIN;
  const list = rows.map((row) => ({ row, start: rel(sunday && row.sundayStartMin != null ? row.sundayStartMin : row.startMin) }));
  list.sort((a, b) => a.start - b.start);
  return list.filter((x, i) => !(list[i + 1] && list[i + 1].start === x.start));
}

/**
 * The daypart on at an instant.
 * @param {Array<object>} rows The dayparts (daypartsFor).
 * @param {number} atMs The instant, ms (local wall clock).
 * @returns {?object} The row, or null when there are none.
 */
export function daypartAt(rows, atMs) {
  if (!rows || !rows.length || !Number.isFinite(atMs)) return null;
  const { min, broadcastSunday } = clockOf(atMs);
  const now = (min - BROADCAST_DAY_START_MIN + DAY_MIN) % DAY_MIN;
  const starts = startsFor(rows, broadcastSunday);
  let hit = starts[starts.length - 1];
  for (const s of starts) if (s.start <= now) hit = s;
  return hit.row;
}

/**
 * The next instant after `atMs` when the daypart changes (for the break timer, so a clock cadence that
 * differs by daypart is looked at again at the edge).
 * @param {Array<object>} rows The dayparts.
 * @param {number} atMs The instant, ms.
 * @returns {number} The next change, ms (Infinity with one daypart or none).
 */
export function nextDaypartChange(rows, atMs) {
  if (!rows || rows.length < 2 || !Number.isFinite(atMs)) return Infinity;
  const current = daypartAt(rows, atMs);
  // Walk forward minute edges: at most a day, checking each row's start (cheap: a few dozen candidates).
  const d = new Date(atMs);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const candidates = [];
  for (let day = 0; day <= 2; day += 1) {
    rows.forEach((row) => {
      [row.startMin, row.sundayStartMin].forEach((m) => {
        if (m == null) return;
        // Local midnight `day` days on, plus the start (a DST day still lands on the right wall-clock minute).
        const base = new Date(midnight);
        base.setDate(base.getDate() + day);
        base.setHours(0, m, 0, 0);
        if (base.getTime() > atMs) candidates.push(base.getTime());
      });
    });
  }
  candidates.sort((a, b) => a - b);
  for (const t of candidates) {
    const there = daypartAt(rows, t);
    if (there && there.id !== current.id) return t;
  }
  return Infinity;
}

/**
 * Where the guide jumps to for the next or previous daypart: the next daypart's start, or the start of
 * the one before the daypart on at `atMs` (the current one's start when `atMs` is well into it).
 * @param {Array<object>} rows The dayparts.
 * @param {number} atMs The instant, ms.
 * @param {number} direction 1 for the next daypart, -1 for the previous.
 * @returns {?{atMs: number, row: object}} The edge and the daypart that starts there, or null.
 */
export function daypartJump(rows, atMs, direction) {
  if (!rows || rows.length < 2 || !Number.isFinite(atMs)) return null;
  if (direction > 0) {
    const t = nextDaypartChange(rows, atMs);
    return Number.isFinite(t) ? { atMs: t, row: daypartAt(rows, t) } : null;
  }
  // Every edge in the 30 hours before, then the last one more than a minute back.
  const edges = [];
  for (let t = nextDaypartChange(rows, atMs - 30 * 3600000); Number.isFinite(t) && t < atMs; t = nextDaypartChange(rows, t)) edges.push(t);
  const back = edges.filter((t) => t < atMs - 60000);
  const t = back[back.length - 1];
  return t ? { atMs: t, row: daypartAt(rows, t) } : null;
}

/**
 * A channel's or the box's own value for a setting in the daypart on at an instant.
 * @param {string} settingId The registry id.
 * @param {object} where `{ ch, config, atMs }`.
 * @param {string} level 'channel' (the channel's own for that daypart) or 'box' (the box's daypart row).
 * @returns {*} The stored value, or undefined when that daypart doesn't set it.
 */
export function daypartValue(settingId, where, level) {
  const { ch = null, config = {}, atMs } = where || {};
  if (!Number.isFinite(atMs)) return undefined;
  const row = daypartAt(daypartsFor(config, ch), atMs);
  if (!row) return undefined;
  if (level === 'channel') {
    const own = ch && ch.daypartSettings && ch.daypartSettings[row.id];
    return own && Object.prototype.hasOwnProperty.call(own, settingId) ? own[settingId] : undefined;
  }
  return row.settings && Object.prototype.hasOwnProperty.call(row.settings, settingId) ? row.settings[settingId] : undefined;
}

/**
 * A time of day as text, 24-hour or with a.m./p.m.
 * @param {number} min Minutes after midnight.
 * @param {boolean} [clock24=false] 24-hour clock.
 * @returns {string} Like "8:00 p.m." or "20:00".
 */
export function daypartTimeLabel(min, clock24 = false) {
  const h = Math.floor(min / 60) % 24;
  const m = String(min % 60).padStart(2, '0');
  if (clock24) return `${String(h).padStart(2, '0')}:${m}`;
  return `${h % 12 || 12}:${m} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}
