// Fit to time slots: makes each program on a channel end on the next :00 or
// :30 (or the hour, with a 60-minute grid) instead of at an odd time like
// 10:43, the way a real station formats a show or movie for its slot.
//
// It works on the schedule maths itself, not on playback, so the guide, the
// time machine and live TV all agree. resolveActiveSource (schedule.js)
// passes every source through applyFit, which:
//   - floors the source's anchor to the grid (local time), and
//   - swaps each file for a copy whose `duration` is its AIRING slot (a
//     multiple of the grid, counted from the loop start) and whose `fit` is
//     the plan for filling that slot.
// Every existing loop walker (computeSourcePosition, walkSourceSchedule,
// getChannelSchedule) then lands programs on the grid with no change of its
// own. The plan says what airs at each second of the slot: program at a
// (possibly sped-up) rate, sped-up end credits, or a break. mapFitAir turns
// "seconds into the slot" into "seconds into the video file".
//
// A program is either EXTENDED to the next boundary (the spare time becomes
// breaks: real ads and bumpers from the pool, or placeholder slots where
// they would go) or SHORTENED to the previous one by speeding up its end
// credits and, if that isn't enough, playing the whole program a few percent
// fast ("time compression"). Shortening is capped (maxTrimMinutes,
// maxSpeedupPct, creditsMaxSqueezeSeconds); anything that would need more
// is extended instead. Pure: depends only on (files, settings), a file's
// fades to black (breakMarks) and found credits start (creditsFound) included.
import { S } from './state.js';
import { fadeSnapWindowMs, fadesOf, snapOffsetsToFades } from './fades.js';
import { foundCreditsLead } from './util.js';
import { formatById, formatFitFields } from './formats.js';
import { cutPieces, markOf, normalizeCutOrder } from './content-marks.js';

export const FIT_DEFAULTS = Object.freeze({
  enabled: false,
  gridMinutes: 30,
  strategy: 'auto', // 'auto' | 'extend' | 'trim'
  maxTrimMinutes: 5,
  maxSpeedupPct: 4,
  minBreakMinutesPerHalfHour: 0,
  breakPlacement: 'spread', // 'spread' | 'end'
  breaksPerHalfHour: 2,
  minProgramMinutes: 10,
  fill: 'pool', // 'pool' | 'placeholders'
  placeholders: true,
  placeholderSpotSeconds: 30,
  placeholderBumperSeconds: 5,
  bumpers: true,
  disclaimer: true,
  disclaimerText: '',
  creditsApplies: 'fit', // 'always' | 'movies' | 'fit' | 'never'
  creditsRate: 3,
  creditsLeadSeconds: 90,
  creditsMaxSqueezeSeconds: 180,
  creditsLayout: 'side', // 'side' | 'right' | 'corner' | 'banner' (playback/broadcast-fx.js)
  creditsAudio: 'mute', // 'mute' | 'keep' | 'lower' while the credits run fast
  // Breaks filled to the second (docs/design/19 §14): size each break to a length the pool can fill,
  // and let the end credits make up the difference (movies with a known credits start, by default).
  solveBreaks: true,
  creditsAbsorb: 'movies', // 'movies' | 'any' | 'never'
  // A format (core/formats.js, docs/design/20 C3): '' is Auto, the fields above as they are. A format
  // sets the fields above as a layer, plus its break shape and kids' rules below.
  format: '',
  breakShares: null, // relative break lengths, cycled; null splits evenly
  coldOpenMinutes: 0, // the first in-program break waits this long
  stationIdBreak: 'none', // 'last': the break after the program carries the station ID
  kidsBumpers: false, // "we'll be right back" bumpers on both sides of every break
  adLimitMinutesPerHour: 0, // kids' ad limit; 0 is none
  localSeconds: 0, // of the station-ID break, the station's own (local) time at its end
  // Skip black at the end of a file (docs/design/20 C11: where the program really ends, `contentEndS`).
  trimTail: true,
  // What a format may cut from a file whose parts analysis found (docs/design/20 C11, core/content-marks.js),
  // and in which order the fit makes time: cut pieces, the credits speed-up ('credits') and the program
  // speed-up ('speed'). 'time' cuts only when the slot needs time; 'always' cuts whenever the part is found.
  cutRecap: 'keep', // 'keep' | 'cut'
  cutTitles: 'keep', // 'keep' | 'shorten' | 'cut' (keeping the title card)
  titlesKeepSeconds: 10, // of the title sequence, when it is shortened
  cutCredits: 'auto', // 'auto' (the credits settings) | 'run' | 'cut' (to the last card)
  cutPostCredits: 'keep', // 'keep' | 'cut'
  cutCards: 'cut', // 'keep' | 'cut'
  cutWhen: 'time', // 'time' | 'always'
  cutOrder: 'cards,recap,credits,titles,speed',
});

export const CREDITS_ABSORB = ['movies', 'any', 'never'];

export const CREDITS_AUDIO = ['mute', 'keep', 'lower'];

export const FIT_STRATEGIES = ['auto', 'extend', 'trim'];
export const CREDITS_APPLIES = ['always', 'movies', 'fit', 'never'];
export const DEFAULT_FIT_DISCLAIMER = 'THIS PROGRAM HAS BEEN MODIFIED FROM ITS ORIGINAL VERSION. IT HAS BEEN FORMATTED TO RUN IN THE TIME ALLOTTED.';
export const DEFAULT_FIT_MOVIE_DISCLAIMER = 'THIS FILM HAS BEEN MODIFIED FROM ITS ORIGINAL VERSION. IT HAS BEEN FORMATTED FOR TELEVISION AND EDITED TO RUN IN THE TIME ALLOTTED.';

// A break shorter than this is held on the program's last frame instead of
// being filled (a few frames of rounding, not a real break).
export const MIN_FIT_BREAK_S = 1;
// Each spread break is at least this long, so a small amount of spare time
// becomes one break rather than several tiny ones.
const MIN_SPREAD_BREAK_S = 60;

