// The SPLICER page's cut editor, as data (setup/marks-editor.js draws it). Pure:
// no DOM, no host calls, so tests/splicer.test.js runs it directly.
//
// One model per recording: the cuts the detectors found (each a gap
// `from`..`to` around a boundary `at`, see main/splicer/cuts.js), which of
// them to keep, and what the person said about each clip — its name and
// where it goes. Clips are never stored: they are what the kept cuts leave
// between them, recomputed on every change, so nudging a cut can't leave a
// clip list out of step with it. A clip's name and category are keyed by the
// two cuts around it, so they survive nudges and are dropped when those cuts
// change (a merge makes a different clip).
//
// clipsFromCuts mirrors main/splicer/cuts.js; the test checks they agree.
//
// The one marks editor (docs/design/20 C13.4) uses the same model, with two additions:
//   - a piece's type, finer than the Splicer's folders (episode, story, commercial, bumper, station ID,
//     promo, PSA, trailer, leave out), kept beside its name; each type exports to one folder;
//   - marks: a file's found parts (the title sequence, act breaks, the credits…), each a point or a
//     stretch with where it came from and how sure that was, which can be nudged, dropped and restored.
// modelFromPieces / piecesFromModel bridge the importer's recording pieces to it.

export const CATEGORIES = ['episodes', 'commercials', 'bumpers', 'skip'];

// What a piece can be, its label, and the folder it exports to.
export const PIECE_TYPES = Object.freeze([
  ['episode', 'Episode', 'episodes'],
  ['story', 'Story', 'episodes'],
  ['commercial', 'Commercial', 'commercials'],
  ['bumper', 'Bumper', 'bumpers'],
  ['id', 'Station ID', 'bumpers'],
  ['promo', 'Promo', 'commercials'],
  ['psa', 'PSA', 'commercials'],
  ['trailer', 'Trailer', 'commercials'],
  ['skip', 'Leave out', 'skip'],
]);
// A folder's type when a piece has none of its own.
const TYPE_OF_CATEGORY = { episodes: 'episode', commercials: 'commercial', bumpers: 'bumper', skip: 'skip' };

// The kinds of mark: core/content-marks.js MARK_KINDS (this file imports nothing) plus act breaks.
export const MARK_KINDS = Object.freeze(['recap', 'intro', 'credits', 'postCredits', 'cards', 'tag', 'actBreak']);

const MIN_CUT_SPACING = 0.2;

/**
 * Normalizes a cut: `at` from `at` or `time`, and a gap that always contains it.
 * @param {object} c A detected or saved cut.
 * @returns {object} A copy with numeric `at`, `from` and `to`.
 */
function asCut(c) {
  const at = Number(c.at ?? c.time);
  const from = Number.isFinite(Number(c.from)) ? Number(c.from) : at;
  const to = Number.isFinite(Number(c.to)) ? Number(c.to) : at;
  return { ...c, at, from: Math.min(from, at), to: Math.max(to, at) };
}

/**
 * Lists the clips that a set of cuts leaves between them.
 * @param {Array<object>} cutList The cuts, in any order.
 * @param {number} duration The recording length in seconds.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.trimGaps=true] Leave each cut's gap out of the clips.
 * @param {?object} [opts.edges] `{ start, end }` to use instead of 0 and the duration.
 * @returns {Array<object>} `{ start, end, duration, prevId, nextId }` per clip of at least 0.05 s.
 */
export function clipsFromCuts(cutList, duration, { trimGaps = true, edges = null } = {}) {
  const cuts = cutList.map(asCut).sort((a, b) => a.at - b.at);
  const first = edges ? edges.start : 0;
  const last = edges ? edges.end : duration;
  const clips = [];
  for (let i = 0; i <= cuts.length; i++) {
    const prev = cuts[i - 1];
    const next = cuts[i];
    const start = prev ? (trimGaps ? prev.to : prev.at) : first;
    const end = next ? (trimGaps ? next.from : next.at) : last;
    if (end - start >= 0.05) clips.push({ start, end, duration: end - start, prevId: prev ? prev.id : 'start', nextId: next ? next.id : 'end' });
  }
  return clips;
}

