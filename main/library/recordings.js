// Recordings in the importer (docs/design/20 C13): a tape or a rip with shows, commercials and bumpers
// back to back is imported as one file whose pieces are parts of it (an in and an out point each), so
// nothing has to be cut into files. The Splicer's cut logic (main/splicer/cuts.js) finds the pieces from
// the black-and-silence pass breakdetect.js already runs; this file sorts them, groups an episode's acts,
// and keeps ad memory (C13.2): every confirmed commercial's fingerprint, so the same ad on a later tape
// is recognised and not added to the pool again, a 15 s cut of a 30 s ad is linked to it as a version,
// and a sharper copy is offered. Bumpers and station IDs are remembered the same way under the station
// they belong to (station memory), so a later tape from that station is recognised by them: by their
// sound, and by their picture (a few frame hashes of each, the way show memory keeps a title sequence's
// picture), so a bumper with a new soundtrack still names its station. A promo can carry the show it is
// for (`promotes`).
//
// Pure apart from the fingerprint maths; the library service does the reading and the storing.
const { clipsFromCuts, edgeTrim, mergeBoundaries } = require('../splicer/cuts');
const { hashHasDetail, matchPair, packCodes, pictureShare, unpackCodes } = require('../media/fingerprint');

const STEP_S = 0.1;
// What a piece is, by its length: a bumper or ID, a commercial or promo, or part of a program. Bumpers
// stop short of 15 s, the shortest common ad length.
const BUMPER_MAX_S = 12;
const COMMERCIAL_MAX_S = 125;
// Pieces shorter than this between two cuts are dropped (a flash between fades).
const MIN_PIECE_S = 2;
// An ad's memory keeps at most this much of its sound.
const AD_PRINT_MAX_S = 60;
// How much of the shorter of two ads must match for them to be the same ad (or versions of it).
const SAME_AD_SHARE = 0.8;
const VERSION_SHARE = 0.5;
// A bumper's or ID's picture: at most this many frame hashes are kept, and this share of them must be
// in a piece's frames for it to be the same bumper by its picture.
const PICTURE_KEEP = 24;
const PICTURE_MATCH_SHARE = 0.6;
// Pieces up to this long are looked at by their picture (bumpers, IDs, short promos).
const PICTURE_MAX_S = 35;
// The name of a file that is a recording, not a show.
const RECORDING_NAME = /\b(tape|vhs|betamax|recording|recorded|broadcast|aired|off[ ._-]?air|as[ ._-]?aired|with[ ._-]?commercials|w[ ._-]?commercials)\b/i;

/**
 * What a piece is from its length.
 * @param {number} lengthS Seconds.
 * @returns {string} 'bumper', 'commercial' or 'program'.
 */
function kindOfLength(lengthS) {
  if (lengthS <= BUMPER_MAX_S) return 'bumper';
  if (lengthS <= COMMERCIAL_MAX_S) return 'commercial';
  return 'program';
}

/**
 * A recording's pieces from the black-and-silence pass: the Splicer's cuts, minus lead-in and run-out.
 * @param {object} pass `{ duration, black, silence }` (breakdetect.js), stretches as `{ start, end }` or `{ from, to }`.
 * @param {object} [opts] Options.
 * @param {number} [opts.minPieceS=MIN_PIECE_S] Shortest piece kept, seconds.
 * @returns {Array<object>} `{ startS, endS, lengthS, kind }` in time order.
 */
function piecesFromPass(pass, { minPieceS = MIN_PIECE_S } = {}) {
  const duration = Number(pass && pass.duration) || 0;
  if (!(duration > 0)) return [];
  // breakdetect.js reports stretches as { start, end }; the Splicer's cuts read { from, to }.
  const runs = (list) => (list || []).map((r) => ({ from: Number(r.from ?? r.start), to: Number(r.to ?? r.end) })).filter((r) => r.to > r.from);
  const signals = { black: runs(pass.black), silence: runs(pass.silence) };
  const cuts = mergeBoundaries(signals, duration, minPieceS);
  const edges = edgeTrim(signals.black, duration);
  const round = (x) => Math.round(x * 10) / 10;
  return clipsFromCuts(cuts, duration, { edges })
    .filter((c) => c.duration >= minPieceS)
    .map((c) => ({ startS: round(c.start), endS: round(c.end), lengthS: round(c.duration), kind: kindOfLength(c.duration) }));
}