/**
 * Clamps a value to a range, or returns a fallback when it isn't a number.
 * @param {*} v The value to read as a number.
 * @param {number} lo The smallest value allowed.
 * @param {number} hi The largest value allowed.
 * @param {number} fallback What to return when `v` isn't a finite number.
 * @returns {number} The clamped number, or the fallback.
 */
function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

/**
 * Whether a setting has a value (not null, undefined or an empty string).
 * @param {*} v The setting value.
 * @returns {boolean} True when the value was set.
 */
function given(v) {
  return v != null && v !== '';
}

/**
 * Clamps every field to a sane range so a hand-edited or half-saved config
 * can't produce a negative slot or a divide by zero.
 * @param {?object} raw The fit settings as stored (may be partial or missing).
 * @returns {object} A complete fit config with every field in range.
 */
export function normalizeFitConfig(raw) {
  const r = raw || {};
  const d = FIT_DEFAULTS;
  return {
    gridMinutes: [15, 60].includes(Number(r.gridMinutes)) ? Number(r.gridMinutes) : 30,
    strategy: FIT_STRATEGIES.includes(r.strategy) ? r.strategy : d.strategy,
    maxTrimMinutes: clampNum(r.maxTrimMinutes, 0, 30, d.maxTrimMinutes),
    maxSpeedupPct: clampNum(r.maxSpeedupPct, 0, 10, d.maxSpeedupPct),
    minBreakMinutesPerHalfHour: clampNum(r.minBreakMinutesPerHalfHour, 0, 15, d.minBreakMinutesPerHalfHour),
    breakPlacement: r.breakPlacement === 'end' ? 'end' : 'spread',
    breaksPerHalfHour: Math.round(clampNum(r.breaksPerHalfHour, 1, 6, d.breaksPerHalfHour)),
    minProgramMinutes: clampNum(r.minProgramMinutes, 0, 60, d.minProgramMinutes),
    fill: r.fill === 'placeholders' || r.fill === 'fillers' ? r.fill : 'pool',
    placeholders: r.placeholders !== false,
    placeholderSpotSeconds: clampNum(r.placeholderSpotSeconds, 5, 120, d.placeholderSpotSeconds),
    placeholderBumperSeconds: clampNum(r.placeholderBumperSeconds, 0, 30, d.placeholderBumperSeconds),
    bumpers: r.bumpers !== false,
    disclaimer: r.disclaimer !== false,
    disclaimerText: typeof r.disclaimerText === 'string' ? r.disclaimerText.trim() : '',
    creditsApplies: CREDITS_APPLIES.includes(r.creditsApplies) ? r.creditsApplies : d.creditsApplies,
    creditsRate: clampNum(r.creditsRate, 1, 8, d.creditsRate),
    creditsLeadSeconds: clampNum(r.creditsLeadSeconds, 0, 1200, d.creditsLeadSeconds),
    creditsMaxSqueezeSeconds: clampNum(r.creditsMaxSqueezeSeconds, 0, 1800, d.creditsMaxSqueezeSeconds),
    creditsLayout: ['side', 'right', 'corner', 'banner'].includes(r.creditsLayout) ? r.creditsLayout : d.creditsLayout,
    creditsAudio: CREDITS_AUDIO.includes(r.creditsAudio) ? r.creditsAudio : d.creditsAudio,
    solveBreaks: r.solveBreaks !== false,
    creditsAbsorb: CREDITS_ABSORB.includes(r.creditsAbsorb) ? r.creditsAbsorb : d.creditsAbsorb,
    format: typeof r.format === 'string' && r.format !== 'auto' ? r.format : '',
    breakShares: Array.isArray(r.breakShares) && r.breakShares.length && r.breakShares.every((n) => Number(n) > 0)
      ? r.breakShares.slice(0, 12).map(Number) : null,
    coldOpenMinutes: clampNum(r.coldOpenMinutes, 0, 15, 0),
    stationIdBreak: r.stationIdBreak === 'last' ? 'last' : 'none',
    kidsBumpers: r.kidsBumpers === true,
    adLimitMinutesPerHour: clampNum(r.adLimitMinutesPerHour, 0, 30, 0),
    localSeconds: clampNum(r.localSeconds, 0, 300, 0),
    trimTail: r.trimTail !== false,
    cutRecap: r.cutRecap === 'cut' ? 'cut' : 'keep',
    cutTitles: ['shorten', 'cut'].includes(r.cutTitles) ? r.cutTitles : 'keep',
    titlesKeepSeconds: clampNum(r.titlesKeepSeconds, 0, 120, d.titlesKeepSeconds),
    cutCredits: ['run', 'cut'].includes(r.cutCredits) ? r.cutCredits : 'auto',
    cutPostCredits: r.cutPostCredits === 'cut' ? 'cut' : 'keep',
    cutCards: r.cutCards === 'keep' ? 'keep' : 'cut',
    cutWhen: r.cutWhen === 'always' ? 'always' : 'time',
    cutOrder: normalizeCutOrder(r.cutOrder) || d.cutOrder,
  };
}

/**
 * A channel's END CREDITS settings (ch.creditsSpeedup) with a schedule block's
 * own (block.creditsSpeedup, its SETTINGS panel) laid over them, field by
 * field; a block can switch the speed-up on or off for its hours.
 * @param {?object} ch The channel.
 * @param {?object} [block] The schedule block airing, or null.
 * @returns {?object} The merged settings, or null when neither sets any.
 */
export function creditsSettingsFor(ch, block) {
  const base = ch && ch.creditsSpeedup;
  const own = block && block.creditsSpeedup;
  if (!own) return base || null;
  const merged = { ...(base || {}) };
  for (const [key, value] of Object.entries(own)) if (given(value)) merged[key] = value;
  return merged;
}

/**
 * The box-wide settings (S.config.programFit) with a channel's own
 * (ch.programFit) and then the airing block's own (block.programFit) laid over
 * them, or null when fitting is off there. programFit.mode: 'on' | 'off' |
 * unset (follow the level above). For the credits fields, the END CREDITS
 * settings (creditsSettingsFor, while on) sit between the channel's and the
 * box's: block.programFit, ch.programFit, END CREDITS, then the box.
 * @param {?object} ch The channel.
 * @param {?object} [block] The schedule block airing, or null.
 * @returns {?object} The normalized fit config, or null when fitting is off.
 */
