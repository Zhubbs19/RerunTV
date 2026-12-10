// Generated station ID settings (core/station-ident.js, playback/station-ident.js).
//   - renderStationIdentPanel: the box-wide rows, PROGRAMMING › STATION PROGRAMMING ›
//     GENERATED STATION IDS (S.config.stationId, settings.set), with a live
//     preview that redraws on every change.
//   - buildStationIdChannelPanel: a channel's PROGRAMMING › STATION BREAKS page, and
//     buildStationIdBlockPanel the same page of a schedule block's SETTINGS panel:
//     the Station breaks cards (buildStationBreakCards) as OverrideRows, with the
//     same preview, each over the level above.
// All are built from the registry's `ident: true` entries, under IDENT_GROUPS.
import { S, dispatch, viewNow } from '../core/state.js';
import { SETTINGS, IDENT_GROUPS, boxValue, overrideValue, settingById, toOverride } from '../core/settings-registry.js';
import { IDENT_LOOKS, IDENT_SETTINGS, resolveStationIdent, normalizeHexColor } from '../core/station-ident.js';
import { channelIdTextDurationS } from '../core/interstitials.js';
import { drawStationIdent, identText, showGeneratedPromo, STATION_IDENT_PREVIEW_ID } from '../playback/station-ident.js';
import { formatChannelNumber } from '../core/channels.js';
import { savedOverlayLayout } from '../display/mode.js';
import { SettingRow, syncSettingDependencies } from '../ui/field.js';
import { OverrideRow } from './override-row.js';
import { commitOwnerFields, safeApi } from './util.js';
import { buildCardRows } from './break-cards.js';
import { previewOnTv } from '../app.js';

const IDENT_FIELDS = SETTINGS.filter((entry) => entry.ident);
// Generated bump-ins and bump-outs (core/interstitials.js generatedBumpers).
export const BUMP_FIELDS = SETTINGS.filter((entry) => entry.bump);
// Generated network promos (core/interstitials.js generatedPromoFor).
export const PROMO_FIELDS = SETTINGS.filter((entry) => entry.promo);
// The sign-off & sign-on card's rows (docs/design/19 §9).
export const SIGNOFF_FIELDS = SETTINGS.filter((entry) => entry.signoff);

/**
 * The channels a preview can show, in number order.
 * @returns {Array<object>} The channels.
 */
function previewChannels() {
  return [...(S.config.channels || [])].sort((a, b) => a.number - b.number);
}

/**
 * How many station IDs of its own a channel has in the pool (any that name it or every channel).
 * The generated one airs only when none of them fits the moment.
 * @param {object} ch The channel config.
 * @returns {number} The count.
 */
export function ownStationIdCount(ch) {
  const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
  return pool.filter((e) => e.type === 'channelId' && (e.channelAffinity === 'any' || e.channelAffinity === ch.number)).length;
}

/**
 * Appends the rows for every generated-ID setting to `host`, a heading before each group.
 * @param {HTMLElement} host The rows container.
 * @param {Function} rowFor Builds one entry's row.
 * @param {Array<object>} [entries=IDENT_FIELDS] The entries to lay out.
 */
function appendGroupedRows(host, rowFor, entries = IDENT_FIELDS) {
  IDENT_GROUPS.forEach(([group, label]) => {
    const inGroup = entries.filter((entry) => entry.group === group);
    if (!inGroup.length) return;
    const heading = document.createElement('div');
    heading.className = 'channel-option-group-title station-ident-group';
    heading.textContent = label.toUpperCase();
    host.appendChild(heading);
    inGroup.forEach((entry) => host.appendChild(rowFor(entry)));
  });
}

/**
 * A CHOOSE… button that puts a picked image's path into a text control and fires its change.
 * @param {HTMLInputElement} input The path field.
 * @returns {HTMLButtonElement} The button.
 */