/**
 * Whether a file's pieces look like a recording with ads: several ad-length pieces around program.
 * @param {Array<object>} pieces piecesFromPass.
 * @returns {boolean} True when it does.
 */
function looksLikeRecording(pieces) {
  const ads = pieces.filter((p) => p.kind !== 'program').length;
  const program = pieces.filter((p) => p.kind === 'program').length;
  return ads >= 3 && program >= 1;
}

/**
 * Whether a file's name says it is a recording.
 * @param {string} ref The file's path.
 * @returns {boolean} True when it does.
 */
function namedLikeRecording(ref) {
  return RECORDING_NAME.test(String(ref || '').replace(/[._]+/g, ' '));
}

/**
 * Groups a recording's program pieces into episodes: the acts between ad breaks belong together until
 * one starts with a show's title sequence, or the episode has run about as long as one does.
 * @param {Array<object>} pieces Pieces in time order; a program piece may carry `show` (a recognition,
 *   `how: 'theme'` when its title sequence is in it).
 * @param {object} [opts] Options.
 * @param {number} [opts.episodeS=1500] About how long an episode runs, seconds (its show's own when known).
 * @returns {Array<object>} The pieces, program ones with `episode` (0, 1, …) and `act` (1, 2, …).
 */
function groupEpisodes(pieces, { episodeS = 1500 } = {}) {
  let episode = -1;
  let act = 0;
  let run = 0;
  let show = null;
  return pieces.map((p) => {
    if (p.kind !== 'program') return p;
    const startsOne = (p.show && p.show.how === 'theme') || (p.show && p.show.how === 'episode' && show && p.show.name !== show)
      || episode < 0 || run + p.lengthS > episodeS * 1.25;
    if (startsOne) { episode += 1; act = 0; run = 0; }
    act += 1;
    run += p.lengthS;
    if (p.show) show = p.show.name;
    return { ...p, episode, act };
  });
}

/**
 * Lays each episode's recognition over all its acts (a show is usually recognised from one act: the one
 * with its title sequence, or the one its episode print falls in).
 * @param {Array<object>} pieces groupEpisodes output.
 * @returns {Array<object>} The pieces, every act of a recognised episode with its `show`.
 */
function spreadShows(pieces) {
  const byEpisode = new Map();
  pieces.forEach((p) => {
    if (p.kind !== 'program' || !p.show) return;
    const have = byEpisode.get(p.episode);
    // The most specific recognition wins: an exact episode over a theme over a folder.
    const rank = (s) => ({ episode: 3, theme: 2, credits: 2, picture: 2 }[s.how] || 1);
    if (!have || rank(p.show) > rank(have)) byEpisode.set(p.episode, p.show);
  });
  return pieces.map((p) => (p.kind === 'program' && !p.show && byEpisode.has(p.episode) ? { ...p, show: byEpisode.get(p.episode) } : p));
}

/**
 * A bumper's picture as station memory keeps it: its frame hashes with something in them (not black or
 * one colour), at most PICTURE_KEEP, spread evenly over the piece.
 * @param {?Array<string>} frames Frame hashes (16 hex digits each).
 * @returns {?Array<string>} The hashes kept, or null when none has detail.
 */
function pictureOf(frames) {
  const own = (Array.isArray(frames) ? frames : []).filter((h) => typeof h === 'string' && /^[0-9a-f]{16}$/.test(h) && hashHasDetail(h));
  if (!own.length) return null;
  if (own.length <= PICTURE_KEEP) return own;
  return Array.from({ length: PICTURE_KEEP }, (_, i) => own[Math.floor((i * own.length) / PICTURE_KEEP)]);
}

/**
 * The show a promo is for, as ad memory keeps it.
 * @param {*} show `{ profileId?, name }`, or a name.
 * @returns {?{profileId: ?string, name: string}} The show, or null.
 */
function promotedShow(show) {
  if (!show) return null;
  const name = String(typeof show === 'string' ? show : show.name || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!name) return null;
  return { profileId: typeof show === 'object' && show.profileId ? String(show.profileId).slice(0, 120) : null, name };
}

/**
 * An ad as ad memory keeps it.
 * @param {object} ad What is known: `{ id, codes (Uint16Array, the ad's own sound), lengthS, name?, file,
 *   startS, width?, kind? ('commercial' or 'bumper'), station? (whose bumper or ID it is), pictures? (a
 *   bumper's frame hashes), promotes? (the show a promo is for), now }`.
 * @returns {object} The memory row.
 */
