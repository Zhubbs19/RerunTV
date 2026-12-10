// The per-channel / per-block TITLES panel (file list with bulk edit, facets,
// ratings, credits-speedup overrides, download-to-local) plus the helpers only it
// uses. Split out of panels.js; panels.js re-exports buildTitlesPanel.
import { freshFileFacets, mirrorFacetsIntoTags, parseMediaRef } from '../core/channels.js';
import { titleRowActionEntries } from '../plugin/host.js';
import { S, commitConfigPatch, dispatch, viewNow } from '../core/state.js';
import { basenameNoExt, formatDuration, guessCleanTitle, parseTimecode, randomId, stripReleaseTags, suggestFacetsFromPath } from '../core/util.js';
import { creditsStartSummary } from '../core/fit.js';
import { h } from '../ui/kit-core.js';
import { Button, Chip } from '../ui/button.js';
import { Segmented, Select } from '../ui/controls.js';
import { Menu } from '../ui/menu.js';
import { SettingRow } from '../ui/field.js';
import { attachTagAutocomplete, commitOwnerFields, buildMediaThumbnail, safeApi } from './util.js';
import { confirmDialog, alertDialog, promptDialog } from './dialogs.js';
import { beginTask } from './tasks.js';
import { describeFilled, fileFieldsFromLocal, localMetadataPrefs, localPathOf, readLocalMetadata } from '../library/local-metadata.js';
import { shareFileFields } from '../library/file-copies.js';
import { findFades, matchSeriesMarks } from '../library/break-marks.js';
import { addJob, finishJob, updateJob } from '../library/jobs.js';
import { fileAtOrder, folderFileOrder, naturalFileOrder, seededFileOrder } from '../playback/order.js';

/**
 * Downloads a mediaSource-plugin file's full bytes to a local folder (via
 * main-media-dispatch.js's media:downloadFile, which loops the provider's
 * own readRange the same way live playback already does — no plugin-side
 * change needed), then repoints this one file entry to the resulting real
 * local path. From that point on it plays as a genuine local file: no more
 * network dependency, and it becomes eligible for FIX PLAYBACK the way a
 * plugin-sourced file never is (media:resolvePlayablePath's
 * transcodable:false).
 *
 * `target` is whatever the destination directory gets remembered on — same
 * "just needs a .files array" shape this whole panel already treats
 * uniformly (a channel or a block), so a block gets its own remembered
 * download directory too rather than needing special-casing here. Asked
 * once per target, not once per file: the first download on a given
 * channel/block prompts for a folder, every later one just reuses it.
 * @param {object} target The channel or schedule block whose `files` hold the entry; its `downloadDir` is remembered here.
 * @param {object} file The file entry to download and repoint.
 * @param {HTMLButtonElement} btn The DOWNLOAD button, which shows progress and is disabled while running.
 * @returns {Promise<void>} Resolves when the download ends or is cancelled.
 */
