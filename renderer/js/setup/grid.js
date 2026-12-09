// A channel's SCHEDULE › GRID (docs/design/20 Part D, core/grid.js): the week as a station's schedule
// board, the broadcast day (6 a.m. to 6 a.m.) down the side with its dayparts, days across, each booked
// slot a tile. Click an empty half hour to book a slot there; click a tile to edit it: what it airs (one
// of the channel's folders, or a block's), its days, start and length, its format, how many episodes an
// airing holds, and its rotation (order, start date, shared with other slots), with the next ten airings.
// Hours no slot covers air the channel's blocks and loop as before.
//
// Above the board, EXCEPTIONS (docs/design/20 C9): specials, preemptions and marathons on one date, each
// a dated tile; a slot they cover is preempted, and its episode slips to the next airing unless the slot
// says otherwise.
//
// Every change replaces the channel's `grid` through channel.setFields: one undo step each.
import { S, dispatch, viewNow } from '../core/state.js';
import { EXCEPTION_KINDS, ROTATION_ORDERS, episodesPerAiring, exceptionWindow, isSequence, liveSeconds, takeoverBlocks, takeoverExceptionsIn, minutesOf, nextAirings, overlappingSlots, programsFor, sequenceMinutes, slotFile, slotsOf } from '../core/grid.js';
import { daypartsFor } from '../core/dayparts.js';
import { allFormats } from '../core/formats.js';
import { basename, plural } from '../core/util.js';
import { Button } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { confirmDialog } from './dialogs.js';
import { BUILDER_ERAS, GRID_STYLES, buildGrid } from '../core/grid-builder.js';
import { diffSchedules, proposeEdit } from '../core/schedule-query.js';

// The board's days, a station's week (Monday first), and its rows: half hours from 6 a.m.
const DAYS = [[1, 'MON'], [2, 'TUE'], [3, 'WED'], [4, 'THU'], [5, 'FRI'], [6, 'SAT'], [0, 'SUN']];
const DAY_START_MIN = 6 * 60;
const ROW_MIN = 30;
const ROWS = (24 * 60) / ROW_MIN;
const LENGTHS = [30, 60, 90, 120, 150, 180];

export { programsFor };

// The slot being edited, per channel, kept across redraws.
const selected = new Map();
// The exception being edited, per channel.
const selectedException = new Map();
// BUILD A GRID's open state per channel: `{ style, era }`.
const building = new Map();

/**
 * A fresh slot id.
 * @param {Array<object>} slots The channel's slots.
 * @returns {string} The id.
 */
function newSlotId(slots) {
  let n = slots.length + 1;
  while (slots.some((s) => s.id === `slot-${n}`)) n += 1;
  return `slot-${n}`;
}

/**
 * Today as 'YYYY-MM-DD' on the schedule's clock.
 * @returns {string} The date.
 */
