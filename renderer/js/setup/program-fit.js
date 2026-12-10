// Fit to time slots settings (core/fit.js).
//   - renderProgramFitPanel: the box-wide defaults, PROGRAMMING › FIT & FORMATS
//     (S.config.programFit, settings.set), in the page's three cards, and the
//     fitted-credits rows on PROGRAMMING › END CREDITS. Built from FIT_FIELDS (the
//     registry's `fit: true` entries).
//   - buildProgramFitChannelPanel: a channel's own PROGRAMMING › FIT & FORMATS
//     (ch.programFit), the same cards as OverrideRows (break-cards.js), with a
//     preview of the next programs.
import { S, dispatch, viewNow } from '../core/state.js';
import { FIT_DEFAULTS, fitConfigFor } from '../core/fit.js';
import { getChannelSchedule } from '../core/schedule.js';
import { SettingRow, syncSettingDependencies } from '../ui/field.js';
import { formatClock, getDisplayTitle } from '../core/util.js';
import { SETTINGS, choicesFor } from '../core/settings-registry.js';
import { buildCardRows } from './break-cards.js';

// The fields come from the settings registry (core/settings-registry.js, the
// `fit: true` entries), in the shape this file has always used.
const FIT_FIELDS = SETTINGS.filter((entry) => entry.fit).map((entry) => ({
  key: entry.path[1],
  label: entry.label,
  type: entry.type === 'switch' ? 'checkbox' : entry.type === 'choice' ? 'select' : entry.type,
  options: entry.choices,
  entry,
  ...(entry.range || {}),
  help: entry.help,
  synonyms: entry.synonyms ? entry.synonyms.replace(/^fit time slots ?/, '') : '',
  credits: entry.home === 'programming/credits',
  card: entry.card,
}));

// Where a box-wide fit row goes: its card's rows (docs/design/18 §3.1), else the first card.
const FIT_CARD_HOSTS = { 'fitted-breaks': 'program-fit-breaks-rows', cuts: 'program-fit-cuts-rows', disclaimer: 'program-fit-disclaimer-rows' };
/**
 * The rows container for a fit setting's card on the box-wide page.
 * @param {?string} card The setting's card id.
 * @param {HTMLElement} fallback The FIT TO TIME SLOTS rows (the Fitting card).
 * @returns {HTMLElement} The container.
 */
function hostForCard(card, fallback) {
  return (FIT_CARD_HOSTS[card] && document.getElementById(FIT_CARD_HOSTS[card])) || fallback;
}

/**
 * Reads a field's value from its control; a number is clamped to the field's range.
 * @param {object} field The FIT_FIELDS entry.
 * @param {HTMLInputElement|HTMLSelectElement} el The control.
 * @returns {*} The value, or undefined for a blank or invalid number.
 */
function readControl(field, el) {
  if (field.type === 'checkbox') return el.checked;
  if (field.type === 'number') {
    const n = Number(el.value);
    if (el.value.trim() === '' || !Number.isFinite(n)) return undefined;
    return Math.min(field.max, Math.max(field.min, n));
  }
  if (field.type === 'select' && field.key === 'gridMinutes') return Number(el.value);
  return el.value;
}

/**
 * Builds a field's control: a select for a choice, else an input of the field's type.
 * @param {object} field The FIT_FIELDS entry.
 * @param {string} id The control's element id.
 * @returns {HTMLElement} The control.
 */
function makeControl(field, id) {
  let el;
  if (field.type === 'select') {
    el = document.createElement('select');
    field.options.forEach(([value, label]) => el.appendChild(new Option(label, String(value))));
  } else {
    el = document.createElement('input');
    el.type = field.type === 'number' ? 'number' : field.type;
    if (field.type === 'number') Object.assign(el, { min: field.min, max: field.max, step: field.step });
  }
  el.id = id;
  return el;
}

/**
 * Puts a field's unit after its control, when it has one.
 * @param {object} field The FIT_FIELDS entry.
 * @param {HTMLElement} el The control.
 * @returns {HTMLElement|Array<HTMLElement>} The control, or the control and its unit label.
 */
function withUnit(field, el) {
  if (!field.unit) return el;
  const unit = document.createElement('span');
  unit.className = 'setting-row-unit';
  unit.textContent = field.unit;
  return [el, unit];
}

// ---------- Box-wide panel ----------
const BOX_ENABLED_ID = 'program-fit-enabled';
const boxControls = new Map();
let boxRowsBuilt = false;

/**
 * The box-wide fit settings as saved.
 * @returns {object} `S.config.programFit`, or `{}`.
 */
function boxSettings() {
  return (S.config && S.config.programFit) || {};
}

/**
 * Builds the box-wide panel's rows once: the on/off switch, then a row per field (the credits
 * fields go to the END CREDITS panel when it exists).
 * @param {HTMLElement} host The FIT TO TIME SLOTS rows container.
 * @param {?HTMLElement} creditsHost The END CREDITS rows container, or null.
 */
