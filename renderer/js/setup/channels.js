// The CHANNELS tab: the channel list itself (row rendering, reordering,
// bulk-select actions), per-channel folder scanning, the channel EDIT
// panel's tab bar (wiring together the panels built in setup-panels.js and
// setup-schedule.js), and the box-wide config export/import/done buttons.
import { IDENTITY_GROUPS, applyIdentityBundle, buildChannelPackage, buildIdentityBundle, normalizeIdentityBundle } from '../library/channel-package.js';
import { channelCallLetters } from '../guide/model.js';
import { buildProgramFitChannelPanel } from './program-fit.js';
import { buildAdAirsExtras, buildCardRows, buildCreditsExtras, onlyChanged, onlyChangedFilter } from './break-cards.js';
import { buildStationIdChannelPanel } from './station-ident.js';
import { CHANNEL_ASPECT_OPTIONS } from '../playback/power.js';
import { CARRY_DAYPARTS, affiliatesOf, carryBlock, daypartCarryHours, templateFromChannel } from '../library/channel-builder.js';
import { confirmDialog, alertDialog, promptDialog } from './dialogs.js';
import { isFavorite, setFavorite } from '../personal/state.js';
import {
  buildChannelBadge, channelColor, formatChannelNumber, freshBroadcastHours, isSubChannel, parseChannelNumber,
  subChannelsEnabled, sortedChannels,
} from '../core/channels.js';
import { channelFilterEl, channelListEl, channelListPaneEl, subChannelsEnabledEl } from '../core/dom.js';
import { CHANNEL_DISPLAY_ASPECT_OPTIONS, CHANNEL_RESOLUTION_OPTIONS } from '../display/mode.js';
import {
  buildChannelAdsPanel, buildChannelIdentityPanel,
  buildDynamicOverlaysPanel, buildFoldersPanel, buildLogoBugPanel, buildTickerLayoutPanel, buildTitlesPanel,
} from './panels.js';
import { buildUnifiedSchedulePanel } from './schedule.js';
import { buildChannelContentTags } from './ad-panels.js';
import { OverrideRow } from './override-row.js';
import { renderChannelDayparts } from './dayparts.js';
import { BREAK_HOMES, breakOverrides, channelOverrides } from '../core/settings-registry.js';
import {
  attachSliderReadout, commitOwnerFields, emptyState, remapChannelRefs, safeApi, showScanStatus, hideScanStatusAfter,
} from './util.js';
import { computeLivePosition } from '../core/schedule.js';
import { BADGE_COLORS, S, dispatch, commitConfigPatch } from '../core/state.js';
import { formatHourLabel, getDisplayTitle, randomInterstitialId, deepClone } from '../core/util.js';
import { isSlideshowFile } from '../core/slideshow.js';
import { CALL_LETTERS_MAX, abbreviateChannelName } from '../guide/model.js';
import {
  isMultiSelecting, parkBulkActionsBar, renderBulkActionsBar, renderMultiSelectDetail,
} from './channel-selection.js';
import { filteredSetupChannels, sortedForSetup, swapChannelNumbers } from './channel-list-helpers.js';
import { pluginChannelEntries, renderChannelListPane, renderPluginChannelSection } from './channel-list-pane.js';
import { buildChooseSourceControl } from './channel-sources.js';
import { openPreviewModal, openPreviewOnDialog } from './channel-preview-modal.js';
import { channelRowMenu } from './channel-row-actions.js';
import { Button } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { Select } from '../ui/controls.js';
import { Dialog } from '../ui/dialog.js';
import { Menu } from '../ui/menu.js';
import { SettingRow } from '../ui/field.js';
export { selectAllChannelsFromSearch } from './channel-selection.js';
export {
  addPluginSourceToChannel, addFolderToChannel, addVideoFilesToChannel, pickFilesForChannel, removeFileFromChannel, createChannelFromFolder, rescanAllFolders, removeFolderFromChannel,
  addPhotoSlideshowToChannel, rescanSlideshow, setSlideshowPhotoSeconds, pickSlideshowMusic, clearSlideshowMusic,
  setSlideshowMusicOptions,
} from './channel-sources.js';
export { openPreviewModal } from './channel-preview-modal.js';
// These modules only wire listeners (bulk bar, library search, DONE / ADD CHANNEL / import and
// export buttons) and export nothing channels.js uses, so they have to be imported for effect.
import './channel-bulk-actions.js';
import './channel-search.js';
import './channel-toolbar.js';

/**
 * Loads a file into a detached <video> element and confirms a frame
 * actually decodes within timeoutMs — same check used live in
 * playChannelLive, just against a hidden probe element instead of the
 * on-screen player so it can run in bulk without disturbing playback.
 * @param {string} url The file's playable URL.
 * @param {number} timeoutMs How long to wait for a decoded frame after metadata loads.
 * @returns {Promise<boolean>} True when a frame decoded in time.
 */
function probePlayback(url, timeoutMs) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      v.pause();
      v.removeAttribute('src');
      resolve(ok);
    };
    v.addEventListener('error', () => finish(false));
    v.addEventListener('loadedmetadata', () => {
      v.play().catch(() => {});
      if (typeof v.requestVideoFrameCallback !== 'function') { finish(true); return; }
      const cbId = v.requestVideoFrameCallback(() => finish(true));
      setTimeout(() => {
        try { v.cancelVideoFrameCallback(cbId); } catch (e) {}
        finish(false);
      }, timeoutMs);
    });
    setTimeout(() => finish(false), timeoutMs + 4000); // absolute fallback (e.g. slow/network drive)
    v.src = url;
  });
}

/**
 * FIX PLAYBACK: probes every file a channel can air (its own, its blocks' and its bumper reels) and transcodes the ones that fail to decode.
 * Runs one channel at a time; pressing the button again sets `S.batchFixCancel` to stop between files.
 * @param {object} ch The channel config.
 * @param {HTMLButtonElement} btn The FIX PLAYBACK button, relabelled while the run is active.
 * @returns {Promise<void>}
 */
export async function fixChannelPlayback(ch, btn) {
  if (S.batchFixRunning) return;
  S.batchFixRunning = ch;
  S.batchFixCancel = false;
  btn.textContent = 'STOP FIXING';
  showScanStatus('FIX PLAYBACK: STARTING…');

  // Default folder, every daypart block's files, and any per-channel or
  // per-block bumper reels.
  const allFiles = ch.files
    .concat(...(ch.blocks || []).map((b) => b.files || []))
    .concat((ch.commercials && ch.commercials.files) || [])
    .concat(...(ch.blocks || []).map((b) => (b.commercials && b.commercials.files) || []))
    // A photo slideshow is a folder of stills, not a video to probe or re-encode.
    .filter((f) => !isSlideshowFile(f));

  let fixedCount = 0;
  try {
    for (let i = 0; i < allFiles.length; i++) {
      if (S.batchFixCancel) break;
      const file = allFiles[i];
      showScanStatus(`CH ${ch.number}: CHECKING ${i + 1} / ${allFiles.length} (${fixedCount} FIXED SO FAR)…`);

      const url = await window.api.toFileUrl(file.path);
      const ok = await probePlayback(url, 2500);
      if (S.batchFixCancel) break;

      if (!ok) {
        showScanStatus(`CH ${ch.number}: FIXING ${i + 1} / ${allFiles.length}…`);
        const result = await window.api.transcode(file.source || 'local', file.path);
        if (!result.error) fixedCount++;
      }
    }

    showScanStatus(S.batchFixCancel
      ? `STOPPED — ${fixedCount} FIXED THIS RUN. RE-RUN TO PICK UP WHERE IT LEFT OFF.`
      : `DONE — CHECKED ${allFiles.length}, FIXED ${fixedCount}.`);
  } catch (err) {
    showScanStatus(`FIX PLAYBACK FAILED — ${String((err && err.message) || err).slice(0, 120).toUpperCase()} (${fixedCount} FIXED BEFORE THE ERROR).`);
  } finally {
    hideScanStatusAfter(5000);
    // Without this a thrown transcode/IPC error left the button stuck on STOP FIXING
    // and S.batchFixRunning set, so no channel could ever be fixed again.
    S.batchFixRunning = null;
    btn.textContent = 'FIX PLAYBACK';
  }
}

// The editor page each channel last had open, keyed by channel number.
const openChannelEditTabs = new Map();

// A channel's editor pages (docs/design/03 §3): OVERVIEW (the common options),
// CONTENT (folders above titles), SCHEDULE, LOOK (logo, overlays, ticker and
// identity on one page), BREAKS (ads and end credits) and ADVANCED (the
// remaining options). openChannelEditTabs remembers the page per channel; it
// may still hold a sub-tab id from the older two-level bar, mapped here.
const LEGACY_EDIT_TAB_PAGES = {
  folders: 'content', titles: 'content', schedule: 'schedule',
  logo: 'look', overlays: 'look', ticker: 'look', identity: 'look',
  ads: 'breaks', credits: 'breaks',
};
/**
 * Maps an older sub-tab id to the editor page that now holds it.
 * @param {string} id A page id or legacy sub-tab id.
 * @returns {string} The page id.
 */
function channelPageFor(id) {
  return LEGACY_EDIT_TAB_PAGES[id] || id;
}

/**
 * A page made of several titled sections, each built into its own body.
 * @param {Array<Array>} parts `[key, title, build]` triples; `build(ch, bodyEl)` fills each section.
 * @returns {(ch: object, pageEl: HTMLElement) => void} A page builder for the channel editor.
 */
function sectionedPage(parts) {
  return (ch, pageEl) => parts.forEach(([key, title, build]) => {
    const section = document.createElement('section');
    section.className = 'edit-section';
    section.dataset.editSection = key;
    const heading = document.createElement('h3');
    heading.className = 'edit-section-title';
    heading.textContent = title;
    const body = document.createElement('div');
    body.className = 'edit-section-body';
    section.append(heading, body);
    pageEl.appendChild(section);
    build(ch, body);
  });
}

