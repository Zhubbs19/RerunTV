// PROGRAMMING tab: the shared interstitials pool (commercial bumpers,
// station IDs, trivia facts, "up next" video idents — tagged by
// type/channel/block affinity) plus the box-wide commercials interval and
// auto-standby settings. renderer/js/interstitials.js does the actual
// deterministic selection at playback time; this module is setup-side only.
// The Interactive Show & Ad Flow Builder used to live at the end of this
// file too — split out to setup-interstitials-flowbuilder.js since it's a
// self-contained subsystem (own timeline canvas, own simulator) with almost
// no coupling to the pool/preset/standby UI here beyond the shared
// labeledField() helper (exported below for that file to reuse).
import { START_RULES } from '../core/schedule.js';
import { formatChannelNumber, getChannel, newInterstitialPoolEntry, parseChannelNumber, parseMediaRef, sortedChannels, tryGetDisplayName } from '../core/channels.js';
import { cloneJson } from '../core/commands.js';
import {
  commercialsIntervalEl, commercialsNoRepeatEl, bumpersNoRepeatEl, interstitialsNoRepeatEl, interstitialsAddEntryBtn, interstitialsAddFolderBtn,
  interstitialsBulkBarEl, interstitialsBulkChannelApplyBtn, interstitialsBulkChannelSelectEl,
  interstitialsBulkCountEl, interstitialsBulkRemoveBtn, interstitialsBulkSelectAllBtn, interstitialsBulkTagApplyBtn,
  interstitialsBulkTagInputEl, interstitialsBulkToggleBtn, interstitialsDetailEl,
  interstitialsFilterChannelEl, interstitialsFilterTypeEl, interstitialsListEl, interstitialsSearchEl,
  preemptionWindowsEditorEl, presetsAddBtn, presetsDetailEl, presetsListEl, presetsSearchEl,
  standbyEnabledEl, standbyIntervalEl, player,
} from '../core/dom.js';
import { blockPickerLabel } from './schedule.js';
import {
  attachTagAutocomplete, buildBreakpointTrack, buildDeadTagWarning, buildMediaThumbnail, buildPreemptionWindowsEditor,
  emptyState, parsePositiveInt, probeDuration, probeDurationForEntry, showScanStatus, hideScanStatus, hideScanStatusAfter, safeApi,
} from './util.js';
import { S, commitConfigPatch, commitInPlace, commitItemEdit, dispatch, viewNow } from '../core/state.js';
import { renderFormatsPanel } from './formats.js';
import { AIRS_LEVELS, airsLabel, entryAirs } from '../core/ad-weights.js';
import { TRAFFIC_CATEGORIES, TRAFFIC_RATINGS } from '../core/traffic.js';
import { boxDayparts } from '../core/dayparts.js';
import {
  buildProviderSelect, ensureMediaSourceProvidersLoaded, getMediaSourceProviders, pickFolderRefForProvider,
} from './media-sources.js';
import { alertDialog, confirmDialog } from './dialogs.js';
import { basenameNoExt, debounce, formatDuration } from '../core/util.js';
import { filesNeedingMarks, findFades, hasMidShowBreaks, matchSeriesMarks, speedsUpCredits } from '../library/break-marks.js';
import { localPathOf } from '../library/local-metadata.js';
import { analysisQueueStatus, analysisStatusText, analysingNewFiles, kickAnalysisQueue } from '../library/analysis-queue.js';
import { beginTask } from './tasks.js';
import { addJob, finishJob, updateJob } from '../library/jobs.js';
import { MenuButton } from '../ui/menu.js';
import { renderProgramFitPanel } from './program-fit.js';
import { renderStationIdentPanel } from './station-ident.js';

// ---------- Media sources (import bumpers/ads from a plugin folder) ----------
// Mirrors setup-channels.js's own CHOOSE SOURCE flow (addPluginSourceToChannel)
// — same three-tier folder-picker fallback (a plugin's own renderer-side
// picker, else its pickFolder verb, else a plain text prompt), same
// scan/probe dance — but feeding the shared interstitials pool instead of
// one channel's files, and (pickSingleFileFromProvider below) letting a
// single bumper/ad/promo entry point at exactly one plugin-sourced file
// instead of only ever a local one.
// The provider list, its fetch and the folder picker are shared with channels.js (media-sources.js).
ensureMediaSourceProvidersLoaded(() => {
  renderMediaSourceImportControl();
  // Re-render so already-drawn entries pick up the IMPORT FROM SOURCE option.
  // The provider list can arrive before the config has loaded at boot.
  if (S.config && S.config.interstitials) renderInterstitialsList();
});

/**
 * A breadcrumb-free "pick one" list — unlike a channel's folder scan (which
 * wants every file), a single bumper/ad/promo slot wants exactly one, so a
 * folder with more than one match needs a way to choose among them. Reuses
 * the app's own confirm-dialog/folder-row CSS classes (setup.css) for visual
 * consistency with a media-source plugin's own breadcrumb picker.
 * @param {string[]} refs The candidate media refs.
 * @param {string[]} labels A display label per ref.
 * @returns {Promise<?string>} The chosen ref, or null when cancelled.
 */
function pickOneFromList(refs, labels) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-dialog';
    const box = document.createElement('div');
    box.className = 'confirm-dialog-box';
    overlay.appendChild(box);

    const title = document.createElement('div');
    title.className = 'confirm-dialog-title';
    title.textContent = 'CHOOSE A FILE';
    box.appendChild(title);

    const list = document.createElement('div');
    list.style.maxHeight = '40vh';
    list.style.overflowY = 'auto';
    list.style.margin = '0.5rem 0';
    box.appendChild(list);

    refs.forEach((ref, i) => {
      const row = document.createElement('div');
      row.className = 'folder-row';
      row.style.cursor = 'pointer';
      const nameEl = document.createElement('span');
      nameEl.className = 'folder-row-path';
      nameEl.textContent = labels[i];
      row.appendChild(nameEl);
      row.addEventListener('click', () => close(ref));
      list.appendChild(row);
    });

    const actions = document.createElement('div');
    actions.className = 'confirm-dialog-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn';
    cancelBtn.textContent = 'CANCEL';
    cancelBtn.addEventListener('click', () => close(null));
    actions.appendChild(cancelBtn);
    box.appendChild(actions);

    let closed = false;
    function close(result) {
      if (closed) return;
      closed = true;
      overlay.remove();
      resolve(result);
    }
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(null); });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(null); } });

    document.body.appendChild(overlay);
    cancelBtn.focus();
  });
}

/**
 * Scans a plugin folder for a SINGLE bumper/ad/promo slot — auto-picks if
 * only one file matched, otherwise shows pickOneFromList above. Returns
 * {path, source, duration, title?} (same shape a channel's own file entry
 * uses) or null if the user cancelled anywhere along the way.
 * @param {string} providerId The media-source provider's id.
 * @returns {Promise<?object>} The picked file entry, or null.
 */
async function pickSingleFileFromProvider(providerId) {
  const folderRef = await pickFolderRefForProvider(providerId);
  if (!folderRef) return null;
  showScanStatus('SCANNING…');
  let refs;
  try {
    refs = await window.api.scanFolder(providerId, folderRef);
  } catch (err) {
    showScanStatus(`COULDN'T REACH THAT SOURCE: ${(err && err.message) || 'unknown error'}`);
    hideScanStatusAfter(3000);
    return null;
  }
  hideScanStatus();
  if (!refs || !refs.length) {
    await alertDialog({ title: 'NO FILES FOUND', message: 'That folder had no playable video files.' });
    return null;
  }
  let chosenRef = refs[0];
  if (refs.length > 1) {
    const labels = await Promise.all(refs.map(async (ref) => {
      const rawRef = parseMediaRef(ref).ref;
      const name = await tryGetDisplayName(providerId, rawRef);
      return name || basenameNoExt(rawRef);
    }));
    chosenRef = await pickOneFromList(refs, labels);
    if (!chosenRef) return null;
  }
  const rawRef = parseMediaRef(chosenRef).ref;
  const [duration, title] = await Promise.all([
    probeDurationForEntry(providerId, rawRef),
    tryGetDisplayName(providerId, rawRef),
  ]);
  return { path: chosenRef, source: providerId, duration, ...(title ? { title } : {}) };
}

/**
 * Asked once per bulk import (a whole folder's worth, local or plugin-
 * sourced) rather than per file — lets the whole batch land pre-tagged
 * with a channel affinity/type/tag instead of importing everything as
 * generic ANY-CHANNEL commercials and then having to bulk-select and
 * bulk-apply those same three things afterward via the SELECT ENTRIES
 * toolbar below. Returns null if cancelled, in which case the caller
 * should abort the import entirely rather than falling back to defaults —
 * cancelling here means "I didn't mean to import this batch," not "use
 * plain defaults."
 * @param {number} count How many files are being imported (shown in the title).
 * @returns {Promise<?object>} `{ type, channelAffinity, contentTags }` for every new entry, or null when cancelled.
 */
async function promptBatchImportOptions(count) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-dialog';
    const box = document.createElement('div');
    box.className = 'confirm-dialog-box';
    overlay.appendChild(box);

    const title = document.createElement('div');
    title.className = 'confirm-dialog-title';
    title.textContent = `IMPORT ${count} FILE${count === 1 ? '' : 'S'}`;
    box.appendChild(title);

    const body = document.createElement('div');
    body.className = 'panel-body';
    body.style.flexDirection = 'column';
    body.style.alignItems = 'stretch';
    box.appendChild(body);

    const typeRow = document.createElement('div');
    typeRow.className = 'panel-interval';
    const typeLabel = document.createElement('span');
    typeLabel.textContent = 'TYPE (APPLIED TO ALL)';
    const typeSelect = document.createElement('select');
    typeSelect.className = 'block-hour-select';
    INTERSTITIAL_TYPE_DEFS.filter((d) => d.contentKind === 'video').forEach((d) => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = d.label;
      typeSelect.appendChild(opt);
    });
    typeSelect.value = 'commercial';
    typeRow.appendChild(typeLabel);
    typeRow.appendChild(typeSelect);
    body.appendChild(typeRow);

    const chRow = document.createElement('div');
    chRow.className = 'panel-interval';
    const chLabel = document.createElement('span');
    chLabel.textContent = 'CHANNEL (APPLIED TO ALL)';
    const chSelect = document.createElement('select');
    chSelect.className = 'block-hour-select';
    const anyOpt = document.createElement('option');
    anyOpt.value = 'any';
    anyOpt.textContent = 'ANY CHANNEL';
    chSelect.appendChild(anyOpt);
    sortedChannels().forEach((c) => {
      const opt = document.createElement('option');
      opt.value = String(c.number);
      opt.textContent = `CH ${c.number}${c.name ? ' — ' + c.name : ''}`;
      chSelect.appendChild(opt);
    });
    chRow.appendChild(chLabel);
    chRow.appendChild(chSelect);
    body.appendChild(chRow);

    const tagRow = document.createElement('div');
    tagRow.className = 'panel-interval';
    const tagLabel = document.createElement('span');
    tagLabel.textContent = 'TAG (OPTIONAL, APPLIED TO ALL)';
    const tagInput = document.createElement('input');
    tagInput.type = 'text';
    tagInput.className = 'title-row-input';
    tagInput.placeholder = 'e.g. halloween';
    tagRow.appendChild(tagLabel);
    tagRow.appendChild(tagInput);
    body.appendChild(tagRow);

    const actions = document.createElement('div');
    actions.className = 'confirm-dialog-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn';
    cancelBtn.textContent = 'CANCEL';
    const importBtn = document.createElement('button');
    importBtn.className = 'btn btn-primary';
    importBtn.textContent = 'IMPORT';
    actions.appendChild(cancelBtn);
    actions.appendChild(importBtn);
    box.appendChild(actions);

    let closed = false;
    function close(result) {
      if (closed) return;
      closed = true;
      overlay.remove();
      resolve(result);
    }
    cancelBtn.addEventListener('click', () => close(null));
    importBtn.addEventListener('click', () => {
      const channelAffinity = chSelect.value === 'any' ? 'any' : parseChannelNumber(chSelect.value);
      const tag = tagInput.value.trim().toLowerCase();
      close({ type: typeSelect.value, channelAffinity, contentTags: tag ? [tag] : [] });
    });
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(null); });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(null); } });

    document.body.appendChild(overlay);
    importBtn.focus();
  });
}

/**
 * Bulk pool import — the plugin-sourced counterpart to the existing
 * interstitialsAddFolderBtn (local-only, unchanged). Adds every video file
 * in the chosen folder as its own pool entry, same as scanning a local
 * folder already does.
 * @param {string} providerId The media-source provider's id.
 * @returns {Promise<void>}
 */
async function importPoolFromProvider(providerId) {
  const folderRef = await pickFolderRefForProvider(providerId);
  if (!folderRef) return;
  showScanStatus('SCANNING…');
  let refs;
  try {
    refs = await window.api.scanFolder(providerId, folderRef);
  } catch (err) {
    showScanStatus(`COULDN'T REACH THAT SOURCE: ${(err && err.message) || 'unknown error'}`);
    hideScanStatusAfter(3000);
    return;
  }
  if (!refs || !refs.length) {
    showScanStatus('NO VIDEO FILES FOUND IN THAT FOLDER');
    hideScanStatusAfter(2500);
    return;
  }
  hideScanStatus();
  const options = await promptBatchImportOptions(refs.length);
  if (!options) return;
  const added = [];
  for (let i = 0; i < refs.length; i++) {
    showScanStatus(`PROBING ${i + 1} / ${refs.length}…`);
    const rawRef = parseMediaRef(refs[i]).ref;
    // eslint-disable-next-line no-await-in-loop
    const [duration, title] = await Promise.all([
      probeDurationForEntry(providerId, rawRef),
      tryGetDisplayName(providerId, rawRef),
    ]);
    added.push(newInterstitialPoolEntry({
      file: { path: refs[i], source: providerId, duration, ...(title ? { title } : {}) },
      type: options.type,
      channelAffinity: options.channelAffinity,
      contentTags: options.contentTags,
    }));
  }
  hideScanStatus();
  addPoolEntries(added);
  renderInterstitialsList();
}

/**
 * Small select inserted right after the existing (local-only) ADD FOLDER
 * button — only exists once at least one media-source provider is active,
 * same "don't show it if there's nothing to show" rule buildChooseSourceControl
 * (setup-channels.js) already follows for the per-channel equivalent.
 */
