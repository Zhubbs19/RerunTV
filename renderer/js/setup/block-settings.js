// A schedule block's SETTINGS panel (docs/design/18 §3.6): everything a block
// can set for itself while it airs, under the same four pages as a channel's
// BREAKS tab (Ad breaks, Station breaks, End credits, Fit to time slots) and
// the same cards, each row starting on "Channel setting". The block's own ad
// policy (block.commercials: its timing mode, set points and pod size) is the
// last card of Ad breaks. One button clears everything the block sets.
import { SETTINGS, overrideValue } from '../core/settings-registry.js';
import { buildAdAirsExtras, buildCardRows, onlyChanged, onlyChangedFilter } from './break-cards.js';
import { buildCommercialsPanel } from './ad-panels.js';
import { buildStationIdBlockPanel } from './station-ident.js';
import { commitOwnerFields } from './util.js';
import { confirmDialog } from './dialogs.js';
import { applyHolidayTakeover } from '../core/station-ident.js';

// The block's pages: id, label, the Breaks page their cards come from.
export const BLOCK_PAGES = [
  ['ads', 'Ad breaks', 'programming/presets'],
  ['stationid', 'Station breaks', 'programming/stationbreaks'],
  ['credits', 'End credits', 'programming/credits'],
  ['fit', 'Fit to time slots', 'programming/fit'],
  ['order', 'Order', 'channels/'],
];

/**
 * The registry settings a block sets on one page (or on all four).
 * @param {object} block The block config.
 * @param {?string} [home] One page's home, or null for all of the block's pages.
 * @returns {Array<object>} The entries the block overrides.
 */
export function blockOverrides(block, home = null) {
  const homes = home ? [home] : BLOCK_PAGES.map(([, , h]) => h);
  return SETTINGS.filter((e) => homes.includes(e.home) && e.override && e.override.block && overrideValue(e, block, 'block') !== undefined);
}

/**
 * How many things a block sets for itself: its overrides, plus its own ad policy.
 * @param {object} block The block config.
 * @param {?string} [home] One page's home, or null for all.
 * @returns {number} The count.
 */
export function blockSettingsCount(block, home = null) {
  const adPolicy = block.commercials && (!home || home === 'programming/presets') ? 1 : 0;
  return blockOverrides(block, home).length + adPolicy;
}

const lastPage = new Map(); // block id -> page id, for this session

/**
 * Builds a block's SETTINGS panel.
 * @param {object} block The block config.
 * @param {HTMLElement} panelEl The panel to fill.
 * @param {object} ch The block's channel.
 * @param {Function} [onChange] Called after each saved change (the button's count follows it).
 * @param {Function} [commitAds] Saves block.commercials after an ad-policy edit (schedule.js commitBlockFields).
 */
