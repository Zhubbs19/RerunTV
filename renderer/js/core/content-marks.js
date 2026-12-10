// The parts of an episode that content analysis found (docs/design/20 C11): its recap, title
// sequence, end credits, a scene after the credits, trailing cards and the tag. They are saved on
// a playlist entry as `contentMarks`:
//
//   contentMarks: {
//     recap:       { startS, endS, source, confidence },
//     intro:       { ... },   // the title sequence
//     credits:     { ... },   // where the end credits start and end
//     postCredits: { ... },   // a scene after the credits
//     cards:       { ... },   // trailing logo cards and "next week on"
//     tag:         { ... },   // between the last act break and the credits: never cut
//   }
//
// Seconds are into the file. Each mark keeps where it came from (`source`) and how sure the
// analysis is (`confidence`, 0..1); low-confidence marks wait in LIBRARY › REVIEW. A mark set or
// checked by hand has source 'hand' and confidence 1, and a mark rejected by hand is kept as
// `{ rejected: true, source: 'hand' }` so the next analysis can't bring it back.
//
// Pure: no DOM, no state. The fit (core/fit.js) reads marks through `markOf` and `cutPieces`.

// Which source wins, per mark: hand > NFO or sidecar > chapters > matching across the series >
// the black-frame and text passes.
export const MARK_SOURCES = Object.freeze({ hand: 5, nfo: 4, chapters: 3, series: 2, text: 1, black: 1 });
export const MARK_KINDS = Object.freeze(['recap', 'intro', 'credits', 'postCredits', 'cards', 'tag']);
export const MARK_LABELS = Object.freeze({
  recap: 'Recap', intro: 'Title sequence', credits: 'End credits', postCredits: 'Scene after the credits', cards: 'Trailing cards', tag: 'Tag',
});

// The orders the fit may make time in (PROGRAMMING › FIT & FORMATS › "Make time by"). 'cards' also takes a
// scene after the credits, when that may be cut.
export const CUT_ORDERS = [
  ['cards,recap,credits,titles,speed', 'Trailing cards, recap, credits, title sequence, then speed'],
  ['cards,credits,recap,titles,speed', 'Trailing cards, credits, recap, title sequence, then speed'],
  ['cards,recap,titles,credits,speed', 'Trailing cards, recap, title sequence, credits, then speed'],
  ['credits,speed,cards,recap,titles', 'Credits and speed first, then cuts'],
];

// The steps an order is made of, and how each reads.
export const CUT_STEPS = Object.freeze(['cards', 'recap', 'credits', 'titles', 'speed']);
export const CUT_STEP_LABELS = Object.freeze({
  cards: 'Trailing cards', recap: 'Recap', credits: 'Credits', titles: 'Title sequence', speed: 'Speed',
});

/**
 * A cut order as stored, when it is valid: every step once, comma separated.
 * @param {*} value The stored order.
 * @returns {?string} The order, or null.
 */
export function normalizeCutOrder(value) {
  if (typeof value !== 'string') return null;
  const steps = value.split(',').map((x) => x.trim());
  if (steps.length !== CUT_STEPS.length || !CUT_STEPS.every((step) => steps.includes(step))) return null;
  return steps.join(',');
}

/**
 * A cut order in words: its preset's label, else its steps in order.
 * @param {string} order A valid order.
 * @returns {string} The label.
 */
export function describeCutOrder(order) {
  const preset = CUT_ORDERS.find(([id]) => id === order);
  if (preset) return preset[1];
  return String(order).split(',').map((step) => CUT_STEP_LABELS[step] || step).join(', ');
}

// "Ask me to check marks below this confidence" (analyse-review-below).
export const REVIEW_THRESHOLDS = Object.freeze({ never: 0, low: 0.5, medium: 0.75 });

// A title sequence cut keeps the show's title card at its end; credits cut to the last card keep this
// much of their end.
export const TITLE_CARD_S = 3;
export const LAST_CARD_S = 5;
// The tag: at least this long, at most this long, or it isn't one.
const TAG_MIN_S = 10;
const TAG_MAX_S = 300;

