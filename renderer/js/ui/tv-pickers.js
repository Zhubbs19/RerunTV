// Remote-friendly pickers for the setup screen's controls that a D-pad can't
// work in place (docs/design/15 §4): a long dropdown's list, a colour, and a
// date and time. Each is a kit ModalSurface, so every remote drives it the
// same way (◀▲▼▶ move by position, OK chooses, Back cancels) and a mouse or
// keyboard still works. They share the on-screen keyboard's look (.osk), so
// both layouts style them with no extra rules beyond the list and swatches.
// Each returns a promise of the chosen value, or null when cancelled.
import { DATE_INPUT_FIELDS, PICKER_SWATCHES, fromPickerValue, stepDateTimeValue, toPickerValue } from '../tv/setup-nav-model.js';
import { Button } from './button.js';
import { ModalSurface } from './dialog.js';
import { h } from './kit-core.js';

// The open picker, so opening another closes it first.
let current = null;

/**
 * Opens a picker surface and wires its promise.
 * @param {string} title The title and accessible name.
 * @param {(done: (value: *) => void, panel: HTMLElement) => ?HTMLElement} build Fills the panel; returns the control to focus first.
 * @returns {Promise<*>} The chosen value, or null when cancelled.
 */
function openPicker(title, build) {
  if (current) current.done(null);
  return new Promise((resolve) => {
    let settled = false;
    const surface = ModalSurface({ className: 'osk tv-pick', label: title, onCancel: () => done(null) });
    function done(value) {
      if (settled) return;
      settled = true;
      if (current && current.surface === surface) current = null;
      surface.close();
      resolve(value);
    }
    current = { surface, done };
    // Escape cancels on a desk, where a picker now opens too (docs/design/22 §10); a remote's Back
    // reaches onCancel through the TV modal routing.
    surface.el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      done(null);
    });
    const panel = h('div', { className: 'osk-panel tv-pick-panel' }, h('div', { className: 'osk-title', text: title }));
    const first = build(done, panel);
    surface.el.appendChild(panel);
    surface.open({ initialFocus: false });
    if (first) {
      first.focus();
      if (first.scrollIntoView) first.scrollIntoView({ block: 'center' });
    }
  });
}

/**
 * A long dropdown as a list: one row per choice, starting on the current one.
 * @param {object} opts Options.
 * @param {string} opts.title The title.
 * @param {Array<{value: string, label: string, disabled?: boolean}>} opts.options The choices.
 * @param {string} opts.value The current value.
 * @returns {Promise<?string>} The chosen value, or null.
 */
export function openChoicePicker({ title, options, value }) {
  return openPicker(title, (done, panel) => {
    const list = h('div', { className: 'tv-pick-list', attrs: { role: 'listbox', 'aria-label': title } });
    let first = null;
    options.forEach((option) => {
      const chosen = option.value === value;
      const btn = Button({
        label: `${chosen ? '● ' : ''}${option.label}`,
        bare: true,
        className: `osk-key tv-pick-row${chosen ? ' is-current' : ''}`,
        disabled: !!option.disabled,
        attrs: { role: 'option', 'aria-selected': chosen ? 'true' : 'false' },
        onPress: () => done(option.value),
      });
      if (chosen || (!first && !option.disabled)) first = chosen ? btn : (first || btn);
      list.appendChild(btn);
    });
    panel.appendChild(list);
    return first;
  });
}

/**
 * A colour: a grid of swatches, starting on the current colour when it is one of them.
 * @param {object} opts Options.
 * @param {string} opts.title The title.
 * @param {string} opts.value The current colour (`#rrggbb`).
 * @returns {Promise<?string>} The chosen colour, or null.
 */
