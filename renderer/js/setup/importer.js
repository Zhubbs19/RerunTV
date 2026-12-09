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
import { renderShowMemory, renderTeach, startTeaching, teaching } from './show-memory-ui.js';
import { call, probeDurations, readItemDetails } from './library.js';
import { acceptGroup, analyzeItem, suggestGroups } from '../library/tagging.js';
import {
  TAPE_AIRING, adEntriesFromImport, applyRecognitions, decadeOf, findCleanup, importCommands, importKind, needsRecognition, piecesAfterEdit, piecesAsClips,
  recordingCandidate, recordingSuggestions, suggestChannels, tapeChannel,
} from '../library/importer.js';
import { modelFromPieces, piecesFromModel } from '../library/splice-plan.js';
import { openMarksEditor } from './marks-editor.js';
import { DAYPARTS, breakPatterns, daypartLabel, daypartOf, formatFromPatterns, formatFromRecording } from '../core/formats.js';
import { splitRecordingPieces } from './splicer.js';
import { kickAnalysisQueue } from '../library/analysis-queue.js';
import { addJob, finishJob } from '../library/jobs.js';
import { mountJobsList } from './jobs-list.js';
import { checkWatchedFolders, setWatchProbe, watchPrefs, watchStatus } from '../library/import-watch.js';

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
  // Show memory (C12.1): files recognised by sound, the shows remembered, and learning after APPLY.
  recognized: 0,
  shows: null,
  learning: '',
  // Files holding two stories (C12.1): where each file's second one starts, and whether to split them.
  stories: new Map(),
  storiesLooked: false,
  splitOn: true,
  // A group's series name as you changed it (remembered as "call it this" in show memory).
  groupNames: new Map(),
  renamed: 0,
  // Recordings found in the folder (C13): ref -> { pieces (each with `use`), airWhole, open }.
  recordings: new Map(),
};

/**
 * The box's import settings, with defaults.
 * @returns {object} `{ suggestChannels, minEpisodes, autoAnalyse }`.
 */
