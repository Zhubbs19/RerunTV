// Formats (docs/design/20 C3): a named slot type, the way a station's "clock" laid out a half hour.
// A format is a layer of fit-to-time-slot settings (core/fit.js fitConfigFor puts it between a
// channel's own values and the box's) plus the shape of its breaks:
//   - how long the slot is and how much of it is program (programMinutes, what that era aired);
//   - how far a longer episode may be trimmed or sped up to fit (the era's "time compression");
//   - how many breaks, and their relative lengths (breakShares; the last is after the program);
//   - a cold open the first break waits for;
//   - which break carries the station ID, and how much of it is local time;
//   - the end-credits treatment;
//   - kids' rules: "we'll be right back" bumpers around every break, and the kids' ad limit;
//   - what it cuts from an episode whose parts analysis found (docs/design/20 C11): the recap, the title
//     sequence (shortened or cut), a scene after the credits, the trailing cards. Unset follows the
//     channel's own cut settings.
// "Auto" is no format at all: the channel's fit settings exactly as they are, so a fitted channel
// that never picks a format plans as it always has. Pure: no DOM, no state.

// The era's program length in a half-hour and an hour slot, from US network practice
// (docs/design/20 A2), and how many minutes of commercials an hour that implies.
import { normalizeCutOrder } from './content-marks.js';

const ERAS = [
  { era: '1960s', year: 1965, half: 25.5, hour: 51 },
  { era: '1970s', year: 1975, half: 24, hour: 48 },
  { era: '1980s', year: 1985, half: 24, hour: 48 },
  { era: '1990s', year: 1995, half: 22, hour: 44 },
  { era: '2000s', year: 2005, half: 21, hour: 42 },
  { era: '2010s', year: 2015, half: 21, hour: 42 },
];

// The credits treatments a format can ask for, and the fit settings each one means.
export const CREDITS_TREATMENTS = [
  ['speedUp', 'Speed up only when the slot needs the time', { creditsApplies: 'fit' }],
  ['squeeze', 'Squeezed with a promo for what’s next, always', { creditsApplies: 'always', creditsLayout: 'side' }],
  ['run', 'Run as they are', { creditsApplies: 'never' }],
];

// The cut settings a format may set (core/fit.js FIT_DEFAULTS), with the choices for each and a
// phrase for the format's summary. A format that leaves one unset follows the channel's own setting.
export const FORMAT_CUTS = [
  ['cutRecap', 'Recap', [['cut', 'Cut']], { cut: 'cuts the recap' }],
  ['cutTitles', 'Title sequence', [['shorten', 'Shorten'], ['cut', 'Cut to the title card'], ['keep', 'Keep']], { shorten: 'shortens the titles', cut: 'cuts the titles' }],
  ['cutPostCredits', 'Scene after the credits', [['cut', 'Cut'], ['keep', 'Keep']], { cut: 'cuts the scene after the credits' }],
  ['cutCards', 'Trailing cards', [['cut', 'Cut'], ['keep', 'Keep']], {}],
];

/**
 * A built-in format.
 * @param {object} f The format's fields (see the file header).
 * @returns {object} The format, frozen.
 */
function builtIn(f) {
  return Object.freeze({ builtIn: true, coldOpenMinutes: 0, stationIdBreak: 'last', localSeconds: 60, credits: 'speedUp', kidsBumpers: false, adLimitMinutesPerHour: 0, ...f });
}

/**
 * The time-compression limits for an era's program length in a slot: up to a third of the era's break
 * time may be taken back from a longer episode, and at least half of the era's break time stays breaks.
 * @param {number} slotMinutes The slot length.
 * @param {number} programMinutes The era's program length in it.
 * @returns {object} `maxTrimMinutes`, `minBreakMinutesPerHalfHour`.
 */
function eraLimits(slotMinutes, programMinutes) {
  const breaks = slotMinutes - programMinutes;
  return {
    maxTrimMinutes: Math.round(breaks / 3 * 2) / 2,
    minBreakMinutesPerHalfHour: Math.round((breaks / 2) / (slotMinutes / 30) * 2) / 2,
  };
}

