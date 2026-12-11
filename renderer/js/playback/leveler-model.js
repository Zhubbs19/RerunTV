// Pure helpers for the volume leveler (leveler.js), kept DOM-free so
// tests/leveler.test.js can load them.
//
// How the leveler thinks about sound:
// - Every file has a measured loudness (LUFS, main/media/loudness.js).
// - The box has one HOUSE LEVEL, and each file is turned up or down to it.
// - A media element can't play louder than volume 1, so a file can only be
//   raised as far as the master volume leaves headroom. The house level is
//   therefore set low enough that nearly everything is brought DOWN to it:
//   Auto picks it from the quieter shows in the lineup (houseLevel), and the
//   TV's own volume makes up the difference. A higher house level can't lift
//   the shows that are already quiet, which is why the old "-16" setting
//   evened out nothing.
// - A file not measured yet is guessed from what it is: an ad plays like the
//   typical measured ad (ads are mastered loud), a show like the typical show
//   (priorLoudness), never at full volume.
// - SMOOTH ('consistent') also rides the level inside a file from its
//   loudness curve, cutting loud scenes and lifting quiet talk (buildRideTrack).

export const LEVELER_MODES = ['off', 'on', 'consistent'];
// The house level when there isn't enough measured to pick one.
export const DEFAULT_HOUSE_LUFS = -28;
// Auto never goes outside this range; a level set by hand stays inside LEVELER_TARGET_RANGE.
const AUTO_HOUSE_RANGE = [-32, -23];
export const LEVELER_TARGET_RANGE = [-36, -20];
// Measured files needed before Auto trusts the lineup's own numbers.
const MIN_FILES_FOR_STATS = 8;
// Guesses for a file not measured yet, used until the lineup has numbers of its own.
const TYPICAL_SHOW_LUFS = -24;
const TYPICAL_AD_LUFS = -16;
// Most a file is turned up or down, in dB.
const MAX_BOOST_DB = 12;
const MAX_CUT_DB = 30;

// What the player shows during these break kinds is an ad, a bumper or a promo.
const AD_BREAK_KINDS = new Set(['commercial', 'adBreakIn', 'adBreakOut', 'upNext', 'channelId', 'signOff', 'signOn', 'promo']);

/**
 * Whether a break kind puts an ad-like file (ad, bumper, promo, ident) on the player.
 * @param {?string} kind `S.activeBreakKind`.
 * @returns {boolean} True for an ad-like kind.
 */
export function isAdBreakKind(kind) {
  return AD_BREAK_KINDS.has(kind);
}

/**
 * Converts decibels to a linear gain.
 * @param {number} db Decibels.
 * @returns {number} The gain multiplier.
 */
export function dbToGain(db) {
  return 10 ** (db / 20);
}

/**
 * Gain that moves a file measured at `lufs` to the target, clamped so one bad
 * measurement can't blast or bury a file.
 * @param {?number} lufs Measured integrated loudness.
 * @param {number} [target=DEFAULT_HOUSE_LUFS] Loudness to aim for.
 * @returns {number} Gain multiplier, 1 when `lufs` is not a finite number.
 */
export function gainForLoudness(lufs, target = DEFAULT_HOUSE_LUFS) {
  if (typeof lufs !== 'number' || !Number.isFinite(lufs)) return 1;
  return dbToGain(clampDb(target - lufs));
}

/**
 * Clamps a level change to what the leveler allows.
 * @param {number} db The change in dB.
 * @returns {number} The clamped change.
 */
function clampDb(db) {
  return Math.min(MAX_BOOST_DB, Math.max(-MAX_CUT_DB, db));
}

/**
 * Read PICTURE & SOUND › SOUND › "House level" (audioLevelerTarget).
 * @param {*} value The stored value.
 * @returns {number|null} A level in LUFS clamped to LEVELER_TARGET_RANGE, or null for Auto.
 */
export function levelerTargetFrom(value) {
  if (value === null || value === undefined || value === '') return null;
  const v = Number(value);
  return Number.isFinite(v) ? Math.min(LEVELER_TARGET_RANGE[1], Math.max(LEVELER_TARGET_RANGE[0], v)) : null;
}

/**
 * The value at fraction `q` of a sorted list.
 * @param {number[]} sorted Ascending numbers.
 * @param {number} q 0..1.
 * @returns {?number} The value, or null for an empty list.
 */
function quantile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)))];
}