function renderMediaSourceImportControl() {
  const existing = document.getElementById('interstitials-source-select');
  if (existing) existing.remove();
  if (!getMediaSourceProviders().length || !interstitialsAddFolderBtn) return;
  const select = buildProviderSelect({
    id: 'interstitials-source-select',
    title: 'IMPORT FROM SOURCE',
    leadingOptions: [{ value: '', text: 'IMPORT FROM SOURCE…' }],
    onPick: importPoolFromProvider,
  });
  interstitialsAddFolderBtn.insertAdjacentElement('afterend', select);
}

/**
 * The display label for a pool entry's file.
 * A plugin-sourced entry.file/entry.bgFile carries a resolved `title` when
 * its provider implements getDisplayName (pickSingleFileFromProvider above)
 * — falls back to basenameNoExt(path) same as a local file, which for an
 * opaque provider ref (a Drive file id, a Jellyfin item id) with no title
 * resolved would otherwise show the raw ref string.
 * @param {object} file A pool entry's `file` or `bgFile`.
 * @returns {string} The label to show.
 */
function interstitialFileLabel(file) {
  return file.title || basenameNoExt(file.path);
}

/**
 * A small "IMPORT FROM SOURCE" select dropped next to CHOOSE FILE/CHOOSE
 * BACKGROUND CLIP — only ever built when at least one provider is active
 * (callers already check getMediaSourceProviders().length first). Kept as
 * its own <select> rather than folding into the CHOOSE FILE button itself,
 * same reasoning buildChooseSourceControl (setup-channels.js) has for a
 * channel's own folder picker: a single control can't be "a local file
 * dialog" and "a themed provider list" at once.
 * @param {(providerId: string) => void} onPick Called with the chosen provider's id.
 * @returns {HTMLSelectElement} The provider select.
 */
function buildMediaSourcePickButton(onPick) {
  return buildProviderSelect({ title: 'IMPORT FROM SOURCE', leadingOptions: [{ value: '', text: 'FROM SOURCE…' }], onPick });
}

/**
 * A folder import's new entries, as one undoable step.
 * @param {Array<object>} entries New pool entries to insert.
 */
function addPoolEntries(entries) {
  if (!entries.length) return;
  dispatch(entries.map((item) => ({ type: 'item.insert', collection: 'pool', item })),
    { label: `Import ${entries.length} ad pool entr${entries.length === 1 ? 'y' : 'ies'}` });
}

/**
 * Fills the box-wide commercials controls (interval, no-repeat toggles, fade snapping, found credits) from config.
 */
export function renderCommercialsPanel() {
  renderProgramFitPanel();
  renderFormatsPanel();
  renderStationIdentPanel();
  const cm = S.config.commercials;
  commercialsIntervalEl.value = cm.intervalMinutes || 10;
  for (const [el, key] of NO_REPEAT_TOGGLES) el.checked = cm[key] != null ? !!cm[key] : !!cm.noRepeatInBreak;
  if (pauseForBreaksEl) pauseForBreaksEl.checked = cm.pauseForBreaks !== false;
  if (snapFadesEl) snapFadesEl.checked = !!cm.snapToFades;
  if (snapWindowEl) snapWindowEl.value = cm.snapWindowMinutes || 3;
  if (foundCreditsEl) foundCreditsEl.checked = cm.useFoundCredits !== false;
}

// Shows pause for ad breaks (core/interstitials.js applyBreakPlan). On unless turned off.
const pauseForBreaksEl = document.getElementById('commercials-pause-for-breaks');
pauseForBreaksEl?.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['commercials', 'pauseForBreaks'], value: pauseForBreaksEl.checked });
});

// Mid-show breaks lined up with fades (core/interstitials.js midSlots).
const snapFadesEl = document.getElementById('commercials-snap-fades');
const snapWindowEl = document.getElementById('commercials-snap-window');
const findFadesBtn = document.getElementById('commercials-find-fades-btn');
const findFadesStatus = document.getElementById('commercials-find-fades-status');
snapFadesEl?.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['commercials', 'snapToFades'], value: snapFadesEl.checked });
});
snapWindowEl?.addEventListener('change', () => {
  const minutes = Math.min(15, parsePositiveInt(snapWindowEl.value, 3));
  snapWindowEl.value = minutes;
  dispatch({ type: 'settings.set', path: ['commercials', 'snapWindowMinutes'], value: minutes });
});

// End-credits speedup from where credits were found (core/util.js
// foundCreditsLead, playback/broadcast-fx.js). On unless turned off.
const foundCreditsEl = document.getElementById('commercials-found-credits');
foundCreditsEl?.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['commercials', 'useFoundCredits'], value: foundCreditsEl.checked });
});

// FIND FADES: the shows on channels that break inside them or speed up
// their end credits, one ffmpeg read each for fades and credits. Each file's
// result is recorded as it arrives, so STOP (the same button) keeps
// everything found so far and the next run skips it.
let findingFades = null;
// Switching background analysis on starts it soon rather than at its next half-hourly look.
document.getElementById('analysis-new-files')?.addEventListener('change', (e) => { if (e.target.checked) kickAnalysisQueue(); });
// Its progress beside the switch, while the row is on screen.
setInterval(() => {
  const el = document.getElementById('analysis-new-files-status');
  if (!el || !el.offsetParent) return;
  el.textContent = analysisStatusText(analysisQueueStatus(), analysingNewFiles(S.config));
}, 2000);
findFadesBtn?.addEventListener('click', async () => {
  if (findingFades) { findingFades.stop = true; findFadesBtn.disabled = true; return; }
  if (!window.api || typeof window.api.libraryCall !== 'function') { alertDialog('Fades can only be found on the host computer.'); return; }
  const now = viewNow();
  const channels = (S.config.channels || []).filter((ch) => hasMidShowBreaks(ch, now) || speedsUpCredits(ch));
  const files = filesNeedingMarks(channels);
  const matching = !(S.config.analysis && S.config.analysis.matchSeries === false);
  // Every local show on those channels, for comparing a series' episodes (each decoded once, cached).
  const allFiles = channels.flatMap((ch) => [ch.files || [], ...(ch.blocks || []).map((b) => b.files || [])].flat()).filter((f) => f && localPathOf(f.path));
  if (!channels.length) { findFadesStatus.textContent = 'No channel breaks inside its shows or speeds up its end credits right now, so there is nothing to look for.'; return; }
  if (!files.length && !matching) { findFadesStatus.textContent = `Every show on ${channels.length} channel${channels.length === 1 ? '' : 's'} with mid-show breaks or sped-up credits has been checked.`; return; }
  findingFades = { stop: false };
  findFadesBtn.textContent = 'STOP';
  const task = beginTask('FINDING FADES…');
  const stopping = findingFades;
  const job = addJob({ kind: 'analysis', label: 'Find fades in shows', status: 'Starting…', cancel: () => { stopping.stop = true; } });
  let failed = null;
  try {
    const result = await findFades(S.config, files, {
      shouldStop: () => findingFades.stop,
      onProgress: (i, total) => {
        task.update(`FINDING FADES ${i + 1} / ${total}…`);
        findFadesStatus.textContent = `Checking show ${i + 1} of ${total}…`;
        updateJob(job.id, { progress: { current: i + 1, total }, status: `Checking show ${i + 1} of ${total}` });
      },
      save: () => commitConfigPatch('Find fades in shows', { delay: 1000, skipUndo: true }),
    });
    let series = null;
    if (matching && !result.unavailable && !findingFades.stop) {
      series = await matchSeriesMarks(S.config, allFiles, {
        shouldStop: () => findingFades.stop,
        onProgress: (i, total) => {
          task.update(`COMPARING EPISODES ${i + 1} / ${total}…`);
          findFadesStatus.textContent = `Comparing episode ${i + 1} of ${total} with the rest of its series…`;
          updateJob(job.id, { progress: { current: i + 1, total }, status: `Comparing episode ${i + 1} of ${total}` });
        },
        save: () => commitConfigPatch('Find intros and credits in series', { delay: 1000, skipUndo: true }),
      });
    }
    const seriesText = series && series.episodes
      ? ` Comparing ${series.series} series found the title sequence in ${series.withIntro} episode${series.withIntro === 1 ? '' : 's'} and the credits in ${series.withCredits}; uncertain ones wait in LIBRARY › REVIEW.`
      : '';
    findFadesStatus.textContent = result.unavailable
      ? 'ffmpeg wasn’t found, so fades can’t be found (SYSTEM › ffmpeg).'
      : `Checked ${result.checked} show${result.checked === 1 ? '' : 's'}; ${result.withFades} had fades to line breaks up with, and the credits were found in ${result.withCredits}.${seriesText}${findingFades.stop ? ' Stopped — FIND FADES picks up where it left off.' : ''}`;
    if (result.unavailable) failed = 'ffmpeg wasn’t found';
    else finishJob(job.id, { cancelled: findingFades.stop, status: `Done · ${result.checked} checked, ${result.withFades} with fades` });
  } catch (e) {
    failed = e.message;
    throw e;
  } finally {
    if (job.state !== 'done') finishJob(job.id, { error: failed || 'Stopped', cancelled: !failed && stopping.stop });
    findingFades = null;
    findFadesBtn.textContent = 'FIND FADES';
    findFadesBtn.disabled = false;
    task.end();
  }
});

// Each no-repeat checkbox and the `commercials` field it sets.
const NO_REPEAT_TOGGLES = [
  [commercialsNoRepeatEl, 'noRepeatCommercials'],
  [bumpersNoRepeatEl, 'noRepeatBumpers'],
  [interstitialsNoRepeatEl, 'noRepeatInterstitials'],
];
for (const [el, key] of NO_REPEAT_TOGGLES) {
  el.addEventListener('change', () => {
    dispatch({ type: 'settings.set', path: ['commercials', key], value: el.checked });
  });
}

commercialsIntervalEl.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['commercials', 'intervalMinutes'], value: (commercialsIntervalEl.value = parsePositiveInt(commercialsIntervalEl.value, 10)) });
});

// Data-driven type table for the interstitials pool editor — one row per
// break type, describing how its entry form should look (a video-file picker
// vs. a free-text field) so a new type (premiereJingle/promo/signOn/signOff/
// a dynamic background+text variant, all still-unbuilt spec phases) slots in
// as a new entry here rather than a rewrite of renderInterstitialsList's
// switch-on-type logic. contentKind drives the entry-form builder below;
// textPlaceholder only applies to contentKind: 'text'.
const INTERSTITIAL_TYPE_DEFS = [
  { id: 'commercial', label: 'COMMERCIAL', contentKind: 'video' },
  { id: 'channelId', label: 'STATION ID', contentKind: 'text', textPlaceholder: 'TEXT OVERRIDE (BLANK = AUTO)' },
  { id: 'trivia', label: 'TRIVIA', contentKind: 'text', textPlaceholder: 'DID YOU KNOW…' },
  { id: 'upNext', label: 'UP NEXT IDENT', contentKind: 'video' },
  { id: 'adBreakIn', label: 'AD POD — BUMP IN', contentKind: 'video' },
  { id: 'adBreakOut', label: 'AD POD — BUMP OUT', contentKind: 'video' },
  // needsOrder: an ORDER IN SEQUENCE field, for sign-off and sign-on set to "Your own media, in order"
  // (docs/design/19 §9, signOffSequence in core/interstitials.js).
  { id: 'signOff', label: 'SIGN-OFF', contentKind: 'video', needsOrder: true },
  { id: 'signOn', label: 'SIGN-ON', contentKind: 'video', needsOrder: true },
  // The sign-off sequence's anthem (docs/design/19 §9): video or audio, plays after the closing message.
  { id: 'anthem', label: 'ANTHEM (SIGN-OFF SEQUENCE)', contentKind: 'video' },
  // A promo's BLOCK field (below) isn't "which block this plays during"
  // like every other type — it's the *target* being promoted (a
  // dateRange-triggered block on the same channel), so needsLeadDays gates
  // a leadDays field onto the row and the channel/block selects effectively
  // become required rather than optional (an 'ANY'/unset target is simply
  // inert — see eligiblePromoEntries, interstitials.js).
  { id: 'promo', label: 'PROMO (UPCOMING BLOCK)', contentKind: 'video', needsLeadDays: true },
  // Same "BLOCK field names the target, not 'plays during'" shape as promo
  // just above — a one-shot sting fired exactly at a dateRange block's
  // premiere day (see eligiblePremiereJingleEntries, interstitials.js),
  // rather than counting down to it. No leadDays field: this doesn't count
  // down, it fires at the moment itself.
  { id: 'premiereJingle', label: 'PREMIERE JINGLE', contentKind: 'video' },
  // A real network's filler for an ad slot with no sold spot — a house PSA
  // or sponsor card, not silently dead air. Opt-in like every other pool
  // entry: it only ever airs where a curator explicitly places one (a flow
  // step, standalone cadence, etc.) — an empty pool still just skips a
  // break entirely (see the mid-show cadence's own "commercials optional"
  // behavior), this is never auto-synthesized.
  { id: 'localAvail', label: 'LOCAL AVAIL / SPONSOR CARD', contentKind: 'text', textPlaceholder: 'THIS TIME PERIOD MADE POSSIBLE BY... (BLANK = AUTO)' },
  // Content shown during a configured preemption window (an absolute
  // real-clock range, edited separately — see buildPreemptionWindowsEditor
  // below — not this pool's usual cadence/affinity matching). channelAffinity/
  // blockAffinity/contentTags still apply normally to narrow WHICH entry
  // plays when more than one is eligible for a given window.
  { id: 'preemption', label: 'PREEMPTION / SPECIAL REPORT', contentKind: 'video' },
  // Nielsen sweeps stunt bumper — fires at ordinary content boundaries
  // during the real US sweeps months (Feb/May/Jul/Nov, isSweepsMonth,
  // interstitials.js), using plain channel/block/tag targeting like
  // upNext, not a special "names a target" shape like promo.
  { id: 'sweepsPromo', label: 'SWEEPS EVENT PROMO', contentKind: 'video' },
  // Shorts and music videos that fill the spare time in a break fitted to a
  // time slot, when FIT TO TIME SLOTS › Fill breaks with asks for them
  // (buildFitPod, interstitials.js). Nothing else picks them.
  { id: 'filler', label: 'FILLER (SHORTS, MUSIC VIDEOS)', contentKind: 'video' },
];