// The built-in US formats (docs/design/20 Q2: US practice first; UK and European patterns come later
// as a separate pack, which this data shape already allows).
export const BUILT_IN_FORMATS = Object.freeze([
  ...ERAS.map((e) => builtIn({
    id: `sitcom-${e.era}`, label: `Sitcom, ${e.era}`, type: 'sitcom', era: e.era, year: e.year,
    slotMinutes: 30, programMinutes: e.half, gridMinutes: 30, breaksPerHalfHour: 3, breakShares: [2, 2.5, 1.5],
    coldOpenMinutes: e.year >= 1980 ? 2 : 0, maxSpeedupPct: e.year >= 2000 ? 5 : 3, ...eraLimits(30, e.half),
    credits: e.year >= 1995 ? 'squeeze' : 'speedUp',
  })),
  ...ERAS.map((e) => builtIn({
    id: `drama-${e.era}`, label: `Drama hour, ${e.era}`, type: 'drama', era: e.era, year: e.year,
    slotMinutes: 60, programMinutes: e.hour, gridMinutes: 60, breaksPerHalfHour: 3, breakShares: [2, 3, 3, 2, 2],
    coldOpenMinutes: e.year >= 1980 ? 3 : 0, maxSpeedupPct: e.year >= 2000 ? 5 : 3, ...eraLimits(60, e.hour),
    credits: e.year >= 1995 ? 'squeeze' : 'speedUp',
  })),
  ...[120, 150, 180].map((mins) => builtIn({
    id: `movie-${mins}`, label: `Movie, ${mins / 60} hour${mins > 60 ? 's' : ''}`, type: 'movie',
    slotMinutes: mins, programMinutes: Math.round(mins * 0.78), gridMinutes: 30, breaksPerHalfHour: 1, breakShares: null,
    maxSpeedupPct: 4, maxTrimMinutes: 6, minBreakMinutesPerHalfHour: 3, credits: 'squeeze',
  })),
  builtIn({
    id: 'news-half', label: 'News, half hour', type: 'news', slotMinutes: 30, programMinutes: 22, gridMinutes: 30,
    breaksPerHalfHour: 4, breakShares: [2, 2, 2, 2], maxSpeedupPct: 0, maxTrimMinutes: 0, minBreakMinutesPerHalfHour: 6, credits: 'run',
  }),
  ...ERAS.filter((e) => e.year >= 1975).map((e) => builtIn({
    id: `kids-${e.era}`, label: `Kids’ half hour, ${e.era}`, type: 'kids', era: e.era, year: e.year,
    slotMinutes: 30, programMinutes: e.year >= 1990 ? 23 : e.half, gridMinutes: 30, breaksPerHalfHour: 3, breakShares: [1, 1, 1],
    maxSpeedupPct: 3, ...eraLimits(30, e.year >= 1990 ? 23 : e.half), credits: 'speedUp',
    // "We'll be right back" bumpers on both sides of every break from 1974; the kids' ad limit
    // (12 minutes an hour on weekdays, 10.5 at weekends; 12 here) from 1990 (docs/design/20 Q5).
    kidsBumpers: e.year >= 1974, adLimitMinutesPerHour: e.year >= 1990 ? 12 : 0,
  })),
  builtIn({
    id: 'talk-hour', label: 'Talk show, hour', type: 'talk', slotMinutes: 60, programMinutes: 44, gridMinutes: 60,
    breaksPerHalfHour: 3, breakShares: [2, 2, 2, 2, 2, 2], maxSpeedupPct: 4, maxTrimMinutes: 4, minBreakMinutesPerHalfHour: 4, credits: 'squeeze',
  }),
  builtIn({
    id: 'game-show', label: 'Game show, half hour', type: 'game', slotMinutes: 30, programMinutes: 22, gridMinutes: 30,
    breaksPerHalfHour: 3, breakShares: [2, 2, 2], coldOpenMinutes: 1, maxSpeedupPct: 4, maxTrimMinutes: 2, minBreakMinutesPerHalfHour: 4, credits: 'squeeze',
  }),
  builtIn({
    id: 'music-video-hour', label: 'Music videos, hour', type: 'music', slotMinutes: 60, programMinutes: 48, gridMinutes: 60,
    breaksPerHalfHour: 2, breakShares: [1, 1, 1, 1], maxSpeedupPct: 0, maxTrimMinutes: 0, minBreakMinutesPerHalfHour: 3, credits: 'run', stationIdBreak: 'none',
  }),
  builtIn({
    id: 'cable-rerun', label: 'Cable rerun, 2010s', type: 'sitcom', era: '2010s', year: 2015,
    slotMinutes: 30, programMinutes: 19, gridMinutes: 30, breaksPerHalfHour: 4, breakShares: [2, 2, 3, 2],
    coldOpenMinutes: 2, maxSpeedupPct: 8, maxTrimMinutes: 4, minBreakMinutesPerHalfHour: 7, credits: 'squeeze',
    // Cable reruns cut the recap and ran a short theme to fit more ads in.
    cutRecap: 'cut', cutTitles: 'shorten', titlesKeepSeconds: 10,
  }),
]);