/**
 * Summarises what has been measured, for Auto's house level and the guesses for unmeasured files.
 * @param {Iterable<{lufs: ?number, ad: boolean}>} entries Measured files and whether each is an ad-pool file.
 * @returns {{shows: number, ads: number, showMedian: ?number, showQuiet: ?number, adMedian: ?number}} Counts, the median show and ad, and the show at the 15th percentile.
 */
export function loudnessStats(entries) {
  const shows = [];
  const ads = [];
  for (const e of entries || []) {
    if (!e || typeof e.lufs !== 'number' || !Number.isFinite(e.lufs)) continue;
    (e.ad ? ads : shows).push(e.lufs);
  }
  shows.sort((a, b) => a - b);
  ads.sort((a, b) => a - b);
  const enough = (list) => list.length >= MIN_FILES_FOR_STATS;
  return {
    shows: shows.length,
    ads: ads.length,
    showMedian: enough(shows) ? quantile(shows, 0.5) : null,
    showQuiet: enough(shows) ? quantile(shows, 0.15) : null,
    adMedian: enough(ads) ? quantile(ads, 0.5) : null,
  };
}

/**
 * The house level everything is leveled to.
 * Auto takes the quieter shows (15th percentile), so about 85% of shows are
 * turned down to it and none needs headroom the volume doesn't have.
 * @param {?number} explicit The level set by hand (levelerTargetFrom), or null for Auto.
 * @param {?object} stats From loudnessStats.
 * @returns {number} The house level in LUFS.
 */
export function houseLevel(explicit, stats) {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;
  const quiet = stats && stats.showQuiet;
  if (typeof quiet !== 'number') return DEFAULT_HOUSE_LUFS;
  return Math.round(Math.min(AUTO_HOUSE_RANGE[1], Math.max(AUTO_HOUSE_RANGE[0], quiet)));
}

/**
 * The loudness to assume for a file that hasn't been measured (or can't be: a plugin stream).
 * @param {boolean} ad Whether the file is an ad, bumper or promo.
 * @param {?object} stats From loudnessStats.
 * @returns {number} A loudness in LUFS.
 */
export function priorLoudness(ad, stats) {
  if (ad) return stats && typeof stats.adMedian === 'number' ? stats.adMedian : TYPICAL_AD_LUFS;
  return stats && typeof stats.showMedian === 'number' ? stats.showMedian : TYPICAL_SHOW_LUFS;
}

/**
 * The level change for one file, in dB (0 when the leveler is off).
 * @param {object} opts What is known.
 * @param {string} opts.mode 'off', 'on' or 'consistent'.
 * @param {?number} opts.lufs The file's measured loudness; null or undefined when unknown or silent.
 * @param {number} opts.prior The loudness to assume when `lufs` is unknown (priorLoudness).
 * @param {number} opts.target The house level.
 * @param {number} [opts.rideDb=0] SMOOTH mode's in-file change at this moment (rideAt).
 * @returns {number} The change in dB.
 */
export function levelerDb({ mode, lufs, prior, target, rideDb = 0 }) {
  if (!LEVELER_MODES.includes(mode) || mode === 'off') return 0;
  const loudness = typeof lufs === 'number' && Number.isFinite(lufs) ? lufs : prior;
  const ride = mode === 'consistent' && Number.isFinite(rideDb) ? rideDb : 0;
  return clampDb(target - loudness + ride);
}

// SMOOTH mode's in-file riding (buildRideTrack). Gentle on purpose: half of
// a scene's distance from the file's own level is taken out, a loud scene is
// cut by at most RIDE_MAX_CUT_DB, quiet talk lifted by at most RIDE_MAX_BOOST_DB.
const RIDE_RATIO = 0.5;
const RIDE_MAX_CUT_DB = 10;
const RIDE_MAX_BOOST_DB = 6;
// A point this far below the file's level is a pause or silence: never lifted.
const RIDE_GATE_DB = 18;
// How fast the level may rise again after a cut, and how far ahead a cut starts, per curve point.
const RIDE_RELEASE_DB_PER_POINT = 1;
const RIDE_ATTACK_DB_PER_POINT = 4;

/**
 * Turns a file's short-term loudness curve into a smooth track of level changes, one per curve point.
 * A loud stretch is cut and the cut starts ahead of it (the curve is known
 * in advance, so there's no burst before the leveler reacts); the level
 * comes back slowly afterwards. Pauses and silence hold the last change
 * rather than being lifted into hiss.
 * @param {?number[]} curve Short-term loudness per point (LUFS, -70 is silence).
 * @param {?number} lufs The file's integrated loudness.
 * @returns {?number[]} The change in dB for each point, or null without a curve.
 */