export function fitConfigFor(ch, block) {
  if (!ch) return null;
  const box = (S.config && S.config.programFit) || {};
  const own = ch.programFit || {};
  const blockOwn = (block && block.programFit) || {};
  const mode = blockOwn.mode === 'on' || blockOwn.mode === 'off' ? blockOwn.mode : own.mode;
  if (mode === 'off') return null;
  if (mode !== 'on' && !box.enabled) return null;
  const credits = creditsSettingsFor(ch, block);
  const cs = credits && credits.enabled ? credits : {};
  // The format picked by the block, else the channel, else the box: a layer between their own
  // values and the box's (docs/design/20 C3). Auto (none) adds nothing.
  const formatId = given(blockOwn.format) ? blockOwn.format : (given(own.format) ? own.format : box.format);
  const fromFormat = formatFitFields(formatById(formatId, S.config));
  const fromCredits = {
    creditsRate: cs.rate, creditsLeadSeconds: cs.leadSeconds, creditsApplies: cs.applies, creditsMaxSqueezeSeconds: cs.maxSqueezeSeconds,
    creditsAudio: cs.audio,
  };
  const merged = {};
  for (const key of Object.keys(FIT_DEFAULTS)) {
    if (given(blockOwn[key])) merged[key] = blockOwn[key];
    else if (given(own[key])) merged[key] = own[key];
    else if (given(fromFormat[key])) merged[key] = fromFormat[key];
    else if (given(fromCredits[key])) merged[key] = fromCredits[key];
    else merged[key] = given(box[key]) ? box[key] : FIT_DEFAULTS[key];
  }
  // How far a spread break may move to a fade, for this channel and block (PROGRAMMING › AD BREAKS).
  return { ...normalizeFitConfig(merged), snapWindowMs: fadeSnapWindowMs(S.config, { ch, block: block || null }) };
}

/**
 * A file's length in seconds, or 0 when it is missing or not a positive number.
 * @param {?object} file The playlist file.
 * @returns {number} The duration in seconds.
 */
function fileDurationS(file) {
  const d = Number(file && file.duration);
  return Number.isFinite(d) && d > 0 ? d : 0;
}

/**
 * Whether a file is tagged as a movie (its content-type facet).
 * @param {?object} file The playlist file.
 * @returns {boolean} True for a movie.
 */
function isMovie(file) {
  return !!(file && file.facets && file.facets.contentType === 'movie');
}

/**
 * Where a spread layout's n-1 in-program breaks go, in seconds of the
 * program (before its credits): even points, each moved to a nearby fade to
 * black while PROGRAMMING › AD BREAKS › "Line up mid-show breaks with
 * fades" is on (core/fades.js). A point with no fade in reach keeps its even
 * spot; one crowded out by its neighbour is dropped, and its time goes to the
 * break after the program.
 * @param {object} file The playlist file (its fades are read).
 * @param {number} body Seconds of program before the credits.
 * @param {number} n How many breaks the slot gets in all (n-1 fall inside the program).
 * @param {?number} [snapWindowMs] The channel's and block's fade window (fitConfigFor); unset reads the box's.
 * @param {number} [coldS=0] A format's cold open: the first break waits this long, the rest share what's left.
 * @returns {Array<number>} The break points, in seconds of the program.
 */
function spreadBreakPoints(file, body, n, snapWindowMs, coldS = 0) {
  const even = [];
  if (coldS > 0 && n > 1 && coldS < body / 2) {
    for (let k = 1; k < n; k++) even.push(coldS + ((body - coldS) * (k - 1)) / (n - 1));
  } else {
    for (let k = 1; k < n; k++) even.push((body * k) / n);
  }
  const windowMs = even.length ? (snapWindowMs != null ? snapWindowMs : fadeSnapWindowMs(S.config)) : 0;
  const fades = windowMs ? fadesOf(file) : null;
  if (!fades) return even;
  return snapOffsetsToFades(even.map((s) => s * 1000), fades, windowMs)
    .filter((ms) => ms != null && ms > 0 && ms < body * 1000)
    .map((ms) => ms / 1000);
}

/**
 * Where a file's program really ends (`contentEndS`, found by analysis), when that is a little before the
 * end of the file: trailing black, at most five minutes of it. Only for a whole file (a part of a file
 * has its own out point).
 * @param {object} file The playlist entry.
 * @param {number} full The file's length, in seconds.
 * @returns {?number} The end in seconds, or null to use the whole file.
 */
export function contentEndOf(file, full) {
  if (!file || file.outS != null) return null;
  const end = Number(file.contentEndS);
  return Number.isFinite(end) && end > 0 && end < full && full - end <= 300 ? end : null;
}

/**
 * A title's own act breaks (`file.actBreaks`, seconds into the entry), sorted, inside the program body
 * and at least a minute apart; null when it has none.
 * @param {object} file The playlist entry.
 * @param {number} body Seconds of program before the credits.
 * @returns {?Array<number>} The act breaks, or null.
 */
export function actBreaksOf(file, body) {
  const raw = file && Array.isArray(file.actBreaks) ? file.actBreaks : null;
  if (!raw || !raw.length) return null;
  const out = [];
  raw.map(Number).filter((t) => Number.isFinite(t) && t >= 30 && t <= body - 30).sort((a, b) => a - b)
    .forEach((t) => { if (!out.length || t - out[out.length - 1] >= 60) out.push(t); });
  return out.length ? out : null;
}

/**
 * Whether a file's end credits may make up the seconds a pool-sized break needs (PROGRAMMING › FIT & FORMATS
 * SLOTS › "Let end credits make up the last seconds"): its credits start must be known (typed on the
 * file or found), not the channel's default lead.
 * @param {object} file The playlist file.
 * @param {object} cfg The normalized fit config.
 * @param {number} leadUsed The credits length the plan uses, in seconds (0 when none).
 * @returns {boolean} True when they may.
 */