// The channel BREAKS tab's four cards (docs/design/22 §9): which registry pages and cards each
// holds, what counts as this channel changing it, and the line it shows when it changes nothing.
const CHANNEL_BREAK_CARDS = [
  {
    id: 'ads', title: 'AD BREAKS', summary: 'Uses the box’s ad breaks',
    cards: { 'programming/presets': ['how-often', 'where', 'traffic'] },
    ownFields: (ch) => ch.adsEnabled === false,
  },
  {
    id: 'which', title: 'WHICH ADS', summary: 'Uses the box’s choice of ads',
    cards: { 'programming/presets': ['which-ads'] },
    ownFields: (ch) => !!(ch.adWeights && Object.keys(ch.adWeights).length),
  },
  {
    id: 'stationid', title: 'STATION ID & IDENTS', summary: 'Uses the box’s station breaks',
    cards: { 'programming/stationbreaks': null },
    ownFields: () => false,
  },
  {
    id: 'creditsfit', title: 'CREDITS & FIT', summary: 'Uses the box’s end credits and fitting',
    cards: { 'programming/credits': null, 'programming/fit': null },
    ownFields: (ch) => !!(ch.creditsSpeedup && ['squeezeLayout', 'squeezeMode', 'squeezeBgImage'].some((k) => ch.creditsSpeedup[k] != null)),
  },
];

/**
 * How many of a channel's own break settings sit on one of the BREAKS tab's cards.
 * @param {object} card A CHANNEL_BREAK_CARDS row.
 * @param {Array<{entry: object}>} own The channel's own break settings (breakOverrides).
 * @returns {number} The count.
 */
function ownOnBreakCard(card, own) {
  return own.filter(({ entry }) => {
    const ids = card.cards[entry.home];
    return ids !== undefined && (ids === null || ids.includes(entry.card));
  }).length;
}

/**
 * A channel's BREAKS tab (docs/design/22 §9, doc 18 §3.5): four cards, Ad breaks, Which ads,
 * Station ID & idents and Credits & fit, with links to each. "Show only what this channel
 * changes" is on to start with, so a card the channel leaves alone is one line ("Uses the box’s
 * ad breaks · Change…") until you open it.
 * @param {object} ch The channel config.
 * @param {HTMLElement} pageEl The tab's page.
 */
function buildChannelBreaksPage(ch, pageEl) {
  // Cards opened with Change… (or Show all) stay open while the page redraws.
  const opened = new Set();
  const draw = () => {
    pageEl.replaceChildren();
    const filter = onlyChanged();
    pageEl.appendChild(onlyChangedFilter('channel', draw));
    // Back to the box's break settings in one undo step (docs/design/19 §7, owner.clearSettings).
    const own = breakOverrides(ch);
    if (own.length) {
      pageEl.appendChild(h('div', { className: 'library-actions channel-breaks-reset' },
        h('span', { className: 'library-reason', text: `CH ${ch.number} sets ${own.length} break setting${own.length === 1 ? '' : 's'} of its own.` }),
        Button({
          label: 'USE THE BOX’S BREAK SETTINGS', variant: 'quiet',
          onPress: async () => {
            const names = own.map(({ entry }) => entry.label);
            if (!(await confirmDialog({ message: `CH ${ch.number} will use the box’s settings for: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` and ${names.length - 8} more` : ''}. Undo puts them back.`, confirmText: 'USE THE BOX’S' }))) return;
            dispatch({ type: 'owner.clearSettings', channel: ch.number, homes: BREAK_HOMES }, { label: `CH ${ch.number}: use the box's break settings` });
            draw();
          },
        })));
    }
    // The card links: scroll a card to just under the editor's sticky header.
    const sections = new Map();
    const index = h('nav', { className: 'channel-breaks-index', attrs: { 'aria-label': 'Cards on this page' } });
    pageEl.appendChild(index);
    const build = {
      ads: (body, f) => buildChannelAdsPanel(ch, body, { filter: f, skipCards: ['which-ads'] }),
      which: (body, f, keepExtras) => buildCardRows(body, ch, 'programming/presets', { filter: f, keepExtras, skipCards: ['how-often', 'where', 'traffic'], extras: { 'which-ads': buildAdAirsExtras(ch) } }),
      stationid: (body, f) => buildStationIdChannelPanel(ch, body, { filter: f }),
      creditsfit: (body, f, keepExtras) => {
        buildCardRows(body, ch, 'programming/credits', { filter: f, keepExtras, extras: { 'speed-up': buildCreditsExtras(ch, draw) } });
        const fit = document.createElement('div');
        body.appendChild(fit);
        buildProgramFitChannelPanel(ch, fit, { filter: f });
      },
    };
    CHANNEL_BREAK_CARDS.forEach((card) => {
      const count = ownOnBreakCard(card, own);
      // Fields with no box-wide value (ad weights, the credits layout) aren't filter rows: a card
      // holding some draws them under its filtered rows.
      const ownFields = card.ownFields(ch);
      const section = h('section', { className: 'edit-section channel-break-card', dataset: { editSection: card.id } });
      const title = h('h3', { className: 'edit-section-title', text: count ? `${card.title} · ${count} OF ITS OWN` : card.title });
      const body = h('div', { className: 'edit-section-body' });
      section.append(title, body);
      pageEl.appendChild(section);
      sections.set(card.id, section);
      const open = !filter || opened.has(card.id);
      if (!open && !count && !ownFields) {
        body.appendChild(h('div', { className: 'channel-break-summary' },
          h('span', { text: card.summary }),
          Button({ label: 'CHANGE…', variant: 'quiet', onPress: () => { opened.add(card.id); draw(); } })));
        return;
      }
      build[card.id](body, !open, ownFields);
      if (!open) {
        body.appendChild(h('div', { className: 'channel-break-summary' },
          h('span', { text: 'Only what this channel changes is shown.' }),
          Button({ label: 'SHOW ALL', variant: 'quiet', onPress: () => { opened.add(card.id); draw(); } })));
      }
    });
    CHANNEL_BREAK_CARDS.forEach((card) => {
      index.appendChild(Button({
        label: card.title, variant: 'quiet',
        onPress: () => {
          const pane = document.getElementById('setup-content');
          const head = document.querySelector('.channel-editor-head');
          const section = sections.get(card.id);
          if (!pane || !section) return;
          const under = head ? head.getBoundingClientRect().bottom : pane.getBoundingClientRect().top;
          pane.scrollBy({ top: section.getBoundingClientRect().top - under - 8 });
          section.querySelector('button, input, select')?.focus({ preventScroll: true });
        },
      }));
    });
  };
  draw();
}

/**
 * The page bar is created with each channel card, so the static
 * setup-keyboard.js initializer never sees it. Give it the same
 * roving Left/Right/Home/End behavior locally; activation still delegates
 * to each button's normal click handler, keeping mouse and keyboard paths
 * identical.
 * @param {HTMLElement} bar The tab bar element.
 * @param {string} buttonSelector Selector for the bar's buttons.
 */
function enableDynamicBarKeyboard(bar, buttonSelector) {
  bar.addEventListener('keydown', (event) => {
    const buttons = Array.from(bar.querySelectorAll(buttonSelector));
    const current = buttons.indexOf(document.activeElement);
    if (current < 0 || !buttons.length) return;
    let target = null;
    if (event.key === 'ArrowRight') target = buttons[(current + 1) % buttons.length];
    else if (event.key === 'ArrowLeft') target = buttons[(current - 1 + buttons.length) % buttons.length];
    else if (event.key === 'Home') target = buttons[0];
    else if (event.key === 'End') target = buttons[buttons.length - 1];
    if (!target) return;
    event.preventDefault();
    target.focus();
    target.click();
  });
}

/**
 * The CHANNELS page is a list + detail (docs/design/03 §4): renderChannelList
 * draws the compact lineup into #channel-list-pane and the selected channel's
 * full editor into #channel-list (the detail pane). S.setupSelectedChannel is a
 * channel number, 'plugins' for the plugin-channels section, or null.
 * Redraws the CHANNELS page: the lineup list, and the selected channel's editor, the multi-select card or the plugin-channels section.
 */
