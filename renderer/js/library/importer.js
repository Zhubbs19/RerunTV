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
 * Channels to suggest from what was imported (C12 step 8; until the grid and presets of phases 5 and 10
 * exist, these are today's loop channels): one per series with enough episodes, then a movie channel, a
 * music video channel and a shorts channel when there are enough of each. A series that already has a
 * channel is offered as an addition to it instead.
 * @param {Array<object>} items The imported library items (kinds and series filled where known).
 * @param {object} config The box config (to find a series' existing channel).
 * @param {object} [opts] Options.
 * @param {number} [opts.minEpisodes=13] Episodes a series needs for its own channel.
 * @param {Set<string>} [opts.skip] Item ids left out in clean-up.
 * @returns {Array<object>} `{ key, name, kind, files, addTo? }`: `addTo` is an existing channel's
 *   number, and `files` then only what it doesn't have yet.
 */
export function suggestChannels(items, config, { minEpisodes = 13, skip = new Set() } = {}) {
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
      if (fresh.length) out.push({ key: `add:${home.number}:${name}`, name, kind: 'series', addTo: home.number, files: materializeItems(fresh, { order: 'series' }).files });
      return;
    }
    if (list.length < minEpisodes) return;
    list.forEach((item) => placed.add(item.id));
    out.push({ key: `series:${name}`, name, kind: 'series', files: materializeItems(list, { order: 'series' }).files });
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
 * @param {number} opts.atMs The anchor for new channels.
 * @returns {Array<object>} Commands for `dispatch`.
 */
export function importCommands(plan, { makeChannel, config, atMs }) {
  const commands = [];
  (plan.channels || []).forEach((suggestion) => {
    if (suggestion.addTo != null) {
      const ch = (config.channels || []).find((c) => c.number === suggestion.addTo);
      if (!ch) return;
      const have = new Set((ch.files || []).map((f) => f.path));
      const fresh = suggestion.files.filter((f) => !have.has(f.path));
      // Appended at the end of its loop; dispatch copies what it stores.
      if (fresh.length) commands.push({ type: 'channel.setFields', channel: ch.number, fields: { files: [...(ch.files || []), ...fresh] } });
      return;
    }
    const channel = makeChannel();
    channel.name = suggestion.name;
    channel.files = suggestion.files.map((f) => ({ ...f }));
    channel.anchor = atMs;
    if (suggestion.kind === 'music' || suggestion.kind === 'movie') channel.adsEnabled = suggestion.kind === 'movie';
    commands.push({ type: 'channel.insert', channel });
  });
  (plan.ads || []).forEach((entry) => commands.push({ type: 'item.insert', collection: 'pool', item: entry }));
  return commands;
}

export const __test = { fileName, folderOf, median };