/**
 * Exported so setup-interstitials-flowbuilder.js can label its own tag
 * fields with the exact pool-editor label they resolve against (e.g. "matches
 * pool: AD POD — BUMP IN") instead of duplicating this lookup table.
 * @param {string} type A pool entry type id.
 * @returns {object} The type's definition; the first definition when the id is unknown.
 */
export function interstitialTypeDef(type) {
  return INTERSTITIAL_TYPE_DEFS.find((t) => t.id === type) || INTERSTITIAL_TYPE_DEFS[0];
}

// Fixed per-type accent colors (not hash-derived like block/calendar
// colors — there are only 9 types and giving each a stable, memorable color
// makes the pool scannable at a glance once there are dozens of entries).
const TYPE_COLORS = {
  commercial: '#f0b429', channelId: '#6fe0f2', trivia: '#8b93f5', upNext: '#5fd68a',
  adBreakIn: '#e0895f', adBreakOut: '#e0895f', signOff: '#ff6b5b', signOn: '#ff6b5b', anthem: '#ff6b5b',
  promo: '#ff9fd6', premiereJingle: '#a3e635', localAvail: '#94a3b8', preemption: '#ff3b3b', sweepsPromo: '#facc15',
};

// A <label>+control pair, stacked — see the .field/.field-label CSS rule's
// own comment for why this replaces relying on placeholder text alone.
// Exported for setup-interstitials-flowbuilder.js, which builds its own
// step-editor form rows the same way.
let fieldLabelId = 0;
/**
 * An ad's traffic fields (docs/design/20 C6, core/traffic.js): who it's for, its category, the dates it
 * runs, the dayparts and program ratings it may air in, its place in the break and how often it airs.
 * Each change is one undo step (commitItemEdit on the pool).
 * @param {object} entry The pool entry, as held in S.config.
 * @returns {HTMLElement} The fields.
 */
function trafficFields(entry) {
  const grid = document.createElement('div');
  grid.className = 'field-grid field-grid-wide pool-traffic';
  grid.dataset.navZone = 'pool-traffic';
  const edit = (change) => {
    const prior = cloneJson(entry);
    change();
    commitItemEdit('pool', [entry, prior]);
  };
  const setOrDelete = (key, value) => { if (value === '' || value == null || (Array.isArray(value) && !value.length)) delete entry[key]; else entry[key] = value; };

  const advertiser = document.createElement('input');
  advertiser.type = 'text';
  advertiser.className = 'title-row-input';
  advertiser.placeholder = 'e.g. Harbor Motors';
  advertiser.maxLength = 80;
  advertiser.value = entry.advertiser || '';
  advertiser.addEventListener('change', () => edit(() => setOrDelete('advertiser', advertiser.value.trim())));
  grid.appendChild(labeledField('ADVERTISER', advertiser));

  const category = document.createElement('select');
  category.className = 'block-hour-select';
  category.appendChild(new Option('No category', ''));
  TRAFFIC_CATEGORIES.forEach(([id, label]) => category.appendChild(new Option(label, id)));
  category.value = entry.category || '';
  category.addEventListener('change', () => edit(() => setOrDelete('category', category.value)));
  grid.appendChild(labeledField('CATEGORY', category));

  // The dates it runs (its flight): either end can be left open.
  const from = document.createElement('input');
  from.type = 'date';
  from.value = (entry.flight && entry.flight.from) || '';
  const to = document.createElement('input');
  to.type = 'date';
  to.value = (entry.flight && entry.flight.to) || '';
  const saveFlight = () => edit(() => {
    const f = {};
    if (from.value) f.from = from.value;
    if (to.value) f.to = to.value;
    setOrDelete('flight', Object.keys(f).length ? f : null);
  });
  from.addEventListener('change', saveFlight);
  to.addEventListener('change', saveFlight);
  const flight = document.createElement('span');
  flight.className = 'pool-season';
  flight.append(from, document.createTextNode(' to '), to);
  grid.appendChild(labeledField('RUNS FROM', flight));

  const position = document.createElement('select');
  position.className = 'block-hour-select';
  [['', 'Anywhere in the break'], ['first', 'First in the break'], ['last', 'Last in the break']].forEach(([v, l]) => position.appendChild(new Option(l, v)));
  position.value = entry.position || '';
  position.addEventListener('change', () => edit(() => setOrDelete('position', position.value)));
  grid.appendChild(labeledField('POSITION', position));

  const count = (key, label, max) => {
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '1';
    input.max = String(max);
    input.className = 'block-priority-input';
    input.placeholder = 'no limit';
    input.value = entry[key] > 0 ? String(entry[key]) : '';
    input.addEventListener('change', () => edit(() => {
      const n = Math.round(Number(input.value));
      setOrDelete(key, Number.isFinite(n) && n > 0 ? Math.min(max, n) : null);
    }));
    grid.appendChild(labeledField(label, input));
  };
  count('perHour', 'AT MOST AN HOUR', 12);
  count('perDay', 'AT MOST (ABOUT) A DAY', 96);

  // Dayparts and ratings it may air in: none ticked means any.
  const ticks = (key, options, label) => {
    const wrap = document.createElement('span');
    wrap.className = 'pool-traffic-ticks';
    const chosen = new Set(Array.isArray(entry[key]) ? entry[key] : []);
    options.forEach(([id, text]) => {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = chosen.has(id);
      box.addEventListener('change', () => edit(() => {
        if (box.checked) chosen.add(id); else chosen.delete(id);
        setOrDelete(key, options.map(([v]) => v).filter((v) => chosen.has(v)));
      }));
      const tick = document.createElement('label');
      tick.className = 'import-tick';
      tick.append(box, document.createTextNode(` ${text}`));
      wrap.appendChild(tick);
    });
    grid.appendChild(labeledField(label, wrap, { wide: true }));
  };
  ticks('dayparts', boxDayparts(S.config).map((d) => [d.id, d.label]), 'ONLY IN THESE DAYPARTS (NONE = ANY)');
  ticks('ratings', TRAFFIC_RATINGS.map((r) => [r, r]), 'ONLY IN SHOWS RATED (NONE = ANY)');
  return grid;
}

/**
 * Wraps a control in a labelled field and points the control's `aria-labelledby` at the label.
 * @param {string} labelText The label text.
 * @param {HTMLElement} controlEl The control, or an element containing controls.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.wide] Makes the field span the full row.
 * @returns {HTMLDivElement} The field wrapper.
 */
export function labeledField(labelText, controlEl, opts) {
  const wrap = document.createElement('div');
  wrap.className = 'field' + (opts && opts.wide ? ' field-span-full' : '');
  const label = document.createElement('span');
  label.className = 'field-label';
  label.textContent = labelText;
  fieldLabelId += 1;
  label.id = `setup-field-label-${fieldLabelId}`;
  wrap.appendChild(label);
  wrap.appendChild(controlEl);
  const controls = controlEl.matches && controlEl.matches('input, select, textarea')
    ? [controlEl]
    : Array.from(controlEl.querySelectorAll ? controlEl.querySelectorAll('input, select, textarea') : []);
  controls.forEach((control) => {
    if (!control.getAttribute('aria-label') && !control.getAttribute('aria-labelledby')) {
      control.setAttribute('aria-labelledby', label.id);
    }
  });
  return wrap;
}

// Filter-bar + collapsed-group state is deliberately ephemeral UI state, not
// persisted config — it resets to "show everything, all groups open" each
// time the app restarts, same as e.g. a scroll position would.
let interstitialsSearchText = '';
let interstitialsFilterType = 'any';
let interstitialsFilterChannel = 'all';
// The pool is a table (docs/design/22 §9): channel groups start folded and open when clicked (or
// while a search is typed), sorted by a column header.
const openedInterstitialGroups = new Set();
let poolSort = { key: 'name', dir: 1 };
// Rows drawn at a time in an open group; more follow as the list scrolls (renderGroupRows).
const POOL_ROW_BATCH = 40;
// The pool is a list + detail (docs/design/03 §5.3): the list shows every
// entry's summary, the detail pane the selected one's editor.
let selectedPoolEntryId = null;
// Set right before a render triggered by an actual expand/collapse click, so
// buildInterstitialCard can play a reveal fade on just that card's body —
// NOT on every rebuild (search-filter typing re-renders the whole list on a
// 150ms debounce too, and that must stay instant, not replay a fade on
// every already-open card each time a keystroke lands).
let justToggledEntryId = null;
// Bulk-select mode for the pool — same ephemeral-UI-state treatment as the
// filter/collapse state above: resets to "off, nothing selected" on restart.
let interstitialsBulkMode = false;
const selectedInterstitialEntries = new Set();

// Search boxes re-render the whole list on every keystroke (necessary since
// there's no virtualization) — trivial for a handful of entries, but once a
// pool grows into the hundreds, re-diffing/re-filtering on every single
// keypress starts to visibly lag typing. A short debounce keeps typing snappy
// without giving up "search re-filters live" responsiveness.

/**
 * Lower-case text a pool entry is searched by: its text and its file paths.
 * @param {object} entry A pool entry.
 * @returns {string} The searchable text.
 */
function entrySearchHaystack(entry) {
  const parts = [entry.text, entry.file && entry.file.path, entry.bgFile && entry.bgFile.path];
  return parts.filter(Boolean).join(' ').toLowerCase();
}

/**
 * Whether a pool entry passes the type, channel and search filters.
 * @param {object} entry A pool entry.
 * @returns {boolean} True when the entry should be listed.
 */
function entryMatchesFilters(entry) {
  if (interstitialsFilterType !== 'any' && entry.type !== interstitialsFilterType) return false;
  if (interstitialsFilterChannel === 'any' && entry.channelAffinity !== 'any') return false;
  if (interstitialsFilterChannel !== 'all' && interstitialsFilterChannel !== 'any' &&
    String(entry.channelAffinity) !== interstitialsFilterChannel) return false;
  if (interstitialsSearchText && !entrySearchHaystack(entry).includes(interstitialsSearchText)) return false;
  return true;
}

/**
 * Rebuilds the type and channel filter selects, keeping their current choices.
 */
function populateInterstitialsFilterOptions() {
  const typeVal = interstitialsFilterTypeEl.value || 'any';
  interstitialsFilterTypeEl.innerHTML = '<option value="any">ALL TYPES</option>';
  INTERSTITIAL_TYPE_DEFS.forEach((def) => {
    const opt = document.createElement('option');
    opt.value = def.id;
    opt.textContent = def.label;
    interstitialsFilterTypeEl.appendChild(opt);
  });
  interstitialsFilterTypeEl.value = typeVal;

  const chVal = interstitialsFilterChannelEl.value || 'all';
  interstitialsFilterChannelEl.innerHTML = '<option value="all">ALL CHANNELS</option><option value="any">UNASSIGNED (ANY CHANNEL)</option>';
  sortedChannels().forEach((c) => {
    const opt = document.createElement('option');
    opt.value = String(c.number);
    opt.textContent = `CH ${c.number}${c.name ? ' — ' + c.name : ''}`;
    interstitialsFilterChannelEl.appendChild(opt);
  });
  removedAffinities(S.config.interstitials && S.config.interstitials.pool).forEach((number) => {
    const opt = document.createElement('option');
    opt.value = String(number);
    opt.textContent = removedChannelLabel(number);
    interstitialsFilterChannelEl.appendChild(opt);
  });
  interstitialsFilterChannelEl.value = chVal;
}

/**
 * Channel numbers pool entries are tied to that no channel has any more, in
 * order. A channel's removal leaves its entries' affinity behind; without
 * these the entries would be listed nowhere and could not be edited or deleted.
 * @param {?Array<object>} pool The pool entries.
 * @returns {number[]} The missing channel numbers.
 */
function removedAffinities(pool) {
  const existing = new Set(sortedChannels().map((c) => c.number));
  const missing = new Set();
  (pool || []).forEach((entry) => {
    if (entry && typeof entry.channelAffinity === 'number' && !existing.has(entry.channelAffinity)) missing.add(entry.channelAffinity);
  });
  return Array.from(missing).sort((a, b) => a - b);
}

/**
 * The label for a channel that no longer exists, as flows show it.
 * @param {number} number The channel number.
 * @returns {string} "CH 420 (REMOVED)".
 */
function removedChannelLabel(number) {
  return `CH ${number} (REMOVED)`;
}

/**
 * Groups the pool by channel affinity (ANY first, then each channel that
 * actually has entries, in channel order) so a box with many channels' worth
 * of interstitials reads as sections instead of one undifferentiated list —
 * the filter bar above narrows within that, this just organizes what's left.
 * @param {Array<object>} pool The pool entries.
 * @returns {Array<object>} `{ key, label, items }` groups, where `items` are `{ entry, idx }` pairs that pass the filters.
 */
function groupInterstitialsByChannel(pool) {
  const groups = new Map();
  pool.forEach((entry, idx) => {
    if (!entryMatchesFilters(entry)) return;
    const key = entry.channelAffinity === 'any' ? 'any' : String(entry.channelAffinity);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ entry, idx });
  });
  const ordered = [];
  if (groups.has('any')) ordered.push({ key: 'any', label: 'ANY CHANNEL', items: groups.get('any') });
  sortedChannels().forEach((c) => {
    const key = String(c.number);
    if (groups.has(key)) {
      ordered.push({ key, label: `CH ${c.number}${c.name ? ' — ' + c.name : ''}`, items: groups.get(key) });
    }
  });
  // Entries for a removed channel, last, so they can still be moved or deleted.
  removedAffinities(pool).forEach((number) => {
    const key = String(number);
    if (groups.has(key)) ordered.push({ key, label: removedChannelLabel(number), items: groups.get(key), removed: true });
  });
  return ordered;
}

/**
 * A pool entry's length in seconds: its file's, or its background clip's for a generated one.
 * @param {object} entry A pool entry.
 * @returns {number} Seconds, or 0 when it has no clip.
 */
function entryLengthSeconds(entry) {
  const file = entry.dynamic ? entry.bgFile : entry.file;
  return Number(file && file.duration) || Number(entry.durationS) || 0;
}

// What each sortable column of the pool table sorts by.
const POOL_SORT_KEYS = {
  name: (entry) => entrySummaryTitle(entry, interstitialTypeDef(entry.type)).toLowerCase(),
  type: (entry) => String(interstitialTypeDef(entry.type).label || entry.type),
  channel: (entry) => (entry.channelAffinity === 'any' ? -1 : Number(entry.channelAffinity)),
  length: (entry) => entryLengthSeconds(entry),
  airs: (entry) => Number(entryAirs(entry).weight) || 0,
};