export function buildBlockSettingsPanel(block, panelEl, ch, onChange, commitAds) {
  const changed = () => { if (onChange) onChange(); };
  const draw = () => {
    panelEl.replaceChildren();
    const page = lastPage.get(block.id) || 'ads';
    const filter = onlyChanged();

    const tabs = document.createElement('div');
    tabs.className = 'edit-tab-bar block-settings-tabs';
    tabs.setAttribute('role', 'tablist');
    BLOCK_PAGES.forEach(([id, label, home]) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = `btn edit-tab-btn${id === page ? ' active' : ''}`;
      tab.id = `block-${block.id}-settings-tab-${id}`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(id === page));
      const count = blockSettingsCount(block, home);
      tab.textContent = count ? `${label.toUpperCase()} · ${count}` : label.toUpperCase();
      tab.addEventListener('click', () => { lastPage.set(block.id, id); draw(); });
      tabs.appendChild(tab);
    });
    panelEl.appendChild(tabs);
    // A date-range block can become a holiday takeover (docs/design/19 §3) in one undoable step.
    if (block.trigger && block.trigger.type === 'dateRange') {
      const takeover = Object.assign(document.createElement('button'), {
        type: 'button', className: 'btn block-takeover-btn', id: `block-${block.id}-takeover`,
        textContent: block.takeover ? 'HOLIDAY TAKEOVER ✓ (SET IT AGAIN)' : 'MAKE IT A HOLIDAY TAKEOVER',
        title: 'Takes over the channel’s grid on its days, with in-season ads first, the Holiday station ID look, marathon bumpers, a promo in every break and the block starting from its first show. Change any of it afterwards.',
      });
      takeover.addEventListener('click', () => {
        const fields = applyHolidayTakeover(block);
        commitOwnerFields(block, fields, { label: `${block.name || 'Block'}: holiday takeover` });
        changed();
        draw();
      });
      panelEl.appendChild(takeover);
    }
    panelEl.appendChild(onlyChangedFilter('block', draw));

    const clear = Object.assign(document.createElement('button'), { type: 'button', className: 'btn remove-btn', textContent: 'USE THE CHANNEL’S SETTINGS' });
    const body = document.createElement('div');
    body.className = 'block-settings-body';
    body.id = `block-${block.id}-settings-${page}`;
    body.setAttribute('role', 'tabpanel');
    body.setAttribute('aria-labelledby', `block-${block.id}-settings-tab-${page}`);
    panelEl.appendChild(body);
    // A row edit only refreshes the counts, so focus stays on the control; clearing or a look redraws.
    const after = () => {
      changed();
      BLOCK_PAGES.forEach(([id, label, home]) => {
        const tab = document.getElementById(`block-${block.id}-settings-tab-${id}`);
        const count = blockSettingsCount(block, home);
        if (tab) tab.textContent = count ? `${label.toUpperCase()} · ${count}` : label.toUpperCase();
      });
      clear.disabled = blockSettingsCount(block) === 0;
    };
    if (page === 'stationid') {
      buildStationIdBlockPanel(block, body, ch, after, { filter });
    } else {
      const home = BLOCK_PAGES.find(([id]) => id === page)[2];
      const drawn = buildCardRows(body, block, home, {
        level: 'block', channel: ch, filter, onChange: after,
        extras: page === 'ads' ? { 'which-ads': buildAdAirsExtras(block, { level: 'block', channel: ch, onChange: after }) } : {},
      });
      if (page === 'ads') {
        // The block's own ad policy, the last card of Ad breaks.
        const heading = document.createElement('div');
        heading.className = 'channel-option-group-title';
        heading.dataset.card = 'block-ads';
        heading.textContent = 'AD OVERRIDE FOR THIS BLOCK';
        const ads = document.createElement('div');
        ads.className = 'block-ad-override';
        if (!filter || block.commercials) {
          body.append(heading, ads);
          buildCommercialsPanel(block, ads, {
            allowInherit: true, channel: ch,
            onChange: () => { if (commitAds) commitAds(); after(); },
          });
        }
      } else if (filter && !drawn) {
        const none = document.createElement('div');
        none.className = 'titles-empty';
        none.textContent = 'THIS BLOCK CHANGES NOTHING HERE.';
        body.appendChild(none);
      }
    }

    clear.id = `block-${block.id}-settings-clear`;
    clear.disabled = blockSettingsCount(block) === 0;
    clear.addEventListener('click', async () => {
      const entries = blockOverrides(block);
      const names = [...entries.map((e) => e.label), ...(block.commercials ? ['its own ad schedule'] : [])];
      if (!names.length) return;
      const list = names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${names.length - 6} more` : names.join(', ');
      if (!(await confirmDialog(`Clear everything this block sets for itself (${list})? It will follow the channel. You can undo this.`))) return;
      const fields = new Set();
      entries.forEach((e) => {
        const key = e.override.block;
        let node = block;
        for (let i = 0; i < key.length - 1 && node; i += 1) node = node[key[i]];
        if (node) delete node[key[key.length - 1]];
        fields.add(key[0]);
      });
      // Drop containers left empty (stationIdAuto, programFit, creditsSpeedup, ...).
      fields.forEach((f) => { if (block[f] && typeof block[f] === 'object' && !Object.keys(block[f]).length) delete block[f]; });
      if (block.commercials) { block.commercials = null; fields.add('commercials'); }
      commitOwnerFields(block, [...fields]);
      changed();
      draw();
    });
    panelEl.appendChild(clear);
  };
  draw();
}