function adRecord({
  id, codes, lengthS, name = null, file, startS = 0, width = null, kind = 'commercial', station = null, pictures = null, promotes = null, now = Date.now(),
}) {
  const print = codes.slice(0, Math.round(AD_PRINT_MAX_S / STEP_S));
  return {
    id, name: name ? String(name).slice(0, 200) : null, lengthS: Math.round(lengthS * 10) / 10,
    kind: kind === 'bumper' ? 'bumper' : 'commercial', station: stationName(station),
    print: packCodes(print), printS: Math.round(print.length * STEP_S * 10) / 10,
    copies: [{ file: String(file).slice(0, 500), startS, width: Number(width) || null, at: now }],
    versionOf: null, firstSeenAt: now,
    pictures: pictureOf(pictures), promotes: promotedShow(promotes),
  };
}

/**
 * The remembered bumper or ID a piece is by its picture (station memory): the row whose kept frames are
 * most in the piece's frames, PICTURE_MATCH_SHARE of them or more.
 * @param {?Array<string>} frames The piece's frame hashes.
 * @param {Array<object>} ads Ad memory rows (only those with `pictures` take part).
 * @returns {?{ad: object, how: 'picture', share: number}} The match, or null.
 */
function matchPicture(frames, ads) {
  if (!Array.isArray(frames) || !frames.length) return null;
  let best = null;
  for (const ad of ads || []) {
    if (!Array.isArray(ad.pictures) || !ad.pictures.length) continue;
    const share = pictureShare(frames, ad.pictures);
    if (share >= PICTURE_MATCH_SHARE && (!best || share > best.share)) best = { ad, how: 'picture', share: Math.round(share * 100) / 100 };
  }
  return best;
}

/**
 * The ad memory row a piece of sound is, if any: the same ad (nearly all of the shorter matches and
 * the lengths agree) or a version of it (half or more matches, the lengths differ).
 * @param {Uint16Array} codes The piece's sound.
 * @param {number} lengthS The piece's length.
 * @param {Array<object>} ads Ad memory rows.
 * @returns {?{ad: object, how: 'same'|'version', share: number}} The match, or null.
 */
function matchAd(codes, lengthS, ads) {
  let best = null;
  for (const ad of ads || []) {
    const runs = matchPair(codes, unpackCodes(ad.print), { minRunS: 3 });
    const matched = runs.reduce((sum, r) => sum + (r.bEnd - r.bStart), 0);
    const shorter = Math.max(1, Math.min(lengthS, ad.printS || ad.lengthS));
    const share = Math.min(1, matched / shorter);
    let how = null;
    if (share >= SAME_AD_SHARE && Math.abs(lengthS - ad.lengthS) <= 1.5) how = 'same';
    else if (share >= VERSION_SHARE) how = 'version';
    if (how && (!best || share > best.share || (how === 'same' && best.how !== 'same'))) best = { ad, how, share: Math.round(share * 100) / 100 };
  }
  return best;
}

/**
 * A station's name as ad memory keeps it (station memory, C13): trimmed, or null.
 * @param {*} name The name typed or found.
 * @returns {?string} The name.
 */
function stationName(name) {
  const text = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 80);
  return text || null;
}

/**
 * The station a recording is from, by its bumpers and IDs (station memory): the station most of its
 * recognised bumpers belong to, by their sound or their picture.
 * @param {Array<object>} pieces The recording's pieces, a recognised one with `ad.station` (and `ad.how`
 *   'picture' when only its picture was known).
 * @returns {?{name: string, bumpers: number, byPicture: number}} The station, how many of its bumpers were
 *   found, and how many of those by their picture alone; or null.
 */
function stationOf(pieces) {
  const counts = new Map();
  (pieces || []).forEach((p) => {
    const name = p && p.ad && p.ad.station;
    if (!name) return;
    const have = counts.get(name) || { bumpers: 0, byPicture: 0 };
    have.bumpers += 1;
    if (p.ad.how === 'picture') have.byPicture += 1;
    counts.set(name, have);
  });
  let best = null;
  counts.forEach((n, name) => { if (!best || n.bumpers > best.bumpers) best = { name, ...n }; });
  return best;
}

// A station keeps at most this many measured slots.
const STATION_SAMPLES_MAX = 300;

/**
 * A station memory row's id from the station's name.
 * @param {string} name The station's name.
 * @returns {?string} The id, or null for no name.
 */
function stationIdOf(name) {
  const clean = stationName(name);
  if (!clean) return null;
  return `station-${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x'}`;
}