/**
 * The rank of a mark's source (MARK_SOURCES); 0 for none or an unknown one.
 * @param {?object} mark A mark.
 * @returns {number} The rank.
 */
export function sourceRank(mark) {
  return (mark && MARK_SOURCES[mark.source]) || 0;
}

/**
 * Whether a mark is usable: not rejected, with a start before its end.
 * @param {?object} mark A mark.
 * @returns {boolean} True when it can be used.
 */
export function isLiveMark(mark) {
  return !!mark && !mark.rejected && Number.isFinite(Number(mark.startS)) && Number.isFinite(Number(mark.endS))
    && Number(mark.endS) > Number(mark.startS);
}

/**
 * One of a file's marks, when it is usable.
 * @param {?object} file A playlist entry.
 * @param {string} kind One of MARK_KINDS.
 * @returns {?{startS: number, endS: number, source: string, confidence: number}} The mark, or null.
 */
export function markOf(file, kind) {
  const mark = file && file.contentMarks && file.contentMarks[kind];
  if (!isLiveMark(mark)) return null;
  return { startS: Number(mark.startS), endS: Number(mark.endS), source: mark.source || '', confidence: Number(mark.confidence) || 0 };
}

/**
 * Lays newly found marks over a file's saved ones: a saved mark from a stronger source stays, an
 * equal or weaker one is replaced (a re-analysis refreshes its own results). A mark set or rejected
 * by hand never changes.
 * @param {?object} saved The file's `contentMarks`.
 * @param {?object} found Marks from analysis, by kind.
 * @returns {object} The merged marks (a new object; kinds with nothing are left out).
 */
export function mergeMarks(saved, found) {
  const out = {};
  MARK_KINDS.forEach((kind) => {
    const have = saved && saved[kind];
    const next = found && found[kind];
    if (have && (have.source === 'hand' || !next || sourceRank(have) > sourceRank(next))) out[kind] = have;
    else if (next) out[kind] = next;
  });
  return out;
}

/**
 * The tag: the stretch between the last act break and the credits start, when both are known and it
 * is 10 s to 5 min long. The act break is a hand-set one (`actBreaks`), else a chapter boundary or a
 * strong fade in the last half of the program.
 * @param {object} input What is known about the file.
 * @param {?number} input.creditsStartS Where the end credits start.
 * @param {?Array<number>} [input.actBreaks] Act breaks set by hand.
 * @param {?Array<object>} [input.breakMarks] Fades and chapter boundaries (`{ at, strength, chapter? }`).
 * @param {number} [input.creditsConfidence=1] How sure the credits start is.
 * @returns {?object} The tag mark, or null.
 */
export function findTag({ creditsStartS, actBreaks = null, breakMarks = null, creditsConfidence = 1 }) {
  const end = Number(creditsStartS);
  if (!(end > 0)) return null;
  const inRange = (t) => Number.isFinite(t) && t < end - TAG_MIN_S + 1e-9 && t >= end - TAG_MAX_S && t > end / 2;
  let at = null;
  let confidence = 0;
  let source = 'black';
  const hand = (Array.isArray(actBreaks) ? actBreaks : []).map(Number).filter(inRange);
  if (hand.length) {
    at = Math.max(...hand);
    confidence = 1;
    source = 'hand';
  } else {
    const strong = (Array.isArray(breakMarks) ? breakMarks : [])
      .filter((m) => m && inRange(Number(m.at)) && (m.chapter || Number(m.strength) >= 0.5));
    if (strong.length) {
      const last = strong.reduce((a, b) => (Number(b.at) > Number(a.at) ? b : a));
      at = Number(last.at);
      confidence = last.chapter ? 0.9 : Math.min(0.8, 0.4 + Number(last.strength) * 0.3);
      source = last.chapter ? 'chapters' : 'black';
    }
  }
  if (at == null) return null;
  return {
    startS: Math.round(at * 10) / 10, endS: Math.round(end * 10) / 10, source,
    confidence: Math.round(Math.min(confidence, Number(creditsConfidence) || 0) * 100) / 100,
  };
}