const FORMAT_TYPES = { sitcom: 'Sitcoms', drama: 'Dramas', movie: 'Movies', news: 'News', kids: 'Kids', talk: 'Talk', game: 'Game shows', music: 'Music' };

/**
 * The label for a format type, for grouping a list.
 * @param {string} type The type id.
 * @returns {string} Its label.
 */
export function formatTypeLabel(type) {
  return FORMAT_TYPES[type] || 'Other';
}

/**
 * Every format: the built-ins, then the user's own (config.formats), each with a known id.
 * @param {?object} config The config.
 * @returns {Array<object>} The formats.
 */
export function allFormats(config) {
  const own = config && Array.isArray(config.formats) ? config.formats.filter((f) => f && f.id && !BUILT_IN_FORMATS.some((b) => b.id === f.id)) : [];
  return [...BUILT_IN_FORMATS, ...own];
}

/**
 * A format by id, or null (Auto, or one that no longer exists).
 * @param {?string} id The format id; '' or 'auto' is Auto.
 * @param {?object} config The config.
 * @returns {?object} The format.
 */
export function formatById(id, config) {
  if (!id || id === 'auto') return null;
  return allFormats(config).find((f) => f.id === id) || null;
}

/**
 * The fit settings a format stands for (its layer in fitConfigFor). Only fields it sets.
 * @param {?object} format The format.
 * @returns {object} Fit fields: grid, limits, break count and shape, credits, kids' rules.
 */
export function formatFitFields(format) {
  if (!format) return {};
  const out = {
    gridMinutes: format.gridMinutes,
    maxTrimMinutes: format.maxTrimMinutes,
    maxSpeedupPct: format.maxSpeedupPct,
    minBreakMinutesPerHalfHour: format.minBreakMinutesPerHalfHour,
    breakPlacement: 'spread',
    breaksPerHalfHour: format.breaksPerHalfHour,
    breakShares: Array.isArray(format.breakShares) && format.breakShares.length ? format.breakShares.slice() : null,
    coldOpenMinutes: format.coldOpenMinutes || 0,
    stationIdBreak: format.stationIdBreak === 'none' ? 'none' : 'last',
    kidsBumpers: !!format.kidsBumpers,
    adLimitMinutesPerHour: Number(format.adLimitMinutesPerHour) || 0,
    localSeconds: format.stationIdBreak === 'none' ? 0 : Math.max(0, Number(format.localSeconds) || 0),
  };
  const credits = CREDITS_TREATMENTS.find(([id]) => id === format.credits);
  if (credits) Object.assign(out, credits[2]);
  if (format.kidsBumpers) out.bumpers = true;
  FORMAT_CUTS.forEach(([key]) => { if (format[key]) out[key] = format[key]; });
  if (normalizeCutOrder(format.cutOrder)) out.cutOrder = normalizeCutOrder(format.cutOrder);
  if (format.cutTitles === 'shorten' && Number(format.titlesKeepSeconds) >= 0) out.titlesKeepSeconds = Number(format.titlesKeepSeconds);
  Object.keys(out).forEach((k) => { if (out[k] === undefined) delete out[k]; });
  return out;
}

/**
 * A copy of a format the user can edit: a new id, not built in.
 * @param {object} format The format to copy.
 * @param {string} id The new id.
 * @returns {object} The copy.
 */
export function copyFormat(format, id) {
  const copy = JSON.parse(JSON.stringify(format));
  delete copy.builtIn;
  return { ...copy, id, label: `${format.label} (copy)` };
}