function creditsAbsorbs(file, cfg, leadUsed) {
  if (!(leadUsed > 0) || cfg.creditsAbsorb === 'never') return false;
  const known = (file.creditsLeadS != null && file.creditsLeadS !== '') || !!foundCreditsLead(file, S.config);
  return known && (cfg.creditsAbsorb === 'any' || isMovie(file));
}

/**
 * Sizes a slot's breaks to lengths the pool can fill (docs/design/19 §14). Each break moves to the
 * nearest fillable length; the program takes up the difference, never running slower than real time:
 * a break made longer is paid for by speeding the credits (when allowed), then the program, within
 * their limits; a break made shorter first undoes program speed-up, then credits speed-up. A break that
 * can't move within what's left keeps its length (exact fill then reports the gap).
 * @param {Array<number>} lengths The breaks' lengths, in seconds (the last one takes what's left).
 * @param {Array<number>} reach Fillable lengths in ms, ascending.
 * @param {object} room How many seconds each side can give or take: `creditsUp`, `creditsDown`,
 *   `compressUp`, `compressDown`.
 * @param {?Array<number>} [lastReach] Fillable lengths for the last break, when it differs (it carries a
 *   station ID); defaults to `reach`.
 * @returns {?{lengths: Array<number>, credits: number, compress: number}} The new lengths and the change
 *   to credits and program squeeze (seconds), or null when nothing moved.
 */
export function sizeBreaksToPool(lengths, reach, room, lastReach = null) {
  const up = Math.max(0, room.creditsUp) + Math.max(0, room.compressUp);
  const down = Math.max(0, room.compressDown) + Math.max(0, room.creditsDown);
  const nearest = (ms, list) => {
    let lo = 0;
    let hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid] < ms) lo = mid + 1; else hi = mid;
    }
    return { above: list[lo] >= ms ? list[lo] : null, below: list[lo] <= ms ? list[lo] : (lo > 0 ? list[lo - 1] : null) };
  };
  let delta = 0; // seconds of break added (positive) or taken away (negative) so far
  let moved = false;
  const out = lengths.map((len, i) => {
    if (!(len > 0)) return len;
    const list = i === lengths.length - 1 && lastReach && lastReach.length ? lastReach : reach;
    const { above, below } = nearest(len * 1000, list);
    const options = [above, below].filter((r) => r != null && r > 0).map((r) => r / 1000 - len)
      .filter((d) => delta + d <= up + 1e-9 && delta + d >= -down - 1e-9)
      .sort((a, b) => Math.abs(a) - Math.abs(b));
    if (!options.length || Math.abs(options[0]) < 1e-6) return len;
    delta += options[0];
    moved = true;
    return len + options[0];
  });
  if (!moved) return null;
  let credits = 0;
  let compress = 0;
  if (delta > 0) {
    credits = Math.min(delta, Math.max(0, room.creditsUp));
    compress = delta - credits;
  } else if (delta < 0) {
    compress = -Math.min(-delta, Math.max(0, room.compressDown));
    credits = delta - compress;
  }
  return { lengths: out, credits, compress };
}

/**
 * The plan for one program starting cursorS seconds into a grid-aligned loop.
 * Returns null when the file airs as is: zero length, or shorter than
 * minProgramMinutes (a run of shorts is fitted as a group, by whichever full
 * program follows it; the loop's last file is always fitted so the loop
 * itself lasts a whole number of grid slots).
 * @param {object} file The playlist file.
 * @param {number} cursorS Seconds into the loop where the program starts.
 * @param {boolean} isLast Whether this is the loop's last file with a length.
 * @param {object} cfg The normalized fit config (fitConfigFor).
 * @param {?Array<number>} [reach] Break lengths the pool can fill exactly, in ms, ascending
 *   (fitBreakReach); with it, each break is sized to one of them (sizeBreaksToPool).
 * @returns {?object} The plan (slotS, contentS, airS, mode, trimmed, savedS, rates, creditsAtS, breakS and segments), or null.
 */
