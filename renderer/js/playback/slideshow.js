// The on-screen half of photo slideshows (core/slideshow.js has the pure
// half). A photo is shown as the player element's own `poster`, not in a
// separate <img>: #player is the element every picture layout already moves
// and sizes (guide preview, cable-guide picture box, bezel, aspect and crop
// overrides, fades), and Chromium draws a poster with the element's
// `object-fit`, so a photo is letterboxed and positioned exactly like video
// would be with no layout of its own to keep in step.
//
// The slideshow's background music, when it has some, plays through the same
// player element: Chromium keeps drawing the poster for audio-only media, and
// the music then gets the box's volume, mute, fades and loudness leveler for
// free. Without music the player has no src. Either way nothing that watches
// video playback (the drift watchdog, the decoded-frame watch) runs for it;
// playChannelLive's slideshow branch (playback/core.js) advances photos on its
// own timer instead. Whatever next loads real video onto the player calls
// clearSlideshow() first, or the photo would show through while it loads.
import { player } from '../core/dom.js';
import { S } from '../core/state.js';

// A photo that hasn't decoded in this long is skipped rather than holding the slideshow up.
const PHOTO_DECODE_TIMEOUT_MS = 8000;

/**
 * Shows a photo on the player.
 * @param {string} url The photo's playable URL (`window.api.toFileUrl`).
 */
export function showSlideshowPhoto(url) {
  if (player.getAttribute('poster') !== url) player.poster = url;
}

/**
 * Whether a slideshow photo is on the player right now.
 * @returns {boolean} True while a photo poster is set.
 */
export function slideshowPhotoShowing() {
  return player.hasAttribute('poster');
}

/**
 * Stops the slideshow timer and takes any photo off the player. Called on every
 * tune and before anything else loads onto the player.
 */
export function clearSlideshow() {
  clearTimeout(S.slideshowTimer);
  S.slideshowTimer = null;
  clearTimeout(S.slideshowMusicTimer);
  S.slideshowMusicTimer = null;
  S.slideshowMusicPath = null;
  S.slideshowMusicGain = null;
  if (player.hasAttribute('poster')) player.removeAttribute('poster');
}

/**
 * Loads and decodes a photo before it is shown, so a large file never paints in strips.
 * @param {string} url The photo's URL.
 * @returns {Promise<boolean>} True once decoded; false if it failed or took too long.
 */
export function preloadPhoto(url) {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    const timer = setTimeout(() => done(false), PHOTO_DECODE_TIMEOUT_MS);
    img.onerror = () => { clearTimeout(timer); done(false); };
    img.src = url;
    img.decode().then(() => { clearTimeout(timer); done(true); }, () => { clearTimeout(timer); done(false); });
  });
}