/**
 * A format's layout in a slot for drawing (the FORMATS page bar): program parts and breaks in order,
 * in minutes, from its program length and break shares.
 * @param {object} format The format.
 * @returns {Array<{kind: string, minutes: number, label: string}>} The parts.
 */
export function formatBar(format) {
  const breaks = Math.max(0, format.slotMinutes - format.programMinutes);
  const shares = Array.isArray(format.breakShares) && format.breakShares.length
    ? format.breakShares
    : Array.from({ length: Math.max(1, Math.round((format.slotMinutes / 30) * (format.breaksPerHalfHour || 1))) }, () => 1);
  const total = shares.reduce((a, b) => a + b, 0) || 1;
  // The planner's layout: one act before each break, the last break after the program; a cold
  // open is the first act, the others share the rest.
  const acts = shares.length;
  const cold = Math.min(format.coldOpenMinutes || 0, format.programMinutes / 2);
  const rest = acts > 1 && cold > 0 ? (format.programMinutes - cold) / (acts - 1) : format.programMinutes / acts;
  const parts = [];
  shares.forEach((share, i) => {
    const minutes = i === 0 && cold > 0 && acts > 1 ? cold : rest;
    parts.push({ kind: 'program', minutes, label: i === 0 && cold > 0 && acts > 1 ? 'Cold open' : `Act ${cold > 0 ? i : i + 1}` });
    parts.push({ kind: 'break', minutes: breaks * (share / total), label: i === shares.length - 1 && format.stationIdBreak !== 'none' ? 'Break + station ID' : 'Break' });
  });
  return parts;
}

// A cold open: a first act this short before the first break.
const COLD_OPEN_MAX_MIN = 5;

/**
 * A format measured from a recording (docs/design/20 C13): one episode's acts and the breaks the tape
 * aired between them, the way that station laid out its slot. Takes the first episode that has a break
 * after its last act (another act, or the end of the tape after ads), so the shape is whole; failing that,
 * the first with a break inside it, its last break taken as the average of the others.
 * @param {Array<object>} pieces The recording's pieces in time order (`startS`, `endS`, `use` or `kind`,
 *   program ones with `episode`).
 * @param {object} opts Options.
 * @param {string} opts.id The new format's id.
 * @param {string} [opts.label='From a recording'] Its name.
 * @param {number} [opts.durationS] The tape's length (the last break may run to its end).
 * @returns {?object} The format (a user format: no `builtIn`), or null when no episode has a break at all.
 */
export function formatFromRecording(pieces, { id, label = 'From a recording', durationS = null } = {}) {
  const list = (pieces || []).filter((p) => (p.use || p.kind) !== 'skip').slice().sort((a, b) => a.startS - b.startS);
  const isProgram = (p) => (p.use || p.kind) === 'program';
  const episodes = [...new Set(list.filter(isProgram).map((p) => p.episode ?? 0))];
  // Every episode, the ones whose last break is on the tape first; a tape that ends on its last act
  // still measures the breaks inside the episode, and the last one is taken as their average.
  for (const pass of ['whole', 'inside']) for (const ep of episodes) {
    const acts = list.filter((p) => isProgram(p) && (p.episode ?? 0) === ep);
    const last = acts[acts.length - 1];
    const next = list.find((p) => isProgram(p) && p.startS >= last.endS && (p.episode ?? 0) !== ep);
    // Where the episode's last break ends: the next episode, or the last ad on the tape.
    const adsAfter = list.filter((p) => !isProgram(p) && p.startS >= last.endS && (!next || p.endS <= next.startS));
    const tailEnd = next ? next.startS : (adsAfter.length ? Math.min(Number(durationS) || Infinity, adsAfter[adsAfter.length - 1].endS) : null);
    const hasTail = tailEnd != null && tailEnd - last.endS >= 10;
    const breaks = acts.slice(1).map((a, i) => a.startS - acts[i].endS).filter((s) => s >= 10);
    if (pass === 'whole' && !hasTail) continue;
    if (pass === 'inside' && !breaks.length) continue;
    breaks.push(hasTail ? tailEnd - last.endS : breaks.reduce((a, b) => a + b, 0) / breaks.length);
    const programS = acts.reduce((sum, a) => sum + (a.endS - a.startS), 0);
    const totalMin = (programS + breaks.reduce((a, b) => a + b, 0)) / 60;
    const slotMinutes = Math.max(30, Math.round(totalMin / 30) * 30);
    const programMinutes = Math.min(slotMinutes - 1, Math.round(programS / 30) / 2);
    const firstMin = (acts[0].endS - acts[0].startS) / 60;
    const halfHours = slotMinutes / 30;
    return {
      id, label, type: 'other', era: null, year: null,
      // An hour's breaks are one slot's: on a 30-minute grid the planner would run its shares twice.
      slotMinutes, programMinutes, gridMinutes: slotMinutes >= 60 ? 60 : 30,
      breaksPerHalfHour: Math.max(1, Math.round(breaks.length / halfHours)),
      breakShares: breaks.map((s) => Math.max(0.5, Math.round(s / 30) / 2)),
      coldOpenMinutes: acts.length > 1 && firstMin <= COLD_OPEN_MAX_MIN ? Math.round(firstMin * 2) / 2 : 0,
      maxSpeedupPct: 3, ...eraLimits(slotMinutes, programMinutes),
      stationIdBreak: 'last', localSeconds: 60, credits: 'speedUp', kidsBumpers: false, adLimitMinutesPerHour: 0,
      fromRecording: true,
    };
  }
  return null;
}