function imagePickButton(input) {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'CHOOSE…' });
  button.addEventListener('click', async () => {
    const picked = await safeApi('Opening the file picker', () => window.api.selectImage());
    if (!picked) return;
    input.value = picked;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  return button;
}

/**
 * A "Start from a look" row: picking one hands its settings to `apply` and puts the picker back.
 * @param {Function} apply Called with the look ({ id, label, values }).
 * @returns {HTMLElement} The row.
 */
function lookPickerRow(apply) {
  const select = document.createElement('select');
  select.appendChild(new Option('Choose a look…', ''));
  IDENT_LOOKS.forEach((look) => select.appendChild(new Option(look.label, look.id)));
  select.addEventListener('change', () => {
    const look = IDENT_LOOKS.find((l) => l.id === select.value);
    select.value = '';
    if (look) apply(look);
  });
  return SettingRow({
    key: 'station-ident-look',
    label: 'Start from a look',
    control: select,
    help: 'Sets everything below at once, from a period look: change any of it afterwards. Undo puts it back.',
    synonyms: 'look preset theme retro cable box public access 80s 90s neon modern',
  });
}

/**
 * Writes a look as a channel's or block's own settings (each stored the way its override row stores it).
 * @param {object} owner The channel or block.
 * @param {object} look The look.
 */
function applyLookToOwner(owner, look) {
  const own = { ...(owner.stationIdAuto || {}) };
  Object.entries(look.values).forEach(([key, value]) => {
    const entry = settingById(IDENT_SETTINGS[key]);
    if (entry) own[key] = toOverride(entry, value);
  });
  owner.stationIdAuto = own;
  commitOwnerFields(owner, ['stationIdAuto'], { label: `Station ID look: ${look.label}` });
}

// ---------- The preview ----------

/**
 * A live preview of one channel's generated station ID in `frame`, replayed on a loop while it is on screen.
 * @param {HTMLElement} frame The 16:9 preview frame.
 * @param {Function} [blockOf] Returns the block whose own settings apply, or null.
 * @returns {{show: Function, replay: Function}} show(ch) points it at a channel and plays it;
 *   replay() plays it again with the current settings.
 */
function createPreview(frame, blockOf = () => null) {
  let channel = null;
  let loopTimer = null;
  let seed = Date.now();
  const play = () => {
    clearTimeout(loopTimer);
    frame.replaceChildren();
    if (!channel) {
      frame.appendChild(Object.assign(document.createElement('div'), { className: 'si-off-sample', textContent: 'Add a channel to see a preview.' }));
      return;
    }
    const ident = resolveStationIdent(channel, S.config, seed, blockOf());
    const durationMs = channelIdTextDurationS(channel, blockOf()) * 1000;
    if (ident.style === 'bar') {
      const bar = document.createElement('div');
      bar.className = 'si-bar-sample';
      bar.append(Object.assign(document.createElement('b'), { textContent: "YOU'RE WATCHING" }), document.createTextNode(identText({ ...ident, title: '{channel}' }, channel, viewNow()).title));
      frame.appendChild(bar);
    } else if (ident.style === 'off') {
      frame.appendChild(Object.assign(document.createElement('div'), { className: 'si-off-sample', textContent: 'Nothing airs at station ID time.' }));
    } else {
      const host = document.createElement('div');
      frame.appendChild(host);
      drawStationIdent(host, ident, channel, { durationMs, elapsedMs: 0, atMs: viewNow(), placed: savedOverlayLayout('station-ident-spot') });
    }
    // Plays again after a short pause, while the frame is still on screen.
    loopTimer = setTimeout(() => {
      if (!frame.isConnected) return;
      if (frame.offsetParent === null) { loopTimer = setTimeout(play, 1500); return; }
      seed = Date.now();
      play();
    }, durationMs + 1500);
  };
  return {
    show(ch) { channel = ch; seed = Date.now(); play(); },
    replay() { seed = Date.now(); play(); },
  };
}

/**
 * The preview frame with REPLAY and PREVIEW ON TV, for a channel or block page.
 * @param {object} ch The channel config.
 * @param {Function} [blockOf] Returns the block whose own settings apply, or null.
 * @returns {{col: HTMLElement, preview: object}} The column element and its preview.
 */
function previewColumn(ch, blockOf) {
  const col = document.createElement('div');
  col.className = 'station-ident-preview-col';
  const frame = document.createElement('div');
  frame.className = 'station-ident-preview-frame';
  frame.setAttribute('aria-label', 'Station ID preview');
  const actions = document.createElement('div');
  actions.className = 'station-ident-preview-actions';
  const replay = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'REPLAY' });
  const onTv = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'PREVIEW ON TV' });
  const live = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'LIVE EDITOR', title: 'Place the lower third or channel readout in the live overlay layout editor' });
  live.addEventListener('click', () => openStationIdentPlacement(ch));
  actions.append(replay, onTv, live);
  col.append(frame, actions);
  const preview = createPreview(frame, blockOf);
  replay.addEventListener('click', () => preview.replay());
  onTv.addEventListener('click', () => {
    previewOnTv({ channel: ch.number, atMs: viewNow(), banner: `GENERATED STATION ID — CH ${formatChannelNumber(ch.number)} — PRESS S TO RETURN`, interstitialId: STATION_IDENT_PREVIEW_ID });
  });
  return { col, preview };
}