/**
 * Guesses a clip's category from its length.
 * @param {number} duration The clip length in seconds.
 * @param {object} [opts] Thresholds.
 * @param {number} [opts.bumperMax=20] The longest bumper, in seconds.
 * @param {number} [opts.commercialMax=120] The longest commercial, in seconds.
 * @returns {string} `'bumpers'`, `'commercials'` or `'episodes'`.
 */
export function classify(duration, { bumperMax = 20, commercialMax = 120 } = {}) {
  if (duration <= bumperMax) return 'bumpers';
  if (duration <= commercialMax) return 'commercials';
  return 'episodes';
}

let nextCutId = 1;
/**
 * Makes a new cut id.
 * @returns {string} The id.
 */
const newId = () => `c${nextCutId++}`;

/**
 * fileResult: one file's detect/review result from splice.js.
 * Builds the cut editor's model for one recording.
 * @param {object} fileResult One file's detect/review result from splice.js.
 * @returns {object} The model: source, duration, fps, edges, cuts and per-clip meta.
 */
export function createModel(fileResult) {
  const thumbs = new Map((fileResult.candidates || []).map((c) => [c.index, c.thumbPath]));
  return {
    sourcePath: fileResult.sourcePath,
    sourceFile: fileResult.sourceFile,
    duration: fileResult.duration,
    fps: fileResult.fps || 30,
    edges: fileResult.edges || null,
    cuts: (fileResult.cuts || []).map((c) => ({
      ...asCut(c), id: newId(), kind: c.kind || 'manual', kept: true, moved: false, thumbPath: thumbs.get(c.index) || null,
    })),
    meta: {},
  };
}

/**
 * Returns the kept cuts in time order.
 * @param {object} model The cut editor model.
 * @returns {Array<object>} The kept cuts.
 */
export const keptCuts = (model) => model.cuts.filter((c) => c.kept).sort((a, b) => a.at - b.at);
/**
 * Returns the key a clip's name and category are stored under.
 * @param {object} clip A clip.
 * @returns {string} The ids of the cuts either side, joined.
 */
export const clipKey = (clip) => `${clip.prevId}|${clip.nextId}`;

/**
 * The clips as they stand: [{ key, index, start, end, duration, category,
 * name, autoCategory }].
 * @param {object} model The cut editor model.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.trimGaps=true] Leave each cut's gap out of the clips.
 * @param {number} [opts.bumperMax] The longest bumper, in seconds.
 * @param {number} [opts.commercialMax] The longest commercial, in seconds.
 * @returns {Array<object>} The clips.
 */
export function clipsOf(model, { trimGaps = true, bumperMax, commercialMax } = {}) {
  return clipsFromCuts(keptCuts(model), model.duration, { trimGaps, edges: model.edges }).map((clip, i) => {
    const key = clipKey(clip);
    const meta = model.meta[key] || {};
    const autoCategory = classify(clip.duration, { bumperMax, commercialMax });
    const typeRow = PIECE_TYPES.find(([id]) => id === meta.type);
    const category = typeRow ? typeRow[2] : (meta.category || autoCategory);
    return { ...clip, key, index: i + 1, autoCategory, category, type: typeRow ? typeRow[0] : TYPE_OF_CATEGORY[category], name: meta.name || '' };
  });
}

/**
 * Merges fields into a clip's saved name and category.
 * @param {object} model The cut editor model, changed in place.
 * @param {string} key The clip key.
 * @param {object} fields `name` and/or `category`.
 */
export function setClipMeta(model, key, fields) {
  model.meta[key] = { ...(model.meta[key] || {}), ...fields };
}

/**
 * Says what a piece is (the marks editor's types): its folder follows the type.
 * @param {object} model The cut editor model, changed in place.
 * @param {string} key The clip key.
 * @param {string} type A PIECE_TYPES id.
 * @returns {boolean} False for an unknown type (nothing changes).
 */
