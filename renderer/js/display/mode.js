// App-wide display mode (DISPLAY > APP DISPLAY MODE) — simulates the fixed
// aspect/resolution a real box's own display would have had, independent of
// the video-only ASPECT RATIO setting (aspectMode, power.js) which only
// affects object-fit on #player.
import { getChannel } from '../core/channels.js';
import { crtContainer, displayFrameEl, hintBarEl, player, setupScreen } from '../core/dom.js';
import { getPluginChannelDisplaySettings, getPluginChannelEntryForNumber, getThemePack } from '../plugin/host.js';
import { paintedBoxThemeId } from './identity.js';
import { computeLivePosition } from '../core/schedule.js';
import { S, onHistoryChange } from '../core/state.js';

// Per-channel RESOLUTION override (ch.resolutionOverride, setup-channels.js)
// — same "inherit box default" shape as ch.aspectRatio (CHANNEL_ASPECT_OPTIONS,
// power.js), but with its OWN independent AUTO choice too: '' inherits
// whatever the box-wide RESOLUTION select is currently set to (including
// AUTO, if that's what it's set to); 'auto' here auto-detects for this
// channel specifically regardless of what the box-wide select says — so a
// box-wide default of NATIVE can still have one specific channel
// auto-detect, or a box-wide AUTO can still pin one channel to a fixed tier.
export const CHANNEL_RESOLUTION_OPTIONS = [
  { value: '', label: 'BOX DEFAULT' },
  { value: 'auto', label: 'AUTO (BY FILE / ERA)' },
  { value: 'native', label: 'NATIVE (SHARP)' },
  { value: 'sd480', label: 'SD 480-LINE (CHUNKY)' },
  { value: 'sd240', label: 'SD 240-LINE (VERY CHUNKY)' },
];

// Per-channel APP DISPLAY MODE ASPECT override (ch.displayAspectOverride,
// setup-channels.js) — same shape/relationship to the box-wide ASPECT
// select as CHANNEL_RESOLUTION_OPTIONS above has to RESOLUTION. Distinct
// from ch.aspectRatio (CHANNEL_ASPECT_OPTIONS, power.js) — that one crops/
// fits video CONTENT inside #player; this one is the simulated box's own
// screen shape (#display-frame), same "two separate settings" relationship
// the box-wide ASPECT/RESOLUTION selects already have to PICTURE MODE &
// ASPECT's video-only controls.
export const CHANNEL_DISPLAY_ASPECT_OPTIONS = [
  { value: '', label: 'BOX DEFAULT' },
  { value: 'auto', label: 'AUTO (BY FILE / ERA)' },
  { value: '16:9', label: '16:9 (WIDESCREEN)' },
  { value: '4:3', label: '4:3 (CLASSIC)' },
];

// Box-wide AUTO PRIORITY select (DISPLAY > APP DISPLAY MODE) — see
// autoPriority() below for what each value actually changes.
export const DISPLAY_AUTO_PRIORITY_OPTIONS = [
  { value: 'metadata', label: 'FILE RESOLUTION FIRST (DEFAULT)' },
  { value: 'era', label: 'ERA TAG FIRST' },
];

/**
 * Called by playback.js once a file's REAL video size is confirmed
 * (loadedmetadata) — see videoSizeCache (state.js) for why this is kept.
 * @param {string} path The file path.
 * @param {number} w The video width in pixels (0 when unknown).
 * @param {number} h The video height in pixels (0 when unknown).
 */
export function cacheVideoSize(path, w, h) {
  if (!path || !w || !h) return;
  S.videoSizeCache[path] = { w, h };
}

const ASPECT_RATIOS = { '16:9': 16 / 9, '4:3': 4 / 3 };
// "Simulate a box that only ever rendered N lines tall" — width is derived
// from the current aspect so resolution and aspect combine freely instead of
// needing a hardcoded option per (aspect, resolution) pair.
const RESOLUTION_LINES = { sd480: 480, sd240: 240 };
// Every card/popup/panel in this app is sized in fixed px, tuned by eye
// against a real desktop window (roughly this tall) — so literally
// rendering the DOM at a genuinely tiny box (640x480 for sd480, 320x240 for
// sd240) makes that fixed-px UI blow way past the available room: text and
// padding don't shrink just because their container did, so things overlap
// or get clipped. --display-content-zoom (applied as CSS `zoom` on
// #tv-screen/#setup-screen, tokens.css) counteracts that by uniformly
// shrinking EVERY descendant's effective px size — fonts, padding, gaps,
// icons, popups — together, automatically, with no per-element tuning
// needed. It's deliberately independent of RESOLUTION_LINES: whichever tier
// is picked, content still lays out against roughly this same reference
// canvas size, so the UI stays equally usable at every tier — only the
// final chunkiness (how blocky the transform-scaled pixels look once blown
// back up to fill the screen) changes with the tier.
const CONTENT_REFERENCE_HEIGHT = 900;

// {aspect, windowMode} last sent to the main process — setAspectLock also
// snaps the real window's current size to the ratio (main.js), so this is
// only re-invoked when the effective lock actually changes, not on every
// screen transition (showSetupScreen/showTvScreen both call
// applyDisplayMode()), or the window would jump size every time.
let lastAppliedLock = null;