/**
 * Sorts a group's `{ entry, idx }` items by the pool table's sort column.
 * @param {Array<object>} items The group's items.
 * @returns {Array<object>} A sorted copy.
 */
function sortPoolItems(items) {
  const keyOf = POOL_SORT_KEYS[poolSort.key] || POOL_SORT_KEYS.name;
  return items.slice().sort((a, b) => {
    const x = keyOf(a.entry);
    const y = keyOf(b.entry);
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return (order || a.idx - b.idx) * poolSort.dir;
  });
}

/**
 * The pool table's column header: each sortable column is a button; pressing the sorted one
 * again reverses it.
 * @returns {HTMLElement} The header row.
 */
function buildPoolTableHead() {
  const head = document.createElement('div');
  head.className = 'interstitials-table-head';
  head.setAttribute('role', 'row');
  const spacer = document.createElement('span');
  spacer.className = 'interstitial-cell interstitial-cell-thumb';
  head.appendChild(spacer);
  [['name', 'NAME'], ['type', 'TYPE'], ['channel', 'CHANNEL'], ['length', 'LENGTH'], ['airs', 'AIRS']].forEach(([key, label]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `interstitials-sort-btn interstitial-cell-${key}`;
    btn.dataset.sort = key;
    const sorted = poolSort.key === key;
    btn.setAttribute('aria-sort', sorted ? (poolSort.dir > 0 ? 'ascending' : 'descending') : 'none');
    btn.textContent = sorted ? `${label} ${poolSort.dir > 0 ? '▲' : '▼'}` : label;
    btn.addEventListener('click', () => {
      poolSort = { key, dir: sorted ? -poolSort.dir : 1 };
      renderInterstitialsList();
      interstitialsListEl.querySelector(`.interstitials-sort-btn[data-sort="${key}"]`)?.focus();
    });
    head.appendChild(btn);
  });
  return head;
}

/**
 * Draws an open group's rows a batch at a time: the first batch now, the next when the end of the
 * last one scrolls into view, so a long pool never builds every row at once.
 * @param {Array<object>} items The group's sorted `{ entry, idx }` items.
 * @param {Array<object>} pool The pool array.
 * @param {HTMLElement} after The element the rows follow (the group's header).
 */
function renderGroupRows(items, pool, after) {
  let at = after;
  let drawn = 0;
  const more = () => {
    const end = Math.min(items.length, drawn + POOL_ROW_BATCH);
    for (; drawn < end; drawn += 1) {
      const row = buildInterstitialCard(items[drawn].entry, items[drawn].idx, pool);
      at.after(row);
      at = row;
    }
    if (drawn >= items.length) return;
    const sentinel = document.createElement('div');
    sentinel.className = 'interstitials-more';
    sentinel.textContent = `${items.length - drawn} more…`;
    at.after(sentinel);
    const observer = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      sentinel.remove();
      more();
    }, { rootMargin: '400px 0px' });
    observer.observe(sentinel);
  };
  more();
}

/**
 * "9 COMMERCIAL, 2 STATION ID, 1 UP NEXT" — lets a channel group's header
 * convey what's actually in it without opening it, which matters once a
 * channel has dozens of entries of several different types mixed together.
 * @param {Array<object>} items `{ entry, idx }` pairs from a channel group.
 * @returns {string} Counts per type, largest first.
 */
function typeBreakdownText(items) {
  const counts = new Map();
  items.forEach(({ entry }) => counts.set(entry.type, (counts.get(entry.type) || 0) + 1));
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([type, n]) => `${n} ${interstitialTypeDef(type).label}`)
    .join(', ');
}

/**
 * One-line title for a pool entry's summary row: its file or background clip name, or its text.
 * @param {object} entry A pool entry.
 * @param {object} typeDef The entry's type definition.
 * @returns {string} The title.
 */
function entrySummaryTitle(entry, typeDef) {
  if (entry.dynamic) return entry.bgFile ? basenameNoExt(entry.bgFile.path) : '(no background clip)';
  if (typeDef.contentKind === 'video') return entry.file ? basenameNoExt(entry.file.path) : '(no file)';
  return entry.text ? entry.text : '(auto text)';
}

/**
 * Builds the thumbnail for a pool entry (a placeholder for text-only types).
 * @param {object} entry A pool entry.
 * @param {object} typeDef The entry's type definition.
 * @returns {HTMLElement} The thumbnail element.
 */
function buildInterstitialThumbnail(entry, typeDef) {
  const file = entry.dynamic ? entry.bgFile : entry.file;
  return buildMediaThumbnail(typeDef.contentKind === 'video' && file ? file.path : null, {
    label: typeDef.label || entry.type || 'AD',
    className: 'interstitial-thumbnail',
  });
}

/**
 * Builds a pool entry's card.
 * detail: build the open editor for the detail pane; otherwise the compact
 * summary row for the list.
 * @param {object} entry The pool entry.
 * @param {number} idx The entry's index in `pool`.
 * @param {Array<object>} pool The pool array.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.detail=false] Build the full editor instead of the summary row.
 * @returns {HTMLDivElement} The card element.
 */