/**
 * Opens the live overlay layout editor on the GENERATED STATION ID target (where a lower third or
 * channel readout sits), over a channel.
 * @param {?object} ch The channel to show it on, else the one playing.
 */
export async function openStationIdentPlacement(ch) {
  const { openLiveLogoBugEditor } = await import('./util.js');
  const { commitInPlace } = await import('../core/state.js');
  openLiveLogoBugEditor({
    getProfiles: () => (S.config.display && S.config.display.logoBugProfiles),
    setProfiles: (profiles) => {
      S.config.display = S.config.display || {};
      S.config.display.logoBugProfiles = profiles;
      commitInPlace({ type: 'settings.set', path: ['display', 'logoBugProfiles'], value: profiles }, { coalesce: 'display:logoBugProfiles' });
    },
    channelNumber: ch ? ch.number : null,
    initialTarget: 'station-ident-spot',
  });
}

// ---------- Box-wide panel ----------
const boxControls = new Map();
let boxBuilt = false;
let boxPreview = null;

/**
 * A box-wide row's control: a select, a switch, a number, a colour picker or a text field.
 * @param {object} entry The registry entry.
 * @returns {HTMLElement} The control (its id is the entry's id).
 */
function makeBoxControl(entry) {
  let control;
  if (entry.type === 'choice') {
    control = document.createElement('select');
    entry.choices.forEach(([value, label]) => control.appendChild(new Option(label, String(value))));
  } else {
    control = document.createElement('input');
    if (entry.type === 'switch') control.type = 'checkbox';
    else if (entry.type === 'number') {
      control.type = 'number';
      Object.assign(control, { min: entry.range.min, max: entry.range.max, step: entry.range.step });
    } else if (entry.format === 'color') control.type = 'color';
    else {
      control.type = 'text';
      control.placeholder = entry.format === 'image' ? 'No picture' : (entry.default || 'Blank');
    }
  }
  control.id = entry.id;
  return control;
}

/**
 * Reads a box-wide control's value for saving.
 * @param {object} entry The registry entry.
 * @param {HTMLElement} control Its control.
 * @returns {*} The value to save.
 */
function readBoxControl(entry, control) {
  if (entry.type === 'switch') return control.checked;
  if (entry.type === 'number') {
    const n = Number(control.value);
    if (control.value.trim() === '' || !Number.isFinite(n)) return entry.default;
    return Math.min(entry.range.max, Math.max(entry.range.min, n));
  }
  if (entry.type === 'choice') {
    const hit = entry.choices.find(([v]) => String(v) === control.value);
    return hit ? hit[0] : entry.default;
  }
  if (entry.format === 'color') return normalizeHexColor(control.value) || entry.default;
  return control.value;
}