// ---------- A station's real format (docs/design/20 C13.3) ----------

// When in the day a tape was recorded, for keeping a station's break patterns apart: [id, label, the
// words in a tape's name that say it]. 'any' is a tape whose time isn't known.
export const DAYPARTS = [
  ['morning', 'Morning', /\b(morning|breakfast|a\.?m\.?)\b/i],
  ['daytime', 'Daytime', /\b(daytime|midday|lunchtime|soaps?)\b/i],
  ['afternoon', 'Afternoon', /\b(afternoon|after ?school|early fringe)\b/i],
  ['prime', 'Prime time', /\b(prime ?time|primetime|evening|night)\b/i],
  ['late', 'Late night', /\b(late ?night|late show)\b/i],
  ['overnight', 'Overnight', /\b(overnight|all ?night)\b/i],
  ['any', 'Any time', null],
];

/**
 * The daypart a tape's name says it is from ("Thursday night as aired" is prime time), or 'any'.
 * @param {string} text The tape's name (or path).
 * @returns {string} A DAYPARTS id.
 */
export function daypartOf(text) {
  const words = String(text || '').replace(/[._]+/g, ' ');
  // "Late night" and "overnight" before plain "night".
  for (const id of ['late', 'overnight', 'morning', 'daytime', 'afternoon', 'prime']) {
    const row = DAYPARTS.find(([d]) => d === id);
    if (row[2].test(words)) return id;
  }
  return 'any';
}

/**
 * A daypart's label.
 * @param {string} id A DAYPARTS id.
 * @returns {string} Its label.
 */
export function daypartLabel(id) {
  const row = DAYPARTS.find(([d]) => d === id);
  return row ? row[1] : 'Any time';
}

const round1 = (x) => Math.round(x * 10) / 10;

/**
 * The measured break pattern of each whole slot on a recording (a station's real format, C13.3): for
 * every episode whose last break is on the tape too, its acts' lengths and the breaks after each act, to
 * a tenth of a second. An episode cut off by the end of the tape isn't measured.
 * @param {Array<object>} pieces The recording's pieces in time order (`startS`, `endS`, `use` or `kind`,
 *   program ones with `episode`).
 * @param {object} [opts] Options.
 * @param {number} [opts.durationS] The tape's length (the last break may run to its end).
 * @returns {Array<{slotMinutes: number, programS: number, actsS: Array<number>, breaksS: Array<number>}>}
 *   One pattern a slot: `breaksS[i]` follows act `i`; the last follows the program.
 */
