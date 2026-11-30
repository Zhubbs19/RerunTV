// Remote-friendly pickers for the setup screen's controls that a D-pad can't
// work in place (docs/design/15 §4): a long dropdown's list, a colour, and a
// date and time. Each is a kit ModalSurface, so every remote drives it the
// same way (◀▲▼▶ move by position, OK chooses, Back cancels) and a mouse or
// keyboard still works. They share the on-screen keyboard's look (.osk), so
// both layouts style them with no extra rules beyond the list and swatches.
// Each returns a promise of the chosen value, or null when cancelled.
import { PICKER_SWATCHES, stepDateTimeValue } from '../tv/setup-nav-model.js';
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

/**
 * A date and time: day, hour and minute rows that ◀▶ step, a preview, and DONE.
 * @param {object} opts Options.
 * @param {string} opts.title The title.
 * @param {string} opts.value The current `YYYY-MM-DDTHH:MM` value.
 * @param {string} [opts.min] The earliest allowed value.
 * @param {string} [opts.max] The latest allowed value.
 * @returns {Promise<?string>} The chosen value, or null.
 */
export function openDateTimePicker({ title, value, min = '', max = '' }) {
  return openPicker(title, (done, panel) => {
    let text = value;
    const preview = h('div', { className: 'osk-field tv-pick-preview' });
    const paint = () => {
      const d = new Date(text);
      preview.textContent = Number.isNaN(d.getTime()) ? text : d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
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
    const day = row('day', 'DAY');
    panel.appendChild(preview);
    panel.appendChild(day);
    panel.appendChild(row('hour', 'HOUR'));
    panel.appendChild(row('minute', 'MINUTE'));
    panel.appendChild(h('div', { className: 'osk-row' },
      Button({ label: 'DONE', bare: true, isDefault: true, className: 'osk-key wide', onPress: () => done(text) }),
      Button({ label: 'CANCEL', bare: true, className: 'osk-key wide', onPress: () => done(null) })));
    return day.querySelector('button');
  });
}