/**
 * Maps a real video size to an SD resolution tier.
 * AUTO resolution — auto-detects a tier for whichever channel is passed in,
 * cascading through two signals from most to least authoritative:
 *  1. The currently-airing file's REAL decoded video size (player.
 *     videoWidth/videoHeight) — only once loadedmetadata has actually
 *     fired (playback.js calls applyDisplayMode() again from there for
 *     exactly this reason); a genuinely low-res source file is real,
 *     objective evidence of "old/chunky," unlike a tag someone may or may
 *     not have set. Only used as a POSITIVE signal for a low tier — a
 *     high-res reading doesn't force 'native' by itself, since plenty of
 *     old content has been upscaled/re-encoded at 1080p without becoming
 *     any less "old" in spirit, so that case falls through to the era
 *     check below instead of being forced native by an unreliable read.
 *  2. The currently-airing file's facets.era (free text, TITLES panel) —
 *     the first 4-digit year found in it, bucketed by decade. Best-effort:
 *     era is user-typed and frequently empty, so this is a fallback, not a
 *     primary signal.
 *  3. 'native' — the same-as-today default when nothing above resolves.
 * @param {number} w The video width in pixels (0 when unknown).
 * @param {number} h The video height in pixels (0 when unknown).
 * @returns {?string} `sd240`, `sd480`, or null when the size is not evidence of either.
 */
function resolutionFromVideoSize(w, h) {
  if (!w || !h) return null; // metadata not loaded yet — not evidence of anything
  if (h <= 240) return 'sd240';
  if (h <= 480) return 'sd480';
  return null; // high-res isn't proof of "not old" — let era decide instead
}

/**
 * Maps an era tag containing a year to a resolution tier: before 1970 `sd240`, before 1990 `sd480`,
 * else `native`.
 * @param {?string} era The file's era facet.
 * @returns {?string} The tier, or null when the tag has no year.
 */
function resolutionFromEra(era) {
  if (!era) return null;
  const match = String(era).match(/\d{4}/);
  if (!match) return null;
  const year = parseInt(match[0], 10);
  if (year < 1970) return 'sd240';
  if (year < 1990) return 'sd480';
  return 'native';
}

/**
 * Only trust player.videoWidth/videoHeight as evidence for `ch` once
 * playback.js has CONFIRMED (via its own loadedmetadata) that they actually
 * belong to this channel — applyDisplayMode() gets called from several
 * points in the tune sequence, including ones that fire before the new
 * channel's own video has loaded, where the player element may still be
 * showing a PREVIOUS channel's dimensions. Rapid channel-flipping is
 * exactly when this race is most likely: several tunes' async work can be
 * in flight at once, and without this check a stale reading could get
 * applied and then never get corrected if the flip that finally "wins"
 * doesn't happen to trigger a fresh loadedmetadata of its own.
 * @param {?object} ch The channel config.
 * @returns {{w: number, h: number}} The size; zeros when unknown.
 */
function playerVideoSizeFor(ch) {
  if (!ch || S.currentPlayerChannelNumber !== ch.number) return { w: 0, h: 0 };
  return { w: player.videoWidth, h: player.videoHeight };
}

/**
 * The confirmed-live reading above is only available once THIS tune's own
 * loadedmetadata has fired — too late to inform the early, pre-metadata
 * applyDisplayMode() call that playChannelLive also makes (so the frame
 * doesn't sit at a stale previous-channel size while the new file loads).
 * videoSizeCache (state.js) remembers every file's real size the first time
 * it's ever decoded, so a repeat airing — the common case, since channels
 * loop the same pool — can use real, confirmed dimensions on that early call
 * too, instead of only the era/default guess. Falls back to {0,0} (same as
 * "unknown") the first time any given file is ever seen.
 * @param {?object} ch The channel config.
 * @returns {{w: number, h: number}} The size; zeros when unknown.
 */
function cachedVideoSizeFor(ch) {
  const pos = ch && computeLivePosition(ch);
  const path = pos && pos.file && pos.file.path;
  const cached = path && S.videoSizeCache[path];
  return cached || { w: 0, h: 0 };
}

/**
 * The best known real video size for a channel's airing file: the confirmed live reading, else the
 * cached one.
 * @param {?object} ch The channel config.
 * @returns {{w: number, h: number}} The size; zeros when unknown.
 */
function realVideoSizeFor(ch) {
  const live = playerVideoSizeFor(ch);
  if (live.w && live.h) return live;
  return cachedVideoSizeFor(ch);
}

/**
 * Box-wide (DISPLAY tab) preference for which AUTO signal wins when both a
 * real video size (live or cached) AND an era tag are available — defaults
 * to 'metadata' (the file's own real, objective size) since that's normally
 * more trustworthy than a free-text tag, but a user who's deliberately
 * tagged content with an era to get its PERIOD LOOK regardless of the
 * file's actual encode (e.g. a modern remaster of a 1965 show) can flip
 * this to prefer that intent instead.
 * @returns {string} `metadata` or `era`.
 */
function autoPriority() {
  return (S.config.displayMode && S.config.displayMode.autoPriority) || 'metadata';
}

/**
 * AUTO resolution for a channel, from its video size and era tag in `autoPriority` order.
 * @param {?object} ch The channel config.
 * @returns {string} The resolution tier; `native` when nothing decides.
 */
function autoDetectResolution(ch) {
  if (!ch) return 'native';
  const { w, h } = realVideoSizeFor(ch);
  const byVideoSize = resolutionFromVideoSize(w, h);
  const pos = computeLivePosition(ch);
  const era = pos && pos.file && pos.file.facets && pos.file.facets.era;
  const byEra = resolutionFromEra(era);
  if (autoPriority() === 'era') return byEra || byVideoSize || 'native';
  return byVideoSize || byEra || 'native';
}

/**
 * Finds the registerChannelType definition for the current channel number
 * when that number isn't in S.config.channels (i.e. it's a virtual plugin
 * channel). Used as a fallback by the two resolve functions below so plugin
 * channels can use the generic plugin settings namespace. Definition fields
 * remain a backward-compatible/default fallback for older plugins.
 * @param {number} number The channel number.
 * @returns {?object} The plugin channel's display settings, or null when no plugin channel has that
 *   number.
 */
function pluginChannelDisplaySettingsForNumber(number) {
  const entry = getPluginChannelEntryForNumber(number);
  return entry ? getPluginChannelDisplaySettings(entry.id, entry.definition) : null;
}