function buildInterstitialCard(entry, idx, pool, { detail = false } = {}) {
    const typeDef = interstitialTypeDef(entry.type);
    const card = document.createElement('div');
    const isOpen = detail;
    const isSelected = !detail && selectedPoolEntryId === entry.id;
    card.className = 'interstitial-card' + (isOpen ? ' open' : '') + (isSelected ? ' selected' : '');
    card.dataset.itemId = entry.id;
    card.style.borderLeftColor = TYPE_COLORS[entry.type] || 'var(--line)';

    // ---------- Collapsed summary (always visible) ----------
    const summary = document.createElement('div');
    summary.className = 'interstitial-card-summary';
    summary.setAttribute('role', 'button');
    summary.setAttribute('aria-expanded', String(isOpen));
    summary.tabIndex = 0;

    if (interstitialsBulkMode) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'interstitial-bulk-checkbox';
      checkbox.checked = selectedInterstitialEntries.has(entry.id);
      checkbox.addEventListener('click', (e) => {
        e.stopPropagation();
        if (checkbox.checked) selectedInterstitialEntries.add(entry.id);
        else selectedInterstitialEntries.delete(entry.id);
        renderInterstitialsBulkBar();
      });
      summary.appendChild(checkbox);
    }

    const chevron = document.createElement('span');
    chevron.className = 'interstitial-card-chevron';
    chevron.textContent = '▸';
    summary.appendChild(chevron);

    summary.appendChild(buildInterstitialThumbnail(entry, typeDef));

    const pill = document.createElement('span');
    pill.className = 'interstitial-type-pill';
    pill.style.background = TYPE_COLORS[entry.type] || 'var(--line)';
    pill.textContent = typeDef.label;
    summary.appendChild(pill);

    const title = document.createElement('span');
    title.className = 'interstitial-card-title';
    title.textContent = entrySummaryTitle(entry, typeDef);
    summary.appendChild(title);

    if (entry.contentTags && entry.contentTags.length) {
      const tagsWrap = document.createElement('span');
      tagsWrap.className = 'interstitial-card-tags';
      entry.contentTags.slice(0, 3).forEach((t) => {
        const chip = document.createElement('span');
        chip.className = 'interstitial-tag-chip';
        chip.textContent = t;
        tagsWrap.appendChild(chip);
      });
      summary.appendChild(tagsWrap);
    }

    const chLabel = entry.channelAffinity === 'any' ? 'ANY CH'
      : (getChannel(entry.channelAffinity) ? `CH ${entry.channelAffinity}` : removedChannelLabel(entry.channelAffinity));
    const airs = entryAirs(entry);
    const airsText = airs.airs === 'custom' ? `WT ${airs.weight}` : airsLabel(airs.airs).toUpperCase();
    if (detail) {
      const meta = document.createElement('span');
      meta.className = 'interstitial-card-meta';
      meta.textContent = `${chLabel} · ${airsText}`;
      summary.appendChild(meta);
    } else {
      // The table's columns (setup.css .interstitials-table-head): channel, length, airs.
      const cell = (cls, text) => {
        const el = document.createElement('span');
        el.className = `interstitial-cell ${cls}`;
        el.textContent = text;
        summary.appendChild(el);
      };
      cell('interstitial-cell-channel', chLabel);
      const seconds = entryLengthSeconds(entry);
      cell('interstitial-cell-length', seconds ? formatDuration(seconds) : '—');
      cell('interstitial-cell-airs', airsText);
    }

    const removeEntry = async () => {
      const label = (typeDef && typeDef.label) || entry.type || 'this entry';
      if (!(await confirmDialog(`Remove this ${label} pool entry? You can undo this.`))) return;
      dispatch({ type: 'item.remove', collection: 'pool', id: entry.id });
      if (selectedPoolEntryId === entry.id) selectedPoolEntryId = null;
      renderInterstitialsList();
    };
    if (detail) {
      const removeBtn = document.createElement('button');
      removeBtn.className = 'btn remove-btn';
      removeBtn.textContent = 'REMOVE';
      removeBtn.addEventListener('click', (e) => { e.stopPropagation(); removeEntry(); });
      summary.appendChild(removeBtn);
    } else {
      card.dataset.rowMenu = '';
      summary.appendChild(MenuButton({
        label: `Actions for ${title.textContent || 'this entry'}`,
        groups: [
          [{
            label: 'Duplicate',
            run: () => {
              const copy = { ...cloneJson(entry), id: newInterstitialPoolEntry({}).id };
              dispatch({ type: 'item.insert', collection: 'pool', item: copy }, { label: 'Duplicate ad pool entry' });
              selectedPoolEntryId = copy.id;
              renderInterstitialsList();
            },
          }],
          [{ label: 'Remove entry…', run: removeEntry, danger: true }],
        ],
      }).button);
    }

    summary.addEventListener('click', () => {
      if (detail) return;
      selectedPoolEntryId = entry.id;
      justToggledEntryId = entry.id;
      renderInterstitialsList();
      interstitialsListEl.querySelector(`.interstitial-card[data-item-id="${CSS.escape(entry.id)}"] .interstitial-card-summary`)?.focus();
    });
    summary.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === summary) { e.preventDefault(); summary.click(); }
    });
    card.appendChild(summary);

    if (!isOpen) return card;

    // ---------- Expanded body (built only while open) ----------
    const body = document.createElement('div');
    body.className = 'interstitial-card-body';
    if (justToggledEntryId === entry.id) {
      body.classList.add('reveal');
      justToggledEntryId = null;
    }

    const mainGrid = document.createElement('div');
    mainGrid.className = 'field-grid';

    const typeSelect = document.createElement('select');
    typeSelect.className = 'block-hour-select';
    INTERSTITIAL_TYPE_DEFS.forEach((def) => {
      const opt = document.createElement('option');
      opt.value = def.id;
      opt.textContent = def.label;
      typeSelect.appendChild(opt);
    });
    typeSelect.value = entry.type;
    typeSelect.addEventListener('change', () => {
      const prior = cloneJson(entry);
      entry.type = typeSelect.value;
      const def = interstitialTypeDef(entry.type);
      // A dynamic entry's text is its template (still meaningful across a
      // video-kind-to-video-kind type switch) — only clear it for a
      // non-dynamic video type, where text has no role at all.
      if (def.contentKind === 'video' && !entry.dynamic) entry.text = null;
      if (def.contentKind !== 'video') { entry.file = null; entry.dynamic = false; entry.bgFile = null; }
      // Matches the LEAD DAYS field's own displayed fallback of 7 below —
      // without this, switching to PROMO and never touching the field would
      // silently behave as 0 lead days (fires exactly at the premiere
      // instant) despite the UI showing 7.
      if (def.needsLeadDays && entry.leadDays == null) entry.leadDays = 7;
      renderInterstitialsList();
      commitItemEdit('pool', [entry, prior]);
    });
    mainGrid.appendChild(labeledField('TYPE', typeSelect));

    const channelSelect = document.createElement('select');
    channelSelect.className = 'block-hour-select';
    const anyOpt = document.createElement('option');
    anyOpt.value = 'any';
    anyOpt.textContent = 'ANY CHANNEL';
    channelSelect.appendChild(anyOpt);
    sortedChannels().forEach((c) => {
      const opt = document.createElement('option');
      opt.value = String(c.number);
      opt.textContent = `CH ${c.number}${c.name ? ' — ' + c.name : ''}`;
      channelSelect.appendChild(opt);
    });
    if (entry.channelAffinity !== 'any' && !getChannel(entry.channelAffinity)) {
      // Keep a removed channel selectable so the select shows it instead of a blank.
      const goneOpt = document.createElement('option');
      goneOpt.value = String(entry.channelAffinity);
      goneOpt.textContent = removedChannelLabel(entry.channelAffinity);
      channelSelect.appendChild(goneOpt);
    }
    channelSelect.value = entry.channelAffinity === 'any' ? 'any' : String(entry.channelAffinity);
    channelSelect.addEventListener('change', () => {
      const prior = cloneJson(entry);
      entry.channelAffinity = channelSelect.value === 'any' ? 'any' : parseChannelNumber(channelSelect.value);
      // A block affinity only means something within the channel it was
      // picked from — switching channels drops it rather than carrying a
      // now-meaningless block id along silently.
      entry.blockAffinity = null;
      renderInterstitialsList();
      commitItemEdit('pool', [entry, prior]);
    });
    mainGrid.appendChild(labeledField('CHANNEL', channelSelect));

    // Cascades off channelSelect: only a specific channel's own blocks are
    // ever offered, so this can't produce a dangling blockAffinity pointing
    // at another channel's block id.
    const blockSelect = document.createElement('select');
    blockSelect.className = 'block-hour-select';
    const affinityChannel = entry.channelAffinity === 'any' ? null : sortedChannels().find((c) => c.number === entry.channelAffinity);
    const anyBlockOpt = document.createElement('option');
    anyBlockOpt.value = 'any';
    anyBlockOpt.textContent = 'ANY BLOCK';
    blockSelect.appendChild(anyBlockOpt);
    if (affinityChannel) {
      (affinityChannel.blocks || []).forEach((block) => {
        const opt = document.createElement('option');
        opt.value = block.id;
        opt.textContent = blockPickerLabel(block);
        blockSelect.appendChild(opt);
      });
    } else {
      blockSelect.disabled = true;
      blockSelect.title = 'Pick a specific channel above to target one of its blocks';
    }
    blockSelect.value = entry.blockAffinity || 'any';
    blockSelect.addEventListener('change', () => {
      const prior = cloneJson(entry);
      entry.blockAffinity = blockSelect.value === 'any' ? null : blockSelect.value;
      commitItemEdit('pool', [entry, prior]);
    });
    mainGrid.appendChild(labeledField('BLOCK', blockSelect));

    // How often it airs (docs/design/19 §14.1, core/ad-weights.js): a level in words; Custom shows
    // the old number. Never here is a channel's or block's choice, not the pool's.
    const airsSelect = document.createElement('select');
    airsSelect.className = 'block-hour-select';
    airsSelect.title = 'How often this entry airs compared with the others. A channel or block can set its own.';
    AIRS_LEVELS.filter(([id]) => id !== 'never').forEach(([id, label]) => airsSelect.appendChild(new Option(label, id)));
    const weightInput = document.createElement('input');
    weightInput.type = 'number';
    weightInput.min = '0.1';
    weightInput.max = '100';
    weightInput.step = '0.1';
    weightInput.className = 'block-priority-input';
    weightInput.title = 'How many times as likely as a Normal entry';
    const maxSelect = document.createElement('select');
    maxSelect.className = 'block-hour-select';
    maxSelect.title = 'Most times an hour this ad leads a break; overrides the Breaks setting';
    [['', 'As set in Breaks'], ['1', 'Once an hour'], ['2', 'Twice an hour'], ['3', '3 times an hour'], ['4', '4 times an hour'], ['0', 'Every break it fits']]
      .forEach(([v, l]) => maxSelect.appendChild(new Option(l, v)));
    const minSelect = document.createElement('select');
    minSelect.className = 'block-hour-select';
    minSelect.title = 'Fewest times an hour this ad airs; overrides the Breaks setting';
    [['', 'As set in Breaks'], ['0', 'No minimum'], ['1', 'Once an hour'], ['2', 'Twice an hour']]
      .forEach(([v, l]) => minSelect.appendChild(new Option(l, v)));
    const customField = labeledField('TIMES AS LIKELY', weightInput);
    const maxField = labeledField('LEADS AT MOST', maxSelect);
    const minField = labeledField('AIRS AT LEAST', minSelect);
    const showAirs = () => {
      const now = entryAirs(entry);
      airsSelect.value = now.airs;
      weightInput.value = String(now.weight);
      // The field wrappers are display: flex, which beats the hidden attribute.
      customField.style.display = now.airs === 'custom' ? '' : 'none';
      maxField.style.display = now.airs === 'handpicked' ? '' : 'none';
      minField.style.display = now.airs === 'handpicked' ? '' : 'none';
      maxSelect.value = entry.airsMaxPerHour == null ? '' : String(entry.airsMaxPerHour);
      minSelect.value = entry.airsMinPerHour == null ? '' : String(entry.airsMinPerHour);
    };
    airsSelect.addEventListener('change', () => {
      const prior = cloneJson(entry);
      entry.airs = airsSelect.value;
      // The number stays meaningful for older builds: the level's weight, or the custom one.
      const level = AIRS_LEVELS.find(([id]) => id === airsSelect.value);
      if (airsSelect.value === 'custom') entry.weight = entryAirs(prior).weight;
      else if (level && level[2] != null) entry.weight = Math.max(1, Math.round(level[2]));
      commitItemEdit('pool', [entry, prior]);
      showAirs();
    });
    weightInput.addEventListener('change', () => {
      const prior = cloneJson(entry);
      const n = Number(weightInput.value);
      entry.airs = 'custom';
      entry.weight = Number.isFinite(n) && n > 0 ? Math.min(100, Math.max(0.1, n)) : 1;
      commitItemEdit('pool', [entry, prior]);
      showAirs();
    });
    const limitChange = (select, key) => select.addEventListener('change', () => {
      const prior = cloneJson(entry);
      if (select.value === '') delete entry[key]; else entry[key] = Number(select.value);
      commitItemEdit('pool', [entry, prior]);
    });
    limitChange(maxSelect, 'airsMaxPerHour');
    limitChange(minSelect, 'airsMinPerHour');
    showAirs();
    mainGrid.appendChild(labeledField('AIRS', airsSelect));
    mainGrid.appendChild(customField);
    mainGrid.appendChild(maxField);
    mainGrid.appendChild(minField);

    // When it airs (docs/design/18 §10): any time, between two dates, or around a moving holiday
    // (core/interstitials.js entryAirsOn).
    const seasonSelect = document.createElement('select');
    seasonSelect.className = 'block-hour-select';
    seasonSelect.title = 'Only air this entry in a season: between two dates each year, or for a few days from a holiday';
    // "While a block airs" (docs/design/19 §3): the date-range blocks of the entry's channel (or of every channel,
    // for an entry on any channel), following the block's own dates every year.
    const blockSeasons = [];
    (S.config.channels || []).forEach((c) => {
      if (entry.channelAffinity !== 'any' && entry.channelAffinity != null && c.number !== Number(entry.channelAffinity)) return;
      (c.blocks || []).forEach((b) => {
        if (b && b.trigger && b.trigger.type === 'dateRange' && !blockSeasons.some(([v]) => v === `rule:block:${b.id}`)) {
          blockSeasons.push([`rule:block:${b.id}`, `WHILE ${(b.name || b.id).toUpperCase()} AIRS${entry.channelAffinity === 'any' ? ` (CH ${c.number})` : ''}`]);
        }
      });
    });
    [['', 'ANY TIME'], ['dates', 'BETWEEN TWO DATES'], ...Object.entries(START_RULES).map(([id, r]) => [`rule:${id}`, `FROM ${r.label.toUpperCase()}`]), ...blockSeasons]
      .forEach(([v, l]) => seasonSelect.appendChild(new Option(l, v)));
    const season = entry.season || null;
    seasonSelect.value = !season ? '' : season.rule ? `rule:${season.rule}` : 'dates';
    const seasonDetail = document.createElement('input');
    seasonDetail.type = 'text';
    seasonDetail.className = 'block-priority-input';
    const describeSeason = () => {
      const s = entry.season;
      // A block's season has no detail: it is the block's own dates.
      seasonDetail.hidden = !s || (typeof s.rule === 'string' && s.rule.startsWith('block:'));
      if (seasonDetail.hidden) return;
      if (s.rule) {
        seasonDetail.placeholder = 'days after (0 = that day)';
        seasonDetail.value = String(s.days ?? 0);
        seasonDetail.title = 'How many days after the holiday it keeps airing';
      } else {
        seasonDetail.placeholder = 'MM-DD to MM-DD';
        seasonDetail.value = `${s.from || ''} to ${s.to || ''}`;
        seasonDetail.title = 'The first and last day each year, like 12-01 to 12-25';
      }
    };
    describeSeason();
    seasonSelect.addEventListener('change', () => {
      const prior = cloneJson(entry);
      const v = seasonSelect.value;
      if (!v) delete entry.season;
      else if (v === 'dates') entry.season = { from: '12-01', to: '12-25' };
      else if (v.startsWith('rule:block:')) entry.season = { rule: v.slice(5) };
      else entry.season = { rule: v.slice(5), days: 0 };
      describeSeason();
      commitItemEdit('pool', [entry, prior]);
    });
    seasonDetail.addEventListener('change', () => {
      if (!entry.season) return;
      const prior = cloneJson(entry);
      if (entry.season.rule) entry.season.days = Math.max(0, Math.min(60, parseInt(seasonDetail.value, 10) || 0));
      else {
        const m = /(\d{1,2})-(\d{1,2})\D+(\d{1,2})-(\d{1,2})/.exec(seasonDetail.value);
        if (m) {
          const pad = (n) => String(Math.min(31, Math.max(1, Number(n)))).padStart(2, '0');
          entry.season.from = `${pad(Math.min(12, m[1]))}-${pad(m[2])}`;
          entry.season.to = `${pad(Math.min(12, m[3]))}-${pad(m[4])}`;
        }
      }
      describeSeason();
      commitItemEdit('pool', [entry, prior]);
    });
    const seasonWrap = document.createElement('span');
    seasonWrap.className = 'pool-season';
    seasonWrap.append(seasonSelect, seasonDetail);
    mainGrid.appendChild(labeledField('WHEN IT AIRS', seasonWrap));

    body.appendChild(mainGrid);
    if (entry.type === 'commercial') body.appendChild(trafficFields(entry));

    // Targets this entry at content carrying at least one of these tags
    // (see the TITLES tab, setup-panels.js, for tagging files) — on top of
    // channel/block affinity, not instead of it. Blank (the default) means
    // untargeted: eligible next to any content, exactly today's behavior.
    const tagsInput = document.createElement('input');
    tagsInput.type = 'text';
    tagsInput.className = 'title-row-input';
    tagsInput.placeholder = 'e.g. cartoon, halloween';
    tagsInput.value = (entry.contentTags || []).join(', ');
    const tagsField = labeledField('CONTENT TAGS (BLANK = ANY)', attachTagAutocomplete(tagsInput), { wide: true });
    body.appendChild(tagsField);
    const deadTagWarning = buildDeadTagWarning(() => entry.contentTags);
    body.appendChild(deadTagWarning.el);

    const secondGrid = document.createElement('div');
    secondGrid.className = 'field-grid field-grid-wide';

    let forcedTimingField = null;
    if (entry.type === 'commercial') {
      const timingSelect = document.createElement('select');
      timingSelect.className = 'block-hour-select';
      timingSelect.title = 'Force this ad to play right before/after tagged content, instead of only during normal ad breaks';
      [
        ['', 'ANY (NORMAL AD BREAKS)'],
        ['pre', 'FORCE — RIGHT BEFORE TAGGED CONTENT'],
        ['post', 'FORCE — RIGHT AFTER TAGGED CONTENT'],
        ['both', 'FORCE — BEFORE & AFTER TAGGED CONTENT'],
      ].forEach(([value, label]) => {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        timingSelect.appendChild(opt);
      });
      timingSelect.value = entry.contentTiming || '';
      timingSelect.addEventListener('change', () => {
        const prior = cloneJson(entry);
        entry.contentTiming = timingSelect.value || null;
        commitItemEdit('pool', [entry, prior]);
      });
      forcedTimingField = labeledField('FORCED TIMING', timingSelect);
      if (entry.contentTags && entry.contentTags.length) {
        secondGrid.appendChild(forcedTimingField);
      }
    }

    tagsInput.addEventListener('change', () => {
      const prior = cloneJson(entry);
      const tags = tagsInput.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
      entry.contentTags = tags.length ? tags : null;
      if (!entry.contentTags) entry.contentTiming = null;
      if (forcedTimingField) {
        if (entry.contentTags && entry.contentTags.length) {
          if (!forcedTimingField.parentNode) {
            secondGrid.insertBefore(forcedTimingField, secondGrid.firstChild);
            if (!secondGrid.parentNode) body.appendChild(secondGrid);
          }
        } else if (forcedTimingField.parentNode) {
          forcedTimingField.parentNode.removeChild(forcedTimingField);
        }
      }
      deadTagWarning.refresh();
      commitItemEdit('pool', [entry, prior]);
    });

    if (typeDef.needsOrder) {
      const orderInput = document.createElement('input');
      orderInput.type = 'number';
      orderInput.min = 1;
      orderInput.className = 'block-priority-input';
      orderInput.placeholder = 'pool order';
      orderInput.title = 'Where this clip plays when sign-off or sign-on is set to "Your own media, in order": 1 first. Blank follows the pool’s order.';
      orderInput.value = entry.sequenceOrder != null ? entry.sequenceOrder : '';
      orderInput.addEventListener('change', () => {
        const prior = cloneJson(entry);
        const n = parsePositiveInt(orderInput.value, 0);
        if (n > 0) entry.sequenceOrder = n; else delete entry.sequenceOrder;
        orderInput.value = entry.sequenceOrder != null ? entry.sequenceOrder : '';
        commitItemEdit('pool', [entry, prior]);
      });
      secondGrid.appendChild(labeledField('ORDER IN SEQUENCE', orderInput));
    }

    if (typeDef.needsLeadDays) {
      const leadInput = document.createElement('input');
      leadInput.type = 'number';
      leadInput.min = 0;
      leadInput.className = 'block-priority-input';
      leadInput.title = 'Starts airing this many days before the target block\'s start date';
      leadInput.value = entry.leadDays != null ? entry.leadDays : 7;
      leadInput.addEventListener('change', () => {
        const prior = cloneJson(entry);
        entry.leadDays = parsePositiveInt(leadInput.value, 0); leadInput.value = entry.leadDays;
        commitItemEdit('pool', [entry, prior]);
      });
      secondGrid.appendChild(labeledField('LEAD DAYS', leadInput));
    }

    // Transition timing, all optional and all types — left blank, an entry
    // behaves exactly as before this existed (fadeOutPlayer/fadeInPlayer's
    // own defaults, playback.js). Explicitly setting a field, including 0,
    // opts into a different look (0 = instant hard cut, a real network-style
    // choice, not "unset"). Placeholders show what a real broadcast network
    // cut typically looks like: a snappy fade to black into the break, a
    // slightly slower fade back to content, and a brief held beat between
    // segments rather than an abrupt jump-cut.
    const fadeInInput = document.createElement('input');
    fadeInInput.type = 'number';
    fadeInInput.min = 0;
    fadeInInput.className = 'block-priority-input';
    fadeInInput.title = 'How long this entry fades in from black when it starts. Blank = default.';
    fadeInInput.placeholder = '220';
    fadeInInput.value = entry.fadeInMs != null ? entry.fadeInMs : '';
    fadeInInput.addEventListener('change', () => {
      const prior = cloneJson(entry);
      entry.fadeInMs = fadeInInput.value.trim() === '' ? null : parsePositiveInt(fadeInInput.value, 0); fadeInInput.value = entry.fadeInMs != null ? entry.fadeInMs : '';
      commitItemEdit('pool', [entry, prior]);
    });
    secondGrid.appendChild(labeledField('FADE IN (MS, BLANK = DEFAULT)', fadeInInput));

    const fadeOutInput = document.createElement('input');
    fadeOutInput.type = 'number';
    fadeOutInput.min = 0;
    fadeOutInput.className = 'block-priority-input';
    fadeOutInput.title = 'How long this entry fades to black when it ends. Blank = default.';
    fadeOutInput.placeholder = '180';
    fadeOutInput.value = entry.fadeOutMs != null ? entry.fadeOutMs : '';
    fadeOutInput.addEventListener('change', () => {
      const prior = cloneJson(entry);
      entry.fadeOutMs = fadeOutInput.value.trim() === '' ? null : parsePositiveInt(fadeOutInput.value, 0); fadeOutInput.value = entry.fadeOutMs != null ? entry.fadeOutMs : '';
      commitItemEdit('pool', [entry, prior]);
    });
    secondGrid.appendChild(labeledField('FADE OUT (MS, BLANK = DEFAULT)', fadeOutInput));

    const waitInput = document.createElement('input');
    waitInput.type = 'number';
    waitInput.min = 0;
    waitInput.className = 'block-priority-input';
    waitInput.title = 'A brief held beat on black after this entry ends, before the next thing starts. Blank = none.';
    waitInput.placeholder = '0';
    waitInput.value = entry.waitMs || '';
    waitInput.addEventListener('change', () => {
      const prior = cloneJson(entry);
      entry.waitMs = parsePositiveInt(waitInput.value, 0); waitInput.value = entry.waitMs;
      commitItemEdit('pool', [entry, prior]);
    });
    secondGrid.appendChild(labeledField('WAIT AFTER (MS, BLANK = NONE)', waitInput));

    if (typeDef.contentKind === 'video') {
      // Orthogonal to type — any video-kind entry can loop a background
      // clip with live templated text instead of playing a fixed file. See
      // renderDynamicText (playback.js) for the {placeholder} vocabulary
      // and entryDurationS (interstitials.js) for why a dynamic entry needs
      // its own author-set duration (a looping clip has no natural length).
      const dynamicLabel = document.createElement('label');
      dynamicLabel.className = 'shuffle-toggle';
      dynamicLabel.title = 'Loop a background clip with live templated text instead of a fixed video file';
      const dynamicCheckbox = document.createElement('input');
      dynamicCheckbox.type = 'checkbox';
      dynamicCheckbox.checked = !!entry.dynamic;
      dynamicCheckbox.addEventListener('change', () => {
        const prior = cloneJson(entry);
        entry.dynamic = dynamicCheckbox.checked;
        if (entry.dynamic) {
          entry.file = null;
          if (entry.durationS == null) entry.durationS = 15;
        } else {
          entry.bgFile = null;
          entry.text = null;
        }
        renderInterstitialsList();
        commitItemEdit('pool', [entry, prior]);
      });
      dynamicLabel.appendChild(dynamicCheckbox);
      dynamicLabel.appendChild(document.createTextNode('DYNAMIC'));
      body.appendChild(dynamicLabel);

      if (entry.dynamic) {
        const bgBtn = document.createElement('button');
        bgBtn.className = 'btn';
        bgBtn.textContent = entry.bgFile ? interstitialFileLabel(entry.bgFile) : 'CHOOSE BACKGROUND CLIP';
        bgBtn.addEventListener('click', async () => {
          const prior = cloneJson(entry);
          const path = await safeApi('Opening the file picker', () => window.api.selectVideo());
          if (!path) return;
          entry.bgFile = { path, source: 'local' };
          renderInterstitialsList();
          commitItemEdit('pool', [entry, prior]);
        });
        body.appendChild(bgBtn);
        if (getMediaSourceProviders().length) {
          body.appendChild(buildMediaSourcePickButton(async (providerId) => {
            const prior = cloneJson(entry);
            const picked = await pickSingleFileFromProvider(providerId);
            if (!picked) return;
            entry.bgFile = picked;
            renderInterstitialsList();
            commitItemEdit('pool', [entry, prior]);
          }));
        }

        const templateInput = document.createElement('input');
        templateInput.type = 'text';
        templateInput.placeholder = '{channel} {time} {nextTitle} {daysUntil} {episodesUntil} {dayNumber:12/1} {daysLeft:12/25}';
        templateInput.title = 'DAY {dayNumber:12/1} OF 25 counts calendar days from that month/day; {daysLeft:12/25} counts down to it. Both stay blank outside the range.';
        templateInput.value = entry.text || '';
        templateInput.addEventListener('input', () => {
          const prior = cloneJson(entry);
          entry.text = templateInput.value;
          commitItemEdit('pool', [entry, prior], { coalesce: `pool:${entry.id}:text` });
        });
        body.appendChild(labeledField('TEMPLATE TEXT', templateInput, { wide: true }));

        const durationInput = document.createElement('input');
        durationInput.type = 'number';
        durationInput.min = 1;
        durationInput.className = 'block-priority-input';
        durationInput.title = 'How long the looping clip+text plays for — a background has no natural length of its own';
        durationInput.value = entry.durationS || 15;
        durationInput.addEventListener('change', () => {
          const prior = cloneJson(entry);
          entry.durationS = parsePositiveInt(durationInput.value, 15); durationInput.value = entry.durationS;
          commitItemEdit('pool', [entry, prior]);
        });
        secondGrid.appendChild(labeledField('SECONDS', durationInput));
      } else {
        const fileBtn = document.createElement('button');
        fileBtn.className = 'btn';
        fileBtn.textContent = entry.file ? interstitialFileLabel(entry.file) : 'CHOOSE FILE';
        fileBtn.addEventListener('click', async () => {
          const prior = cloneJson(entry);
          const path = await safeApi('Opening the file picker', () => window.api.selectVideo());
          if (!path) return;
          const duration = await probeDuration(path);
          if (!(duration > 0)) { showScanStatus('COULD NOT READ THAT VIDEO — NOT CHANGED', 4000); return; }
          entry.file = { path, source: 'local', duration };
          renderInterstitialsList();
          commitItemEdit('pool', [entry, prior]);
        });
        body.appendChild(fileBtn);
        if (getMediaSourceProviders().length) {
          body.appendChild(buildMediaSourcePickButton(async (providerId) => {
            const prior = cloneJson(entry);
            const picked = await pickSingleFileFromProvider(providerId);
            if (!picked) return;
            entry.file = picked;
            renderInterstitialsList();
            commitItemEdit('pool', [entry, prior]);
          }));
        }
      }
    } else {
      const textInput = document.createElement('input');
      textInput.type = 'text';
      textInput.placeholder = typeDef.textPlaceholder || 'TEXT OVERRIDE (BLANK = AUTO)';
      textInput.value = entry.text || '';
      textInput.addEventListener('input', () => {
        const prior = cloneJson(entry);
        entry.text = textInput.value;
        commitItemEdit('pool', [entry, prior], { coalesce: `pool:${entry.id}:text` });
      });
      body.appendChild(labeledField('TEXT', textInput, { wide: true }));
    }

    body.appendChild(secondGrid);

    card.appendChild(body);
    return card;
}