export function renderChannelList() {
  if (!channelListEl) return;
  if (subChannelsEnabledEl) subChannelsEnabledEl.checked = subChannelsEnabled();
  parkBulkActionsBar();
  channelListEl.innerHTML = '';
  if (channelListPaneEl) channelListPaneEl.innerHTML = '';

  if (!S.config || !Array.isArray(S.config.channels)) {
    if (S.config) S.config.channels = [];
  }

  // A channel removed or renumbered elsewhere must not linger in the multi-select
  // (bulk actions would then act on, or count, a channel that no longer exists).
  if (S.bulkSelectedChannels && S.bulkSelectedChannels.size) {
    const live = new Set(S.config.channels.map((c) => c.number));
    [...S.bulkSelectedChannels].forEach((n) => { if (!live.has(n)) S.bulkSelectedChannels.delete(n); });
  }

  const fullList = sortedForSetup();
  const list = filteredSetupChannels(fullList);
  const pluginEntries = pluginChannelEntries();

  if (fullList.length === 0 && !pluginEntries.length) {
    channelListEl.appendChild(emptyState('No channels yet. Drop a folder of videos here to make your first channel, or add one and choose its folder.',
      { label: '+ ADD CHANNEL', run: () => document.getElementById('add-channel-btn')?.click() }));
    renderBulkActionsBar();
    return;
  }

  if (list.length === 0 && !pluginEntries.length) {
    channelListEl.appendChild(emptyState('No channels match that filter.', {
      label: 'CLEAR FILTER',
      run: () => { S.setupFilterQuery = ''; channelFilterEl.value = ''; renderChannelList(); channelFilterEl.focus(); },
    }));
    renderBulkActionsBar();
    return;
  }

  // Keep the selection if it's still listed (filtering can hide it), else
  // select the first thing that is.
  const selectable = [...list.map((c) => c.number), ...(pluginEntries.length ? ['plugins'] : [])];
  if (!selectable.includes(S.setupSelectedChannel)) S.setupSelectedChannel = selectable.length ? selectable[0] : null;
  renderChannelListPane(list, pluginEntries);
  // sortedChannels() once per render, not per card.
  const allChannelsForCopyFrom = sortedChannels();
  // The selected channel's editor card (was one card per channel, stacked).
  const buildCard = (ch) => {
      const row = document.createElement('div');
      row.className = 'channel-row' + (ch.hidden ? ' channel-row-hidden' : '');
      row.dataset.channelNumber = String(ch.number);

      const badge = buildChannelBadge(ch);

      const rejectNumberChange = (msg) => {
        showScanStatus(msg, 2500);
        numInput.value = ch.number;
      };

      const numInput = document.createElement('input');
      numInput.type = 'number';
      numInput.min = 0;
      // Whole-number stepping unless sub-channels are actually switched on:
      // `step` drives the up/down arrows, so a box-wide 0.1 would make every
      // ordinary channel's arrows crawl in tenths for the sake of a feature
      // most lineups never use. With the option on, a channel may sit at 7.1
      // the way a digital sub-channel does — one decimal place, rounded by
      // parseChannelNumber (channels.js) so a typed 7.1 is the same Map key
      // as a config-loaded one.
      numInput.step = subChannelsEnabled() ? '0.1' : '1';
      numInput.value = ch.number;
      numInput.setAttribute('aria-label', 'Channel number');
      numInput.addEventListener('change', () => {
        const v = parseChannelNumber(numInput.value);
        // No reserved range here — a real channel always takes priority
        // over a plugin's virtual one at the same number (isVirtualChannel,
        // virtual.js), the exact same collision rule already used for every
        // other plugin channel number (51, 88, 94-99). Core has no business
        // carving out a fixed "these numbers are off-limits" range for
        // whichever plugins happen to be installed.
        if (Number.isNaN(v) || v < 0 || v === ch.number) {
          numInput.value = ch.number;
          return;
        }
        // A decimal typed straight into the box bypasses `step` entirely, so
        // the option has to be enforced here too — otherwise switching it off
        // would only hide the arrows' tenths, not the feature.
        if (isSubChannel(v) && !subChannelsEnabled()) {
          rejectNumberChange('TURN ON ALLOW SUB-CHANNELS TO USE A NUMBER LIKE 7.1');
          return;
        }
        if (S.config.channels.some((c) => c !== ch && c.number === v)) {
          rejectNumberChange(`CH ${formatChannelNumber(v)} IS ALREADY IN USE`);
          return;
        }
        const oldNum = ch.number;
        ch.number = v;
        if (openChannelEditTabs.has(oldNum)) {
          openChannelEditTabs.set(v, openChannelEditTabs.get(oldNum));
          openChannelEditTabs.delete(oldNum);
        }
        // Ads, flows, presets and PIN locks that named the old number follow it.
        remapChannelRefs(S.config, new Map([[oldNum, v]]));
        commitConfigPatch(`Renumber CH ${formatChannelNumber(oldNum)} to ${formatChannelNumber(v)}`);
        S.setupSelectedChannel = v;
        renderChannelList();
      });

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.placeholder = 'Channel name';
      nameInput.value = ch.name || '';
      nameInput.addEventListener('input', () => {
        dispatch({ type: 'channel.rename', channel: ch.number, name: nameInput.value }, { coalesce: `rename:${ch.number}` });
        callInput.placeholder = abbreviateChannelName(nameInput.value) || 'CALL';
        // The lineup row shows the name too; patch it in place rather than
        // redrawing the page, which would take focus out of this field.
        const listName = channelListPaneEl && channelListPaneEl.querySelector(`.channel-list-item[data-channel-number="${ch.number}"] .channel-list-name`);
        if (listName) listName.textContent = nameInput.value || 'UNTITLED';
      });

      // Call letters for the guide's abbreviated channel names (DISPLAY >
      // Guide > Channel names). Empty means "derive them from the name", which
      // the placeholder shows.
      const callInput = document.createElement('input');
      callInput.type = 'text';
      callInput.className = 'call-letters-input';
      callInput.maxLength = CALL_LETTERS_MAX;
      callInput.value = ch.callLetters || '';
      callInput.placeholder = abbreviateChannelName(ch.name) || 'CALL';
      callInput.title = 'Call letters for the guide when channel names are abbreviated. Leave empty to use the automatic ones.';
      callInput.setAttribute('aria-label', `CH ${ch.number} call letters`);
      callInput.addEventListener('input', () => {
        const value = callInput.value.trim().toUpperCase();
        dispatch({ type: 'channel.set', channel: ch.number, field: 'callLetters', value: value || undefined }, { coalesce: `callLetters:${ch.number}` });
      });

      const folderBtn = buildChooseSourceControl(ch);
      // An empty channel has one thing to do next: give it a source.
      if (!ch.folders.length && !ch.files.length) folderBtn.classList.add('btn-primary');
      // FIX PLAYBACK is in the ⋯ menu (docs/design/22 §9). While it runs, this button stands in
      // the header with the run's STOP FIXING; it hides again when the run ends.
      let fixBtn = null;
      let startFix = null;
      if (ch.files.length > 0) {
        fixBtn = document.createElement('button');
        fixBtn.className = 'btn fix-btn';
        fixBtn.textContent = 'STOP FIXING';
        fixBtn.hidden = S.batchFixRunning !== ch;
        fixBtn.addEventListener('click', () => { if (S.batchFixRunning === ch) S.batchFixCancel = true; });
        startFix = () => {
          if (S.batchFixRunning) return;
          fixBtn.hidden = false;
          fixChannelPlayback(ch, fixBtn).finally(() => { fixBtn.hidden = true; });
        };
      }

      const schedCount = (ch.blocks || []).length;

      // Single detail view replacing the old one-button-per-panel sprawl —
      // sub-tabs registered generically (id/label/build) so a future tab
      // (e.g. per-channel Calendar) is "push a row", not "redesign this
      // view". SCHEDULE and CALENDAR used to be two separate entries here;
      // they're now one unified tab (buildUnifiedSchedulePanel, in
      // setup-schedule.js) with an internal BLOCKS/CALENDAR view toggle.
      const lookCustomized = !!(ch.logoBugProfiles || ch.dynamicOverlays || ch.tickerLayout
        || (ch.broadcastIdentity && Object.keys(ch.broadcastIdentity).length));
      const editTabs = [
        { id: 'overview', label: 'OVERVIEW', build: (c, p) => p.appendChild(overviewOptions) },
        {
          id: 'content',
          label: ch.files.length ? `CONTENT (${ch.files.length})` : 'CONTENT',
          build: sectionedPage([
            ['folders', ch.folders.length ? `FOLDERS (${ch.folders.length})` : 'FOLDERS', buildFoldersPanel],
            // What order the shows play in and when the lineup starts over (core/play-order.js).
            ['order', 'ORDER', (c, body) => buildCardRows(body, c, 'channels/')],
            ...(ch.files.length ? [['titles', 'TITLES', buildTitlesPanel]] : []),
          ]),
        },
        { id: 'schedule', label: schedCount ? `SCHEDULE (${schedCount})` : 'SCHEDULE', build: buildUnifiedSchedulePanel },
        {
          id: 'look',
          label: lookCustomized ? 'LOOK ✓' : 'LOOK',
          build: sectionedPage([
            ['logo', 'LOGO', buildLogoBugPanel],
            ['overlays', 'OVERLAYS', buildDynamicOverlaysPanel],
            ['ticker', 'TICKER', buildTickerLayoutPanel],
            ['identity', 'IDENTITY', buildChannelIdentityPanel],
            ['cards', 'PROGRAM CARDS', (c, body) => body.appendChild(cardOptions)],
          ]),
        },
        {
          id: 'breaks',
          label: (ch.creditsSpeedup && ch.creditsSpeedup.enabled) || (ch.programFit && ch.programFit.mode) ? 'BREAKS ✓' : 'BREAKS',
          build: buildChannelBreaksPage,
        },
        { id: 'advanced', label: 'PLAYBACK', build: (c, p) => p.appendChild(advancedOptions) },
      ];
      const simpleChannelView = document.getElementById('setup-screen')?.dataset.settingsView === 'simple';
      const availableEditTabs = simpleChannelView
        ? editTabs.filter((tab) => tab.id === 'overview' || tab.id === 'content')
        : editTabs;

      const editPanel = document.createElement('div');
      editPanel.className = 'titles-panel edit-panel hidden';

      // Less-used channel tools share one menu (Hick's law): sending the
      // channel to another screen, exporting it, saving it as a template and
      // copying another channel's settings. PREVIEW itself is the card's own
      // button above, so it isn't repeated here.
      const exportChannel = async () => {
        try {
          const suggestedName = `channel-${ch.number}-${(ch.name || 'untitled').trim().replace(/\s+/g, '-').toLowerCase()}`;
          const filePath = await window.api.exportConfig(buildChannelPackage(S.config, ch), suggestedName);
          if (!filePath) return;
          showScanStatus(`EXPORTED TO ${filePath}`, 3000);
        } catch (e) {
          alertDialog(`Export failed: ${e.message}`, { variant: 'error' });
        }
      };
      const saveTemplate = async () => {
        try {
          const templateName = await promptDialog({ title: 'SAVE AS TEMPLATE', message: 'Name this reusable channel structure.', defaultValue: ch.name || `Channel ${ch.number}` });
          if (templateName == null || !templateName) return;
          const id = templateName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'channel-template';
          const filePath = await window.api.exportConfig(templateFromChannel(ch, { id, name: templateName }), `${id}.rerun-template`);
          if (filePath) await alertDialog(`Saved to ${filePath}`, { title: 'TEMPLATE EXPORTED' });
        } catch (e) { await alertDialog(`Template export failed: ${e.message}`, { variant: 'error' }); }
      };
      // Copies another channel's SCHEDULE (blocks + broadcast hours) / ADS /
      // LOGO settings onto this one as a starting point — deliberately never
      // touches folders/files/name/number/anchor (this channel's own media
      // identity) or favorite/quickAccess (per-channel viewer-facing flags
      // that don't describe "how this channel broadcasts"). Blocks are
      // deep-cloned with fresh ids so editing the copy never mutates the
      // source channel's own blocks.
      const copySettingsFrom = async () => {
        const others = allChannelsForCopyFrom.filter((other) => other.number !== ch.number);
        if (!others.length) { await alertDialog('There’s no other channel to copy from yet.'); return; }
        const picker = Select({
          label: 'Channel to copy from',
          className: 'block-hour-select',
          options: others.map((other) => ({ value: String(other.number), label: `CH ${other.number} — ${other.name || 'UNNAMED'}` })),
        });
        const chosen = await Dialog({
          title: 'COPY SETTINGS FROM…',
          message: `Copies the schedule (blocks and broadcast hours), ads and logo settings from another channel onto CH ${ch.number}. Its folders, files, name and number are left alone.`,
          kind: 'prompt',
          body: picker,
          dismissValue: null,
          actions: [{ label: 'CANCEL', value: null }, { label: 'COPY', variant: 'primary', value: true }],
        }).result;
        if (!chosen) return;
        const srcNumber = parseChannelNumber(picker.value);
        const src = S.config.channels.find((c) => c.number === srcNumber);
        if (!src) return;
        if (!(await confirmDialog(`Copy SCHEDULE, ADS, and LOGO settings from CH ${src.number} (${src.name || 'UNNAMED'}) onto CH ${ch.number} (${ch.name || 'UNNAMED'})? This overwrites this channel's current blocks, broadcast hours, ad/logo settings — its folders/files are untouched.`))) return;
        ch.blocks = deepClone(src.blocks || []).map((b) => ({ ...b, id: randomInterstitialId() }));
        ch.broadcastHours = deepClone(src.broadcastHours || freshBroadcastHours());
        ch.adsEnabled = src.adsEnabled;
        ch.logoBugProfiles = src.logoBugProfiles ? deepClone(src.logoBugProfiles) : null;
        commitOwnerFields(ch, ['blocks', 'broadcastHours', 'adsEnabled', 'logoBugProfiles'], { label: `Copy CH ${src.number} settings to CH ${ch.number}` });
        renderChannelList();
      };
      // A channel's look as a bundle (docs/design/19 §6): export it, apply one from a file, or copy another
      // channel's. Never media paths or call letters; applying asks for this channel's letters and shows what
      // changes first, then commits one labelled patch.
      const exportLook = async () => {
        const boxes = IDENTITY_GROUPS.map((g) => {
          const box = h('input', { attrs: { type: 'checkbox', id: `look-${ch.number}-${g.id}` } });
          box.checked = true;
          return { g, box, row: h('label', { className: 'import-tick' }, box, h('span', { text: ` ${g.label}` })) };
        });
        const go = await Dialog({
          title: 'EXPORT THIS CHANNEL’S LOOK',
          message: 'Its logo, station ID look, identity and break settings, to apply to another channel or box. Media and call letters are never included.',
          kind: 'prompt',
          body: h('div', { className: 'look-groups' }, ...boxes.map((b) => b.row)),
          dismissValue: null,
          actions: [{ label: 'CANCEL', value: null }, { label: 'EXPORT', variant: 'primary', value: true }],
        }).result;
        if (!go) return;
        const groups = boxes.filter((b) => b.box.checked).map((b) => b.g.id);
        if (!groups.length) return;
        const name = `look-ch-${ch.number}-${(ch.name || 'untitled').trim().replace(/\s+/g, '-').toLowerCase()}`;
        const filePath = await safeApi('Exporting the look', () => window.api.exportConfig(buildIdentityBundle(ch, groups), name));
        if (filePath) showScanStatus(`LOOK EXPORTED TO ${filePath}`, 3000);
      };
      const applyLook = async (bundle, from) => {
        const preview = applyIdentityBundle(deepClone(ch), bundle);
        const suggested = channelCallLetters({ ...ch, callLetters: undefined }) || '';
        const letters = await promptDialog({ title: 'CALL LETTERS', message: `A look never brings call letters. What are CH ${ch.number}’s?`, defaultValue: ch.callLetters || suggested });
        if (letters === null) return;
        const clean = String(letters).trim().toUpperCase().slice(0, 6);
        const clash = clean && S.config.channels.find((other) => other !== ch && String(other.callLetters || '').toUpperCase() === clean);
        const lines = [...preview, ...(clean !== (ch.callLetters || '') ? ['call letters'] : [])];
        if (!lines.length) { await alertDialog(`CH ${ch.number} already has this look.`); return; }
        const ok = await confirmDialog({
          title: `APPLY ${String(from).toUpperCase()}`,
          message: `Changes on CH ${ch.number}: ${lines.slice(0, 12).join(', ')}${lines.length > 12 ? ` and ${lines.length - 12} more` : ''}.${clash ? ` CH ${clash.number} already uses ${clean}.` : ''} Undo puts it back.`,
          confirmText: 'APPLY',
          danger: false,
        });
        if (!ok) return;
        applyIdentityBundle(ch, bundle, { callLetters: clean || null });
        commitConfigPatch(`CH ${ch.number}: apply ${from}`);
        renderChannelList();
      };
      const applyLookFromFile = async () => {
        const imported = await safeApi('Opening the look', () => window.api.importConfig());
        if (!imported) return;
        let bundle;
        try { bundle = normalizeIdentityBundle(imported); } catch (e) { await alertDialog(e.message, { title: 'NOT A CHANNEL LOOK', variant: 'error' }); return; }
        await applyLook(bundle, `the look “${bundle.name}”`);
      };
      const copyLookFrom = async () => {
        const others = allChannelsForCopyFrom.filter((other) => other.number !== ch.number);
        if (!others.length) { await alertDialog('There’s no other channel to copy a look from yet.'); return; }
        const picker = Select({ label: 'Channel', className: 'block-hour-select', options: others.map((other) => ({ value: String(other.number), label: `CH ${other.number} — ${other.name || 'UNNAMED'}` })) });
        const chosen = await Dialog({
          title: 'COPY THE LOOK FROM…', message: `Its logo, station ID look, identity, break settings and order, onto CH ${ch.number}.`, kind: 'prompt', body: picker, dismissValue: null,
          actions: [{ label: 'CANCEL', value: null }, { label: 'NEXT', variant: 'primary', value: true }],
        }).result;
        if (!chosen) return;
        const src = S.config.channels.find((c) => c.number === parseChannelNumber(picker.value));
        if (src) await applyLook(normalizeIdentityBundle(buildIdentityBundle(src)), `CH ${src.number}’s look`);
      };
      // AFFILIATE SETUP (docs/design/19 §5): carry a network on chosen days and hours, with whose ads, IDs and logo.
      const affiliateSetup = async () => {
        const others = allChannelsForCopyFrom.filter((other) => other.number !== ch.number && !other.isPlugin);
        if (!others.length) { await alertDialog('There’s no other channel to carry yet.'); return; }
        const hourOpts = Array.from({ length: 24 }, (_, hr) => ({ value: String(hr), label: formatHourLabel(hr) }));
        const network = Select({ label: 'Network', id: `affiliate-${ch.number}-network`, options: others.map((other) => ({ value: String(other.number), label: `CH ${other.number} — ${other.name || 'UNNAMED'}` })) });
        const from = Select({ label: 'From', id: `affiliate-${ch.number}-from`, options: hourOpts, value: '20' });
        const to = Select({ label: 'Until', id: `affiliate-${ch.number}-to`, options: hourOpts, value: '23' });
        const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
        const dayBoxes = dayNames.map((label, d) => {
          const box = h('input', { attrs: { type: 'checkbox', 'aria-label': label, id: `affiliate-${ch.number}-day-${d}` } });
          box.checked = true;
          return { d, box, row: h('label', { className: 'affiliate-day' }, box, ` ${label}`) };
        });
        // WHEN: a daypart preset fills in the hours; overnight carries the network while this channel is off the air.
        const presets = CARRY_DAYPARTS.map((id) => ({ id, hours: daypartCarryHours(S.config, ch, id) })).filter((x) => x.hours);
        const when = Select({
          label: 'When', id: `affiliate-${ch.number}-when`, value: presets.length ? presets[0].id : 'custom',
          options: [
            ...presets.map((x) => ({ value: x.id, label: `${x.hours.label} (${formatHourLabel(x.hours.startHour)}–${formatHourLabel(x.hours.endHour)})` })),
            { value: 'overnight', label: 'Overnight, while off the air' },
            { value: 'custom', label: 'Hours I choose' },
          ],
        });
        const hoursRow = h('div', { className: 'affiliate-hours' });
        const daysRow = h('div', { className: 'affiliate-days' }, ...dayBoxes.map((x) => x.row));
        const bh = ch.broadcastHours && ch.broadcastHours.enabled ? ch.broadcastHours : null;
        const overnightNote = h('p', { className: 'affiliate-note', text: bh
          ? `CH ${ch.number} is off the air ${formatHourLabel(bh.endHour)}–${formatHourLabel(bh.startHour)}; it carries the network then, every day.`
          : `CH ${ch.number} has no broadcast hours yet: it goes off the air 2 AM–6 AM and carries the network then, every day.` });
        const syncWhen = () => {
          const preset = presets.find((x) => x.id === when.value);
          if (preset) { from.value = String(preset.hours.startHour); to.value = String(preset.hours.endHour); }
          const overnight = when.value === 'overnight';
          hoursRow.hidden = overnight;
          daysRow.hidden = overnight;
          overnightNote.hidden = !overnight;
        };
        when.addEventListener('change', syncWhen);
        // Hand-picked hours make it custom.
        [from, to].forEach((sel) => sel.addEventListener('change', () => { when.value = 'custom'; }));
        const field = (text, el) => h('label', { className: 'affiliate-field', attrs: { for: el.id } }, h('span', { className: 'affiliate-field-label', text }), el);
        const choice = (id, label, opts, value) => Select({ label, id: `affiliate-${ch.number}-${id}`, options: opts.map(([v, l]) => ({ value: v, label: l })), value });
        const ads = choice('ads', 'Ads in its breaks', [['carried', 'The network’s'], ['own', 'This channel’s own']], 'own');
        const ids = choice('ids', 'Station IDs', [['own', 'This channel’s'], ['carried', 'The network’s']], 'own');
        const logo = choice('logo', 'Logo', [['own', 'This channel’s'], ['carried', 'The network’s']], 'own');
        syncWhen();
        const ok = await Dialog({
          title: 'AFFILIATE SETUP', kind: 'prompt', dismissValue: null,
          message: `CH ${ch.number} carries a network’s programs at these times, keeping the network’s break times.`,
          body: h('div', { className: 'affiliate-setup' },
            field('NETWORK', network),
            field('WHEN', when),
            (hoursRow.append(field('FROM', from), field('UNTIL', to)), hoursRow),
            daysRow,
            overnightNote,
            field('ADS IN ITS BREAKS', ads), field('STATION IDS', ids), field('LOGO', logo)),
          actions: [{ label: 'CANCEL', value: null }, { label: 'CARRY IT', variant: 'primary', value: true }],
        }).result;
        if (!ok) return;
        const value = (sel) => sel.value;
        const how = { 'carry-ads': value(ads), 'carry-ids': value(ids), 'carry-logo': value(logo) };
        if (when.value === 'overnight') {
          const net = S.config.channels.find((c) => c.number === parseChannelNumber(value(network)));
          if (!net) return;
          // One undo step: off the air carrying the network, and how (channel-wide: overnight has no block).
          dispatch([
            { type: 'channel.setBroadcastHours', channel: ch.number, broadcastHours: { enabled: true, startHour: bh ? bh.startHour : 6, endHour: bh ? bh.endHour : 2, offAir: 'simulcast', offAirChannel: net.number } },
            { type: 'owner.setSettings', channel: ch.number, values: how },
          ], { label: `CH ${ch.number} carries CH ${net.number} overnight` });
          renderChannelList();
          showScanStatus(`CH ${ch.number} NOW CARRIES CH ${net.number} OVERNIGHT`, 3000);
          return;
        }
        const days = dayBoxes.filter((x) => x.box.checked).map((x) => x.d);
        if (!days.length) { await alertDialog('Pick at least one day.'); return; }
        const net = S.config.channels.find((c) => c.number === parseChannelNumber(value(network)));
        if (!net) return;
        const block = carryBlock({ network: net.number, networkName: net.name, startHour: Number(value(from)), endHour: Number(value(to)), days, existing: ch.blocks });
        // One undo step: the block and how it carries.
        dispatch([
          { type: 'block.create', channel: ch.number, block },
          { type: 'owner.setSettings', channel: ch.number, block: block.id, values: how },
        ], { label: `CH ${ch.number} carries CH ${net.number}` });
        renderChannelList();
        showScanStatus(`CH ${ch.number} NOW CARRIES CH ${net.number}`, 3000);
      };
      const toolsBtn = Button({
        label: 'CHANNEL TOOLS ▾',
        className: 'setup-advanced-channel-action',
        title: 'Preview on another screen, export, save as a template, or copy settings from another channel',
        attrs: { 'aria-haspopup': 'menu' },
        onPress: () => Menu({
          label: `Tools for CH ${ch.number}`,
          groups: [
            [{ label: 'Preview on another screen…', run: () => openPreviewOnDialog(ch), disabled: ch.files.length === 0 }],
            [
              { label: 'Export this channel…', run: exportChannel },
              { label: 'Save as a template…', run: saveTemplate, disabled: !(ch.blocks || []).length && !(ch.files || []).length },
            ],
            [{ label: 'Copy settings from another channel…', run: copySettingsFrom }],
            [{ label: 'Carry a network (affiliate setup)…', run: affiliateSetup }],
            [
              { label: 'Export this channel’s look…', run: exportLook },
              { label: 'Apply a look…', run: applyLookFromFile },
              { label: 'Copy the look from another channel…', run: copyLookFrom },
            ],
          ],
        }).open({ anchor: toolsBtn, align: 'end', openerEl: toolsBtn }),
      });

      const editTabBar = document.createElement('div');
      editTabBar.className = 'edit-tab-bar';
      editTabBar.setAttribute('role', 'tablist');
      editTabBar.setAttribute('aria-label', `Channel ${ch.number} pages`);
      const editTabContent = document.createElement('div');
      editTabContent.className = 'edit-tab-content';
      editTabContent.id = `channel-${ch.number}-edit-panel`;
      editTabContent.setAttribute('role', 'tabpanel');
      // The tab bar sits in the sticky header (channelEditorHead below); the panel is the page.
      editPanel.appendChild(editTabContent);
      enableDynamicBarKeyboard(editTabBar, '.edit-tab-btn');

      let activeEditTab = channelPageFor(openChannelEditTabs.get(ch.number));
      if (!availableEditTabs.some((t) => t.id === activeEditTab)) activeEditTab = availableEditTabs[0].id;
      function renderEditTabBar() {
        editTabBar.innerHTML = '';
        availableEditTabs.forEach((t) => {
          const tabBtn = document.createElement('button');
          const tabActive = t.id === activeEditTab;
          tabBtn.className = 'btn edit-tab-btn' + (tabActive ? ' active' : '') + (t.soon ? ' edit-tab-soon' : '');
          tabBtn.setAttribute('role', 'tab');
          tabBtn.setAttribute('aria-selected', String(tabActive));
          tabBtn.setAttribute('aria-controls', editTabContent.id);
          tabBtn.tabIndex = tabActive ? 0 : -1;
          tabBtn.id = `channel-${ch.number}-edit-tab-${t.id}`;
          tabBtn.textContent = t.soon ? `${t.label} (SOON)` : t.label;
          tabBtn.addEventListener('click', () => {
            activeEditTab = t.id;
            if (openChannelEditTabs.has(ch.number)) {
              openChannelEditTabs.set(ch.number, activeEditTab);
            }
            renderEditTabBar();
            renderEditTabContent();
          });
          editTabBar.appendChild(tabBtn);
        });
      }
      function renderEditTabContent() {
        const t = availableEditTabs.find((t) => t.id === activeEditTab) || availableEditTabs[0];
        editTabContent.setAttribute('aria-labelledby', `channel-${ch.number}-edit-tab-${t.id}`);
        editTabContent.innerHTML = '';
        t.build(ch, editTabContent);
      }

      // In the detail pane the editor is simply open, on the page last used
      // for this channel. It renders once the options below exist.
      openChannelEditTabs.set(ch.number, activeEditTab);
      editPanel.classList.remove('hidden');

      const status = document.createElement('div');
      status.className = 'folder-status';
      const blockCount = (ch.blocks || []).filter((b) => b.files && b.files.length).length;
      const looseCount = ch.files.filter((f) => !f.folder).length;
      const slideshowCount = ch.files.filter(isSlideshowFile).length;
      const videoCount = ch.files.length - slideshowCount;
      const slideshowText = `${slideshowCount} photo slideshow${slideshowCount === 1 ? '' : 's'}`;
      status.textContent = ch.folders.length || ch.files.length
        ? (videoCount || !slideshowCount ? `${videoCount} video${videoCount === 1 ? '' : 's'}` : slideshowText) +
          (videoCount && slideshowCount ? ` + ${slideshowText}` : '') +
          (ch.folders.length ? ` from ${ch.folders.length} folder${ch.folders.length === 1 ? '' : 's'}` : '') +
          (looseCount && ch.folders.length ? ` + ${looseCount} individual file${looseCount === 1 ? '' : 's'}` : '') +
          (blockCount ? `  ·  ${blockCount} schedule block${blockCount === 1 ? '' : 's'}` : '')
        : 'No folder assigned yet';

      // "NOW: <title>" — a snapshot at render time, not a live ticker (matches
      // every other setup-screen readout, which reflects state as of the last
      // render rather than self-updating). Cheap since computeLivePosition
      // already routes through the pure resolveActiveSource(ch, viewNow()).
      let nowLine = null;
      if (ch.files.length > 0 || (ch.blocks || []).some((b) => b.files && b.files.length)) {
        const pos = computeLivePosition(ch);
        nowLine = document.createElement('div');
        nowLine.className = 'folder-status channel-now';
        nowLine.textContent = pos && pos.file ? `NOW: ${getDisplayTitle(pos.file)}` : 'NOW: —';
      }


      const favoriteLabel = document.createElement('label');
      favoriteLabel.className = 'shuffle-toggle';
      const favoriteCheckbox = document.createElement('input');
      favoriteCheckbox.type = 'checkbox';
      favoriteCheckbox.checked = isFavorite(ch.number);
      favoriteCheckbox.addEventListener('change', async () => {
        try { await setFavorite(ch.number, favoriteCheckbox.checked); renderChannelList(); }
        catch (e) { favoriteCheckbox.checked = isFavorite(ch.number); await alertDialog(e.message, { variant: 'error' }); }
      });
      favoriteLabel.appendChild(favoriteCheckbox);
      favoriteLabel.appendChild(document.createTextNode('FAVORITE'));

      const quickAccessLabel = document.createElement('label');
      quickAccessLabel.className = 'shuffle-toggle';
      quickAccessLabel.title = 'Shows this channel as a one-tap button on the Android companion remote';
      const quickAccessCheckbox = document.createElement('input');
      quickAccessCheckbox.type = 'checkbox';
      quickAccessCheckbox.checked = !!ch.quickAccess;
      quickAccessCheckbox.addEventListener('change', () => { dispatch({ type: 'channel.set', channel: ch.number, field: 'quickAccess', value: quickAccessCheckbox.checked }); });
      quickAccessLabel.appendChild(quickAccessCheckbox);
      quickAccessLabel.appendChild(document.createTextNode('REMOTE QUICK-TAP'));

      const vhsLabel = document.createElement('label');
      vhsLabel.className = 'shuffle-toggle';
      vhsLabel.title = 'Renders this channel with tracking noise, chroma fringing, and a REC timestamp burn-in, like it\'s playing off a tape';
      const vhsCheckbox = document.createElement('input');
      vhsCheckbox.type = 'checkbox';
      vhsCheckbox.checked = !!ch.vhsQuality;
      vhsCheckbox.addEventListener('change', () => { dispatch({ type: 'channel.set', channel: ch.number, field: 'vhsQuality', value: vhsCheckbox.checked }); });
      vhsLabel.appendChild(vhsCheckbox);
      vhsLabel.appendChild(document.createTextNode('VHS'));

      // How many loops of this channel's content pool it takes to reach
      // maximum tape wear (--vhs-degradation, power.js's applyVhsQuality) —
      // only matters while VHS above is checked. Blank/0 falls back to the
      // original fixed default (7 loops).
      // A visible label rather than relying on the placeholder — "WEAR LOOPS
      // (DEFAULT 7)" doesn't fit inside .block-priority-input's 56px width
      // (shared with plain 1-2-digit priority fields elsewhere), so it used
      // to just render as "WEA" with no visible cue at all.
      const vhsWearLabel = document.createElement('span');
      vhsWearLabel.className = 'option-label';
      vhsWearLabel.title = 'How many loops of this channel\'s content it takes to reach maximum tape wear. Blank = default (7 loops).';
      vhsWearLabel.textContent = 'WEAR LOOPS';

      const vhsWearInput = document.createElement('input');
      vhsWearInput.type = 'number';
      vhsWearInput.min = 1;
      vhsWearInput.className = 'block-priority-input';
      vhsWearInput.title = 'How many loops of this channel\'s content it takes to reach maximum tape wear. Blank = default (7 loops).';
      vhsWearInput.placeholder = '7';
      vhsWearInput.value = ch.vhsWearLoops || '';
      vhsWearInput.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'vhsWearLoops', value: vhsWearInput.value.trim() === '' ? null : Math.max(1, parseInt(vhsWearInput.value, 10) || 7) });
      });

      const hideFormatDisclaimerLabel = document.createElement('label');
      hideFormatDisclaimerLabel.className = 'shuffle-toggle';
      hideFormatDisclaimerLabel.title = 'Never show the "formatted to fit your screen"/widescreen disclaimer card on this channel, even if a file\'s real aspect doesn\'t match the currently-applied one.';
      const hideFormatDisclaimerCheckbox = document.createElement('input');
      hideFormatDisclaimerCheckbox.type = 'checkbox';
      hideFormatDisclaimerCheckbox.checked = !!ch.hideFormatDisclaimer;
      hideFormatDisclaimerCheckbox.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'hideFormatDisclaimer', value: hideFormatDisclaimerCheckbox.checked });
      });
      hideFormatDisclaimerLabel.appendChild(hideFormatDisclaimerCheckbox);
      hideFormatDisclaimerLabel.appendChild(document.createTextNode('HIDE FORMAT DISCLAIMER'));

      // Hides the on-screen rating bug/full-screen movie card without
      // touching ch.rating/file.rating themselves — the rating value keeps
      // working for the parental lock (pin-lock.js), this only ever
      // suppresses the on-screen icon.
      const hideRatingBugLabel = document.createElement('label');
      hideRatingBugLabel.className = 'shuffle-toggle';
      hideRatingBugLabel.title = 'Never show the content-rating bug/movie rating card on this channel, even when a rating is set. The rating value itself is untouched — still used by the parental lock.';
      const hideRatingBugCheckbox = document.createElement('input');
      hideRatingBugCheckbox.type = 'checkbox';
      hideRatingBugCheckbox.checked = !!ch.hideRatingBug;
      hideRatingBugCheckbox.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'hideRatingBug', value: hideRatingBugCheckbox.checked });
      });
      hideRatingBugLabel.appendChild(hideRatingBugCheckbox);
      hideRatingBugLabel.appendChild(document.createTextNode('HIDE RATING ICON'));

      const hideEpisodeStatusLabel = document.createElement('label');
      hideEpisodeStatusLabel.className = 'shuffle-toggle';
      hideEpisodeStatusLabel.title = 'Never show the "NEW EPISODE"/"REPEAT" bug on this channel.';
      const hideEpisodeStatusCheckbox = document.createElement('input');
      hideEpisodeStatusCheckbox.type = 'checkbox';
      hideEpisodeStatusCheckbox.checked = !!ch.hideEpisodeStatus;
      hideEpisodeStatusCheckbox.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'hideEpisodeStatus', value: hideEpisodeStatusCheckbox.checked });
      });
      hideEpisodeStatusLabel.appendChild(hideEpisodeStatusCheckbox);
      hideEpisodeStatusLabel.appendChild(document.createTextNode('HIDE REPEAT ICON'));

      const hideDaypartChimeLabel = document.createElement('label');
      hideDaypartChimeLabel.className = 'shuffle-toggle';
      hideDaypartChimeLabel.title = 'Never play the dayparting transition chime on this channel, even when it\'s enabled box-wide (PICTURE & SOUND).';
      const hideDaypartChimeCheckbox = document.createElement('input');
      hideDaypartChimeCheckbox.type = 'checkbox';
      hideDaypartChimeCheckbox.checked = !!ch.hideDaypartChime;
      hideDaypartChimeCheckbox.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'hideDaypartChime', value: hideDaypartChimeCheckbox.checked });
      });
      hideDaypartChimeLabel.appendChild(hideDaypartChimeCheckbox);
      hideDaypartChimeLabel.appendChild(document.createTextNode('HIDE DAYPART CHIME'));

      const hideLocalAvailGlitchLabel = document.createElement('label');
      hideLocalAvailGlitchLabel.className = 'shuffle-toggle';
      hideLocalAvailGlitchLabel.title = 'Never flash the head-end-switch noise glitch when cutting into a local avail slot on this channel.';
      const hideLocalAvailGlitchCheckbox = document.createElement('input');
      hideLocalAvailGlitchCheckbox.type = 'checkbox';
      hideLocalAvailGlitchCheckbox.checked = !!ch.hideLocalAvailGlitch;
      hideLocalAvailGlitchCheckbox.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'hideLocalAvailGlitch', value: hideLocalAvailGlitchCheckbox.checked });
      });
      hideLocalAvailGlitchLabel.appendChild(hideLocalAvailGlitchCheckbox);
      hideLocalAvailGlitchLabel.appendChild(document.createTextNode('HIDE LOCAL AVAIL GLITCH'));

      // Covers both the start-of-program advisory and the mid-program cue
      // cards (file.advisory/file.advisoryCues, TITLES tab) — one switch
      // for "content advisories on this channel."
      const hideContentAdvisoryLabel = document.createElement('label');
      hideContentAdvisoryLabel.className = 'shuffle-toggle';
      hideContentAdvisoryLabel.title = 'Never show content advisory cards on this channel, whether set at program start or as a mid-program scene cue.';
      const hideContentAdvisoryCheckbox = document.createElement('input');
      hideContentAdvisoryCheckbox.type = 'checkbox';
      hideContentAdvisoryCheckbox.checked = !!ch.hideContentAdvisory;
      hideContentAdvisoryCheckbox.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'hideContentAdvisory', value: hideContentAdvisoryCheckbox.checked });
      });
      hideContentAdvisoryLabel.appendChild(hideContentAdvisoryCheckbox);
      hideContentAdvisoryLabel.appendChild(document.createTextNode('HIDE CONTENT ADVISORY'));

      const hideCapabilityBadgeLabel = document.createElement('label');
      hideCapabilityBadgeLabel.className = 'shuffle-toggle';
      hideCapabilityBadgeLabel.title = 'Never show the CC/SAP/STEREO capability badge on this channel.';
      const hideCapabilityBadgeCheckbox = document.createElement('input');
      hideCapabilityBadgeCheckbox.type = 'checkbox';
      hideCapabilityBadgeCheckbox.checked = !!ch.hideCapabilityBadge;
      hideCapabilityBadgeCheckbox.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'hideCapabilityBadge', value: hideCapabilityBadgeCheckbox.checked });
      });
      hideCapabilityBadgeLabel.appendChild(hideCapabilityBadgeCheckbox);
      hideCapabilityBadgeLabel.appendChild(document.createTextNode('HIDE CAPABILITY BADGE'));

      // Channel-wide default for the CC/SAP/STEREO badge — most channels
      // share the same audio/caption setup across their whole library, so
      // this saves tagging every file individually. A file's own TITLES-tab
      // selection (INHERIT/YES/NO, setup-panels.js) overrides this when set
      // to YES/NO; INHERIT (the default) falls back to these.
      const defaultCapabilityLabels = [['defaultHasCC', 'DEFAULT CC'], ['defaultHasSAP', 'DEFAULT SAP'], ['defaultHasStereo', 'DEFAULT STEREO']]
        .map(([field, text]) => {
          const label = document.createElement('label');
          label.className = 'shuffle-toggle';
          label.title = 'Default for every file on this channel that doesn\'t explicitly override it (TITLES tab).';
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = !!ch[field];
          checkbox.addEventListener('change', () => {
            dispatch({ type: 'channel.set', channel: ch.number, field, value: checkbox.checked });
          });
          label.appendChild(checkbox);
          label.appendChild(document.createTextNode(text));
          return label;
        });

      const notSubscribedLabel = document.createElement('label');
      notSubscribedLabel.className = 'shuffle-toggle';
      notSubscribedLabel.title = 'Tuning to this channel shows a "please call your cable company to subscribe" card instead of playing anything — a simpler sibling to the scrambled PPV gag for a channel you just want blocked';
      const notSubscribedCheckbox = document.createElement('input');
      notSubscribedCheckbox.type = 'checkbox';
      notSubscribedCheckbox.checked = !!ch.notSubscribed;
      notSubscribedCheckbox.addEventListener('change', () => { dispatch({ type: 'channel.set', channel: ch.number, field: 'notSubscribed', value: notSubscribedCheckbox.checked }); });
      notSubscribedLabel.appendChild(notSubscribedCheckbox);
      notSubscribedLabel.appendChild(document.createTextNode('NOT SUBSCRIBED'));

      // Distinct from NOT SUBSCRIBED above (which still occupies its slot in
      // the guide/surf order and only blocks playback with a gag card) — a
      // hidden channel is pulled out of the lineup entirely: gone from the
      // guide grid and channel-up/down surfing (filteredChannels(),
      // changeChannel/changeFavoriteChannel, channels.js/playback.js), and
      // tuning directly to its number falls through to NO SIGNAL exactly as
      // if that number had never been configured (tuneToChannel, playback.js).
      // The config entry itself, its files, and its schedule are untouched —
      // this is purely "not in the lineup right now," reversible any time.
      const hiddenLabel = document.createElement('label');
      hiddenLabel.className = 'shuffle-toggle';
      hiddenLabel.title = 'Removes this channel from the guide and channel-surfing entirely, as if it wasn\'t configured at all. Tuning directly to its number does nothing. Its schedule/files are untouched — toggle off any time to bring it back.';
      const hiddenCheckbox = document.createElement('input');
      hiddenCheckbox.type = 'checkbox';
      hiddenCheckbox.checked = !!ch.hidden;
      hiddenCheckbox.addEventListener('change', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'hidden', value: hiddenCheckbox.checked });
        renderChannelList();
      });
      hiddenLabel.appendChild(hiddenCheckbox);
      hiddenLabel.appendChild(document.createTextNode('HIDE FROM TUNING'));

      const ratingSelect = document.createElement('select');
      ratingSelect.className = 'rating-select';
      ['NONE', 'TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'].forEach((label) => {
        const opt = document.createElement('option');
        opt.value = label === 'NONE' ? '' : label;
        opt.textContent = label;
        ratingSelect.appendChild(opt);
      });
      ratingSelect.value = ch.rating || '';
      ratingSelect.addEventListener('change', () => { dispatch({ type: 'channel.set', channel: ch.number, field: 'rating', value: ratingSelect.value || null }); });

      // Forces this channel's content into a specific aspect ratio/crop
      // instead of inheriting the box-wide ASPECT RATIO setting (DISPLAY
      // tab) — same vocabulary as that setting (contain/stretch/fill) plus
      // a few named crop ratios, consumed by applyTvBezel (power.js), which
      // also auto-shrinks this into the active theme border's safe area.
      const aspectSelect = document.createElement('select');
      aspectSelect.className = 'aspect-select';
      aspectSelect.title = 'Overrides the box-wide ASPECT RATIO setting for this channel only — useful for a channel whose source material is a different shape than the rest of the lineup, or to deliberately frame it (e.g. 2.35:1 for a movie channel).';
      CHANNEL_ASPECT_OPTIONS.forEach(({ value, label }) => {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        aspectSelect.appendChild(opt);
      });
      aspectSelect.value = ch.aspectRatio || '';
      aspectSelect.addEventListener('change', () => { dispatch({ type: 'channel.set', channel: ch.number, field: 'aspectRatio', value: aspectSelect.value || null }); });

      // Forces this channel into a specific simulated RESOLUTION tier
      // instead of AUTO-detecting it (real file resolution, then ERA tag)
      // — only takes effect while the box-wide RESOLUTION setting (DISPLAY
      // tab) is itself set to AUTO; ignored otherwise, same relationship
      // ch.aspectRatio has to the box-wide ASPECT RATIO setting.
      const resolutionSelect = document.createElement('select');
      resolutionSelect.className = 'resolution-select';
      resolutionSelect.title = 'Only takes effect while the box-wide RESOLUTION setting (PICTURE & SOUND) is set to AUTO — forces this channel to a specific tier instead of auto-detecting it from the currently-playing file\'s real resolution/ERA tag.';
      CHANNEL_RESOLUTION_OPTIONS.forEach(({ value, label }) => {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        resolutionSelect.appendChild(opt);
      });
      resolutionSelect.value = ch.resolutionOverride || '';
      resolutionSelect.addEventListener('change', () => { dispatch({ type: 'channel.set', channel: ch.number, field: 'resolutionOverride', value: resolutionSelect.value || null }); });

      // Forces this channel to a specific simulated box ASPECT (screen
      // shape, #display-frame) instead of AUTO-detecting it — only takes
      // effect while the box-wide ASPECT setting (DISPLAY tab) is itself
      // set to AUTO; same relationship to it that resolutionSelect above
      // has to the box-wide RESOLUTION setting. Distinct from aspectSelect
      // above, which crops/fits video CONTENT inside #player.
      const displayAspectSelect = document.createElement('select');
      displayAspectSelect.className = 'display-aspect-select';
      displayAspectSelect.title = 'Only takes effect while the box-wide ASPECT setting (PICTURE & SOUND) is set to AUTO — forces this channel\'s simulated screen shape instead of auto-detecting it from the currently-playing file\'s real aspect ratio/ERA tag. Not the same as ASPECT RATIO above, which only affects how video content fits inside the player.';
      CHANNEL_DISPLAY_ASPECT_OPTIONS.forEach(({ value, label }) => {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        displayAspectSelect.appendChild(opt);
      });
      displayAspectSelect.value = ch.displayAspectOverride || '';
      displayAspectSelect.addEventListener('change', () => { dispatch({ type: 'channel.set', channel: ch.number, field: 'displayAspectOverride', value: displayAspectSelect.value || null }); });

      const swatches = document.createElement('div');
      swatches.className = 'color-swatches';
      BADGE_COLORS.forEach((color) => {
        const sw = document.createElement('button');
        sw.className = 'color-swatch' + (channelColor(ch) === color ? ' active' : '');
        sw.style.background = color;
        sw.title = 'Channel accent color';
        sw.setAttribute('aria-label', `Channel accent color ${color}`);
        sw.setAttribute('aria-pressed', String(channelColor(ch) === color));
        sw.addEventListener('click', () => {
          dispatch({ type: 'channel.set', channel: ch.number, field: 'color', value: color });
          renderChannelList();
        });
        swatches.appendChild(sw);
      });

      const previewBtn = document.createElement('button');
      previewBtn.className = 'btn titles-btn';
      previewBtn.textContent = 'PREVIEW';
      previewBtn.title = 'Jump straight to this channel on the TV screen, optionally as of a chosen date/time';
      previewBtn.disabled = ch.files.length === 0;
      previewBtn.addEventListener('click', () => openPreviewModal(ch));

      const actions = document.createElement('div');
      actions.className = 'channel-actions';
      // Reorder is drag in the list or Move up/down in the ⋯ menu (docs/design/03 §4);
      // Remove sits in the menu's last group.
      // One row of actions (docs/design/22 §9): Preview, the channel tools and ⋯, which holds Add…
      // and Fix playback. An empty channel keeps its source button out, the one thing to do next.
      if (!ch.folders.length && !ch.files.length) actions.appendChild(folderBtn);
      actions.appendChild(previewBtn);
      actions.appendChild(toolsBtn);
      if (fixBtn) actions.appendChild(fixBtn);
      const cardMenu = channelRowMenu(ch, {
        extraAdd: startFix ? [{ label: 'Fix playback', run: startFix, disabled: !!S.batchFixRunning }] : [],
      });
      cardMenu.button.classList.add('channel-card-menu-btn');
      actions.appendChild(cardMenu.button);

      const ratingLabel = document.createElement('span');
      ratingLabel.className = 'option-label';
      ratingLabel.textContent = 'RATING';

      const aspectLabel = document.createElement('span');
      aspectLabel.className = 'option-label';
      aspectLabel.textContent = 'ASPECT RATIO';

      const resolutionLabel = document.createElement('span');
      resolutionLabel.className = 'option-label';
      resolutionLabel.textContent = 'RESOLUTION';

      const displayAspectLabel = document.createElement('span');
      displayAspectLabel.className = 'option-label';
      displayAspectLabel.textContent = 'DISPLAY ASPECT';

      // Always-visible slider (no separate "override" checkbox to find
      // first) — starts at 100 (= inherit the master volume, ch.volume
      // stays null until actually dragged) and simply becomes this
      // channel's override the moment it moves, same directness as the
      // box-wide COMMERCIAL/BUMPER VOLUME slider (AUDIO & SYSTEM tab).
      const volumeLabel = document.createElement('span');
      volumeLabel.className = 'option-label';
      volumeLabel.textContent = 'CONTENT VOL';
      const volumeSlider = document.createElement('input');
      volumeSlider.type = 'range';
      volumeSlider.min = 0;
      volumeSlider.max = 100;
      volumeSlider.className = 'channel-volume-slider';
      volumeSlider.title = 'This channel\'s content volume, as a percentage of the master volume. Drag away from 100 to override.';
      volumeSlider.value = ch.volume != null ? Math.round(ch.volume * 100) : 100;
      volumeSlider.addEventListener('input', () => { dispatch({ type: 'channel.set', channel: ch.number, field: 'volume', value: parseInt(volumeSlider.value, 10) / 100 }, { coalesce: `volume:${ch.number}` }); });
      const volumeReadout = attachSliderReadout(volumeSlider, { suffix: '%' });

      const volumeResetBtn = document.createElement('button');
      volumeResetBtn.className = 'btn';
      volumeResetBtn.textContent = 'RESET';
      volumeResetBtn.title = 'Clear this channel\'s override and inherit the master volume again';
      volumeResetBtn.addEventListener('click', () => {
        dispatch({ type: 'channel.set', channel: ch.number, field: 'volume', value: null });
        volumeSlider.value = 100;
        volumeReadout.refresh();
      });

      const overviewOptions = document.createElement('div');
      overviewOptions.className = 'channel-options channel-options-overview';
      const advancedOptions = document.createElement('div');
      advancedOptions.className = 'channel-options channel-options-advanced';
      // LOOK › PROGRAM CARDS: which start-of-program cards this channel shows.
      const cardOptions = document.createElement('div');
      cardOptions.className = 'channel-options channel-options-cards';
      const colorLabel = document.createElement('span');
      colorLabel.className = 'option-label';
      colorLabel.textContent = 'COLOR';

      // Everything below used to be appended straight into one wrapping flex
      // row: eighteen checkboxes in no particular order, with seven of them
      // phrased as HIDE-something negatives interleaved among the positives,
      // and a label free to wrap away from the control it names ("RESOLUTION"
      // ending one line above an unrelated <select>). Four named groups, each
      // keeping its own label/control pairs intact, make the row scannable
      // without changing a single setting's meaning.
      const optionGroup = (into, title, items) => {
        const group = document.createElement('div');
        group.className = 'channel-option-group';
        const heading = document.createElement('div');
        heading.className = 'channel-option-group-title';
        heading.textContent = title;
        const body = document.createElement('div');
        body.className = 'channel-option-group-items setting-rows';
        items.forEach((item) => body.appendChild(item));
        group.append(heading, body);
        into.appendChild(group);
      };

      // Every option is a standard setting row (docs/design/03 §5.1): a
      // sentence-case label, its control, and one line of help, with the long
      // explanation kept on the row's tooltip. The controls and their
      // listeners above are unchanged; only how they're laid out is.
      const OPTION_TEXT = {
        COLOR: ['Color', 'The channel’s accent in the guide and the lineup.'],
        'SHUFFLE ORDER': ['Shuffle order', 'Plays the files shuffled instead of in folder order.'],
        FAVORITE: ['Favorite', 'Lists it under favorites for the current profile.'],
        'REMOTE QUICK-TAP': ['Remote quick-tap', 'A one-tap button for it on the companion remote.'],
        'NOT SUBSCRIBED': ['Not subscribed', 'Tuning in shows a “call to subscribe” card instead.'],
        'HIDE FROM TUNING': ['Hide from tuning', 'Leaves it out of the guide and channel surfing.'],
        RATING: ['Rating', 'For the rating icon and the parental lock. A title can set its own.'],
        'CONTENT VOL': ['Volume', 'Percent of the master volume. Reset to follow it again.'],
        'ASPECT RATIO': ['Aspect ratio', 'How video fits the picture on this channel.'],
        RESOLUTION: ['Resolution', 'Used while the box’s resolution is set to Auto.'],
        'DISPLAY ASPECT': ['Screen shape', 'Used while the box’s screen shape is set to Auto.'],
        VHS: ['VHS look', 'Plays it with tape noise, colour smear and a REC timestamp.'],
        'WEAR LOOPS': ['Tape wear', 'Loops of the channel until the tape is fully worn. Blank is 7.'],
        'DEFAULT CC': ['Closed captions', 'Titles show the CC badge unless they say otherwise.'],
        'DEFAULT SAP': ['Second audio (SAP)', 'Titles show the SAP badge unless they say otherwise.'],
        'DEFAULT STEREO': ['Stereo', 'Titles show the STEREO badge unless they say otherwise.'],
        'HIDE DAYPART CHIME': ['Hide daypart chime', 'Never plays the time-of-day chime here.'],
        'HIDE FORMAT DISCLAIMER': ['Hide format disclaimer', 'Never shows the “formatted to fit your screen” card.'],
        'HIDE RATING ICON': ['Hide rating icon', 'The parental lock still uses the rating.'],
        'HIDE REPEAT ICON': ['Hide repeat icon', 'Never shows the NEW EPISODE / REPEAT bug.'],
        'HIDE LOCAL AVAIL GLITCH': ['Hide local ad glitch', 'Never flashes the switch glitch when a local ad cuts in.'],
        'HIDE CONTENT ADVISORY': ['Hide content advisory', 'Never shows advisory cards, at the start or mid-program.'],
        'HIDE CAPABILITY BADGE': ['Hide CC / SAP / stereo badge', 'Never shows the CC, SAP or STEREO badge.'],
      };
      const optionText = (raw) => OPTION_TEXT[raw.trim()] || [raw.trim().charAt(0) + raw.trim().slice(1).toLowerCase(), ''];
      // A `label.shuffle-toggle` (checkbox + caption) as a setting row.
      const toggleRow = (labelEl, extra = {}) => {
        const [label, help] = optionText(labelEl.textContent);
        return SettingRow({ label, help, title: labelEl.title, control: labelEl.querySelector('input'), ...extra });
      };
      // An `.option-label` and the controls it names as a setting row.
      const fieldRow = (labelEl, controls, extra = {}) => {
        const [label, help] = optionText(labelEl.textContent);
        const list = Array.isArray(controls) ? controls : [controls];
        return SettingRow({ label, help, title: labelEl.title || (list[0] && list[0].title) || '', control: list, ...extra });
      };
      vhsCheckbox.id = vhsCheckbox.id || `channel-${ch.number}-vhs`;
      const vhsWearRow = fieldRow(vhsWearLabel, vhsWearInput, { dependsOn: vhsCheckbox.id });

      optionGroup(overviewOptions, 'LINEUP', [
        fieldRow(colorLabel, swatches),
        toggleRow(favoriteLabel), toggleRow(quickAccessLabel),
        toggleRow(notSubscribedLabel), toggleRow(hiddenLabel),
      ]);
      optionGroup(overviewOptions, 'CONTENT TAGS', [buildChannelContentTags(ch)]);
      // AFFILIATES (docs/design/19 §5): the channels that carry this one, and when. Only on a network.
      const affiliates = affiliatesOf(S.config, ch.number);
      if (affiliates.length) {
        const DAY_SHORT = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
        const daysText = (days) => (!days || !days.length || days.length === 7 ? 'every day' : days.map((d) => DAY_SHORT[d]).join(' '));
        const whenText = (a) => {
          if (a.overnight) {
            const bh = a.channel.broadcastHours;
            return `overnight, while off the air (${formatHourLabel(bh.endHour)}–${formatHourLabel(bh.startHour)})`;
          }
          const t = a.block.trigger || {};
          const hours = t.startHour === t.endHour ? 'all day' : `${formatHourLabel(t.startHour)}–${formatHourLabel(t.endHour)}`;
          return t.type === 'dayOfWeek' ? `${daysText(t.days)}, ${hours}` : (a.block.name || 'a block');
        };
        optionGroup(overviewOptions, 'AFFILIATES', affiliates.map((a) => SettingRow({
          label: `CH ${a.channel.number} ${a.channel.name || ''}`.trim(),
          help: `Carries this channel ${whenText(a)}.`,
          control: Button({
            label: 'OPEN', variant: 'quiet',
            attrs: { 'data-affiliate': String(a.channel.number) },
            onPress: () => { S.setupSelectedChannel = a.channel.number; renderChannelList(); },
          }),
        })));
      }
      optionGroup(overviewOptions, 'RATING & VOLUME', [
        fieldRow(ratingLabel, ratingSelect),
        fieldRow(volumeLabel, [volumeSlider, volumeReadout.el, volumeResetBtn]),
      ]);
      optionGroup(advancedOptions, 'PICTURE', [
        fieldRow(aspectLabel, aspectSelect),
        fieldRow(resolutionLabel, resolutionSelect),
        fieldRow(displayAspectLabel, displayAspectSelect),
        toggleRow(vhsLabel),
        vhsWearRow,
      ]);
      // Box-wide playback settings this channel can set for itself (registry
      // override.page 'advanced', e.g. when a file won't play), as OverrideRows.
      const playbackRows = document.createElement('div');
      playbackRows.className = 'setting-rows';
      channelOverrides('advanced').forEach((entry) => playbackRows.appendChild(OverrideRow(entry, ch)));
      optionGroup(advancedOptions, 'PLAYBACK', [playbackRows]);
      // Its own dayparts (docs/design/20 C5): times, if it moves them, and settings per daypart.
      optionGroup(advancedOptions, 'DAYPARTS', [renderChannelDayparts(ch)]);
      optionGroup(advancedOptions, 'AUDIO & CAPTIONS', [
        ...defaultCapabilityLabels.map((label) => toggleRow(label)),
        toggleRow(hideDaypartChimeLabel),
      ]);
      optionGroup(cardOptions, 'SHOWN AT THE START OF PROGRAMS', [
        hideFormatDisclaimerLabel, hideRatingBugLabel, hideEpisodeStatusLabel,
        hideLocalAvailGlitchLabel, hideContentAdvisoryLabel, hideCapabilityBadgeLabel,
      ].map((label) => toggleRow(label)));
      // Tape wear is dimmed (not hidden) while VHS look is off. Set here as
      // well as by the page-wide listener, since ADVANCED may not be on screen.
      const syncVhsWear = () => {
        vhsWearRow.classList.toggle('is-disabled', !vhsCheckbox.checked);
        vhsWearInput.disabled = !vhsCheckbox.checked;
      };
      vhsCheckbox.addEventListener('change', syncVhsWear);
      syncVhsWear();

      // The compact header (docs/design/22 §9): logo, number, name and call letters with the
      // actions, one line of what it holds and what's on, then the pages. It stays at the top
      // while a page scrolls (setup.css .channel-editor-head).
      const meta = document.createElement('div');
      meta.className = 'channel-editor-meta';
      meta.appendChild(status);
      if (nowLine) meta.appendChild(nowLine);
      row.classList.add('channel-row-head');
      row.appendChild(badge);
      row.appendChild(numInput);
      row.appendChild(nameInput);
      row.appendChild(callInput);
      row.appendChild(actions);
      row.appendChild(meta);
      const channelEditorHead = document.createElement('div');
      channelEditorHead.className = 'channel-editor-head';
      channelEditorHead.append(row, editTabBar);
      renderEditTabBar();
      renderEditTabContent();

      // Drag-to-reorder — a longer-range sibling to the ▲/▼ swap buttons
      // above, same underlying operation (swap two channels' `ch.number`,
      // the field that actually determines list order and what you tune to)
      // just usable for a move of 20 spots in one drag instead of 20 clicks.
      // Deliberately a swap, not a full renumber-everything-in-between —
      // renumbering a whole range would cascade into every pool entry/block
      // that references a channel number by ID (channelAffinity/
      // blockAffinity), which is a much bigger and riskier operation than
      // this UI is asking for.
      row.addEventListener('dragstart', (e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(ch.number));
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      row.addEventListener('dragover', (e) => {
        // A drag carrying real OS files (see setup-dragdrop.js) is "drop a
        // video onto this channel", not a row-reorder — leave it alone so
        // that handler's own dragover/drop (and .os-drag-over highlight)
        // are the only ones that react to it.
        if (Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        row.classList.add('drag-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        const draggedNumber = parseChannelNumber(e.dataTransfer.getData('text/plain'));
        if (!Number.isFinite(draggedNumber) || draggedNumber === ch.number) return;
        const dragged = S.config.channels.find((c) => c.number === draggedNumber);
        if (!dragged) return;
        swapChannelNumbers(dragged, ch);
        renderChannelList();
      });

      channelListEl.appendChild(channelEditorHead);
      channelListEl.appendChild(editPanel);
    };
  if (isMultiSelecting()) {
    renderMultiSelectDetail();
  } else if (S.setupSelectedChannel === 'plugins') {
    renderPluginChannelSection(pluginEntries);
  } else {
    const selected = list.find((c) => c.number === S.setupSelectedChannel);
    if (selected) buildCard(selected);
  }
  renderBulkActionsBar();
}

subChannelsEnabledEl?.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['subChannels', 'enabled'], value: subChannelsEnabledEl.checked });
  // Re-render so every number box picks up its new step immediately — the
  // step is set when a row is built, so without this the arrows keep their
  // old behaviour until something else happens to rebuild the list.
  renderChannelList();
});
