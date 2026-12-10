// Finding the fades to black in shows (main/media/breakdetect.js, through the
// host-only libraryCall 'detectBreakMarks') and saving them on every playlist
// entry for the file as `breakMarks: [{ at, strength }]`. An empty list means
// "looked, found none", so a file is never decoded twice. What the marks do
// to the schedule is interstitials.js midSlots (and fit.js's spread breaks on
// a fitted channel), behind PROGRAMMING › AD BREAKS › "Line up mid-show
// breaks with fades".
//
// The same read finds where the end credits start, saved as `creditsFound:
// { at, leadS, density }` (null = looked, found none). The end-credits
// speedup and Fit to time slots start there instead of at a lead time
// (core/util.js foundCreditsLead), behind "Speed up credits from where they
// start".
import { resolveActiveCommercials } from '../core/schedule.js';
import { creditsSettingsFor, fitConfigFor } from '../core/fit.js';
import { localPathOf } from './local-metadata.js';
import { shareFileFields } from './file-copies.js';
import { MARK_KINDS, MARK_SOURCES, findTag, isLiveMark, marksToCheck, mergeMarks, sourceRank } from '../core/content-marks.js';
import { addMark, modelFromPieces } from './splice-plan.js';

/** Whether a channel's current cadence puts breaks inside shows, not only between them. */
export function hasMidShowBreaks(ch, atMs) {
  try {
    // A fitted channel's breaks are its slot plan's; 'spread' puts some inside each program.
    const fit = fitConfigFor(ch);
    if (fit) return fit.breakPlacement === 'spread';
    const cc = resolveActiveCommercials(ch, atMs).commercials;
    if (!cc || cc.enabled === false || ch.adsEnabled === false) return false;
    return cc.timing === 'everyNMinutes' || cc.timing === 'breakpoints' || (cc.timing === 'flow' && !!cc.hasMid);
  } catch (e) {
    return false;
  }
}

/** Whether a channel speeds up end credits (its END CREDITS panel, or its fit to time slots), or one of its blocks does. */
export function speedsUpCredits(ch) {
  if (!ch) return false;
  return [null, ...(ch.blocks || [])].some((block) => {
    const credits = creditsSettingsFor(ch, block);
    if (credits && credits.enabled) return true;
    const fit = fitConfigFor(ch, block);
    return !!(fit && fit.creditsApplies !== 'never');
  });
}

// Chapter names that mean a part of an episode, not an act (docs/design/20 C11).
const RECAP_CHAPTER = /^(recap|previously)\b/i;
const INTRO_CHAPTER = /^(intro|opening|opening credits|title sequence|theme|titles|main titles)\b/i;
const CREDITS_CHAPTER = /^(credits|end credits|closing credits|closing|outro|end titles|ending)\b/i;

/**
 * What a file's named chapters say: its recap, its intro, its end credits, and the boundaries between
 * the rest (act-break candidates).
 * @param {Array<object>} chapters `{ start, end, title }` from the file.
 * @param {number} duration The file's length, in seconds.
 * @returns {{introEnd: ?number, creditsStart: ?number, boundaries: Array<number>, recap: ?object,
 *   intro: ?object, credits: ?object}} Seconds into the file; `recap`, `intro` and `credits` are the
 *   chapters themselves.
 */
export function chapterRoles(chapters, duration) {
  const list = Array.isArray(chapters) ? chapters.filter((c) => c && c.end > c.start) : [];
  const named = (re) => (c) => re.test(String(c.title || '').trim());
  const recap = list.find((c) => named(RECAP_CHAPTER)(c) && c.start < 300);
  const intro = list.find((c) => named(INTRO_CHAPTER)(c) && c.start < 300);
  const credits = [...list].reverse().find((c) => named(CREDITS_CHAPTER)(c) && (!duration || c.start > duration / 2));
  const openEnd = Math.max(intro ? intro.end : -Infinity, recap ? recap.end : -Infinity);
  const boundaries = list.map((c) => c.start)
    .filter((t) => t > 30 && (!duration || t < duration - 30) && t > openEnd + 1 && (!credits || t < credits.start - 1));
  return {
    introEnd: intro ? intro.end : null, creditsStart: credits ? credits.start : null, boundaries,
    recap: recap || null, intro: intro || null, credits: credits || null,
  };
}