function buildBoxRows(host, creditsHost) {
  const enabledEl = document.createElement('input');
  enabledEl.type = 'checkbox';
  enabledEl.id = BOX_ENABLED_ID;
  enabledEl.addEventListener('change', () => {
    dispatch({ type: 'settings.set', path: ['programFit', 'enabled'], value: enabledEl.checked });
    syncSettingDependencies(host);
    Object.values(FIT_CARD_HOSTS).forEach((id) => { const el = document.getElementById(id); if (el) syncSettingDependencies(el); });
    if (creditsHost) syncSettingDependencies(creditsHost);
  });
  boxControls.set('enabled', enabledEl);
  host.appendChild(SettingRow({
    key: 'program-fit-enabled',
    label: 'Fit programs to time slots',
    control: enabledEl,
    help: 'Every program ends on the next :00 or :30. One that runs a little over is shortened (credits sped up, then played slightly fast, within the limits below); anything else is extended and the spare time becomes breaks. Channels can opt in or out under BREAKS.',
    synonyms: 'formatted for television time slot half hour hour boundary fit trim extend align schedule',
  }));
  FIT_FIELDS.forEach((field) => {
    const el = makeControl(field, `program-fit-${field.key}`);
    el.addEventListener('change', () => {
      const value = readControl(field, el);
      dispatch({ type: 'settings.set', path: ['programFit', field.key], value: value === undefined ? FIT_DEFAULTS[field.key] : value });
      if (value === undefined) el.value = FIT_DEFAULTS[field.key];
    });
    boxControls.set(field.key, el);
    (field.credits && creditsHost ? creditsHost : hostForCard(field.card, host)).appendChild(SettingRow({
      key: `program-fit-${field.key}`, label: field.label, control: withUnit(field, el), help: field.help || '',
      dependsOn: BOX_ENABLED_ID, synonyms: `fit time slots ${field.synonyms || ''}`.trim(),
    }));
  });
  boxRowsBuilt = true;
}

/**
 * Renders the box-wide FIT TO TIME SLOTS panel (and its END CREDITS rows) from the saved settings,
 * building the rows the first time.
 */
export function renderProgramFitPanel() {
  const host = document.getElementById('program-fit-rows');
  if (!host) return;
  // PROGRAMMING › END CREDITS holds the credits fields (docs/design/14 §4).
  const creditsHost = document.getElementById('program-credits-rows');
  if (!boxRowsBuilt) buildBoxRows(host, creditsHost);
  const box = boxSettings();
  boxControls.get('enabled').checked = !!box.enabled;
  FIT_FIELDS.forEach((field) => {
    const el = boxControls.get(field.key);
    // A choice that comes from config (the format list) is refilled, so a new format shows up.
    if (field.entry && field.entry.choicesFrom) {
      el.replaceChildren(...choicesFor(field.entry, S.config).map(([v, l]) => new Option(l, String(v))));
    }
    const value = box[field.key] != null ? box[field.key] : FIT_DEFAULTS[field.key];
    if (field.type === 'checkbox') el.checked = value !== false;
    else el.value = String(value);
  });
  syncSettingDependencies(host);
  Object.values(FIT_CARD_HOSTS).forEach((id) => { const el = document.getElementById(id); if (el) syncSettingDependencies(el); });
  if (creditsHost) syncSettingDependencies(creditsHost);
}

// ---------- Per-channel panel ----------

/**
 * The next few programs as they air with the channel's fit, so the effect of
 * a setting is visible before tuning in.
 * @param {object} ch The channel config.
 * @returns {HTMLElement} The preview element.
 */
function previewList(ch) {
  const wrap = document.createElement('div');
  wrap.className = 'panel-status';
  const cfg = fitConfigFor(ch);
  if (!cfg) {
    wrap.textContent = 'Programs on this channel air at their own length.';
    return wrap;
  }
  const now = viewNow();
  let entries;
  try { entries = getChannelSchedule(ch, now, now + 8 * 3600000).slice(0, 8); } catch (e) { entries = []; }
  if (!entries.length) {
    wrap.textContent = 'Nothing scheduled to preview.';
    return wrap;
  }
  const list = document.createElement('ul');
  list.className = 'program-fit-preview';
  entries.forEach((e) => {
    const plan = e.file.fit;
    const start = e.start;
    const end = start + e.file.duration * 1000;
    let note = 'plays as is';
    if (plan && plan.trimmed) note = `shortened by ${Math.round(plan.savedS)} s`;
    else if (plan && plan.breakS >= 1) note = `${Math.round(plan.breakS / 60)} min of breaks`;
    else if (plan) note = 'fits exactly';
    const li = document.createElement('li');
    li.textContent = `${formatClock(new Date(start))}–${formatClock(new Date(end))}  ${getDisplayTitle(e.file)} · ${note}`;
    list.appendChild(li);
  });
  wrap.appendChild(list);
  return wrap;
}

/**
 * Builds a channel's own PROGRAMMING › FIT & FORMATS page (ch.programFit): the Fit page's cards as
 * OverrideRows (break-cards.js), each following the box until set, and a preview of the next programs
 * that redraws after each edit.
 * @param {object} ch The channel config.
 * @param {HTMLElement} panelEl The panel element to fill.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.filter] Show only what the channel sets.
 */
export function buildProgramFitChannelPanel(ch, panelEl, opts = {}) {
  panelEl.innerHTML = '';
  const holder = document.createElement('div');
  const refresh = () => holder.replaceChildren(previewList(ch));
  buildCardRows(panelEl, ch, 'programming/fit', { filter: !!opts.filter, onChange: refresh });
  panelEl.appendChild(holder);
  refresh();
}
