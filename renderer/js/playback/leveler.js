// Volume leveler (PICTURE & SOUND › SOUND, config.audioLeveler): plays shows,
// movies, commercials, bumpers and promos at one steady loudness, so nothing
// jumps out from across a room. Each local file's loudness is measured once
// by ffmpeg in main (main/media/loudness.js, cached), and applyVolume
// (power.js) scales each media element by levelerGainFor(el).
//
// The model is in leveler-model.js (its header explains the house level and
// why it sits low). This file keeps the per-element state:
// - which file each leveled element (#player, the credits-squeeze promo, a
//   plugin's overlay audio) has loaded, and what that file measured;
// - the lineup's numbers (peekLoudness), for Auto's house level and the
//   guesses for files not measured yet;
// - SMOOTH mode's ride track for the playing file, followed on timeupdate;
// - a short ramp, so a measurement that lands mid-file or a settings change
//   glides to the new level instead of jumping.
// It also sets S.levelerUiGain, the share of the master volume that the box's
// own sounds (tuning static, chimes, speech; core/audio.js) play at, so they
// sit with the leveled programs rather than above them.
//
// Not a Web Audio compressor: media comes from app://media, another origin
// than this page, so a MediaElementSource outputs silence (found live while
// building the first version). The curve measured in main stands in for one.
//
// Host window only (the viewer shim has no getLoudness).

import { creditsSqueezeVideoEl, player } from '../core/dom.js';
import { S } from '../core/state.js';
import { applyVolume } from './power.js';
import {
  LEVELER_MODES, buildRideTrack, dbToGain, houseLevel, isAdBreakKind, levelerDb, levelerTargetFrom,
  lineupMediaItems, loudnessStats, measureDurationAt, mediaPathFromUrl, priorLoudness, rideAt,
} from './leveler-model.js';

export { LEVELER_MODES };

// Measured loudness by local path (null for a file with no measurable audio).
const known = new Map();
// Paths whose loudness lookup is in flight.
const pending = new Set();
// SMOOTH mode's ride track by path: { step, track, at } (track null when the file has no curve yet).
const profiles = new Map();
const MAX_PROFILES = 48;
// A file whose curve wasn't ready is asked for again after this long.
const PROFILE_RETRY_MS = 5 * 60 * 1000;
// Leveled elements: el -> { ad: function(path): boolean, path, appliedDb, wantedDb }.
const tracked = new Map();
// Whether the background lineup measurement has been scheduled.
let sweepStarted = false;
const SWEEP_START_DELAY_MS = 30 * 1000;
// While the sweep is measuring, the lineup's numbers are read again this often.
const REPEEK_MS = 3 * 60 * 1000;
let repeekTimer = null;
// From loudnessStats, over everything in `known`.
let stats = null;
// How fast a level change glides, and the ramp's tick.
const RAMP_DB_PER_S = 8;
const RAMP_TICK_MS = 50;
let rampTimer = null;

/**
 * Returns the configured leveler mode, falling back to 'off' for anything unknown.
 * @returns {string} One of `LEVELER_MODES`.
 */
export function currentLevelerMode() {
  const mode = S.config && S.config.audioLeveler;
  return LEVELER_MODES.includes(mode) ? mode : 'off';
}

/**
 * The house level everything is leveled to, and whether Auto picked it.
 * @returns {{target: number, auto: boolean, shows: number, ads: number}} The level in LUFS and how many shows and ads it rests on.
 */
export function levelerHouseLevel() {
  const explicit = levelerTargetFrom(S.config && S.config.audioLevelerTarget);
  return {
    target: houseLevel(explicit, stats),
    auto: explicit == null,
    shows: stats ? stats.shows : 0,
    ads: stats ? stats.ads : 0,
  };
}

// ---------- Lineup ----------

// The lineup's duration and kind for each local file, rebuilt when config
// changes (S.configGeneration, CLAUDE.md).
let lineup = new Map();
let lineupGeneration = -1;
/**
 * The lineup's `{ duration, ad }` for every local file, rebuilt on a config change.
 * @returns {Map<string, {duration: number, ad: boolean}>} By path.
 */