export function breakPatterns(pieces, { durationS = null } = {}) {
  const list = (pieces || []).filter((p) => (p.use || p.kind) !== 'skip').slice().sort((a, b) => a.startS - b.startS);
  const isProgram = (p) => (p.use || p.kind) === 'program';
  const episodes = [...new Set(list.filter(isProgram).map((p) => p.episode ?? 0))];
  const out = [];
  episodes.forEach((ep) => {
    const acts = list.filter((p) => isProgram(p) && (p.episode ?? 0) === ep);
    const last = acts[acts.length - 1];
    const next = list.find((p) => isProgram(p) && p.startS >= last.endS && (p.episode ?? 0) !== ep);
    const adsAfter = list.filter((p) => !isProgram(p) && p.startS >= last.endS && (!next || p.endS <= next.startS));
    const tailEnd = next ? next.startS : (adsAfter.length ? Math.min(Number(durationS) || Infinity, adsAfter[adsAfter.length - 1].endS) : null);
    if (tailEnd == null || tailEnd - last.endS < 10) return;
    const breaksS = [];
    const actsS = [];
    let act = 0;
    acts.forEach((a, i) => {
      act += a.endS - a.startS;
      const gap = i + 1 < acts.length ? acts[i + 1].startS - a.endS : tailEnd - a.endS;
      // Acts with no real break between them (a gap of black) are one act.
      if (i + 1 < acts.length && gap < 10) { act += gap; return; }
      actsS.push(act);
      breaksS.push(gap);
      act = 0;
    });
    const programS = actsS.reduce((x, y) => x + y, 0);
    const totalMin = (programS + breaksS.reduce((x, y) => x + y, 0)) / 60;
    out.push({ slotMinutes: Math.max(30, Math.round(totalMin / 30) * 30), programS: round1(programS), actsS: actsS.map(round1), breaksS: breaksS.map(round1) });
  });
  return out;
}

/**
 * A format "as recorded from this station" (C13.3): the average of a station's measured slots. The slot
 * length most of them share is kept, then the break count most of those have; each break's length, the
 * program and a cold open are averaged. Its break shares are the breaks' own lengths to the second, so a
 * slot with the same break time reproduces them exactly.
 * @param {Array<object>} patterns breakPatterns rows (a station's samples).
 * @param {object} opts Options.
 * @param {string} opts.id The new format's id.
 * @param {string} opts.label Its name.
 * @param {?string} [opts.station] The station's name, kept on the format.
 * @param {?string} [opts.daypart] The daypart it is for.
 * @param {?string} [opts.decade] The decade it is for ("1990s").
 * @returns {?object} The format (a user format), or null when there is nothing to measure.
 */
export function formatFromPatterns(patterns, { id, label, station = null, daypart = null, decade = null } = {}) {
  const rows = (patterns || []).filter((p) => p && Array.isArray(p.breaksS) && p.breaksS.length && p.programS > 0);
  if (!rows.length) return null;
  const mostCommon = (values) => {
    const counts = new Map();
    values.forEach((v) => counts.set(v, (counts.get(v) || 0) + 1));
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  };
  const slotMinutes = mostCommon(rows.map((p) => p.slotMinutes));
  const inSlot = rows.filter((p) => p.slotMinutes === slotMinutes);
  const count = mostCommon(inSlot.map((p) => p.breaksS.length));
  const used = inSlot.filter((p) => p.breaksS.length === count);
  const avg = (list) => list.reduce((a, b) => a + b, 0) / list.length;
  const breaksS = Array.from({ length: count }, (_, i) => Math.round(avg(used.map((p) => p.breaksS[i]))));
  const programS = avg(used.map((p) => p.programS));
  const firstS = avg(used.map((p) => p.actsS[0] || 0));
  const programMinutes = Math.min(slotMinutes - 1, Math.round((programS / 60) * 100) / 100);
  return {
    id, label, type: 'other', era: decade || null, year: decade ? Number(String(decade).slice(0, 4)) + 5 : null,
    slotMinutes, programMinutes, gridMinutes: slotMinutes >= 60 ? 60 : 30,
    breaksPerHalfHour: Math.max(1, Math.round(count / (slotMinutes / 30))),
    breakShares: breaksS.map((s) => Math.max(1, s) / 60),
    coldOpenMinutes: count > 1 && firstS / 60 <= COLD_OPEN_MAX_MIN ? Math.round(firstS) / 60 : 0,
    maxSpeedupPct: 3, ...eraLimits(slotMinutes, programMinutes),
    stationIdBreak: 'last', localSeconds: 60, credits: 'speedUp', kidsBumpers: false, adLimitMinutesPerHour: 0,
    fromRecording: true, fromStation: { station, daypart, decade, samples: used.length, breaksS },
  };
}