/**
 * A mark as it is saved (core/content-marks.js), rounded to a tenth of a second.
 * @param {number} startS Start in seconds.
 * @param {number} endS End in seconds.
 * @param {string} source Where it came from.
 * @param {number} confidence 0..1.
 * @returns {object} The mark.
 */
function mark(startS, endS, source, confidence) {
  const round = (x) => Math.round(Number(x) * 10) / 10;
  return { startS: round(startS), endS: round(endS), source, confidence: Math.round(confidence * 100) / 100 };
}

/**
 * The credits start a file's marks give, as `creditsFound` (`{ at, leadS, density, source }`): the
 * strongest source wins, and a black-frame guess only when nothing better was found.
 * @param {object} marks The file's merged `contentMarks`.
 * @param {?object} black The black-frame pass's credits, or null.
 * @param {number} duration The file's length.
 * @returns {?object} The credits start, or null.
 */
function creditsFoundFrom(marks, black, duration) {
  const c = marks && marks.credits;
  if (c && !c.rejected && Number(c.startS) > 0 && duration > c.startS && sourceRank(c) > MARK_SOURCES.black) {
    return { at: c.startS, leadS: Math.round(duration - c.startS), density: c.confidence, source: c.source };
  }
  if (c && c.rejected) return null;
  if (black) return black;
  if (c && Number(c.startS) > 0 && duration > c.startS) return { at: c.startS, leadS: Math.round(duration - c.startS), density: c.confidence, source: c.source };
  return null;
}

/**
 * The marks a file's analysis gives, laid over the ones it has (a hand mark always stays), with the
 * tag found from them.
 * @param {?object} saved The file's `contentMarks`.
 * @param {object} found Newly found marks by kind.
 * @param {object} info `{ creditsStartS, creditsConfidence, actBreaks, breakMarks }` for the tag.
 * @returns {object} The merged marks.
 */
export function withFoundMarks(saved, found, info) {
  const merged = mergeMarks(saved, found);
  const credits = merged.credits && !merged.credits.rejected ? merged.credits : null;
  const tag = findTag({
    creditsStartS: credits ? credits.startS : info.creditsStartS,
    creditsConfidence: credits ? credits.confidence : (info.creditsConfidence == null ? 0.5 : info.creditsConfidence),
    actBreaks: info.actBreaks,
    breakMarks: info.breakMarks,
  });
  return mergeMarks(merged, tag ? { tag } : {});
}

/**
 * The fields one analysis result saves on a file: its fades with the chapter boundaries added as strong
 * marks (a chapter boundary within 15 s of a fade replaces it: the chapter was authored there), where
 * the program really ends, its chapters, its marks (`contentMarks`: recap, intro and credits from named
 * chapters, a credits roll from the text pass, the tag) and its credits start, from the strongest mark.
 * @param {object} result The host's result (`marks`, `credits`, `contentEnd`, `chapters`, `duration`,
 *   `textCredits`).
 * @param {?object} [file] The entry the result is for: its saved marks, act breaks and credits.
 * @returns {object} `{ breakMarks, creditsFound, contentEndS, chapters, contentMarks }`.
 */
export function analysisFields(result, file = null) {
  const chapters = Array.isArray(result.chapters) ? result.chapters : [];
  const roles = chapterRoles(chapters, result.duration);
  const marks = Array.isArray(result.marks) ? result.marks.slice() : [];
  roles.boundaries.forEach((at) => {
    const near = marks.findIndex((m) => Math.abs(m.at - at) <= 15);
    if (near >= 0) marks.splice(near, 1, { at, strength: Math.max(1, Number(marks[near].strength) || 0), chapter: true });
    else marks.push({ at, strength: 1, chapter: true });
  });
  marks.sort((a, b) => a.at - b.at);
  const found = {};
  if (roles.recap) found.recap = mark(roles.recap.start, roles.recap.end, 'chapters', 0.95);
  if (roles.intro) found.intro = mark(roles.intro.start, roles.intro.end, 'chapters', 0.95);
  if (roles.credits) found.credits = mark(roles.credits.start, roles.credits.end, 'chapters', 0.95);
  const roll = result.textCredits;
  if (!found.credits && roll && roll.startS > 0) found.credits = mark(roll.startS, roll.endS, 'text', roll.confidence);
  const black = result.credits ? { ...result.credits, source: 'black' } : null;
  const contentMarks = withFoundMarks(file && file.contentMarks, found, {
    creditsStartS: black ? black.at : null, creditsConfidence: black ? Math.min(0.7, Number(black.density) || 0.5) : null,
    actBreaks: file && file.actBreaks, breakMarks: marks,
  });
  const creditsFound = creditsFoundFrom(contentMarks, black, result.duration);
  const out = { breakMarks: marks, creditsFound, contentEndS: result.contentEnd == null ? null : result.contentEnd, chapters };
  if (Object.keys(contentMarks).length || (file && file.contentMarks)) out.contentMarks = contentMarks;
  return out;
}