export function setPieceType(model, key, type) {
  const row = PIECE_TYPES.find(([id]) => id === type);
  if (!row) return false;
  model.meta[key] = { ...(model.meta[key] || {}), type: row[0], category: row[2] };
  return true;
}

/**
 * Splits the piece at t in two: a new cut there (addCut), the half before keeping the piece's name and
 * type, since its key still starts at the same cut.
 * @param {object} model The cut editor model, changed in place.
 * @param {number} t The time in seconds.
 * @returns {?object} The new cut, or null when t is on or next to a cut.
 */
export function splitAt(model, t) {
  const before = clipsOf(model).find((c) => t > c.start && t < c.end);
  const cut = addCut(model, t);
  if (cut && before && model.meta[before.key]) model.meta[`${before.prevId}|${cut.id}`] = { ...model.meta[before.key] };
  return cut;
}

let nextMarkId = 1;

/**
 * Adds a mark: a point (`endS` null) or a stretch, with where it came from and how sure that was.
 * @param {object} model The cut editor model, changed in place (`marks` is made when missing).
 * @param {object} mark `{ kind, startS, endS?, source?, confidence? }`.
 * @returns {?object} The mark, or null for an unknown kind or a time outside the recording.
 */
export function addMark(model, { kind, startS, endS = null, source = 'hand', confidence = 1 }) {
  const start = Number(startS);
  const end = endS == null ? null : Number(endS);
  if (!MARK_KINDS.includes(kind) || !Number.isFinite(start) || start < 0 || start > model.duration) return null;
  if (end != null && !(end > start && end <= model.duration)) return null;
  if (!model.marks) model.marks = [];
  const mark = { id: `m${nextMarkId++}`, kind, startS: start, endS: end, source, confidence: Math.max(0, Math.min(1, Number(confidence) || 0)), dropped: false, moved: false };
  model.marks.push(mark);
  return mark;
}

/**
 * Nudges a mark by delta seconds, kept inside the recording. Moving a mark makes it yours: its source
 * becomes 'hand' and it is sure.
 * @param {object} model The cut editor model, changed in place.
 * @param {string} id The mark id.
 * @param {number} delta Seconds; negative moves earlier.
 * @param {'start'|'end'|'both'} [edge='both'] Which edge of a stretch moves (a point always moves whole).
 * @returns {?object} The mark, or null when there is no such mark.
 */
export function moveMark(model, id, delta, edge = 'both') {
  const mark = (model.marks || []).find((m) => m.id === id);
  if (!mark) return null;
  const d = Number(delta) || 0;
  if (mark.endS == null || edge === 'both') {
    const span = mark.endS == null ? 0 : mark.endS - mark.startS;
    const start = Math.min(model.duration - span, Math.max(0, mark.startS + d));
    mark.startS = start;
    if (mark.endS != null) mark.endS = start + span;
  } else if (edge === 'start') {
    mark.startS = Math.min(mark.endS - MIN_CUT_SPACING, Math.max(0, mark.startS + d));
  } else {
    mark.endS = Math.max(mark.startS + MIN_CUT_SPACING, Math.min(model.duration, mark.endS + d));
  }
  Object.assign(mark, { moved: true, source: 'hand', confidence: 1 });
  return mark;
}

/**
 * Drops or restores a mark. A mark added by hand and dropped is simply gone.
 * @param {object} model The cut editor model, changed in place.
 * @param {string} id The mark id.
 * @param {boolean} dropped Whether it is dropped.
 */
export function setMarkDropped(model, id, dropped) {
  const mark = (model.marks || []).find((m) => m.id === id);
  if (!mark) return;
  if (dropped && mark.source === 'hand' && !mark.moved) model.marks = model.marks.filter((m) => m.id !== id);
  else mark.dropped = !!dropped;
}

/**
 * The marks in time order.
 * @param {object} model The cut editor model.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.withDropped=false] Include dropped marks (to restore them).
 * @returns {Array<object>} The marks.
 */
