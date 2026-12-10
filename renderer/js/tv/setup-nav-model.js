// The setup screen with a remote (docs/design/15 §2–§4), the pure part: which
// zone a press at a zone's edge goes to, what Back does next, how a number
// steps and what the hint line says. No DOM, so node:test covers it;
// tv/setup-nav.js is the DOM half.

// The setup screen's four zones (data-nav-zone in index.html). Focus moves by
// position inside a zone and only leaves it at an edge, so ▼ from a channel row
// can't jump into an unrelated colour swatch beside it.
export const SETUP_ZONES = ['sidebar', 'header', 'content', 'status'];

// Where a press at a zone's edge goes. A direction a zone doesn't list stops at
// the edge.
export const SETUP_ZONE_EXITS = Object.freeze({
  sidebar: Object.freeze({ right: 'content' }),
  header: Object.freeze({ down: 'content', left: 'sidebar' }),
  content: Object.freeze({ left: 'sidebar', up: 'header', down: 'status' }),
  status: Object.freeze({ up: 'content', left: 'sidebar' }),
});

/**
 * The zone a press at the edge of a zone moves into.
 * @param {string} zone The zone focus is in: `sidebar`, `header`, `content` or `status`.
 * @param {string} direction `up`, `down`, `left` or `right`.
 * @returns {?string} The zone to enter, or null when the press stops at the edge.
 */
export function zoneExit(zone, direction) {
  const exits = SETUP_ZONE_EXITS[zone];
  return (exits && exits[direction]) || null;
}

/**
 * What Back does on the setup screen, the first rung that applies (docs/design/15 §3).
 * @param {object} state Where focus is.
 * @param {boolean} [state.popup=false] A row's ⋯ menu is open.
 * @param {boolean} [state.inDetail=false] Focus is in a list + detail page's detail pane and its list has a selected row.
 * @param {?string} [state.zone=null] The zone focus is in, or null when nothing in setup has focus.
 * @returns {string} `popup` (close the menu), `row` (back to the list's selected row), `sidebar` (to the current section's sidebar button) or `leave` (back to live TV).
 */
export function backStep({ popup = false, inDetail = false, zone = null } = {}) {
  if (popup) return 'popup';
  if (inDetail) return 'row';
  if (zone && zone !== 'sidebar') return 'sidebar';
  return 'leave';
}

/**
 * One ◀▶ step of a number box, kept inside its range and on its step grid.
 * @param {*} value The box's current value (a string from the DOM, or a number).
 * @param {number} direction 1 for up, -1 for down.
 * @param {object} [range={}] The box's `min`, `max` and `step` attributes; blank or missing ones are open.
 * @param {*} [range.min] The lowest value.
 * @param {*} [range.max] The highest value.
 * @param {*} [range.step] The step; 1 when blank or `any`.
 * @returns {number} The new value.
 */
export function stepInputValue(value, direction, { min, max, step } = {}) {
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const lo = num(min);
  const hi = num(max);
  const size = num(step) && num(step) > 0 ? num(step) : 1;
  const base = lo != null ? lo : 0;
  const current = num(value) != null ? num(value) : (lo != null ? lo : 0);
  // Back onto the grid the box uses (min + n·step), then one step over.
  const steps = Math.round((current - base) / size) + (direction > 0 ? 1 : direction < 0 ? -1 : 0);
  let next = base + steps * size;
  // Float noise from steps like 0.1: keep as many decimals as the step has.
  const decimals = (String(size).split('.')[1] || '').length;
  next = Number(next.toFixed(Math.min(decimals, 10)));
  if (lo != null) next = Math.max(lo, next);
  if (hi != null) next = Math.min(hi, next);
  return next;
}

// A dropdown with more choices than this opens as a list on OK; a shorter one
// just steps to its next choice.
export const LONG_SELECT = 6;

// The colours a remote can pick for a colour box: the box palette's
// favourites, in hue order, then greys.
export const PICKER_SWATCHES = Object.freeze([
  '#e53935', '#f4511e', '#fb8c00', '#fdd835', '#c0ca33', '#7cb342',
  '#43a047', '#00897b', '#00acc1', '#039be5', '#1e88e5', '#3949ab',
  '#5e35b1', '#8e24aa', '#d81b60', '#6d4c41', '#ffffff', '#bdbdbd',
  '#757575', '#424242', '#000000', '#f5d327', '#ff6f00', '#00e5ff',
]);

/**
 * Two-digit, zero-padded.
 * @param {number} n The number.
 * @returns {string} The padded text.
 */
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * A `datetime-local` value (`YYYY-MM-DDTHH:MM`, local time) from a date.
 * @param {Date} date The date.
 * @returns {string} The value.
 */
