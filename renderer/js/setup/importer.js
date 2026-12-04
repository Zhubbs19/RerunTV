// setup › LIBRARY › IMPORT (docs/design/20 C12): one guided flow for adding media. Point it at a folder;
// it scans it into the library (step 2), sorts what it found into groups (3), lists what needs tidying
// (4), fills details from the files' own .nfo and tags (5), plans the analysis (6), files the ads,
// bumpers, station IDs and promos into the pool (7) and suggests channels (8). Step 9 applies all of it:
// the catalogue changes, then the channels and pool as one undo step. Nothing on disk is moved or
// renamed, and nothing airs until APPLY.
//
// The decisions are library/importer.js (pure); this file asks, shows and applies.
import { S, dispatch, viewNow } from '../core/state.js';
import { freshChannel, nextChannelNumber } from '../core/channels.js';
import { basename, formatDuration, plural, randomInterstitialId } from '../core/util.js';
import { querySchedule } from '../core/schedule-query.js';
import { Button, EmptyState } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { alertDialog } from './dialogs.js';
import { beginTask } from './tasks.js';
import { renderChannelList } from './channels.js';
import { safeApi } from './util.js';
import { call, probeDurations, readItemDetails } from './library.js';
import { acceptGroup, suggestGroups } from '../library/tagging.js';
import { adEntriesFromImport, findCleanup, importCommands, importKind, suggestChannels } from '../library/importer.js';
import { kickAnalysisQueue } from '../library/analysis-queue.js';

// About how long the analysis of one file takes (fades and credits, then its fingerprint), for the
// step 6 estimate.
const ANALYSE_SECONDS_PER_FILE = 35;
// One of each kind, for counts (plural() adds the s).
const KIND_LABELS = {
  episode: 'episode', movie: 'movie', short: 'short', music: 'music video', commercial: 'commercial',
  bumper: 'bumper', stationId: 'station ID', promo: 'promo', other: 'other file',
};
const AD_TYPE_LABELS = { commercial: 'Commercial', adBreakIn: 'Bump in', adBreakOut: 'Bump out', channelId: 'Station ID', promo: 'Promo' };
// Findings left out of channels unless ticked back in.
const LEAVE_OUT_BY_DEFAULT = new Set(['extra']);

// What the flow knows; null until a folder has been scanned.
const I = {
  busy: false,
  root: null,
  items: [],
  groups: [],
  groupPick: new Set(),
  findings: [],
  skip: new Set(),
  ads: [],
  adPick: new Set(),
  channels: [],
  channelPick: new Set(),
  names: new Map(),
  analyse: null,
  details: { read: 0, found: 0 },
  applied: null,
  error: '',
};

/**
 * The box's import settings, with defaults.
 * @returns {object} `{ suggestChannels, minEpisodes, autoAnalyse }`.
 */
function prefs() {
  const p = (S.config && S.config.import) || {};
  return {
    suggestChannels: p.suggestChannels !== false,
    minEpisodes: Number.isFinite(Number(p.minEpisodes)) && Number(p.minEpisodes) >= 1 ? Number(p.minEpisodes) : 13,
    autoAnalyse: ['now', 'overnight', 'never'].includes(p.autoAnalyse) ? p.autoAnalyse : 'overnight',
  };
}

/**
 * Starts over.
 */
function reset() {
  Object.assign(I, {
    root: null, items: [], groups: [], groupPick: new Set(), findings: [], skip: new Set(), ads: [], adPick: new Set(),
    channels: [], channelPick: new Set(), names: new Map(), analyse: null, details: { read: 0, found: 0 }, applied: null, error: '',
  });
}

/**
 * Works out the plan from the scanned items: groups, findings, ads and channel suggestions.
 */
function plan() {
  I.groups = suggestGroups(I.items);
  I.groupPick = new Set(I.groups.map((g) => g.key));
  I.findings = findCleanup(I.items);
  I.skip = new Set();
  I.findings.forEach((f) => {
    if (f.type === 'duplicate') f.ids.filter((id) => id !== f.keep).forEach((id) => I.skip.add(id));
    if (LEAVE_OUT_BY_DEFAULT.has(f.type)) f.ids.forEach((id) => I.skip.add(id));
  });
  const pool = (S.config.interstitials && S.config.interstitials.pool) || [];
  I.ads = adEntriesFromImport(I.items.filter((item) => !I.skip.has(item.id)), pool, randomInterstitialId);
  I.adPick = new Set(I.ads.map((a) => a.id));
  replanChannels();
  if (I.analyse == null) I.analyse = prefs().autoAnalyse;
}

/**
 * Channel suggestions again, after what's left out changed.
 */