/**
 * One box-wide row, wired to save through settings.set and redraw the preview.
 * @param {object} entry The registry entry.
 * @returns {HTMLElement} The row.
 */
function boxRow(entry) {
  const control = makeBoxControl(entry);
  control.addEventListener('change', () => {
    const value = readBoxControl(entry, control);
    if (entry.type === 'number') control.value = String(value);
    dispatch({ type: 'settings.set', path: entry.path, value }, { label: entry.label });
    if (boxPreview) boxPreview.replay();
  });
  boxControls.set(entry.id, control);
  const parts = [control];
  if (entry.type === 'number' && entry.range.unit) parts.push(Object.assign(document.createElement('span'), { className: 'setting-row-unit', textContent: entry.range.unit }));
  if (entry.format === 'image') parts.push(imagePickButton(control));
  return SettingRow({ key: entry.id, label: entry.label, control: parts, help: entry.help || '', dependsOn: entry.dependsOn || '', synonyms: entry.synonyms || '' });
}

/**
 * Builds the box-wide rows and the preview's controls once.
 * @param {HTMLElement} host The rows container.
 */
function buildBoxPanel(host) {
  host.appendChild(lookPickerRow((look) => {
    const cmds = Object.entries(look.values)
      .map(([key, value]) => [settingById(IDENT_SETTINGS[key]), value])
      .filter(([entry]) => entry)
      .map(([entry, value]) => ({ type: 'settings.set', path: entry.path, value }));
    dispatch(cmds, { label: `Station ID look: ${look.label}` });
    renderStationIdentPanel();
  }));
  appendGroupedRows(host, boxRow);
  const frame = document.getElementById('station-ident-preview');
  const pick = document.getElementById('station-ident-preview-channel');
  boxPreview = createPreview(frame);
  pick.addEventListener('change', () => boxPreview.show(previewChannels().find((c) => String(c.number) === pick.value) || null));
  document.getElementById('station-ident-replay').addEventListener('click', () => boxPreview.replay());
  const liveBtn = document.getElementById('station-ident-live-editor');
  if (liveBtn) liveBtn.addEventListener('click', () => openStationIdentPlacement(previewChannels().find((c) => String(c.number) === pick.value)));
  document.getElementById('station-ident-on-tv').addEventListener('click', () => {
    const ch = previewChannels().find((c) => String(c.number) === pick.value);
    if (ch) previewOnTv({ channel: ch.number, atMs: viewNow(), banner: `GENERATED STATION ID — CH ${formatChannelNumber(ch.number)} — PRESS S TO RETURN`, interstitialId: STATION_IDENT_PREVIEW_ID });
  });
  // Typing in a text field redraws the preview as you go (it saves on change).
  host.addEventListener('input', (event) => {
    if (event.target && event.target.type === 'text' && boxPreview) boxPreview.replay();
  });
  boxBuilt = true;
}

/**
 * Renders PROGRAMMING › STATION PROGRAMMING › GENERATED STATION IDS from the saved settings, building it the first time.
 */
