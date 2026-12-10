// A channel's or block's own value for a box-wide setting (docs/design/14 §3-4):
// one row built from the settings registry entry, the same everywhere. Its
// control starts on "Box default (value)" (or "Channel setting" for a block),
// and choosing anything else stores the override under the entry's
// `override[level]` key path on the owner; going back to the default deletes it.
import { S } from '../core/state.js';
import { SettingRow } from '../ui/field.js';
import { boxValue, choicesFor, overrideValue, readPath, settingFor, writeOverride } from '../core/settings-registry.js';
import { commitOwnerFields } from './util.js';
import { normalizeHexColor } from '../core/station-ident.js';

/**
 * How a setting's value reads in an "inherited" label.
 * @param {object} entry The registry entry.
 * @param {*} value The value.
 * @returns {string} Its display text.
 */
export function displayValue(entry, value) {
  if (entry.type === 'switch') return value ? 'on' : 'off';
  if (entry.choices) {
    const hit = entry.choices.find(([v]) => String(v) === String(value));
    if (hit) return hit[1].toLowerCase();
  }
  if (value == null || value === '') return 'not set';
  const shown = typeof value === 'number' && entry.scale ? value / entry.scale : value;
  return `${shown}${entry.range && entry.range.unit ? ` ${entry.range.unit}` : ''}`;
}

/**
 * A control for one setting's value, built from its registry entry: a number field, a text field, or a
 * select (On/Off for a switch, the entry's choices otherwise) whose first option follows the level above.
 * @param {object} entry The registry entry.
 * @param {*} own The value set at this level, or undefined.
 * @param {string} inherited What the "follow" option or placeholder reads.
 * @param {string} id The control's id.
 * @returns {{control: HTMLElement, read: Function, show: Function}} The control, `read()` (its value as a
 *   box value, undefined to follow) and `show(value)` (puts a value back after a save).
 */
export function valueControl(entry, own, inherited, id) {
  let control;
  let read;
  if (entry.type === 'number') {
    control = document.createElement('input');
    control.type = 'number';
    const r = entry.range || {};
    if (r.min != null) control.min = String(r.min);
    if (r.max != null) control.max = String(r.max);
    if (r.step != null) control.step = String(r.step);
    control.placeholder = inherited;
    const scale = entry.scale || 1;
    control.value = own == null ? '' : String(own / scale);
    read = () => {
      if (control.value.trim() === '') return undefined;
      const n = Number(control.value);
      if (!Number.isFinite(n)) return undefined;
      return Math.min(r.max ?? Infinity, Math.max(r.min ?? -Infinity, n)) * scale;
    };
  } else if (entry.type === 'text') {
    // Blank follows the level above; a colour must be a hex colour or it is not saved.
    control = document.createElement('input');
    control.type = 'text';
    control.placeholder = inherited;
    control.value = own == null ? '' : String(own);
    if (entry.format === 'color') control.spellcheck = false;
    read = () => {
      const text = control.value.trim();
      if (!text) return undefined;
      if (entry.format !== 'color') return control.value;
      return normalizeHexColor(text) || undefined;
    };
  } else {
    control = document.createElement('select');
    control.appendChild(new Option(inherited, ''));
    const options = entry.type === 'switch' ? [['true', 'On'], ['false', 'Off']] : choicesFor(entry, S.config);
    options.forEach(([v, l]) => control.appendChild(new Option(l, String(v))));
    control.value = own == null ? '' : String(own);
    read = () => {
      if (control.value === '') return undefined;
      if (entry.type === 'switch') return control.value === 'true';
      const hit = choicesFor(entry, S.config).find(([v]) => String(v) === control.value);
      return hit ? hit[0] : control.value;
    };
  }
  control.id = id;
  const show = (value) => {
    if (entry.type === 'number') control.value = value === undefined ? '' : String(value / (entry.scale || 1));
    if (entry.type === 'text') control.value = value === undefined ? '' : String(value);
  };
  return { control, read, show };
}

/**
 * The unit a number setting shows after its field, or null.
 * @param {object} entry The registry entry.
 * @returns {?HTMLElement} The unit's span.
 */
export function unitFor(entry) {
  return entry.type === 'number' && entry.range && entry.range.unit ? Object.assign(document.createElement('span'), { className: 'setting-row-unit', textContent: entry.range.unit }) : null;
}

/**
 * One override row for `owner` (a channel or a block).
 * @param {object} entry The registry entry (it must have `override[level]`).
 * @param {object} owner The channel or block config object.
 * @param {object} [opts] Options.
 * @param {string} [opts.level='channel'] 'channel' or 'block'.
 * @param {object} [opts.channel] For a block: its channel, so "Channel setting" can show the channel's value.
 * @param {Function} [opts.onChange] Called after each saved change.
 * @returns {HTMLElement} The SettingRow.
 */
export function OverrideRow(entry, owner, { level = 'channel', channel = null, onChange } = {}) {
  const key = entry.override[level];
  // A setting with no box-wide value (a channel's END CREDITS) falls back to its own default.
  const inherited = level === 'block'
    ? `Channel setting (${displayValue(entry, settingFor(entry, { ch: channel, config: S.config }))})`
    : `${entry.path ? 'Box default' : 'Default'} (${displayValue(entry, boxValue(entry, S.config))})`;
  const own = overrideValue(entry, owner, level);
  const id = `${level}-${entry.id}-${level === 'block' ? owner.id : owner.number}`;
  const { control, read, show } = valueControl(entry, own, inherited, id);
  // One look everywhere (docs/design/22 §10): following the level above reads "Box default (…)" in
  // the dim colour; a value of its own gets RESET beside it, which follows the level above again.
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'btn btn-small override-reset';
  reset.textContent = 'RESET';
  reset.title = level === 'block' ? 'Follow the channel’s setting again' : 'Follow the box’s setting again';
  reset.setAttribute('aria-label', `Reset ${entry.label}`);
  let row = null;
  const sync = () => {
    const hasOwn = readPath(owner, key) != null;
    row.classList.toggle('is-overridden', hasOwn);
    row.classList.toggle('is-following', !hasOwn);
    reset.hidden = !hasOwn;
  };
  const save = (value) => {
    writeOverride(entry, owner, level, value);
    show(value);
    commitOwnerFields(owner, [key[0]]);
    sync();
    if (onChange) onChange(value);
  };
  control.addEventListener('change', () => save(read()));
  reset.addEventListener('click', () => {
    if (control.tagName === 'SELECT') control.value = '';
    save(undefined);
    control.focus();
  });
  const unit = unitFor(entry);
  row = SettingRow({ key: id, label: entry.label, control: [control, ...(unit ? [unit] : []), reset], help: entry.help || '', synonyms: entry.synonyms || '' });
  row.dataset.override = entry.id;
  sync();
  return row;
}
