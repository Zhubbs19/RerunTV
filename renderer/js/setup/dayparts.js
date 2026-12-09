// Dayparts in setup (docs/design/20 C5): GUIDE & TIME MACHINE › GUIDE › DAYPARTS edits the box's broadcast
// day (when each daypart starts, Sunday's own starts, its name) and what each daypart sets for itself; a
// channel's ADVANCED page has the same for the channel: its own times, if it moves them, and its own
// settings per daypart. Only the settings the clock decides can be set (core/settings-registry.js
// daypartSettings): a loop channel's break plan is the same whenever it airs.
//
// The box's list goes through settings.set ['dayparts'] as a whole; a channel's through commitOwnerFields.
import { S, dispatch, viewNow } from '../core/state.js';
import { DEFAULT_DAYPARTS, boxDayparts, daypartAt, daypartTimeLabel, daypartsFor } from '../core/dayparts.js';
import { boxValue, daypartSettings, settingById, settingFor } from '../core/settings-registry.js';
import { Button } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { SettingRow } from '../ui/field.js';
import { displayValue, unitFor, valueControl } from './override-row.js';
import { commitOwnerFields } from './util.js';

// Settings just added that have no value yet (a text one whose box value is blank): shown until set.
const PENDING = new Set();

// The groups the "Add a setting" list shows, in order.
const GROUPS = [
  ['Station IDs & trivia', (e) => e.cadence],
  ['Logo bug', (e) => e.home === 'guide/logo'],
  ['Generated station ID', (e) => e.ident],
  ['Generated bumpers', (e) => e.bump],
  ['Network promos', (e) => e.promo],
];

/**
 * A time of day as an <input type="time"> value.
 * @param {?number} min Minutes after midnight.
 * @returns {string} "HH:MM", or '' for none.
 */
function timeValue(min) {
  if (min == null) return '';
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/**
 * Minutes after midnight from an <input type="time"> value.
 * @param {string} text "HH:MM".
 * @returns {?number} The minutes, or null when blank or not a time.
 */
function minutesOf(text) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(text || ''));
  return m ? (Number(m[1]) % 24) * 60 + Number(m[2]) % 60 : null;
}

/**
 * A new daypart id, unlike the ones in a list.
 * @param {Array<object>} rows The dayparts.
 * @returns {string} The id.
 */
function freshId(rows) {
  let n = rows.length + 1;
  while (rows.some((r) => r.id === `daypart-${n}`)) n += 1;
  return `daypart-${n}`;
}

/**
 * When a daypart starts, in words: "8:00 p.m. (Sun 7:00 p.m.)".
 * @param {object} row The daypart.
 * @returns {string} Its start.
 */
function startsText(row) {
  const clock24 = !!(S.config.display && S.config.display.clock24);
  const sunday = row.sundayStartMin != null && row.sundayStartMin !== row.startMin ? ` (Sun ${daypartTimeLabel(row.sundayStartMin, clock24)})` : '';
  return `${daypartTimeLabel(row.startMin, clock24)}${sunday}`;
}

/**
 * The list of dayparts with their names and start times, each editable, plus ADD A DAYPART and RESET.
 * @param {Array<object>} rows The dayparts (copies; the editor changes them before `save`).
 * @param {object} opts Options.
 * @param {Function} opts.save Called with the new list after every change.
 * @param {string} opts.idPrefix Prefix for control ids.
 * @param {?Function} [opts.reset] RESET's action, or null for none.
 * @returns {HTMLElement} The editor.
 */
function timesEditor(rows, { save, idPrefix, reset = null }) {
  const wrap = h('div', { className: 'daypart-times', attrs: { 'data-nav-zone': `${idPrefix}-times` } });
  rows.forEach((row, i) => {
    const name = h('input', { attrs: { type: 'text', maxlength: '40', 'aria-label': 'Daypart name', id: `${idPrefix}-name-${i}` } });
    name.value = row.label;
    name.addEventListener('change', () => { row.label = name.value.trim() || row.label; save(rows); });
    const start = h('input', { attrs: { type: 'time', 'aria-label': `${row.label} starts`, id: `${idPrefix}-start-${i}` } });
    start.value = timeValue(row.startMin);
    start.addEventListener('change', () => { const m = minutesOf(start.value); if (m != null) { row.startMin = m; save(rows); } });
    const sunday = h('input', { attrs: { type: 'time', 'aria-label': `${row.label} starts on Sunday`, id: `${idPrefix}-sunday-${i}` } });
    sunday.value = timeValue(row.sundayStartMin);
    sunday.addEventListener('change', () => {
      const m = minutesOf(sunday.value);
      if (m == null) delete row.sundayStartMin; else row.sundayStartMin = m;
      save(rows);
    });
    wrap.appendChild(h('div', { className: 'daypart-time-row' },
      name,
      h('label', { className: 'daypart-time' }, h('span', { text: 'starts ' }), start),
      h('label', { className: 'daypart-time' }, h('span', { text: 'Sunday ' }), sunday),
      rows.length > 1 ? Button({ label: 'REMOVE', variant: 'quiet', onPress: () => { rows.splice(i, 1); save(rows); } }) : null));
  });
  wrap.appendChild(h('div', { className: 'library-actions' },
    Button({
      label: 'ADD A DAYPART', variant: 'quiet',
      onPress: () => { rows.push({ id: freshId(rows), label: 'New daypart', startMin: 12 * 60 }); save(rows); },
    }),
    reset ? Button({ label: 'RESET TO THE US DAYPARTS', variant: 'quiet', onPress: reset }) : null));
  return wrap;
}

