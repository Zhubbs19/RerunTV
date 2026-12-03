// "Channels that differ" (docs/design/18 §3.4): under a Breaks page's title,
// every channel and schedule block that sets its own value for a setting on
// that page, with a jump to it. Built from the registry
// (core/settings-registry.js overridesOn), so a new override shows up here
// with no change to this file. Shown only when something differs.
import { S } from '../core/state.js';
import { formatChannelNumber } from '../core/channels.js';
import { overridesOn, settingById } from '../core/settings-registry.js';
import { renderChannelList } from './channels.js';

// Which section of a channel's BREAKS tab holds a Breaks page's settings.
export const CHANNEL_SECTION_FOR_HOME = {
  'programming/presets': 'ads',
  'programming/stationbreaks': 'stationid',
  'programming/credits': 'credits',
  'programming/fit': 'fit',
};

/**
 * Opens a channel's setup page at one of its tabs, and a section or a schedule block on it.
 * @param {number} number The channel number.
 * @param {object} [where] Where on the channel.
 * @param {string} [where.tab='breaks'] The channel page tab id (`channel-N-edit-tab-<tab>`).
 * @param {string} [where.section] An edit section on that tab (`data-edit-section`).
 * @param {string} [where.blockId] A schedule block to open (its SETTINGS panel), on the Schedule tab.
 */
export function openChannelAt(number, { tab = 'breaks', section = null, blockId = null } = {}) {
  S.setupSelectedChannel = number;
  S.setupFilterQuery = '';
  const filter = document.getElementById('channel-filter');
  if (filter) filter.value = '';
  document.querySelector('.setup-tab-btn[data-tab="channels"]')?.click();
  renderChannelList();
  requestAnimationFrame(() => {
    if (blockId) {
      document.getElementById(`channel-${number}-edit-tab-schedule`)?.click();
      requestAnimationFrame(() => {
        document.getElementById(`channel-${number}-schedule-tab-blocks`)?.click();
        requestAnimationFrame(() => {
          const card = document.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`);
          if (!card) return;
          card.scrollIntoView({ block: 'center' });
          const settings = card.querySelector('[data-block-settings]');
          if (settings && !settings.classList.contains('active')) settings.click();
          card.classList.add('block-row-flash');
          setTimeout(() => card.classList.remove('block-row-flash'), 1500);
        });
      });
      return;
    }
    document.getElementById(`channel-${number}-edit-tab-${tab}`)?.click();
    if (!section) return;
    requestAnimationFrame(() => {
      const target = document.querySelector(`[data-edit-section="${section}"]`);
      if (!target) return;
      target.scrollIntoView({ block: 'start' });
      target.classList.add('block-row-flash');
      setTimeout(() => target.classList.remove('block-row-flash'), 1500);
    });
  });
}

/**
 * The words for a row's settings: two names, else a count.
 * @param {string[]} ids The registry ids.
 * @returns {string} For example "ad variety, pod size" or "4 settings".
 */
function settingsText(ids) {
  if (ids.length > 2) return `${ids.length} settings`;
  return ids.map((id) => (settingById(id)?.label || id).toLowerCase()).join(', ');
}

/**
 * The summary line: "2 channels and 1 block set their own values here".
 * @param {Array<object>} rows The overridesOn rows.
 * @returns {string} The line.
 */
function summaryText(rows) {
  const channels = new Set(rows.filter((r) => !r.block).map((r) => r.channel)).size;
  const blocks = rows.filter((r) => r.block).length;
  const parts = [];
  if (channels) parts.push(`${channels} channel${channels === 1 ? '' : 's'}`);
  if (blocks) parts.push(`${blocks} schedule block${blocks === 1 ? '' : 's'}`);
  const verb = channels + blocks === 1 ? 'sets its' : 'set their';
  return `${parts.join(' and ')} ${verb} own values here`;
}

const open = new Set(); // homes whose list is unfolded, for this session

/**
 * Draws (or removes) the strip on a Breaks page.
 * @param {HTMLElement} page The `.setup-subtab-panel`.
 * @param {string} home The page, as 'section/page'.
 */
export function renderDiffersStrip(page, home) {
  let strip = page.querySelector(':scope > .differs-strip');
  if (!CHANNEL_SECTION_FOR_HOME[home]) {
    if (strip) strip.remove();
    return;
  }
  const rows = overridesOn(home, S.config || {});
  if (!rows.length) {
    if (strip) strip.remove();
    return;
  }
  if (!strip) {
    strip = document.createElement('section');
    strip.className = 'differs-strip';
    strip.setAttribute('aria-label', 'Channels that differ');
    const grid = page.querySelector(':scope > .settings-grid');
    page.insertBefore(strip, grid || null);
  }
  const head = document.createElement('div');
  head.className = 'differs-strip-head';
  const text = document.createElement('span');
  text.className = 'differs-strip-summary';
  text.textContent = summaryText(rows);
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'btn differs-strip-toggle';
  toggle.textContent = open.has(home) ? 'HIDE' : 'SHOW';
  toggle.setAttribute('aria-expanded', String(open.has(home)));
  head.append(text, toggle);
  const list = document.createElement('ul');
  list.className = 'differs-strip-list';
  list.hidden = !open.has(home);
  rows.forEach((r) => {
    const item = document.createElement('li');
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'differs-strip-row';
    const who = `CH ${formatChannelNumber(r.channel)} ${r.name}`.trim();
    jump.textContent = r.block ? `${who} › ${r.block.name || 'Schedule block'} (block) · ${settingsText(r.settings)}` : `${who} · ${settingsText(r.settings)}`;
    jump.dataset.channel = String(r.channel);
    if (r.block) jump.dataset.block = r.block.id;
    jump.addEventListener('click', () => openChannelAt(r.channel, r.block ? { blockId: r.block.id } : { section: CHANNEL_SECTION_FOR_HOME[home] }));
    item.appendChild(jump);
    list.appendChild(item);
  });
  toggle.addEventListener('click', () => {
    if (open.has(home)) open.delete(home); else open.add(home);
    list.hidden = !open.has(home);
    toggle.textContent = open.has(home) ? 'HIDE' : 'SHOW';
    toggle.setAttribute('aria-expanded', String(open.has(home)));
  });
  strip.replaceChildren(head, list);
}