/**
 * Top-level resolution decision: a per-channel override wins outright when
 * set — including its own independent 'auto' choice — and only falls through
 * to the box-wide RESOLUTION select (DISPLAY tab, itself possibly 'auto'
 * too) when the channel has no override at all.
 * Regular user-channel overrides live on the channel config entry; virtual
 * plugin-channel overrides live in config.pluginSettings.
 * @param {object} dm The box-wide `S.config.displayMode` settings.
 * @returns {string} The resolution tier.
 */
function resolveEffectiveResolution(dm) {
  const ch = getChannel(S.currentNumber);
  const override = (ch && ch.resolutionOverride)
    || (!ch && (pluginChannelDisplaySettingsForNumber(S.currentNumber) || {}).resolutionOverride);
  if (override === 'auto') return autoDetectResolution(ch);
  if (override) return override;
  const boxWide = dm.resolution || 'native';
  return boxWide === 'auto' ? autoDetectResolution(ch) : boxWide;
}

/**
 * Maps a real video size to the nearer of 4:3 and 16:9.
 * AUTO aspect — same two-signal cascade as AUTO resolution above, but for
 * the simulated box's own screen SHAPE rather than its pixel density:
 *  1. The currently-airing file's REAL decoded video shape (player.
 *     videoWidth/videoHeight) — whichever of 4:3/16:9 its ratio sits closer
 *     to. Unlike resolution's video-size signal (only trusted as a POSITIVE
 *     signal for a low tier, since a re-encode can raise pixel count
 *     without changing \"era\"), a file's actual aspect ratio is reliable
 *     evidence of its shape regardless of encode history, so this is
 *     authoritative whenever metadata is available — no high-res-style
 *     \"inconclusive\" case to fall through on.
 *  2. The currently-airing file's facets.era, split at 1998 (roughly when
 *     16:9 broadcast/DVD content became common) — same free-text,
 *     best-effort fallback as the resolution era check.
 *  3. '16:9' — the same-as-today default when nothing above resolves.
 * @param {number} w The video width in pixels (0 when unknown).
 * @param {number} h The video height in pixels (0 when unknown).
 * @returns {?string} `4:3`, `16:9`, or null when the size is unknown.
 */
function aspectFromVideoSize(w, h) {
  if (!w || !h) return null; // metadata not loaded yet — not evidence of anything
  const ratio = w / h;
  return Math.abs(ratio - 4 / 3) <= Math.abs(ratio - 16 / 9) ? '4:3' : '16:9';
}

/**
 * Maps an era tag containing a year to an aspect: before 1998 4:3, else 16:9.
 * @param {?string} era The file's era facet.
 * @returns {?string} The aspect, or null when the tag has no year.
 */
function aspectFromEra(era) {
  if (!era) return null;
  const match = String(era).match(/\d{4}/);
  if (!match) return null;
  return parseInt(match[0], 10) < 1998 ? '4:3' : '16:9';
}

/**
 * AUTO aspect for a channel, from its video size and era tag in `autoPriority` order.
 * @param {?object} ch The channel config.
 * @returns {string} The aspect; 16:9 when nothing decides.
 */
function autoDetectAspect(ch) {
  if (!ch) return '16:9';
  const { w, h } = realVideoSizeFor(ch);
  const byVideoSize = aspectFromVideoSize(w, h);
  const pos = computeLivePosition(ch);
  const era = pos && pos.file && pos.file.facets && pos.file.facets.era;
  const byEra = aspectFromEra(era);
  if (autoPriority() === 'era') return byEra || byVideoSize || '16:9';
  return byVideoSize || byEra || '16:9';
}

/**
 * Top-level aspect decision — same \"per-channel override (incl. its own
 * AUTO) beats box-wide (incl. its own AUTO)\" shape as
 * resolveEffectiveResolution above. Same plugin-channel fallback too:
 * plugin channels resolve their saved value through the plugin registry.
 * @param {object} dm The box-wide `S.config.displayMode` settings.
 * @returns {string} The aspect.
 */
function resolveEffectiveAspect(dm) {
  const ch = getChannel(S.currentNumber);
  const override = (ch && ch.displayAspectOverride)
    || (!ch && (pluginChannelDisplaySettingsForNumber(S.currentNumber) || {}).displayAspectOverride);
  if (override === 'auto') return autoDetectAspect(ch);
  if (override) return override;
  const boxWide = dm.aspect || '16:9';
  if (boxWide !== 'auto') return boxWide;
  return themeScreenShape() || autoDetectAspect(ch);
}

/**
 * The screen shape the box theme's set has, if the pack names one (registerThemePack
 * `screenShape`): an SD box puts out 4:3 and an HD box 16:9 whatever the show, so on Auto the
 * guide and menus keep one shape while you change channels and a show of the other shape is
 * boxed inside it. Packs without one leave Auto following each file.
 * @returns {?string} `4:3`, `16:9`, or null.
 */
function themeScreenShape() {
  const shape = getThemePack(paintedBoxThemeId(S.config, S.personalProfile))?.screenShape;
  return shape === '4:3' || shape === '16:9' ? shape : null;
}

/**
 * The display mode in effect for the current channel, overrides included.
 * @returns {{aspect: string, resolution: string, windowMode: string}} The display mode.
 */
export function resolveEffectiveDisplayMode() {
  const dm = S.config.displayMode || {};
  return {
    aspect: resolveEffectiveAspect(dm),
    resolution: resolveEffectiveResolution(dm),
    windowMode: dm.windowMode || 'letterbox',
  };
}

/**
 * Content-derived context for overlay placement. Unlike the effective app
 * display mode, this deliberately ignores manual display overrides so an
 * AUTO MATCH CONTENT layout can follow each playing file as it changes.
 * @returns {{aspect: string, resolution: string, windowMode: string}} The display mode.
 */