/**
 * One daypart's own settings: a row for each it sets (with REMOVE), and "Add a setting" for the rest.
 * @param {object} opts Options.
 * @param {object} opts.row The daypart.
 * @param {object} opts.values Its settings, `{ settingId: value }`.
 * @param {Function} opts.inherited `(entry) => string`: what "follow" reads for a setting.
 * @param {Function} opts.set `(settingId, value|undefined)`: saves one (undefined removes it).
 * @param {string} opts.idPrefix Prefix for control ids.
 * @param {boolean} opts.onNow Whether this daypart is on now.
 * @param {Function} opts.redraw Draws the editor again.
 * @returns {HTMLElement} The section.
 */
function settingsEditor({ row, values, inherited, set, idPrefix, onNow, redraw }) {
  const pendingKey = (id) => `${idPrefix}:${row.id}:${id}`;
  const stored = Object.keys(values || {}).filter((id) => settingById(id) && settingById(id).daypart && values[id] !== '' && values[id] != null);
  stored.forEach((id) => PENDING.delete(pendingKey(id)));
  const set1 = [...stored, ...daypartSettings().map((e) => e.id).filter((id) => !stored.includes(id) && PENDING.has(pendingKey(id)))];
  const box = h('div', { className: 'daypart-settings', attrs: { 'data-nav-zone': `${idPrefix}-${row.id}` } });
  box.appendChild(h('div', { className: 'daypart-head' },
    h('strong', { text: row.label }),
    h('span', { className: 'library-reason', text: ` from ${startsText(row)}${onNow ? ' · on now' : ''}${set1.length ? ` · sets ${set1.length}` : ''}` })));
  set1.forEach((id) => {
    const entry = settingById(id);
    const ctlId = `${idPrefix}-${row.id}-${id}`;
    const { control, read, show } = valueControl(entry, values[id], inherited(entry), ctlId);
    control.addEventListener('change', () => { const v = read(); show(v); if (v === undefined) PENDING.delete(pendingKey(id)); set(id, v); });
    const unit = unitFor(entry);
    const remove = Button({ label: 'REMOVE', variant: 'quiet', onPress: () => { PENDING.delete(pendingKey(id)); set(id, undefined); } });
    const settingRow = SettingRow({ key: ctlId, label: entry.label, control: [control, ...(unit ? [unit] : []), remove], help: entry.help || '', synonyms: `daypart ${entry.synonyms || ''}` });
    settingRow.dataset.daypartSetting = id;
    box.appendChild(settingRow);
  });
  const add = h('select', { attrs: { 'aria-label': `Add a setting for ${row.label}`, id: `${idPrefix}-${row.id}-add` } });
  add.appendChild(new Option('Add a setting for this daypart…', ''));
  const free = daypartSettings().filter((e) => !set1.includes(e.id));
  const placed = new Set();
  GROUPS.forEach(([label, test]) => {
    const list = free.filter((e) => !placed.has(e.id) && test(e));
    if (!list.length) return;
    const group = document.createElement('optgroup');
    group.label = label;
    list.forEach((e) => { placed.add(e.id); group.appendChild(new Option(e.label, e.id)); });
    add.appendChild(group);
  });
  free.filter((e) => !placed.has(e.id)).forEach((e) => add.appendChild(new Option(e.label, e.id)));
  // A new row starts on the value that applies now, so changing it is the one step.
  add.addEventListener('change', () => {
    const entry = settingById(add.value);
    if (!entry) return;
    const start = entry.type === 'switch' ? !boxValue(entry, S.config) : boxValue(entry, S.config);
    if (start === undefined || start === null || start === '') { PENDING.add(pendingKey(entry.id)); redraw(); return; }
    set(entry.id, start);
  });
  box.appendChild(h('div', { className: 'daypart-add' }, add));
  return box;
}

/**
 * Draws GUIDE & TIME MACHINE › GUIDE › DAYPARTS.
 */
