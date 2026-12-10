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
//   - buildAdAirsExtras: the Which ads card's list of this channel's ads, each with how often it
//     airs here (core/ad-weights.js, docs/design/19 §14.1).
import { S } from '../core/state.js';
import { AIRS_LEVELS, airsLabel, entryAirs } from '../core/ad-weights.js';
import { cardsIn, overrideValue, settingById } from '../core/settings-registry.js';
import { SettingRow } from '../ui/field.js';
import { OverrideRow } from './override-row.js';
import { commitOwnerFields, safeApi } from './util.js';
import { basenameNoExt } from '../core/util.js';

const ONLY_CHANGED_KEY = 'reruntv.breaksOnlyChanged';

/**
 * Whether "Show only what this channel changes" is on (per device). On until turned off
 * (docs/design/22 §9): a channel's break pages start with only what it changes.
 * @returns {boolean} True when on.
 */
export function onlyChanged() {
  try { return localStorage.getItem(ONLY_CHANGED_KEY) !== '0'; } catch (e) { return true; }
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
 * @param {boolean} [opts.keepExtras=false] Draw the extras even while filtering (the owner set some of them).
 * @param {Function} [opts.onChange] Called after each saved change.
 * @returns {number} How many rows were drawn.
 */
export function buildCardRows(host, owner, home, { level = 'channel', channel = null, extras = {}, skipCards = [], filter = false, keepExtras = false, onChange } = {}) {
  let drawn = 0;
  const withExtras = !filter || keepExtras;
  cardsIn(home).forEach((card) => {
    if (skipCards.includes(card.id)) return;
    const entries = card.settings.map(settingById).filter((e) => e && e.override && e.override[level]);
    const shown = filter ? entries.filter((e) => overrideValue(e, owner, level) !== undefined) : entries;
    if (!shown.length && !(extras[card.id] && withExtras)) return;
    const heading = document.createElement('div');
    heading.className = 'channel-option-group-title';
    heading.dataset.card = card.id;
    heading.textContent = card.label.toUpperCase();
    host.appendChild(heading);
    const rows = document.createElement('div');
    rows.className = 'setting-rows';
    shown.forEach((entry) => rows.appendChild(OverrideRow(entry, owner, { level, channel, onChange })));
    host.appendChild(rows);
    if (extras[card.id] && withExtras) extras[card.id](rows);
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

/**
 * The Which ads card's list of ads for a channel or block, each with how often it airs there:
 * "As the pool says" (the ad's own level, shown), or Handpicked, Often, Normal, Rarely or Never
 * here. Writes `owner.adWeights[entry.id]`.
 * @param {object} owner The channel or block config.
 * @param {object} [opts] Options.
 * @param {string} [opts.level='channel'] 'channel' or 'block'.
 * @param {?object} [opts.channel] For a block: its channel (which ads are its).
 * @param {Function} [opts.onChange] Called after each saved change.
 * @returns {Function} An `extras` function for buildCardRows.
 */
export function buildAdAirsExtras(owner, { level = 'channel', channel = null, onChange } = {}) {
  return (rows) => {
    const ch = level === 'block' ? channel : owner;
    const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
    const ads = pool.filter((e) => e && e.type === 'commercial' && e.id != null
      && (e.channelAffinity === 'any' || (ch && e.channelAffinity === ch.number)));
    const who = level === 'block' ? 'block' : 'channel';
    const own = (owner.adWeights && typeof owner.adWeights === 'object') ? owner.adWeights : {};
    const set = Object.keys(own).filter((id) => ads.some((e) => String(e.id) === id)).length;
    const details = document.createElement('details');
    details.className = 'ad-airs-list';
    details.id = `${who}-ad-airs-${level === 'block' ? owner.id : owner.number}`;
    const summary = document.createElement('summary');
    summary.textContent = `EACH AD ON THIS ${who.toUpperCase()} (${ads.length}${set ? `, ${set} SET HERE` : ''})`;
    details.appendChild(summary);
    const search = Object.assign(document.createElement('input'), { type: 'search', placeholder: 'Find an ad…', className: 'ad-airs-search' });
    search.setAttribute('aria-label', 'Find an ad');
    details.appendChild(search);
    const list = document.createElement('div');
    list.className = 'setting-rows ad-airs-rows';
    details.appendChild(list);
    const nameOf = (e) => e.label || e.name || (e.file && e.file.path ? basenameNoExt(e.file.path) : String(e.id));
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      list.replaceChildren(...ads.filter((e) => !q || nameOf(e).toLowerCase().includes(q)).slice(0, 200).map((e) => {
        const select = document.createElement('select');
        select.id = `${details.id}-${e.id}`;
        const poolLevel = entryAirs(e);
        select.appendChild(new Option(`As the pool says (${poolLevel.airs === 'custom' ? `×${poolLevel.weight}` : airsLabel(poolLevel.airs).toLowerCase()})`, ''));
        AIRS_LEVELS.filter(([id]) => id !== 'custom').forEach(([id, label]) => select.appendChild(new Option(label, id)));
        const mine = own[e.id];
        select.value = typeof mine === 'string' ? mine : '';
        select.addEventListener('change', () => {
          if (!owner.adWeights || typeof owner.adWeights !== 'object') owner.adWeights = {};
          if (select.value) owner.adWeights[e.id] = select.value; else delete owner.adWeights[e.id];
          if (!Object.keys(owner.adWeights).length) delete owner.adWeights;
          commitOwnerFields(owner, ['adWeights']);
          if (onChange) onChange();
        });
        const row = SettingRow({ key: select.id, label: nameOf(e), control: select, help: '' });
        if (select.value) row.classList.add('is-overridden');
        return row;
      }));
    };
    search.addEventListener('input', draw);
    details.addEventListener('toggle', () => { if (details.open && !list.childElementCount) draw(); }, { once: false });
    // Full width below the card's rows: the list needs room for ad names.
    const block = document.createElement('div');
    block.className = 'ad-airs-block';
    const help = document.createElement('p');
    help.className = 'setting-row-help ad-airs-help';
    help.textContent = `How often each ad airs on this ${who}. Handpicked ads lead their break; Never here leaves an ad out of this ${who}. Each ad’s own level is set in Programming › Ad pool.`;
    block.append(details, help);
    rows.after(block);
  };
}