export function resolveContentDisplayMode() {
  const ch = getChannel(S.currentNumber);
  return {
    aspect: autoDetectAspect(ch),
    resolution: autoDetectResolution(ch),
    windowMode: (S.config.displayMode && S.config.displayMode.windowMode) || 'letterbox',
  };
}

// The overlay editor lists them under these headings, in this order (docs/design/18 §4.2);
// the channel logo, which isn't in the list below, heads Channel branding.
export const OVERLAY_LAYOUT_GROUPS = [
  ['branding', 'CHANNEL BRANDING'],
  ['cards', 'PROGRAM CARDS'],
  ['popups', 'POP-UPS'],
  ['ticker', 'TICKER'],
];

// Every placeable element over a channel: its id, the long label (tests and the
// plugin-facing list), its editor group and the short name the editor shows.
export const OVERLAY_LAYOUT_TARGETS = [
  { id: 'guide-overlay', label: 'CHANNEL / NOW PLAYING CARD', group: 'cards', short: 'Now playing' },
  { id: 'station-id-bar', label: "YOU'RE WATCHING CARD", group: 'branding', short: '“You’re watching”' },
  // Where a generated lower third or channel readout sits (playback/station-ident.js reads it).
  { id: 'station-ident-spot', label: 'GENERATED STATION ID (LOWER THIRD / READOUT)', group: 'branding', short: 'Station ID spot' },
  { id: 'upnext-bar', label: 'UP NEXT CARD', group: 'cards', short: 'Up next' },
  { id: 'rating-bug', label: 'CONTENT RATING CARD', group: 'cards', short: 'Rating' },
  { id: 'episode-status-bug', label: 'NEW EPISODE / REPEAT CARD', group: 'cards', short: 'New / repeat' },
  { id: 'format-disclaimer-card', label: 'FORMATTED-FOR-YOUR-SCREEN CARD', group: 'cards', short: 'Formatted for your screen' },
  { id: 'content-advisory-card', label: 'CONTENT ADVISORY CARD', group: 'cards', short: 'Advisory' },
  { id: 'capability-badge', label: 'CC/SAP/STEREO BADGE', group: 'cards', short: 'CC · SAP · stereo' },
  { id: 'channel-entry', label: 'CHANNEL NUMBER POP-UP', group: 'popups', short: 'Channel number' },
  { id: 'volume-indicator', label: 'VOLUME POP-UP', group: 'popups', short: 'Volume' },
  { id: 'timeshift-badge', label: 'TIME SHIFT BADGE', group: 'popups', short: 'Time shift' },
  { id: 'vcr-osd', label: 'VCR / TIME MACHINE CARD', group: 'popups', short: 'VCR / time machine' },
  { id: 'ticker-bar', label: 'TEXT TICKER', group: 'ticker', short: 'Text ticker' },
];

// ticker-bar is the only target in the list above that can also be
// customized per-channel (ch.tickerLayout, channels.js) — every other
// target is box-wide only (S.config.display.overlayLayouts[id]). Kept as an
// explicit set rather than a per-target flag since it's a single entry today.
const PER_CHANNEL_OVERLAY_TARGET_IDS = new Set(['ticker-bar']);

/**
 * Picks the saved overlay layout profile that matches the context, preferring the most specific
 * (aspect and resolution both set).
 * @param {?Array<object>} profiles Saved layout profiles ({ aspect?, resolution?, x, y, ... }).
 * @param {object} context The display mode to match ({ aspect, resolution }).
 * @returns {?object} The best profile, or null.
 */
function pickOverlayLayout(profiles, context) {
  return (profiles || [])
    .filter((profile) => (!profile.aspect || profile.aspect === context.aspect)
      && (!profile.resolution || profile.resolution === context.resolution))
    .sort((a, b) => Number(Boolean(b.aspect)) + Number(Boolean(b.resolution))
      - Number(Boolean(a.aspect)) - Number(Boolean(a.resolution)))[0] || null;
}

/**
 * The display mode overlay layouts are matched against: the content's own when the logo bug
 * auto-adjusts, else the effective one.
 * @returns {{aspect: string, resolution: string, windowMode: string}} The display mode.
 */
export function resolveOverlayLayoutContext() {
  return S.config.display && S.config.display.logoBugAutoAdjust
    ? resolveContentDisplayMode()
    : resolveEffectiveDisplayMode();
}

/**
 * The width of the frame a saved overlay position was laid out on.
 * A few OVERLAY_LAYOUT_TARGETS rely on their own CSS `transform` (not just
 * `left`/`top`) for default (no saved custom-position profile) centering —
 * overlays.css's `left:50%; transform:translateX(-50%);` idiom. Overwriting
 * `transform` outright, the way the KEEP OVERLAYS AT FULL RESOLUTION
 * counter-scale below does, would silently un-center these. Not needed once
 * a custom profile exists for a target — the layout editor already
 * repositions those by explicit top-left corner instead (transform-
 * origin:'top left', no base transform), same as it always has; this is
 * purely for preserving each target's own DEFAULT appearance.
 * The width of the frame a saved position was laid out on: a 16:9 or 4:3
 * placement was made on a screen of that shape at this height, whatever shape
 * the picture is now. Placements with no shape were made on the current frame.
 * @param {?object} profile The saved layout profile.
 * @param {number} height The current frame height.
 * @param {number} currentWidth The current frame width.
 * @returns {number} The authored frame width.
 */
export function authoredFrameWidth(profile, height, currentWidth) {
  if (profile && profile.aspect === '4:3') return height * 4 / 3;
  if (profile && profile.aspect === '16:9') return height * 16 / 9;
  return currentWidth;
}

