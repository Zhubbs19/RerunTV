// The media importer's decisions (docs/design/20 C12): what an imported folder holds, what needs
// cleaning up, which files go into the ad pool, and which channels to suggest. Everything here is pure
// (library items and config in, plans out), so each guess is testable without files; setup/importer.js
// asks, previews and applies.
//
// It builds on what exists: tagging.js's analysis and series groups (step 3), the library's items with
// their durations and .nfo readings (steps 2 and 5), and query.js's playlist building (step 8). Nothing
// on disk is moved or renamed, and nothing airs until the plan is applied in one undo step.
import { analyzeItem } from './tagging.js';
import { materializeItems } from './query.js';
import { reanchorForPlaylistChange } from './reanchor.js';
import { airFilesFor } from '../core/interstitials.js';
import { segmentEntry } from '../core/fit.js';

// What a folder's name says its files are, beyond tagging.js's kinds (which call every bumper, ident,
// promo and logo a 'bumper').
const STATION_ID_DIR = /\b(station ids?|idents?|network ids?|channel ids?|logos?)\b/i;
const PROMO_DIR = /\b(promos?|trailers? for|coming up|upcoming)\b/i;
const BUMP_OUT_NAME = /\b(out|back|return(ing)?|we'?re back|now back)\b/i;
// Files that are extras, not programs.
const EXTRA_NAME = /\b(sample|trailer|teaser|featurette|behind[ ._-]the[ ._-]scenes|deleted[ ._-]scenes?|extras?|bonus|making[ ._-]of|gag[ ._-]reel|bloopers?)\b/i;
const PART_NAME = /(?:\b(?:part|pt)[ ._-]?(\d{1,2})\b|\((\d) of \d\))/i;
const DOUBLE_EPISODE = /(?<![a-z0-9])s(\d{1,4})[ ._-]?e(\d{1,3})(?:[ ._-]?-?[ ._-]?e|-)(\d{1,3})(?![0-9])/i;
const EPISODE_CODE = /(?<![a-z0-9])(?:s\d{1,4}[ ._-]?e\d{1,3}|\d{1,2}x\d{2,3})(?![0-9])/i;

// Ad categories from words in a name (C6's traffic fields come later; until then the guess is kept on
// the pool entry as `category`, and separation ignores it). A small table, editable later.
export const AD_CATEGORIES = [
  ['auto', /\b(car|cars|truck|toyota|ford|chevy|chevrolet|honda|nissan|dodge|jeep|dealer|motors?)\b/i],
  ['food', /\b(pizza|burger|cereal|snack|candy|chips|soda|cola|pepsi|coke|restaurant|mcdonald'?s|kfc|taco)\b/i],
  ['toys', /\b(toy|toys|doll|action figure|lego|barbie|hot wheels|game boy|nintendo|sega|playstation)\b/i],
  ['retail', /\b(store|mall|sale|outlet|kmart|sears|walmart|target)\b/i],
  ['phone', /\b(phone|wireless|cellular|at&t|verizon|sprint)\b/i],
  ['finance', /\b(bank|insurance|credit|loan|mortgage)\b/i],
  ['health', /\b(medicine|pharmacy|vitamin|aspirin|cold and flu|tylenol)\b/i],
  ['movie', /\b(movie|film|in theaters|now playing|trailer)\b/i],
  ['psa', /\b(psa|public service)\b/i],
];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * The last part of a ref (its file name).
 * @param {string} ref A path or media ref.
 * @returns {string} The file name.
 */
function fileName(ref) {
  return String(ref || '').split(/[\\/]/).pop() || '';
}

/**
 * The folder a ref is in.
 * @param {string} ref A path or media ref.
 * @returns {string} The folder, lower case.
 */
function folderOf(ref) {
  return String(ref || '').replace(/[\\/][^\\/]*$/, '').toLowerCase();
}

/**
 * The folder names above a file, as words.
 * @param {string} ref A path or media ref.
 * @returns {string} The folder names joined by spaces.
 */
function dirText(ref) {
  return String(ref || '').split(/[\\/]/).slice(0, -1).join(' ').replace(/[._]+/g, ' ');
}

/**
 * The median of numbers.
 * @param {Array<number>} list Numbers.
 * @returns {number} The median (0 for none).
 */
function median(list) {
  if (!list.length) return 0;
  const s = list.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * What one imported file is (C12 step 3): the item's own kind when somebody set one, else tagging.js's
 * analysis, with a bumper folder split into station IDs, promos and bumpers.
 * @param {object} item A library item.
 * @returns {{kind: ?string, reason: string}} One of episode, movie, short, music, commercial, bumper,
 *   stationId, promo, other, or null when unsure.
 */
export function importKind(item) {
  if (item.kind && item.provenance && /^user/.test(item.provenance.kind || '')) return { kind: item.kind, reason: 'set by you' };
  const analysis = analyzeItem(item);
  let kind = item.kind || analysis.kind || null;
  let reason = (analysis.reasons && analysis.reasons.kind) || (item.kind ? 'in the library' : 'nothing to go on');
  if (kind === 'bumper') {
    const dirs = dirText(item.ref);
    if (STATION_ID_DIR.test(dirs)) { kind = 'stationId'; reason = 'a station ID folder'; } else if (PROMO_DIR.test(dirs)) { kind = 'promo'; reason = 'a promo folder'; }
  }
  return { kind, reason };
}

/**
 * Lays show memory's recognitions (main/library/show-memory.js, through the host's 'recognizeFiles') on
 * imported items as evidence: series, season, episode and title, each with its reason, beneath what the
 * file's own .nfo says. tagging.js's analysis and groups then pick them up.
 * @param {Array<object>} items Library items.
 * @param {object} results Recognitions by ref (null for none).
 * @returns {{items: Array<object>, recognized: number}} The items (copies where something was
 *   recognised, with `memory` holding the hit) and how many were.
 */
export function applyRecognitions(items, results) {
  let recognized = 0;
  const out = items.map((item) => {
    const hit = results && results[item.ref];
    if (!hit) return item;
    recognized += 1;
    let why = `a folder ${hit.name}’s files came from`;
    if (hit.how === 'episode') why = `sounds like ${hit.name} ${hit.season}x${hit.episode}`;
    else if (hit.how === 'theme') why = `${hit.name}’s theme is in it`;
    else if (hit.how === 'credits') why = `${hit.name}’s credits music is in it`;
    const fields = { series: hit.name };
    if (hit.season != null) fields.season = hit.season;
    if (hit.episode != null) fields.episode = hit.episode;
    if (hit.title) fields.title = hit.title;
    const own = (item.local && item.local.fields) || {};
    const sources = Object.fromEntries(Object.keys(fields).map((k) => [k, why]));
    return {
      ...item,
      local: { ...(item.local || {}), fields: { ...fields, ...own }, sources: { ...sources, ...((item.local && item.local.sources) || {}) } },
      memory: hit,
    };
  });
  return { items: out, recognized };
}

/**
 * Whether show memory should look at an imported item: not an ad or a music video, and its name
 * doesn't already say which episode of which series it is.
 * @param {object} item A library item.
 * @returns {boolean} True to recognise it by sound.
 */
export function needsRecognition(item) {
  const kind = importKind(item).kind;
  if (['commercial', 'bumper', 'stationId', 'promo', 'music'].includes(kind)) return false;
  const a = analyzeItem(item);
  return a.episode == null || !a.series;
}

/**
 * New files in a watched folder that belong to a show which already has a channel, as additions to it
 * (C12.1 "Slotting it straight in"): what the name says, or what show memory recognised with confidence.
 * @param {Array<object>} items The new items (recognitions applied).
 * @param {object} config The box config.
 * @param {?Map<string, number>} [splits] Two-story files to split, by path.
 * @returns {Array<object>} suggestChannels entries with `addTo`.
 */
export function knownAdditions(items, config, splits = null) {
  const sure = items.filter((item) => !item.memory || item.memory.confidence >= 0.85);
  return suggestChannels(sure, config, { minEpisodes: Infinity, splits }).filter((s) => s.addTo != null);
}

/**
 * Everything the clean-up step finds in a set of imported items (C12 step 4).
 * @param {Array<object>} items Library items (with `series` filled where known).
 * @returns {Array<object>} Findings, each `{ type, ids, reason, ... }`:
 *   'duplicate' (`keep`: the id to keep), 'parts' (a multi-part episode), 'double' (two episodes in one
 *   file, `episodes`), 'missing' (gaps in a season: `series`, `season`, `episodes`), 'extra' (a sample,
 *   trailer or featurette) and 'odd' (a name or length unlike its folder's).
 */
export function findCleanup(items) {
  const out = [];
  const info = items.map((item) => {
    const analysis = analyzeItem(item);
    const series = (item.series && item.series.name) || analysis.series || null;
    const season = item.series && item.series.season != null ? item.series.season : analysis.season ?? null;
    const episode = item.series && item.series.episode != null ? item.series.episode : analysis.episode ?? null;
    return { item, series, season, episode, name: fileName(item.ref) };
  });

  // Duplicates: the same episode twice, or the same file name and length in two places. The bigger file
  // (usually the better copy) is kept.
  const byKey = new Map();
  info.forEach((x) => {
    const keys = [];
    if (x.series && x.season != null && x.episode != null) keys.push(`ep:${x.series.toLowerCase()}:${x.season}:${x.episode}`);
    if (x.item.duration > 0) keys.push(`file:${x.name.toLowerCase()}:${Math.round(x.item.duration)}`);
    keys.forEach((key) => { if (!byKey.has(key)) byKey.set(key, []); byKey.get(key).push(x); });
  });
  const seenDup = new Set();
  byKey.forEach((list) => {
    const ids = [...new Set(list.map((x) => x.item.id))];
    if (ids.length < 2) return;
    const sig = ids.slice().sort().join('|');
    if (seenDup.has(sig)) return;
    seenDup.add(sig);
    const keep = list.slice().sort((a, b) => (Number(b.item.size) || 0) - (Number(a.item.size) || 0) || collator.compare(a.item.ref, b.item.ref))[0].item.id;
    out.push({ type: 'duplicate', ids, keep, reason: `${ids.length} copies of ${list[0].series ? `${list[0].series} ${list[0].season}x${list[0].episode}` : list[0].name}` });
  });

  // Episodes in parts ("Part 1", "Pt 2", "(1 of 2)"), grouped by their name without the part.
  const parts = new Map();
  info.forEach((x) => {
    const m = PART_NAME.exec(x.name);
    if (!m) return;
    const base = x.name.replace(PART_NAME, '').replace(/\.[a-z0-9]+$/i, '').replace(/[\s._-]+/g, ' ').trim().toLowerCase();
    const key = `${folderOf(x.item.ref)}|${base}`;
    if (!parts.has(key)) parts.set(key, []);
    parts.get(key).push({ id: x.item.id, part: Number(m[1] || m[2]) });
  });
  parts.forEach((list) => {
    if (list.length < 2) return;
    list.sort((a, b) => a.part - b.part);
    out.push({ type: 'parts', ids: list.map((p) => p.id), reason: `${list.length} parts of one episode` });
  });

  // Two episodes in one file (S01E01-E02).
  info.forEach((x) => {
    const m = DOUBLE_EPISODE.exec(x.name);
    if (m && Number(m[3]) > Number(m[2])) out.push({ type: 'double', ids: [x.item.id], episodes: [Number(m[2]), Number(m[3])], reason: `episodes ${m[2]} and ${m[3]} in one file` });
  });

  // Gaps in a season.
  const seasons = new Map();
  info.forEach((x) => {
    if (!x.series || x.season == null || x.episode == null || x.season >= 1900) return;
    const key = `${x.series}|${x.season}`;
    if (!seasons.has(key)) seasons.set(key, { series: x.series, season: x.season, have: new Set(), ids: [] });
    const s = seasons.get(key);
    s.have.add(x.episode);
    const dbl = DOUBLE_EPISODE.exec(x.name);
    if (dbl) for (let e = Number(dbl[2]); e <= Number(dbl[3]); e += 1) s.have.add(e);
    s.ids.push(x.item.id);
  });
  seasons.forEach((s) => {
    const max = Math.max(...s.have);
    const missing = [];
    for (let e = 1; e < max; e += 1) if (!s.have.has(e)) missing.push(e);
    if (missing.length && missing.length < max) {
      out.push({ type: 'missing', ids: [], series: s.series, season: s.season, episodes: missing, reason: `season ${s.season} is missing episode${missing.length === 1 ? '' : 's'} ${missing.join(', ')}` });
    }
  });

  // Extras, and files unlike the rest of their folder.
  const folders = new Map();
  info.forEach((x) => {
    if (EXTRA_NAME.test(x.name.replace(/[._]+/g, ' '))) { out.push({ type: 'extra', ids: [x.item.id], reason: 'named like an extra (sample, trailer, featurette)' }); return; }
    const key = folderOf(x.item.ref);
    if (!folders.has(key)) folders.set(key, []);
    folders.get(key).push(x);
  });
  folders.forEach((list) => {
    if (list.length < 5) return;
    const coded = list.filter((x) => EPISODE_CODE.test(x.name));
    // If most of a folder follows one pattern, the odd one out is flagged, not guessed.
    if (coded.length >= list.length * 0.8 && coded.length < list.length) {
      list.filter((x) => !EPISODE_CODE.test(x.name)).forEach((x) => out.push({ type: 'odd', ids: [x.item.id], reason: 'its name doesn’t follow the folder’s episode pattern' }));
    }
    const lengths = coded.map((x) => Number(x.item.duration) || 0).filter((d) => d > 0);
    const mid = median(lengths);
    if (lengths.length >= 5 && mid > 0) {
      coded.filter((x) => x.item.duration > 0 && (x.item.duration < mid * 0.4 || x.item.duration > mid * 2.5) && !DOUBLE_EPISODE.test(x.name))
        .forEach((x) => out.push({ type: 'odd', ids: [x.item.id], reason: `${Math.round(x.item.duration / 60)} min, where its folder’s episodes run about ${Math.round(mid / 60)}` }));
    }
  });
  return out;
}

/**
 * The ad category a name suggests, or null.
 * @param {string} ref The file's ref.
 * @returns {?string} A category from AD_CATEGORIES.
 */
export function adCategoryOf(ref) {
  const text = `${dirText(ref)} ${fileName(ref)}`.replace(/[._]+/g, ' ');
  const hit = AD_CATEGORIES.find(([, re]) => re.test(text));
  return hit ? hit[0] : null;
}

/**
 * The decade a path names (a year or "80s"), for an ad's era.
 * @param {string} ref The file's ref.
 * @returns {?string} Like '1980s', or null.
 */
export function decadeOf(ref) {
  const text = String(ref || '').replace(/[._]+/g, ' ');
  const year = /(?:^|[^\d])((?:19[2-9]|20[0-3])\d)(?:[^\d]|$)/.exec(text);
  if (year) return `${Math.floor(Number(year[1]) / 10) * 10}s`;
  const short = /\b([2-9]0)'?s\b/i.exec(text);
  return short ? `19${short[1]}s` : null;
}

/**
 * Ad pool entries for the imported commercials, bumpers, station IDs and promos (C12 step 7), with
 * their type, length, and a guessed category and decade. Files already in the pool are left out.
 * @param {Array<object>} items Library items with durations.
 * @param {Array<object>} existingPool The box's ad pool.
 * @param {Function} newId Makes a pool entry id.
 * @returns {Array<object>} New pool entries.
 */
export function adEntriesFromImport(items, existingPool, newId) {
  const known = new Set((existingPool || []).map((e) => e && e.file && e.file.path).filter(Boolean));
  const out = [];
  items.forEach((item) => {
    if (!(item.duration > 0) || known.has(item.ref)) return;
    const { kind } = importKind(item);
    let type = null;
    if (kind === 'commercial') type = 'commercial';
    else if (kind === 'stationId') type = 'channelId';
    else if (kind === 'promo') type = 'promo';
    else if (kind === 'bumper') type = BUMP_OUT_NAME.test(fileName(item.ref).replace(/[._]+/g, ' ')) ? 'adBreakOut' : 'adBreakIn';
    if (!type) return;
    known.add(item.ref);
    const entry = {
      id: newId(), type, channelAffinity: 'any', blockAffinity: null, weight: 1,
      file: { path: item.ref, source: 'local', duration: item.duration, ...(item.title ? { title: item.title } : {}) },
      text: null, contentTags: [], item: item.id,
    };
    const category = type === 'commercial' ? adCategoryOf(item.ref) : null;
    if (category) entry.category = category;
    const decade = decadeOf(item.ref);
    if (decade) entry.era = decade;
    out.push(entry);
  });
  return out;
}

/**
 * A playlist with each two-story file as two parts (C12.1): the file with an in and an out point each,
 * nothing re-encoded, in order, so the two stories that came in one half hour stay together.
 * @param {Array<object>} files Playlist entries.
 * @param {?Map<string, number>} splits Where each file's second story starts, by path.
 * @returns {Array<object>} The playlist.
 */
export function splitStories(files, splits) {
  if (!splits || !splits.size) return files;
  return files.flatMap((file) => {
    const at = splits.get(file.path);
    if (!(at > 60) || !(file.duration - at > 60)) return [file];
    const name = file.title || null;
    return [
      { ...segmentEntry(file, 0, at), ...(name ? { title: `${name} (1 of 2)` } : {}) },
      { ...segmentEntry(file, at, file.duration), ...(name ? { title: `${name} (2 of 2)` } : {}) },
    ];
  });
}

/**
 * Channels to suggest from what was imported (C12 step 8; until the grid and presets of phases 5 and 10
 * exist, these are today's loop channels): one per series with enough episodes, then a movie channel, a
 * music video channel and a shorts channel when there are enough of each. A series that already has a
 * channel is offered as an addition to it instead.
 * @param {Array<object>} items The imported library items (kinds and series filled where known).
 * @param {object} config The box config (to find a series' existing channel).
 * @param {object} [opts] Options.
 * @param {number} [opts.minEpisodes=13] Episodes a series needs for its own channel.
 * @param {Set<string>} [opts.skip] Item ids left out in clean-up.
 * @param {?Map<string, number>} [opts.splits] Two-story files to split (splitStories), by path.
 * @returns {Array<object>} `{ key, name, kind, files, addTo? }`: `addTo` is an existing channel's
 *   number, and `files` then only what it doesn't have yet.
 */
export function suggestChannels(items, config, { minEpisodes = 13, skip = new Set(), splits = null } = {}) {
  const usable = items.filter((item) => !skip.has(item.id) && item.duration > 0);
  const kinds = new Map(usable.map((item) => [item.id, importKind(item).kind]));
  const seriesOf = (item) => (item.series && item.series.name) || analyzeItem(item).series || null;
  const out = [];
  const bySeries = new Map();
  usable.forEach((item) => {
    const kind = kinds.get(item.id);
    if (kind !== 'episode' && kind !== 'short') return;
    const name = seriesOf(item);
    if (!name) return;
    if (!bySeries.has(name)) bySeries.set(name, []);
    bySeries.get(name).push(item);
  });
  const channels = (config && config.channels) || [];
  const placed = new Set();
  [...bySeries.entries()].sort((a, b) => b[1].length - a[1].length || collator.compare(a[0], b[0])).forEach(([name, list]) => {
    // A channel already airing this series (files from these folders, episodes of it by name, or a
    // channel named after it) gets the new ones.
    const folders = new Set(list.map((item) => folderOf(item.ref)));
    const lower = name.toLowerCase();
    const home = channels.find((ch) => (ch.files || []).some((f) => folders.has(folderOf(f.path))
      || (f.series && String(f.series.name || '').toLowerCase() === lower)))
      // A channel named after the series (as an import names it), when its files carry no series name.
      || channels.find((ch) => String(ch.name || '').trim().toLowerCase() === lower && (ch.files || []).length);
    if (home) {
      const have = new Set((home.files || []).map((f) => f.path));
      const fresh = list.filter((item) => !have.has(item.ref));
      list.forEach((item) => placed.add(item.id));
      if (fresh.length) out.push({ key: `add:${home.number}:${name}`, name, kind: 'series', addTo: home.number, files: splitStories(materializeItems(fresh, { order: 'series' }).files, splits) });
      return;
    }
    if (list.length < minEpisodes) return;
    list.forEach((item) => placed.add(item.id));
    out.push({ key: `series:${name}`, name, kind: 'series', files: splitStories(materializeItems(list, { order: 'series' }).files, splits) });
  });
  const rest = (kind) => usable.filter((item) => kinds.get(item.id) === kind && !placed.has(item.id));
  const movies = rest('movie');
  if (movies.length >= 3) out.push({ key: 'movies', name: 'Movies', kind: 'movie', files: materializeItems(movies, { order: 'natural' }).files });
  const music = rest('music');
  if (music.length >= 10) out.push({ key: 'music', name: 'Music Videos', kind: 'music', files: materializeItems(music, { order: 'shuffle', seed: 'import-music' }).files });
  const shorts = rest('short');
  if (shorts.length >= 10) out.push({ key: 'shorts', name: 'Shorts', kind: 'short', files: materializeItems(shorts, { order: 'natural' }).files });
  return out;
}

/**
 * The config commands applying an import makes (C12 step 9), in order: new channels, files added to
 * existing ones, and the new ad pool entries. Dispatched with one coalesce key, they are one undo step.
 * @param {object} plan What was ticked: `channels` (suggestChannels entries) and `ads` (pool entries).
 * @param {object} opts Options.
 * @param {Function} opts.makeChannel Returns a fresh channel object with a free number.
 * @param {object} opts.config The box config (existing channels' files).
 * @param {number} opts.atMs The anchor for new channels, and the schedule time a grown channel keeps
 *   what it airs at.
 * @param {?number} [opts.addedAt] Stamped on episodes added to an existing channel, so each reads NEW
 *   EPISODE on its first airing (core/schedule.js episodeStatusAt); null leaves them unmarked.
 * @returns {Array<object>} Commands for `dispatch`.
 */
export function importCommands(plan, { makeChannel, config, atMs, addedAt = null }) {
  const commands = [];
  (plan.channels || []).forEach((suggestion) => {
    if (suggestion.addTo != null) {
      const ch = (config.channels || []).find((c) => c.number === suggestion.addTo);
      if (!ch) return;
      const have = new Set((ch.files || []).map((f) => f.path));
      const fresh = suggestion.files.filter((f) => !have.has(f.path)).map((f) => (addedAt != null ? { ...f, addedAt } : f));
      if (!fresh.length) return;
      // Appended at the end of its loop, with the anchor moved so what is on now stays on
      // (library/reanchor.js): the new episodes appear from the next loop. dispatch copies what it stores.
      const nextFiles = [...(ch.files || []), ...fresh];
      const fields = { files: nextFiles };
      if (ch.anchor != null && (ch.files || []).length) {
        const moved = reanchorForPlaylistChange({ files: airFilesFor(ch, ch.files), nextFiles: airFilesFor(ch, nextFiles), anchor: ch.anchor, atMs });
        if (moved.ok) fields.anchor = moved.anchor;
      }
      commands.push({ type: 'channel.setFields', channel: ch.number, fields });
      return;
    }
    const channel = makeChannel();
    channel.name = suggestion.name;
    channel.files = suggestion.files.map((f) => ({ ...f }));
    channel.anchor = atMs;
    if (suggestion.kind === 'music' || suggestion.kind === 'movie') channel.adsEnabled = suggestion.kind === 'movie';
    // A tape aired as recorded keeps its own ads, and program only has none: the channel adds none.
    if (suggestion.kind === 'recording' || suggestion.kind === 'recording-program') channel.adsEnabled = false;
    // With fresh ads: its breaks are planned at the tape's own lengths (interstitials.js planRecordedBreak).
    if (suggestion.kind === 'recording-fresh') channel.pauseForBreaks = 'on';
    // Stories paired at random (import-story-pairing): the channel plays its parts shuffled.
    if (suggestion.playOrder) channel.playOrder = suggestion.playOrder;
    commands.push({ type: 'channel.insert', channel });
  });
  // A promo for a show airs on the channel that carries it: one already in the box, or one this import makes.
  const byName = new Map();
  const nameKey = (n) => String(n || '').trim().toLowerCase();
  (config.channels || []).forEach((ch) => { if (ch.name && !byName.has(nameKey(ch.name))) byName.set(nameKey(ch.name), ch.number); });
  commands.forEach((c) => { if (c.type === 'channel.insert' && !byName.has(nameKey(c.channel.name))) byName.set(nameKey(c.channel.name), c.channel.number); });
  (plan.ads || []).forEach((entry) => {
    const home = entry.promotes && entry.channelAffinity === 'any' ? byName.get(nameKey(entry.promotes)) : undefined;
    commands.push({ type: 'item.insert', collection: 'pool', item: home != null ? { ...entry, channelAffinity: home } : entry });
  });
  return commands;
}

export const __test = { fileName, folderOf, median };

// ---------- Recordings (docs/design/20 C13) ----------

// The name of a file that is a recording, not a show (main/library/recordings.js keeps the same words).
const RECORDING_NAME = /\b(tape|vhs|betamax|recording|recorded|broadcast|aired|off[ ._-]?air|as[ ._-]?aired|with[ ._-]?commercials|w[ ._-]?commercials)\b/i;

/**
 * Whether an imported file may be a recording with ads in it: named like one (five minutes or more), or
 * half an hour or more and not named like an episode.
 * @param {object} item A library item.
 * @returns {'named'|'maybe'|null} 'named' when its name says so, 'maybe' when it is only long, else null.
 */
export function recordingCandidate(item) {
  const name = fileName(item.ref).replace(/[._]+/g, ' ');
  if (item.duration >= 5 * 60 && RECORDING_NAME.test(`${dirText(item.ref)} ${name}`)) return 'named';
  if (!(item.duration >= 30 * 60)) return null;
  // Named like an episode, or like a film ("Title (1994)"): not a recording unless its name says so.
  return EPISODE_CODE.test(name) || /\((19|20)\d\d\)/.test(name) ? null : 'maybe';
}

/**
 * What applying a recording's pieces makes (C13.1 step 5): its episodes as parts of the recording on
 * their show's channel (a new one, or the show's own), its commercials and bumpers as parts in the ad
 * pool, the ads to remember (ad memory), and better copies of known ads to swap in. Known ads (seen on
 * another tape) aren't added again.
 * @param {object} item The recording's library item.
 * @param {Array<object>} pieces Its pieces (the host's findPieces), each with `use`: 'program',
 *   'commercial', 'bumper' or 'skip' (defaults to its kind).
 * @param {object} config The box config (a show's existing channel; the pool's entries for better copies).
 * @param {Function} newId Makes a pool entry id.
 * @param {object} [opts] Options.
 * @param {?string} [opts.station] The station the tape is from: its bumpers and IDs are remembered under it.
 * @param {boolean} [opts.stationMemory=true] Whether bumpers and IDs are remembered at all (station memory).
 * @param {string} [opts.betterCopy='use'] A sharper copy of a known ad: 'use' swaps it in, 'ask' only where
 *   its piece's tick (`useBetter`) wasn't cleared, 'keep' never.
 * @returns {{channels: Array<object>, ads: Array<object>, learn: Array<object>, better: Array<object>}} The
 *   plan; each `learn` row names the pool entry it is (`adId`; null for a bumper seen before, remembered
 *   again for its copy and picture).
 */
export function recordingSuggestions(item, pieces, config, newId, { station = null, stationMemory = true, betterCopy = 'use' } = {}) {
  const file = { path: item.ref, duration: item.duration, source: 'local', item: item.id };
  const fallbackName = (item.series && item.series.name) || analyzeItem(item).series || fileName(item.ref).replace(/\.[a-z0-9]+$/i, '').replace(/[._]+/g, ' ').trim();
  const out = { channels: [], ads: [], learn: [], better: [] };
  const byShow = new Map();
  const episodes = new Map();
  pieces.forEach((p) => {
    const use = p.use || p.kind;
    if (use !== 'program') return;
    const key = p.episode ?? 0;
    if (!episodes.has(key)) episodes.set(key, []);
    episodes.get(key).push(p);
  });
  episodes.forEach((acts) => {
    const show = acts.find((a) => a.show) && acts.find((a) => a.show).show;
    const name = show ? show.name : fallbackName;
    const label = show && show.episode != null ? `${name} ${show.season}x${show.episode}${show.title ? ` ${show.title}` : ''}` : name;
    if (!byShow.has(name)) byShow.set(name, []);
    acts.forEach((a, i) => byShow.get(name).push({
      ...segmentEntry(file, a.startS, a.endS),
      title: acts.length > 1 ? `${label} (part ${i + 1} of ${acts.length})` : label,
    }));
  });
  const channels = (config && config.channels) || [];
  byShow.forEach((files, name) => {
    const lower = name.toLowerCase();
    const home = channels.find((ch) => String(ch.name || '').trim().toLowerCase() === lower);
    out.channels.push(home ? { key: `rec-add:${home.number}:${name}`, name, kind: 'series', addTo: home.number, files } : { key: `rec:${name}`, name, kind: 'series', files });
  });
  const pool = (config && config.interstitials && config.interstitials.pool) || [];
  pieces.forEach((p) => {
    const use = p.use || p.kind;
    if (use !== 'commercial' && use !== 'bumper') return;
    if (p.ad && p.ad.how === 'same') {
      if (p.ad.better && betterCopy !== 'keep' && !(betterCopy === 'ask' && p.useBetter === false)) {
        const old = pool.find((e) => e && e.memoryId === p.ad.id);
        if (old) out.better.push({ id: old.id, file: { ...old.file, path: item.ref, inS: p.startS, outS: p.endS, duration: p.lengthS } });
      }
      // A bumper seen before is remembered again (no new pool entry): ad memory gains this copy, and the
      // bumper its picture if it had none, so later tapes can know the station by sight.
      if (use === 'bumper' && stationMemory) out.learn.push({ ref: item.ref, startS: p.startS, endS: p.endS, kind: 'bumper', station: station || p.ad.station || null, adId: null });
      return;
    }
    const type = use === 'bumper' ? 'adBreakIn' : 'commercial';
    out.ads.push({
      id: newId(), type, channelAffinity: 'any', blockAffinity: null, weight: 1,
      file: { path: item.ref, source: 'local', duration: p.lengthS, inS: p.startS, outS: p.endS },
      text: null, contentTags: [], item: item.id, fromRecording: true,
    });
    const ad = out.ads[out.ads.length - 1];
    // A promo for a show (C13.3): it airs where that show does (importCommands ties it to the channel).
    const promotes = use === 'commercial' ? promotedShowOf(p, channels) : null;
    if (promotes) ad.promotes = promotes;
    // Commercials go to ad memory; bumpers and IDs too, under the tape's station (station memory). A bumper
    // known only by its picture is the station's own: it keeps that station unless one was typed.
    if (use === 'bumper' && !stationMemory) return;
    const own = station || (p.ad && p.ad.how === 'picture' ? p.ad.station : null);
    const row = { ref: item.ref, startS: p.startS, endS: p.endS, kind: use, station: stationMemory ? own || null : null, adId: ad.id };
    if (promotes) row.promotes = promotes;
    if (p.ad && p.ad.how === 'picture') row.pictureOf = p.ad.id;
    out.learn.push(row);
    if (own && stationMemory) ad.station = own;
  });
  return out;
}

/**
 * The show a recording's piece promotes (C13.3), if any: the one show memory heard in it (`promoFor`), else,
 * for a piece marked a promo in the marks editor, the channel whose name its name contains.
 * @param {object} piece The piece (`promoFor`, `type`, `name`).
 * @param {Array<object>} channels The box's channels.
 * @returns {?string} The show's name, or null.
 */
export function promotedShowOf(piece, channels) {
  if (piece.promoFor && piece.promoFor.name) return piece.promoFor.name;
  if (piece.type !== 'promo' || !piece.name) return null;
  const text = String(piece.name).toLowerCase();
  const hit = (channels || []).map((ch) => String(ch.name || '').trim()).filter((n) => n.length >= 3 && text.includes(n.toLowerCase()))
    .sort((a, b) => b.length - a.length)[0];
  return hit || null;
}

// How a whole tape can air on a Recordings channel (C13.5), and that channel's name for each.
export const TAPE_AIRING = [
  ['recorded', 'As recorded', 'Recordings'],
  ['fresh', 'With fresh ads', 'Recordings, fresh ads'],
  ['program', 'Program only', 'Recordings, program only'],
];

/**
 * A whole tape as a channel suggestion (C13.5): as recorded (the file itself, original ads and all),
 * with fresh ads (its acts as parts of the file, each followed by a break the length of the tape's own,
 * refilled from the pool by the break plan), or program only (its acts with nothing between).
 * @param {object} item The recording's library item.
 * @param {Array<object>} pieces Its pieces, each with `use`.
 * @param {string} mode 'recorded', 'fresh' or 'program'.
 * @returns {?object} The suggestion `{ key, name, kind, files }`, or null for an unknown mode.
 */
export function tapeChannel(item, pieces, mode) {
  const row = TAPE_AIRING.find(([id]) => id === mode);
  if (!row) return null;
  const file = { path: item.ref, duration: item.duration, source: 'local', item: item.id };
  if (mode === 'recorded') return { key: `rec-whole:${mode}`, name: row[2], kind: 'recording', files: [file] };
  const acts = pieces.filter((p) => (p.use || p.kind) === 'program');
  const base = fileName(item.ref).replace(/\.[a-z0-9]+$/i, '');
  const files = acts.map((a, i) => {
    const entry = { ...segmentEntry(file, a.startS, a.endS), title: `${base} (part ${i + 1} of ${acts.length})` };
    // The tape's own break after this act: everything up to the next act (its ads, bumpers and gaps), or
    // after the last act the ads that close the tape. Always set, so the ordinary cadence never adds more.
    if (mode === 'fresh') {
      const tail = pieces.filter((p) => (p.use || p.kind) !== 'program' && (p.use || p.kind) !== 'skip' && p.startS >= a.endS);
      const until = acts[i + 1] ? acts[i + 1].startS : (tail.length ? tail[tail.length - 1].endS : a.endS);
      entry.recordedBreakS = Math.max(0, Math.round((until - a.endS) * 10) / 10);
    }
    return entry;
  });
  return { key: `rec-whole:${mode}`, name: row[2], kind: mode === 'fresh' ? 'recording-fresh' : 'recording-program', files };
}

// Characters a file name can't hold on Windows.
const UNSAFE_NAME = /[/\\:*?"<>|]+/g;

/**
 * A recording's pieces as Splicer clips (C13: export them as files): each piece kept, in the folder its
 * use files it under, named after the tape and what it is.
 * @param {object} item The recording's library item.
 * @param {Array<object>} pieces Its pieces, each with `use`.
 * @returns {Array<{start: number, end: number, category: string, name: string}>} The clips; left-out pieces aren't in it.
 */
export function piecesAsClips(item, pieces) {
  const base = fileName(item.ref).replace(/\.[a-z0-9]+$/i, '').replace(UNSAFE_NAME, ' ').trim() || 'recording';
  const CATEGORY = { program: 'episodes', commercial: 'commercials', bumper: 'bumpers' };
  const counts = {};
  return pieces.filter((p) => CATEGORY[p.use || p.kind]).map((p) => {
    const use = p.use || p.kind;
    counts[use] = (counts[use] || 0) + 1;
    let what = `${use} ${counts[use]}`;
    if (use === 'program' && p.show) what = `${p.show.name}${p.show.episode != null ? ` ${p.show.season}x${p.show.episode}` : ''}${p.act ? ` act ${p.act}` : ''}`;
    return { start: p.startS, end: p.endS, category: CATEGORY[use], name: `${base} - ${what}`.replace(UNSAFE_NAME, ' ').slice(0, 180) };
  });
}

/**
 * A recording's pieces after the marks editor (C13.4): the edited ranges and uses, keeping what was
 * recognised. A piece with the same range as before keeps its show, ad and act; a program piece the
 * edit made (a split, a merge) takes the episode and show of the program it overlaps most.
 * @param {Array<object>} original The pieces before the edit (findPieces, with `use`).
 * @param {Array<object>} edited splice-plan.js piecesFromModel's pieces.
 * @returns {Array<object>} The pieces, in time order, each with `use`.
 */
export function piecesAfterEdit(original, edited) {
  const same = (a, b) => Math.abs(a.startS - b.startS) <= 0.25 && Math.abs(a.endS - b.endS) <= 0.25;
  const overlap = (a, b) => Math.max(0, Math.min(a.endS, b.endS) - Math.max(a.startS, b.startS));
  return edited.map((e) => {
    const base = { startS: e.startS, endS: e.endS, lengthS: e.lengthS, kind: e.kind, use: e.use, ...(e.type ? { type: e.type } : {}), ...(e.name ? { name: e.name } : {}) };
    const was = original.find((o) => same(o, e));
    if (was) {
      const keep = { ...was, ...base, kind: was.kind };
      // A piece that is no longer what it was recognised as drops that recognition.
      if (e.use !== 'program') { delete keep.show; delete keep.episode; delete keep.act; }
      if (e.use !== 'commercial' && e.use !== 'bumper') delete keep.ad;
      return keep;
    }
    if (e.use !== 'program') return base;
    const host = original.filter((o) => (o.use || o.kind) === 'program').map((o) => [o, overlap(o, e)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0];
    return host ? { ...base, ...(host[0].episode != null ? { episode: host[0].episode } : {}), ...(host[0].show ? { show: host[0].show } : {}) } : base;
  }).map((p, i, list) => {
    // Acts are numbered again within each episode, in order.
    if (p.use !== 'program') return p;
    const act = list.slice(0, i + 1).filter((q) => q.use === 'program' && (q.episode ?? 0) === (p.episode ?? 0)).length;
    return { ...p, act };
  });
}