function prefs() {
  const p = (S.config && S.config.import) || {};
  return {
    suggestChannels: p.suggestChannels !== false,
    showMemory: p.showMemory !== false,
    splitStories: ['ask', 'always', 'never'].includes(p.splitStories) ? p.splitStories : 'ask',
    storyPairing: p.storyPairing === 'random' ? 'random' : 'released',
    detectRecordings: p.detectRecordings !== false,
    adMemory: p.adMemory !== false,
    stationMemory: p.stationMemory !== false,
    betterCopy: ['use', 'keep'].includes(p.betterCopy) ? p.betterCopy : 'ask',
    tapeAirs: ['recorded', 'fresh', 'program'].includes(p.tapeAirs) ? p.tapeAirs : 'none',
    ...watchPrefs(S.config),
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
    recognized: 0, learning: '', stories: new Map(), storiesLooked: false, splitOn: prefs().splitStories !== 'never', groupNames: new Map(), renamed: 0, recordings: new Map(),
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
  const splits = I.splitOn && I.stories.size ? new Map([...I.stories].map(([ref, s]) => [ref, s.atS])) : null;
  I.channels = p.suggestChannels ? suggestChannels(I.items, S.config, { minEpisodes: p.minEpisodes, skip: I.skip, splits }) : [];
  // Stories paired at random: a new channel of split files plays its stories shuffled, so each half hour
  // pairs two at random (a new shuffle every day, core/play-order.js).
  if (p.storyPairing === 'random') I.channels.forEach((c) => { if (c.addTo == null && c.files.some((f) => f.inS != null)) c.playOrder = 'shuffle'; });
  I.channelPick = new Set(I.channels.map((c) => c.key));
}

/**
 * Step 3 checks show memory first (C12.1): files whose names don't say which episode they are are
 * recognised by their sound against the shows remembered, and what that says goes in as evidence
 * (beneath what the file's own .nfo says), so the series groups pick it up.
 * @param {object} task The progress task.
 * @returns {Promise<void>}
 */
async function recognizeByMemory(task) {
  const shows = await call('listShows');
  I.shows = shows;
  if (!shows.length) return;
  // A name you mapped to a show before ("call it this") is that show again.
  const renames = await call('showRenames');
  if (renames.length) {
    const map = new Map(renames.map((r) => [String(r.from).toLowerCase(), r.to]));
    I.items = I.items.map((item) => {
      const guess = analyzeItem(item).series;
      const to = guess && map.get(String(guess).toLowerCase());
      if (!to || to === guess) return item;
      I.renamed += 1;
      const own = (item.local && item.local.fields) || {};
      return { ...item, local: { ...(item.local || {}), fields: { series: to, ...own }, sources: { series: `you called “${guess}” ${to}`, ...((item.local && item.local.sources) || {}) } } };
    });
  }
  const unsure = I.items.filter(needsRecognition);
  if (!unsure.length) return;
  task.update(`LISTENING FOR ${plural(shows.length, 'KNOWN SHOW').toUpperCase()} IN ${unsure.length} FILE${unsure.length === 1 ? '' : 'S'}…`);
  const { results } = await call('recognizeFiles', { refs: unsure.map((item) => item.ref) });
  const applied = applyRecognitions(I.items, results);
  I.items = applied.items;
  I.recognized = applied.recognized;
  // A known two-story show says where each file's second story starts.
  I.items.forEach((item) => { if (item.memory && item.memory.storyAtS > 0) I.stories.set(item.ref, { atS: item.memory.storyAtS, confidence: item.memory.confidence }); });
}

/**
 * Finds a recording's pieces (the host's findPieces: cuts, ad memory, show memory) and, when it looks
 * like a recording with ads, keeps it out of the ordinary groups and channels so its pieces take its place.
 * @param {object} item The file's library item.
 * @param {?object} task A progress task to reuse.
 * @param {boolean} sure Whether you asked (keep it even if it doesn't look like a recording).
 * @returns {Promise<void>}
 */
async function lookAtRecording(item, task, sure) {
  const own = task || beginTask('READING THE RECORDING…');
  const job = addJob({ kind: 'analysis', label: `Find the pieces of ${basename(item.ref)}`, status: 'Reading the recording…' });
  let failed = null;
  try {
    own.update(`READING ${basename(item.ref).toUpperCase()} FOR ITS PIECES…`);
    const result = await call('findPieces', { ref: item.ref }).catch((e) => { failed = e.message; throw e; });
    if (!result || result.available === false) { failed = 'ffmpeg wasn’t found'; I.error = 'Recordings can’t be read without ffmpeg (SYSTEM › ffmpeg).'; return; }
    if (!result.recording && !sure) return;
    I.recordings.set(item.ref, {
      pieces: result.pieces.map((p) => ({ ...p, use: p.kind })), airAs: prefs().tapeAirs, open: false, itemId: item.id,
      duration: result.duration, station: result.station ? result.station.name : '', stationFound: result.station || null,
      // When it was recorded, for the station's real format: guessed from the name, changeable on the row.
      daypart: daypartOf(basename(item.ref)), decade: decadeOf(item.ref) || '',
    });
    I.skip.add(item.id);
    replanChannels();
    finishJob(job.id, { status: `Done · ${plural(result.pieces.length, 'piece')}` });
  } finally {
    if (job.state !== 'done') finishJob(job.id, { error: failed, status: 'Done · not a recording' });
    if (!task) own.end();
  }
}

// Decades a tape can be from, for the station's real format.
const TAPE_DECADES = ['1950s', '1960s', '1970s', '1980s', '1990s', '2000s', '2010s', '2020s'];

/**
 * A format "as recorded from this station" (C13.3): the slots station memory measured from its tapes for
 * this tape's daypart and decade, with this tape's own added when they aren't kept yet.
 * @param {string} ref The recording.
 * @param {object} rec Its entry in `I.recordings` (`station`, `daypart`, `decade`, `pieces`).
 * @returns {Promise<?object>} The format, or null when nothing could be measured.
 */
async function stationFormat(ref, rec) {
  const daypart = rec.daypart || 'any';
  const decade = rec.decade || null;
  const known = await call('stationSamples', { name: rec.station, daypart, decade });
  const own = (known.samples || []).some((x) => x.file === ref) ? [] : breakPatterns(rec.pieces, { durationS: rec.duration });
  const name = known.name || rec.station;
  const when = [daypart !== 'any' ? daypartLabel(daypart).toLowerCase() : '', decade || ''].filter(Boolean).join(', ');
  return formatFromPatterns([...(known.samples || []), ...own], {
    id: `format-${randomInterstitialId()}`, label: `${name}${when ? `, ${when}` : ''}, as recorded`, station: name, daypart, decade,
  });
}

/**
 * A recording's second row: the station it's from (station memory: its bumpers and IDs are remembered
 * under it, and a later tape is recognised by them), when it was recorded, a format measured from its
 * breaks or from all the station's tapes, and its pieces written out as files through the Splicer.
 * @param {string} ref The recording.
 * @param {object} rec Its entry in `I.recordings`.
 * @returns {HTMLElement} The row.
 */
function recordingTools(ref, rec) {
  const station = h('input', { attrs: { type: 'text', 'aria-label': 'The station it’s from', placeholder: 'Station (optional)', maxlength: '80' } });
  station.value = rec.station || '';
  station.addEventListener('change', () => { rec.station = station.value.trim(); });
  const found = rec.stationFound
    ? h('span', { className: 'library-reason', text: ` Recognised by ${plural(rec.stationFound.bumpers, 'bumper')} seen before${rec.stationFound.byPicture ? ` (${rec.stationFound.byPicture} by picture)` : ''}.` })
    : null;
  const item = { id: rec.itemId, ref, duration: rec.duration };
  const remember = prefs().adMemory && prefs().stationMemory;
  const daypart = h('select', { attrs: { 'aria-label': 'When it was recorded' } });
  DAYPARTS.forEach(([id, label]) => daypart.appendChild(new Option(label, id)));
  daypart.value = rec.daypart || 'any';
  daypart.addEventListener('change', () => { rec.daypart = daypart.value; });
  const decade = h('select', { attrs: { 'aria-label': 'The decade it was recorded in' } });
  decade.appendChild(new Option('Decade not known', ''));
  TAPE_DECADES.forEach((d) => decade.appendChild(new Option(d, d)));
  decade.value = rec.decade || '';
  decade.addEventListener('change', () => { rec.decade = decade.value; });
  return h('div', { className: 'import-row import-recording-tools', attrs: { 'data-nav-zone': 'import-recordings' } },
    remember ? station : null, remember ? daypart : null, remember ? decade : null, remember ? found : null,
    Button({
      label: 'MAKE A FORMAT', variant: 'quiet',
      onPress: () => {
        const format = formatFromRecording(rec.pieces, { id: `format-${randomInterstitialId()}`, label: `${rec.station || basename(ref).replace(/\.[a-z0-9]+$/i, '')} as aired`, durationS: rec.duration });
        if (!format) { alertDialog('No episode on this tape has a break after it to measure.'); return; }
        dispatch({ type: 'item.insert', collection: 'formats', item: format }, { label: `Make format ${format.label}` });
        rec.formatMade = format.label;
        rec.formatFrom = null;
        renderImporter();
      },
    }),
    remember ? Button({
      label: 'STATION’S FORMAT', variant: 'quiet',
      onPress: () => {
        if (!rec.station) { alertDialog('Type the station this tape is from first.'); return; }
        stationFormat(ref, rec).then((format) => {
          if (!format) { alertDialog(`Nothing on ${rec.station}’s tapes has a whole slot to measure yet.`); return; }
          dispatch({ type: 'item.insert', collection: 'formats', item: format }, { label: `Make format ${format.label}` });
          rec.formatMade = format.label;
          rec.formatFrom = plural(format.fromStation.samples, 'measured slot');
          renderImporter();
        }).catch((e) => alertDialog(e.message));
      },
    }) : null,
    Button({
      label: 'EXPORT PIECES', variant: 'quiet',
      onPress: () => {
        const clips = piecesAsClips(item, rec.pieces);
        if (!clips.length) { alertDialog('Every piece is left out.'); return; }
        rec.exporting = true;
        renderImporter();
        splitRecordingPieces(ref, clips, `Export ${basename(ref)}`)
          .then((result) => { rec.exported = result && result.out; })
          .catch((e) => { if (!e.cancelled) alertDialog(e.message); })
          .finally(() => { rec.exporting = false; renderImporter(); });
      },
      disabled: !!rec.exporting,
    }),
    rec.formatMade ? h('span', { className: 'library-reason', text: ` Added the format “${rec.formatMade}”${rec.formatFrom ? ` from ${rec.formatFrom}` : ''} (BREAKS › FORMATS).` }) : null,
    rec.exporting ? h('span', { className: 'library-reason', text: ' Writing the pieces (see JOBS below)…' }) : null,
    rec.exported ? h('span', { className: 'library-reason', text: ` Pieces written to ${rec.exported}.` }) : null);
}

/**
 * A recording's pieces in words: how many episodes, ads (how many seen before, how many promos) and bumpers.
 * @param {Array<object>} pieces Its pieces.
 * @returns {string} The summary.
 */
function recordingSummary(pieces) {
  const episodes = new Set(pieces.filter((p) => p.use === 'program').map((p) => p.episode)).size;
  const ads = pieces.filter((p) => p.use === 'commercial');
  const known = ads.filter((p) => p.ad && p.ad.how === 'same').length;
  const bumpers = pieces.filter((p) => p.use === 'bumper').length;
  const promos = ads.filter((p) => p.promoFor).length;
  const shows = [...new Set(pieces.filter((p) => p.use === 'program' && p.show).map((p) => (p.show.episode != null ? `${p.show.name} ${p.show.season}x${p.show.episode}` : p.show.name)))];
  return `${plural(episodes, 'episode')}${shows.length ? ` (${shows.join(', ')})` : ''}, ${plural(ads.length, 'commercial')}${known || promos ? ` (${[known ? `${known} seen before` : '', promos ? plural(promos, 'promo') : ''].filter(Boolean).join(', ')})` : ''}, ${plural(bumpers, 'bumper')}`;
}

/**
 * Series whose files may hold two stories: episodes of half an hour or more, at least two of them.
 * @returns {Array<object>} The items to look at.
 */
function storyCandidates() {
  const bySeries = new Map();
  I.items.forEach((item) => {
    if (I.skip.has(item.id) || importKind(item).kind !== 'episode' || !(item.duration >= 18 * 60) || I.stories.has(item.ref)) return;
    const name = (item.series && item.series.name) || (item.local && item.local.fields && item.local.fields.series) || item.ref.slice(0, Math.max(item.ref.lastIndexOf('/'), item.ref.lastIndexOf('\\')));
    if (!bySeries.has(name)) bySeries.set(name, []);
    bySeries.get(name).push(item);
  });
  return [...bySeries.values()].filter((list) => list.length >= 2).flat();
}

/**
 * Compares the candidates' sound to find where a second story starts in each (step 4).
 * @param {?object} [task] A progress task to reuse.
 * @returns {Promise<void>}
 */
async function lookForStories(task = null) {
  const items = storyCandidates();
  I.storiesLooked = true;
  if (!items.length) return;
  const own = task || beginTask('LOOKING FOR TWO STORIES…');
  try {
    own.update(`LOOKING FOR TWO STORIES IN ${items.length} FILES…`);
    const { results } = await call('findStories', { refs: items.map((item) => item.ref) });
    Object.entries(results || {}).forEach(([ref, hit]) => { if (hit && hit.atS > 0) I.stories.set(ref, hit); });
    replanChannels();
  } finally {
    if (!task) own.end();
  }
}

/**
 * After APPLY: the series that were accepted are learned (or grown) in show memory, in the background.
 * @param {Array<object>} groups The accepted groups.
 * @returns {Promise<void>}
 */
async function learnAccepted(groups) {
  const byId = new Map(I.items.map((item) => [item.id, item]));
  const shows = groups.filter((g) => g.fields.series).map((g) => ({
    name: g.fields.series,
    entries: g.itemIds.filter((id) => !I.skip.has(id) && byId.has(id)).map((id) => {
      const extra = g.perItem[id] || {};
      const item = byId.get(id);
      return { ref: item.ref, season: extra.season ?? (item.series && item.series.season), episode: extra.episode ?? (item.series && item.series.episode), title: extra.title || item.title || null };
    }),
  })).filter((show) => show.entries.length);
  // Series named before this import (their items already had a series) are learned too.
  const named = new Map();
  I.items.forEach((item) => {
    if (I.skip.has(item.id) || !item.series || !item.series.name || shows.some((s) => s.name === item.series.name)) return;
    if (!['episode', 'short'].includes(importKind(item).kind)) return;
    if (!named.has(item.series.name)) named.set(item.series.name, []);
    named.get(item.series.name).push({ ref: item.ref, season: item.series.season, episode: item.series.episode, title: item.title || null });
  });
  named.forEach((entries, name) => shows.push({ name, entries }));
  if (!shows.length) return;
  I.learning = `Learning ${plural(shows.length, 'show')} for next time…`;
  renderImporter();
  const task = beginTask('LEARNING SHOWS…');
  try {
    const result = await call('learnShows', { shows });
    I.learning = result.available === false ? 'Shows can’t be learned without ffmpeg (SYSTEM › ffmpeg).'
      : `Remembered ${result.learned.map((s) => `${s.name} (${plural(s.episodes, 'episode')}${s.intro ? ', its theme' : ''})`).join(', ')}.`;
    I.shows = await call('listShows');
  } catch (e) {
    I.learning = `Couldn’t learn the shows: ${e.message}`;
  } finally {
    task.end();
    renderImporter();
  }
}

/**
 * The shows remembered, with EXPORT and FORGET, and IMPORT A SHOW.
 * @param {HTMLElement} root Where to draw.
 */
function renderShows(root) {
  renderShowMemory(root, {
    shows: I.shows || [],
    redraw: renderImporter,
    onChange: () => call('listShows').then((shows) => { I.shows = shows; renderImporter(); }).catch(() => renderImporter()),
  });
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
    I.root = await call('addRoot', { ref: folder, label: basename(folder), watch: prefs().watch });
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
    if (prefs().showMemory) await recognizeByMemory(task);
    plan();
    if (prefs().splitStories === 'always') await lookForStories(task);
    // A file named like a recording ("tape", "as aired", "with commercials") is split into its pieces.
    if (prefs().detectRecordings) {
      for (const item of I.items.filter((x) => recordingCandidate(x) === 'named')) {
        // eslint-disable-next-line no-await-in-loop -- one recording at a time
        await lookAtRecording(item, task, false);
      }
    }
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
    // A series name you changed goes in as you wrote it, and show memory remembers the mapping.
    const acceptedGroups = I.groups.filter((g) => I.groupPick.has(g.key)).map((g) => {
      const name = I.groupNames.get(g.key);
      return name && g.fields.series && name !== g.fields.series ? { ...g, fields: { ...g.fields, series: name }, renamedFrom: g.fields.series } : g;
    });
    const updates = acceptedGroups.flatMap((g) => acceptGroup(g, byId));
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
    // Recordings: their episodes as parts of the tape, their ads and bumpers as parts in the pool (each
    // new commercial remembered by ad memory), better copies of known ads swapped in, and the whole tape
    // on a Recordings channel when asked.
    const recChannels = [];
    const recAds = [];
    const better = [];
    for (const [ref, rec] of I.recordings) {
      const item = I.items.find((x) => x.ref === ref);
      if (!item) continue;
      const planned = recordingSuggestions(item, rec.pieces, S.config, randomInterstitialId, {
        station: rec.station, stationMemory: prefs().stationMemory, betterCopy: prefs().betterCopy,
      });
      if (planned.learn.length && prefs().adMemory) {
        // eslint-disable-next-line no-await-in-loop -- one recording at a time
        const { learned } = await call('learnAds', { items: planned.learn });
        planned.learn.forEach((row, i) => {
          const ad = planned.ads.find((a) => a.id === row.adId);
          if (ad && learned[i]) ad.memoryId = learned[i].id;
        });
      }
      // Station memory's real format: the tape's whole slots, kept under its station by daypart and decade.
      const slots = rec.station && prefs().adMemory && prefs().stationMemory ? breakPatterns(rec.pieces, { durationS: rec.duration }) : [];
      if (slots.length) {
        // eslint-disable-next-line no-await-in-loop -- one recording at a time
        await call('learnStation', { name: rec.station, file: ref, daypart: rec.daypart || 'any', decade: rec.decade || null, patterns: slots });
      }
      recChannels.push(...planned.channels);
      recAds.push(...planned.ads);
      better.push(...planned.better);
      const whole = rec.airAs !== 'none' ? tapeChannel(item, rec.pieces, rec.airAs) : null;
      if (whole) recChannels.push(whole);
    }
    // Several tapes for one Recordings channel make one channel.
    const merged = [];
    recChannels.forEach((c) => {
      const same = merged.find((m) => m.addTo == null && c.addTo == null && m.name === c.name);
      if (same) same.files.push(...c.files); else merged.push({ ...c, files: c.files.slice() });
    });
    const commands = importCommands({ channels: [...chosen, ...merged], ads: [...I.ads.filter((a) => I.adPick.has(a.id)), ...recAds] }, {
      makeChannel, config: S.config, atMs: viewNow(), addedAt: prefs().newFlag ? viewNow() : null,
    });
    better.forEach((b) => commands.push({ type: 'item.set', collection: 'pool', id: b.id, fields: { file: b.file } }));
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
    if (prefs().showMemory) {
      learnAccepted(acceptedGroups).then(() => Promise.all(acceptedGroups.filter((g) => g.renamedFrom)
        .map((g) => call('correctShow', { name: g.fields.series, kind: 'name', from: g.renamedFrom }).catch(() => null)))).catch(() => {});
    }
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
    renderWatch(root);
    if (prefs().showMemory) {
      if (I.shows == null) call('listShows').then((shows) => { I.shows = shows; renderImporter(); }).catch(() => { I.shows = []; });
      else renderShows(root);
    }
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
    if (I.learning) root.appendChild(h('p', { className: 'panel-status library-note', text: I.learning, attrs: { role: 'status' } }));
    if (prefs().showMemory && I.shows) renderShows(root);
    return;
  }

  // 2. Scan
  const kinds = new Map();
  I.items.forEach((item) => { const k = importKind(item).kind || 'other'; kinds.set(k, (kinds.get(k) || 0) + 1); });
  root.appendChild(stepHead(2, 'Scan', `${plural(I.items.length, 'file')}: ${[...kinds].map(([k, c]) => plural(c, KIND_LABELS[k] || k)).join(', ')}.`));

  // 3. What is it
  const recognized = I.recognized ? ` ${plural(I.recognized, 'file')} recognised by sound from show memory.` : '';
  root.appendChild(stepHead(3, 'What is it', `${I.groups.length ? 'One decision per series or folder. Untick a group to leave its details as they are.' : 'Every file already has the details its name and length can tell.'}${recognized}`));
  I.groups.forEach((g) => {
    const fields = Object.entries(g.fields).filter(([k]) => k !== 'series').map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' · ');
    const row = h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-groups' } },
      tick(I.groupPick.has(g.key), (on) => { if (on) I.groupPick.add(g.key); else I.groupPick.delete(g.key); }, `${g.label} · ${plural(g.itemIds.length, 'file')}`));
    if (g.fields.series) {
      // The series name, as you'd have it; show memory remembers a change for next time.
      const name = h('input', { className: 'title-row-input', attrs: { type: 'text', value: I.groupNames.get(g.key) || g.fields.series, 'aria-label': 'Series name' } });
      name.addEventListener('change', () => { const v = name.value.trim(); if (v && v !== g.fields.series) I.groupNames.set(g.key, v); else I.groupNames.delete(g.key); });
      row.appendChild(h('span', { className: 'library-reason', text: ' series ' }));
      row.appendChild(name);
      if (prefs().showMemory && !teaching(I.groupNames.get(g.key) || g.fields.series)) {
        row.appendChild(Button({
          label: 'TEACH', variant: 'quiet', disabled: I.busy,
          onPress: () => startTeaching(I.groupNames.get(g.key) || g.fields.series, g.itemIds.map((id) => I.items.find((x) => x.id === id)).filter(Boolean), renderImporter),
        }));
      }
    }
    if (fields) row.appendChild(h('span', { className: 'library-reason', text: ` ${fields}` }));
    root.appendChild(row);
    if (g.fields.series && teaching(I.groupNames.get(g.key) || g.fields.series)) {
      renderTeach(root, renderImporter, () => call('listShows').then((shows) => { I.shows = shows; }).catch(() => {}));
    }
  });
  // Files show memory recognised by sound, each with NOT THIS SHOW (remembered, so it isn't offered again).
  I.items.filter((item) => item.memory).forEach((item) => {
    const hit = item.memory;
    const what = hit.how === 'episode' ? `${hit.name} ${hit.season}x${hit.episode}` : hit.name;
    root.appendChild(h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-groups' } },
      h('span', { text: `${basename(item.ref)}: ${what}` }),
      h('span', { className: 'library-reason', text: ` (${{ episode: 'its sound', theme: 'its theme', credits: 'its credits music', picture: 'its titles’ picture', folder: 'its folder' }[hit.how] || hit.how})` }),
      Button({
        label: 'NOT THIS SHOW', variant: 'quiet', disabled: I.busy,
        onPress: async () => {
          try {
            await call('correctShow', { id: hit.profileId, kind: 'not', ref: item.ref });
          } catch (e) {
            alertDialog(e.message);
            return;
          }
          I.items = I.items.map((x) => {
            if (x.id !== item.id) return x;
            const { memory, ...rest } = x;
            void memory;
            const fields = { ...((rest.local && rest.local.fields) || {}) };
            const sources = { ...((rest.local && rest.local.sources) || {}) };
            ['series', 'season', 'episode', 'title'].forEach((k) => { if (sources[k] && !/\.nfo|tags/.test(sources[k])) { delete fields[k]; delete sources[k]; } });
            return { ...rest, local: rest.local ? { ...rest.local, fields, sources } : rest.local };
          });
          I.recognized = Math.max(0, I.recognized - 1);
          I.stories.delete(item.ref);
          plan();
          renderImporter();
        },
      })));
  });

  // Recordings (C13): long files that may be a tape with ads, and the ones split into their pieces.
  const candidates = I.items.filter((x) => recordingCandidate(x) && !I.recordings.has(x.ref));
  if (I.recordings.size || candidates.length) {
    root.appendChild(h('div', { className: 'import-step-head' }, h('strong', { text: 'Recordings' }),
      h('span', { className: 'library-reason', text: ' A tape or a rip with shows and ads back to back is split into its pieces, which stay parts of the one file. Nothing is cut or re-encoded.' })));
  }
  I.recordings.forEach((rec, ref) => {
    const row = h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-recordings' } },
      h('span', { text: `${basename(ref)}: ${recordingSummary(rec.pieces)}` }),
      Button({ label: rec.open ? 'HIDE PIECES' : 'PIECES', variant: 'quiet', onPress: () => { rec.open = !rec.open; renderImporter(); } }),
      Button({ label: 'EDIT PIECES', variant: 'quiet', onPress: () => { rec.editing = true; renderImporter(); } }),
      (() => {
        // Also air the whole tape on a Recordings channel, and how (C13.5).
        const pick = h('select', { attrs: { 'aria-label': 'Also air the whole tape' } });
        [['none', 'Don’t air the whole tape'], ...TAPE_AIRING.map(([id, label]) => [id, `Air it whole: ${label.toLowerCase()}`])].forEach(([v, l]) => pick.appendChild(new Option(l, v)));
        pick.value = rec.airAs;
        pick.addEventListener('change', () => { rec.airAs = pick.value; });
        return pick;
      })());
    root.appendChild(row);
    root.appendChild(recordingTools(ref, rec));
    if (rec.editing) {
      // The one marks editor on this recording's pieces (C13.4); saving keeps what was recognised. The
      // model outlives a redraw of the page, so an edit in progress isn't lost.
      const host = h('div', { className: 'import-marks-editor' });
      root.appendChild(host);
      rec.model = rec.model || modelFromPieces({ sourcePath: ref, duration: rec.duration || Math.max(...rec.pieces.map((p) => p.endS)), pieces: rec.pieces });
      const close = () => { rec.editing = false; rec.model = null; rec.editor = null; renderImporter(); };
      rec.editor = openMarksEditor(host, rec.model, {
        toUrl: (p) => (window.api && window.api.toFileUrl ? window.api.toFileUrl(p) : ''),
        onSave: (m) => { rec.pieces = piecesAfterEdit(rec.pieces, piecesFromModel(m)); close(); },
        onCancel: close,
      });
    }
    if (!rec.open) return;
    const kinds = [['program', 'Program'], ['commercial', 'Commercial'], ['bumper', 'Bumper'], ['skip', 'Leave out']];
    rec.pieces.forEach((p) => {
      const pick = h('select', { attrs: { 'aria-label': 'What it is' } });
      kinds.forEach(([v, l]) => pick.appendChild(new Option(l, v)));
      pick.value = p.use;
      pick.addEventListener('change', () => { p.use = pick.value; });
      let what = '';
      if (p.show) what = p.show.episode != null ? `${p.show.name} ${p.show.season}x${p.show.episode}` : p.show.name;
      else if (p.ad && p.ad.how === 'picture') what = `known by its picture${p.ad.station ? `: ${p.ad.station}` : ''}`;
      else if (p.ad) what = p.ad.how === 'same' ? `seen before${p.ad.better ? ', this copy is sharper' : ''}` : 'a version of an ad seen before';
      if (p.promoFor && p.use === 'commercial') what = `${what ? `${what} · ` : ''}a promo for ${p.promoFor.name}`;
      if (p.use === 'program' && p.act) what = `${what ? `${what} · ` : ''}act ${p.act}`;
      // "Ask" (import-better-copy): a sharper copy of a known ad gets a tick, ticked, to swap it in.
      const better = p.ad && p.ad.better && prefs().betterCopy === 'ask'
        ? tick(p.useBetter !== false, (on) => { p.useBetter = on; }, 'use this sharper copy')
        : null;
      root.appendChild(h('div', { className: 'import-row import-piece' },
        h('span', { className: 'library-reason', text: `${formatDuration(p.startS)}–${formatDuration(p.endS)} (${formatDuration(p.lengthS)})` }),
        pick, what ? h('span', { className: 'library-reason', text: ` ${what}` }) : null, better));
    });
  });
  candidates.forEach((item) => {
    root.appendChild(h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-recordings' } },
      h('span', { text: `${basename(item.ref)} (${formatDuration(item.duration)})` }),
      Button({
        label: 'IS IT A RECORDING?', variant: 'quiet', disabled: I.busy,
        onPress: () => lookAtRecording(item, null, true).catch((e) => alertDialog(e.message)).finally(() => renderImporter()),
      })));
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

  // Two stories in a file (C12.1): split into parts, nothing re-encoded.
  if (prefs().splitStories !== 'never') {
    if (I.stories.size) {
      root.appendChild(h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-cleanup' } },
        tick(I.splitOn, (on) => { I.splitOn = on; replanChannels(); renderImporter(); },
          `${plural(I.stories.size, 'file')} hold${I.stories.size === 1 ? 's' : ''} two stories: air each story on its own (the two from one file stay together)`)));
    } else if (!I.storiesLooked && storyCandidates().length) {
      root.appendChild(h('div', { className: 'import-row' },
        h('span', { text: 'Half-hour files can hold two stories.' }),
        Button({ label: 'LOOK FOR TWO STORIES', disabled: I.busy, onPress: () => lookForStories().catch((e) => alertDialog(e.message)).finally(() => renderImporter()) })));
    } else if (I.storiesLooked) {
      root.appendChild(h('p', { className: 'library-reason', text: 'No file here holds two stories.' }));
    }
  }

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
// The folder watch reads new files' lengths the way a scan here does.
setWatchProbe((ids) => probeDurations(ids, { update: () => {} }));