/**
 * A badge's saved x or y is a share of the frame it was laid out on (whole);
 * the gap it leaves to the nearer edge of that frame is kept, in pixels, as the
 * gap to the picture's edge (start..start+span). The left/top it needs does not
 * depend on the badge's own size: a badge near the far edge keeps its far gap
 * because its near edge keeps the same distance from the far edge of the frame.
 * @param {number} percent The saved position, as a percent of `whole`.
 * @param {number} start Where the picture starts on that axis, in layer pixels.
 * @param {number} span The picture's size on that axis, in layer pixels.
 * @param {number} whole The size of the frame the position was laid out on.
 * @returns {number} The left or top, in layer pixels.
 */
export function badgePosition(percent, start, span, whole) {
  if (!(whole > 0)) return start + (percent / 100) * span;
  const at = (percent / 100) * whole;
  const pos = at >= whole / 2 ? start + span - (whole - at) : start + at;
  return Math.min(Math.max(start, pos), start + span);
}

/**
 * The inverse: the saved percent that puts a badge's left/top at `position`.
 * The layout editor draws and drags the badge where it lands, then stores this.
 * @param {number} position The left or top, in layer pixels.
 * @param {number} start Where the picture starts on that axis, in layer pixels.
 * @param {number} span The picture's size on that axis, in layer pixels.
 * @param {number} whole The size of the frame the position was laid out on.
 * @returns {number} The percent to save.
 */
export function badgeStoredPercent(position, start, span, whole) {
  if (!(whole > 0)) return span > 0 ? Math.max(0, (position - start) / span * 100) : 0;
  const fromStart = position - start;
  const fromEnd = whole - (start + span - position);
  const startValid = fromStart < whole / 2;
  const endValid = fromEnd >= whole / 2;
  const useEnd = endValid && (!startValid || (start + span - position) < fromStart);
  return Math.max(0, (useEnd ? fromEnd : fromStart) / whole * 100);
}

// The corner badges that sit on the picture rather than on the screen, like
// the logo bug (DISPLAY › Logo bug › Keep the bug on the picture). Their CSS
// offsets add --picture-inset-* (overlays.css); a saved custom position keeps
// its gap to the nearer edge of the frame it was laid out on (badgePosition).
// The cards and bars stay on the screen.
export const PICTURE_FOLLOWING_OVERLAYS = new Set(['rating-bug', 'episode-status-bug', 'capability-badge', 'timeshift-badge']);
let pictureInsets = { left: 0, top: 0, right: 0, bottom: 0 };
let insetsLayerSize = '';

/**
 * Where a saved badge position lands on the picture, in the overlay layer's
 * pixels, or null when it is placed on the screen.
 * @param {string} id The overlay target id.
 * @param {object} profile The saved layout profile ({ x, y, aspect? }).
 * @returns {?{left: number, top: number}} The position, or null.
 */
function placedOnPicture(id, profile) {
  if (!PICTURE_FOLLOWING_OVERLAYS.has(id)) return null;
  if (S.config && S.config.display && S.config.display.logoBugFollowPicture === false) return null;
  const layer = document.getElementById('overlay-extend-layer');
  if (!layer || !layer.clientWidth || !layer.clientHeight) return null;
  const width = layer.clientWidth;
  const height = layer.clientHeight;
  const frameWidth = authoredFrameWidth(profile, height, width);
  return {
    left: badgePosition(profile.x, pictureInsets.left, width - pictureInsets.left - pictureInsets.right, frameWidth),
    top: badgePosition(profile.y, pictureInsets.top, height - pictureInsets.top - pictureInsets.bottom, height),
  };
}

/**
 * Measures the picture's insets inside the overlay layer, stores them in `pictureInsets` and the
 * `--picture-inset-*` vars, and re-runs `applyOverlayLayouts` when they change.
 * How far the picture is in from each edge of the overlay layer, in the
 * layer's own pixels (black bars, or the docked guide). Zero when the picture
 * fills the layer, or the bug is set to ignore the picture.
 */
export function applyPictureInsets() {
  const layer = document.getElementById('overlay-extend-layer');
  const picture = S.pictureRect;
  const follow = !(S.config && S.config.display && S.config.display.logoBugFollowPicture === false);
  let next = { left: 0, top: 0, right: 0, bottom: 0 };
  if (layer && crtContainer && picture && follow && crtContainer.clientWidth && crtContainer.clientHeight && layer.clientWidth && layer.clientHeight) {
    const crt = crtContainer.getBoundingClientRect();
    const box = layer.getBoundingClientRect();
    const crtX = crt.width / crtContainer.clientWidth;
    const crtY = crt.height / crtContainer.clientHeight;
    const layerX = box.width / layer.clientWidth;
    const layerY = box.height / layer.clientHeight;
    const left = crt.left + picture.left * crtX;
    const top = crt.top + picture.top * crtY;
    const right = left + picture.width * crtX;
    const bottom = top + picture.height * crtY;
    const gap = (value) => (value < 1 ? 0 : Math.round(value));
    next = {
      left: gap((left - box.left) / layerX),
      top: gap((top - box.top) / layerY),
      right: gap((box.right - right) / layerX),
      bottom: gap((box.bottom - bottom) / layerY),
    };
  }
  const layerSize = layer ? `${layer.clientWidth}x${layer.clientHeight}` : '';
  if (layerSize === insetsLayerSize && Object.keys(next).every((side) => next[side] === pictureInsets[side])) return;
  insetsLayerSize = layerSize;
  pictureInsets = next;
  Object.keys(next).forEach((side) => layer && layer.style.setProperty(`--picture-inset-${side}`, `${next[side]}px`));
  applyOverlayLayouts();
}
window.addEventListener('reruntv:picture-framed', applyPictureInsets);
window.addEventListener('resize', applyPictureInsets);