function lineupInfo() {
  if (lineupGeneration !== S.configGeneration) {
    lineupGeneration = S.configGeneration;
    lineup = new Map(lineupMediaItems(S.config).map((item) => [item.path, item]));
    stats = null;
  }
  return lineup;
}

/**
 * Recomputes the lineup statistics and the box sounds' share after new numbers arrive.
 */
function refreshStats() {
  const info = lineupInfo();
  stats = loudnessStats([...known].map(([p, lufs]) => ({ lufs, ad: !!(info.get(p) && info.get(p).ad) })));
  const mode = currentLevelerMode();
  S.levelerUiGain = mode === 'off'
    ? 1
    : dbToGain(levelerDb({ mode: 'on', lufs: null, prior: priorLoudness(false, stats), target: levelerHouseLevel().target }));
}

/**
 * Reads every lineup file's cached loudness from main in one call.
 * @returns {Promise<void>} Resolves once the numbers are in.
 */
async function peekLineup() {
  const api = window.api;
  if (!api || typeof api.peekLoudness !== 'function') return;
  const paths = [...lineupInfo().keys()];
  if (!paths.length) return;
  const found = await api.peekLoudness(paths).catch(() => null);
  if (!found || typeof found !== 'object') return;
  Object.entries(found).forEach(([p, lufs]) => { if (typeof lufs === 'number') known.set(p, lufs); });
  refreshStats();
  refreshAll(false);
}

/**
 * Re-reads the lineup's numbers while the background sweep is still measuring.
 */
function scheduleRepeek() {
  if (repeekTimer) return;
  repeekTimer = setTimeout(async () => {
    repeekTimer = null;
    if (currentLevelerMode() === 'off') return;
    const status = window.api.getLoudnessStatus ? await window.api.getLoudnessStatus().catch(() => null) : null;
    await peekLineup();
    if (status && status.queued > 0) scheduleRepeek();
  }, REPEEK_MS);
}

// ---------- Elements ----------

/**
 * Starts leveling a media element. Safe to call more than once.
 * @param {HTMLMediaElement} el The element.
 * @param {function(?string): boolean} isAd Whether the file at a path is an ad, bumper or promo.
 */
export function trackLeveledElement(el, isAd) {
  if (!el || tracked.has(el)) return;
  const state = { isAd, path: null, appliedDb: 0, wantedDb: 0 };
  tracked.set(el, state);
  const onLoad = (event) => onElementLoad(el, event);
  el.addEventListener('loadstart', onLoad);
  el.addEventListener('loadedmetadata', onLoad);
  el.addEventListener('seeked', () => refreshElement(el, true));
  el.addEventListener('timeupdate', () => { if (currentLevelerMode() === 'consistent') refreshElement(el, false); });
  // Set its level without calling applyVolume, which may be what asked.
  state.path = mediaPathFromUrl(el.currentSrc || el.src);
  state.appliedDb = state.wantedDb = wantedDbFor(el, state);
}

/**
 * The gain applyVolume gives an element: its file brought to the house level.
 * An element applyVolume asks about that isn't leveled yet (a plugin's
 * overlay audio) starts being leveled here, as program sound.
 * @param {HTMLMediaElement} el The element.
 * @returns {number} The gain multiplier (1 when the leveler is off).
 */
export function levelerGainFor(el) {
  syncSettings();
  if (currentLevelerMode() === 'off' || !el) return 1;
  if (!tracked.has(el)) trackLeveledElement(el, () => false);
  return dbToGain(tracked.get(el).appliedDb);
}

// The mode and house level the elements' levels were last worked out for.
let syncedSettings = null;
/**
 * Re-levels every element when the mode or house level changed by any route
 * (a setup row, the TV menu, undo, another window's edit), gliding to the new level.
 */
