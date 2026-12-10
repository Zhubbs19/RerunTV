// Programming › Fit & formats (docs/design/20 C3, core/formats.js): every format grouped by type, each drawn as a
// bar of acts and breaks. A built-in can be copied; a copy (config.formats) can be edited and removed.
// Which format a box, channel or block uses is picked under Fit to Time Slots › Format.
import { S, commitItemEdit, dispatch } from '../core/state.js';
import { CREDITS_TREATMENTS, FORMAT_CUTS, allFormats, copyFormat, formatBar, formatTypeLabel } from '../core/formats.js';
import { cloneJson } from '../core/commands.js';
import { randomId } from '../core/util.js';
import { SettingRow } from '../ui/field.js';
import { renderProgramFitPanel } from './program-fit.js';
import { CUT_STEP_LABELS, normalizeCutOrder } from '../core/content-marks.js';
import { FIT_DEFAULTS } from '../core/fit.js';

let openId = null; // the user's format whose editor is open

/**
 * The bar of a format's acts and breaks, each part as wide as its minutes.
 * @param {object} format The format.
 * @returns {HTMLElement} The bar.
 */
function barFor(format) {
  const bar = document.createElement('div');
  bar.className = 'format-bar';
  const parts = formatBar(format);
  const total = parts.reduce((a, p) => a + p.minutes, 0) || 1;
  parts.forEach((p) => {
    const cell = document.createElement('div');
    cell.className = `format-bar-part is-${p.kind}`;
    cell.style.flexGrow = String(p.minutes / total);
    cell.title = `${p.label}: ${p.minutes.toFixed(1)} min`;
    cell.textContent = p.kind === 'program' ? p.label : '';
    bar.appendChild(cell);
  });
  return bar;
}

/**
 * Where a format is in use: the box, channels and blocks that picked it.
 * @param {string} id The format id.
 * @returns {string} e.g. "Box, CH 4, CH 7 (Late night)", or ''.
 */
function usedBy(id) {
  const where = [];
  if (S.config.programFit && S.config.programFit.format === id) where.push('Box');
  (S.config.channels || []).forEach((ch) => {
    if (ch.programFit && ch.programFit.format === id) where.push(`CH ${ch.number}`);
    (ch.blocks || []).forEach((b) => { if (b.programFit && b.programFit.format === id) where.push(`CH ${ch.number} (${b.name || 'a block'})`); });
  });
  return where.join(', ');
}

/**
 * A one-line summary of a format: program length, breaks, credits, kids' rules.
 * @param {object} f The format.
 * @returns {string} The summary.
 */
function summaryOf(f) {
  const credits = CREDITS_TREATMENTS.find(([id]) => id === f.credits);
  const parts = [`${f.slotMinutes} min slot`, `${f.programMinutes} min program`, `${Math.max(0, f.slotMinutes - f.programMinutes)} min breaks`];
  if (f.coldOpenMinutes) parts.push(`${f.coldOpenMinutes} min cold open`);
  if (credits) parts.push(`credits: ${credits[1].toLowerCase()}`);
  if (f.kidsBumpers) parts.push('bumpers both sides');
  if (f.adLimitMinutesPerHour) parts.push(`ads at most ${f.adLimitMinutesPerHour} min an hour`);
  FORMAT_CUTS.forEach(([key, , , phrases]) => { if (phrases[f[key]]) parts.push(phrases[f[key]]); });
  if (normalizeCutOrder(f.cutOrder)) parts.push(`makes time by: ${f.cutOrder.split(',').map((x) => CUT_STEP_LABELS[x].toLowerCase()).join(', ')}`);
  return parts.join(' · ');
}

/**
 * The editor for one of the user's formats: every field, saved as one undoable edit each.
 * @param {object} f The format (a live config.formats entry).
 * @returns {HTMLElement} The editor.
 */