export function renderStationIdentPanel() {
  const host = document.getElementById('station-ident-rows');
  if (!host) return;
  if (!boxBuilt) {
    buildBoxPanel(host);
    const bumpHost = document.getElementById('station-bump-rows');
    if (bumpHost) BUMP_FIELDS.forEach((entry) => bumpHost.appendChild(boxRow(entry)));
    const signoffHost = document.getElementById('station-signoff-rows');
    if (signoffHost) SIGNOFF_FIELDS.forEach((entry) => signoffHost.appendChild(boxRow(entry)));
    const promoHost = document.getElementById('station-promo-rows');
    if (promoHost) {
      PROMO_FIELDS.forEach((entry) => promoHost.appendChild(boxRow(entry)));
      promoHost.addEventListener('change', () => playPromoPreview());
      document.getElementById('station-promo-replay').addEventListener('click', () => playPromoPreview());
    }
  }
  [...IDENT_FIELDS, ...BUMP_FIELDS, ...PROMO_FIELDS, ...SIGNOFF_FIELDS].forEach((entry) => {
    const control = boxControls.get(entry.id);
    const value = boxValue(entry, S.config);
    if (entry.type === 'switch') control.checked = !!value;
    else if (entry.format === 'color') control.value = normalizeHexColor(value) || entry.default;
    else control.value = value == null ? '' : String(value);
  });
  syncSettingDependencies(host);
  ['station-bump-rows', 'station-promo-rows', 'station-signoff-rows'].forEach((id) => {
    const rows = document.getElementById(id);
    if (rows) syncSettingDependencies(rows);
  });
  // The preview's channel list: one with no station ID of its own first, since that's where it airs.
  const pick = document.getElementById('station-ident-preview-channel');
  const channels = previewChannels();
  const current = pick.value;
  pick.replaceChildren(...channels.map((ch) => new Option(
    `CH ${formatChannelNumber(ch.number)}${ch.name ? ` · ${ch.name}` : ''}${ownStationIdCount(ch) ? ' (has its own)' : ''}`,
    String(ch.number),
  )));
  const fallback = channels.find((ch) => !ownStationIdCount(ch)) || channels[0];
  pick.value = channels.some((ch) => String(ch.number) === current) ? current : (fallback ? String(fallback.number) : '');
  boxPreview.show(channels.find((ch) => String(ch.number) === pick.value) || null);
  playPromoPreview();
}

let promoTimer = null;

/**
 * Plays a generated network promo in the promos panel's preview frame, on the channel the station
 * ID preview shows, then again after a pause while the frame is on screen.
 */
function playPromoPreview() {
  const frame = document.getElementById('station-promo-preview');
  const pick = document.getElementById('station-ident-preview-channel');
  if (!frame || !pick) return;
  clearTimeout(promoTimer);
  const ch = previewChannels().find((c) => String(c.number) === pick.value);
  frame.replaceChildren();
  if (!ch) return;
  const now = viewNow();
  const secs = Number(boxValue(PROMO_FIELDS.find((e) => e.id === 'commercials-auto-promo-seconds'), S.config)) || 15;
  const host = document.createElement('div');
  frame.appendChild(host);
  showGeneratedPromo(ch, { entry: { generated: true, kind: 'promo' }, windowStart: now, windowEnd: now + secs * 1000 }, { sound: false, host, atMs: now });
  promoTimer = setTimeout(() => {
    if (frame.isConnected && frame.offsetParent !== null) playPromoPreview();
  }, secs * 1000 + 1500);
}

// ---------- Per-channel and per-block pages ----------

/**
 * Adds a CHOOSE… button to the picture override row, if `rows` has one.
 * @param {HTMLElement} rows The rows container.
 */
function addImagePickers(rows) {
  rows.querySelectorAll('.setting-row[data-override]').forEach((row) => {
    const entry = IDENT_FIELDS.find((e) => e.id === row.dataset.override);
    if (!entry || entry.format !== 'image') return;
    const input = row.querySelector('input[type="text"]');
    if (input) row.querySelector('.setting-row-control').appendChild(imagePickButton(input));
  });
}

/**
 * Builds the Station breaks cards for a channel or block (docs/design/18 §3.5-3.6): Station IDs &
 * trivia, the generated station ID (one-click looks, its grouped rows and a live preview), generated
 * bumpers and network promos.
 * @param {object} owner The channel or block config.
 * @param {HTMLElement} panelEl Where to draw.
 * @param {object} opts Options.
 * @param {string} opts.level 'channel' or 'block'.
 * @param {object} opts.ch The channel (the owner itself, or the block's channel).
 * @param {boolean} [opts.filter] Show only what the owner sets.
 * @param {Function} [opts.onChange] Called after each saved change.
 * @param {Function} opts.rebuild Redraws the whole panel (after a look is applied).
 */