const OVERLAY_BASE_TRANSFORMS = {
  'upnext-bar': 'translateX(-50%)',
  'format-disclaimer-card': 'translateX(-50%)',
  'content-advisory-card': 'translateX(-50%)',
};

/**
 * The saved placement of one overlay target for what is on screen now, or null when it has none.
 * @param {string} id The OVERLAY_LAYOUT_TARGETS id.
 * @returns {?object} The profile ({ x, y, scale, ... }), or null.
 */
export function savedOverlayLayout(id) {
  return pickOverlayLayout(overlayProfilesFor(id, getChannel(S.currentNumber)), resolveOverlayLayoutContext()) || null;
}

/**
 * A channel's own placements for an overlay target (ch.overlayLayouts[id], or ch.tickerLayout for
 * the ticker), or null when it follows the box (docs/design/18 §4.3).
 * @param {?object} ch The channel config.
 * @param {string} id The OVERLAY_LAYOUT_TARGETS id.
 * @returns {?Array<object>} The channel's profiles, or null.
 */
export function channelOverlayProfiles(ch, id) {
  if (!ch) return null;
  if (PER_CHANNEL_OVERLAY_TARGET_IDS.has(id)) return ch.tickerLayout != null ? ch.tickerLayout : null;
  const own = ch.overlayLayouts && ch.overlayLayouts[id];
  return Array.isArray(own) ? own : null;
}

/**
 * The placements an overlay target uses on a channel: the channel's own, else the box's.
 * @param {string} id The OVERLAY_LAYOUT_TARGETS id.
 * @param {?object} ch The channel config (the tuned one).
 * @returns {Array<object>} The profiles (may be empty).
 */
export function overlayProfilesFor(id, ch) {
  const own = channelOverlayProfiles(ch, id);
  if (own != null) return own;
  return ((S.config.display && S.config.display.overlayLayouts) || {})[id] || [];
}

/**
 * Positions every overlay target from its saved layout profile for the current display mode (per
 * channel for the ticker), then refreshes the picture insets.
 */
export function applyOverlayLayouts() {
  const context = resolveOverlayLayoutContext();
  const ch = getChannel(S.currentNumber);
  // KEEP OVERLAYS AT FULL RESOLUTION (DISPLAY > APP DISPLAY MODE) — only
  // still relevant to ticker-bar now. Every OTHER OVERLAY_LAYOUT_TARGETS
  // element is an #app-level sibling of #display-frame today (index.html,
  // see the comment above #overlay-extend-layer), specifically so it's no
  // longer subject to #display-frame's own simulated-resolution transform/
  // zoom at all — it renders at native sharpness unconditionally now,
  // regardless of this setting, with nothing left to counter-scale.
  // ticker-bar couldn't make that same move (a plugin injects its DOM at
  // runtime, not core markup here), so it's still nested inside
  // #display-frame and still needs this counter-scale to match native size.
  // A simulated resolution tier shrinks #display-frame's own DOM to a tiny
  // fixed pixel box (--display-frame-width/height), applies a compensating
  // CSS `zoom` (--display-content-zoom) so that tiny box's own layout still
  // fits without overlapping/clipping, then blows the whole thing back up
  // to fill the real letterboxed target via `transform: scale()`
  // (--display-frame-scale) — see applyDisplayMode below. Both stages
  // multiply together; dividing out their product cancels both, landing
  // ticker-bar back at the same size it'd render at RESOLUTION: NATIVE
  // regardless of which tier the video itself is simulating.
  const overlaysNativeSize = !!(S.config.displayMode && S.config.displayMode.overlaysNativeSize);
  let tickerInvScale = 1;
  if (overlaysNativeSize) {
    const root = document.documentElement.style;
    const frameScale = parseFloat(root.getPropertyValue('--display-frame-scale')) || 1;
    const contentZoom = parseFloat(root.getPropertyValue('--display-content-zoom')) || 1;
    const combined = frameScale * contentZoom;
    tickerInvScale = combined ? 1 / combined : 1;
  }

  OVERLAY_LAYOUT_TARGETS.forEach(({ id }) => {
    const element = document.getElementById(id);
    const profile = pickOverlayLayout(overlayProfilesFor(id, ch), context);
    if (!element) return;
    const invScale = id === 'ticker-bar' ? tickerInvScale : 1;
    if (!profile && invScale === 1) {
      // No custom position and no counter-scale needed — but a PREVIOUS
      // call may have left an inline transform behind (KEEP OVERLAYS AT
      // FULL RESOLUTION just got turned back off, or resolution changed
      // back to native). Explicitly clear it (empty string, not 'none' —
      // that would permanently kill a target like upnext-bar's own CSS
      // centering transform instead of just handing control back to it)
      // rather than leaving it stuck at whatever scale was last applied.
      element.style.transform = '';
      element.style.transformOrigin = '';
      return;
    }
    const base = (!profile && OVERLAY_BASE_TRANSFORMS[id]) ? `${OVERLAY_BASE_TRANSFORMS[id]} ` : '';
    if (profile) {
      // A badge on the picture keeps its gap to the nearer edge of the frame
      // it was laid out on, as pixels from the picture's edge.
      const placed = placedOnPicture(id, profile);
      element.style.left = placed ? `${placed.left}px` : `${profile.x}%`;
      element.style.top = placed ? `${placed.top}px` : `${profile.y}%`;
      element.style.right = 'auto';
      element.style.bottom = 'auto';
    }
    if (id === 'ticker-bar') {
      // width/height profile (percentages of the screen), not the generic
      // scale-factor model the other targets use — see
      // normalizeOverlayLayoutProfiles (channels.js) for why: the ticker bar
      // has no natural intrinsic size to scale from.
      if (profile) {
        element.style.width = `${profile.width}%`;
        element.style.height = `${profile.height}%`;
      }
      element.style.transformOrigin = 'top left';
      element.style.transform = invScale === 1 ? 'none' : `${base}scale(${invScale})`;
    } else {
      element.style.transformOrigin = 'top left';
      const baseScale = profile ? (profile.scale || 1) : 1;
      element.style.transform = `${base}scale(${baseScale * invScale})`;
    }
  });
}