async function downloadFileToLocal(target, file, btn) {
  if (btn.disabled) return;
  let destDir = target.downloadDir;
  if (!destDir) {
    destDir = await safeApi('Opening the file picker', () => window.api.selectFolder());
    if (!destDir) return;
    target.downloadDir = destDir;
    commitOwnerFields(target, ['downloadDir']);
  }
  const { source, ref } = parseMediaRef(file.path);
  if (!source || source === 'local') return; // the button is only ever shown for a non-local file — defensive only

  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = 'DOWNLOADING…';

  function formatProgress(payload) {
    if (payload.totalBytes) return `DOWNLOADING… ${Math.min(99, Math.round((payload.downloadedBytes / payload.totalBytes) * 100))}%`;
    return `DOWNLOADING… ${(payload.downloadedBytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  const unsubscribe = window.api.onMediaDownloadProgress((payload) => {
    if (payload.source !== source || payload.ref !== ref) return;
    btn.textContent = formatProgress(payload);
  });

  try {
    const result = await window.api.downloadMediaFile(source, ref, destDir, file.title || null);
    if (!result || result.error) {
      await alertDialog({ title: 'DOWNLOAD FAILED', message: (result && result.error) || 'Unknown error.' });
      btn.disabled = false;
      btn.textContent = originalText;
      return;
    }
    file.path = result.path;
    file.source = 'local';
    // Detach from whatever remote folder this file came from — a future
    // library-sync rescan of that folder (library-sync.js) compares its own
    // provider refs against tracked files' CURRENT path, and this file's
    // path is no longer that provider's ref at all now that it's a real
    // local copy. Leaving `folder` pointed at it would make the sync think
    // the original ref went missing while the provider still reports it
    // present — this file is standalone from here on, same as one added
    // without going through any tracked folder at all.
    file.folder = null;
    commitOwnerFields(target, ['files'], { label: 'Download file' });
    btn.textContent = 'DOWNLOADED ✓';
  } catch (e) {
    await alertDialog({ title: 'DOWNLOAD FAILED', message: e.message || 'Unknown error.' });
    btn.disabled = false;
    btn.textContent = originalText;
  } finally {
    unsubscribe();
  }
}

/**
 * Details a row action finds for a file (a TMDB match) describe the media,
 * not this one playlist entry: they are written on every entry for the same
 * path, in every channel and schedule block (library/file-copies.js), and on
 * its library item, so a smart-channel rebuild keeps them too. A description
 * another copy was given by hand stays. `commit: false` lets a bulk action
 * record one undo step at the end with commitSharedFileFields.
 * @param {object} file The file entry the details were found for.
 * @param {object} fields The fields to write (e.g. `tmdb`, `tvmaze`, `poster`, `description`).
 * @param {object} [opts] Options.
 * @param {string} [opts.label='Update file details'] The undo label.
 * @param {boolean} [opts.commit=true] Record the undo step now.
 * @returns {number} How many other entries were changed.
 */
function shareFileFieldsEverywhere(file, fields, { label = 'Update file details', commit = true } = {}) {
  const changed = shareFileFields(S.config, file, fields);
  if (changed.length && commit) commitConfigPatch(label, { delay: 100 });
  const ids = [...new Set([file, ...changed].map((f) => f.item).filter(Boolean))];
  const itemFields = {};
  ['tmdb', 'tvmaze', 'poster'].forEach((key) => { if (key in fields) itemFields[key] = fields[key]; });
  if (fields.description) itemFields.description = fields.description;
  if (ids.length && Object.keys(itemFields).length && window.api && typeof window.api.libraryCall === 'function') {
    window.api.libraryCall('applyItemUpdates', { updates: ids.map((id) => ({ id, fields: itemFields, onlyIfEmpty: ['description'] })) })
      .catch((e) => console.warn('[titles] library item update failed:', e));
  }
  return changed.length;
}

/**
 * Per-file metadata edits go through file.set (commands.js): one named undo
 * step per user action, however many files it touches. `target` is the
 * channel or schedule block whose pool the files are in, found in S.config by
 * identity. `fieldsFor(file)` returns the fields to set on that file, or null
 * to leave it alone. Returns whether anything changed.
 * @param {object} target The channel or schedule block holding the files.
 * @param {Array<object>} files The file entries to consider.
 * @param {(file: object) => ?object} fieldsFor Returns the fields to set on a file, or null to skip it.
 * @param {object} [opts={}] Dispatch options such as `label` and `coalesce`.
 * @returns {boolean} True when anything changed.
 */
function setFileFields(target, files, fieldsFor, opts = {}) {
  const changes = files.map((file) => [file, fieldsFor(file)]).filter(([, fields]) => fields);
  if (!changes.length) return false;
  const channels = (S.config && S.config.channels) || [];
  let address = null;
  if (channels.includes(target)) {
    address = { channel: target.number };
  } else {
    const owner = channels.find((ch) => (ch.blocks || []).includes(target));
    if (owner && target.id) address = { channel: owner.number, block: target.id };
  }
  // file.set finds a file by path, so a pool holding the same path twice (or
  // a panel for something no longer in config) keeps the in-place edit.
  const ambiguous = changes.some(([file]) => (target.files || []).filter((f) => f.path === file.path).length !== 1);
  if (!address || ambiguous) {
    changes.forEach(([file, fields]) => Object.assign(file, fields));
    commitOwnerFields(target, ['files'], opts);
    return true;
  }
  dispatch(changes.map(([file, fields]) => ({ type: 'file.set', ...address, file: file.path, fields })), opts);
  return true;
}

/**
 * The facets a file would have after `mutate`, and the tags mirrored from
 * them (mirrorFacetsIntoTags), without touching the file itself.
 * @param {object} file The file entry.
 * @param {(facets: object) => void} mutate Changes a copy of the facets in place.
 * @returns {object} `{ facets, tags }` as they would be after the change.
 */
function facetFields(file, mutate) {
  const next = {
    facets: JSON.parse(JSON.stringify(file.facets || freshFileFacets())),
    tags: file.tags ? [...file.tags] : file.tags,
  };
  mutate(next.facets);
  mirrorFacetsIntoTags(next);
  return next;
}

/**
 * The channel a TITLES panel's files air on: the target itself, or the
 * channel holding the schedule block.
 * @param {object} target The channel or schedule block.
 * @returns {?object} The channel, or null.
 */
function ownerChannel(target) {
  const channels = (S.config && S.config.channels) || [];
  if (channels.includes(target)) return target;
  return channels.find((ch) => (ch.blocks || []).includes(target)) || null;
}

const CONTENT_TYPES = [['', 'Not set'], ['show', 'Show'], ['movie', 'Movie'], ['short', 'Short'], ['promo', 'Promo'], ['bumper', 'Bumper']];
const RATINGS = [['', 'Same as the channel'], ['NONE', 'No rating'], ...['TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'].map((r) => [r, r])];
const CAPABILITIES = [
  ['hasCC', 'Closed captions', 'CC', 'Whether this title shows the CC badge.'],
  ['hasSAP', 'Second audio (SAP)', 'SAP', 'Whether this title shows the SAP badge.'],
  ['hasStereo', 'Stereo', 'STEREO', 'Whether this title shows the STEREO badge.'],
];

/**
 * Reads the SCENE WARNINGS box: one "time text" pair per line.
 * @param {string} text The box's text.
 * @returns {{cues: Array<object>, bad: Array<number>}} The cues, and the 1-based numbers of lines that weren't a time and text.
 */
function parseSceneCues(text) {
  const cues = [];
  const bad = [];
  String(text || '').split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const m = line.match(/^(\S+)\s+(.+)$/);
    const offsetS = m ? parseTimecode(m[1]) : null;
    if (offsetS == null || !m[1].includes(':')) { bad.push(i + 1); return; }
    cues.push({ id: randomId('cue'), offsetS, text: m[2] });
  });
  return { cues, bad };
}

/**
 * The short chips a collapsed title row shows, so what's been set on a file
 * can be seen without opening it.
 * @param {?object} ch The channel the file airs on.
 * @param {object} file The file entry.
 * @returns {Array<HTMLElement>} The chips.
 */
function fileSummaryChips(ch, file) {
  const chips = [];
  const facets = file.facets || {};
  const type = CONTENT_TYPES.find(([v]) => v && v === facets.contentType);
  if (type) chips.push(Chip({ text: type[1].toUpperCase() }));
  if (file.rating) chips.push(Chip({ text: file.rating === 'NONE' ? 'NO RATING' : file.rating, title: 'Rating for this title' }));
  if (file.advisory || (file.advisoryCues && file.advisoryCues.length)) chips.push(Chip({ text: 'ADVISORY', title: 'Has a content advisory or scene warnings' }));
  CAPABILITIES.forEach(([field, , short]) => {
    if (file[field] === true) chips.push(Chip({ text: short }));
  });
  const credits = creditsStartSummary(ch, file);
  if (credits.source === 'never') chips.push(Chip({ text: 'CREDITS: NORMAL SPEED', title: 'This title’s credits are never sped up' }));
  else if (credits.source === 'file' && credits.startS != null) chips.push(Chip({ text: `CREDITS ${formatDuration(credits.startS)}`, tone: 'accent', title: 'Where this title’s credits start' }));
  else if (credits.source === 'file') chips.push(Chip({ text: `CREDITS −${formatDuration(credits.leadS)}`, tone: 'accent', title: 'How long before the end this title’s credits start' }));
  return chips;
}

/**
 * One section card of a title's details: an eyebrow heading, an optional
 * status line and its setting rows (docs/design/03 §5.2).
 * @param {string} heading The card's heading.
 * @param {Array<HTMLElement>} rows The setting rows.
 * @param {object} [opts] Options.
 * @param {?HTMLElement} [opts.status=null] A status line under the heading.
 * @param {boolean} [opts.wide=false] Span both columns.
 * @returns {HTMLElement} The card.
 */
function detailsCard(heading, rows, { status = null, wide = false } = {}) {
  return h('div', { className: `panel${wide ? ' span-full' : ''}` },
    h('div', { className: 'panel-toggle', text: heading }),
    status,
    h('div', { className: 'panel-body setting-rows' }, rows));
}

/**
 * The END CREDITS card of a title's details: where its credits start (left
 * to the channel, a time into the video, a time before the end, or never
 * sped up) and the backdrop the UP NEXT card shows while they run. Stores the
 * one value playback reads, `creditsLeadS` (seconds before the end; 0 = never).
 * @param {object} target The channel or schedule block holding the file.
 * @param {object} file The file entry.
 * @param {() => void} onChanged Called after a change is saved.
 * @returns {HTMLElement} The card.
 */
function creditsCard(target, file, onChanged) {
  const ch = ownerChannel(target);
  const duration = Number(file.duration) || 0;
  const own = file.creditsLeadS;
  let mode = own == null || own === '' ? 'auto' : Number(own) === 0 ? 'never' : (duration > 0 ? 'at' : 'before');

  const status = h('span', { className: 'panel-status', attrs: { 'aria-live': 'polite' } });
  const timeInput = h('input', { type: 'text', className: 'title-row-input', attrs: { inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false' } });
  const timeLabelText = () => (mode === 'before' ? 'Time before the end' : 'Starts at');
  const error = h('p', { className: 'setting-row-error', attrs: { role: 'alert' } });
  error.hidden = true;
  const timeRow = SettingRow({
    label: timeLabelText(),
    control: timeInput,
    help: 'Like 21:35 or 1:42:10. 90s and 1m30s work too.',
    synonyms: 'credits lead timestamp end credits',
  });
  timeRow.appendChild(error);

  const describe = () => {
    const s = creditsStartSummary(ch, file);
    const at = (x) => (x.startS != null ? `${formatDuration(x.startS)} into the video, ${formatDuration(x.leadS)} before the end` : `${formatDuration(x.leadS)} before the end`);
    let text;
    if (s.source === 'never') text = 'The credits play at normal speed.';
    else if (s.source === 'none') text = s.why;
    else {
      const from = { file: 'The credits start', found: 'Found automatically: the credits start', channel: 'Channel default: the credits start' }[s.source];
      text = `${from} ${at(s)}.`;
      if (s.why) text += ` ${s.why}`;
      else text += ' They’re sped up into whatever airs next.';
    }
    status.textContent = text;
    return s;
  };

  const refresh = () => {
    const s = describe();
    const editable = mode === 'at' || mode === 'before';
    timeRow.classList.toggle('is-disabled', !editable);
    timeInput.disabled = !editable;
    timeRow.querySelector('.setting-row-label').textContent = timeLabelText();
    const lead = Number(file.creditsLeadS) > 0 ? Number(file.creditsLeadS) : null;
    const shown = mode === 'at' ? (lead != null && duration > 0 ? duration - lead : null) : lead;
    timeInput.value = editable && shown != null ? formatDuration(shown) : '';
    // What blank would mean, so the box never sits empty without a hint.
    const fallback = s.leadS != null && s.source !== 'file' ? (mode === 'at' ? s.startS : s.leadS) : null;
    timeInput.placeholder = fallback != null ? formatDuration(fallback) : (mode === 'at' ? '21:35' : '1:30');
  };

  const save = (creditsLeadS) => {
    setFileFields(target, [file], () => ({ creditsLeadS }), { label: 'Set where the credits start' });
    onChanged();
  };

  const modes = Segmented({
    label: 'Where the credits start',
    value: mode,
    items: [
      { value: 'auto', label: 'AUTOMATIC', title: 'Use where the credits were found, else the channel’s default' },
      { value: 'at', label: 'AT A TIME', title: duration > 0 ? 'A time into the video, like 21:35' : 'Needs the video’s length, which isn’t known yet' },
      { value: 'before', label: 'BEFORE THE END', title: 'How long before the video ends' },
      { value: 'never', label: 'NEVER', title: 'Never speed up this title’s credits' },
    ],
    onChange: (value) => {
      // ◀▶ can land on AT A TIME even while it's disabled.
      if (value === 'at' && !(duration > 0)) { modes.setValue(mode); return; }
      mode = value;
      error.hidden = true;
      if (value === 'auto') save(null);
      else if (value === 'never') save(0);
      refresh();
      if (value === 'at' || value === 'before') timeInput.focus();
    },
  });
  if (!(duration > 0)) modes.querySelector('[data-value="at"]').disabled = true;

  timeInput.addEventListener('change', () => {
    const raw = timeInput.value.trim();
    if (!raw) { error.hidden = true; save(null); mode = 'auto'; modes.setValue('auto'); refresh(); return; }
    const t = parseTimecode(raw);
    const fail = (text) => { error.textContent = text; error.hidden = false; timeInput.setAttribute('aria-invalid', 'true'); };
    if (t == null) { fail('Type a time like 21:35 or 1:42:10.'); return; }
    if (duration > 0 && (t <= 0 || t >= duration)) {
      fail(`The video is ${formatDuration(duration)} long, so the time has to be between 0:01 and ${formatDuration(Math.max(1, duration - 1))}.`);
      return;
    }
    if (t <= 0) { fail('The time has to be more than 0:00.'); return; }
    error.hidden = true;
    timeInput.removeAttribute('aria-invalid');
    save(mode === 'at' ? Math.round(duration - t) : t);
    refresh();
  });

  const bgName = h('span', { className: 'setting-row-value' });
  const clearBg = Button({
    label: 'USE CHANNEL’S',
    title: 'Go back to the channel’s own backdrop',
    onPress: () => {
      setFileFields(target, [file], () => ({ creditsSqueezeBgImage: null }), { label: 'Clear credits backdrop' });
      showBg(); onChanged();
    },
  });
  const showBg = () => {
    bgName.textContent = file.creditsSqueezeBgImage ? basenameNoExt(file.creditsSqueezeBgImage) : 'Channel’s';
    clearBg.hidden = !file.creditsSqueezeBgImage;
  };
  const chooseBg = Button({
    label: 'CHOOSE IMAGE…',
    onPress: async () => {
      const path = await safeApi('Opening the file picker', () => window.api.selectImage());
      if (!path) return;
      setFileFields(target, [file], () => ({ creditsSqueezeBgImage: path }), { label: 'Set credits backdrop' });
      showBg(); onChanged();
    },
  });
  showBg();

  refresh();
  return detailsCard('END CREDITS', [
    SettingRow({ label: 'Credits start', control: modes, help: 'Where the credits begin, so they can be sped up into the next show.', synonyms: 'credits lead speed up squeeze' }),
    timeRow,
    SettingRow({ label: 'Up next backdrop', control: [bgName, chooseBg, clearBg], help: 'The picture behind the UP NEXT card while the credits run.', synonyms: 'credits backdrop squeeze background' }),
  ], { status, wide: true });
}

/**
 * The ACT BREAKS card of a title's details (docs/design/20 C3): the times where the original ad breaks
 * were. On a channel fitted to time slots, breaks go exactly there instead of at even points or fades.
 * Stores `actBreaks` (seconds into the entry); blank clears it. The strongest fades found in the file
 * are offered as a starting point.
 * @param {object} target The channel or schedule block holding the file.
 * @param {object} file The file entry.
 * @param {() => void} onChanged Called after a change is saved.
 * @returns {HTMLElement} The card.
 */
function actBreaksCard(target, file, onChanged) {
  const duration = Number(file.duration) || 0;
  const status = h('span', { className: 'panel-status', attrs: { 'aria-live': 'polite' } });
  const input = h('input', { type: 'text', className: 'title-row-input', attrs: { autocomplete: 'off', spellcheck: 'false', placeholder: '7:40, 15:12' } });
  const error = h('p', { className: 'setting-row-error', attrs: { role: 'alert' } });
  error.hidden = true;
  const show = () => {
    const own = Array.isArray(file.actBreaks) ? file.actBreaks : [];
    input.value = own.map((t) => formatDuration(t)).join(', ');
    const fades = Array.isArray(file.breakMarks) ? file.breakMarks.filter((m) => m && Number.isFinite(m.at)) : [];
    status.textContent = own.length
      ? `${own.length} act break${own.length === 1 ? '' : 's'}. On a channel fitted to time slots, breaks go exactly here.`
      : (fades.length ? `None set; ${fades.length} fade${fades.length === 1 ? '' : 's'} to black found in the video.` : 'None set: fitted breaks go at even points, or at fades when that is on.');
  };
  const save = (list) => {
    setFileFields(target, [file], () => ({ actBreaks: list && list.length ? list : null }), { label: 'Set act breaks' });
    show();
    onChanged();
  };
  input.addEventListener('change', () => {
    const raw = input.value.trim();
    if (!raw) { error.hidden = true; save(null); return; }
    const parts = raw.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
    const times = parts.map(parseTimecode);
    const bad = parts.find((_, i) => times[i] == null || times[i] <= 0 || (duration > 0 && times[i] >= duration));
    if (bad) {
      error.textContent = duration > 0
        ? `"${bad}" isn't a time inside the video (0:01 to ${formatDuration(Math.max(1, duration - 1))}).`
        : `"${bad}" isn't a time like 7:40.`;
      error.hidden = false;
      return;
    }
    error.hidden = true;
    save([...new Set(times.map((t) => Math.round(t)))].sort((a, b) => a - b));
  });
  const useFades = Button({
    label: 'USE THE STRONGEST FADES',
    title: 'Fill in the three strongest fades to black found in the video',
    onPress: () => {
      const fades = (Array.isArray(file.breakMarks) ? file.breakMarks : []).filter((m) => m && Number.isFinite(m.at) && m.at > 60 && (!duration || m.at < duration - 60));
      const top = fades.slice().sort((a, b) => (Number(b.strength) || 0) - (Number(a.strength) || 0)).slice(0, 3).map((m) => Math.round(m.at));
      if (top.length) save(top.sort((a, b) => a - b));
    },
  });
  useFades.hidden = !(Array.isArray(file.breakMarks) && file.breakMarks.length);
  show();
  const row = SettingRow({
    label: 'Act breaks at',
    control: [input, useFades],
    help: 'Times like 7:40, 15:12, separated by commas. Blank lets the channel decide.',
    synonyms: 'act break ad break original commercial break marks times',
  });
  row.appendChild(error);
  return detailsCard('ACT BREAKS', [row], { status, wide: true });
}