function replanChannels() {
  const p = prefs();
  I.channels = p.suggestChannels ? suggestChannels(I.items, S.config, { minEpisodes: p.minEpisodes, skip: I.skip }) : [];
  I.channelPick = new Set(I.channels.map((c) => c.key));
}

/**
 * Steps 1–2: makes the folder a library location, scans it, reads lengths and the files' own details.
 * @param {string} folder The folder's path.
 * @returns {Promise<void>}
 */
async function importFolder(folder) {
  if (I.busy) return;
  I.busy = true;
  reset();
  const task = beginTask('IMPORTING…');
  try {
    I.root = await call('addRoot', { ref: folder, label: basename(folder) });
    task.update(`SCANNING ${basename(folder).toUpperCase()}…`);
    const summary = await call('scanRoot', { rootId: I.root.id });
    await probeDurations(summary.needsDuration, task);
    let index = await call('getIndex');
    const under = (ref) => String(ref).toLowerCase().startsWith(String(folder).toLowerCase());
    let items = Object.values(index.items || {}).filter((item) => under(item.ref) && !item.missing);
    I.details = await readItemDetails(items.filter((item) => item.local === undefined), task);
    index = await call('getIndex');
    items = Object.values(index.items || {}).filter((item) => under(item.ref) && !item.missing);
    I.items = items;
    plan();
  } catch (e) {
    I.error = e.message;
  } finally {
    task.end();
    I.busy = false;
    renderImporter();
  }
}

/**
 * Step 9: applies what's ticked: the catalogue's details first, then the channels and pool entries as
 * one undo step, and the analysis choice.
 * @returns {Promise<void>}
 */
async function applyImport() {
  if (I.busy || !I.items.length) return;
  I.busy = true;
  const task = beginTask('APPLYING IMPORT…');
  try {
    const byId = Object.fromEntries(I.items.map((item) => [item.id, item]));
    const updates = I.groups.filter((g) => I.groupPick.has(g.key)).flatMap((g) => acceptGroup(g, byId));
    if (updates.length) await call('applyItemUpdates', { updates });
    // The channels are planned again from the accepted details, so series names and order follow them.
    if (updates.length) {
      const index = await call('getIndex');
      const ids = new Set(I.items.map((item) => item.id));
      I.items = Object.values(index.items || {}).filter((item) => ids.has(item.id));
      const keep = new Set(I.channelPick);
      const before = I.channels.map((c) => c.key);
      replanChannels();
      I.channelPick = new Set(I.channels.map((c) => c.key).filter((key) => keep.has(key) || !before.includes(key)));
    }
    const chosen = I.channels.filter((c) => I.channelPick.has(c.key)).map((c) => ({ ...c, name: I.names.get(c.key) || c.name }));
    const used = new Set();
    const makeChannel = () => {
      const ch = freshChannel();
      let number = nextChannelNumber();
      while (used.has(number) || (S.config.channels || []).some((c) => c.number === number)) number += 1;
      used.add(number);
      ch.number = number;
      return ch;
    };
    const commands = importCommands({ channels: chosen, ads: I.ads.filter((a) => I.adPick.has(a.id)) }, { makeChannel, config: S.config, atMs: viewNow() });
    if (commands.length) dispatch(commands, { label: `Import ${basename(I.root.ref)}` });
    // Step 6: analysis, as chosen.
    if (I.analyse !== 'never') {
      const analysis = { ...(S.config.analysis || {}), newFiles: true, overnight: I.analyse === 'overnight' };
      dispatch([
        { type: 'settings.set', path: ['analysis', 'newFiles'], value: true },
        { type: 'settings.set', path: ['analysis', 'overnight'], value: analysis.overnight },
      ], { label: 'Analyse new files' });
      kickAnalysisQueue();
    }
    const added = commands.filter((c) => c.type === 'channel.insert').map((c) => c.channel.number);
    I.applied = {
      catalogued: updates.length, channels: added, extended: commands.filter((c) => c.type === 'channel.setFields').map((c) => c.channel),
      ads: commands.filter((c) => c.type === 'item.insert').length,
    };
    renderChannelList();
  } catch (e) {
    I.error = e.message;
  } finally {
    task.end();
    I.busy = false;
    renderImporter();
  }
}

/**
 * A checkbox with a label.
 * @param {boolean} checked Ticked.
 * @param {Function} onChange Called with the new value.
 * @param {string} label The text.
 * @returns {HTMLElement} The label element.
 */
function tick(checked, onChange, label) {
  const box = h('input', { attrs: { type: 'checkbox' } });
  box.checked = checked;
  box.addEventListener('change', () => onChange(box.checked));
  return h('label', { className: 'import-tick' }, box, h('span', { text: ` ${label}` }));
}