export function planFit(file, cursorS, isLast, cfg, reach = null) {
  const full = fileDurationS(file);
  if (full <= 0) return null;
  if (!isLast && full < cfg.minProgramMinutes * 60) return null;
  // Black at the end of the file isn't program: the slot ends where the program does (contentEndOf).
  const endS = cfg.trimTail ? contentEndOf(file, full) : null;
  const d = endS != null ? endS : full;
  const tailCut = full - d;
  const grid = cfg.gridMinutes * 60;
  const usable = 1 - cfg.minBreakMinutesPerHalfHour / 30;
  // What the format may cut (docs/design/20 C11): none for a file with no marks.
  const pieces = cutPieces(file, d, cfg);
  const creditsCut = cfg.cutCredits === 'cut' && pieces.some((p) => p.kind === 'credits');
  const tag = markOf(file, 'tag');

  // A lead typed for the file, else where its credits were found (FIND FADES), else the setting.
  const leadRaw = file.creditsLeadS != null && file.creditsLeadS !== '' ? Number(file.creditsLeadS) : (foundCreditsLead(file, S.config) || cfg.creditsLeadSeconds);
  // The lead is counted from the end of the file; the trimmed tail isn't part of the credits.
  let lead = Math.min(Math.max(0, (Number.isFinite(leadRaw) ? leadRaw : 0) - tailCut), d / 2);
  // The tag is never sped up with the credits.
  if (tag && tag.endS < d && d - tag.endS < lead) lead = d - tag.endS;
  const creditsOk = cfg.creditsApplies !== 'never' && lead > 0 && cfg.creditsRate > 1
    && (cfg.creditsApplies !== 'movies' || isMovie(file)) && cfg.cutCredits !== 'run' && !creditsCut;
  const leadUsed = creditsOk ? lead : 0;
  const body = d - leadUsed;
  const always = cfg.cutWhen === 'always' ? pieces : [];
  const optional = cfg.cutWhen === 'always' ? [] : pieces;
  // The program with a set of pieces cut: how much is left of the body and the credits, and how much
  // the credits and the program could still be squeezed.
  const cutIn = (cuts, a, b) => cuts.reduce((sum, p) => sum + Math.max(0, Math.min(b, p.to) - Math.max(a, p.from)), 0);
  const state = (cuts) => {
    const bodyKept = cuts.length ? body - cutIn(cuts, 0, body) : body;
    const leadKept = cuts.length ? leadUsed - cutIn(cuts, body, d) : leadUsed;
    const creditsMax = creditsOk ? Math.min(leadKept * (1 - 1 / cfg.creditsRate), cfg.creditsMaxSqueezeSeconds) : 0;
    // 'always'/'movies': the credits are squeezed whether or not the fit needs it.
    const forced = creditsOk && cfg.creditsApplies !== 'fit' ? creditsMax : 0;
    const compressMax = bodyKept * (1 - 1 / (1 + cfg.maxSpeedupPct / 100));
    const air0 = cuts.length ? bodyKept + leadKept - forced : d - forced;
    return { bodyKept, leadKept, creditsMax, forced, compressMax, air0 };
  };
  const base = state(always);

  let upEnd = Math.ceil((cursorS + base.air0 / usable) / grid - 1e-9) * grid;
  if (upEnd <= cursorS) upEnd += grid;
  const upSlot = upEnd - cursorS;
  const downSlot = upSlot - grid;
  const trimNeeded = base.air0 - downSlot * usable;
  const extendFill = upSlot * usable - base.air0;
  // Shortening works through the format's order: cut pieces (whole), squeeze the credits, speed up the
  // program, until the program fits the shorter slot.
  const shorten = () => {
    const cuts = always.slice();
    let st = base;
    let fromCredits = 0;
    let compress = 0;
    const needOf = () => st.air0 - downSlot * usable - fromCredits - compress;
    for (const item of String(cfg.cutOrder || FIT_DEFAULTS.cutOrder).split(',')) {
      const need = needOf();
      if (need <= 0) break;
      if (item === 'credits' && !creditsCut) {
        fromCredits += Math.min(need, st.creditsMax - st.forced - fromCredits);
      } else if (item === 'speed') {
        compress += need <= st.compressMax - compress + 1e-6 ? need : st.compressMax - compress;
      } else {
        const kinds = item === 'cards' ? ['cards', 'post'] : [item];
        optional.filter((p) => kinds.includes(p.kind) && !cuts.includes(p)).forEach((p) => {
          if (needOf() <= 0) return;
          cuts.push(p);
          st = state(cuts);
          fromCredits = Math.min(fromCredits, Math.max(0, st.creditsMax - st.forced));
          compress = Math.min(compress, st.compressMax);
        });
      }
    }
    return { cuts, st, fromCredits, compress, ok: needOf() <= 1e-6 };
  };
  const short = cfg.strategy !== 'extend' && downSlot > 0 && trimNeeded > 0 && trimNeeded <= cfg.maxTrimMinutes * 60 + 1e-6 ? shorten() : null;
  const canTrim = !!(short && short.ok);
  // 'auto' shortens only when that changes the program less than extending
  // would; 'trim' shortens whenever the caps allow it.
  const trim = canTrim && (cfg.strategy === 'trim' || trimNeeded < extendFill);

  const cuts = trim ? short.cuts : always;
  const st = trim ? short.st : base;
  const { bodyKept, leadKept, creditsMax, forced, compressMax } = st;
  let creditsSave = forced;
  let compressSave = 0;
  let slot = upSlot;
  if (trim) {
    slot = downSlot;
    creditsSave += short.fromCredits;
    compressSave = short.compress;
  }
  let rateCredits = creditsSave > 0 ? leadKept / (leadKept - creditsSave) : 1;
  let rateBody = compressSave > 0 ? bodyKept / (bodyKept - compressSave) : 1;
  let airS = bodyKept / rateBody + leadKept / rateCredits;
  let breakTotal = Math.max(0, slot - airS);

  // Break layout. 'spread' puts n-1 breaks inside the program at even points
  // and the last one after it (before the next program); 'end' puts all the
  // spare time after the program.
  let n = 1;
  const shares = cfg.breakShares;
  if (cfg.breakPlacement === 'spread') {
    // A format's shares give its break count per grid slot; otherwise the per-half-hour setting.
    n = shares ? Math.round(shares.length * slot / (cfg.gridMinutes * 60)) : Math.round((slot / 1800) * cfg.breaksPerHalfHour);
    n = Math.max(1, Math.min(Math.max(1, n), Math.floor(breakTotal / MIN_SPREAD_BREAK_S)));
  }
  // A title's own act breaks (TITLES › Act breaks, `file.actBreaks`): breaks go exactly there, as
  // many as fit with at least a minute each (the earliest first); no snapping, no cold-open rule.
  const acts = actBreaksOf(file, body);
  if (acts && cfg.breakPlacement === 'spread') n = Math.max(1, Math.min(acts.length + 1, Math.floor(breakTotal / MIN_SPREAD_BREAK_S)));
  const breakLen = Math.floor(breakTotal / n);
  let points = acts && cfg.breakPlacement === 'spread' ? acts.slice(0, n - 1) : spreadBreakPoints(file, body, n, cfg.snapWindowMs, (cfg.coldOpenMinutes || 0) * 60);
  // A break never falls inside what was cut (it moves to the cut's end) or inside the tag (it moves to
  // the tag's start, so the tag airs whole); two that land together are one.
  if (cuts.length || tag) {
    points = points.map((at) => {
      const inCut = cuts.find((p) => at > p.from && at < p.to);
      if (inCut) return inCut.to;
      return tag && at > tag.startS && at < tag.endS ? tag.startS : at;
    }).filter((at, i, list) => at > 0 && at < body && (i === 0 || at > list[i - 1] + 1));
  }
  // A format's breaks are its shares of the break time (cycled over a longer slot); the last one takes
  // what's left, as before.
  const shareTotal = shares ? Array.from({ length: n }, (_, i) => shares[i % shares.length]).reduce((a, b) => a + b, 0) : 0;
  let breakLens = points.map((_, i) => (shares ? Math.floor((breakTotal * shares[i % shares.length]) / shareTotal) : breakLen));
  if (reach && reach.length && cfg.solveBreaks && breakTotal > 0) {
    // The last break also carries a format's station ID, so it is sized with each ID length added.
    const idMs = cfg.stationIdBreak === 'last' && Array.isArray(reach.idMs) ? reach.idMs : null;
    const lastReach = idMs && idMs.length ? [...new Set(reach.flatMap((r) => idMs.map((dd) => r + dd)))].sort((a, b) => a - b) : null;
    const lastLen = breakTotal - breakLens.reduce((a, b) => a + b, 0);
    const sized = sizeBreaksToPool([...breakLens, lastLen], reach, {
      creditsUp: creditsAbsorbs(file, cfg, leadUsed) ? creditsMax - creditsSave : 0,
      creditsDown: creditsAbsorbs(file, cfg, leadUsed) ? creditsSave - forced : 0,
      compressUp: compressMax - compressSave,
      compressDown: compressSave,
    }, lastReach);
    if (sized) {
      creditsSave += sized.credits;
      compressSave += sized.compress;
      rateCredits = creditsSave > 0 ? leadKept / (leadKept - creditsSave) : 1;
      rateBody = compressSave > 0 ? bodyKept / (bodyKept - compressSave) : 1;
      airS = bodyKept / rateBody + leadKept / rateCredits;
      breakTotal = Math.max(0, slot - airS);
      breakLens = sized.lengths.slice(0, points.length);
    }
  }
  const segments = [];
  let air = 0;
  let content = 0;
  // Program from `content` up to `toContent`, skipping what was cut.
  const pushContent = (toContent, rate, kind = 'content') => {
    if (toContent <= content) return;
    const emit = (to) => {
      if (to <= content) return;
      const len = (to - content) / rate;
      segments.push({ kind, airStart: air, airEnd: air + len, contentStart: content, rate });
      air += len;
      content = to;
    };
    cuts.filter((p) => p.to > content && p.from < toContent).sort((a, b) => a.from - b.from).forEach((p) => {
      emit(Math.min(p.from, toContent));
      content = Math.max(content, Math.min(p.to, toContent));
    });
    emit(toContent);
    content = toContent;
  };
  // The kids' ad limit (a format's adLimitMinutesPerHour): the share of each break that may be ads.
  const adShare = cfg.adLimitMinutesPerHour > 0 && breakTotal > 0
    ? Math.min(1, (cfg.adLimitMinutesPerHour * 60 * (slot / 3600)) / breakTotal) : 1;
  const pushBreak = (len, index, last) => {
    if (len <= 0.001) return;
    const seg = { kind: 'break', airStart: air, airEnd: air + len, contentAt: content, index };
    if (adShare < 1) seg.adMaxS = len * adShare;
    // A format's station ID rides the break after the program, with the station's own (local) time
    // just before it.
    if (last && cfg.stationIdBreak === 'last') {
      seg.stationId = true;
      if (cfg.localSeconds > 0) seg.localS = Math.min(cfg.localSeconds, len / 2);
    }
    segments.push(seg);
    air += len;
  };
  points.forEach((at, i) => {
    pushContent(at, rateBody);
    pushBreak(breakLens[i], i);
  });
  pushContent(body, rateBody);
  if (leadUsed > 0) {
    if (cuts.length) pushContent(d, rateCredits, 'credits');
    else {
      const creditsSeg = { kind: 'credits', airStart: air, airEnd: air + leadUsed / rateCredits, contentStart: content, rate: rateCredits };
      segments.push(creditsSeg);
      air = creditsSeg.airEnd;
      content = d;
    }
  }
  // The last break takes whatever is left, so the segments end exactly on the slot.
  pushBreak(slot - air, points.length, true);

  const cutS = cuts.length ? cutIn(cuts, 0, d) : 0;
  const plan = {
    slotS: slot,
    contentS: d,
    airS,
    mode: trim ? 'trim' : 'extend',
    trimmed: trim || cutS > 0,
    savedS: cutS ? creditsSave + compressSave + cutS : creditsSave + compressSave,
    rateBody,
    rateCredits,
    creditsAtS: leadUsed > 0 ? body : null,
    breakS: breakTotal,
    segments,
  };
  // The file's own length, when the program ends before it (trailing black): plainFileEntry restores it.
  if (tailCut > 0) plan.fileS = full;
  // What was cut, in seconds of the file (only when something was).
  if (cuts.length) plan.cuts = cuts.map((p) => ({ kind: p.kind, from: p.from, to: p.to })).sort((a, b) => a.from - b.from);
  return plan;
}