// ---------- Bulk bumper/ad preview ----------
// Plays a channel-group's whole set of video/audio pool entries back-to-back
// through the same shared #player element every other playback path in this
// app uses (see the single-video-element rule) — safe to do from the setup
// screen specifically because #tv-screen (the only place #player is
// visible) is hidden while on setup, so this never visibly hijacks a live
// picture; showTvScreen() always re-tunes fresh via tuneToChannel on the
// way back in, so there's nothing to restore afterward. Capped at 8s per
// entry — long enough to confirm "this is the right bumper," not a full
// unattended watch-through.
const BULK_PREVIEW_MAX_MS = 8000;
let bulkPreviewActive = false;
let bulkPreviewCancelled = false;

// The wait is sliced so STOP, leaving setup, or tuning away ends it within a tick
// instead of letting the remaining entries keep taking over #player on the TV.
let bulkPreviewWake = null;
/**
 * Whether the setup screen is currently showing.
 * @returns {boolean} True when `#setup-screen` is visible.
 */
const setupScreenVisible = () => {
  const el = document.getElementById('setup-screen');
  return !!el && !el.classList.contains('hidden');
};

/**
 * Waits up to `ms`, ending early when the preview is stopped or the setup screen is hidden.
 * @param {number} ms Longest wait in milliseconds.
 * @returns {Promise<void>}
 */
function abortableWait(ms) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let timer = null;
    const done = () => { clearTimeout(timer); bulkPreviewWake = null; resolve(); };
    bulkPreviewWake = done;
    const tick = () => {
      if (bulkPreviewCancelled || !setupScreenVisible() || Date.now() - startedAt >= ms) { done(); return; }
      timer = setTimeout(tick, 150);
    };
    tick();
  });
}

/**
 * Plays each entry's video on the TV player in turn, up to eight seconds each, until stopped.
 * @param {Array<object>} entries Pool entries with a `file` or `bgFile`.
 * @param {?HTMLButtonElement} btn The STOP PREVIEW button, relabelled with progress.
 * @returns {Promise<void>}
 */
async function startBulkPreview(entries, btn) {
  bulkPreviewActive = true;
  bulkPreviewCancelled = false;
  for (let i = 0; i < entries.length; i++) {
    if (bulkPreviewCancelled || !setupScreenVisible()) break;
    const entry = entries[i];
    const f = entry.file || entry.bgFile;
    if (btn) btn.textContent = `■ STOP PREVIEW (${i + 1}/${entries.length})`;
    try {
      const resolved = await window.api.resolvePlayablePath(f.source || 'local', f.path);
      const url = await window.api.toFileUrl(resolved.path);
      if (bulkPreviewCancelled || !setupScreenVisible()) break;
      player.src = url;
      await player.play().catch(() => {});
      const durationMs = f.duration ? Math.min(BULK_PREVIEW_MAX_MS, f.duration * 1000) : BULK_PREVIEW_MAX_MS;
      // eslint-disable-next-line no-await-in-loop -- intentionally sequential, this is a one-at-a-time preview
      await abortableWait(durationMs);
    } catch (e) { /* a file that fails to resolve/play is skipped, not fatal to the rest of the run */ }
  }
  bulkPreviewActive = false;
  player.pause();
  renderInterstitialsList(); // resets every group's preview button back to its default label
}

/**
 * Stops a running bulk preview and wakes its current wait.
 */
function stopBulkPreview() {
  bulkPreviewCancelled = true;
  if (bulkPreviewWake) bulkPreviewWake();
}

/**
 * Ends a running preview immediately. Safe to call anywhere (no-op when idle);
 * the run also notices on its own when #setup-screen is hidden.
 */
export function cancelBulkPreview() {
  if (bulkPreviewActive) stopBulkPreview();
}

/**
 * Redraws the pool list (grouped by channel, filtered) and the selected entry's editor in the detail pane.
 */
export function renderInterstitialsList() {
  interstitialsListEl.innerHTML = '';
  if (interstitialsDetailEl) interstitialsDetailEl.innerHTML = '';
  const pool = S.config.interstitials.pool;
  populateInterstitialsFilterOptions();
  renderInterstitialsBulkBar();

  if (pool.length === 0) {
    interstitialsListEl.appendChild(emptyState('No bumpers or ads yet. Until you add some, station IDs use plain text and breaks stay silent.',
      { label: '+ ADD FROM FOLDER', run: () => document.getElementById('interstitials-add-folder-btn')?.click() }));
    return;
  }

  const groups = groupInterstitialsByChannel(pool);
  if (groups.length === 0) {
    interstitialsListEl.appendChild(emptyState('No entries match the search and filters.', {
      label: 'CLEAR FILTERS',
      run: () => {
        interstitialsSearchEl.value = '';
        interstitialsSearchEl.dispatchEvent(new Event('input', { bubbles: true }));
        interstitialsFilterTypeEl.value = 'any';
        interstitialsFilterTypeEl.dispatchEvent(new Event('change', { bubbles: true }));
        interstitialsFilterChannelEl.value = 'all';
        interstitialsFilterChannelEl.dispatchEvent(new Event('change', { bubbles: true }));
      },
    }));
    return;
  }

  interstitialsListEl.appendChild(buildPoolTableHead());
  // A search opens every group it matches in, so what it found is in view.
  const searching = !!interstitialsSearchText;
  groups.forEach((group) => {
    const collapsed = !searching && !openedInterstitialGroups.has(group.key);
    const header = document.createElement('div');
    header.className = 'interstitials-group-header' + (collapsed ? ' collapsed' : '') + (group.removed ? ' is-missing' : '');
    if (group.removed) header.title = 'This channel no longer exists. Move these entries to another channel or delete them; a new channel given this number would use them.';
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', String(!collapsed));
    header.tabIndex = 0;
    const chevron = document.createElement('span');
    chevron.className = 'interstitials-group-chevron';
    chevron.textContent = '▾';
    header.appendChild(chevron);
    header.appendChild(document.createTextNode(group.label + ' '));
    const count = document.createElement('span');
    count.className = 'interstitials-group-count';
    count.textContent = `(${group.items.length} — ${typeBreakdownText(group.items)})`;
    header.appendChild(count);

    const playable = group.items.filter(({ entry }) => (entry.file && entry.file.path) || (entry.bgFile && entry.bgFile.path));
    if (playable.length) {
      const previewBtn = document.createElement('button');
      previewBtn.className = 'btn interstitials-group-preview-btn';
      previewBtn.textContent = `▶ PREVIEW POOL (${playable.length})`;
      previewBtn.title = 'Plays every video/audio entry in this group back-to-back (up to 8s each) — muted picture, since this only runs while you\'re on the setup screen, not live TV.';
      previewBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (bulkPreviewActive) { stopBulkPreview(); return; }
        startBulkPreview(playable.map(({ entry }) => entry), previewBtn);
      });
      header.appendChild(previewBtn);
    }

    // Selects (or, toggled, deselects) every entry in this one channel
    // group at once — the direct route to "select everything for CH 5" a
    // group header naturally invites, versus the existing global SELECT
    // ALL (which only respects whatever the filter bar happens to be set
    // to right now). Turns on bulk mode automatically if it wasn't already,
    // same as clicking a single entry's own checkbox already does.
    const groupIds = group.items.map(({ entry }) => entry.id);
    const groupAllSelected = groupIds.every((id) => selectedInterstitialEntries.has(id));
    const selectGroupBtn = document.createElement('button');
    selectGroupBtn.className = 'btn interstitials-group-select-btn';
    selectGroupBtn.textContent = groupAllSelected ? 'DESELECT ALL IN GROUP' : `SELECT ALL IN GROUP (${groupIds.length})`;
    selectGroupBtn.title = 'Select (or deselect) every entry in this channel group for a bulk action below — channel/tag apply, remove, etc.';
    selectGroupBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!interstitialsBulkMode) {
        interstitialsBulkMode = true;
        interstitialsBulkToggleBtn.classList.add('active');
        interstitialsBulkToggleBtn.textContent = 'DONE SELECTING';
      }
      if (groupAllSelected) groupIds.forEach((id) => selectedInterstitialEntries.delete(id));
      else groupIds.forEach((id) => selectedInterstitialEntries.add(id));
      renderInterstitialsList();
    });
    header.appendChild(selectGroupBtn);

    header.addEventListener('click', () => {
      if (openedInterstitialGroups.has(group.key)) openedInterstitialGroups.delete(group.key);
      else openedInterstitialGroups.add(group.key);
      renderInterstitialsList();
    });
    header.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === header) { e.preventDefault(); header.click(); }
    });
    interstitialsListEl.appendChild(header);

    if (collapsed) return;
    renderGroupRows(sortPoolItems(group.items), pool, header);
  });

  // The detail pane: the selected entry, or the first one the filters show.
  const visible = groups.flatMap((group) => group.items);
  let selected = pool.findIndex((entry) => entry.id === selectedPoolEntryId);
  // A filter that hides the selected entry moves the selection to what it shows.
  if (visible.length && (selected === -1 || !visible.some((item) => item.entry.id === selectedPoolEntryId))) {
    selectedPoolEntryId = visible[0].entry.id;
    selected = visible[0].idx;
    interstitialsListEl.querySelector(`.interstitial-card[data-item-id="${CSS.escape(selectedPoolEntryId)}"]`)?.classList.add('selected');
  }
  if (interstitialsDetailEl && selected !== -1) {
    const detailCard = buildInterstitialCard(pool[selected], selected, pool, { detail: true });
    keepListRowInStep(detailCard, interstitialsListEl, () => {
      const index = pool.indexOf(pool.find((entry) => entry.id === selectedPoolEntryId));
      return index === -1 ? null : buildInterstitialCard(pool[index], index, pool);
    });
    interstitialsDetailEl.appendChild(detailCard);
  }
}

