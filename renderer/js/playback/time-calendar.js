// The time machine's calendar: pick any date and time and jump there. Opened with
// D on live TV, from the TV menu (TIME MACHINE › PICK A DATE…), and from a
// channel's PREVIEW in setup. Days that have a dateRange block on this channel
// carry a dot (a December countdown, a Thanksgiving weekend…).
//
// With a remote or controller in hand (TV mode, or one just pressed) it opens as a
// box page instead (openCouchGoTo below): a column of ‹ value › rows for the
// day, the hour, the program and the channel, the way TV SETUP's rows work, and
// OK goes. The month grid is the desk layout, for a mouse and keyboard.
//
// It fills most of the screen: the month and the time on the left, and on the
// right that day's whole schedule for a channel (‹ › steps through channels
// when it was opened from live TV), with special programming named at the top
// and tagged on its rows. Picking a row sets the time to that program's start,
// so you can see exactly where you are jumping before you go.
//
// Keys (desktop): arrows move a day / week, PageUp/PageDown a month (with Shift a
// year), Home goes to today, [ ] change the hour, 1-7 pick a time of day, Enter
// goes, Esc closes. With a remote or controller (TV mode, or any dialog driven by
// one) the D-pad moves focus by position (ui/dialog.js's ModalSurface) and the day
// follows focus: landing on a day picks it, stepping onto a greyed day from the
// month before or after turns the page, CH ▲▼ / LB RB change month, and OK on a
// day goes. A mouse still picks with a click and goes with a double click.
import { ModalSurface } from '../ui/dialog.js';
import { h, isTvMode } from '../ui/kit-core.js';
import { formatChannelNumber, getChannel, sortedChannels } from '../core/channels.js';
import { computeSourcePosition, dateBlocksOn, getChannelSchedule, resolveActiveSource } from '../core/schedule.js';
import { MONTHS, S, WEEKDAYS, viewNow } from '../core/state.js';
import { formatSlotLabel, getDisplayTitle, guessSeriesName } from '../core/util.js';
import { channelCallLetters, mergeMicroPrograms, runSeriesName } from '../guide/model.js';
import {
  TIME_PRESETS, dateFromMs, dateTimeToMs, hourLabel, monthGrid, sameDate, shiftDays, shiftMonths, shiftYears,
} from '../timeline/calendar-grid.js';
import { timeMachineAvailable, timeMachineGoTo } from './timemachine.js';
import { openCgPage, wholeRows } from '../cable-guide/page.js';
import { guideRange } from '../cable-guide/model.js';
import { tvScreen } from '../core/dom.js';
import { timeMachineOptions } from '../timeline/scrubber.js';
import { currentUiMode } from '../cable-guide/mode.js';
import { CABLE_GUIDE_UI } from '../cable-guide/model.js';

const MONTH_NAMES = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

let surface = null;
/**
 * Stops the day list's whole-row fit on the cable-guide layout (page.js wholeRows);
 * the list is rebuilt on every step, so the previous fit is stopped first.
 * Replaced with each new fit's stop().
 */
let stopDayRows = () => {};

/**
 * Reports whether the calendar is open.
 * @returns {boolean} True while the calendar is showing.
 */
export function isTimeCalendarOpen() {
  return !!surface && surface.isOpen();
}

/**
 * Closes the calendar if it is open.
 */
export function closeTimeCalendar() {
  stopDayRows();
  if (surface) surface.close();
  surface = null;
  document.documentElement.classList.remove('time-calendar-open');
}

/**
 * Works out what a channel would be airing at a moment, for the calendar's footer.
 * @param {object} ch The channel config.
 * @param {number} ms The moment in epoch milliseconds.
 * @returns {object} `{ title, block }`; title is a dash when nothing resolves.
 */
function airingAt(ch, ms) {
  try {
    const source = resolveActiveSource(ch, ms);
    const pos = computeSourcePosition(source, ms, { ignoreContentLost: true });
    if (!pos) return { title: '—', block: source && source.block ? source.block.name : '' };
    return { title: getDisplayTitle(pos.file), block: source.block ? source.block.name : '' };
  } catch (e) {
    return { title: '—', block: '' };
  }
}