/**
 * EXTEND GUIDE & OVERLAYS TO FULL SCREEN (DISPLAY > APP DISPLAY MODE) — two
 * consumers share these four vars: #guide-grid itself, and
 * #overlay-extend-layer (tokens.css), the wrapper around every other
 * OVERLAY_LAYOUT_TARGETS badge except ticker-bar. Both are direct #app
 * children now (index.html), sized/positioned entirely by these vars rather
 * than inheriting #display-frame's own box the way they used to as
 * descendants. Off (default): reproduces #display-frame's own centered
 * (targetW x targetH) rect exactly, so the guide and badges stay confined
 * to the video's simulated content box — today's behavior, unchanged. On:
 * they instead cover the real #app window (availW x availH), independent
 * of whatever aspect/resolution the video itself is simulating.
 * @param {object} size The layout sizes, in pixels.
 * @param {number} size.availW The `#app` width.
 * @param {number} size.availH The `#app` height.
 * @param {number} size.targetW The simulated picture width.
 * @param {number} size.targetH The simulated picture height.
 */
function applyExtendLayerBounds({
  availW, availH, targetW, targetH,
}) {
  const root = document.documentElement.style;
  const fullScreen = !!(S.config.displayMode && S.config.displayMode.uiExtent === 'fullscreen');
  if (fullScreen) {
    root.setProperty('--guide-grid-left', '0px');
    root.setProperty('--guide-grid-top', '0px');
    root.setProperty('--guide-grid-width', `${availW}px`);
    root.setProperty('--guide-grid-height', `${availH}px`);
  } else {
    root.setProperty('--guide-grid-left', `${(availW - targetW) / 2}px`);
    root.setProperty('--guide-grid-top', `${(availH - targetH) / 2}px`);
    root.setProperty('--guide-grid-width', `${targetW}px`);
    root.setProperty('--guide-grid-height', `${targetH}px`);
  }
  // The layer's box just changed, so how far the picture sits inside it did too.
  applyPictureInsets();
}

// The screen shape last announced with the 'reruntv:display-mode' window event.
let announcedAspect = null;

/**
 * Applies the effective display mode (applyDisplayModeNow) and, when the screen shape changed,
 * fires a 'reruntv:display-mode' window event. The cable-guide size cap listens: a 4:3 screen
 * leaves more room under the header than a 16:9 one (cable-guide/index.js applyGridScale).
 */
export function applyDisplayMode() {
  applyDisplayModeNow();
  const { aspect } = resolveEffectiveDisplayMode();
  if (aspect === announcedAspect) return;
  announcedAspect = aspect;
  window.dispatchEvent(new CustomEvent('reruntv:display-mode', { detail: { aspect } }));
}

// ---------- Full-width hint bar ----------
// The hint bar normally sits under the picture inside #display-frame, so a 4:3
// box (or a simulated resolution) makes it only as wide as the picture. With
// Look › Clock & hint bar › "Hint bar spans the whole screen" on, it moves out
// to the bottom of #app, edge to edge, and the frame is fitted into the space
// above it (#app's padding-bottom), so it still pushes the picture up rather
// than covering it.
const hintBarHome = hintBarEl ? { parent: hintBarEl.parentElement, next: hintBarEl.nextSibling } : null;
let hintBarFullWidthApplied = false;

/**
 * Whether the hint bar should span the whole window (display.hintBarFullWidth).
 * @returns {boolean} True when the setting is on.
 */
function hintBarFullWidth() {
  return !!(S.config && S.config.display && S.config.display.hintBarFullWidth === true);
}

/**
 * Puts the hint bar where the setting says (under the picture, or along the
 * bottom of the window) and reserves its height at the bottom of #app.
 * @param {?HTMLElement} appEl The #app element.
 * @param {boolean} setupShowing Whether the setup screen is up (the bar is hidden then).
 * @returns {number} The height reserved for the bar, in pixels.
 */
function placeHintBar(appEl, setupShowing) {
  if (!hintBarEl || !hintBarHome || !appEl) return 0;
  const full = hintBarFullWidth();
  hintBarFullWidthApplied = full;
  if (full && hintBarEl.parentElement !== appEl) {
    appEl.appendChild(hintBarEl);
  } else if (!full && hintBarEl.parentElement !== hintBarHome.parent) {
    const next = hintBarHome.next && hintBarHome.next.parentNode === hintBarHome.parent ? hintBarHome.next : null;
    hintBarHome.parent.insertBefore(hintBarEl, next);
  }
  hintBarEl.classList.toggle('hint-bar-full-width', full);
  const reserve = full && !setupShowing ? hintBarEl.offsetHeight : 0;
  appEl.style.paddingBottom = reserve ? `${reserve}px` : '';
  return reserve;
}

/**
 * Re-applies the display mode when the full-width hint bar setting changed
 * (from setup, the TV menu, undo or another window).
 */
function syncHintBarPlacement() {
  if (hintBarFullWidth() !== hintBarFullWidthApplied) applyDisplayMode();
}
onHistoryChange(syncHintBarPlacement);
window.addEventListener('reruntv:config-replaced', syncHintBarPlacement);

// The bar's height changes as it slides in and out (H) or wraps to a second
// line; the frame above it follows, one fit per frame at most.
let hintBarFitQueued = false;
if (hintBarEl && typeof ResizeObserver === 'function') {
  new ResizeObserver(() => {
    if (!hintBarFullWidthApplied || hintBarFitQueued) return;
    hintBarFitQueued = true;
    requestAnimationFrame(() => {
      hintBarFitQueued = false;
      applyDisplayModeNow();
    });
  }).observe(hintBarEl);
}