/**
 * Where the airing is `airS` seconds into a fitted slot:
 *   { kind: 'content' | 'credits', contentS, rate, segAirEnd } or
 *   { kind: 'break', index, contentS (the frame the program stopped on), segAirStart, segAirEnd }.
 * @param {object} plan The file's fit plan (planFit).
 * @param {number} airS Seconds into the slot.
 * @returns {object} The segment in effect and the matching seconds into the video file.
 */
export function mapFitAir(plan, airS) {
  const segs = plan.segments;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (airS < s.airEnd || i === segs.length - 1) {
      if (s.kind === 'break') {
        const hit = { kind: 'break', index: s.index, contentS: s.contentAt, segAirStart: s.airStart, segAirEnd: s.airEnd };
        if (s.stationId) hit.stationId = true;
        if (s.adMaxS != null) hit.adMaxS = s.adMaxS;
        if (s.localS) hit.localS = s.localS;
        return hit;
      }
      const into = Math.max(0, airS - s.airStart);
      return {
        kind: s.kind, contentS: Math.min(plan.contentS, s.contentStart + into * s.rate),
        rate: s.rate, segAirStart: s.airStart, segAirEnd: s.airEnd,
      };
    }
  }
  return { kind: 'content', contentS: 0, rate: 1, segAirStart: 0, segAirEnd: 0 };
}

// The file list with every file swapped for its fitted copy. Cached per file
// array, thrown away whenever S.configGeneration moves on (CLAUDE.md, "Config
// mutation") or the settings differ, so an edit can never leave a stale fit
// on the air.
let fitCache = new WeakMap();
let fitCacheGen = -1;