export function marksOf(model, { withDropped = false } = {}) {
  return (model.marks || []).filter((m) => withDropped || !m.dropped).slice().sort((a, b) => a.startS - b.startS);
}

/**
 * A model from a recording's pieces (the importer's findPieces): a cut in each gap between pieces, and
 * each piece's type from its use, so the marks editor opens on what the importer found.
 * @param {object} rec `{ sourcePath, duration, pieces, marks? }`; pieces `{ startS, endS, kind, use? }` in
 *   time order, marks as addMark takes them.
 * @returns {object} The model.
 */
export function modelFromPieces({ sourcePath, duration, pieces, marks = [] }) {
  const list = (pieces || []).slice().sort((a, b) => a.startS - b.startS);
  const first = list[0];
  const last = list[list.length - 1];
  const cuts = list.slice(1).map((p, i) => {
    const prevEnd = list[i].endS;
    return { at: (prevEnd + p.startS) / 2, from: Math.min(prevEnd, p.startS), to: Math.max(prevEnd, p.startS), kind: 'found' };
  });
  const model = createModel({
    sourcePath, sourceFile: String(sourcePath || '').split(/[\\/]/).pop(), duration,
    edges: first ? { start: first.startS, end: last.endS } : null, cuts,
  });
  const USE_TYPE = { program: 'episode', commercial: 'commercial', bumper: 'bumper', skip: 'skip' };
  clipsOf(model).forEach((clip, i) => {
    const piece = list[i];
    const type = piece && (piece.type || USE_TYPE[piece.use || piece.kind]);
    if (type) setPieceType(model, clip.key, type);
    if (piece && piece.name) setClipMeta(model, clip.key, { name: piece.name });
  });
  marks.forEach((m) => addMark(model, m));
  return model;
}

/**
 * A model's pieces as the importer keeps them (the way back from the marks editor).
 * @param {object} model The cut editor model.
 * @returns {Array<object>} `{ startS, endS, lengthS, kind, use, type, name }` in time order; `use` is the
 *   importer's ('program', 'commercial', 'bumper' or 'skip').
 */
export function piecesFromModel(model) {
  const USE = { episodes: 'program', commercials: 'commercial', bumpers: 'bumper', skip: 'skip' };
  const round = (x) => Math.round(x * 10) / 10;
  return clipsOf(model).map((clip) => ({
    startS: round(clip.start), endS: round(clip.end), lengthS: round(clip.duration),
    kind: USE[clip.category], use: USE[clip.category], type: clip.type, name: clip.name,
  }));
}

/**
 * Moves a cut (its whole gap) by delta seconds, staying clear of the kept
 * cuts either side and of the ends of the recording. Returns the new `at`.
 * @param {object} model The cut editor model, changed in place.
 * @param {string} id The cut id.
 * @param {number} delta Seconds to move; negative moves earlier.
 * @returns {?number} The new `at`, or `null` when there is no such cut.
 */
export function moveCut(model, id, delta) {
  const cut = model.cuts.find((c) => c.id === id);
  if (!cut) return null;
  const kept = keptCuts(model).filter((c) => c.id !== id);
  const prev = kept.filter((c) => c.at < cut.at).pop();
  const next = kept.find((c) => c.at > cut.at);
  const lo = Math.max(0, prev ? prev.to + MIN_CUT_SPACING : 0) + (cut.at - cut.from);
  const hi = Math.min(model.duration, next ? next.from - MIN_CUT_SPACING : model.duration) - (cut.to - cut.at);
  const at = Math.min(hi, Math.max(lo, cut.at + delta));
  const shift = at - cut.at;
  if (Math.abs(shift) < 1e-6) return cut.at;
  // A clip keyed on this cut keeps its name: the key is the cut's id.
  cut.at += shift; cut.from += shift; cut.to += shift;
  cut.moved = true;
  return cut.at;
}

/**
 * A new zero-length cut at t, unless one is already that close.
 * @param {object} model The cut editor model, changed in place.
 * @param {number} t The time in seconds.
 * @returns {?object} The new cut, or `null` when it is too close to another.
 */