/**
 * The watched folders' last check, with CHECK NOW.
 * @param {HTMLElement} root Where to draw.
 */
function renderWatch(root) {
  if (!prefs().watch) return;
  const st = watchStatus();
  root.appendChild(h('div', { className: 'import-step-head' }, h('strong', { text: 'Watched folders' }),
    h('span', { className: 'library-reason', text: st.lastAt ? ` Last checked ${new Date(st.lastAt).toLocaleTimeString()}.` : ' Checked every hour.' })));
  st.lines.forEach((line) => root.appendChild(h('p', { className: 'library-reason', text: line })));
  root.appendChild(h('div', { className: 'library-actions' }, Button({
    label: st.running ? 'CHECKING…' : 'CHECK NOW', disabled: st.running || I.busy,
    onPress: async () => {
      const task = beginTask('CHECKING WATCHED FOLDERS…');
      try {
        await checkWatchedFolders({ probe: (ids) => probeDurations(ids, task) });
      } catch (e) {
        alertDialog(e.message);
      } finally {
        task.end();
        renderImporter();
      }
    },
  })));
}

// The one JOBS list, under the import (the Splicer page shows the same list).
if (typeof document !== 'undefined') {
  mountJobsList({ list: document.getElementById('import-jobs'), panel: document.getElementById('import-jobs-panel'), clear: document.getElementById('import-jobs-clear-btn') });
}

export const __test = { I, plan, reset, importFolder, applyImport };