/**
 * Applies the effective display mode: the window aspect lock, the display frame's simulated size
 * and resolution, the overlay layer bounds and the overlay layouts.
 */
function applyDisplayModeNow() {
  if (!displayFrameEl) return;
  const { aspect, windowMode, resolution } = resolveEffectiveDisplayMode();
  const ratio = ASPECT_RATIOS[aspect] || ASPECT_RATIOS['16:9'];
  const root = document.documentElement.style;

  const lockKey = windowMode === 'lockWindow' ? aspect : null;
  if (lockKey !== lastAppliedLock && window.api && window.api.setAspectLock) {
    lastAppliedLock = lockKey;
    window.api.setAspectLock(lockKey);
  }

  // The always-on letterbox/pillarbox target: the biggest box of the chosen
  // aspect that fits inside #app's real on-screen size. CSS's own
  // `aspect-ratio` property can't do this by itself here — it only
  // constrains whichever dimension is `auto`, but #display-frame needs both
  // dimensions explicit to also support the simulated-resolution transform
  // below — so both the native and simulated-resolution cases compute this
  // target in JS instead.
  const appEl = displayFrameEl.parentElement;
  const setupShowing = setupScreen && !setupScreen.classList.contains('hidden');
  const hintReserve = placeHintBar(appEl, setupShowing);
  const availW = appEl ? appEl.clientWidth : window.innerWidth;
  const availH = Math.max(1, (appEl ? appEl.clientHeight : window.innerHeight) - hintReserve);

  // The Control Center is an administration workspace, not set-top-box
  // output. Keeping it inside a simulated 4:3/240-line frame produced large
  // pillarboxes and needlessly tiny forms on modern displays. Give Setup the
  // whole application canvas while leaving TV, channel cards, and both guide
  // modes faithful to the selected box aspect/resolution. The window aspect
  // lock remains the user's explicit window preference; only the content
  // frame is decoupled here.
  const setupVisible = setupShowing;
  displayFrameEl.classList.toggle('display-frame-control-center', Boolean(setupVisible));
  if (setupVisible) {
    root.setProperty('--display-frame-width', `${Math.max(1, availW)}px`);
    root.setProperty('--display-frame-height', `${Math.max(1, availH)}px`);
    root.setProperty('--display-frame-transform', 'none');
    root.setProperty('--display-frame-image-rendering', 'auto');
    root.setProperty('--display-content-zoom', '1');
    root.setProperty('--display-frame-scale', '1');
    applyExtendLayerBounds({
      availW, availH, targetW: availW, targetH: availH,
    });
    return;
  }

  const targetW = Math.max(1, Math.min(availW, availH * ratio));
  const targetH = targetW / ratio;

  if (resolution === 'native') {
    root.setProperty('--display-frame-width', `${targetW}px`);
    root.setProperty('--display-frame-height', `${targetH}px`);
    root.setProperty('--display-frame-transform', 'none');
    root.setProperty('--display-frame-image-rendering', 'auto');
    root.setProperty('--display-content-zoom', '1');
    root.setProperty('--display-frame-scale', '1');
    applyExtendLayerBounds({
      availW, availH, targetW, targetH,
    });
    applyOverlayLayouts();
    return;
  }

  // Render the real DOM at a small fixed pixel box (period-correct line
  // count), then scale it up to fill the same letterboxed target area —
  // chunky/blocky like real old hardware, not just a smaller sharp frame.
  // transform-origin:center (tokens.css) plus #app's flex-centering means
  // scaling this small centered box up stays centered with no translate math.
  const lines = RESOLUTION_LINES[resolution] || RESOLUTION_LINES.sd480;
  const boxHeight = lines;
  const boxWidth = Math.round(lines * ratio);
  root.setProperty('--display-frame-width', `${boxWidth}px`);
  root.setProperty('--display-frame-height', `${boxHeight}px`);
  root.setProperty('--display-frame-image-rendering', 'pixelated');
  const scale = targetW / boxWidth;
  root.setProperty('--display-frame-transform', `scale(${scale})`);
  root.setProperty('--display-content-zoom', String(Math.min(1, boxHeight / CONTENT_REFERENCE_HEIGHT)));
  // Raw numeric scale (unlike --display-frame-transform's full `scale(N)`
  // string) — tokens.css uses this to pre-inflate <option> font-size (a
  // native <select> popup never receives the transform above, so its text
  // would otherwise render at a fraction of how big the closed select's
  // OWN text appears on screen once magnified by it).
  root.setProperty('--display-frame-scale', String(scale));
  applyExtendLayerBounds({
    availW, availH, targetW, targetH,
  });
  applyOverlayLayouts();
}

// The px sizes/scale computed above are a snapshot of #app's size at call
// time — unlike a pure-CSS aspect-ratio box (which would reflow on its own),
// they need recomputing on every resize, or the frame stops matching the
// window after one.
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(applyDisplayMode, 100);
});

/**
 * showTvScreen/showSetupScreen (app.js) call this instead of plain
 * applyDisplayMode() — a screen switch is just a `.hidden` class toggle
 * between siblings under #app, not a real window resize, so it fires no
 * `resize` event for the listener above to catch a stale read with. Found
 * live: on the very first Setup -> TV transition after onboarding, #app's
 * measured size can lag one frame behind the window's real (already-
 * maximized) geometry, baking a too-small letterbox target into the fixed-px
 * CSS vars with nothing to ever re-trigger a fix — until the next channel
 * tune, itself a coincidental fix via applyDisplayMode()'s other call sites,
 * not a dedicated one. Re-measuring one frame later catches that race
 * without needing to reproduce its exact trigger.
 */
export function applyDisplayModeSettled() {
  applyDisplayMode();
  requestAnimationFrame(applyDisplayMode);
}