function buildStationBreakCards(owner, panelEl, { level, ch, filter = false, onChange, rebuild }) {
  const channel = level === 'block' ? ch : null;
  buildCardRows(panelEl, owner, 'programming/stationbreaks', { level, channel, filter, onChange, skipCards: ['generated-id', 'bumpers', 'promos'] });
  const identEntries = filter ? IDENT_FIELDS.filter((e) => overrideValue(e, owner, level) !== undefined) : IDENT_FIELDS;
  if (identEntries.length) {
    const heading = document.createElement('div');
    heading.className = 'channel-option-group-title';
    heading.dataset.card = 'generated-id';
    heading.textContent = 'GENERATED STATION ID';
    panelEl.appendChild(heading);
    const editor = document.createElement('div');
    editor.className = 'station-ident-editor';
    const rows = document.createElement('div');
    rows.className = 'setting-rows';
    const { col, preview } = previewColumn(ch, level === 'block' ? () => owner : undefined);
    editor.append(rows, col);
    panelEl.appendChild(editor);
    if (!filter) {
      rows.appendChild(lookPickerRow((look) => {
        applyLookToOwner(owner, look);
        rebuild();
        if (onChange) onChange();
      }));
    }
    appendGroupedRows(rows, (entry) => OverrideRow(entry, owner, {
      level, channel, onChange: () => { preview.replay(); if (onChange) onChange(); },
    }), identEntries);
    addImagePickers(rows);
    preview.show(ch);
  }
  buildCardRows(panelEl, owner, 'programming/stationbreaks', { level, channel, filter, onChange, skipCards: ['ids-trivia', 'generated-id'] });
}

/**
 * Builds a channel's PROGRAMMING › STATION BREAKS page: a note when it has station IDs of its own, then
 * the Station breaks cards.
 * @param {object} ch The channel config.
 * @param {HTMLElement} panelEl The page body.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.filter] Show only what the channel sets.
 */
export function buildStationIdChannelPanel(ch, panelEl, opts = {}) {
  const note = document.createElement('div');
  note.className = 'panel-status';
  const own = ownStationIdCount(ch);
  note.textContent = own
    ? `This channel has ${own} station ID${own === 1 ? '' : 's'} of its own in the bumper & ad pool. A generated one airs only at a station ID slot where none of them fits.`
    : 'This channel has no station ID of its own in the bumper & ad pool, so it airs a generated one. Anything left on “Box default” follows PROGRAMMING › STATION BREAKS. A schedule block can set its own too (its STATION ID button).';
  panelEl.appendChild(note);
  buildStationBreakCards(ch, panelEl, {
    level: 'channel', ch, filter: !!opts.filter,
    rebuild: () => { panelEl.replaceChildren(); buildStationIdChannelPanel(ch, panelEl, opts); },
  });
}

/**
 * Builds a schedule block's Station breaks page in its SETTINGS panel (setup/block-settings.js): its
 * own station ID and trivia cadence, generated station ID look (a marathon's own ident), bumpers and
 * promos while it airs, over the channel's. Each row starts on "Channel setting".
 * @param {object} block The block config.
 * @param {HTMLElement} panelEl The panel to fill.
 * @param {object} ch The block's channel.
 * @param {Function} [onChange] Called after each saved change.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.filter] Show only what the block sets.
 */
export function buildStationIdBlockPanel(block, panelEl, ch, onChange, opts = {}) {
  panelEl.replaceChildren();
  const note = document.createElement('div');
  note.className = 'panel-status';
  note.textContent = 'While this block airs, its station IDs and trivia cards can run on their own schedule, and its generated station IDs can look different from the rest of the channel: a marathon’s own slogan, colours or jingle. Anything left on “Channel setting” follows the channel.';
  panelEl.appendChild(note);
  buildStationBreakCards(block, panelEl, {
    level: 'block', ch, filter: !!opts.filter, onChange,
    rebuild: () => buildStationIdBlockPanel(block, panelEl, ch, onChange, opts),
  });
}