/**
 * An edit in a detail pane changes what its list row summarizes (weight,
 * title, tags); rebuild just that row, leaving the editor and its focus alone.
 * @param {HTMLElement} detailCard The detail pane's editor card.
 * @param {HTMLElement} listEl The list containing the matching row.
 * @param {() => ?HTMLElement} buildRow Builds a fresh summary row.
 */
function keepListRowInStep(detailCard, listEl, buildRow) {
  const refresh = () => {
    const id = detailCard.dataset.itemId;
    const current = listEl.querySelector(`.interstitial-card[data-item-id="${CSS.escape(id)}"]`);
    const next = buildRow();
    if (current && next) current.replaceWith(next);
  };
  detailCard.addEventListener('change', refresh);
  detailCard.addEventListener('input', debounce(refresh, 250));
}

// Debounced list re-render for the search box (see the note above entrySearchHaystack).
const debouncedRenderInterstitialsList = debounce(() => renderInterstitialsList(), 150);
interstitialsSearchEl.addEventListener('input', () => {
  interstitialsSearchText = interstitialsSearchEl.value.trim().toLowerCase();
  debouncedRenderInterstitialsList();
});
interstitialsFilterTypeEl.addEventListener('change', () => {
  interstitialsFilterType = interstitialsFilterTypeEl.value;
  renderInterstitialsList();
});
interstitialsFilterChannelEl.addEventListener('change', () => {
  interstitialsFilterChannel = interstitialsFilterChannelEl.value;
  renderInterstitialsList();
});

// Expand/collapse-all — once a pool has dozens of entries across several
// channel groups, clicking each one open/closed individually to scan or tidy
// up the whole thing stops being practical.


// ---------- Bulk select mode ----------

/**
 * Pool entries that pass the current filters.
 * @returns {Array<object>} The visible pool entries.
 */
function visibleInterstitialEntries() {
  return S.config.interstitials.pool.filter((entry) => entryMatchesFilters(entry));
}

/**
 * Shows or hides the pool's bulk-edit bar and refreshes its count and channel select.
 */
function renderInterstitialsBulkBar() {
  const count = selectedInterstitialEntries.size;
  interstitialsBulkBarEl.classList.toggle('hidden', !interstitialsBulkMode || count === 0);
  interstitialsBulkCountEl.textContent = `${count} SELECTED`;

  const chVal = interstitialsBulkChannelSelectEl.value || 'any';
  interstitialsBulkChannelSelectEl.innerHTML = '<option value="any">ANY CHANNEL</option>';
  sortedChannels().forEach((c) => {
    const opt = document.createElement('option');
    opt.value = String(c.number);
    opt.textContent = `CH ${c.number}${c.name ? ' — ' + c.name : ''}`;
    interstitialsBulkChannelSelectEl.appendChild(opt);
  });
  interstitialsBulkChannelSelectEl.value = chVal;
}

/**
 * The pool entries currently selected in bulk mode.
 * @returns {Array<object>} Selected pool entries, in pool order.
 */
function selectedInterstitialEntryObjs() {
  const pool = S.config.interstitials.pool;
  return pool.filter((entry) => selectedInterstitialEntries.has(entry.id));
}

interstitialsBulkToggleBtn.addEventListener('click', () => {
  interstitialsBulkMode = !interstitialsBulkMode;
  if (!interstitialsBulkMode) selectedInterstitialEntries.clear();
  interstitialsBulkToggleBtn.classList.toggle('active', interstitialsBulkMode);
  interstitialsBulkToggleBtn.textContent = interstitialsBulkMode ? 'DONE SELECTING' : 'SELECT ENTRIES';
  renderInterstitialsList();
});

interstitialsBulkSelectAllBtn.addEventListener('click', () => {
  const visible = visibleInterstitialEntries();
  const allSelected = visible.every((e) => selectedInterstitialEntries.has(e.id));
  if (allSelected) visible.forEach((e) => selectedInterstitialEntries.delete(e.id));
  else visible.forEach((e) => selectedInterstitialEntries.add(e.id));
  renderInterstitialsList();
});

interstitialsBulkChannelApplyBtn.addEventListener('click', () => {
  const val = interstitialsBulkChannelSelectEl.value;
  const channelAffinity = val === 'any' ? 'any' : parseChannelNumber(val);
  const targets = selectedInterstitialEntryObjs();
  const priors = targets.map((entry) => [entry, cloneJson(entry)]);
  targets.forEach((entry) => {
    entry.channelAffinity = channelAffinity;
    entry.blockAffinity = null; // stale once the channel changes — see the single-entry channelSelect handler above
  });
  if (priors.length) commitItemEdit('pool', priors, { label: `Set channel for ${priors.length} ad pool entr${priors.length === 1 ? 'y' : 'ies'}` });
  renderInterstitialsList();
});

interstitialsBulkTagApplyBtn.addEventListener('click', () => {
  const tag = interstitialsBulkTagInputEl.value.trim().toLowerCase();
  if (!tag) return;
  const targets = selectedInterstitialEntryObjs();
  const priors = targets.map((entry) => [entry, cloneJson(entry)]);
  targets.forEach((entry) => {
    const tags = new Set(entry.contentTags || []);
    tags.add(tag);
    entry.contentTags = Array.from(tags);
  });
  if (priors.length) commitItemEdit('pool', priors, { label: `Tag ${priors.length} ad pool entr${priors.length === 1 ? 'y' : 'ies'}` });
  interstitialsBulkTagInputEl.value = '';
  renderInterstitialsList();
});

interstitialsBulkRemoveBtn.addEventListener('click', async () => {
  const targets = selectedInterstitialEntryObjs();
  if (!targets.length) return;
  if (!(await confirmDialog(`Remove ${targets.length} selected pool entr${targets.length === 1 ? 'y' : 'ies'}? You can undo this.`))) return;
  dispatch(targets.map((e) => ({ type: 'item.remove', collection: 'pool', id: e.id })),
    { label: `Remove ${targets.length} ad pool entr${targets.length === 1 ? 'y' : 'ies'}` });
  selectedInterstitialEntries.clear();
  renderInterstitialsList();
});

interstitialsAddEntryBtn.addEventListener('click', () => {
  const entry = newInterstitialPoolEntry({});
  dispatch({ type: 'item.insert', collection: 'pool', item: entry });
  selectedPoolEntryId = entry.id; // open it straight away — a fresh entry has nothing worth summarizing yet
  renderInterstitialsList();
});

interstitialsAddFolderBtn.addEventListener('click', async () => {
  const folder = await safeApi('Opening the file picker', () => window.api.selectFolder());
  if (!folder) return;

  showScanStatus('SCANNING INTERSTITIALS FOLDER…');
  let paths;
  try {
    paths = await window.api.scanFolder('local', folder);
  } catch (err) {
    showScanStatus(`COULD NOT SCAN THAT FOLDER — ${String((err && err.message) || err).slice(0, 100).toUpperCase()}`);
    hideScanStatusAfter(4000);
    return;
  }
  hideScanStatus();
  if (!paths || !paths.length) {
    showScanStatus('NO VIDEO FILES FOUND IN THAT FOLDER', 2500);
    return;
  }
  const options = await promptBatchImportOptions(paths.length);
  if (!options) return;
  const added = [];
  let unreadable = 0;
  for (let i = 0; i < paths.length; i++) {
    showScanStatus(`PROBING ${i + 1} / ${paths.length}…`);
    // eslint-disable-next-line no-await-in-loop
    const duration = await probeDuration(paths[i]);
    if (!(duration > 0)) { unreadable++; continue; }
    added.push(newInterstitialPoolEntry({
      file: { path: paths[i], source: 'local', duration },
      type: options.type,
      channelAffinity: options.channelAffinity,
      contentTags: options.contentTags,
    }));
  }
  if (unreadable) showScanStatus(`${unreadable} UNREADABLE FILE${unreadable === 1 ? '' : 'S'} SKIPPED`, 5000);
  else hideScanStatus();
  if (!added.length) return;
  addPoolEntries(added);
  renderInterstitialsList();
});

// AD PRESETS — named break layouts targeted at tagged content (see the
// TITLES tab's per-file tags field), specific channels, or both — an
// alternative to scoping a break structure via a channel or block's own
// commercials override. Each preset is a `commercials`-shaped object (same
// timing/intervalMinutes/breakpoints/podMin/podMax fields resolveBreakAt
// already reads off a channel or block's own commercials config — see
// resolveActiveCommercials, schedule.js) plus channels + contentTags + a
// name, so it's a drop-in match for the exact same resolution code with zero
// special-casing at playback time.

/**
 * Makes a new unique ad preset id.
 * @returns {string} The id.
 */