export function addCut(model, t) {
  const at = Math.min(model.duration - MIN_CUT_SPACING, Math.max(MIN_CUT_SPACING, Number(t)));
  if (!Number.isFinite(at)) return null;
  if (keptCuts(model).some((c) => at >= c.from - MIN_CUT_SPACING && at <= c.to + MIN_CUT_SPACING)) return null;
  const cut = { id: newId(), at, from: at, to: at, kind: 'manual', kept: true, moved: false, thumbPath: null };
  model.cuts.push(cut);
  model.cuts.sort((a, b) => a.at - b.at);
  return cut;
}

/**
 * Keeps or drops a cut. A hand-added cut that is dropped is removed entirely.
 * @param {object} model The cut editor model, changed in place.
 * @param {string} id The cut id.
 * @param {boolean} kept Whether to keep it.
 */
export function setKept(model, id, kept) {
  const cut = model.cuts.find((c) => c.id === id);
  if (!cut) return;
  // A cut added by hand and then removed is simply gone.
  if (!kept && cut.kind === 'manual' && !cut.thumbPath) model.cuts = model.cuts.filter((c) => c.id !== id);
  else cut.kept = kept;
}

/**
 * Joins a clip to the one after it by dropping the cut between them.
 * @param {object} model The cut editor model, changed in place.
 * @param {object} clip The clip.
 */
export function mergeWithNext(model, clip) {
  if (clip.nextId && clip.nextId !== 'end') setKept(model, clip.nextId, false);
}

/**
 * "Series - S01E01", "Series - S01E02", … for the episode clips, in order.
 * @param {Array<object>} clips The clips.
 * @param {string} series The series name; blank gives the code alone.
 * @param {object} [opts] Numbering.
 * @param {number} [opts.season=1] The season number.
 * @param {number} [opts.episode=1] The first episode number.
 * @returns {object} Clip key to name, for the episode clips.
 */
export function episodeNames(clips, series, { season = 1, episode = 1 } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const names = {};
  let n = episode;
  clips.forEach((clip) => {
    if (clip.category !== 'episodes') return;
    const code = `S${pad(season)}E${pad(n)}`;
    names[clip.key] = series ? `${series} - ${code}` : code;
    n += 1;
  });
  return names;
}

/**
 * What splice.js --plan takes.
 * @param {Array<object>} models Cut editor models.
 * @param {object} [opts] `clipsOf` options.
 * @returns {object} `{ files }`, each with its source path and clips.
 */
export function planFor(models, opts = {}) {
  return {
    files: models.map((model) => ({
      sourcePath: model.sourcePath,
      clips: clipsOf(model, opts).map((clip) => ({ start: clip.start, end: clip.end, category: clip.category, ...(clip.name ? { name: clip.name } : {}) })),
    })),
  };
}

/**
 * Counts clips per category.
 * @param {Array<object>} clips The clips.
 * @returns {object} Counts keyed by category.
 */
export function counts(clips) {
  const out = { episodes: 0, commercials: 0, bumpers: 0, skip: 0 };
  clips.forEach((clip) => { out[clip.category] = (out[clip.category] || 0) + 1; });
  return out;
}

// How exported and split files are cut (Library › Import settings, `export-cut-mode`), shared by IMPORT's
// EXPORT PIECES and the Splicer page.
export const CUT_MODES = [['smart', 'Smart cut'], ['exact', 'Exact (re-encode)'], ['fast', 'Fast (keyframes)']];

/**
 * The splitter's flags for a cut mode: smart cut re-encodes only up to each clip's first keyframe (the
 * splitter's default), exact re-encodes whole clips, fast copies from the keyframe after each cut.
 * @param {string} mode A CUT_MODES id; anything else is smart cut.
 * @returns {object} `{ reencode: true }`, `{ fastCut: true }` or `{}`.
 */
export function cutModeFlags(mode) {
  if (mode === 'exact') return { reencode: true };
  if (mode === 'fast') return { fastCut: true };
  return {};
}