function syncSettings() {
  const key = `${currentLevelerMode()}|${S.config && S.config.audioLevelerTarget}`;
  if (key === syncedSettings) return;
  syncedSettings = key;
  refreshStats();
  tracked.forEach((state, el) => { state.wantedDb = wantedDbFor(el, state); });
  startRamp();
}

/**
 * The player's gain (kept for the live test drivers).
 * @returns {number} The gain multiplier.
 */
export function levelerGain() {
  return levelerGainFor(player);
}

/**
 * The level change an element wants right now.
 * @param {HTMLMediaElement} el The element.
 * @param {object} state Its tracking state.
 * @returns {number} The change in dB.
 */
function wantedDbFor(el, state) {
  const mode = currentLevelerMode();
  if (mode === 'off') return 0;
  const p = state.path;
  const info = p ? lineupInfo().get(p) : null;
  const ad = !!(info && info.ad) || state.isAd(p);
  const profile = p && mode === 'consistent' ? profiles.get(p) : null;
  const rideDb = profile && profile.track ? rideAt(profile.track, profile.step, el.currentTime) : 0;
  return levelerDb({
    mode,
    lufs: p && known.has(p) ? known.get(p) : null,
    prior: priorLoudness(ad, stats),
    target: levelerHouseLevel().target,
    rideDb,
  });
}

/**
 * Recomputes an element's level. A new file or a seek snaps to it, anything else glides.
 * @param {HTMLMediaElement} el The element.
 * @param {boolean} snap Whether to jump straight to the new level.
 */
function refreshElement(el, snap) {
  const state = tracked.get(el);
  if (!state) return;
  const p = mediaPathFromUrl(el.currentSrc || el.src);
  const newFile = p !== state.path;
  state.path = p;
  state.wantedDb = wantedDbFor(el, state);
  const gap = Math.abs(state.wantedDb - state.appliedDb);
  if (snap || newFile) {
    state.appliedDb = state.wantedDb;
  } else if (gap > 1.5) {
    startRamp();
    return;
  } else if (gap < 0.05) {
    return;
  } else {
    // The ride track is smooth already: small steps go straight on.
    state.appliedDb = state.wantedDb;
  }
  applyVolume();
}

/**
 * Recomputes every leveled element (a measurement arrived, a setting changed).
 * @param {boolean} snap Whether to jump rather than glide.
 */
function refreshAll(snap) {
  tracked.forEach((state, el) => refreshElement(el, snap));
}

/**
 * Starts the ramp that moves each element's level toward its wanted level.
 */
function startRamp() {
  if (rampTimer) return;
  rampTimer = setInterval(() => {
    const stepDb = RAMP_DB_PER_S * RAMP_TICK_MS / 1000;
    let moving = false;
    tracked.forEach((state) => {
      const gap = state.wantedDb - state.appliedDb;
      if (Math.abs(gap) <= stepDb) state.appliedDb = state.wantedDb;
      else { state.appliedDb += Math.sign(gap) * stepDb; moving = true; }
    });
    applyVolume();
    if (!moving) { clearInterval(rampTimer); rampTimer = null; }
  }, RAMP_TICK_MS);
}

/**
 * Runs at loadstart, as soon as the source is known, and again at
 * loadedmetadata (when the duration is): sets the new file's level at once
 * (measured, or the guess for its kind) and looks it up if it's new. The
 * lookup starts before the first sound when the lineup knows the file's
 * duration, and otherwise waits for the second pass (measureDurationAt).
 * @param {HTMLMediaElement} el The element.
 * @param {?Event} event The media event (`loadstart` or `loadedmetadata`), or a stand-in with a `type`.
 */
function onElementLoad(el, event) {
  refreshElement(el, true);
  const state = tracked.get(el);
  const filePath = state && state.path;
  const mode = currentLevelerMode();
  if (!filePath || mode === 'off' || pending.has(filePath)) return;
  const needsProfile = mode === 'consistent' && !hasFreshProfile(filePath);
  if (known.has(filePath) && !needsProfile) return;
  const info = lineupInfo().get(filePath);
  const duration = measureDurationAt(event && event.type, el.duration, info ? info.duration : 0);
  if (duration == null) return;
  lookUp(filePath, duration);
}