/**
 * Marks below a confidence that nobody has checked yet, for LIBRARY › REVIEW.
 * @param {?object} marks A file's `contentMarks`.
 * @param {number} below The threshold (REVIEW_THRESHOLDS); 0 lists nothing.
 * @returns {Array<string>} The kinds to check.
 */
export function marksToCheck(marks, below) {
  if (!marks || !(below > 0)) return [];
  return MARK_KINDS.filter((kind) => {
    const m = marks[kind];
    return isLiveMark(m) && m.source !== 'hand' && (Number(m.confidence) || 0) < below;
  });
}

/**
 * Removes a range from a list of kept ranges.
 * @param {Array<Array<number>>} ranges Kept `[from, to]` ranges, sorted.
 * @param {number} from Start of what to remove.
 * @param {number} to End of what to remove.
 * @returns {Array<Array<number>>} What's left.
 */
function subtract(ranges, from, to) {
  const out = [];
  ranges.forEach(([a, b]) => {
    if (to <= a || from >= b) { out.push([a, b]); return; }
    if (from > a) out.push([a, from]);
    if (to < b) out.push([to, b]);
  });
  return out;
}

/**
 * What a format may cut from a file, from its marks and the fit's cut settings (docs/design/20 C11):
 * the recap, part or all of the title sequence (keeping the theme's first seconds, or the title card),
 * the end credits down to their last card, the scene after the credits, and the trailing cards. The
 * tag is never cut, and nothing outside the program (`endS`) is.
 * @param {object} file The playlist entry (its `contentMarks`).
 * @param {number} endS Where the program ends, in seconds.
 * @param {object} cfg The normalized fit config (`cutRecap`, `cutTitles`, `titlesKeepSeconds`,
 *   `cutCredits`, `cutPostCredits`, `cutCards`).
 * @returns {Array<object>} `{ kind, from, to }` pieces, by start; empty when there is nothing to cut.
 */
export function cutPieces(file, endS, cfg) {
  if (!file || !file.contentMarks || !cfg) return [];
  const want = [];
  const recap = markOf(file, 'recap');
  if (recap && cfg.cutRecap === 'cut') want.push(['recap', recap.startS, recap.endS]);
  const intro = markOf(file, 'intro');
  if (intro && cfg.cutTitles === 'shorten') want.push(['titles', intro.startS + Math.max(0, cfg.titlesKeepSeconds || 0), intro.endS]);
  if (intro && cfg.cutTitles === 'cut') want.push(['titles', intro.startS, intro.endS - TITLE_CARD_S]);
  const credits = markOf(file, 'credits');
  if (credits && cfg.cutCredits === 'cut') want.push(['credits', credits.startS, Math.min(credits.endS, endS) - LAST_CARD_S]);
  const post = markOf(file, 'postCredits');
  if (post && cfg.cutPostCredits === 'cut') want.push(['post', post.startS, post.endS]);
  const cards = markOf(file, 'cards');
  if (cards && cfg.cutCards === 'cut') want.push(['cards', cards.startS, cards.endS]);
  const tag = markOf(file, 'tag');
  const out = [];
  want.forEach(([kind, from, to]) => {
    let ranges = [[Math.max(0, from), Math.min(endS, to)]].filter(([a, b]) => b - a >= 1);
    if (tag) ranges = subtract(ranges, tag.startS, tag.endS);
    ranges.filter(([a, b]) => b - a >= 1).forEach(([a, b]) => out.push({ kind, from: a, to: b }));
  });
  // Overlapping pieces (a recap inside the title sequence's range) are cut once.
  out.sort((a, b) => a.from - b.from);
  const merged = [];
  out.forEach((p) => {
    const last = merged[merged.length - 1];
    if (last && p.from < last.to) {
      if (p.to > last.to) merged.push({ kind: p.kind, from: last.to, to: p.to });
    } else merged.push({ ...p });
  });
  return merged.filter((p) => p.to - p.from >= 1);
}