function randomPresetId() {
  return `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * A new, empty ad preset with default timing.
 * @returns {object} The preset config.
 */
function freshPreset() {
  return {
    id: randomPresetId(), name: '', enabled: true, channels: [], contentTags: [],
    timing: 'interval', intervalMinutes: null, breakpoints: null, podMin: 1, podMax: 1,
  };
}

// Same ephemeral-UI-state treatment as the pool's filter/expand state above.
let presetsSearchText = '';
// Presets used to always render fully expanded — fine for a handful, but
// unreadable once there are a couple dozen. Now default-collapsed to a
// one-line summary, same as pool entries.
// Presets are a list + detail too (see selectedPoolEntryId).
let selectedPresetId = null;
// Same scoping as justToggledEntryId above — only an actual click plays the
// reveal, not a search-driven rebuild.
let justToggledPresetId = null;

/**
 * Whether a preset's name or content tags contain the preset search text.
 * @param {object} preset The ad preset config.
 * @returns {boolean} True when it matches (or there is no search).
 */
function presetMatchesSearch(preset) {
  if (!presetsSearchText) return true;
  const haystack = [preset.name, ...(preset.contentTags || [])].filter(Boolean).join(' ').toLowerCase();
  return haystack.includes(presetsSearchText);
}

/**
 * Builds an ad preset's summary row, or its full editor for the detail pane.
 * @param {object} preset The ad preset config.
 * @param {number} idx The preset's index in `presets`.
 * @param {Array<object>} presets The presets array.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.detail=false] Build the full editor instead of the summary row.
 * @returns {HTMLDivElement} The row or editor element.
 */
function buildPresetRow(preset, idx, presets, { detail = false } = {}) {
  const isOpen = detail;
  const card = document.createElement('div');
  card.className = 'interstitial-card' + (isOpen ? ' open' : '') + (!detail && selectedPresetId === preset.id ? ' selected' : '');
  card.dataset.itemId = preset.id;
  card.style.borderLeftColor = 'var(--gold)';

  const header = document.createElement('div');
  header.className = 'interstitial-card-summary';
  header.setAttribute('role', 'button');
  header.setAttribute('aria-expanded', String(isOpen));
  header.tabIndex = 0;

  const chevron = document.createElement('span');
  chevron.className = 'interstitial-card-chevron';
  chevron.textContent = '▸';
  header.appendChild(chevron);

  const enabledLabel = document.createElement('label');
  enabledLabel.className = 'shuffle-toggle';
  const enabledCheckbox = document.createElement('input');
  enabledCheckbox.type = 'checkbox';
  enabledCheckbox.title = 'Enabled';
  enabledCheckbox.checked = preset.enabled !== false;
  enabledCheckbox.addEventListener('click', (e) => e.stopPropagation());
  enabledCheckbox.addEventListener('change', () => {
    const prior = cloneJson(preset);
    preset.enabled = enabledCheckbox.checked;
    commitItemEdit('presets', [preset, prior]);
  });
  enabledLabel.appendChild(enabledCheckbox);
  header.appendChild(enabledLabel);

  const title = document.createElement('span');
  title.className = 'interstitial-card-title';
  title.textContent = preset.name && preset.name.trim() ? preset.name : '(untitled preset)';
  header.appendChild(title);

  if (preset.channels && preset.channels.length) {
    const chWrap = document.createElement('span');
    chWrap.className = 'interstitial-card-tags';
    preset.channels.slice(0, 3).forEach((num) => {
      const chip = document.createElement('span');
      chip.className = 'interstitial-tag-chip';
      chip.textContent = `CH ${String(num).padStart(2, '0')}`;
      chWrap.appendChild(chip);
    });
    header.appendChild(chWrap);
  }

  if (preset.contentTags && preset.contentTags.length) {
    const tagsWrap = document.createElement('span');
    tagsWrap.className = 'interstitial-card-tags';
    preset.contentTags.slice(0, 3).forEach((t) => {
      const chip = document.createElement('span');
      chip.className = 'interstitial-tag-chip';
      chip.textContent = t;
      tagsWrap.appendChild(chip);
    });
    header.appendChild(tagsWrap);
  }

  const meta = document.createElement('span');
  meta.className = 'interstitial-card-meta';
  meta.textContent = preset.enabled === false ? 'DISABLED' : (preset.timing || 'interval').toUpperCase();
  header.appendChild(meta);

  const removePreset = async () => {
    if (!(await confirmDialog(`Remove the "${preset.name || 'untitled'}" ad preset? You can undo this.`))) return;
    dispatch({ type: 'item.remove', collection: 'presets', id: preset.id });
    if (selectedPresetId === preset.id) selectedPresetId = null;
    renderPresetsList();
  };
  if (detail) {
    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn remove-btn';
    removeBtn.textContent = 'REMOVE';
    removeBtn.addEventListener('click', (e) => { e.stopPropagation(); removePreset(); });
    header.appendChild(removeBtn);
  } else {
    card.dataset.rowMenu = '';
    header.appendChild(MenuButton({
      label: `Actions for ${preset.name || 'untitled preset'}`,
      groups: [
        [{
          label: 'Duplicate',
          run: () => {
            const copy = { ...cloneJson(preset), id: freshPreset().id, name: `${preset.name || 'Untitled'} copy` };
            dispatch({ type: 'item.insert', collection: 'presets', item: copy }, { label: 'Duplicate ad preset' });
            selectedPresetId = copy.id;
            renderPresetsList();
          },
        }],
        [{ label: 'Remove preset…', run: removePreset, danger: true }],
      ],
    }).button);
  }

  header.addEventListener('click', () => {
    if (detail) return;
    selectedPresetId = preset.id;
    justToggledPresetId = preset.id;
    renderPresetsList();
    presetsListEl.querySelector(`.interstitial-card[data-item-id="${CSS.escape(preset.id)}"] .interstitial-card-summary`)?.focus();
  });
  header.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === header) { e.preventDefault(); header.click(); }
  });
  card.appendChild(header);

  if (!isOpen) return card;

  const body = document.createElement('div');
  body.className = 'interstitial-card-body';
  if (justToggledPresetId === preset.id) {
    body.classList.add('reveal');
    justToggledPresetId = null;
  }

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'title-row-input';
  nameInput.placeholder = 'e.g. 30-MIN CARTOON, 2 EPS';
  nameInput.value = preset.name || '';
  nameInput.addEventListener('input', () => {
    const prior = cloneJson(preset);
    preset.name = nameInput.value;
    title.textContent = preset.name && preset.name.trim() ? preset.name : '(untitled preset)';
    commitItemEdit('presets', [preset, prior], { coalesce: `presets:${preset.id}:name` });
  });
  body.appendChild(labeledField('PRESET NAME', nameInput, { wide: true }));

  const channelsContainer = document.createElement('div');
  const chSelect = document.createElement('select');
  chSelect.className = 'block-hour-select flow-select';
  chSelect.setAttribute('aria-label', 'Target channels');

  const optAll = document.createElement('option');
  optAll.value = 'all';
  optAll.textContent = 'ALL CHANNELS';
  chSelect.appendChild(optAll);

  sortedChannels().forEach((c) => {
    const opt = document.createElement('option');
    opt.value = String(c.number);
    opt.textContent = `CH ${formatChannelNumber(c.number)} ${c.name || 'UNTITLED'}`;
    chSelect.appendChild(opt);
  });

  const pillsWrap = document.createElement('div');
  pillsWrap.className = 'flow-channel-pills-wrap';

  const renderChannelPills = () => {
    pillsWrap.innerHTML = '';
    const selected = preset.channels || [];
    if (!selected.length) {
      const badge = document.createElement('span');
      badge.className = 'flow-channel-pill all-chs';
      badge.textContent = '🌐 ALL CHANNELS';
      pillsWrap.appendChild(badge);
    } else {
      selected.forEach((num) => {
        const chObj = getChannel(num);
        const pill = document.createElement('span');
        pill.className = 'flow-channel-pill';
        pill.textContent = `CH ${String(num).padStart(2, '0')}${chObj && chObj.name ? ' (' + chObj.name + ')' : ''} `;
        const removeBtn = document.createElement('span');
        removeBtn.className = 'pill-remove';
        removeBtn.textContent = '✕';
        removeBtn.addEventListener('click', (e) => {
          const prior = cloneJson(preset);
          e.stopPropagation();
          preset.channels = preset.channels.filter((n) => n !== num);
          renderChannelPills();
          commitItemEdit('presets', [preset, prior]);
        });
        pill.appendChild(removeBtn);
        pillsWrap.appendChild(pill);
      });
    }
  };

  chSelect.addEventListener('change', () => {
    const prior = cloneJson(preset);
    const val = chSelect.value;
    if (val === 'all') {
      preset.channels = [];
    } else {
      const num = parseChannelNumber(val);
      if (!preset.channels) preset.channels = [];
      if (!preset.channels.includes(num)) {
        preset.channels.push(num);
      }
    }
    chSelect.value = 'all';
    renderChannelPills();
    commitItemEdit('presets', [preset, prior]);
  });

  renderChannelPills();
  channelsContainer.appendChild(chSelect);
  channelsContainer.appendChild(pillsWrap);
  body.appendChild(labeledField('APPLIES TO CHANNELS', channelsContainer, { wide: true }));

  const tagsInput = document.createElement('input');
  tagsInput.type = 'text';
  tagsInput.className = 'title-row-input';
  tagsInput.placeholder = 'e.g. cartoon, cartoon-30';
  tagsInput.value = (preset.contentTags || []).join(', ');
  const presetDeadTagWarning = buildDeadTagWarning(() => preset.contentTags);
  tagsInput.addEventListener('change', () => {
    const prior = cloneJson(preset);
    const tags = tagsInput.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    preset.contentTags = tags;
    presetDeadTagWarning.refresh();
    commitItemEdit('presets', [preset, prior]);
  });
  body.appendChild(labeledField('APPLIES TO CONTENT TAGGED (BLANK = ANY)', attachTagAutocomplete(tagsInput), { wide: true }));
  body.appendChild(presetDeadTagWarning.el);

  const grid = document.createElement('div');
  grid.className = 'field-grid';

  const timingSelect = document.createElement('select');
  timingSelect.className = 'block-hour-select';
  [
    ['interval', 'ON A TIMER'],
    ['everyNMinutes', 'EVERY N MIN'],
    ['breakpoints', 'AT SET POINTS (%)'],
    ['pre', 'BEFORE'],
    ['post', 'AFTER'],
    ['both', 'BEFORE & AFTER'],
  ].forEach(([value, label]) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    timingSelect.appendChild(opt);
  });
  timingSelect.value = preset.timing || 'interval';
  timingSelect.addEventListener('change', () => {
    const prior = cloneJson(preset);
    preset.timing = timingSelect.value;
    renderPresetsList();
    commitItemEdit('presets', [preset, prior]);
  });
  grid.appendChild(labeledField('TIMING', timingSelect));

  if (preset.timing === 'interval' || preset.timing === 'everyNMinutes') {
    const intervalInput = document.createElement('input');
    intervalInput.type = 'number';
    intervalInput.min = 1;
    intervalInput.className = 'block-priority-input';
    intervalInput.value = preset.intervalMinutes || '';
    intervalInput.placeholder = '10';
    intervalInput.addEventListener('change', () => {
      const prior = cloneJson(preset);
      preset.intervalMinutes = parsePositiveInt(intervalInput.value, null); intervalInput.value = preset.intervalMinutes != null ? preset.intervalMinutes : '';
      commitItemEdit('presets', [preset, prior]);
    });
    grid.appendChild(labeledField('EVERY (MIN)', intervalInput));
  }

  if (preset.timing === 'breakpoints') {
    const bpInput = document.createElement('input');
    bpInput.type = 'text';
    bpInput.className = 'title-row-input';
    bpInput.placeholder = 'e.g. 20, 45, 70';
    bpInput.value = (preset.breakpoints || []).join(', ');
    bpInput.addEventListener('change', () => {
      const prior = cloneJson(preset);
      const pts = bpInput.value.split(',')
        .map((v) => parseFloat(v.trim()))
        .filter((v) => Number.isFinite(v) && v > 0 && v < 100);
      preset.breakpoints = pts.length ? pts : null;
      commitItemEdit('presets', [preset, prior]);
      renderPresetsList(); // re-syncs the drag track below to whatever was just typed
    });
    grid.appendChild(labeledField('BREAK POINTS (%)', bpInput));
    const track = buildBreakpointTrack(
      () => preset.breakpoints,
      (pts) => {
        preset.breakpoints = pts;
        commitInPlace({ type: 'item.set', collection: 'presets', id: preset.id, fields: { breakpoints: pts } }, { coalesce: `presets:${preset.id}:breakpoints` });
      },
      bpInput,
    );
    grid.appendChild(labeledField('DRAG TO SET', track, { wide: true }));
  }

  const podRow = document.createElement('div');
  podRow.className = 'block-card-row';
  const podMinInput = document.createElement('input');
  podMinInput.type = 'number';
  podMinInput.min = 1;
  podMinInput.className = 'block-priority-input';
  podMinInput.value = preset.podMin || 1;
  podMinInput.addEventListener('change', () => {
    const prior = cloneJson(preset);
    preset.podMin = parsePositiveInt(podMinInput.value, 1); podMinInput.value = preset.podMin;
    if ((preset.podMax || 1) < preset.podMin) {
      preset.podMax = preset.podMin;
      podMaxInput.value = preset.podMax;
    }
    podMaxInput.min = preset.podMin;
    commitItemEdit('presets', [preset, prior]);
  });
  podRow.appendChild(podMinInput);
  const podSep = document.createElement('span');
  podSep.className = 'block-count';
  podSep.textContent = 'TO';
  podRow.appendChild(podSep);
  const podMaxInput = document.createElement('input');
  podMaxInput.type = 'number';
  podMaxInput.min = preset.podMin || 1;
  podMaxInput.className = 'block-priority-input';
  podMaxInput.value = preset.podMax || 1;
  podMaxInput.addEventListener('change', () => {
    const prior = cloneJson(preset);
    preset.podMax = Math.max(parsePositiveInt(podMaxInput.value, 1), preset.podMin || 1);
    podMaxInput.value = preset.podMax;
    commitItemEdit('presets', [preset, prior]);
  });
  podRow.appendChild(podMaxInput);
  grid.appendChild(labeledField('SPOTS PER BREAK', podRow));

  body.appendChild(grid);
  card.appendChild(body);
  return card;
}

/**
 * Redraws the ad preset list and the selected preset's editor in the detail pane.
 */
export function renderPresetsList() {
  presetsListEl.innerHTML = '';
  if (presetsDetailEl) presetsDetailEl.innerHTML = '';
  const presets = S.config.interstitials.presets;
  if (!presets.length) {
    presetsListEl.appendChild(emptyState('No ad presets yet. Every show uses its own channel\'s ad settings.',
      { label: '+ ADD PRESET', run: () => presetsAddBtn.click() }));
    return;
  }
  const visible = presets
    .map((preset, idx) => ({ preset, idx }))
    .filter(({ preset }) => presetMatchesSearch(preset));
  if (!visible.length) {
    presetsListEl.appendChild(emptyState('No presets match that search.', {
      label: 'CLEAR SEARCH',
      run: () => { presetsSearchEl.value = ''; presetsSearchEl.dispatchEvent(new Event('input', { bubbles: true })); presetsSearchEl.focus(); },
    }));
    return;
  }
  visible.forEach(({ preset, idx }) => {
    presetsListEl.appendChild(buildPresetRow(preset, idx, presets));
  });
  let selected = presets.findIndex((preset) => preset.id === selectedPresetId);
  if (selected === -1 || !visible.some((item) => item.preset.id === selectedPresetId)) {
    selectedPresetId = visible[0].preset.id;
    selected = visible[0].idx;
    presetsListEl.querySelector(`.interstitial-card[data-item-id="${CSS.escape(selectedPresetId)}"]`)?.classList.add('selected');
  }
  if (presetsDetailEl) {
    const detailCard = buildPresetRow(presets[selected], selected, presets, { detail: true });
    keepListRowInStep(detailCard, presetsListEl, () => {
      const index = presets.findIndex((preset) => preset.id === selectedPresetId);
      return index === -1 ? null : buildPresetRow(presets[index], index, presets);
    });
    presetsDetailEl.appendChild(detailCard);
  }
}

// Debounced list re-render for the preset search box.
const debouncedRenderPresetsList = debounce(() => renderPresetsList(), 150);
presetsSearchEl.addEventListener('input', () => {
  presetsSearchText = presetsSearchEl.value.trim().toLowerCase();
  debouncedRenderPresetsList();
});


presetsAddBtn.addEventListener('click', () => {
  const preset = freshPreset();
  dispatch({ type: 'item.insert', collection: 'presets', item: preset });
  selectedPresetId = preset.id; // open it straight away — a fresh preset has nothing worth summarizing yet
  renderPresetsList();
});

/**
 * Rebuilt each time the setup screen shows, same as renderLogoBugEditor/
 * renderDynamicOverlaysEditor (setup-settings.js) — this editor only
 * mutates the array it's handed, it doesn't re-read S.config on its own.
 */
export function renderPreemptionWindowsEditor() {
  if (!preemptionWindowsEditorEl) return;
  preemptionWindowsEditorEl.innerHTML = '';
  preemptionWindowsEditorEl.appendChild(buildPreemptionWindowsEditor(
    () => S.config.preemptionWindows,
    (windows) => {
      S.config.preemptionWindows = windows;
      commitInPlace({ type: 'settings.set', path: ['preemptionWindows'], value: windows }, { coalesce: 'preemptionWindows' });
    },
  ));
}

/**
 * Fills the auto-standby controls from config.
 */
export function renderStandbyPanel() {
  const sb = S.config.autoStandby;
  standbyEnabledEl.checked = !!sb.enabled;
  standbyIntervalEl.value = sb.intervalMinutes || 15;
}

standbyEnabledEl.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['autoStandby', 'enabled'], value: standbyEnabledEl.checked });
});

standbyIntervalEl.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['autoStandby', 'intervalMinutes'], value: (standbyIntervalEl.value = parsePositiveInt(standbyIntervalEl.value, 15)) });
});