const DAY_MS = 24 * 3600000;
const SHORT_MS = 5 * 60000;
/**
 * One day of a channel's schedule as rows: programs, with runs of shorts
 * merged the way the guide merges them, so a day of videos stays readable.
 * @param {object} ch The channel config.
 * @param {{year: number, month: number, day: number}} date The day (month from 0).
 * @returns {Array<object>} The rows (`start`, `end`, `title`, `block`, `special`).
 */
function dayRows(ch, date) {
  const start = new Date(date.year, date.month, date.day).getTime();
  const end = new Date(date.year, date.month, date.day + 1).getTime();
  // A wide window: entries are clipped to the one asked for, and a program
  // that began the evening before should show its real start.
  const entries = getChannelSchedule(ch, start - DAY_MS / 4, end).filter((e) => e.end > start);
  return mergeMicroPrograms(entries, SHORT_MS).map((cell) => {
    if (cell.kind === 'run') {
      const series = runSeriesName(cell.items, guessSeriesName);
      return { start: cell.start, end: cell.end, title: `${series || 'Shorts & bumpers'} (${cell.items.length})`, block: null, special: false };
    }
    const block = cell.entry.block || null;
    const special = !!(block && block.trigger && block.trigger.type === 'dateRange');
    return { start: cell.start, end: cell.end, title: getDisplayTitle(cell.entry.file), block, special };
  });
}

/**
 * A schedule block's name for a row, or "Special programming" when it has none.
 * @param {?object} block The schedule block.
 * @returns {string} The name.
 */
function blockName(block) {
  return (block && block.name && block.name.trim()) || 'Special programming';
}

/**
 * A 12-hour clock label for a time of day: the hour label on the hour, else "9:30 PM".
 * @param {number} hour The hour, 0-23.
 * @param {number} minute The minute.
 * @returns {string} The label.
 */