/**
 * A step's heading.
 * @param {number} n The step number.
 * @param {string} title What it is.
 * @param {string} [summary] One line under it.
 * @returns {HTMLElement} The heading.
 */
function stepHead(n, title, summary = '') {
  return h('div', { className: 'import-step-head' },
    h('strong', { text: `${n}. ${title}` }),
    summary ? h('span', { className: 'library-reason', text: ` ${summary}` }) : null);
}

/**
 * The first few programs a new channel airs, for the review step.
 * @param {number} number The channel's number.
 * @returns {string} Titles in order.
 */
function firstPrograms(number) {
  const ch = (S.config.channels || []).find((c) => c.number === number);
  if (!ch) return '';
  try {
    const from = viewNow();
    const result = querySchedule(ch, from, from + 3 * 3600 * 1000, { breaks: false, offAir: false });
    return result.programs.filter((e) => e.file).slice(0, 4).map((e) => e.file.title || basename(e.file.path)).join(' · ');
  } catch (e) {
    return '';
  }
}

/**
 * Draws the IMPORT page.
 */
export function renderImporter() {
  const root = document.getElementById('library-import-root');
  if (!root) return;
  root.replaceChildren();
  if (!window.api || typeof window.api.libraryCall !== 'function') {
    root.appendChild(EmptyState({ message: 'Media can only be imported on the host computer.' }));
    return;
  }
  // 1. Where
  root.appendChild(stepHead(1, 'Where', I.root ? I.root.ref : 'A folder or a drive; it becomes a library location.'));
  root.appendChild(h('div', { className: 'library-actions' },
    Button({
      label: I.root ? 'IMPORT ANOTHER FOLDER' : 'CHOOSE A FOLDER…', disabled: I.busy,
      onPress: async () => {
        const folder = await safeApi('Opening the folder picker', () => window.api.selectFolder());
        if (folder) importFolder(folder);
      },
    }),
    I.root ? Button({ label: 'START OVER', disabled: I.busy, onPress: () => { reset(); renderImporter(); } }) : null));
  if (I.error) root.appendChild(h('p', { className: 'panel-status library-note text-error', text: I.error, attrs: { role: 'alert' } }));
  if (!I.root || !I.items.length) {
    if (I.root && !I.busy) root.appendChild(EmptyState({ message: 'No video files were found in that folder.' }));
    return;
  }

  if (I.applied) {
    const a = I.applied;
    root.appendChild(stepHead(9, 'Done', 'Undo takes the channels and ads back in one step.'));
    const lines = [
      `${plural(I.items.length, 'file')} catalogued; details accepted for ${plural(a.catalogued, 'file')}.`,
      a.channels.length ? `New channels: ${a.channels.map((n) => `CH ${n}`).join(', ')}.` : 'No new channels.',
      a.extended.length ? `New episodes added to ${a.extended.map((n) => `CH ${n}`).join(', ')}.` : '',
      a.ads ? `${plural(a.ads, 'ad')} added to the pool.` : '',
      I.analyse === 'never' ? '' : `Analysis ${I.analyse === 'overnight' ? 'runs overnight' : 'has started'} in the background.`,
    ].filter(Boolean);
    lines.forEach((line) => root.appendChild(h('p', { className: 'panel-status library-note', text: line })));
    a.channels.forEach((n) => {
      const first = firstPrograms(n);
      if (first) root.appendChild(h('p', { className: 'library-reason', text: `CH ${n} from now: ${first}` }));
    });
    return;
  }

  // 2. Scan
  const kinds = new Map();
  I.items.forEach((item) => { const k = importKind(item).kind || 'other'; kinds.set(k, (kinds.get(k) || 0) + 1); });
  root.appendChild(stepHead(2, 'Scan', `${plural(I.items.length, 'file')}: ${[...kinds].map(([k, c]) => plural(c, KIND_LABELS[k] || k)).join(', ')}.`));

  // 3. What is it
  root.appendChild(stepHead(3, 'What is it', I.groups.length ? 'One decision per series or folder. Untick a group to leave its details as they are.' : 'Every file already has the details its name and length can tell.'));
  I.groups.forEach((g) => {
    const fields = Object.entries(g.fields).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' · ');
    root.appendChild(h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-groups' } },
      tick(I.groupPick.has(g.key), (on) => { if (on) I.groupPick.add(g.key); else I.groupPick.delete(g.key); }, `${g.label} · ${plural(g.itemIds.length, 'file')}`),
      fields ? h('span', { className: 'library-reason', text: ` ${fields}` }) : null));
  });

  // 4. Clean up
  root.appendChild(stepHead(4, 'Clean up', I.findings.length ? 'Ticked files are left out of channels and the ad pool; they stay in the catalogue.' : 'Nothing to tidy.'));
  const nameOf = (id) => { const item = I.items.find((x) => x.id === id); return item ? basename(item.ref) : id; };
  I.findings.forEach((f) => {
    const row = h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-cleanup' } }, h('span', { text: `${f.reason}.` }));
    if (f.type === 'duplicate' || f.type === 'extra' || f.type === 'odd') {
      f.ids.forEach((id) => row.appendChild(tick(I.skip.has(id), (on) => {
        if (on) I.skip.add(id); else I.skip.delete(id);
        replanChannels();
        renderImporter();
      }, `leave out ${nameOf(id)}${f.keep === id ? ' (the copy kept)' : ''}`)));
    } else if (f.ids.length) {
      row.appendChild(h('span', { className: 'library-reason', text: ` ${f.ids.map(nameOf).join(', ')}` }));
    }
    root.appendChild(row);
  });

  // 5. Details
  root.appendChild(stepHead(5, 'Details', I.details.found
    ? `${plural(I.details.found, 'file')} had details of their own (.nfo files or tags); they fill titles, episodes and ratings where a file has none.`
    : 'Titles come from the file names; no .nfo files or tags were found.'));

  // 6. Analyse
  const toRead = I.items.filter((item) => !I.skip.has(item.id) && item.duration > 0).length;
  const hours = Math.max(1, Math.round((toRead * ANALYSE_SECONDS_PER_FILE) / 3600));
  const pick = h('select', { attrs: { id: 'import-analyse-choice', 'aria-label': 'Analyse' } });
  [['overnight', 'Overnight'], ['now', 'Right away, in the background'], ['never', 'Not now']].forEach(([v, l]) => pick.appendChild(new Option(l, v)));
  pick.value = I.analyse;
  pick.addEventListener('change', () => { I.analyse = pick.value; });
  root.appendChild(stepHead(6, 'Analyse', `Fades, chapters, intros and credits for ${plural(toRead, 'file')}: about ${plural(hours, 'hour')} of background reading.`));
  root.appendChild(h('div', { className: 'library-actions' }, pick));

  // 7. Ads and interstitials
  root.appendChild(stepHead(7, 'Ads and interstitials', I.ads.length ? `${plural(I.ads.length, 'file')} for the ad pool, with a guessed category and decade.` : 'No commercials, bumpers, station IDs or promos found.'));
  I.ads.forEach((a) => root.appendChild(h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-ads' } },
    tick(I.adPick.has(a.id), (on) => { if (on) I.adPick.add(a.id); else I.adPick.delete(a.id); },
      `${AD_TYPE_LABELS[a.type] || a.type} · ${basename(a.file.path)} · ${formatDuration(a.file.duration)}${a.category ? ` · ${a.category}` : ''}${a.era ? ` · ${a.era}` : ''}`))));

  // 8. Channels
  root.appendChild(stepHead(8, 'Channels', I.channels.length ? 'Tick the ones to create; rename them here.' : (prefs().suggestChannels ? 'No series has enough episodes for its own channel yet.' : 'Suggesting channels is off.')));
  I.channels.forEach((c) => {
    const name = h('input', { className: 'title-row-input', attrs: { type: 'text', value: I.names.get(c.key) || c.name, 'aria-label': 'Channel name' } });
    name.addEventListener('change', () => I.names.set(c.key, name.value.trim() || c.name));
    root.appendChild(h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-channels' } },
      tick(I.channelPick.has(c.key), (on) => { if (on) I.channelPick.add(c.key); else I.channelPick.delete(c.key); },
        c.addTo != null ? `Add ${plural(c.files.length, 'new file')} to CH ${c.addTo}` : `New channel · ${plural(c.files.length, 'program')}`),
      c.addTo != null ? h('span', { className: 'library-reason', text: ` ${c.name}` }) : name));
  });

  // 9. Review and apply
  root.appendChild(stepHead(9, 'Apply', 'Catalogue details, channels and ads together. Channels and ads are one undo step.'));
  root.appendChild(h('div', { className: 'library-actions' },
    Button({ label: 'APPLY IMPORT', variant: 'primary', disabled: I.busy, onPress: () => applyImport().catch((e) => alertDialog(e.message)) })));
}

document.querySelector('.setup-subtab-btn[data-subtab="libraryimport"]')?.addEventListener('click', () => renderImporter());

export const __test = { I, plan, reset, importFolder, applyImport };