/**
 * Everything about one title beyond its name and tags, as section cards that
 * save each change as it's made: what it is, its rating and warnings, its
 * caption and audio badges, and its end credits.
 * @param {object} target The channel or schedule block holding the file.
 * @param {object} file The file entry.
 * @param {object} parts Shared pieces built with the row.
 * @param {HTMLTextAreaElement} parts.descInput The description box (plugins fill it in).
 * @param {HTMLInputElement} parts.tagsInput The row's tags box, kept in step with the facets.
 * @param {() => void} parts.onChanged Called after any change is saved.
 * @returns {HTMLElement} The details grid.
 */
function buildFileDetails(target, file, { descInput, tagsInput, onChanged }) {
  const facets = file.facets || freshFileFacets();
  const commitFacet = (mutate) => {
    setFileFields(target, [file], () => facetFields(file, mutate));
    tagsInput.value = (file.tags || []).join(', ');
    onChanged();
  };
  const list = (value) => value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
  const textInput = (value, placeholder = '') => h('input', { type: 'text', className: 'title-row-input', value: value || '', placeholder });

  const typeSelect = Select({ options: CONTENT_TYPES.map(([value, label]) => ({ value, label })), value: facets.contentType || '', onChange: (v) => commitFacet((f) => { f.contentType = v || null; }) });
  const genreInput = textInput(facets.genre.join(', '), 'comedy, sitcom');
  genreInput.addEventListener('change', () => commitFacet((f) => { f.genre = list(genreInput.value); }));
  const moodInput = textInput(facets.mood.join(', '), 'upbeat');
  moodInput.addEventListener('change', () => commitFacet((f) => { f.mood = list(moodInput.value); }));
  const eraInput = textInput(facets.era, '1980s');
  eraInput.addEventListener('change', () => commitFacet((f) => { f.era = eraInput.value.trim().toLowerCase() || null; }));

  const descRow = SettingRow({ label: 'Description', control: descInput, help: 'Shown on the details page (press I while watching).', synonyms: 'synopsis summary' });
  descRow.classList.add('setting-row-wide');
  const about = detailsCard('ABOUT THIS TITLE', [
    descRow,
    SettingRow({ label: 'Content type', control: typeSelect, help: 'A channel can treat movies differently, for example only speeding up their credits.', synonyms: 'movie show short promo bumper facet' }),
    SettingRow({ label: 'Genre', control: attachTagAutocomplete(genreInput), help: 'Separate several with commas. Auto-curate uses it to pick titles.', synonyms: 'facets' }),
    SettingRow({ label: 'Mood', control: attachTagAutocomplete(moodInput), help: 'How it feels, like upbeat or cozy. Used by auto-curate.', synonyms: 'energy facets' }),
    SettingRow({ label: 'Era', control: eraInput, help: 'The decade it’s from, like 1980s.', synonyms: 'decade year facets' }),
  ]);

  const ratingSelect = Select({ options: RATINGS.map(([value, label]) => ({ value, label })), value: file.rating || '', onChange: (v) => { setFileFields(target, [file], () => ({ rating: v || null })); onChanged(); } });
  const advisoryInput = textInput(file.advisory, 'Contains scenes of a graphic nature');
  advisoryInput.addEventListener('change', () => { setFileFields(target, [file], () => ({ advisory: advisoryInput.value.trim() || null })); onChanged(); });
  const cuesInput = h('textarea', { className: 'title-row-description', rows: 3, placeholder: '12:30 Contains flashing lights' });
  cuesInput.value = (file.advisoryCues || []).map((c) => `${formatDuration(c.offsetS)} ${c.text}`).join('\n');
  const cuesError = h('p', { className: 'setting-row-error', attrs: { role: 'alert' } });
  cuesError.hidden = true;
  cuesInput.addEventListener('change', () => {
    const { cues, bad } = parseSceneCues(cuesInput.value);
    cuesError.hidden = !bad.length;
    cuesError.textContent = bad.length ? `Line ${bad.join(', ')} ${bad.length === 1 ? 'needs' : 'need'} a time first, like 12:30, so ${bad.length === 1 ? 'it was' : 'they were'} skipped.` : '';
    setFileFields(target, [file], () => ({ advisoryCues: cues }));
    onChanged();
  });
  const cuesRow = SettingRow({ label: 'Scene warnings', control: cuesInput, help: 'One per line: a time, then the warning. Each shows as a card at that point.', synonyms: 'advisory cues content warning' });
  cuesRow.classList.add('setting-row-wide');
  cuesRow.appendChild(cuesError);
  const advisoryRow = SettingRow({ label: 'Content advisory', control: advisoryInput, help: 'A disclaimer card shown once each time it airs.', synonyms: 'disclaimer warning' });
  advisoryRow.classList.add('setting-row-wide');
  const rating = detailsCard('RATING & WARNINGS', [
    SettingRow({ label: 'Rating', control: ratingSelect, help: 'Shown in the corner bug and used by the parental lock.', synonyms: 'tv rating parental' }),
    advisoryRow,
    cuesRow,
  ]);

  const caps = detailsCard('CAPTIONS & AUDIO', CAPABILITIES.map(([field, label, , help]) => SettingRow({
    label,
    help,
    control: Select({
      options: [{ value: '', label: 'Channel default' }, { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
      value: file[field] === true ? 'yes' : file[field] === false ? 'no' : '',
      onChange: (v) => { setFileFields(target, [file], () => ({ [field]: v === '' ? null : v === 'yes' })); onChanged(); },
    }),
  })));

  return h('div', { className: 'settings-grid title-row-details' }, about, rating, caps, creditsCard(target, file, onChanged), actBreaksCard(target, file, onChanged));
}

/**
 * `target` just needs a `.files` array — works for a channel (ch.files) or
 * a single schedule block (block.files), since both store their file pool
 * the same shape. `folders` (for the "select by folder" dropdown) defaults
 * to target.folders (channels have several) but can be passed explicitly
 * for a block, which only ever has the one folder it was scanned from.
 * @param {object} target The channel or schedule block whose `files` the panel lists.
 * @param {HTMLElement} panelEl The element to build into; its contents are replaced.
 * @param {object} [opts={}] Options.
 * @param {Array<object>} [opts.folders] Folders for "select by folder"; defaults to `target.folders`.
 */
export function buildTitlesPanel(target, panelEl, opts = {}) {
  panelEl.innerHTML = '';
  const folders = opts.folders || target.folders || [];

  const search = document.createElement('input');
  search.type = 'text';
  search.className = 'titles-search';
  search.placeholder = 'Filter files…';

  const orderBar = document.createElement('div');
  orderBar.className = 'playback-order-bar';
  const orderLabel = document.createElement('strong');
  orderLabel.textContent = 'PLAYBACK ORDER';
  const naturalBtn = document.createElement('button');
  naturalBtn.className = 'btn'; naturalBtn.textContent = 'NATURAL EPISODE SORT';
  const seededBtn = document.createElement('button');
  seededBtn.className = 'btn'; seededBtn.textContent = 'SEEDED SHUFFLE…';
  const reverseBtn = document.createElement('button');
  reverseBtn.className = 'btn'; reverseBtn.textContent = 'REVERSE';
  const restoreBtn = document.createElement('button');
  restoreBtn.className = 'btn'; restoreBtn.textContent = 'RESTORE FOLDER ORDER';
  orderBar.append(orderLabel, naturalBtn, seededBtn, reverseBtn, restoreBtn);

  async function applyProposedOrder(proposed, actionLabel) {
    if (proposed.length !== target.files.length || proposed.every((file, index) => file === target.files[index])) return;
    const now = viewNow();
    const before = fileAtOrder(target.files, target.anchor, now);
    const afterWithoutReset = fileAtOrder(proposed, target.anchor, now);
    const preview = proposed.slice(0, 6).map((file, index) => `${index + 1}. ${file.title || basenameNoExt(file.path)}`).join('\n');
    const impact = before && afterWithoutReset && before !== afterWithoutReset
      ? `\n\nWith the existing anchor, NOW would change from “${before.title || basenameNoExt(before.path)}” to “${afterWithoutReset.title || basenameNoExt(afterWithoutReset.path)}”.`
      : '';
    const accepted = await confirmDialog({
      title: actionLabel,
      message: `Preview of the new first items:\n\n${preview}${proposed.length > 6 ? '\n…' : ''}${impact}\n\nApply this order and reset this lineup's broadcast anchor to now so item 1 starts cleanly?`,
      danger: false, confirmText: 'APPLY & RE-ANCHOR',
    });
    if (!accepted) return;
    target.files.splice(0, target.files.length, ...proposed);
    // A channel/block anchor is deliberately real wall-clock state: this
    // user action starts a new continuous broadcast rotation from now.
    target.anchor = Date.now();
    commitOwnerFields(target, ['files', 'anchor'], { label: actionLabel });
    renderRows(search.value);
  }

  naturalBtn.addEventListener('click', () => applyProposedOrder(naturalFileOrder(target.files), 'NATURAL EPISODE SORT'));
  reverseBtn.addEventListener('click', () => applyProposedOrder(target.files.slice().reverse(), 'REVERSE PLAYBACK ORDER'));
  restoreBtn.addEventListener('click', () => applyProposedOrder(folderFileOrder(target.files, folders), 'RESTORE FOLDER ORDER'));
  seededBtn.addEventListener('click', async () => {
    const seed = await promptDialog({
      title: 'SEEDED SHUFFLE', message: 'Enter a reusable seed. The same seed and file list always produce the same order.',
      defaultValue: new Date().toISOString().slice(0, 10),
    });
    if (seed == null) return;
    applyProposedOrder(seededFileOrder(target.files, seed), `SEEDED SHUFFLE · ${seed}`);
  });

  // Bulk-tag toolbar — lets tagging a whole channel's worth of files (e.g.
  // 500+ episodes of one cartoon, all needing the same series tag to feed
  // an ad preset, PROGRAMMING tab) happen in one action instead of typing
  // the same tag into hundreds of individual rows. `selected` is per-file-
  // object identity, not persisted — it resets whenever this panel is
  // rebuilt (switching away from TITLES and back), same lifetime as the
  // search filter above.
  const selected = new Set();
  const bulkBar = document.createElement('div');
  bulkBar.className = 'titles-bulk-bar';

  const countEl = document.createElement('span');
  countEl.className = 'titles-bulk-count';

  const selectAllBtn = document.createElement('button');
  selectAllBtn.type = 'button';
  selectAllBtn.className = 'btn';
  selectAllBtn.textContent = 'SELECT VISIBLE';

  const selectNoneBtn = document.createElement('button');
  selectNoneBtn.type = 'button';
  selectNoneBtn.className = 'btn';
  selectNoneBtn.textContent = 'CLEAR';

  const folderSelect = document.createElement('select');
  folderSelect.className = 'block-hour-select';
  const folderOpt0 = document.createElement('option');
  folderOpt0.value = '';
  folderOpt0.textContent = 'SELECT BY FOLDER…';
  folderSelect.appendChild(folderOpt0);
  // `folders` entries are normally ch.folders[]-shaped { id, ref, label }
  // objects, but a block's own single folder (setup-schedule.js) is still
  // passed as a bare path string — support both without forcing a block's
  // singular `folder` field through the full entry-object migration too.
  folders.forEach((entry) => {
    const opt = document.createElement('option');
    const value = typeof entry === 'string' ? entry : entry.id;
    const display = typeof entry === 'string' ? entry : (entry.label || entry.ref);
    opt.value = value;
    opt.textContent = display.split(/[\\/]/).pop() || display;
    opt.title = display;
    folderSelect.appendChild(opt);
  });
  if (folders.length < 2) folderSelect.classList.add('hidden');
  folderSelect.addEventListener('change', () => {
    if (!folderSelect.value) return;
    target.files.filter((f) => f.folder === folderSelect.value).forEach((f) => selected.add(f));
    folderSelect.value = '';
    renderRows(search.value);
  });

  // Bulk title — same idea as bulk-tag below, but for the title field.
  // `{n}` auto-numbers in file order (1, 2, 3…) so a season dumped into one
  // folder can go from "S03E01.mkv", "S03E02.mkv"… to "Episode 1", "Episode
  // 2"… in one shot instead of hand-typing each row. Without `{n}` every
  // selected file just gets the literal text verbatim.
  const bulkTitleInput = document.createElement('input');
  bulkTitleInput.type = 'text';
  bulkTitleInput.className = 'title-row-input';
  bulkTitleInput.placeholder = 'Title for selected';
  bulkTitleInput.title = 'One title for every selected file. Put {n} where a number should go, e.g. “Episode {n}”.';

  const bulkTitleBtn = document.createElement('button');
  bulkTitleBtn.type = 'button';
  bulkTitleBtn.className = 'btn';
  bulkTitleBtn.textContent = 'SET TITLE FOR SELECTED';
  bulkTitleBtn.addEventListener('click', () => {
    const template = bulkTitleInput.value.trim();
    if (!template || !selected.size) return;
    // File order (not Set insertion order) so numbering follows the list
    // on screen regardless of the order rows were clicked/selected in.
    const ordered = target.files.filter((f) => selected.has(f));
    const numberOf = new Map(ordered.map((f, i) => [f, i + 1]));
    setFileFields(target, ordered, (f) => ({
      title: template.includes('{n}') ? template.replace(/\{n\}/g, String(numberOf.get(f))) : template,
    }), { label: `Set title for ${ordered.length} file${ordered.length === 1 ? '' : 's'}` });
    bulkTitleInput.value = '';
    renderRows(search.value);
  });

  const bulkTagInput = document.createElement('input');
  bulkTagInput.type = 'text';
  bulkTagInput.className = 'title-row-input';
  bulkTagInput.placeholder = 'Tags to add, comma-separated';
  const bulkTagWrap = attachTagAutocomplete(bulkTagInput);

  const bulkApplyBtn = document.createElement('button');
  bulkApplyBtn.type = 'button';
  bulkApplyBtn.className = 'btn';
  bulkApplyBtn.textContent = 'ADD TAG(S) TO SELECTED';
  bulkApplyBtn.addEventListener('click', () => {
    const toAdd = bulkTagInput.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (!toAdd.length || !selected.size) return;
    setFileFields(target, Array.from(selected), (f) => ({ tags: Array.from(new Set([...(f.tags || []), ...toAdd])) }),
      { label: `Tag ${selected.size} file${selected.size === 1 ? '' : 's'}` });
    bulkTagInput.value = '';
    renderRows(search.value);
  });

  const bulkClearTagsBtn = document.createElement('button');
  bulkClearTagsBtn.type = 'button';
  bulkClearTagsBtn.className = 'btn remove-btn';
  bulkClearTagsBtn.textContent = 'CLEAR TAGS FROM SELECTED';
  bulkClearTagsBtn.addEventListener('click', async () => {
    if (!selected.size) return;
    if (!(await confirmDialog(`Remove all tags from ${selected.size} selected file(s)?`))) return;
    setFileFields(target, Array.from(selected), () => ({ tags: null }), { label: `Clear tags from ${selected.size} file${selected.size === 1 ? '' : 's'}` });
    renderRows(search.value);
  });

  // Bulk release-tag cleanup — for libraries pulled straight from a
  // download client, where the title (or filename fallback) still carries
  // the full scene-release tag soup: "Title [Release Sources (Streaming
  // Service) 1 0 WEBDL-1080p][EAC3 2.0][h265]-RCVR". guessCleanTitle can't
  // reach these (it only strips a bracket group that's the very last thing
  // in the string, and a trailing "-RCVR" release-group tag defeats that),
  // so this uses the more aggressive stripReleaseTags instead. Only touches
  // files that don't already have a hand-set title, since a user-typed
  // title is intentional and shouldn't get silently rewritten by a bulk
  // action aimed at cleaning up machine-generated ones.
  const bulkCleanBtn = document.createElement('button');
  bulkCleanBtn.type = 'button';
  bulkCleanBtn.className = 'btn';
  bulkCleanBtn.textContent = 'STRIP RELEASE TAGS';
  bulkCleanBtn.title = 'Clean up scene-release filenames like "Title [1080p WEBDL][h265]-GROUP" for the selected files. Skips files that already have a title set.';
  bulkCleanBtn.addEventListener('click', () => {
    if (!selected.size) return;
    const files = Array.from(selected).filter((f) => !(f.title && f.title.trim()));
    if (!files.length) {
      alertDialog('Every selected file already has a title set — nothing to clean up. Clear a title first if you want it re-derived from the filename.');
      return;
    }
    setFileFields(target, files, (f) => ({ title: stripReleaseTags(basenameNoExt(f.path)) }), { label: 'Strip release tags' });
    renderRows(search.value);
  });

  // Auto-tag suggestions (suggestFacetsFromPath, util.js) — an *addition*
  // to the manual tag/facet system above, not a replacement: it only ever
  // fills in a facet field that's currently empty on a given file (a year
  // in the path → era, "S01E02"/"Season"/"Episode" → show, a generic genre
  // word → genre), it's always reviewable/overridable afterward in the
  // per-row FACETS editor exactly like a hand-typed value, and a file with
  // every relevant facet already set is simply skipped rather than touched.
  const bulkSuggestBtn = document.createElement('button');
  bulkSuggestBtn.type = 'button';
  bulkSuggestBtn.className = 'btn';
  bulkSuggestBtn.textContent = 'SUGGEST FACETS';
  bulkSuggestBtn.title = 'Guess genre/era/content type for the selected files from each one\'s own filename and folder path. Only fills in a facet that\'s currently empty — never overwrites anything you (or a prior suggestion) already set.';
  bulkSuggestBtn.addEventListener('click', () => {
    if (!selected.size) return;
    const touched = setFileFields(target, Array.from(selected), (f) => {
      const suggestion = suggestFacetsFromPath(f.path);
      if (!suggestion.genre.length && !suggestion.era && !suggestion.contentType) return null;
      let changed = false;
      const fields = facetFields(f, (facets) => {
        if (suggestion.genre.length && !facets.genre.length) { facets.genre = suggestion.genre; changed = true; }
        if (suggestion.era && !facets.era) { facets.era = suggestion.era; changed = true; }
        if (suggestion.contentType && !facets.contentType) { facets.contentType = suggestion.contentType; changed = true; }
      });
      return changed ? fields : null;
    }, { label: 'Suggest facets' });
    if (!touched) {
      alertDialog('No new facet suggestions for the selected files — either nothing in their paths matched, or they already have every facet set.');
      return;
    }
    renderRows(search.value);
  });

  // Details from the files themselves: .nfo sidecars (what media centers and
  // library managers write) and, unless turned off in LIBRARY SYNC, tags
  // stored inside the file (library/local-metadata.js). Fills an episode
  // title, description, rating or series name only where the file has none,
  // so it never undoes a hand edit or a TMDB match.
  const bulkLocalBtn = document.createElement('button');
  bulkLocalBtn.type = 'button';
  bulkLocalBtn.className = 'btn';
  bulkLocalBtn.textContent = 'READ NFO & TAGS';
  bulkLocalBtn.title = 'Fill in empty titles, descriptions, ratings and series names for the selected files from .nfo files beside them and tags inside them. Never overwrites anything already set.';
  bulkLocalBtn.addEventListener('click', async () => {
    if (!selected.size) return;
    const files = Array.from(selected).filter((f) => localPathOf(f.path));
    if (!files.length) {
      alertDialog('None of the selected files is on this computer. Details can only be read from local files.');
      return;
    }
    bulkLocalBtn.disabled = true;
    const task = beginTask('READING FILE DETAILS…');
    let readings;
    try {
      readings = await readLocalMetadata(files.map((f) => localPathOf(f.path)), {
        tags: localMetadataPrefs(S.config).readTags,
        onProgress: (done, total) => task.update(`READING FILE DETAILS ${done} / ${total}…`),
      });
    } catch (e) {
      alertDialog(e.message, { variant: 'error' });
      return;
    } finally {
      task.end();
      bulkLocalBtn.disabled = false;
    }
    const applied = [];
    setFileFields(target, files, (f) => {
      const fields = fileFieldsFromLocal(f, readings.results[localPathOf(f.path)]);
      if (fields) applied.push(fields);
      return fields;
    }, { label: 'Read NFO & tags' });
    const skipped = selected.size - files.length;
    const tail = skipped ? ` ${skipped} selected file${skipped === 1 ? ' is' : 's are'} not on this computer.` : '';
    if (!applied.length) {
      alertDialog(`Nothing new to fill in: no .nfo file or usable tag had a detail these files are missing.${readings.tagsAvailable ? '' : ' (ffmpeg was not found, so only .nfo files were read.)'}${tail}`);
      return;
    }
    alertDialog(`Filled in ${describeFilled(applied)} on ${applied.length} of ${files.length} file${files.length === 1 ? '' : 's'}.${tail}`);
    renderRows(search.value);
  });

  // The fades to black in the selected shows, where their act breaks were
  // (library/break-marks.js). Saved on every copy of each file; what they do
  // to the schedule is PROGRAMMING › "Line up mid-show breaks with fades".
  const bulkFadesBtn = document.createElement('button');
  bulkFadesBtn.type = 'button';
  bulkFadesBtn.className = 'btn';
  bulkFadesBtn.textContent = 'FIND ACT BREAKS';
  bulkFadesBtn.title = 'Find the fades to black in the selected files, where they were cut for commercials when they first aired, and where their end credits start. About half a minute per episode, a few minutes per film.';
  bulkFadesBtn.addEventListener('click', async () => {
    if (!selected.size) return;
    const files = Array.from(selected).filter((f) => localPathOf(f.path));
    if (!files.length) { alertDialog('None of the selected files is on this computer.'); return; }
    if (!window.api || typeof window.api.libraryCall !== 'function') { alertDialog('Act breaks can only be found on the host computer.'); return; }
    bulkFadesBtn.disabled = true;
    const task = beginTask('FINDING ACT BREAKS…');
    const job = addJob({ kind: 'analysis', label: `Find act breaks in ${files.length} file${files.length === 1 ? '' : 's'}`, status: 'Starting…' });
    const progress = (verb) => (i, total) => {
      task.update(`${verb.toUpperCase()} ${i + 1} / ${total}…`);
      updateJob(job.id, { progress: { current: i + 1, total }, status: `${verb} ${i + 1} of ${total}` });
    };
    let result;
    try {
      result = await findFades(S.config, files, { onProgress: progress('Finding act breaks') });
      // Then the intros and credits, by comparing each selected file with the rest of its series.
      if (!result.unavailable && !(S.config.analysis && S.config.analysis.matchSeries === false)) {
        result.series = await matchSeriesMarks(S.config, files, { onProgress: progress('Comparing episodes') });
      }
      finishJob(job.id, result.unavailable ? { error: 'ffmpeg wasn’t found' } : { status: `Done · ${result.checked} checked, ${result.withFades} with fades` });
    } finally {
      if (job.state !== 'done') finishJob(job.id, { error: 'Stopped by an error' });
      task.end();
      bulkFadesBtn.disabled = false;
    }
    if (result.checked || (result.series && result.series.episodes)) commitConfigPatch('Find act breaks', { delay: 100 });
    if (result.unavailable) { alertDialog('ffmpeg wasn’t found, so act breaks can’t be found (SYSTEM › ffmpeg).'); return; }
    const snapOff = !(S.config.commercials && S.config.commercials.snapToFades);
    const series = result.series && result.series.episodes
      ? ` Comparing episodes found the title sequence in ${result.series.withIntro} and the credits in ${result.series.withCredits}; uncertain ones wait in LIBRARY › REVIEW.` : '';
    alertDialog(`Checked ${result.checked} of ${files.length} file${files.length === 1 ? '' : 's'}; ${result.withFades} had fades to line breaks up with, and the end credits were found in ${result.withCredits}.${series}${snapOff ? ' Turn on PROGRAMMING › AD BREAKS › Line up mid-show breaks with fades to use the fades.' : ''}`);
    renderRows(search.value);
  });

  // Bulk facets — same idea as the free-tag bulk bar above, but for the
  // structured facet fields (Tag System 2.0). Kept in its own collapsible
  // bar rather than crowding the always-visible one, since it's four
  // fields instead of one; only a field the user actually filled in gets
  // applied, so e.g. setting genre for 40 selected files doesn't also
  // stamp every one of them with a blank era. mirrorFacetsIntoTags keeps
  // the free TAGS field in sync the same way the per-row facets editor does.
  const bulkFacetsToggleBtn = document.createElement('button');
  bulkFacetsToggleBtn.type = 'button';
  bulkFacetsToggleBtn.className = 'btn';
  bulkFacetsToggleBtn.textContent = '+ MORE BULK EDITS';
  bulkFacetsToggleBtn.title = 'Genre, mood, era, content type and end credits for the selected files';

  const bulkFacetsBar = document.createElement('div');
  bulkFacetsBar.className = 'titles-bulk-bar titles-bulk-bar-facets hidden';

  const bulkGenreInput = document.createElement('input');
  bulkGenreInput.type = 'text';
  bulkGenreInput.className = 'title-row-input';
  bulkGenreInput.placeholder = 'Genres for selected';
  const bulkGenreWrap = attachTagAutocomplete(bulkGenreInput);

  const bulkMoodInput = document.createElement('input');
  bulkMoodInput.type = 'text';
  bulkMoodInput.className = 'title-row-input';
  bulkMoodInput.placeholder = 'Mood for selected';
  const bulkMoodWrap = attachTagAutocomplete(bulkMoodInput);

  const bulkEraInput = document.createElement('input');
  bulkEraInput.type = 'text';
  bulkEraInput.className = 'title-row-input';
  bulkEraInput.placeholder = 'Era for selected';

  const bulkContentTypeSelect = document.createElement('select');
  bulkContentTypeSelect.className = 'block-hour-select';
  [['', 'CONTENT TYPE (LEAVE UNSET)'], ['show', 'SHOW'], ['movie', 'MOVIE'], ['short', 'SHORT'], ['promo', 'PROMO'], ['bumper', 'BUMPER']]
    .forEach(([value, label]) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      bulkContentTypeSelect.appendChild(opt);
    });

  const bulkFacetsApplyBtn = document.createElement('button');
  bulkFacetsApplyBtn.type = 'button';
  bulkFacetsApplyBtn.className = 'btn btn-primary';
  bulkFacetsApplyBtn.textContent = 'APPLY FACETS TO SELECTED';
  bulkFacetsApplyBtn.addEventListener('click', () => {
    if (!selected.size) return;
    const genresToAdd = bulkGenreInput.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const moodsToAdd = bulkMoodInput.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const era = bulkEraInput.value.trim().toLowerCase();
    const contentType = bulkContentTypeSelect.value;
    if (!genresToAdd.length && !moodsToAdd.length && !era && !contentType) return;
    setFileFields(target, Array.from(selected), (f) => facetFields(f, (facets) => {
      if (genresToAdd.length) facets.genre = Array.from(new Set([...facets.genre, ...genresToAdd]));
      if (moodsToAdd.length) facets.mood = Array.from(new Set([...facets.mood, ...moodsToAdd]));
      if (era) facets.era = era;
      if (contentType) facets.contentType = contentType;
    }), { label: `Set facets on ${selected.size} file${selected.size === 1 ? '' : 's'}` });
    bulkGenreInput.value = ''; bulkMoodInput.value = ''; bulkEraInput.value = ''; bulkContentTypeSelect.value = '';
    renderRows(search.value);
  });

  const bulkFacetsClearBtn = document.createElement('button');
  bulkFacetsClearBtn.type = 'button';
  bulkFacetsClearBtn.className = 'btn remove-btn';
  bulkFacetsClearBtn.textContent = 'CLEAR FACETS FROM SELECTED';
  bulkFacetsClearBtn.title = 'Resets each selected file\'s structured facets. Leaves the free TAGS field alone — any tags a facet previously contributed there stay unless removed by hand.';
  bulkFacetsClearBtn.addEventListener('click', async () => {
    if (!selected.size) return;
    if (!(await confirmDialog(`Clear facets (genre/mood/era/content type) from ${selected.size} selected file(s)? Their free TAGS field is left untouched.`))) return;
    setFileFields(target, Array.from(selected), () => ({ facets: freshFileFacets() }), { label: `Clear facets from ${selected.size} file${selected.size === 1 ? '' : 's'}` });
    renderRows(search.value);
  });

  bulkFacetsBar.appendChild(bulkGenreWrap);
  bulkFacetsBar.appendChild(bulkMoodWrap);
  bulkFacetsBar.appendChild(bulkEraInput);
  bulkFacetsBar.appendChild(bulkContentTypeSelect);
  bulkFacetsBar.appendChild(bulkFacetsApplyBtn);
  bulkFacetsBar.appendChild(bulkFacetsClearBtn);

  // Bulk end credits: one start for a whole season. AT A TIME is read per
  // file against its own length, so episodes of different lengths each get
  // the right lead; a file the time doesn't fit is left alone and counted.
  const bulkCreditsBar = document.createElement('div');
  bulkCreditsBar.className = 'titles-bulk-bar titles-bulk-bar-facets hidden';
  const bulkCreditsMode = Select({
    label: 'Where the credits start',
    className: 'block-hour-select',
    value: 'before',
    options: [
      { value: 'at', label: 'CREDITS START AT A TIME' },
      { value: 'before', label: 'CREDITS START BEFORE THE END' },
      { value: 'auto', label: 'CREDITS START: AUTOMATIC' },
      { value: 'never', label: 'NEVER SPEED UP CREDITS' },
    ],
    onChange: (v) => { bulkCreditsTime.disabled = v === 'auto' || v === 'never'; bulkCreditsTime.placeholder = v === 'at' ? 'Time, like 21:35' : 'Time, like 1:30'; },
  });
  const bulkCreditsTime = h('input', { type: 'text', className: 'title-row-input titles-bulk-time', placeholder: 'Time, like 1:30', attrs: { 'aria-label': 'Credits time', inputmode: 'numeric' } });
  const bulkCreditsApply = Button({
    label: 'SET CREDITS ON SELECTED',
    variant: 'primary',
    onPress: async () => {
      if (!selected.size) return;
      const mode = bulkCreditsMode.value;
      const t = mode === 'at' || mode === 'before' ? parseTimecode(bulkCreditsTime.value) : null;
      if ((mode === 'at' || mode === 'before') && !(t > 0)) { alertDialog('Type a time like 21:35 or 1:42:10 first.'); return; }
      let skipped = 0;
      const changed = setFileFields(target, Array.from(selected), (f) => {
        const d = Number(f.duration) || 0;
        if (mode === 'auto') return { creditsLeadS: null };
        if (mode === 'never') return { creditsLeadS: 0 };
        if (d > 0 && t >= d) { skipped += 1; return null; }
        if (mode === 'at') { if (!(d > 0)) { skipped += 1; return null; } return { creditsLeadS: Math.round(d - t) }; }
        return { creditsLeadS: t };
      }, { label: `Set credits on ${selected.size} file${selected.size === 1 ? '' : 's'}` });
      if (skipped) alertDialog(`${skipped} file${skipped === 1 ? ' was' : 's were'} left alone: ${skipped === 1 ? 'it’s' : 'they’re'} shorter than ${formatDuration(t)}${mode === 'at' ? ', or the length isn’t known yet' : ''}.`);
      if (changed) renderRows(search.value);
    },
  });
  bulkCreditsBar.append(bulkCreditsMode, bulkCreditsTime, bulkCreditsApply);

  bulkFacetsToggleBtn.addEventListener('click', () => {
    const nowHidden = bulkFacetsBar.classList.toggle('hidden');
    bulkCreditsBar.classList.toggle('hidden', nowHidden);
    bulkFacetsToggleBtn.textContent = nowHidden ? '+ MORE BULK EDITS' : 'MORE BULK EDITS ▾';
  });

  // Three short lines instead of one long row of a dozen buttons: pick the
  // files, fill their details in automatically, or edit them by hand. The
  // four automatic fill-ins share one menu, and the lines that act on the
  // selection stay disabled (and say why) until something is picked.
  const bulkLine = (label, ...items) => {
    const line = h('div', { className: 'titles-bulk-line' }, h('span', { className: 'titles-bulk-line-label', text: label }));
    items.forEach((item) => line.appendChild(item));
    bulkBar.appendChild(line);
    return line;
  };
  // A normal button (not the ⋯ row-menu look) that opens the kit Menu.
  const autoFillItems = () => [[
    { label: 'Strip release tags from titles', run: () => bulkCleanBtn.click() },
    { label: 'Suggest genre and type from file names', run: () => bulkSuggestBtn.click() },
    { label: 'Read NFO files and embedded tags', run: () => bulkLocalBtn.click() },
    { label: 'Find act breaks and end credits', run: () => bulkFadesBtn.click() },
  ]];
  const autoFillBtn = Button({
    label: 'AUTO-FILL ▾',
    title: 'Fill in details for the selected files automatically',
    attrs: { 'aria-haspopup': 'menu' },
    onPress: () => Menu({ label: 'Auto-fill', groups: autoFillItems() }).open({ anchor: autoFillBtn, align: 'start', openerEl: autoFillBtn }),
  });
  bulkLine('SELECT', countEl, selectAllBtn, selectNoneBtn, folderSelect);
  const fillLine = bulkLine('FILL IN', autoFillBtn);
  const editLine = bulkLine('EDIT', bulkTitleInput, bulkTitleBtn, bulkTagWrap, bulkApplyBtn, bulkClearTagsBtn, bulkFacetsToggleBtn);
  const syncBulkState = () => {
    const none = selected.size === 0;
    [fillLine, editLine].forEach((line) => {
      line.classList.toggle('is-disabled', none);
      line.title = none ? 'Select one or more files first' : '';
      line.querySelectorAll('button, input, select').forEach((el) => { el.disabled = none; });
    });
    bulkCreditsApply.disabled = none;
    bulkFacetsApplyBtn.disabled = none;
    bulkFacetsClearBtn.disabled = none;
  };

  const list = document.createElement('div');
  list.className = 'titles-list title-rows-list';

  // A plugin's own per-file action (e.g. a metadata lookup) — core has no
  // idea what, if anything, is registered here; see registerTitleRowAction
  // (plugins.js). Bulk-action containers are built once per panel; per-row
  // cells are (re)built fresh inside renderRows() below, same lifetime as
  // every other row element.
  const titleRowActions = titleRowActionEntries();
  const titleRowActionCtx = {
    ...(window.RCBPlugins && window.RCBPlugins.ctx),
    getSelectedFiles: () => selected,
    rerender: () => renderRows(search.value),
    shareFileFields: shareFileFieldsEverywhere,
    commitSharedFileFields: (label = 'Update file details') => commitConfigPatch(label, { delay: 100 }),
  };
  titleRowActions.forEach((action) => {
    if (typeof action.renderBulkAction !== 'function') return;
    const container = document.createElement('span');
    action.renderBulkAction(container, titleRowActionCtx);
    fillLine.appendChild(container);
  });

  // In-flow virtualization (docs/design/03 §4): rows are built a chunk at a
  // time as the list nears the bottom of the page. Every row carries a video
  // thumbnail and a dozen inputs, and a 1,300-file channel used to take over a
  // second (80,000 nodes) to open. Filtering, select-all and reordering work on
  // the data, so they see every file whether its row is built yet or not.
  const TITLE_ROW_CHUNK = 60;
  let rowObserver = null;

  function renderRows(filter) {
    list.innerHTML = '';
    if (rowObserver) { rowObserver.disconnect(); rowObserver = null; }
    const q = filter.trim().toLowerCase();
    const visibleFiles = target.files.filter((file) => {
      const base = basenameNoExt(file.path);
      const tags = file.tags || [];
      return !q || base.toLowerCase().includes(q) || (file.title || '').toLowerCase().includes(q) || tags.some((t) => t.includes(q));
    });

    const buildRow = (file) => {
      const base = basenameNoExt(file.path);
      const tags = file.tags || [];

      const row = document.createElement('div');
      row.className = 'title-row';

      const selectCheckbox = document.createElement('input');
      selectCheckbox.type = 'checkbox';
      selectCheckbox.checked = selected.has(file);
      selectCheckbox.addEventListener('change', () => {
        if (selectCheckbox.checked) selected.add(file); else selected.delete(file);
        countEl.textContent = `${selected.size} SELECTED`;
        syncBulkState();
      });

      const name = document.createElement('span');
      name.className = 'title-row-file';
      name.textContent = base;
      name.title = base;

      const thumbnail = buildMediaThumbnail(file.path, {
        label: 'VIDEO',
        className: 'title-row-thumbnail',
      });

      const duration = document.createElement('span');
      duration.className = 'title-row-duration';
      duration.textContent = formatDuration(file.duration);

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'title-row-input';
      input.placeholder = guessCleanTitle(base);
      input.title = input.placeholder ? `Title (blank uses “${input.placeholder}”)` : 'Title';
      input.value = file.title || '';
      input.addEventListener('input', () => {
        setFileFields(target, [file], () => ({ title: input.value }), { coalesce: `file:${file.path}:title` });
      });

      // Tags a specific ad's CONTENT TAGS field (PROGRAMMING tab,
      // setup-interstitials.js) can target — e.g. tagging every Halloween
      // special "halloween" so a themed commercial pod only ever plays
      // around that content, not the whole channel.
      const tagsInput = document.createElement('input');
      tagsInput.type = 'text';
      tagsInput.className = 'title-row-input';
      tagsInput.placeholder = 'Tags, comma-separated';
      tagsInput.value = tags.join(', ');
      tagsInput.addEventListener('change', () => {
        const parsed = tagsInput.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
        setFileFields(target, [file], () => ({ tags: parsed.length ? parsed : null }));
      });
      const tagsWrap = attachTagAutocomplete(tagsInput);

      // Description, facets, rating and warnings, caption badges and end
      // credits live in one DETAILS area of section cards, built the first
      // time it's opened (a channel can list hundreds of rows). The chips
      // beside the button say what's been set without opening it.
      const descInput = document.createElement('textarea');
      descInput.className = 'title-row-description';
      descInput.rows = 3;
      descInput.placeholder = 'What it’s about, in a sentence or two';
      descInput.value = file.description || '';
      descInput.addEventListener('input', () => {
        setFileFields(target, [file], () => ({ description: descInput.value }), { coalesce: `file:${file.path}:description` });
      });
      // Metadata plugins (TMDB, TVmaze) still write this button's text when
      // they fill the description in; a detached one keeps DETAILS' own label.
      const descToggleBtn = document.createElement('button');

      const chipsEl = document.createElement('span');
      chipsEl.className = 'title-row-chips';
      const paintChips = () => chipsEl.replaceChildren(...fileSummaryChips(ownerChannel(target), file));
      paintChips();

      let details = null;
      const detailsBtn = Button({
        label: 'DETAILS',
        className: 'title-row-details-toggle',
        title: 'Description, genre, rating, warnings, caption badges and end credits',
        attrs: { 'aria-expanded': 'false' },
        onPress: () => {
          if (!details) {
            details = buildFileDetails(target, file, { descInput, tagsInput, onChanged: paintChips });
            details.hidden = true;
            wrap.appendChild(details);
          }
          details.hidden = !details.hidden;
          detailsBtn.setAttribute('aria-expanded', String(!details.hidden));
          detailsBtn.lastChild.textContent = details.hidden ? 'DETAILS' : 'DETAILS ▾';
        },
      });

      row.appendChild(selectCheckbox);
      row.appendChild(thumbnail);
      row.appendChild(name);
      row.appendChild(duration);
      row.appendChild(input);
      row.appendChild(tagsWrap);
      row.appendChild(chipsEl);
      row.appendChild(detailsBtn);

      // A plugin's own per-file action (metadata lookup, etc.) — see
      // registerTitleRowAction (plugins.js). One cell per registered action,
      // so more than one plugin can add its own without fighting over a
      // shared cell. `file` is handed directly (not just via ctx) since it's
      // this specific row's own file, not shared panel state.
      titleRowActions.forEach((action) => {
        const cell = document.createElement('div');
        cell.className = 'title-row-plugin-cell';
        action.renderRowCell(cell, file, { ...titleRowActionCtx, descInput, descToggleBtn });
        row.appendChild(cell);
      });

      // A core action (not plugin-contributed, hence not going through
      // registerTitleRowAction like the cells above) — every mediaSource
      // provider already implements the readRange verb this downloads via,
      // so this works identically for archive/webdav/jellyfin/gdrive with
      // no per-plugin code. Reuses the same title-row-plugin-cell styling
      // for visual consistency with the row's other action cells.
      if (file.source && file.source !== 'local') {
        const downloadCell = document.createElement('div');
        downloadCell.className = 'title-row-plugin-cell';
        const downloadBtn = document.createElement('button');
        downloadBtn.type = 'button';
        downloadBtn.className = 'btn btn-small';
        downloadBtn.textContent = 'DOWNLOAD';
        downloadBtn.title = 'Download this file to a local folder. Once complete, it plays as a real local file — no more network dependency.';
        downloadBtn.addEventListener('click', () => downloadFileToLocal(target, file, downloadBtn));
        downloadCell.appendChild(downloadBtn);
        row.appendChild(downloadCell);
      }

      const wrap = document.createElement('div');
      wrap.className = 'title-row-wrap';
      wrap.draggable = !q;
      if (!q) {
        wrap.title = 'Drag to change playback order';
        wrap.addEventListener('dragstart', (event) => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', String(target.files.indexOf(file)));
          wrap.classList.add('is-dragging');
        });
        wrap.addEventListener('dragend', () => wrap.classList.remove('is-dragging'));
        wrap.addEventListener('dragover', (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; });
        wrap.addEventListener('drop', (event) => {
          event.preventDefault();
          const from = Number(event.dataTransfer.getData('text/plain'));
          const to = target.files.indexOf(file);
          if (!Number.isInteger(from) || from < 0 || to < 0 || from === to) return;
          const proposed = target.files.slice();
          const [moved] = proposed.splice(from, 1);
          proposed.splice(to, 0, moved);
          applyProposedOrder(proposed, 'MANUAL PLAYBACK REORDER');
        });
      }
      wrap.appendChild(row);
      list.appendChild(wrap);
    };

    let built = 0;
    const sentinel = document.createElement('div');
    sentinel.className = 'title-rows-more';
    const buildMore = () => {
      sentinel.remove();
      const end = Math.min(built + TITLE_ROW_CHUNK, visibleFiles.length);
      for (; built < end; built += 1) buildRow(visibleFiles[built]);
      if (built >= visibleFiles.length) return;
      sentinel.textContent = `Showing ${built} of ${visibleFiles.length} — scroll for more`;
      list.appendChild(sentinel);
      // Re-observing reports the sentinel's position straight away, so a
      // sentinel still inside the margin builds the next chunk too.
      if (rowObserver) { rowObserver.unobserve(sentinel); rowObserver.observe(sentinel); }
    };
    buildMore();
    if (built < visibleFiles.length && typeof IntersectionObserver === 'function') {
      rowObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting) && sentinel.isConnected) buildMore();
      }, { root: document.getElementById('setup-content'), rootMargin: '0px 0px 1200px 0px' });
      rowObserver.observe(sentinel);
    }
    if (visibleFiles.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'titles-empty';
      empty.textContent = 'NO FILES MATCH';
      list.appendChild(empty);
    }
    countEl.textContent = `${selected.size} SELECTED`;
    syncBulkState();
    selectAllBtn.onclick = () => {
      visibleFiles.forEach((f) => selected.add(f));
      renderRows(search.value);
    };
    selectNoneBtn.onclick = () => {
      selected.clear();
      renderRows(search.value);
    };
  }

  search.addEventListener('input', () => renderRows(search.value));
  renderRows('');

  panelEl.appendChild(orderBar);
  panelEl.appendChild(search);
  panelEl.appendChild(bulkBar);
  panelEl.appendChild(bulkFacetsBar);
  panelEl.appendChild(bulkCreditsBar);
  panelEl.appendChild(list);
}
