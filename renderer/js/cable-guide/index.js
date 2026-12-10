// Entry point for the cable-guide UI's shared pieces. Pages (listings,
// program info, menus — later build steps) import from here; app.js calls
// installCableGuide() once at boot.
import { registerCoreHook } from '../plugin/host.js';
import { S, onHistoryChange } from '../core/state.js';
import { CABLE_GUIDE_UI, LEGACY_UI, effectiveGridScale } from './model.js';
import { currentUiMode } from './mode.js';
import { wholeRows } from './page.js';
import { syncListingsPicture } from './listings.js';
import { hidePictureBox, pictureBox, showPictureBox } from './picture-box.js';
import { installSetupShell } from './setup-shell.js';
import { resolveEffectiveDisplayMode } from '../display/mode.js';
import { registryDefaultForPath } from '../core/settings-registry.js';

export { createGuideHeader } from './header.js';
export { hidePictureBox, pictureBox, showPictureBox } from './picture-box.js';
export { currentUiMode } from './mode.js';

// Set once `installCableGuide()` has run.
let installed = false;

/**
 * Puts the live picture back where the header now leaves room for it, after the grid changed size without the screen resizing.
 */
function resyncPicture() {
  if (!pictureBox()) return;
  const grid = document.getElementById('guide-grid');
  const crt = document.querySelector('#tv-screen .crt');
  if (grid && !grid.classList.contains('hidden') && grid.classList.contains('full')) syncListingsPicture(grid, crt);
  else showPictureBox(crt);
}

// Where each usage mode's guide and menu size lives (docs/design/22 R4).
const GUIDE_SIZE_PATHS = { desktop: ['display', 'cableGuideScaleDesktop'], tv: ['display', 'cableGuideScaleTv'] };

/**
 * The guide and menu size setting for a usage mode, in percent: the box value, else the registry default.
 * @param {string} mode `desktop` or `tv`.
 * @returns {number} The percent.
 */
export function guideSizeFor(mode) {
  const path = GUIDE_SIZE_PATHS[mode === 'tv' ? 'tv' : 'desktop'];
  const value = Number(S.config && S.config.display && S.config.display[path[1]]);
  return Number.isFinite(value) && value > 0 ? value : Number(registryDefaultForPath(path)) || 100;
}

/**
 * Reads this usage mode's guide and menu size into --grid-scale (capped by effectiveGridScale for
 * this mode's grid and the box's screen shape), re-fitting the picture when it changed.
 */
export function applyGridScale() {
  const root = document.documentElement;
  const pct = guideSizeFor(root.dataset.mode);
  const base = parseFloat(getComputedStyle(root).getPropertyValue('--grid-base'));
  const aspect = resolveEffectiveDisplayMode().aspect === '4:3' ? 4 / 3 : 16 / 9;
  const scale = effectiveGridScale(pct, base, aspect);
  if (parseFloat(root.style.getPropertyValue('--grid-scale') || '1') === scale) return;
  if (scale === 1) root.style.removeProperty('--grid-scale');
  else root.style.setProperty('--grid-scale', String(scale));
  resyncPicture();
}

/**
 * Installs the cable-guide UI's shared pieces once: the layout-change hook and the setup shell.
 */
export function installCableGuide() {
  if (installed) return;
  installed = true;
  // Switching to a legacy theme while a cable-guide page is up must not leave
  // overlay plugins dodging a picture box that no longer exists.
  registerCoreHook('ui-mode-change', (mode) => { if (mode === LEGACY_UI) hidePictureBox(); });
  // Switching TV / desktop mode changes the grid (--grid-units) without
  // resizing the screen, so the pages' resize watches never fire: put the
  // picture back where the header now leaves room for it.
  window.addEventListener('usage-mode-change', () => { applyGridScale(); resyncPicture(); });
  // The On Screen size setting rescales the same grid. Its cap depends on the
  // base grid, which follows the layout (a theme switch) and the usage mode.
  applyGridScale();
  registerCoreHook('ui-mode-change', applyGridScale);
  // The cap depends on the screen shape too (4:3 leaves more room below the header).
  window.addEventListener('reruntv:display-mode', applyGridScale);
  onHistoryChange(applyGridScale);
  // The full guide shows whole channel rows above its hint line; the Mini
  // Guide already sizes itself to three.
  const guide = document.getElementById('guide-grid');
  const guideRows = guide && guide.querySelector('.guide-rows');
  // A layout or dock change resizes the grid, which re-fits it.
  if (guideRows) wholeRows(guideRows, () => currentUiMode() === CABLE_GUIDE_UI && guide.classList.contains('full') && !guide.classList.contains('docked'));
  installSetupShell();
}