function clockLabel(hour, minute) {
  if (!minute) return hourLabel(hour);
  const h12 = hour % 12 || 12;
  return `${h12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/**
 * Formats a calendar date as "MON DEC 25, 2000" style text (names from `WEEKDAYS` / `MONTHS`).
 * @param {object} date `{ year, month, day }` with a 0-based month.
 * @returns {string} The label.
 */
function dayLabel(date) {
  const wd = WEEKDAYS[new Date(date.year, date.month, date.day).getDay()].slice(0, 3);
  return `${wd} ${MONTHS[date.month]} ${date.day}, ${date.year}`;
}

/**
 * Opens the time-machine calendar, or closes it if it is already open.
 *
 * openTimeCalendar({ channel, startMs, label, onGo, needsTimeMachine })
 *   channel           the channel whose blocks and schedule to show (default: the tuned one)
 *   startMs           the moment to start on (default: the viewed time)
 *   onGo(ms, label)   what GO does (default: jump the time machine there)
 *   needsTimeMachine  false for setup's PREVIEW, which does not need the time machine switched on
 * @param {object} [options={}] Calendar options.
 * @param {object} [options.channel] Channel config to show (default: the tuned one).
 * @param {number} [options.startMs] Starting moment in epoch milliseconds.
 * @param {(ms: number, label: string) => void} [options.onGo] Action for GO.
 * @param {boolean} [options.needsTimeMachine=true] Whether the time machine must be available.
 * @param {string} [options.title] Heading text.
 * @param {string} [options.goText] Label for the GO button.
 */
export function openTimeCalendar(options = {}) {
  if (isTimeCalendarOpen()) { closeTimeCalendar(); return; }
  if (couchWanted(options)) { openCouchGoTo(options); return; }
  const ch = options.channel || getChannel(S.currentNumber);
  // From live TV the day view can look at any channel; setup's PREVIEW is about one.
  const canSwitch = !options.channel;
  let viewCh = ch;
  const needsTimeMachine = options.needsTimeMachine !== false;
  const usable = !!ch && (!needsTimeMachine || S.timeMachineOn || timeMachineAvailable());
  const startMs = Number.isFinite(options.startMs) ? options.startMs : viewNow();
  const onGo = options.onGo || ((ms, label) => timeMachineGoTo(ms, label, { play: true }));

  let cursor = dateFromMs(startMs);
  let hour = new Date(startMs).getHours();
  let minute = 0;
  // A picked program's exact start (programs rarely start on the minute);
  // anything else that moves the day or time drops it.
  let exactMs = null;
  const setHour = (h) => { hour = h; minute = 0; exactMs = null; };
  const chosenMs = () => (exactMs != null ? exactMs : dateTimeToMs(cursor, hour, minute));
  const realToday = dateFromMs(Date.now()); // the wall-clock "today" marker, not the viewed time
  // When the mouse last went down here (UI gesture timing): focus that a click
  // brings must not pick the day early, or the redraw would eat the double click.
  let pointerAt = -Infinity;
  // True while a redraw puts focus back, which must not pick a day itself.
  let redrawing = false;

  surface = ModalSurface({ className: 'time-calendar', label: 'Time machine calendar', onCancel: closeTimeCalendar });
  // The time machine's strip and OSD hide while the calendar is up (D from the
  // time machine used to leave the strip showing through behind it).
  document.documentElement.classList.add('time-calendar-open');
  const root = surface.el;
  root.addEventListener('mousedown', (e) => { if (e.target === root) closeTimeCalendar(); });
  root.addEventListener('pointerdown', () => { pointerAt = performance.now(); }, true);

  function go() {
    if (!usable) { closeTimeCalendar(); return; }
    const ms = chosenMs();
    const label = `${dayLabel(cursor)} ${clockLabel(hour, minute)}`;
    const target = viewCh;
    closeTimeCalendar();
    onGo(ms, label);
    // Looking at another channel's day and going there tunes to it too.
    if (canSwitch && target && ch && target.number !== ch.number) {
      import('./core.js').then((core) => core.tuneToChannel(target.number)).catch(() => {});
    }
  }

  function stepChannel(delta) {
    const list = sortedChannels();
    if (!list.length || !viewCh) return;
    const at = list.findIndex((c) => c.number === viewCh.number);
    viewCh = list[(at + delta + list.length) % list.length];
    render(true);
  }

  // The right column: the chosen day on one channel, start to end.
  function dayView() {
    const view = h('div', { className: 'time-calendar-dayview' });
    const name = `${formatChannelNumber(viewCh.number)} ${channelCallLetters(viewCh) || viewCh.name || ''}`.trim();
    view.appendChild(h('div', { className: 'time-calendar-chan' },
      canSwitch ? h('button', { className: 'btn time-calendar-nav', text: '‹', attrs: { 'aria-label': 'previous channel' }, dataset: { focusKey: 'ch-prev' }, on: { click: () => stepChannel(-1) } }) : null,
      h('div', { className: 'time-calendar-chan-name' },
        h('span', { text: name }),
        h('span', { className: 'time-calendar-chan-day', text: dayLabel(cursor) })),
      canSwitch ? h('button', { className: 'btn time-calendar-nav', text: '›', attrs: { 'aria-label': 'next channel' }, dataset: { focusKey: 'ch-next' }, on: { click: () => stepChannel(1) } }) : null));

    const noon = new Date(cursor.year, cursor.month, cursor.day, 12).getTime();
    const specials = dateBlocksOn(viewCh, noon);
    if (specials.length) {
      view.appendChild(h('div', { className: 'time-calendar-special', text: `SPECIAL PROGRAMMING: ${specials.map(blockName).join(' · ')}` }));
    }

    const at = chosenMs();
    const list = h('div', { className: 'time-calendar-programs', attrs: { role: 'list' } });
    const rows = dayRows(viewCh, cursor);
    if (!rows.length) list.appendChild(h('div', { className: 'time-calendar-empty', text: 'Nothing scheduled on this day.' }));
    rows.forEach((row) => {
      const current = at >= row.start && at < row.end;
      const classes = ['time-calendar-program'];
      if (current) classes.push('is-current');
      if (row.special) classes.push('is-special');
      list.appendChild(h('button', {
        className: classes.join(' '),
        dataset: { focusKey: `p-${row.start}` },
        attrs: { role: 'listitem', 'aria-current': current ? 'true' : 'false' },
        on: {
          click: () => {
            const d = new Date(row.start);
            cursor = dateFromMs(row.start);
            hour = d.getHours();
            minute = d.getMinutes();
            exactMs = row.start;
            render(true);
          },
          dblclick: go,
        },
      },
      h('span', { className: 'time-calendar-program-time', text: formatSlotLabel(row.start) }),
      h('span', { className: 'time-calendar-program-title', text: row.title }),
      row.block ? h('span', { className: 'time-calendar-program-tag', text: blockName(row.block) }) : null));
    });
    view.appendChild(list);
    stopDayRows();
    stopDayRows = wholeRows(list, () => currentUiMode() === CABLE_GUIDE_UI);
    return view;
  }

  function setCursor(date) {
    cursor = date;
    exactMs = null;
    render(true);
  }

  function render(keepFocus) {
    const focusKey = keepFocus && document.activeElement && root.contains(document.activeElement)
      ? document.activeElement.dataset.focusKey : null;
    root.textContent = '';
    const box = h('div', { className: 'time-calendar-box' });
    box.appendChild(h('div', { className: 'time-calendar-title', text: options.title || 'TIME MACHINE · GO TO A DATE' }));
    // The left column: month and time. Then the day view on the right.
    const pick = h('div', { className: 'time-calendar-pick' });

    if (!usable) {
      box.appendChild(h('div', { className: 'time-calendar-note', text: ch ? 'TURN ON THE TIME MACHINE IN BOX SETTINGS TO USE THE CALENDAR.' : 'TUNE A CHANNEL FIRST.' }));
      box.appendChild(h('div', { className: 'time-calendar-actions' }, h('button', { className: 'btn time-calendar-btn', text: 'CLOSE', on: { click: closeTimeCalendar } })));
      root.appendChild(box);
      return;
    }

    // Month and year navigation.
    const nav = (label, key, fn) => h('button', { className: 'btn time-calendar-nav', text: label, attrs: { 'aria-label': key }, dataset: { focusKey: `nav-${key}` }, on: { click: fn } });
    pick.appendChild(h('div', { className: 'time-calendar-head' },
      nav('«', 'previous year', () => setCursor(shiftYears(cursor, -1))),
      nav('‹', 'previous month', () => setCursor(shiftMonths(cursor, -1))),
      h('div', { className: 'time-calendar-month', text: `${MONTH_NAMES[cursor.month]} ${cursor.year}` }),
      nav('›', 'next month', () => setCursor(shiftMonths(cursor, 1))),
      nav('»', 'next year', () => setCursor(shiftYears(cursor, 1))),
      h('button', { className: 'btn time-calendar-nav time-calendar-today', text: 'TODAY', dataset: { focusKey: 'today' }, on: { click: () => setCursor(realToday) } })));

    // GUIDE & TIME MACHINE › "Calendar weeks start on".
    const weekStart = timeMachineOptions(S.config).weekStart;
    const weekdays = h('div', { className: 'time-calendar-weekdays' });
    [...WEEKDAYS.slice(weekStart), ...WEEKDAYS.slice(0, weekStart)].forEach((w) => weekdays.appendChild(h('div', { text: w.slice(0, 2) })));
    pick.appendChild(weekdays);

    const viewed = dateFromMs(viewNow());
    const grid = h('div', { className: 'time-calendar-grid', attrs: { role: 'grid' } });
    monthGrid(cursor.year, cursor.month, weekStart).forEach((week) => week.forEach((cell) => {
      const noon = new Date(cell.year, cell.month, cell.day, 12).getTime();
      const marked = dateBlocksOn(viewCh, noon).length > 0;
      const classes = ['time-calendar-day'];
      if (!cell.inMonth) classes.push('is-outside');
      if (marked) classes.push('has-block');
      if (sameDate(cell, realToday)) classes.push('is-today');
      if (sameDate(cell, viewed)) classes.push('is-viewed');
      if (sameDate(cell, cursor)) classes.push('is-selected');
      const key = `d-${cell.year}-${cell.month}-${cell.day}`;
      grid.appendChild(h('button', {
        className: classes.join(' '),
        text: String(cell.day),
        dataset: { focusKey: key },
        attrs: { 'aria-label': dayLabel(cell) + (marked ? ', has a scheduled block' : ''), 'aria-pressed': sameDate(cell, cursor) ? 'true' : 'false', tabindex: sameDate(cell, cursor) ? '0' : '-1' },
        on: {
          // A click with no pointer behind it (detail 0) is a remote's OK or
          // Enter: on the picked day it goes, the way Enter does on a keyboard.
          click: (e) => {
            if (e.detail === 0 && sameDate(cell, cursor)) { go(); return; }
            setCursor({ year: cell.year, month: cell.month, day: cell.day });
          },
          dblclick: go,
          // The day follows a remote's focus, so the schedule beside it is the
          // one for the day the ring is on; a greyed day turns the page.
          focus: () => {
            if (redrawing || performance.now() - pointerAt < 500 || sameDate(cell, cursor)) return;
            setCursor({ year: cell.year, month: cell.month, day: cell.day });
          },
        },
      }));
    }));
    pick.appendChild(grid);

    // Time of day.
    const times = h('div', { className: 'time-calendar-times' });
    TIME_PRESETS.forEach((p, i) => times.appendChild(h('button', {
      className: `btn time-calendar-time${hour === p.hour ? ' is-selected' : ''}`, text: p.label, attrs: { title: `Press ${i + 1}` }, dataset: { focusKey: `t-${p.hour}` },
      on: { click: () => { setHour(p.hour); render(true); } },
    })));
    pick.appendChild(times);
    pick.appendChild(h('div', { className: 'time-calendar-hour' },
      h('button', { className: 'btn time-calendar-nav', text: '−1 H', dataset: { focusKey: 'hour-down' }, on: { click: () => { setHour((hour + 23) % 24); render(true); } } }),
      h('div', { className: 'time-calendar-hour-label', text: clockLabel(hour, minute) }),
      h('button', { className: 'btn time-calendar-nav', text: '+1 H', dataset: { focusKey: 'hour-up' }, on: { click: () => { setHour((hour + 1) % 24); render(true); } } })));
    box.appendChild(pick);
    box.appendChild(dayView());

    // What is there.
    const ms = chosenMs();
    const airing = airingAt(viewCh, ms);
    box.appendChild(h('div', { className: 'time-calendar-info' },
      h('div', { className: 'time-calendar-when', text: `${dayLabel(cursor)} · ${clockLabel(hour, minute)} · CH ${formatChannelNumber(viewCh.number)}` }),
      h('div', { className: 'time-calendar-airing', text: `AIRING: ${airing.title}${airing.block ? `  (${airing.block})` : ''}` })));

    box.appendChild(h('div', { className: 'time-calendar-actions' },
      h('button', { className: 'btn time-calendar-btn time-calendar-go', text: options.goText || 'GO', dataset: { focusKey: 'go' }, on: { click: go } }),
      h('button', { className: 'btn time-calendar-btn', text: 'CANCEL', dataset: { focusKey: 'cancel' }, on: { click: closeTimeCalendar } })));
    box.appendChild(h('div', { className: 'time-calendar-hint' },
      h('span', { className: 'time-calendar-hint-keys', text: `← → ↑ ↓ DAY   PAGE UP/DOWN MONTH   [ ] HOUR${canSwitch ? '   , . CHANNEL' : ''}   HOME TODAY   ENTER GO` }),
      h('span', { className: 'time-calendar-hint-remote', text: '▲ ▼ ◀ ▶ PICK A DAY   CH ▲▼ MONTH   OK GO   BACK CLOSE' })));
    root.appendChild(box);

    const current = root.querySelector('.time-calendar-program.is-current');
    if (current) current.scrollIntoView({ block: 'center' });
    // Focus on a day goes back to the selected one: after a page turn the old
    // day may still be on the grid as a greyed day of the other month.
    const keyTarget = focusKey && !focusKey.startsWith('d-') && root.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`);
    const target = keyTarget || root.querySelector('.time-calendar-day.is-selected');
    if (target && keepFocus) {
      redrawing = true;
      try { target.focus({ preventScroll: true }); } finally { redrawing = false; }
    }
  }

  root.addEventListener('keydown', (e) => {
    const tv = isTvMode();
    const consume = () => { e.preventDefault(); e.stopPropagation(); };
    // On a desktop every key stays inside the calendar while it is open. In TV
    // mode the D-pad, OK and Back must still reach the remote router
    // (tv/input.js moves focus by position), so only the keys used here are taken.
    if (!tv) e.stopPropagation();
    if (e.key === 'Escape') { consume(); closeTimeCalendar(); return; }
    if (!usable) return;
    // Enter goes from a day or a time button too (picking and going in one keystroke);
    // on a navigation or action button it presses that button as usual.
    const onButton = e.target && e.target.tagName === 'BUTTON'
      && (e.target.classList.contains('time-calendar-nav') || e.target.classList.contains('time-calendar-btn'));
    if (e.key === 'Enter' && !onButton && !tv) { consume(); go(); return; }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      consume();
      // A keyboard's Page Up is the month before. A remote's CH ▲ (RB on a
      // controller) arrives as a synthetic Page Up (tv/input.js dialog.pageUp)
      // and means later, like channel up, so it turns forward.
      const later = (e.key === 'PageDown') === e.isTrusted;
      const n = later ? 1 : -1;
      setCursor(e.shiftKey ? shiftYears(cursor, n) : shiftMonths(cursor, n));
      return;
    }
    if (e.key === 'Home') { consume(); setCursor(realToday); return; }
    if (e.key === '[') { consume(); setHour((hour + 23) % 24); render(true); return; }
    if (e.key === ']') { consume(); setHour((hour + 1) % 24); render(true); return; }
    if (canSwitch && (e.key === ',' || e.key === '.')) { consume(); stepChannel(e.key === ',' ? -1 : 1); return; }
    if (e.key >= '1' && e.key <= String(TIME_PRESETS.length)) { consume(); setHour(TIME_PRESETS[Number(e.key) - 1].hour); render(true); return; }
    if (tv) return; // the D-pad moves focus by position there
    // In the day's list ▲▼ move between programs.
    const row = e.target && e.target.closest && e.target.closest('.time-calendar-program');
    if (row && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      consume();
      const next = e.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
      if (next) next.focus();
      return;
    }
    if (row && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) { consume(); setCursor(shiftDays(cursor, step)); }
  });

  render(false);
  surface.open({ initialFocus: false });
  // Only now does the list have a height to scroll the chosen program into.
  const current = root.querySelector('.time-calendar-program.is-current');
  if (current) current.scrollIntoView({ block: 'center' });
  const selected = root.querySelector('.time-calendar-day.is-selected') || root.querySelector('button');
  if (selected) selected.focus({ preventScroll: true });
}