/**
 * The file list with every file swapped for its fitted copy (a file that airs
 * as is stays the same object). Uses the per-array cache above.
 * @param {Array<object>} files The source's files.
 * @param {object} cfg The normalized fit config.
 * @param {?Array<number>} [reach] Fillable break lengths in ms (fitBreakReach), for sizing breaks.
 * @returns {Array<object>} The files as they air.
 */
export function fittedFiles(files, cfg, reach = null) {
  if (S.configGeneration !== fitCacheGen) {
    fitCache = new WeakMap();
    fitCacheGen = S.configGeneration;
  }
  const sig = JSON.stringify(cfg) + (reach ? `|reach:${reach.length}:${reach[reach.length - 1]}:${reach[Math.floor(reach.length / 2)]}` : '');
  const hit = fitCache.get(files);
  if (hit && hit.sig === sig) return hit.files;
  let lastIdx = -1;
  files.forEach((f, i) => { if (fileDurationS(f) > 0) lastIdx = i; });
  let cursor = 0;
  const out = files.map((f, i) => {
    const plan = planFit(f, cursor, i === lastIdx, cfg, reach);
    if (!plan) {
      cursor += fileDurationS(f);
      return f;
    }
    cursor += plan.slotS;
    return { ...f, duration: plan.slotS, fit: plan };
  });
  fitCache.set(files, { sig, files: out });
  return out;
}

/**
 * Floors an anchor to the grid in local time, so slot boundaries are the
 * clock's own :00 and :30.
 * @param {number} anchorMs The source's anchor, in ms.
 * @param {number} gridMinutes The grid size in minutes (15, 30 or 60).
 * @returns {number} The aligned anchor, in ms.
 */
export function alignToGrid(anchorMs, gridMinutes) {
  const d = new Date(anchorMs);
  d.setMinutes(Math.floor(d.getMinutes() / gridMinutes) * gridMinutes, 0, 0);
  return d.getTime();
}

/**
 * The source as it airs with fitting applied, or the source unchanged when
 * fitting is off for this channel (or for the block airing, source.block).
 * @param {object} ch The channel.
 * @param {?object} source The active source (files and anchor).
 * @returns {?object} A fitted copy of the source, or the source itself.
 */
export function applyFit(ch, source) {
  if (!source || !source.files || !source.files.length || !source.anchor) return source;
  const cfg = fitConfigFor(ch, source.block);
  if (!cfg) return source;
  const reach = cfg.solveBreaks && breakReachProvider ? breakReachProvider(ch, source.block || null, cfg) : null;
  return { ...source, files: fittedFiles(source.files, cfg, reach), anchor: alignToGrid(source.anchor, cfg.gridMinutes), fit: cfg };
}

// What lengths a channel's fitted breaks can be filled to exactly. The ad pool lives in
// core/interstitials.js, which imports this file, so it hands the function in at load
// (setBreakReachProvider) instead of this file importing it back.
let breakReachProvider = null;

/**
 * Sets the function that says which break lengths a channel's pool can fill (interstitials.js
 * fitBreakReach).
 * @param {?Function} fn (ch, block, cfg) => fillable lengths in ms, ascending, or null.
 */
export function setBreakReachProvider(fn) {
  breakReachProvider = typeof fn === 'function' ? fn : null;
}

/**
 * The END CREDITS speed-up (a channel's PROGRAMMING › END CREDITS, or a file's own
 * lead) for a file on a channel that is NOT fitted: { leadS, rate }, or null
 * when it doesn't apply. The break plan (interstitials.js planBreaks) puts it
 * in the schedule and broadcast-fx.js's scheduleCreditsSpeedup reads the same
 * answer, so the two can't disagree. leadS (seconds before the end where the
 * credits start) is the file's own value, else where its credits were found,
 * else the channel's lead; MAX TIME SAVED starts it later. A schedule block
 * airing can set its own (creditsSettingsFor).
 * @param {?object} ch The channel.
 * @param {object} file The playlist file.
 * @param {?object} [block] The schedule block airing, or null.
 * @returns {?object} `{ leadS, rate }`, or null.
 */
export function creditsSpeedupFor(ch, file, block) {
  const cfg = creditsSettingsFor(ch, block);
  let leadS = file.creditsLeadS != null ? file.creditsLeadS : (cfg && cfg.enabled ? (foundCreditsLead(file, S.config) || cfg.leadSeconds) : null);
  if (!leadS) return null;
  leadS = Number(leadS);
  if (!(leadS > 0)) return null;
  // WHEN IT APPLIES: 'fit' means only on a channel fitted to time slots.
  const applies = cfg && cfg.applies;
  if (applies === 'never' || applies === 'fit') return null;
  if (applies === 'movies' && !isMovie(file)) return null;
  const rate = (cfg && cfg.rate) || 3;
  const maxSqueezeS = cfg && Number(cfg.maxSqueezeSeconds);
  if (maxSqueezeS > 0 && rate > 1) leadS = Math.min(leadS, maxSqueezeS / (1 - 1 / rate));
  return { leadS, rate };
}

/**
 * Where a file's end credits start and whether they will be sped up, for the
 * TITLES editor to describe in words. Follows the same order as
 * creditsSpeedupFor and planFit: the file's own lead, else where its credits
 * were found, else the channel's default.
 *
 * `source` is 'never' (the file opts out with a lead of 0), 'file', 'found',
 * 'channel' or 'none' (nothing sets a start). `leadS` is seconds before the
 * end and `startS` the time into the file (null without a known length).
 * `applies` is false when the channel won't speed this file up anyway, and
 * `why` then says why in one sentence.
 * @param {?object} ch The channel the file airs on.
 * @param {object} file The playlist file.
 * @returns {{source: string, leadS: ?number, startS: ?number, applies: boolean, why: string, fitted: boolean}} The summary.
 */