function editorFor(f) {
  const wrap = document.createElement('div');
  wrap.className = 'setting-rows format-editor';
  const save = (mutate, label) => {
    const before = cloneJson(f);
    mutate();
    commitItemEdit('formats', [f, before], { label: label || `Edit format ${f.label}` });
    redrawAll();
  };
  const row = (key, label, control, help = '') => wrap.appendChild(SettingRow({ key: `format-${f.id}-${key}`, label, control, help }));
  const text = (key, label, value, onSet) => {
    const el = Object.assign(document.createElement('input'), { type: 'text', value: value == null ? '' : String(value), id: `format-${f.id}-${key}` });
    el.addEventListener('change', () => save(() => onSet(el.value)));
    row(key, label, el);
  };
  const num = (key, label, min, max, step, help) => {
    const el = Object.assign(document.createElement('input'), { type: 'number', min: String(min), max: String(max), step: String(step), value: String(f[key] ?? 0), id: `format-${f.id}-${key}` });
    el.addEventListener('change', () => save(() => { const n = Number(el.value); f[key] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min; }));
    row(key, label, el, help);
  };
  const choice = (key, label, options, help) => {
    const el = document.createElement('select');
    el.id = `format-${f.id}-${key}`;
    options.forEach(([v, l]) => el.appendChild(new Option(l, String(v))));
    el.value = String(f[key]);
    el.addEventListener('change', () => save(() => {
      const hit = options.find(([v]) => String(v) === el.value);
      f[key] = hit ? hit[0] : el.value;
    }));
    row(key, label, el, help);
  };
  text('label', 'Name', f.label, (v) => { f.label = v.trim() || f.label; });
  choice('slotMinutes', 'Slot', [[30, '30 minutes'], [60, '1 hour'], [90, '90 minutes'], [120, '2 hours'], [150, '2½ hours'], [180, '3 hours']]);
  choice('gridMinutes', 'Programs line up on', [[30, 'The half hour'], [60, 'The hour']]);
  num('programMinutes', 'Program length', 5, 175, 0.5, 'Minutes of program in the slot; the rest is breaks.');
  num('coldOpenMinutes', 'Cold open', 0, 15, 0.5, 'The first break waits this long into the program.');
  text('breakShares', 'Break lengths', (f.breakShares || []).join(', '), (v) => {
    const list = v.split(/[,\s]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    f.breakShares = list.length ? list.slice(0, 12) : null;
  });
  choice('stationIdBreak', 'Station ID', [['last', 'In the break after the program'], ['none', 'Not part of the format']]);
  choice('credits', 'End credits', CREDITS_TREATMENTS.map(([id, label]) => [id, label]));
  num('maxTrimMinutes', 'Trim a longer episode by at most', 0, 30, 0.5, 'Minutes taken back from the credits and a slightly faster program.');
  num('maxSpeedupPct', 'Play a program faster by at most', 0, 10, 0.5, 'Percent.');
  num('minBreakMinutesPerHalfHour', 'Keep at least this much break time', 0, 15, 0.5, 'Minutes per half hour.');
  choice('kidsBumpers', 'Bumpers around every break', [[false, 'As the channel says'], [true, 'Always (kids’ rule)']]);
  num('adLimitMinutesPerHour', 'Ads at most', 0, 30, 0.5, 'Minutes an hour (the kids’ limit); 0 is no limit. The rest of a break airs the network’s own promos.');
  // What it cuts from an episode whose parts were found (LIBRARY › REVIEW); unset follows the channel.
  FORMAT_CUTS.forEach(([key, label, options]) => {
    const el = document.createElement('select');
    el.id = `format-${f.id}-${key}`;
    [['', 'As the channel says'], ...options].forEach(([v, l]) => el.appendChild(new Option(l, v)));
    el.value = f[key] || '';
    el.addEventListener('change', () => save(() => {
      if (el.value) f[key] = el.value; else delete f[key];
      if (key === 'cutTitles' && el.value === 'shorten' && f.titlesKeepSeconds == null) f.titlesKeepSeconds = 10;
    }));
    row(key, label, el, key === 'cutRecap' ? 'Cut parts are taken out when a program needs the time, or every time, as PROGRAMMING › FIT & FORMATS › Cut parts of a program says.' : '');
  });
  if (f.cutTitles === 'shorten') num('titlesKeepSeconds', 'Keep of a shortened title sequence', 0, 120, 1, 'Seconds of the theme before it cuts to the program.');
  // The order this format makes time in: its own, arranged with ▲ ▼, or the channel's.
  const order = normalizeCutOrder(f.cutOrder);
  const orderPick = document.createElement('select');
  orderPick.id = `format-${f.id}-cutOrder`;
  [['', 'As the channel says'], ['own', 'This format’s own order']].forEach(([v, l]) => orderPick.appendChild(new Option(l, v)));
  orderPick.value = order ? 'own' : '';
  orderPick.addEventListener('change', () => save(() => {
    if (orderPick.value === 'own') f.cutOrder = FIT_DEFAULTS.cutOrder; else delete f.cutOrder;
  }));
  row('cutOrder', 'Make time by', orderPick, 'When a program runs over, what goes first. Speed plays the program slightly fast.');
  if (order) {
    const list = document.createElement('ol');
    list.className = 'format-cut-order';
    const steps = order.split(',');
    steps.forEach((step, i) => {
      const move = (by) => save(() => {
        const next = steps.slice();
        [next[i], next[i + by]] = [next[i + by], next[i]];
        f.cutOrder = next.join(',');
      }, `Reorder cuts in format ${f.label}`);
      const up = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: '▲', disabled: i === 0, title: `Move ${CUT_STEP_LABELS[step]} earlier` });
      const down = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: '▼', disabled: i === steps.length - 1, title: `Move ${CUT_STEP_LABELS[step]} later` });
      up.setAttribute('aria-label', up.title);
      down.setAttribute('aria-label', down.title);
      up.addEventListener('click', () => move(-1));
      down.addEventListener('click', () => move(1));
      const item = document.createElement('li');
      item.setAttribute('data-nav-zone', 'format-cut-order');
      item.append(Object.assign(document.createElement('span'), { textContent: CUT_STEP_LABELS[step] }), up, down);
      list.appendChild(item);
    });
    wrap.appendChild(list);
  }
  const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'btn remove-btn', textContent: 'REMOVE THIS FORMAT' });
  remove.addEventListener('click', () => {
    dispatch({ type: 'item.remove', collection: 'formats', id: f.id }, { label: `Remove format ${f.label}` });
    openId = null;
    redrawAll();
  });
  wrap.appendChild(remove);
  return wrap;
}