function today() {
  const d = new Date(viewNow());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Saves a channel's grid (one undo step).
 * @param {object} ch The channel.
 * @param {Array<object>} slots The new slot list.
 * @param {string} label The undo label.
 */
function saveSlots(ch, slots, label) {
  const grid = { ...(ch.grid || {}), slots };
  dispatch({ type: 'channel.setFields', channel: ch.number, fields: { grid } }, { label: `CH ${ch.number}: ${label}` });
}

/**
 * Saves a channel's exceptions (one undo step).
 * @param {object} ch The channel.
 * @param {Array<object>} exceptions The new list.
 * @param {string} label The undo label.
 */
function saveExceptions(ch, exceptions, label) {
  const grid = { slots: [], ...(ch.grid || {}), exceptions };
  if (!exceptions.length) delete grid.exceptions;
  dispatch({ type: 'channel.setFields', channel: ch.number, fields: { grid } }, { label: `CH ${ch.number}: ${label}` });
}

/**
 * Draws the GRID view into a panel.
 * @param {object} chIn The channel (re-read from S.config on every redraw).
 * @param {HTMLElement} panelEl Where to draw.
 */
export function buildGridPanel(chIn, panelEl) {
  const number = chIn.number;
  const draw = () => {
    const ch = (S.config.channels || []).find((c) => c.number === number) || chIn;
    panelEl.replaceChildren();
    const slots = (ch.grid && Array.isArray(ch.grid.slots)) ? ch.grid.slots : [];
    const programs = programsFor(ch);
    const overlaps = overlappingSlots(ch);
    panelEl.appendChild(h('p', { className: 'panel-status', text: slots.length
      ? 'Booked slots air at their times, fitted to their length with breaks; the rest of the day is this channel’s blocks and loop. Click a half hour to book it, or a slot to change it.'
      : 'No slots yet: the channel airs its blocks and loop. Click a half hour to book a show there; each airing moves on to the next episode.' }));
    if (overlaps.length) {
      panelEl.appendChild(h('p', { className: 'panel-status text-error', attrs: { role: 'alert' }, text: `${overlaps.length === 1 ? 'Two slots overlap' : `${overlaps.length} pairs of slots overlap`}: where they do, the one that starts later airs.` }));
    }
    panelEl.appendChild(h('div', { className: 'library-actions' }, Button({
      label: building.has(number) ? 'CLOSE THE BUILDER' : 'BUILD A GRID…', variant: 'quiet',
      onPress: () => { if (building.has(number)) building.delete(number); else building.set(number, { style: 'convert', era: '1990s' }); draw(); },
    })));
    if (building.has(number)) panelEl.appendChild(gridBuilder(ch, slots, draw));
    const exceptions = (ch.grid && Array.isArray(ch.grid.exceptions)) ? ch.grid.exceptions : [];
    panelEl.appendChild(exceptionStrip(ch, exceptions, programs, draw));
    const selEx = exceptions.find((x) => x.id === selectedException.get(number));
    if (selEx) panelEl.appendChild(exceptionEditor(ch, exceptions, selEx, programs, draw));
    panelEl.appendChild(board(ch, slots, programs, draw));
    const sel = slots.find((s) => s.id === selected.get(number));
    if (sel) panelEl.appendChild(slotEditor(ch, slots, sel, programs, draw));
  };
  draw();
}

/**
 * The week board.
 * @param {object} ch The channel.
 * @param {Array<object>} slots Its slots.
 * @param {Array<object>} programs What it can book.
 * @param {Function} draw Redraws the view.
 * @returns {HTMLElement} The board.
 */
function board(ch, slots, programs, draw) {
  const grid = h('div', { className: 'grid-board', attrs: { role: 'grid', 'aria-label': `CH ${ch.number} week grid`, 'data-nav-zone': 'grid-board' } });
  grid.style.gridTemplateRows = `auto repeat(${ROWS}, var(--grid-row-h, 22px))`;
  grid.appendChild(h('div', { className: 'grid-corner' }));
  DAYS.forEach(([, label], i) => {
    const head = h('div', { className: 'grid-day-head', text: label });
    head.style.gridColumn = String(i + 2);
    grid.appendChild(head);
  });
  // The time column, with each daypart's name where it starts.
  const dayparts = daypartsFor(S.config, ch);
  const clock24 = !!(S.config.display && S.config.display.clock24);
  for (let r = 0; r < ROWS; r += 1) {
    const min = (DAY_START_MIN + r * ROW_MIN) % (24 * 60);
    const part = dayparts.find((d) => d.startMin === min);
    const label = r % 2 === 0 ? `${clock24 ? `${String(Math.floor(min / 60)).padStart(2, '0')}:00` : `${(Math.floor(min / 60) % 12) || 12}${min < 720 ? 'a' : 'p'}`}` : '';
    const cell = h('div', { className: `grid-time${part ? ' grid-time-daypart' : ''}`, text: part ? `${label} ${part.label}` : label });
    cell.style.gridRow = String(r + 2);
    grid.appendChild(cell);
  }
  // Empty half hours: book a slot there.
  DAYS.forEach(([weekday], i) => {
    for (let r = 0; r < ROWS; r += 1) {
      const min = (DAY_START_MIN + r * ROW_MIN) % (24 * 60);
      const cell = h('button', { className: 'grid-cell', attrs: { type: 'button', 'aria-label': `Book ${DAYS[i][1]} ${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}` } });
      cell.style.gridColumn = String(i + 2);
      cell.style.gridRow = String(r + 2);
      cell.addEventListener('click', () => {
        if (!programs.length) return;
        const slot = {
          id: newSlotId(slots), label: programs[0].label, days: [weekday], start: `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`,
          length: 30, files: programs[0].files.map(slotFile), program: programs[0].key, rotation: { order: 'inOrder', from: today() },
        };
        selected.set(ch.number, slot.id);
        saveSlots(ch, [...slots, slot], `Book ${slot.label}`);
        draw();
      });
      grid.appendChild(cell);
    }
  });
  // The slots as tiles: one per day each airs, cut at the end of the broadcast day.
  const live = new Set(slotsOf(ch).map((s) => s.id));
  slots.forEach((slot) => {
    const start = minutesOf(slot.start);
    if (start == null) return;
    const days = Array.isArray(slot.days) && slot.days.length ? slot.days : DAYS.map(([d]) => d);
    const fromRow = Math.floor((((start - DAY_START_MIN) % 1440) + 1440) % 1440 / ROW_MIN);
    const span = Math.max(1, Math.min(ROWS - fromRow, Math.ceil(Number(slot.length) / ROW_MIN)));
    days.forEach((weekday) => {
      // Before 6 a.m. is the night before on the board.
      const col = DAYS.findIndex(([d]) => d === (start < DAY_START_MIN ? (weekday + 6) % 7 : weekday));
      if (col < 0) return;
      const tile = h('button', {
        className: `grid-tile${selected.get(ch.number) === slot.id ? ' is-selected' : ''}${live.has(slot.id) ? '' : ' is-empty'}`,
        attrs: { type: 'button', 'data-slot-id': slot.id, title: `${slot.label || 'Slot'} · ${slot.start} · ${Math.round(Number(slot.length))} min` },
      }, h('span', { className: 'grid-tile-title', text: slot.label || 'Slot' }), h('span', { className: 'grid-tile-meta', text: `${slot.start} · ${Math.round(Number(slot.length))}m` }));
      tile.style.gridColumn = String(col + 2);
      tile.style.gridRow = `${fromRow + 2} / span ${span}`;
      tile.addEventListener('click', () => { selected.set(ch.number, slot.id); draw(); });
      grid.appendChild(tile);
    });
  });
  return grid;
}

/**
 * One slot's panel: what it airs, when, its format and rotation, the next airings, REMOVE.
 * @param {object} ch The channel.
 * @param {Array<object>} slots Its slots.
 * @param {object} slot The slot.
 * @param {Array<object>} programs What it can book.
 * @param {Function} draw Redraws the view.
 * @returns {HTMLElement} The panel.
 */
function slotEditor(ch, slots, slot, programs, draw) {
  const update = (change, label) => {
    const next = slots.map((s) => (s.id === slot.id ? { ...JSON.parse(JSON.stringify(s)), ...change } : s));
    saveSlots(ch, next, label);
    draw();
  };
  const field = (label, control) => h('label', { className: 'grid-field' }, h('span', { className: 'field-label', text: label }), control);
  const wrap = h('div', { className: 'grid-slot-editor', attrs: { 'data-nav-zone': 'grid-slot' } });
  wrap.appendChild(h('div', { className: 'grid-slot-head' }, h('strong', { text: slot.label || 'Slot' }),
    h('span', { className: 'library-reason', text: ` ${plural(slot.files ? slot.files.length : 0, 'episode')} · ${episodesPerAiring({ ...slot, files: slot.files || [] })} an airing` })));

  const name = h('input', { attrs: { type: 'text', maxlength: '60', id: `grid-${ch.number}-name` } });
  name.value = slot.label || '';
  name.addEventListener('change', () => update({ label: name.value.trim() || slot.label }, 'Rename slot'));

  const program = h('select', { attrs: { id: `grid-${ch.number}-program` } });
  programs.forEach((p) => program.appendChild(new Option(`${p.label} (${p.files.length})`, p.key)));
  if (!programs.some((p) => p.key === slot.program)) program.insertBefore(new Option(`${slot.label || 'Its own episodes'} (${(slot.files || []).length})`, ''), program.firstChild);
  // A sequence: files chosen one by one and played in order every airing.
  program.appendChild(new Option('Chosen media, in order…', '__sequence__'));
  program.value = isSequence(slot) ? '__sequence__' : programs.some((p) => p.key === slot.program) ? slot.program : '';
  program.addEventListener('change', () => {
    if (program.value === '__sequence__') {
      const files = (slot.files || []).slice(0, 3);
      update({ program: undefined, files, length: Math.max(1, sequenceMinutes(files)), rotation: { ...(slot.rotation || {}), order: 'sequence' } }, 'Make it a sequence');
      return;
    }
    const p = programs.find((x) => x.key === program.value);
    if (p) {
      const rotation = isSequence(slot) ? { ...(slot.rotation || {}), order: 'inOrder' } : slot.rotation;
      update({ program: p.key, files: p.files.map(slotFile), rotation, ...(isSequence(slot) ? { length: 30 } : {}), label: slot.label && slot.label !== (programs.find((x) => x.key === slot.program) || {}).label ? slot.label : p.label }, `Book ${p.label}`);
    }
  });

  const days = h('span', { className: 'grid-days' });
  const on = new Set(Array.isArray(slot.days) ? slot.days : []);
  DAYS.forEach(([d, label]) => {
    const box = h('input', { attrs: { type: 'checkbox', 'aria-label': label } });
    box.checked = on.has(d);
    box.addEventListener('change', () => {
      if (box.checked) on.add(d); else on.delete(d);
      update({ days: DAYS.map(([x]) => x).filter((x) => on.has(x)) }, 'Change slot days');
    });
    days.appendChild(h('label', { className: 'import-tick' }, box, h('span', { text: ` ${label}` })));
  });

  const start = h('input', { attrs: { type: 'time', step: '1800', id: `grid-${ch.number}-start` } });
  start.value = slot.start;
  start.addEventListener('change', () => { if (minutesOf(start.value) != null) update({ start: start.value }, 'Move slot'); });

  const length = h('select', { attrs: { id: `grid-${ch.number}-length` } });
  [...new Set([...LENGTHS, Number(slot.length)])].sort((a, b) => a - b).forEach((n) => length.appendChild(new Option(`${n} minutes`, String(n))));
  length.value = String(slot.length);
  length.addEventListener('change', () => update({ length: Number(length.value) }, 'Change slot length'));

  const format = h('select', { attrs: { id: `grid-${ch.number}-format` } });
  format.appendChild(new Option('The channel’s fit settings', ''));
  allFormats(S.config).forEach((f) => format.appendChild(new Option(f.label || f.id, f.id)));
  format.value = slot.format || '';
  format.addEventListener('change', () => update({ format: format.value || undefined }, 'Change slot format'));

  const per = h('select', { attrs: { id: `grid-${ch.number}-per` } });
  per.appendChild(new Option('As many as fit', ''));
  [1, 2, 3, 4].forEach((n) => per.appendChild(new Option(String(n), String(n))));
  per.value = slot.perAiring ? String(slot.perAiring) : '';
  per.addEventListener('change', () => update({ perAiring: per.value ? Number(per.value) : undefined }, 'Change episodes per airing'));

  const rot = slot.rotation || {};
  const order = h('select', { attrs: { id: `grid-${ch.number}-order` } });
  ROTATION_ORDERS.forEach(([id, label]) => order.appendChild(new Option(label, id)));
  order.value = rot.order || 'inOrder';
  order.addEventListener('change', () => update({
    rotation: { ...rot, order: order.value },
    // A sequence lasts exactly as long as its files.
    ...(order.value === 'sequence' ? { length: Math.max(1, sequenceMinutes(slot.files || [])) } : isSequence(slot) ? { length: Math.max(30, Math.ceil(Number(slot.length) / 30) * 30) } : {}),
  }, 'Change rotation'));
  const from = h('input', { attrs: { type: 'date', id: `grid-${ch.number}-from` } });
  from.value = rot.from || '';
  from.addEventListener('change', () => update({ rotation: { ...rot, from: from.value || undefined } }, 'Change rotation start'));
  const share = h('input', { attrs: { type: 'text', maxlength: '40', placeholder: 'none', id: `grid-${ch.number}-share` } });
  share.value = rot.share || '';
  share.addEventListener('change', () => update({ rotation: { ...rot, share: share.value.trim() || undefined } }, 'Share rotation'));
  const preempt = h('select', { attrs: { id: `grid-${ch.number}-preempt` } });
  preempt.appendChild(new Option('Its episode airs next time (slip)', 'slip'));
  preempt.appendChild(new Option('Its episode is skipped (lose)', 'lose'));
  preempt.value = rot.onPreempt === 'lose' ? 'lose' : 'slip';
  preempt.addEventListener('change', () => update({ rotation: { ...rot, onPreempt: preempt.value === 'lose' ? 'lose' : undefined } }, 'Change preemption'));

  const sequence = isSequence(slot);
  const runTime = (min) => { const sec = Math.round(min * 60); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  wrap.appendChild(h('div', { className: 'grid-fields' },
    field('NAME', name), field('AIRS', program), field('DAYS', days), field('STARTS', start),
    sequence ? field('LENGTH', h('span', { className: 'library-reason', text: `${runTime(Number(slot.length))}, as long as the list` })) : field('LENGTH', length),
    ...(sequence ? [] : [field('FORMAT', format), field('EPISODES AN AIRING', per)]),
    field('ROTATION', order),
    ...(sequence ? [] : [field('FROM', from), field('SHARED WITH SLOTS NAMED', share)]),
    field('WHEN PREEMPTED', preempt)));
  if (sequence) wrap.appendChild(sequenceEditor(ch, slot, programs, update));

  // The next ten airings, as the rotation will play them.
  const list = h('ol', { className: 'grid-next' });
  const clock24 = !!(S.config.display && S.config.display.clock24);
  const safe = { ...slot, files: slot.files || [] };
  if (safe.files.length && minutesOf(safe.start) != null) {
    nextAirings(ch, safe, viewNow(), 10).forEach((a) => {
      const d = new Date(a.startMs);
      const when = `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: !clock24 })}`;
      const what = a.preemptedBy ? `Preempted by ${a.preemptedBy.label || 'an exception'}` : a.files.map((f) => `${f.title || basename(f.path)}${f.gridNew ? ' (NEW)' : ''}`).join(' · ');
      list.appendChild(h('li', { className: a.preemptedBy ? 'grid-next-preempted' : '' }, h('span', { text: `${when}: ` }), h('span', { text: what })));
    });
  }
  wrap.appendChild(h('div', { className: 'grid-next-head' }, h('strong', { text: 'Next airings' })));
  wrap.appendChild(list);
  wrap.appendChild(h('div', { className: 'library-actions' },
    Button({
      label: 'REMOVE SLOT', variant: 'quiet',
      onPress: async () => {
        if (!(await confirmDialog({ message: `Remove the ${slot.label || 'slot'} slot? Its hours go back to the channel’s blocks and loop.`, confirmText: 'REMOVE' }))) return;
        selected.delete(ch.number);
        saveSlots(ch, slots.filter((s) => s.id !== slot.id), `Remove ${slot.label || 'slot'}`);
        draw();
      },
    }),
    Button({ label: 'DONE', variant: 'quiet', onPress: () => { selected.delete(ch.number); draw(); } })));
  return wrap;
}

/**
 * The EXCEPTIONS strip above the board: each exception a dated tile, upcoming first, and ADD.
 * @param {object} ch The channel.
 * @param {Array<object>} exceptions Its exceptions.
 * @param {Array<object>} programs What it can book.
 * @param {Function} draw Redraws the view.
 * @returns {HTMLElement} The strip.
 */
function exceptionStrip(ch, exceptions, programs, draw) {
  const strip = h('div', { className: 'grid-exceptions', attrs: { 'data-nav-zone': 'grid-exceptions', 'aria-label': 'Exceptions' } });
  strip.appendChild(h('strong', { className: 'grid-exceptions-head', text: 'EXCEPTIONS' }));
  const now = viewNow();
  const clock24 = !!(S.config.display && S.config.display.clock24);
  const dated = exceptions.map((x) => ({ x, w: minutesOf(x.start) != null && /^\d{4}-\d{2}-\d{2}$/.test(x.date || '') ? exceptionWindow(x) : null }))
    .sort((a, b) => (a.w ? a.w.startMs : 0) - (b.w ? b.w.startMs : 0));
  dated.forEach(({ x, w }) => {
    const past = w && w.endMs <= now;
    const when = w ? `${new Date(w.startMs).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${new Date(w.startMs).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: !clock24 })}` : x.date || '?';
    const kind = ((EXCEPTION_KINDS.find(([id]) => id === x.kind) || [])[1] || 'Exception').split(' (')[0];
    const tile = h('button', {
      className: `grid-exception-tile${selectedException.get(ch.number) === x.id ? ' is-selected' : ''}${past ? ' is-past' : ''}`,
      attrs: { type: 'button', 'data-exception-id': x.id, title: `${kind}: ${x.label || ''} · ${when} · ${x.length} min${x.overrun ? ` + ${x.overrun} over` : ''}` },
    }, h('span', { className: 'grid-tile-title', text: x.label || kind }), h('span', { className: 'grid-tile-meta', text: `${kind} · ${when}` }));
    tile.addEventListener('click', () => { selectedException.set(ch.number, x.id); selected.delete(ch.number); draw(); });
    strip.appendChild(tile);
  });
  // Holiday takeovers (docs/design/19 §3, 20 C9): made from date-range blocks marked as takeovers, the next run
  // of each. Shown, not edited here: they follow the block (its SCHEDULE › BLOCKS card).
  const year = new Date(now).getFullYear();
  const runs = new Map();
  [year, year + 1].flatMap((y) => takeoverExceptionsIn(ch, y)).forEach((x) => {
    const w = exceptionWindow(x);
    if (w.endMs <= now) return;
    const run = runs.get(x.takeover);
    if (!run) runs.set(x.takeover, { label: x.label, startMs: w.startMs, endMs: w.endMs });
    else if (w.startMs <= run.endMs + 60000) run.endMs = Math.max(run.endMs, w.endMs);
  });
  const day = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  runs.forEach((run, blockId) => {
    const when = `${day(run.startMs)}${day(run.endMs - 1) !== day(run.startMs) ? ` – ${day(run.endMs - 1)}` : ''}`;
    strip.appendChild(h('span', {
      className: 'grid-exception-tile is-takeover', attrs: { 'data-takeover': blockId, title: `Holiday takeover: ${run.label} · ${when}. It follows its block on SCHEDULE › BLOCKS; the slots it covers slip.` },
    }, h('span', { className: 'grid-tile-title', text: run.label }), h('span', { className: 'grid-tile-meta', text: `Holiday takeover · ${when}` })));
  });
  if (!exceptions.length && !takeoverBlocks(ch).length) strip.appendChild(h('span', { className: 'library-reason', text: 'None. A special, a preemption or a marathon on one date replaces the slots it covers.' }));
  strip.appendChild(Button({
    label: '+ ADD A SPECIAL', variant: 'quiet',
    onPress: () => {
      let n = exceptions.length + 1;
      while (exceptions.some((x) => x.id === `x-${n}`)) n += 1;
      const d = new Date(viewNow());
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const p = programs[0];
      const ex = { id: `x-${n}`, kind: p ? 'special' : 'preempt', date, start: '20:00', length: 60, label: p ? p.label : 'Preempted', ...(p ? { files: p.files.slice(0, 1).map(slotFile), program: p.key } : {}) };
      selectedException.set(ch.number, ex.id);
      selected.delete(ch.number);
      saveExceptions(ch, [...exceptions, ex], `Add ${ex.label}`);
      draw();
    },
  }));
  return strip;
}

/**
 * One exception's panel: kind, date, time, length, overrun, what it airs, REMOVE.
 * @param {object} ch The channel.
 * @param {Array<object>} exceptions Its exceptions.
 * @param {object} ex The exception.
 * @param {Array<object>} programs What it can book.
 * @param {Function} draw Redraws the view.
 * @returns {HTMLElement} The panel.
 */
function exceptionEditor(ch, exceptions, ex, programs, draw) {
  const update = (change, label) => {
    const next = exceptions.map((x) => {
      if (x.id !== ex.id) return x;
      const out = { ...JSON.parse(JSON.stringify(x)), ...change };
      Object.keys(out).forEach((k) => { if (out[k] === undefined) delete out[k]; });
      return out;
    });
    saveExceptions(ch, next, label);
    draw();
  };
  const field = (label, control) => h('label', { className: 'grid-field' }, h('span', { className: 'field-label', text: label }), control);
  const wrap = h('div', { className: 'grid-slot-editor grid-exception-editor', attrs: { 'data-nav-zone': 'grid-exception' } });
  wrap.appendChild(h('div', { className: 'grid-slot-head' }, h('strong', { text: ex.label || 'Exception' })));

  const kind = h('select', { attrs: { id: `grid-${ch.number}-x-kind` } });
  EXCEPTION_KINDS.forEach(([id, label]) => kind.appendChild(new Option(label, id)));
  kind.value = ex.kind || 'special';
  kind.addEventListener('change', () => {
    const p = programs.find((x) => x.key === ex.program) || programs[0];
    if (kind.value === 'preempt') update({ kind: 'preempt', files: undefined, program: undefined, fromEpisode: undefined }, 'Make it a preemption');
    else if (kind.value === 'marathon' && p) update({ kind: 'marathon', program: p.key, files: p.files.map(slotFile), fromEpisode: 0, parts: undefined, live: undefined }, 'Make it a marathon');
    else if (kind.value === 'stunt' && p) {
      const part = { label: p.label, program: p.key, files: p.files.slice(0, 1).map(slotFile), length: 30 };
      update({ kind: 'stunt', parts: [part], length: 30, files: undefined, program: undefined, fromEpisode: undefined, live: undefined }, 'Make it a stunt night');
    } else if (p) update({ kind: 'special', program: p.key, files: p.files.slice(0, 1).map(slotFile), fromEpisode: undefined, parts: undefined }, 'Make it a special');
  });

  const name = h('input', { attrs: { type: 'text', maxlength: '60', id: `grid-${ch.number}-x-name` } });
  name.value = ex.label || '';
  name.addEventListener('change', () => update({ label: name.value.trim() || undefined }, 'Rename exception'));

  const date = h('input', { attrs: { type: 'date', id: `grid-${ch.number}-x-date` } });
  date.value = ex.date || '';
  date.addEventListener('change', () => { if (date.value) update({ date: date.value }, 'Change exception date'); });

  const start = h('input', { attrs: { type: 'time', step: '900', id: `grid-${ch.number}-x-start` } });
  start.value = ex.start;
  start.addEventListener('change', () => { if (minutesOf(start.value) != null) update({ start: start.value }, 'Move exception'); });

  const length = h('select', { attrs: { id: `grid-${ch.number}-x-length` } });
  [...new Set([...LENGTHS, 240, 360, 480, Number(ex.length)])].sort((a, b) => a - b).forEach((n) => length.appendChild(new Option(`${n} minutes`, String(n))));
  length.value = String(ex.length);
  length.addEventListener('change', () => update({ length: Number(length.value) }, 'Change exception length'));

  const overrun = h('select', { attrs: { id: `grid-${ch.number}-x-overrun` } });
  [0, 15, 30, 45, 60, 90].forEach((n) => overrun.appendChild(new Option(n ? `${n} minutes (later slots that night move)` : 'On time', String(n))));
  overrun.value = String(Number(ex.overrun) || 0);
  overrun.addEventListener('change', () => update({ overrun: Number(overrun.value) || undefined }, 'Change overrun'));

  const fields = [field('KIND', kind), field('NAME', name), field('DATE', date), field('STARTS', start)];
  // A stunt night lasts as long as its parts; a live special runs as long as its recording.
  if (ex.kind !== 'stunt') fields.push(field('BOOKED FOR', length));
  if (ex.live) {
    const real = Math.round(liveSeconds(ex) / 60);
    const diff = real - Number(ex.length);
    const text = diff > 0 ? `${diff} minutes over: later slots that night start ${diff} minutes late`
      : diff < 0 ? `${-diff} minutes early: the rest of its time airs what’s underneath` : 'Right on time';
    fields.push(field('RUNS', h('span', { className: 'grid-live-runs', attrs: { id: `grid-${ch.number}-x-runs` }, text: `${Math.floor(real / 60)}:${String(real % 60).padStart(2, '0')} · ${text}` })));
  } else {
    fields.push(field('RUNS OVER', overrun));
  }
  if (ex.kind === 'special') {
    const live = h('input', { attrs: { type: 'checkbox', id: `grid-${ch.number}-x-live` } });
    live.checked = !!ex.live;
    live.addEventListener('change', () => update({ live: live.checked || undefined, overrun: undefined }, live.checked ? 'Make it live' : 'Not live'));
    fields.push(field('LIVE (A SPORTS FEED)', h('span', { className: 'grid-live-toggle' }, live, h('span', { text: ' Runs as long as its recording, as it is, with its own breaks' }))));
  }
  if (ex.kind === 'stunt') {
    const partsField = field('PARTS', stuntEditor(ch, ex, programs, update));
    partsField.classList.add('grid-field-wide');
    fields.push(partsField);
  } else if (ex.kind !== 'preempt') {
    const program = h('select', { attrs: { id: `grid-${ch.number}-x-program` } });
    programs.forEach((p) => program.appendChild(new Option(`${p.label} (${p.files.length})`, p.key)));
    if (!programs.some((p) => p.key === ex.program)) program.insertBefore(new Option(`${ex.label || 'Its own programs'} (${(ex.files || []).length})`, ''), program.firstChild);
    program.value = programs.some((p) => p.key === ex.program) ? ex.program : '';
    program.addEventListener('change', () => {
      const p = programs.find((x) => x.key === program.value);
      if (!p) return;
      const files = ex.kind === 'marathon' ? p.files.map(slotFile) : p.files.slice(0, 1).map(slotFile);
      update({ program: p.key, files, label: ex.label || p.label, ...(ex.kind === 'marathon' ? { fromEpisode: 0 } : {}) }, `Air ${p.label}`);
    });
    fields.push(field(ex.kind === 'marathon' ? 'SERIES' : 'FROM', program));
    const picked = programs.find((x) => x.key === ex.program);
    if (ex.kind === 'special' && picked) {
      const which = h('select', { attrs: { id: `grid-${ch.number}-x-file` } });
      picked.files.forEach((f, i) => which.appendChild(new Option(f.title || basename(f.path), String(i))));
      const at = picked.files.findIndex((f) => ex.files && ex.files[0] && f.path === ex.files[0].path);
      which.value = String(Math.max(0, at));
      which.addEventListener('change', () => update({ files: [slotFile(picked.files[Number(which.value)])] }, 'Change the special'));
      fields.push(field('PROGRAM', which));
    }
    if (ex.kind === 'marathon' && Array.isArray(ex.files) && ex.files.length) {
      const first = h('select', { attrs: { id: `grid-${ch.number}-x-first` } });
      ex.files.forEach((f, i) => first.appendChild(new Option(f.title || basename(f.path), String(i))));
      first.value = String(Number(ex.fromEpisode) || 0);
      first.addEventListener('change', () => update({ fromEpisode: Number(first.value) }, 'Change marathon start'));
      fields.push(field('STARTS WITH', first));
    }
    const format = h('select', { attrs: { id: `grid-${ch.number}-x-format` } });
    format.appendChild(new Option('The channel’s fit settings', ''));
    allFormats(S.config).forEach((f) => format.appendChild(new Option(f.label || f.id, f.id)));
    format.value = ex.format || '';
    format.addEventListener('change', () => update({ format: format.value || undefined }, 'Change exception format'));
    fields.push(field('FORMAT', format));
  }
  wrap.appendChild(h('div', { className: 'grid-fields' }, ...fields));
  wrap.appendChild(h('p', { className: 'library-reason', text: ex.kind === 'preempt'
    ? 'The slots it covers don’t air; the channel’s blocks and loop air instead. Their episodes slip to the next airing.'
    : ex.kind === 'stunt'
      ? 'Its programs air one after another, each fitted to its own part of the night; the slots it covers slip to their next airing.'
      : 'It replaces the slots it covers on that date; their episodes slip to the next airing unless a slot says otherwise.' }));
  wrap.appendChild(h('div', { className: 'library-actions' },
    Button({
      label: 'REMOVE', variant: 'quiet',
      onPress: async () => {
        if (!(await confirmDialog({ message: `Remove ${ex.label || 'this exception'}? The slots it covered air as booked.`, confirmText: 'REMOVE' }))) return;
        selectedException.delete(ch.number);
        saveExceptions(ch, exceptions.filter((x) => x.id !== ex.id), `Remove ${ex.label || 'exception'}`);
        draw();
      },
    }),
    Button({ label: 'DONE', variant: 'quiet', onPress: () => { selectedException.delete(ch.number); draw(); } })));
  return wrap;
}

/**
 * A stunt night's PARTS: each a program, one of its episodes and a length, in airing order (▲ ▼ ✕), and ADD A
 * PART. The stunt's length follows its parts.
 * @param {object} ch The channel.
 * @param {object} ex The stunt.
 * @param {Array<object>} programs What it can book.
 * @param {Function} update The exception editor's update(change, label).
 * @returns {HTMLElement} The editor.
 */
function stuntEditor(ch, ex, programs, update) {
  const parts = Array.isArray(ex.parts) ? ex.parts : [];
  const save = (next, label) => update({ parts: next, length: next.reduce((sum, p) => sum + Number(p.length || 0), 0) || 30 }, label);
  const copy = () => JSON.parse(JSON.stringify(parts));
  const list = h('div', { className: 'grid-sequence grid-stunt' });
  parts.forEach((part, i) => {
    const program = h('select', { attrs: { id: `grid-${ch.number}-x-part-${i}-program`, 'aria-label': `Part ${i + 1} program` } });
    programs.forEach((p) => program.appendChild(new Option(p.label, p.key)));
    if (!programs.some((p) => p.key === part.program)) program.insertBefore(new Option(part.label || 'Its own program', ''), program.firstChild);
    program.value = programs.some((p) => p.key === part.program) ? part.program : '';
    program.addEventListener('change', () => {
      const p = programs.find((x) => x.key === program.value);
      if (!p) return;
      const next = copy();
      next[i] = { ...next[i], program: p.key, label: p.label, files: p.files.slice(0, 1).map(slotFile) };
      save(next, `Part ${i + 1}: ${p.label}`);
    });
    const picked = programs.find((p) => p.key === part.program);
    const episode = h('select', { attrs: { id: `grid-${ch.number}-x-part-${i}-file`, 'aria-label': `Part ${i + 1} episode` } });
    (picked ? picked.files : part.files || []).forEach((f, k) => episode.appendChild(new Option(f.title || basename(f.path), String(k))));
    const atIdx = picked ? picked.files.findIndex((f) => part.files && part.files[0] && f.path === part.files[0].path) : 0;
    episode.value = String(Math.max(0, atIdx));
    episode.disabled = !picked;
    episode.addEventListener('change', () => {
      if (!picked) return;
      const next = copy();
      next[i] = { ...next[i], files: [slotFile(picked.files[Number(episode.value)])] };
      save(next, `Part ${i + 1}: change the episode`);
    });
    const len = h('select', { attrs: { id: `grid-${ch.number}-x-part-${i}-length`, 'aria-label': `Part ${i + 1} length` } });
    [30, 60, 90, 120, 150, 180].forEach((n) => len.appendChild(new Option(`${n} min`, String(n))));
    len.value = String(part.length);
    len.addEventListener('change', () => { const next = copy(); next[i].length = Number(len.value); save(next, `Part ${i + 1}: ${len.value} minutes`); });
    const move = (to) => { const next = copy(); const [x] = next.splice(i, 1); next.splice(to, 0, x); save(next, 'Reorder the stunt'); };
    list.appendChild(h('div', { className: 'grid-sequence-item grid-stunt-part' },
      h('span', { className: 'grid-stunt-num', text: String(i + 1) }), program, episode, len,
      Button({ label: '▲', variant: 'quiet', disabled: i === 0, onPress: () => move(i - 1) }),
      Button({ label: '▼', variant: 'quiet', disabled: i === parts.length - 1, onPress: () => move(i + 1) }),
      Button({ label: '✕', variant: 'quiet', disabled: parts.length === 1, onPress: () => { const next = copy(); next.splice(i, 1); save(next, 'Remove a part'); } })));
  });
  list.appendChild(Button({
    label: '+ ADD A PART', variant: 'quiet', disabled: !programs.length,
    onPress: () => {
      const p = programs[Math.min(parts.length, programs.length - 1)];
      save([...copy(), { label: p.label, program: p.key, files: p.files.slice(0, 1).map(slotFile), length: 30 }], `Add ${p.label} to the stunt`);
    },
  }));
  return list;
}

/**
 * BUILD A GRID (docs/design/20 phase 10): Convert to grid, or a station style, with an era's formats. Shows
 * what it would book and how much of the next week changes, then APPLY replaces the slots in one undo step
 * (exceptions are kept).
 * @param {object} ch The channel.
 * @param {Array<object>} slots Its slots now.
 * @param {Function} draw Redraws the view.
 * @returns {HTMLElement} The panel.
 */
function gridBuilder(ch, slots, draw) {
  const state = building.get(ch.number);
  const wrap = h('div', { className: 'grid-slot-editor grid-builder', attrs: { 'data-nav-zone': 'grid-builder' } });
  const field = (label, control) => h('label', { className: 'grid-field' }, h('span', { className: 'field-label', text: label }), control);
  const style = h('select', { attrs: { id: `grid-${ch.number}-build-style` } });
  GRID_STYLES.forEach((st) => style.appendChild(new Option(st.label, st.id)));
  style.value = state.style;
  style.addEventListener('change', () => {
    const st = GRID_STYLES.find((x) => x.id === style.value);
    building.set(ch.number, { style: style.value, era: (st && st.era) || state.era });
    draw();
  });
  const era = h('select', { attrs: { id: `grid-${ch.number}-build-era` } });
  BUILDER_ERAS.forEach((id) => era.appendChild(new Option(`${id} formats`, id)));
  era.value = state.era;
  era.addEventListener('change', () => { building.set(ch.number, { ...state, era: era.value }); draw(); });
  wrap.appendChild(h('div', { className: 'grid-slot-head' }, h('strong', { text: 'Build a grid' })));
  wrap.appendChild(h('div', { className: 'grid-fields' }, field('STYLE', style), field('FORMATS', era)));
  const chosen = GRID_STYLES.find((x) => x.id === state.style);
  if (chosen) wrap.appendChild(h('p', { className: 'library-reason', text: chosen.help }));

  const d = new Date(viewNow());
  const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let built;
  try { built = buildGrid(ch, state.style, { era: state.era, from }); } catch (e) { built = { slots: [], notes: [e.message], used: [], left: [] }; }
  built.notes.forEach((n) => wrap.appendChild(h('p', { className: 'panel-status', text: n })));
  if (built.left.length) wrap.appendChild(h('p', { className: 'library-reason', text: `Left to the loop: ${built.left.join(', ')}.` }));
  const DAYNAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayText = (days) => (days.length === 7 ? 'Every day' : days.join(',') === '1,2,3,4,5' ? 'Weekdays' : days.map((x) => DAYNAMES[x]).join(' '));
  const list = h('ol', { className: 'grid-next grid-builder-slots' });
  built.slots.slice(0, 40).forEach((sl) => list.appendChild(h('li', { text: `${dayText(sl.days)} ${sl.start}, ${sl.length} min: ${sl.label}${sl.format ? ` (${sl.format})` : ''}` })));
  if (built.slots.length > 40) list.appendChild(h('li', { text: `… and ${built.slots.length - 40} more` }));
  wrap.appendChild(list);
  // What changes on the channel over the next week.
  if (built.slots.length) {
    try {
      const grid = { ...(ch.grid || {}), slots: built.slots };
      const proposed = proposeEdit(S.config, ch.number, [{ type: 'channel.setFields', channel: ch.number, fields: { grid } }]);
      const now = viewNow();
      const diff = diffSchedules(ch, proposed.channel, now, now + 7 * 86400000, { breaks: false, afterConfig: proposed.config });
      const changedH = diff.changed.reduce((sum, r) => sum + (r.end - r.start), 0) / 3600000;
      wrap.appendChild(h('p', { className: 'panel-status', text: `Changes ${Math.round(changedH)} of the next 168 hours on CH ${ch.number}.` }));
    } catch (e) { /* the preview is a courtesy; APPLY still checks the command */ }
  }
  wrap.appendChild(h('div', { className: 'library-actions' },
    Button({
      label: 'APPLY', variant: 'primary', disabled: !built.slots.length,
      onPress: async () => {
        if (slots.length && !(await confirmDialog({ message: `Replace CH ${ch.number}’s ${plural(slots.length, 'slot')} with these ${built.slots.length}? Its specials and preemptions stay. Undo puts them back.`, confirmText: 'REPLACE' }))) return;
        building.delete(ch.number);
        selected.delete(ch.number);
        saveSlots(ch, built.slots, `Build a grid: ${chosen ? chosen.label : state.style}`);
        draw();
      },
    })));
  return wrap;
}

/**
 * A sequence slot's list: its files in the order they play, each with ▲ ▼ ✕, and ADD for any of the channel's
 * files (its own and its blocks'). Every change saves the list and sets the slot's length to its running time.
 * @param {object} ch The channel.
 * @param {object} slot The slot.
 * @param {Array<object>} programs programsFor(ch).
 * @param {Function} update Saves a change to the slot (`(change, label)`).
 * @returns {HTMLElement} The editor.
 */
function sequenceEditor(ch, slot, programs, update) {
  const files = (slot.files || []).slice();
  const save = (next, label) => update({ files: next, length: Math.max(1, sequenceMinutes(next)) }, label);
  const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
  const wrap = h('div', { className: 'grid-sequence', attrs: { 'data-nav-zone': 'grid-sequence' } });
  wrap.appendChild(h('strong', { text: 'SEQUENCE' }));
  const list = h('ol', { className: 'grid-sequence-list' });
  files.forEach((f, i) => {
    const move = (to) => { const next = files.slice(); const [x] = next.splice(i, 1); next.splice(to, 0, x); save(next, 'Reorder the sequence'); };
    list.appendChild(h('li', { className: 'grid-sequence-item' },
      h('span', { className: 'grid-sequence-title', text: `${f.title || basename(f.path)} (${fmt(Number(f.duration) || 0)})` }),
      Button({ label: '▲', variant: 'quiet', disabled: i === 0, attrs: { 'aria-label': `Move ${f.title || basename(f.path)} earlier` }, onPress: () => move(i - 1) }),
      Button({ label: '▼', variant: 'quiet', disabled: i === files.length - 1, attrs: { 'aria-label': `Move ${f.title || basename(f.path)} later` }, onPress: () => move(i + 1) }),
      Button({ label: '✕', variant: 'quiet', disabled: files.length === 1, attrs: { 'aria-label': `Remove ${f.title || basename(f.path)}` }, onPress: () => save(files.filter((_, k) => k !== i), 'Remove from the sequence') })));
  });
  wrap.appendChild(list);
  // Anything on the channel can join it, grouped by its folder.
  const pick = h('select', { attrs: { id: `grid-${ch.number}-seq-add`, 'aria-label': 'A file to add' } });
  programs.forEach((p) => {
    const group = document.createElement('optgroup');
    group.label = p.label;
    p.files.forEach((f) => group.appendChild(new Option(`${f.title || basename(f.path)} (${fmt(Number(f.duration) || 0)})`, f.path)));
    pick.appendChild(group);
  });
  const all = new Map(programs.flatMap((p) => p.files).map((f) => [f.path, f]));
  wrap.appendChild(h('div', { className: 'library-actions' }, pick,
    Button({ label: 'ADD', variant: 'quiet', onPress: () => { const f = all.get(pick.value); if (f) save([...files, slotFile(f)], 'Add to the sequence'); } })));
  wrap.appendChild(h('p', { className: 'library-reason', text: `Plays in this order every airing, as the files are: no fitting, no ad breaks. ${files.length} file${files.length === 1 ? '' : 's'}, ${fmt(sequenceMinutes(files) * 60)}.` }));
  return wrap;
}
