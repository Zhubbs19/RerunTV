// Where the live picture sits while a cable-guide page is up: a box in the
// header's top-right corner (cable-guide/model.js pictureBoxRect). Published
// so overlay plugins can stay clear of it, two ways:
//   html[data-picture-box] plus --picture-box-left/-top/-width/-height (px,
//     relative to the .crt screen) — for CSS
//   'picture-box-change' core hook — called with the rect, or null when the
//     picture is full screen again
// Pages call showPictureBox() when they open and hidePictureBox() when they
// close; moving #player into the box is the page's job (step 2 onward).
import { runCoreHooks } from '../plugin/host.js';
import { S, onHistoryChange } from '../core/state.js';
import { GRID_UNITS, pictureBoxRect, sameRect } from './model.js';

// The published picture box in `.crt` local pixels, or null while the picture is full screen.
let current = null;

/**
 * The grid width the page CSS is using right now (cable-guide.css sets
 * --grid-units per usage mode), so the box lands where the header leaves it.
 * @returns {number} The `--grid-units` value, or `GRID_UNITS` when unset.
 */
export function gridUnits() {
  // --grid-units is a calc() of these two, which a computed style leaves unevaluated.
  const style = getComputedStyle(document.documentElement);
  const base = parseFloat(style.getPropertyValue('--grid-base'));
  const scale = parseFloat(style.getPropertyValue('--grid-scale')) || 1;
  return base > 0 ? base / scale : GRID_UNITS;
}

/**
 * Whether pages show the program full screen and dimmed behind them instead of in the corner:
 * the Cloud '16 skin with Behind Cloud Guide menus set to dimmed (docs/design/22 §4, reference
 * A's 2014 guide).
 * @returns {boolean} True for the dimmed backdrop.
 */
export function dimmedBackdrop() {
  return document.documentElement.dataset.guideLayout === 'cloud'
    && !!(S.config && S.config.display && S.config.display.cloudBackdrop === 'dimmed');
}

const PICTURE_FITS = ['contain', 'cover', 'fill'];

/**
 * Writes PICTURE & SOUND › Picture in the guide (display.guidePictureFit) as --picture-box-fit,
 * the object-fit cable-guide.css gives the picture while it sits in the box.
 */
export function applyPictureBoxFit() {
  const value = S.config && S.config.display && S.config.display.guidePictureFit;
  document.documentElement.style.setProperty('--picture-box-fit', PICTURE_FITS.includes(value) ? value : 'contain');
}
// A change from setup, the TV menu, undo or another window.
onHistoryChange(applyPictureBoxFit);
window.addEventListener('reruntv:config-replaced', applyPictureBoxFit);

/**
 * Publishes a picture box as CSS variables and the 'picture-box-change' hook, if it changed. With
 * the dimmed backdrop a requested box becomes `html[data-cg-backdrop="dimmed"]` instead: the
 * picture stays full screen and the page draws translucent over it (cable-guide.css).
 * @param {?object} rect `{ left, top, width, height }` in `.crt` local pixels, or null to clear.
 */
function write(rect) {
  if (rect && dimmedBackdrop()) {
    document.documentElement.dataset.cgBackdrop = 'dimmed';
    rect = null;
  } else {
    delete document.documentElement.dataset.cgBackdrop;
  }
  if (sameRect(rect, current)) return;
  current = rect;
  const root = document.documentElement;
  if (rect) {
    applyPictureBoxFit();
    root.dataset.pictureBox = 'on';
    for (const key of ['left', 'top', 'width', 'height']) root.style.setProperty(`--picture-box-${key}`, `${rect[key]}px`);
  } else {
    delete root.dataset.pictureBox;
    for (const key of ['left', 'top', 'width', 'height']) root.style.removeProperty(`--picture-box-${key}`);
  }
  runCoreHooks('picture-box-change', rect ? { ...rect } : null);
}

/**
 * For a page that works out its own box (listings.js aligns it with a hole in
 * #guide-grid); rect is in the .crt's local pixels, or null.
 * @param {?object} rect `{ left, top, width, height }`, or null to clear.
 */
export function setPictureBox(rect) {
  write(rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null);
}

/**
 * Publishes the standard header-corner picture box for a screen.
 * @param {?HTMLElement} screenEl The `.crt` element; defaults to the TV screen's.
 * @returns {?object} The published rect, or null when there is no screen.
 */
export function showPictureBox(screenEl) {
  const crt = screenEl || document.querySelector('#tv-screen .crt');
  if (!crt) return null;
  write(pictureBoxRect(crt.clientWidth, crt.clientHeight, document.documentElement.dataset.guideLayout, gridUnits()));
  return current;
}

/**
 * Clears the picture box so the picture is full screen again.
 */
export function hidePictureBox() {
  write(null);
}

/**
 * Returns a copy of the published picture box.
 * @returns {?object} `{ left, top, width, height }`, or null when none is published.
 */
export function pictureBox() {
  return current ? { ...current } : null;
}