/**
 * One format's row: name, summary, bar, where it's used, and COPY (or EDIT for the user's own).
 * @param {object} f The format.
 * @returns {HTMLElement} The row.
 */
function rowFor(f) {
  const item = document.createElement('div');
  item.className = 'format-item';
  item.dataset.formatId = f.id;
  const head = document.createElement('div');
  head.className = 'format-item-head';
  const name = document.createElement('strong');
  name.textContent = f.label;
  const meta = document.createElement('span');
  meta.className = 'format-item-meta';
  const used = usedBy(f.id);
  meta.textContent = summaryOf(f) + (used ? ` · used by ${used}` : '');
  const actions = document.createElement('span');
  actions.className = 'format-item-actions';
  const copy = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'COPY' });
  copy.dataset.formatCopy = f.id;
  copy.addEventListener('click', () => {
    const id = randomId('fmt');
    dispatch({ type: 'item.insert', collection: 'formats', item: copyFormat(f, id) }, { label: `Copy format ${f.label}` });
    openId = id;
    redrawAll();
  });
  actions.appendChild(copy);
  if (!f.builtIn) {
    const edit = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: openId === f.id ? 'DONE' : 'EDIT' });
    edit.addEventListener('click', () => { openId = openId === f.id ? null : f.id; renderFormatsPanel(); });
    actions.appendChild(edit);
  }
  head.append(name, actions);
  item.append(head, meta, barFor(f));
  if (!f.builtIn && openId === f.id) {
    const live = (S.config.formats || []).find((x) => x.id === f.id);
    if (live) item.appendChild(editorFor(live));
  }
  return item;
}

/**
 * Redraws this page and the Fit to Time Slots page, whose Format row lists the user's formats.
 */
function redrawAll() {
  renderFormatsPanel();
  renderProgramFitPanel();
}

/**
 * Draws the FORMATS page: the user's own formats first, then the built-ins by type.
 */
export function renderFormatsPanel() {
  const root = document.getElementById('formats-root');
  if (!root) return;
  const formats = allFormats(S.config);
  const own = formats.filter((f) => !f.builtIn);
  const groups = new Map();
  formats.filter((f) => f.builtIn).forEach((f) => {
    const label = formatTypeLabel(f.type);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(f);
  });
  const sections = [];
  const section = (title, list) => {
    const heading = document.createElement('div');
    heading.className = 'channel-option-group-title';
    heading.textContent = title.toUpperCase();
    const body = document.createElement('div');
    body.className = 'format-list';
    body.append(...list.map(rowFor));
    sections.push(heading, body);
  };
  if (own.length) section('Your formats', own);
  groups.forEach((list, title) => section(title, list));
  root.replaceChildren(...sections);
}