export function renderDaypartsCard() {
  const root = document.getElementById('dayparts-root');
  if (!root) return;
  root.replaceChildren();
  const rows = boxDayparts(S.config).map((r) => JSON.parse(JSON.stringify(r)));
  const save = (next) => {
    dispatch({ type: 'settings.set', path: ['dayparts'], value: next }, { label: 'Change dayparts' });
    renderDaypartsCard();
  };
  const now = daypartAt(rows, viewNow());
  root.appendChild(h('p', { className: 'panel-status library-note', text: now ? `On now: ${now.label}.` : '' }));
  root.appendChild(timesEditor(rows, {
    save, idPrefix: 'dayparts',
    reset: () => {
      // The US defaults, keeping what each daypart set where its id is the same.
      const kept = new Map(rows.map((r) => [r.id, r.settings]));
      save(DEFAULT_DAYPARTS.map((d) => ({ ...d, ...(kept.get(d.id) ? { settings: kept.get(d.id) } : {}) })));
    },
  }));
  rows.forEach((row) => {
    root.appendChild(settingsEditor({
      row, values: row.settings || {}, idPrefix: 'dayparts-set', onNow: !!now && now.id === row.id, redraw: renderDaypartsCard,
      inherited: (entry) => `Box setting (${displayValue(entry, boxValue(entry, S.config))})`,
      set: (id, value) => {
        const settings = { ...(row.settings || {}) };
        if (value === undefined) delete settings[id]; else settings[id] = value;
        row.settings = settings;
        if (!Object.keys(settings).length) delete row.settings;
        save(rows);
      },
    }));
  });
}

/**
 * A channel's own dayparts, for its ADVANCED page: its own times (when ticked) and its own settings for each
 * daypart, which win over its everyday settings at that time of day.
 * @param {object} ch The channel, as held in S.config.
 * @returns {HTMLElement} The section.
 */
export function renderChannelDayparts(ch) {
  const wrap = h('div', { className: 'channel-dayparts' });
  const draw = () => {
    wrap.replaceChildren();
    const ownTimes = Array.isArray(ch.dayparts) && ch.dayparts.length > 0;
    const box = h('input', { attrs: { type: 'checkbox', id: `channel-${ch.number}-own-dayparts` } });
    box.checked = ownTimes;
    box.addEventListener('change', () => {
      if (box.checked) ch.dayparts = boxDayparts(S.config).map(({ settings, ...rest }) => { void settings; return rest; });
      else delete ch.dayparts;
      commitOwnerFields(ch, ['dayparts'], { label: `CH ${ch.number} dayparts` });
      draw();
    });
    wrap.appendChild(SettingRow({
      key: `channel-${ch.number}-own-dayparts`, label: 'Its own daypart times', control: box,
      help: 'Move or rename this channel’s dayparts; the box’s settings for a daypart still apply to it by name.',
      synonyms: 'daypart prime time late night broadcast day',
    }));
    const rows = daypartsFor(S.config, ch).map((r) => JSON.parse(JSON.stringify(r)));
    if (ownTimes) {
      wrap.appendChild(timesEditor(rows, {
        idPrefix: `channel-${ch.number}-dayparts`,
        save: (next) => {
          ch.dayparts = next.map(({ settings, ...rest }) => { void settings; return rest; });
          commitOwnerFields(ch, ['dayparts'], { label: `CH ${ch.number} dayparts` });
          draw();
        },
      }));
    }
    const now = daypartAt(rows, viewNow());
    rows.forEach((row) => {
      wrap.appendChild(settingsEditor({
        row, values: (ch.daypartSettings && ch.daypartSettings[row.id]) || {}, idPrefix: `channel-${ch.number}-dp`, onNow: !!now && now.id === row.id, redraw: draw,
        inherited: (entry) => `This channel’s setting (${displayValue(entry, settingFor(entry, { ch, config: S.config }))})`,
        set: (id, value) => {
          const all = { ...(ch.daypartSettings || {}) };
          const mine = { ...(all[row.id] || {}) };
          if (value === undefined) delete mine[id]; else mine[id] = value;
          if (Object.keys(mine).length) all[row.id] = mine; else delete all[row.id];
          if (Object.keys(all).length) ch.daypartSettings = all; else delete ch.daypartSettings;
          commitOwnerFields(ch, ['daypartSettings'], { label: `CH ${ch.number} daypart settings` });
          draw();
        },
      }));
    });
  };
  draw();
  return wrap;
}

document.querySelector('.setup-subtab-btn[data-subtab="guidegrid"]')?.addEventListener('click', () => renderDaypartsCard());
document.querySelector('.setup-tab-btn[data-tab="guidetm"]')?.addEventListener('click', () => renderDaypartsCard());