export function openColorPicker({ title, value }) {
  return openPicker(title, (done, panel) => {
    const current = String(value || '').toLowerCase();
    const colours = PICKER_SWATCHES.includes(current) || !/^#[0-9a-f]{6}$/.test(current) ? PICKER_SWATCHES : [current, ...PICKER_SWATCHES];
    const grid = h('div', { className: 'tv-pick-swatches', attrs: { role: 'listbox', 'aria-label': title } });
    let first = null;
    colours.forEach((colour) => {
      const btn = Button({
        label: colour === current ? '●' : '',
        bare: true,
        className: `osk-key tv-pick-swatch${colour === current ? ' is-current' : ''}`,
        attrs: { role: 'option', 'aria-label': colour, 'aria-selected': colour === current ? 'true' : 'false', style: `--swatch: ${colour}` },
        onPress: () => done(colour),
      });
      if (colour === current || !first) first = colour === current ? btn : (first || btn);
      grid.appendChild(btn);
    });
    panel.appendChild(grid);
    return first;
  });
}

// How the preview reads for each set of rows: a date, a time, or both.
const PREVIEW_FORMATS = {
  day: { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' },
  time: { hour: 'numeric', minute: '2-digit' },
  both: { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
};

/**
 * A date and time: day, hour and minute rows that ◀▶ step, a preview, and DONE.
 * @param {object} opts Options.
 * @param {string} opts.title The title.
 * @param {string} opts.value The current `YYYY-MM-DDTHH:MM` value.
 * @param {string} [opts.min] The earliest allowed value.
 * @param {string} [opts.max] The latest allowed value.
 * @param {string[]} [opts.fields] Which rows to show: 'day', 'hour', 'minute' (all three by default).
 * @returns {Promise<?string>} The chosen value, or null.
 */
export function openDateTimePicker({ title, value, min = '', max = '', fields = ['day', 'hour', 'minute'] }) {
  const format = !fields.includes('day') ? PREVIEW_FORMATS.time : (fields.length === 1 ? PREVIEW_FORMATS.day : PREVIEW_FORMATS.both);
  return openPicker(title, (done, panel) => {
    let text = value;
    const preview = h('div', { className: 'osk-field tv-pick-preview' });
    const paint = () => {
      const d = new Date(text);
      preview.textContent = Number.isNaN(d.getTime()) ? text : d.toLocaleString(undefined, format);
    };
    paint();
    const row = (field, label) => {
      const btn = Button({
        label: `◀  ${label}  ▶`,
        bare: true,
        className: 'osk-key tv-pick-step',
        onPress: () => {},
      });
      const wrap = h('div', { className: 'osk-row tv-pick-step-row', dataset: { uiArrows: 'horizontal' } }, btn);
      btn.addEventListener('keydown', (event) => {
        const dir = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!dir) return;
        event.preventDefault();
        event.stopPropagation();
        text = stepDateTimeValue(text, field, dir, { min, max });
        paint();
      });
      return wrap;
    };
    panel.appendChild(preview);
    const rows = fields.map((field) => row(field, field.toUpperCase()));
    rows.forEach((r) => panel.appendChild(r));
    panel.appendChild(h('div', { className: 'osk-row' },
      Button({ label: 'DONE', bare: true, isDefault: true, className: 'osk-key wide', onPress: () => done(text) }),
      Button({ label: 'CANCEL', bare: true, className: 'osk-key wide', onPress: () => done(null) })));
    return rows[0].querySelector('button');
  });
}

/**
 * Opens the picker for a date, time or date-and-time box, with the rows its type needs.
 * @param {HTMLInputElement} el The box.
 * @param {object} opts Options.
 * @param {string} opts.title The picker's title.
 * @param {Date} opts.now Where a blank box starts (the time being viewed).
 * @returns {Promise<?string>} The chosen value in the box's own format, or null when cancelled.
 */
export function pickDateForInput(el, { title, now }) {
  const type = el.type;
  const bound = (v) => (v ? toPickerValue(type, v, now) : '');
  return openDateTimePicker({
    title,
    value: toPickerValue(type, el.value, now),
    // A time box's limits are times of day, which the day row can't respect; leave them out.
    min: type === 'time' ? '' : bound(el.min),
    max: type === 'time' ? '' : bound(el.max),
    fields: [...(DATE_INPUT_FIELDS[type] || DATE_INPUT_FIELDS['datetime-local'])],
  }).then((picked) => fromPickerValue(type, picked));
}