/**
 * A station memory row with a recording's measured slots added (its real format, C13.3). A tape measured
 * before replaces its own earlier slots, so importing it again doesn't count it twice.
 * @param {?object} station The row so far, or null.
 * @param {object} add What was measured.
 * @param {string} add.name The station's name.
 * @param {string} add.file The recording.
 * @param {string} [add.daypart='any'] When in the day it was recorded.
 * @param {?string} [add.decade] Its decade ("1990s"), when known.
 * @param {Array<object>} add.patterns The tape's slots (core/formats.js breakPatterns rows).
 * @param {number} [add.now] Clock in ms.
 * @returns {object} The row.
 */
function addStationPatterns(station, { name, file, daypart = 'any', decade = null, patterns, now = Date.now() }) {
  const id = stationIdOf(name);
  const num = (x) => Math.round((Number(x) || 0) * 10) / 10;
  const fresh = (patterns || []).filter((p) => p && Array.isArray(p.breaksS) && p.breaksS.length && p.programS > 0).slice(0, 24).map((p) => ({
    file: String(file).slice(0, 500), daypart: String(daypart || 'any').slice(0, 20), decade: /^\d{4}s$/.test(String(decade)) ? decade : null,
    slotMinutes: Number(p.slotMinutes) || 30, programS: num(p.programS),
    actsS: (p.actsS || []).slice(0, 24).map(num), breaksS: p.breaksS.slice(0, 24).map(num), at: now,
  }));
  const kept = ((station && station.samples) || []).filter((s) => s.file !== String(file));
  return {
    // The name as first typed (later tapes may spell it in another case).
    ...(station || {}), id, name: (station && station.name) || stationName(name),
    samples: [...kept, ...fresh].slice(-STATION_SAMPLES_MAX),
    firstSeenAt: (station && station.firstSeenAt) || now, updatedAt: now,
  };
}

/**
 * The slots of a station's that a format for a daypart and decade is made from: the daypart's (all of
 * them for 'any'), narrowed to the decade when some are from it.
 * @param {?object} station The station memory row.
 * @param {object} [want] What the format is for.
 * @param {string} [want.daypart='any'] The daypart.
 * @param {?string} [want.decade] The decade.
 * @returns {Array<object>} The samples.
 */
function stationSamples(station, { daypart = 'any', decade = null } = {}) {
  const all = (station && station.samples) || [];
  const inPart = daypart && daypart !== 'any' ? all.filter((s) => s.daypart === daypart) : all;
  const inDecade = decade ? inPart.filter((s) => s.decade === decade) : [];
  return inDecade.length ? inDecade : inPart;
}

/**
 * A station memory row in a list: its name and what was measured, by daypart and decade.
 * @param {object} station The row.
 * @returns {object} `{ id, name, samples, kinds: [{ daypart, decade, samples }] }`.
 */
function summarizeStation(station) {
  const counts = new Map();
  (station.samples || []).forEach((s) => {
    const key = `${s.daypart}|${s.decade || ''}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return {
    id: station.id, name: station.name, samples: (station.samples || []).length,
    kinds: [...counts.entries()].map(([key, n]) => ({ daypart: key.split('|')[0], decade: key.split('|')[1] || null, samples: n })),
  };
}

/**
 * Whether a new copy of a known ad is better: a wider picture than every copy kept.
 * @param {object} ad The memory row.
 * @param {?number} width The new copy's picture width.
 * @returns {boolean} True when it is sharper.
 */
function isBetterCopy(ad, width) {
  const best = Math.max(0, ...(ad.copies || []).map((c) => Number(c.width) || 0));
  return Number(width) > 0 && best > 0 && Number(width) >= best * 1.25;
}

/**
 * A picture width from the header ffmpeg prints ("Stream #0:0: Video: h264 …, 1280x720").
 * @param {?string} header ffmpeg's header lines.
 * @returns {?number} The width, or null.
 */
function widthFromHeader(header) {
  const m = /Stream #\d+:\d+[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(String(header || ''));
  return m ? Number(m[1]) : null;
}

module.exports = {
  piecesFromPass, looksLikeRecording, namedLikeRecording, groupEpisodes, spreadShows, adRecord, matchAd, isBetterCopy, widthFromHeader,
  kindOfLength, stationName, stationOf, stationIdOf, addStationPatterns, stationSamples, summarizeStation, pictureOf, promotedShow, matchPicture, BUMPER_MAX_S, COMMERCIAL_MAX_S, PICTURE_MAX_S,
};