export function creditsStartSummary(ch, file) {
  const duration = Number(file && file.duration) || 0;
  const cs = (ch && ch.creditsSpeedup) || {};
  const fitCfg = fitConfigFor(ch);
  const own = file.creditsLeadS;
  const result = (source, leadS, applies = true, why = '') => ({
    source, leadS, applies, why, fitted: !!fitCfg,
    startS: leadS != null && duration > 0 ? Math.max(0, duration - leadS) : null,
  });
  if (own != null && own !== '' && Number(own) === 0) return result('never', null, false, 'This title is set never to speed up.');

  let source = 'none';
  let leadS = null;
  if (own != null && own !== '' && Number(own) > 0) { source = 'file'; leadS = Number(own); }
  else if ((fitCfg || cs.enabled) && foundCreditsLead(file, S.config)) { source = 'found'; leadS = foundCreditsLead(file, S.config); }
  else if (fitCfg) { source = 'channel'; leadS = fitCfg.creditsLeadSeconds; }
  else if (cs.enabled && Number(cs.leadSeconds) > 0) { source = 'channel'; leadS = Number(cs.leadSeconds); }
  if (source === 'none') return result('none', null, false, 'This channel’s credits speed-up (PROGRAMMING › END CREDITS) is off, so nothing is sped up unless you set a time here.');

  const applies = fitCfg ? fitCfg.creditsApplies : (cs.applies || 'always');
  if (applies === 'never') return result(source, leadS, false, 'This channel’s credits speed-up (PROGRAMMING › END CREDITS) is set to Never.');
  if (applies === 'movies' && !isMovie(file)) return result(source, leadS, false, 'This channel only speeds up movies. Set Content type to Movie to include this title.');
  if (applies === 'fit' && !fitCfg) return result(source, leadS, false, 'This channel only speeds up credits to fit a time slot, and Fit to time slots is off.');
  return result(source, leadS, true, fitCfg && applies === 'fit' ? 'Sped up only when the program needs it to fit its time slot.' : '');
}

/**
 * The plain playlist entry behind a file as it airs: a fitted or break-planned
 * copy (resolveActiveSource's files) carries its air length in `duration` and
 * its plan in `fit`, neither of which belongs in channels.json. Anything that
 * copies an airing's files into config goes through this first.
 * @param {?object} file The file as it airs.
 * @returns {?object} The file without its plan and with its real duration, or the file itself when it has no plan.
 */
export function plainFileEntry(file) {
  if (file && !file.fit && typeof file.gridNew === 'boolean') {
    // A grid airing's NEW mark (core/grid.js) is the airing's, not the file's.
    const { gridNew, ...plain } = file;
    void gridNew;
    return plain;
  }
  if (!file || !file.fit) return file;
  const { fit, gridNew, ...rest } = file;
  void gridNew;
  // The file's own length: its plan's content ends early when black at the end was skipped.
  return { ...rest, duration: fit.fileS != null ? fit.fileS : fit.contentS };
}

/**
 * What the program's sound does while its credits run fast: the channel's END
 * CREDITS choice (when that panel is on), else the fit settings when the
 * channel is fitted, else mute. The block airing's own settings come first.
 * @param {?object} ch The channel.
 * @param {?object} [block] The schedule block airing, or null.
 * @returns {string} 'mute', 'keep' or 'lower'.
 */
export function creditsAudioFor(ch, block) {
  const cs = creditsSettingsFor(ch, block);
  if (cs && cs.enabled && CREDITS_AUDIO.includes(cs.audio)) return cs.audio;
  const cfg = fitConfigFor(ch, block);
  return cfg ? cfg.creditsAudio : 'mute';
}

/**
 * The seconds into the video file a position from computeSourcePosition
 * means: its fitted content offset when the file is fitted, else its offset,
 * plus the file's in point when it airs only part of the video (segmentStartS).
 * @param {?object} pos A position from computeSourcePosition.
 * @returns {number} Seconds into the video file.
 */
export function seekOffsetOf(pos) {
  if (!pos) return 0;
  return (pos.contentOffset != null ? pos.contentOffset : pos.offset) + segmentStartS(pos.file);
}

/**
 * Where a playlist entry starts in its video file, in seconds: its in point (`inS`) when it airs only
 * part of the file (a story out of a two-story episode, docs/design/20 C12.1), else 0. The entry's
 * `duration` is then the part's length (out point minus in point), so the schedule needs nothing else.
 * @param {?object} file The playlist entry.
 * @returns {number} The in point in seconds (0 for a whole file).
 */
export function segmentStartS(file) {
  const v = Number(file && file.inS);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * A playlist entry for part of a video file: the same file with an in and an out point, its duration
 * the part's length. Credits found for the whole file don't apply to a part.
 * @param {object} file The whole file's entry.
 * @param {number} inS Where the part starts, in seconds.
 * @param {number} outS Where it ends, in seconds.
 * @returns {object} The part's entry.
 */
export function segmentEntry(file, inS, outS) {
  const start = Math.max(0, Number(inS) || 0);
  const end = Math.max(start + 1, Number(outS) || start + 1);
  const { creditsFound, ...rest } = file || {};
  void creditsFound;
  return { ...rest, inS: start, outS: end, duration: end - start };
}

/**
 * The playback rate the program runs at for a position (1 unless fitted).
 * @param {?object} pos A position from computeSourcePosition.
 * @returns {number} The playback rate.
 */
export function playbackRateOf(pos) {
  return pos && pos.fitAt && pos.fitAt.kind !== 'break' ? pos.fitAt.rate : 1;
}

/**
 * The disclaimer card text for a fitted program, or null when nothing was cut.
 * @param {?object} cfg The channel's fit config.
 * @param {?object} file The fitted file.
 * @returns {string|null} The disclaimer text in capitals, or null.
 */
export function fitDisclaimerFor(cfg, file) {
  if (!cfg || !cfg.disclaimer || !file || !file.fit || !file.fit.trimmed) return null;
  if (cfg.disclaimerText) return cfg.disclaimerText.toUpperCase();
  return isMovie(file) ? DEFAULT_FIT_MOVIE_DISCLAIMER : DEFAULT_FIT_DISCLAIMER;
}
