// App-wide interface scaling for high-resolution displays. Sizes are worked
// out in the display's real pixels, not Windows/macOS display scaling: a 4K TV
// looks the same at 100% and at 300% Windows scaling (Auto gives it a
// 1920x1080 page either way), and a manual size means the same on every
// screen. BrowserWindow bounds are device-independent pixels, so the bounds
// are multiplied up by the display's scale factor and the zoom divided back.

const UI_SCALE_FACTORS = Object.freeze({
  '100': 1,
  '125': 1.25,
  '150': 1.5,
  '175': 1.75,
  '200': 2,
  '250': 2.5,
  '300': 3,
});

/**
 * Picks an interface scale step from the window's content size.
 * @param {object} [bounds] The content bounds in device-independent pixels.
 * @param {number} [bounds.width=0] Width.
 * @param {number} [bounds.height=0] Height.
 * @returns {number} 1, 1.25, 1.5, 1.75 or 2.
 */
function autoUiScaleForBounds({ width = 0, height = 0 } = {}) {
  // The interface was originally tuned around a 1600x900 canvas. Scale in
  // discrete steps so small window resizes do not make text subtly breathe.
  const fit = Math.min(width / 1600, height / 900);
  if (fit >= 2) return 2;
  if (fit >= 1.7) return 1.75;
  if (fit >= 1.45) return 1.5;
  if (fit >= 1.2) return 1.25;
  return 1;
}

/**
 * Coerces a display scale factor (Windows display scaling, 1 = 100%) to a positive number.
 * @param {*} scaleFactor The scale factor.
 * @returns {number} The scale factor, 1 when missing or invalid.
 */
function normalizeScaleFactor(scaleFactor) {
  const value = Number(scaleFactor);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * Returns the zoom for a preference, in the display's real pixels: the step for the bounds times
 * the scale factor (Auto) or the manual size, divided by the scale factor.
 * @param {string} preference `auto` or a percentage key such as `150`.
 * @param {object} bounds The content bounds in device-independent pixels.
 * @param {number} [scaleFactor=1] The display's scale factor (Windows display scaling).
 * @returns {number} The zoom factor.
 */
function resolveUiScale(preference, bounds, scaleFactor = 1) {
  const sf = normalizeScaleFactor(scaleFactor);
  const { width = 0, height = 0 } = bounds || {};
  const physical = UI_SCALE_FACTORS[String(preference)] || autoUiScaleForBounds({ width: width * sf, height: height * sf });
  return physical / sf;
}

/**
 * The scale factor of the display a window's bounds sit on.
 * @param {object} bounds The window's bounds.
 * @returns {number} The scale factor, 1 when Electron's screen isn't available (tests).
 */
function displayScaleFactorFor(bounds) {
  try {
    const { screen } = require('electron');
    return normalizeScaleFactor(screen.getDisplayMatching(bounds).scaleFactor);
  } catch (e) {
    return 1;
  }
}

/**
 * Coerces a stored preference to `auto` or a known percentage key.
 * @param {*} preference The stored value.
 * @returns {string} The preference.
 */
function normalizeUiScalePreference(preference) {
  const value = String(preference || 'auto');
  return value === 'auto' || Object.prototype.hasOwnProperty.call(UI_SCALE_FACTORS, value)
    ? value
    : 'auto';
}

// The largest page zoom ever applied, whatever the preference and multiplier:
// a 4K TV on Auto (2x) with setup's TV-mode size (1.5x) stays at 3x, which is
// still a 1280-pixel-wide page. (In device-independent pixels, so at 300%
// Windows scaling the cap is never reached.)
const MAX_ZOOM_FACTOR = 3;

/**
 * Coerces an extra zoom multiplier (setup's TV-mode size, docs/design/15) to 1-2.
 * @param {*} multiplier The requested multiplier.
 * @returns {number} The multiplier, 1 when missing or out of range.
 */
function normalizeUiScaleMultiplier(multiplier) {
  const value = Number(multiplier);
  return Number.isFinite(value) && value >= 1 && value <= 2 ? value : 1;
}

// The narrowest page setup keeps when the multiplier enlarges it: setup.css
// folds the sidebar to an icon rail below 1100 px, so a remote user on a
// small canvas (a 4K TV at 300 % Windows scaling is 1280 wide) still gets
// the full setup, only as big as that allows.
const MIN_SETUP_PAGE_WIDTH = 1100;

/**
 * The zoom with an extra multiplier on top of the base scale: never more than leaves the page
 * MIN_SETUP_PAGE_WIDTH wide (but never less than the base), and never more than MAX_ZOOM_FACTOR.
 * @param {number} base The interface scale.
 * @param {number} multiplier The extra multiplier, 1-2.
 * @param {number} width The window's content width in device-independent pixels.
 * @returns {number} The zoom factor.
 */
function zoomWithMultiplier(base, multiplier, width) {
  if (multiplier <= 1) return Math.min(MAX_ZOOM_FACTOR, base);
  const widest = width > 0 ? width / MIN_SETUP_PAGE_WIDTH : base * multiplier;
  return Math.min(MAX_ZOOM_FACTOR, Math.max(base, Math.min(base * multiplier, widest)));
}

/**
 * Sets a window's page zoom to match the scale preference, times an extra multiplier.
 * @param {?BrowserWindow} window The window.
 * @param {string} [preference='auto'] The scale preference.
 * @param {number} [multiplier=1] Extra zoom on top of it, 1-2 (setup's TV-mode size while it is open).
 * @param {number} [scaleFactor] The display's scale factor; read from the display the window is on when omitted.
 * @returns {number} The zoom factor applied (1 for a missing window).
 */
function applyWindowUiScale(window, preference = 'auto', multiplier = 1, scaleFactor) {
  if (!window || window.isDestroyed()) return 1;
  const normalized = normalizeUiScalePreference(preference);
  const bounds = window.getContentBounds();
  const sf = scaleFactor === undefined ? displayScaleFactorFor(window.getBounds ? window.getBounds() : bounds) : scaleFactor;
  const base = resolveUiScale(normalized, bounds, sf);
  const factor = zoomWithMultiplier(base, normalizeUiScaleMultiplier(multiplier), bounds.width);
  if (window.webContents.getZoomFactor() !== factor) window.webContents.setZoomFactor(factor);
  return factor;
}

module.exports = {
  UI_SCALE_FACTORS,
  applyWindowUiScale,
  autoUiScaleForBounds,
  displayScaleFactorFor,
  normalizeUiScaleMultiplier,
  normalizeUiScalePreference,
  resolveUiScale,
  zoomWithMultiplier,
};
