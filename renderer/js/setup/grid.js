// A channel's SCHEDULE › GRID (docs/design/20 Part D, core/grid.js): the week as a station's schedule
// board, the broadcast day (6 a.m. to 6 a.m.) down the side with its dayparts, days across, each booked
// slot a tile. Click an empty half hour to book a slot there; click a tile to edit it: what it airs (one
// of the channel's folders, or a block's), its days, start and length, its format, how many episodes an
// airing holds, and its rotation (order, start date, shared with other slots), with the next ten airings.
// Hours no slot covers air the channel's blocks and loop as before.
//
// Every change replaces the channel's `grid` through channel.setFields: one undo step each.
import { S, dispatch, viewNow } from '../core/state.js';
import { ROTATION_ORDERS, episodesPerAiring, minutesOf, nextAirings, overlappingSlots, slotsOf } from '../core/grid.js';
import { daypartsFor } from '../core/dayparts.js';
import { allFormats } from '../core/formats.js';
import { folderOf } from '../core/play-order.js';
import { basename, plural } from '../core/util.js';
import { Button } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { confirmDialog } from './dialogs.js';

// The board's days, a station's week (Monday first), and its rows: half hours from 6 a.m.
const DAYS = [[1, 'MON'], [2, 'TUE'], [3, 'WED'], [4, 'THU'], [5, 'FRI'], [6, 'SAT'], [0, 'SUN']];
const DAY_START_MIN = 6 * 60;
const ROW_MIN = 30;
const ROWS = (24 * 60) / ROW_MIN;
const LENGTHS = [30, 60, 90, 120, 150, 180];

// The slot being edited, per channel, kept across redraws.
const selected = new Map();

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
function folderName(folder) {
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
function slotFile(f) {
  const { fit, gridNew, ...rest } = f;
  void fit; void gridNew;
  return JSON.parse(JSON.stringify(rest));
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
        attrs: { type: 'button', 'data-slot-id': slot.id, title: `${slot.label || 'Slot'} · ${slot.start} · ${slot.length} min` },
      }, h('span', { className: 'grid-tile-title', text: slot.label || 'Slot' }), h('span', { className: 'grid-tile-meta', text: `${slot.start} · ${slot.length}m` }));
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
  program.value = programs.some((p) => p.key === slot.program) ? slot.program : '';
  program.addEventListener('change', () => {
    const p = programs.find((x) => x.key === program.value);
    if (p) update({ program: p.key, files: p.files.map(slotFile), label: slot.label && slot.label !== (programs.find((x) => x.key === slot.program) || {}).label ? slot.label : p.label }, `Book ${p.label}`);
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
  order.addEventListener('change', () => update({ rotation: { ...rot, order: order.value } }, 'Change rotation'));
  const from = h('input', { attrs: { type: 'date', id: `grid-${ch.number}-from` } });
  from.value = rot.from || '';
  from.addEventListener('change', () => update({ rotation: { ...rot, from: from.value || undefined } }, 'Change rotation start'));
  const share = h('input', { attrs: { type: 'text', maxlength: '40', placeholder: 'none', id: `grid-${ch.number}-share` } });
  share.value = rot.share || '';
  share.addEventListener('change', () => update({ rotation: { ...rot, share: share.value.trim() || undefined } }, 'Share rotation'));

  wrap.appendChild(h('div', { className: 'grid-fields' },
    field('NAME', name), field('AIRS', program), field('DAYS', days), field('STARTS', start), field('LENGTH', length),
    field('FORMAT', format), field('EPISODES AN AIRING', per), field('ROTATION', order), field('FROM', from), field('SHARED WITH SLOTS NAMED', share)));

  // The next ten airings, as the rotation will play them.
  const list = h('ol', { className: 'grid-next' });
  const clock24 = !!(S.config.display && S.config.display.clock24);
  const safe = { ...slot, files: slot.files || [] };
  if (safe.files.length && minutesOf(safe.start) != null) {
    nextAirings(ch, safe, viewNow(), 10).forEach((a) => {
      const d = new Date(a.startMs);
      const when = `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: !clock24 })}`;
      list.appendChild(h('li', {}, h('span', { text: `${when}: ` }), h('span', { text: a.files.map((f) => `${f.title || basename(f.path)}${f.gridNew ? ' (NEW)' : ''}`).join(' · ') })));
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