export function buildRideTrack(curve, lufs) {
  if (!Array.isArray(curve) || !curve.length || typeof lufs !== 'number' || !Number.isFinite(lufs)) return null;
  const wanted = [];
  let last = 0;
  for (const point of curve) {
    if (typeof point !== 'number' || point < lufs - RIDE_GATE_DB || point <= -60) {
      // Hold, drifting back toward no change.
      last = Math.sign(last) * Math.max(0, Math.abs(last) - RIDE_RELEASE_DB_PER_POINT);
    } else {
      last = Math.min(RIDE_MAX_BOOST_DB, Math.max(-RIDE_MAX_CUT_DB, -RIDE_RATIO * (point - lufs)));
    }
    wanted.push(last);
  }
  // Rise slowly: never more than the release step above the point before.
  const track = wanted.slice();
  for (let i = 1; i < track.length; i += 1) track[i] = Math.min(track[i], track[i - 1] + RIDE_RELEASE_DB_PER_POINT);
  // Start each cut early: never more than the attack step above the point after.
  for (let i = track.length - 2; i >= 0; i -= 1) track[i] = Math.min(track[i], track[i + 1] + RIDE_ATTACK_DB_PER_POINT);
  return track.map((db) => Math.round(db * 10) / 10 || 0);
}

/**
 * The ride track's change at a moment of the file, between its points.
 * @param {?number[]} track From buildRideTrack.
 * @param {number} step Seconds per point.
 * @param {number} timeS Position in the file, in seconds.
 * @returns {number} The change in dB (0 without a track).
 */
export function rideAt(track, step, timeS) {
  if (!Array.isArray(track) || !track.length || !(step > 0) || !Number.isFinite(timeS)) return 0;
  // A point describes the window that ends at it, so it sits at the window's middle.
  const x = Math.max(0, timeS / step - 0.5);
  const i = Math.floor(x);
  if (i >= track.length - 1) return track[track.length - 1];
  const f = x - i;
  return track[i] * (1 - f) + track[i + 1] * f;
}

/**
 * The duration (seconds) to measure the loaded file with, or null to wait
 * for the next event. At loadstart the element doesn't know its duration yet
 * (player.duration is NaN), so the lineup's own figure for the file is used;
 * a file the lineup doesn't list waits for loadedmetadata, so its measuring
 * timeout is set from its real length.
 * @param {string} eventType The media event that fired (`loadstart`, `loadedmetadata`, ...).
 * @param {number} playerDuration The element's `duration` (NaN until metadata loads).
 * @param {number} lineupDuration The lineup's recorded duration for the file, or 0.
 * @returns {?number} Seconds to measure with, 0 for unknown, or null to wait.
 */
export function measureDurationAt(eventType, playerDuration, lineupDuration) {
  if (Number.isFinite(playerDuration) && playerDuration > 0) return playerDuration;
  if (lineupDuration > 0) return lineupDuration;
  return eventType === 'loadstart' ? null : 0;
}

/**
 * The local path inside an app://media?p=… URL; null for anything else
 * (a plugin-served stream on loopback http, a data: URL, nothing loaded).
 * @param {string} url The player's current source URL.
 * @returns {?string} The decoded local path, or null.
 */
export function mediaPathFromUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('app://media')) return null;
  try {
    const p = new URL(url).searchParams.get('p');
    return p && !p.startsWith('mediasource:') ? p : null;
  } catch (e) {
    return null;
  }
}

/**
 * Every local file the lineup can play: the bumper/commercial pool first
 * (short, and the loudest surprises), then channel and block files (the same
 * set the channel health check walks).
 * @param {object} config The whole config (`S.config`).
 * @returns {Array<object>} Unique `{ path, duration, ad }` entries, duration in seconds, `ad` true for pool files.
 */
export function lineupMediaItems(config) {
  const items = new Map();
  const add = (f, ad) => {
    // A photo slideshow's path is a folder of stills: nothing for ffmpeg to measure.
    if (f && f.kind === 'slideshow') return;
    if (f && typeof f.path === 'string' && !f.path.startsWith('mediasource:') && !items.has(f.path)) {
      items.set(f.path, { path: f.path, duration: Number(f.duration) || 0, ad });
    }
  };
  ((config && config.interstitials && config.interstitials.pool) || []).forEach((e) => add(e.file || e.bgFile, true));
  ((config && config.channels) || []).forEach((ch) => {
    (ch.files || []).forEach((f) => add(f, false));
    (ch.blocks || []).forEach((b) => (b.files || []).forEach((f) => add(f, false)));
  });
  return [...items.values()];
}