/**
 * Which series a file belongs to, for matching episodes: its series and season when it has them,
 * else its folder.
 * @param {object} file A playlist entry.
 * @returns {?string} The key, or null for a file not on this computer.
 */
export function seriesKeyOf(file) {
  const p = localPathOf(file && file.path);
  if (!p) return null;
  const s = file.series;
  if (s && s.name) return `series:${String(s.name).toLowerCase()}:${s.season ?? ''}`;
  return `folder:${p.replace(/[\\/][^\\/]*$/, '').toLowerCase()}`;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * The episodes of each series the given files belong to, from every channel (one entry per path), in
 * episode order: season and number when known, else by file name.
 * @param {object} config The box config.
 * @param {Array<object>} files The files to match.
 * @returns {Array<Array<object>>} Groups of two or more entries.
 */
export function seriesGroups(config, files) {
  const wanted = new Set(files.map(seriesKeyOf).filter(Boolean));
  const groups = new Map();
  const seen = new Set();
  (config.channels || []).forEach((ch) => {
    [ch.files || [], ...(ch.blocks || []).map((b) => b.files || [])].forEach((list) => list.forEach((file) => {
      const key = seriesKeyOf(file);
      if (!key || !wanted.has(key) || seen.has(file.path) || file.outS != null) return;
      seen.add(file.path);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(file);
    }));
  });
  // A file the config doesn't hold yet (a selection from elsewhere) still counts.
  files.forEach((file) => {
    const key = seriesKeyOf(file);
    if (!key || seen.has(file.path)) return;
    seen.add(file.path);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  });
  const order = (a, b) => ((a.series && a.series.season) ?? 0) - ((b.series && b.series.season) ?? 0)
    || ((a.series && a.series.episode) ?? 0) - ((b.series && b.series.episode) ?? 0)
    || collator.compare(a.path, b.path);
  return [...groups.values()].filter((g) => g.length >= 2).map((g) => g.sort(order));
}

/**
 * Finds intros, recaps, credits and trailing cards by comparing the episodes of each series the files
 * belong to (main/media/fingerprint.js through the host-only libraryCalls 'fingerprintFile' and
 * 'matchSeries'), and saves them on every copy of each episode. Each episode is decoded once (cached).
 * @param {object} config The box config; results are written into its file entries.
 * @param {Array<object>} files The files whose series to match.
 * @param {object} [opts] Options.
 * @param {?Function} [opts.onProgress] Called with `(index, total, file)` before each fingerprint.
 * @param {Function} [opts.shouldStop] Returns true to stop before the next file.
 * @param {Function} [opts.save] Records the config change; called after each series.
 * @returns {Promise<object>} `{ series, episodes, withIntro, withCredits, unavailable }`.
 */
export async function matchSeriesMarks(config, files, { onProgress = null, shouldStop = () => false, save = () => {} } = {}) {
  const groups = seriesGroups(config, files);
  const total = groups.reduce((n, g) => n + g.length, 0);
  const out = { series: 0, episodes: 0, withIntro: 0, withCredits: 0, unavailable: false };
  let index = 0;
  for (const group of groups) {
    for (const file of group) {
      if (shouldStop()) return out;
      if (onProgress) onProgress(index, total, file);
      index += 1;
      // eslint-disable-next-line no-await-in-loop -- one decode at a time, on purpose
      const response = await window.api.libraryCall('fingerprintFile', { ref: localPathOf(file.path) });
      if (response && response.ok && response.result.available === false) return { ...out, unavailable: true };
    }
    // eslint-disable-next-line no-await-in-loop -- one series at a time
    const response = await window.api.libraryCall('matchSeries', {
      entries: group.map((f) => ({ ref: localPathOf(f.path), contentEndS: f.contentEndS })),
    });
    if (!response || !response.ok) continue;
    out.series += 1;
    group.forEach((file) => {
      const hit = response.result.results[localPathOf(file.path)];
      if (!hit || !hit.partners) return;
      const fields = seriesFields(file, hit.marks);
      shareFileFields(config, file, fields);
      out.episodes += 1;
      if (fields.contentMarks.intro && !fields.contentMarks.intro.rejected) out.withIntro += 1;
      if (fields.contentMarks.credits && !fields.contentMarks.credits.rejected) out.withCredits += 1;
    });
    save();
  }
  return out;
}

// How far a recap's end may move to the cut it ends in (a fade, a silence, a chapter boundary).
const RECAP_SNAP_S = 5;

/**
 * A recap ends in a cut: its end moves to the nearest fade or chapter boundary within RECAP_SNAP_S. One
 * with no cut near its end is less likely to be a recap, so it is marked for a look in REVIEW.
 * @param {object} recap The recap mark from matching.
 * @param {?Array<object>} breakMarks The file's fades and chapter boundaries (`{ at, strength }`).
 * @returns {object} The recap, moved or marked uncertain.
 */
export function snapRecapEnd(recap, breakMarks) {
  const near = (Array.isArray(breakMarks) ? breakMarks : [])
    .map((m) => Number(m && m.at))
    .filter((at) => Number.isFinite(at) && Math.abs(at - recap.endS) <= RECAP_SNAP_S && at > recap.startS + 5)
    .sort((a, b) => Math.abs(a - recap.endS) - Math.abs(b - recap.endS));
  if (near.length) return { ...recap, endS: Math.round(near[0] * 10) / 10 };
  return { ...recap, confidence: Math.min(Number(recap.confidence) || 0, 0.45) };
}

/**
 * The fields a series match saves on an episode: its marks laid over the ones it has, the tag, and its
 * credits start when the match beats what it had.
 * @param {object} file The episode's entry.
 * @param {object} found Marks from the match (fingerprint.js classifyEpisode).
 * @returns {object} `{ contentMarks, creditsFound }`.
 */
export function seriesFields(file, found) {
  if (found && found.recap) found = { ...found, recap: snapRecapEnd(found.recap, file.breakMarks) };
  const black = file.creditsFound && (!file.creditsFound.source || file.creditsFound.source === 'black') ? file.creditsFound : null;
  const contentMarks = withFoundMarks(file.contentMarks, found || {}, {
    creditsStartS: file.creditsFound ? file.creditsFound.at : null,
    creditsConfidence: file.creditsFound ? Math.min(0.7, Number(file.creditsFound.density) || 0.5) : null,
    actBreaks: file.actBreaks, breakMarks: file.breakMarks,
  });
  const duration = Number(file.duration) || 0;
  const fromMarks = creditsFoundFrom(contentMarks, black, duration);
  // A credits start from a stronger source (chapters, by hand) stays.
  const keep = file.creditsFound && sourceRank({ source: file.creditsFound.source }) > sourceRank(contentMarks.credits);
  return { contentMarks, creditsFound: keep ? file.creditsFound : fromMarks };
}

/** Local playlist entries in `channels` not yet searched for fades and credits, one per path. */
export function filesNeedingMarks(channels) {
  const seen = new Set();
  const out = [];
  channels.forEach((ch) => {
    [ch.files || [], ...(ch.blocks || []).map((b) => b.files || [])].forEach((files) => {
      files.forEach((file) => {
        // Looked at already, including the chapters and content end (docs/design/20 C11) that a file
        // read before those existed still needs (a short read, not the whole pass again).
        const done = Array.isArray(file.breakMarks) && file.creditsFound !== undefined
          && file.contentEndS !== undefined && Array.isArray(file.chapters);
        if (!localPathOf(file.path) || done || seen.has(file.path)) return;
        seen.add(file.path);
        out.push(file);
      });
    });
  });
  return out;
}

/**
 * Looks for fades in each file, one at a time, saving each result on every
 * copy of the file as soon as it arrives (so stopping keeps what was found).
 * `save()` records the config change; it is called after each file.
 * -> { checked, withFades, withCredits, unavailable }
 * @param {object} config The box config; results are written into its file entries.
 * @param {Array<object>} files The file entries to check.
 * @param {object} [opts] Options.
 * @param {?Function} [opts.onProgress] Called with `(index, total, file)` before each file.
 * @param {Function} [opts.shouldStop] Returns true to stop before the next file.
 * @param {Function} [opts.save] Records the config change; called after each file.
 * @returns {Promise<object>} `{ checked, withFades, withCredits, unavailable }`.
 */
export async function findFades(config, files, { onProgress = null, shouldStop = () => false, save = () => {} } = {}) {
  let checked = 0;
  let withFades = 0;
  let withCredits = 0;
  for (let i = 0; i < files.length; i += 1) {
    if (shouldStop()) break;
    const file = files[i];
    if (onProgress) onProgress(i, files.length, file);
    // eslint-disable-next-line no-await-in-loop -- one ffmpeg pass at a time, on purpose
    const response = await window.api.libraryCall('detectBreakMarks', { ref: localPathOf(file.path), textCredits: !!(config.analysis && config.analysis.textCredits) });
    if (!response || !response.ok) continue;
    if (!response.result.available) return { checked, withFades, withCredits, unavailable: true };
    if (!Array.isArray(response.result.marks)) continue;
    const fields = analysisFields(response.result, file);
    const credits = fields.creditsFound;
    shareFileFields(config, file, fields);
    checked += 1;
    if (response.result.marks.length) withFades += 1;
    if (credits) withCredits += 1;
    save();
  }
  return { checked, withFades, withCredits, unavailable: false };
}

/**
 * Marks to check in LIBRARY › REVIEW: those found with less certainty than `below` and not yet checked,
 * one row per file and mark (a file on several channels is listed once).
 * @param {object} config The box config.
 * @param {number} below The confidence threshold (REVIEW_THRESHOLDS); 0 lists nothing.
 * @returns {Array<object>} `{ file, kind, mark, channels }`, by file path then kind.
 */
export function marksForReview(config, below) {
  const rows = new Map();
  (config.channels || []).forEach((ch) => {
    [ch.files || [], ...(ch.blocks || []).map((b) => b.files || [])].forEach((list) => list.forEach((file) => {
      if (!file || !file.contentMarks) return;
      marksToCheck(file.contentMarks, below).forEach((kind) => {
        const key = `${file.path}\n${kind}`;
        const row = rows.get(key) || { file, kind, mark: file.contentMarks[kind], channels: [] };
        if (!row.channels.includes(ch.number)) row.channels.push(ch.number);
        rows.set(key, row);
      });
    }));
  });
  const order = (kind) => MARK_KINDS.indexOf(kind);
  return [...rows.values()].sort((a, b) => collator.compare(a.file.path, b.file.path) || order(a.kind) - order(b.kind));
}

/**
 * The fields a REVIEW decision saves on a file: the mark accepted as it is, moved to new times, or
 * rejected (kept as rejected, so the next analysis can't bring it back). Each decision is a hand mark,
 * which nothing found later replaces. The tag and the credits start follow.
 * @param {object} file The file's entry.
 * @param {string} kind One of MARK_KINDS.
 * @param {'accept'|'move'|'reject'} decision What was decided.
 * @param {object} [times] `{ startS, endS }` for a move.
 * @returns {?object} `{ contentMarks, creditsFound? }`, or null when the decision can't be applied.
 */
export function reviewFields(file, kind, decision, times = {}) {
  const saved = (file && file.contentMarks) || {};
  const current = saved[kind];
  if (!current || !MARK_KINDS.includes(kind)) return null;
  let next;
  if (decision === 'reject') next = { startS: current.startS, endS: current.endS, source: 'hand', confidence: 1, rejected: true };
  else if (decision === 'move') {
    const startS = Number(times.startS);
    const endS = Number(times.endS);
    if (!Number.isFinite(startS) || !Number.isFinite(endS) || endS <= startS || startS < 0) return null;
    next = mark(startS, endS, 'hand', 1);
  } else if (decision === 'accept') next = { ...current, source: 'hand', confidence: 1 };
  else return null;
  const contentMarks = { ...saved, [kind]: next };
  const out = { contentMarks };
  if (kind === 'credits') {
    const black = file.creditsFound && file.creditsFound.source === 'black' ? file.creditsFound : null;
    out.creditsFound = creditsFoundFrom(contentMarks, decision === 'reject' ? black : null, Number(file.duration) || 0);
  }
  // A changed credits start or act break moves the tag, unless the tag itself was checked.
  if (kind === 'credits' && !(saved.tag && saved.tag.source === 'hand')) {
    const credits = isLiveMark(next) ? next : null;
    const tag = credits ? findTag({ creditsStartS: credits.startS, creditsConfidence: 1, actBreaks: file.actBreaks, breakMarks: file.breakMarks }) : null;
    if (tag) contentMarks.tag = tag; else delete contentMarks.tag;
  }
  return out;
}

/**
 * REVIEW's marks editor model for one file (docs/design/20 C13.4): the file as one piece, its saved marks
 * on the marks lane with their source and confidence, a rejected one dropped (restoring it takes it back).
 * `reviewKinds` maps each mark's id to its kind, for reviewDecisions.
 * @param {object} file The file's entry.
 * @param {string} sourcePath The local path the player loads.
 * @returns {object} A splice-plan.js model with `reviewKinds`.
 */
export function reviewModel(file, sourcePath) {
  const saved = (file && file.contentMarks) || {};
  const found = MARK_KINDS.map((kind) => [kind, saved[kind]])
    .filter(([, m]) => m && Number.isFinite(Number(m.startS)) && Number.isFinite(Number(m.endS)));
  const duration = Number(file && file.duration) > 0 ? Number(file.duration) : Math.max(60, ...found.map(([, m]) => Number(m.endS))) + 60;
  const model = modelFromPieces({ sourcePath, duration, pieces: [{ startS: 0, endS: duration, type: 'episode' }] });
  model.reviewKinds = {};
  found.forEach(([kind, m]) => {
    const start = Number(m.startS);
    const end = Number(m.endS);
    const mark = addMark(model, { kind, startS: start, endS: end > start ? end : null, source: m.source || 'black', confidence: m.rejected ? 1 : m.confidence });
    if (!mark) return;
    if (m.rejected) mark.dropped = true;
    model.reviewKinds[mark.id] = kind;
  });
  return model;
}

/**
 * The REVIEW decisions an edited reviewModel stands for: a dropped (or removed) mark is rejected, a moved
 * or restored one moved to where it is now, and one that was to be checked and wasn't touched accepted.
 * A confident mark left alone gets no decision.
 * @param {object} file The file's entry.
 * @param {object} model The edited model.
 * @param {number} below The confidence below which a mark is checked (REVIEW_THRESHOLDS).
 * @returns {Array<{kind: string, decision: string, times?: object}>} What reviewFields applies, in kind order.
 */
export function reviewDecisions(file, model, below) {
  const saved = (file && file.contentMarks) || {};
  const toCheck = new Set(marksToCheck(saved, below));
  const out = [];
  Object.entries(model.reviewKinds || {}).forEach(([id, kind]) => {
    const was = saved[kind];
    if (!was) return;
    const mark = (model.marks || []).find((m) => m.id === id);
    if (!mark || mark.dropped) {
      if (!was.rejected) out.push({ kind, decision: 'reject' });
      return;
    }
    const span = Number(was.endS) - Number(was.startS);
    const times = { startS: mark.startS, endS: mark.endS != null ? mark.endS : mark.startS + span };
    if (mark.moved || was.rejected) out.push({ kind, decision: 'move', times });
    else if (toCheck.has(kind)) out.push({ kind, decision: 'accept' });
  });
  return out.sort((a, b) => MARK_KINDS.indexOf(a.kind) - MARK_KINDS.indexOf(b.kind));
}