/**
 * Whether the ride track for a file is loaded, or was asked for recently.
 * @param {string} filePath The local path.
 * @returns {boolean} True when there's no need to ask again.
 */
function hasFreshProfile(filePath) {
  const profile = profiles.get(filePath);
  return !!profile && (!!profile.track || Date.now() - profile.at < PROFILE_RETRY_MS);
}

/**
 * Asks main for a file's loudness (and, in SMOOTH mode, its curve), then re-levels whatever is playing it.
 * @param {string} filePath The local path.
 * @param {number} duration The file's length in seconds (0 when unknown).
 */
function lookUp(filePath, duration) {
  const api = window.api;
  const wantProfile = currentLevelerMode() === 'consistent' && typeof api.getLoudnessProfile === 'function';
  pending.add(filePath);
  const request = wantProfile
    ? api.getLoudnessProfile(filePath, duration)
    : Promise.resolve(api.getLoudness(filePath, duration)).then((lufs) => ({ lufs, curve: null }));
  Promise.resolve(request).then((profile) => {
    pending.delete(filePath);
    const lufs = profile && typeof profile.lufs === 'number' ? profile.lufs : null;
    known.set(filePath, lufs);
    if (wantProfile) {
      profiles.set(filePath, { step: (profile && profile.step) || 2, track: buildRideTrack(profile && profile.curve, lufs), at: Date.now() });
      while (profiles.size > MAX_PROFILES) profiles.delete(profiles.keys().next().value);
    }
    refreshStats();
    // Still the same file: glide to its level now (a first-time measurement
    // lands a second or two after it starts).
    tracked.forEach((state, el) => { if (state.path === filePath) refreshElement(el, false); });
  }).catch(() => { pending.delete(filePath); });
}

// ---------- Settings ----------

/**
 * The lineup in the order the sweep should measure it: the ad pool, then the channel on now, then the rest.
 * @returns {Array<object>} `{ path, duration }` items.
 */
function sweepOrder() {
  const items = lineupMediaItems(S.config);
  const ch = (S.config.channels || []).find((c) => c.number === S.currentNumber);
  if (!ch) return items;
  const onNow = new Set([...(ch.files || []), ...(ch.blocks || []).flatMap((b) => b.files || [])].map((f) => f && f.path));
  const rank = (item) => (item.ad ? 0 : onNow.has(item.path) ? 1 : 2);
  return items.map((item, i) => ({ item, i })).sort((a, b) => rank(a.item) - rank(b.item) || a.i - b.i).map(({ item }) => item);
}

/**
 * Applies config.audioLeveler and audioLevelerTarget. Safe to call any time, as often as needed.
 */
export function applyLeveler() {
  const api = window.api;
  // A LAN viewer has no ffmpeg of its own: the volume settings still apply.
  if (!api || typeof api.getLoudness !== 'function') { applyVolume(); return; }
  trackLeveledElement(player, () => isAdBreakKind(S.activeBreakKind));
  trackLeveledElement(creditsSqueezeVideoEl, () => true);
  if (currentLevelerMode() === 'off') {
    if (sweepStarted) api.cancelLoudnessPrefetch().catch(() => {});
    sweepStarted = false;
  } else {
    if (!sweepStarted) {
      sweepStarted = true;
      peekLineup();
      // Measure the rest of the lineup in the background, so later files
      // start at the right level instead of settling a moment in.
      // Held back while the app is still starting up, so the sweep doesn't
      // compete with boot, plugin loading and the first tune.
      setTimeout(() => {
        if (!sweepStarted || currentLevelerMode() === 'off') return;
        Promise.resolve(api.prefetchLoudness(sweepOrder())).then((queued) => { if (queued > 0) scheduleRepeek(); }).catch(() => {});
      }, SWEEP_START_DELAY_MS);
    }
    if (player.currentSrc) onElementLoad(player, { type: 'loadedmetadata' });
  }
  refreshStats();
  refreshAll(false);
  applyVolume();
}
