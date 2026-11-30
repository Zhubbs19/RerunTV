// "Remove baked-in black bars" (DISPLAY › Picture, config.display.removeBakedBars):
// content with letterbox/pillarbox bars burned into the video gets its picture
// framed without them, so a widescreen film fills the screen the way it would
// on a real channel and the logo bug isn't left sitting on a bar.
//
// The page can't see pixels (media is served from app://media, another origin),
// so each local file is checked once by ffmpeg in main (main/media/cropdetect.js,
// cached) and the box is applied by applyTvBezel (power.js) via
// currentBakedCrop(). Same shape as the volume leveler (leveler.js).
//
// Host window only: the LAN viewer's shim has no getCrop.

import { player } from '../core/dom.js';
import { S } from '../core/state.js';
import { lineupMediaItems, mediaPathFromUrl } from './leveler-model.js';
import { refreshPictureArea } from './power.js';

const SWEEP_START_DELAY_MS = 30 * 1000;
// path -> { x, y, w, h } as fractions of the frame, or null for "no bars".
const known = new Map();
let installed = false;
let sweepStarted = false;

/**
 * @returns {boolean} True when "Remove baked-in black bars" is on.
 */
export function bakedBarsEnabled() {
  return !!(S.config && S.config.display && S.config.display.removeBakedBars);
}

/**
 * The logo bug sits on the picture, so it needs the bars found even when they
 * aren't being removed.
 * @returns {boolean} True unless the logo bug is set not to follow the picture.
 */
function logoFollowsPicture() {
  return !!(S.config && S.config.display && S.config.display.logoBugFollowPicture !== false);
}

/**
 * @returns {boolean} True when bar detection is needed for either use.
 */
function detectionWanted() {
  return bakedBarsEnabled() || logoFollowsPicture();
}

/**
 * @returns {?string} The media path of the file in the player.
 */
function loadedPath() {
  return mediaPathFromUrl(player.currentSrc || player.src);
}

/**
 * The picture box for the file in the player right now, or null when the
 * option is off, the file has no bars, or it hasn't been checked yet (it plays
 * as it always did until the answer lands, then re-frames).
 * @returns {?object} `{ x, y, w, h }` as fractions of the frame, or `null`.
 */
export function currentBakedCrop() {
  if (!bakedBarsEnabled()) return null;
  const filePath = loadedPath();
  return (filePath && known.get(filePath)) || null;
}

/**
 * Same box, but whether or not the bars are being removed: for placing the
 * logo bug on the picture when the frame still shows its bars.
 * @returns {?object} `{ x, y, w, h }` as fractions of the frame, or `null`.
 */
export function currentPictureCrop() {
  if (!detectionWanted()) return null;
  const filePath = loadedPath();
  return (filePath && known.get(filePath)) || null;
}

/**
 * Asks main for the loaded file's bars, once per file, and re-frames when they arrive.
 */
function onLoadedMetadata() {
  if (!detectionWanted()) return;
  const filePath = loadedPath();
  if (!filePath || known.has(filePath)) return;
  // Audio only (a photo slideshow's music): there is no picture to look for bars in.
  if (player.videoWidth === 0 && player.videoHeight === 0) return;
  const duration = Number.isFinite(player.duration) ? player.duration : 0;
  Promise.resolve(window.api.getCrop(filePath, duration)).then((crop) => {
    known.set(filePath, crop || null);
    // Still the same file and it has bars: re-frame without them now.
    if (crop && loadedPath() === filePath) refreshPictureArea();
  }).catch(() => {});
}

/**
 * Applies config.display.removeBakedBars. Safe to call any time, as often as needed.
 */
export function applyBakedBars() {
  const api = window.api;
  if (!api || typeof api.getCrop !== 'function') return;
  if (!installed) {
    installed = true;
    player.addEventListener('loadedmetadata', onLoadedMetadata);
  }
  if (!bakedBarsEnabled()) {
    if (sweepStarted) api.cancelCropPrefetch().catch(() => {});
    sweepStarted = false;
    if (player.currentSrc) onLoadedMetadata();
  } else {
    if (!sweepStarted) {
      sweepStarted = true;
      // Check the rest of the lineup in the background, so later files are
      // framed correctly from their first frame. Held back while the app is
      // still starting up (boot, plugins, the first tune) so it doesn't
      // compete with them for the disk and CPU.
      setTimeout(() => {
        if (sweepStarted && bakedBarsEnabled()) api.prefetchCrops(lineupMediaItems(S.config)).catch(() => {});
      }, SWEEP_START_DELAY_MS);
    }
    if (player.currentSrc) onLoadedMetadata();
  }
  refreshPictureArea();
}