// ---------- The couch layout ----------

/**
 * Whether the calendar should open as the couch Go To page: a remote or
 * controller is in use (TV mode, or html.remote-nav after a press), live TV is
 * on screen behind it, and the time machine can be used.
 * @param {object} options The openTimeCalendar options.
 * @returns {boolean} True for the couch layout.
 */
function couchWanted(options) {
  const remote = isTvMode() || document.documentElement.classList.contains('remote-nav');
  if (!remote || options.layout === 'desk') return false;
  if (!tvScreen || tvScreen.classList.contains('hidden')) return false;
  const ch = options.channel || getChannel(S.currentNumber);
  return !!ch && (options.needsTimeMachine === false || S.timeMachineOn || timeMachineAvailable());
}

/**
 * Opens the time machine's Go To as a box page for a remote: DAY, TIME, PROGRAM
 * and CHANNEL rows that ◀▶ change, CH ▲▼ for a month, OK on any of them goes,
 * Back closes. On the cable-guide layout it is a guide page (header, live
 * picture box); on the legacy layout a panel in the theme's colours.
 * @param {object} options The openTimeCalendar options.
 */
function openCouchGoTo(options) {
  const ch = options.channel || getChannel(S.currentNumber);
  const canSwitch = !options.channel;
  let viewCh = ch;
  const startMs = Number.isFinite(options.startMs) ? options.startMs : viewNow();
  const onGo = options.onGo || ((ms, label) => timeMachineGoTo(ms, label, { play: true }));
  const cableGuide = currentUiMode() === CABLE_GUIDE_UI;
  const realToday = dateFromMs(Date.now()); // the wall-clock "today" marker, not the viewed time

  let cursor = dateFromMs(startMs);
  let hour = new Date(startMs).getHours();
  let minute = 0;
  let exactMs = null; // a picked program's start; anything else drops it
  const chosenMs = () => (exactMs != null ? exactMs : dateTimeToMs(cursor, hour, minute));
  const atMs = (ms) => {
    const d = new Date(ms);
    cursor = dateFromMs(ms);
    hour = d.getHours();
    minute = d.getMinutes();
  };

  let open = true;
  let page = null; // the cable-guide page
  let panel = null; // the legacy layout's ModalSurface
  let list = null;
  let head = null;
  const close = () => {
    if (!open) return;
    open = false;
    if (page) page.close();
    if (panel) panel.close();
    surface = null;
    document.documentElement.classList.remove('time-calendar-open');
  };
  surface = { isOpen: () => open, close };
  document.documentElement.classList.add('time-calendar-open');

  function go() {
    const ms = chosenMs();
    const label = `${dayLabel(cursor)} ${clockLabel(hour, minute)}`;
    const target = viewCh;
    close();
    onGo(ms, label);
    if (canSwitch && target && ch && target.number !== ch.number) {
      import('./core.js').then((core) => core.tuneToChannel(target.number)).catch(() => {});
    }
  }

  // ◀▶ on each row. Program steps carry on into the day before or after.
  const steps = {
    day: (d) => { cursor = shiftDays(cursor, d); exactMs = null; },
    time: (d) => {
      atMs(dateTimeToMs(cursor, hour, 0) + d * 3600000);
      minute = 0;
      exactMs = null;
    },
    program: (d) => {
      const at = chosenMs();
      const around = [...dayRows(viewCh, shiftDays(cursor, -1)), ...dayRows(viewCh, cursor), ...dayRows(viewCh, shiftDays(cursor, 1))]
        .filter((r, i, all) => all.findIndex((x) => x.start === r.start) === i)
        .sort((a, b) => a.start - b.start);
      // ◀ from partway through a program goes to its start first, as a DVR does.
      const next = d > 0 ? around.find((r) => r.start > at) : around.filter((r) => r.start < at).pop();
      if (next) { atMs(next.start); exactMs = next.start; }
    },
    channel: (d) => {
      const all = sortedChannels();
      if (!all.length) return;
      const at = all.findIndex((c) => c.number === viewCh.number);
      viewCh = all[(at + d + all.length) % all.length];
    },
  };

  function rowsNow() {
    const at = chosenMs();
    const program = [...dayRows(viewCh, cursor), ...dayRows(viewCh, shiftDays(cursor, -1))].find((r) => at >= r.start && at < r.end);
    const noon = new Date(cursor.year, cursor.month, cursor.day, 12).getTime();
    const special = dateBlocksOn(viewCh, noon);
    const today = sameDate(cursor, realToday) ? ' · TODAY' : '';
    const rows = [
      { key: 'day', label: 'DAY', value: `${dayLabel(cursor)}${today}`, mark: special.length > 0 },
      { key: 'time', label: 'TIME', value: clockLabel(hour, minute) },
      { key: 'program', label: 'PROGRAM', value: program ? `${formatSlotLabel(program.start)}  ${program.title}` : 'Nothing scheduled' },
    ];
    if (canSwitch) rows.push({ key: 'channel', label: 'CHANNEL', value: `${formatChannelNumber(viewCh.number)} ${channelCallLetters(viewCh) || viewCh.name || ''}`.trim() });
    rows.push({ key: 'go', label: options.goText || 'GO', value: `${dayLabel(cursor)} · ${clockLabel(hour, minute)}`, go: true });
    return { rows, program, special };
  }

  function paint(focusKey) {
    const { rows, program, special } = rowsNow();
    list.textContent = '';
    rows.forEach((r) => {
      const value = r.go
        ? h('span', { className: 'tg-value', text: r.value })
        : h('span', { className: 'tg-value' },
          h('span', { className: 'tg-arrow', text: '‹', attrs: { 'aria-hidden': 'true' } }),
          h('span', { className: 'tg-text', text: r.value }),
          h('span', { className: 'tg-arrow', text: '›', attrs: { 'aria-hidden': 'true' } }));
      list.appendChild(h('button', {
        className: `tg-row${r.go ? ' is-go' : ''}${r.mark ? ' is-special' : ''}`,
        attrs: { type: 'button', role: 'option', 'aria-label': `${r.label}: ${r.value}` },
        dataset: { row: r.key },
        on: { click: go },
      }, h('span', { className: 'tg-label', text: r.label }), value));
    });
    // What is there, in the header: the program at the chosen moment.
    const title = program ? program.title : 'Nothing scheduled';
    const time = program ? guideRange(new Date(program.start), new Date(program.end), !!(S.config.display && S.config.display.clock24)) : clockLabel(hour, minute);
    const where = `CH ${formatChannelNumber(viewCh.number)}${special.length ? ` · SPECIAL: ${special.map(blockName).join(' · ')}` : ''}`;
    if (page) page.header.setProgram({ title, time, channel: `${where} · Press OK to go.` });
    else if (head) {
      head.querySelector('.tg-head-title').textContent = title;
      head.querySelector('.tg-head-time').textContent = `${dayLabel(cursor)} · ${time}`;
      head.querySelector('.tg-head-where').textContent = where;
    }
    const target = list.querySelector(`[data-row="${focusKey || 'day'}"]`) || list.firstElementChild;
    if (target) target.focus({ preventScroll: true });
  }

  const focusedRow = () => {
    const el = document.activeElement;
    return el && list && list.contains(el) ? el.closest('.tg-row') : null;
  };
  // Keys, for both layouts. ◀▶ reach the rows as keys (the list is a
  // data-ui-arrows control, so TV routing hands them over); CH ▲▼ arrive as
  // Page Up/Down. Returns true when the key was used.
  function onKey(e) {
    const row = focusedRow();
    const key = row && row.dataset.row;
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && key && steps[key]) {
      steps[key](e.key === 'ArrowRight' ? 1 : -1);
      paint(key);
      return true;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const next = row && (e.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling);
      if (next) next.focus({ preventScroll: true });
      return true;
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      // A remote's CH ▲ (a synthetic Page Up) means later, as on the desk grid.
      const later = (e.key === 'PageDown') === e.isTrusted;
      cursor = shiftMonths(cursor, later ? 1 : -1);
      exactMs = null;
      paint(key || 'day');
      return true;
    }
    if (e.key === 'Home') { cursor = realToday; exactMs = null; paint(key); return true; }
    return false;
  }

  const hintText = '▲ ▼ CHOOSE  ·  ◀ ▶ CHANGE  ·  CH ▲▼ MONTH  ·  OK GO  ·  BACK CLOSE';
  if (cableGuide) {
    page = openCgPage({
      name: 'goto',
      build(body) {
        body.appendChild(h('div', { className: 'cg-bychan-bar tg-bar' },
          h('span', { className: 'cg-bychan-heading', text: options.title || 'Time Machine · Go To' })));
        list = h('div', { className: 'tg-list', attrs: { role: 'listbox', 'aria-label': 'Go to' }, dataset: { uiArrows: 'horizontal' } });
        body.appendChild(list);
        body.appendChild(h('div', { className: 'tg-hint', text: hintText }));
      },
      onKey: (e) => onKey(e),
      onClose: () => { page = null; close(); },
    });
    paint('day');
    return;
  }
  panel = ModalSurface({ className: 'time-goto', label: 'Time machine go to', onCancel: close });
  head = h('div', { className: 'tg-head' },
    h('div', { className: 'tg-head-kicker', text: options.title || 'TIME MACHINE · GO TO' }),
    h('div', { className: 'tg-head-title' }),
    h('div', { className: 'tg-head-time' }),
    h('div', { className: 'tg-head-where' }));
  list = h('div', { className: 'tg-list', attrs: { role: 'listbox', 'aria-label': 'Go to' }, dataset: { uiArrows: 'horizontal' } });
  panel.el.appendChild(h('div', { className: 'tg-frame' }, head, list, h('div', { className: 'tg-hint', text: hintText })));
  panel.el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (onKey(e)) { e.preventDefault(); e.stopPropagation(); }
  });
  panel.open({ initialFocus: false });
  paint('day');
}