export function toDateTimeLocal(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * One ◀▶ step of a date-and-time box's day, hour or minute.
 * @param {string} value The box's `YYYY-MM-DDTHH:MM` value.
 * @param {string} field `day`, `hour` or `minute`.
 * @param {number} direction 1 for later, -1 for earlier.
 * @param {object} [opts] Options.
 * @param {number} [opts.minuteStep=5] Minutes per step; the minute snaps to this grid.
 * @param {string} [opts.min] The earliest allowed value, if any.
 * @param {string} [opts.max] The latest allowed value, if any.
 * @returns {string} The new value; an unreadable value is returned unchanged.
 */
export function stepDateTimeValue(value, field, direction, { minuteStep = 5, min = '', max = '' } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value || ''));
  if (!m) return value;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (field === 'day') date.setDate(date.getDate() + direction);
  else if (field === 'hour') date.setHours(date.getHours() + direction);
  else if (field === 'minute') {
    const snapped = Math.floor(date.getMinutes() / minuteStep) * minuteStep;
    const off = date.getMinutes() !== snapped && direction < 0 ? 0 : direction * minuteStep;
    date.setMinutes(snapped + off);
  }
  let next = toDateTimeLocal(date);
  // The values sort as text, so the range check is a string compare.
  if (min && next < min) next = min.slice(0, 16);
  if (max && next > max) next = max.slice(0, 16);
  return next;
}

// The picker rows a date or time box gets (docs/design/22 §10: every date and time in setup uses
// the cable-guide picker, on a remote and on a desk).
export const DATE_INPUT_FIELDS = Object.freeze({
  'datetime-local': Object.freeze(['day', 'hour', 'minute']),
  date: Object.freeze(['day']),
  time: Object.freeze(['hour', 'minute']),
});

/**
 * A date or time box's value as the picker's `YYYY-MM-DDTHH:MM`. A blank box starts at `now`.
 * @param {string} type The input's type: 'date', 'time' or 'datetime-local'.
 * @param {string} value The input's value.
 * @param {Date} now The time to start a blank box at (the time being viewed).
 * @returns {string} The picker value.
 */
export function toPickerValue(type, value, now) {
  const fallback = toDateTimeLocal(now);
  const text = String(value || '');
  if (type === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00` : `${fallback.slice(0, 10)}T00:00`;
  if (type === 'time') return /^\d{2}:\d{2}/.test(text) ? `${fallback.slice(0, 10)}T${text.slice(0, 5)}` : fallback;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) ? text.slice(0, 16) : fallback;
}

/**
 * The picker's `YYYY-MM-DDTHH:MM` back in a date or time box's own format.
 * @param {string} type The input's type.
 * @param {?string} picked The picker's value, or null when it was cancelled.
 * @returns {?string} The box's value, or null.
 */
export function fromPickerValue(type, picked) {
  if (picked == null) return null;
  if (type === 'date') return picked.slice(0, 10);
  if (type === 'time') return picked.slice(11, 16);
  return picked.slice(0, 16);
}

// What the hint line says for the focused control, by its kind.
const HINTS = Object.freeze({
  change: '◀ ▶ CHANGE · ▲ ▼ MOVE · BACK',
  select: '◀ ▶ CHANGE · OK NEXT · ▲ ▼ MOVE · BACK',
  list: '◀ ▶ CHANGE · OK LIST · ▲ ▼ MOVE · BACK',
  pick: 'OK CHOOSE · ▲ ▼ ◀ ▶ MOVE · BACK',
  text: 'OK TYPE · ▲ ▼ MOVE · BACK',
  toggle: 'OK SWITCH · ▲ ▼ ◀ ▶ MOVE · BACK',
  section: 'OK OR ▶ OPEN · ▲ ▼ MOVE · BACK TO TV',
  row: 'OK SELECT · MENU OPTIONS · ▲ ▼ ◀ ▶ MOVE · BACK',
  menu: '▲ ▼ MOVE · OK CHOOSE · BACK CLOSE',
  move: '▲ ▼ ◀ ▶ MOVE · OK SELECT · CH ▲▼ PAGE · BACK',
});

/**
 * The hint line for a kind of focused control.
 * @param {string} kind `change` (slider, number, segmented choice), `select`, `text`, `toggle`, `section` (a sidebar button), `row` (a list row with a ⋯ menu), `menu` (an open ⋯ menu) or anything else for the general hint.
 * @returns {string} The hint text.
 */
export function setupHint(kind) {
  return HINTS[kind] || HINTS.move;
}
