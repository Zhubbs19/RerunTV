// A channel's or schedule block's own break settings, laid out in the same
// cards as the box-wide Breaks pages (docs/design/18 §3.5-3.6). Rows come from
// the settings registry by page (`home`) and card (cardsIn), so a channel page
// and a block panel match the box page card for card, and a new setting with
// an `override` shows up here on its own.
//   - buildCardRows: one page's cards as OverrideRows, with optional extras
//     per card and the "Show only what this changes" filter.
//   - onlyChangedFilter: that filter's switch (remembered per device).
//   - buildChannelBreaksPage: a channel's BREAKS tab.
//   - buildCreditsExtras: the END CREDITS rows that have no box value (the
//     squeeze layout, the up-next panel and its backdrop).
import { cardsIn, overrideValue, settingById } from '../core/settings-registry.js';
import { SettingRow } from '../ui/field.js';
import { OverrideRow } from './override-row.js';
import { commitOwnerFields, safeApi } from './util.js';
import { basenameNoExt } from '../core/util.js';

const ONLY_CHANGED_KEY = 'reruntv.breaksOnlyChanged';

/**
 * Whether "Show only what this channel changes" is on (per device).
 * @returns {boolean} True when on.
 */
export function onlyChanged() {
  try { return localStorage.getItem(ONLY_CHANGED_KEY) === '1'; } catch (e) { return false; }
}

/**
 * The "Show only what this channel (or block) changes" switch.
 * @param {string} who 'channel' or 'block', for the label.
 * @param {Function} onToggle Called after it changes, to redraw the page.
 * @returns {HTMLElement} The switch's row.
 */
export function onlyChangedFilter(who, onToggle) {
  const label = document.createElement('label');
  label.className = 'shuffle-toggle only-changed-filter';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = onlyChanged();
  box.addEventListener('change', () => {
    try { localStorage.setItem(ONLY_CHANGED_KEY, box.checked ? '1' : '0'); } catch (e) { /* private mode */ }
    onToggle();
  });
  label.append(box, document.createTextNode(` SHOW ONLY WHAT THIS ${who === 'block' ? 'BLOCK' : 'CHANNEL'} CHANGES`));
  return label;
}

/**
 * One page's cards for a channel or block: a heading per card and an OverrideRow for each setting it
 * may override there.
 * @param {HTMLElement} host Where to put them.
 * @param {object} owner The channel or block config.
 * @param {string} home The page, as 'section/page'.
 * @param {object} [opts] Options.
 * @param {string} [opts.level='channel'] 'channel' or 'block'.
 * @param {?object} [opts.channel] For a block: its channel.
 * @param {Object<string, Function>} [opts.extras] Per card id: appends rows of its own after the card's rows.
 * @param {string[]} [opts.skipCards] Card ids to leave out (drawn by the caller).
 * @param {boolean} [opts.filter] Show only rows the owner sets (a card with none is left out).
 * @param {Function} [opts.onChange] Called after each saved change.
 * @returns {number} How many rows were drawn.
 */
export function buildCardRows(host, owner, home, { level = 'channel', channel = null, extras = {}, skipCards = [], filter = false, onChange } = {}) {
  let drawn = 0;
  cardsIn(home).forEach((card) => {
    if (skipCards.includes(card.id)) return;
    const entries = card.settings.map(settingById).filter((e) => e && e.override && e.override[level]);
    const shown = filter ? entries.filter((e) => overrideValue(e, owner, level) !== undefined) : entries;
    if (!shown.length && !(extras[card.id] && !filter)) return;
    const heading = document.createElement('div');
    heading.className = 'channel-option-group-title';
    heading.dataset.card = card.id;
    heading.textContent = card.label.toUpperCase();
    host.appendChild(heading);
    const rows = document.createElement('div');
    rows.className = 'setting-rows';
    shown.forEach((entry) => rows.appendChild(OverrideRow(entry, owner, { level, channel, onChange })));
    host.appendChild(rows);
    if (extras[card.id] && !filter) extras[card.id](rows);
    drawn += shown.length;
  });
  return drawn;
}

/**
 * The END CREDITS rows with no box-wide value, for a channel: where the credits go while they run
 * fast, what fills the space (a text card or a promo video), and the card's backdrop.
 * @param {object} ch The channel config.
 * @param {Function} redraw Redraws the page after a change.
 * @returns {Function} An `extras` function for buildCardRows.
 */
export function buildCreditsExtras(ch, redraw) {
  return (rows) => {
    const cfg = () => {
      if (!ch.creditsSpeedup) ch.creditsSpeedup = {};
      return ch.creditsSpeedup;
    };
    const own = ch.creditsSpeedup || {};
    const save = () => { commitOwnerFields(ch, ['creditsSpeedup']); redraw(); };
    const select = (options, value, onPick) => {
      const el = document.createElement('select');
      options.forEach(([v, l]) => el.appendChild(new Option(l, v)));
      el.value = value;
      el.addEventListener('change', () => onPick(el.value));
      return el;
    };
    const layout = select([['', 'Box default (fit to time slots setting)'], ['side', 'Credits left, up next on the right'], ['right', 'Credits right, up next on the left'], ['corner', 'Credits in the corner, up next below'], ['banner', 'Credits full screen, up next banner']],
      own.squeezeLayout || '', (v) => { if (v) cfg().squeezeLayout = v; else delete cfg().squeezeLayout; save(); });
    layout.id = `channel-credits-layout-${ch.number}`;
    rows.appendChild(SettingRow({ key: layout.id, label: 'While credits run fast', control: layout, help: 'Where the credits go, and where the up-next card sits beside them.' }));
    const mode = select([['text', 'A text card'], ['video', 'A promo video from the pool']], own.squeezeMode === 'video' ? 'video' : 'text',
      (v) => { cfg().squeezeMode = v; save(); });
    mode.id = `channel-credits-panel-${ch.number}`;
    rows.appendChild(SettingRow({ key: mode.id, label: 'Up next panel', control: mode, help: 'A promo video falls back to the text card when the pool has none for this channel.' }));
    if (own.squeezeMode !== 'video') {
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'btn';
      pick.id = `channel-credits-backdrop-${ch.number}`;
      pick.textContent = own.squeezeBgImage ? basenameNoExt(own.squeezeBgImage) : 'CHOOSE…';
      pick.addEventListener('click', async () => {
        const path = await safeApi('Opening the file picker', () => window.api.selectImage());
        if (!path) return;
        cfg().squeezeBgImage = path;
        save();
      });
      const parts = [pick];
      if (own.squeezeBgImage) {
        const clear = Object.assign(document.createElement('button'), { type: 'button', className: 'btn remove-btn', textContent: 'CLEAR' });
        clear.addEventListener('click', () => { cfg().squeezeBgImage = null; save(); });
        parts.push(clear);
      }
      rows.appendChild(SettingRow({ key: pick.id, label: 'Up next card backdrop', control: parts, help: 'A title can set its own on CONTENT › TITLES. Blank uses a card in the channel’s colour.' }));
    }
  };
}
