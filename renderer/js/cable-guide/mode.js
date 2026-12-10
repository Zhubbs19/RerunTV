// Which on-screen UI the box shows. Since the legacy layout was retired
// (docs/design/22 §5.5) it is always the cable-guide layout; html[data-ui]
// stays, always 'cable-guide', so plug-ins that read it keep working, and the
// 'ui-mode-change' hook still runs once when it is first set.
//
// html[data-ui] sits next to html[data-mode] (desktop/TV), which is a
// different axis.
import { runCoreHooks } from '../plugin/host.js';
import { CABLE_GUIDE_UI } from './model.js';

/**
 * Reads which on-screen layout the page is showing: always the cable-guide layout.
 * @returns {string} `CABLE_GUIDE_UI`.
 */
export function currentUiMode() {
  return CABLE_GUIDE_UI;
}

/**
 * Makes sure html[data-ui] reads the cable-guide layout, running the 'ui-mode-change' hook if it
 * didn't already.
 */
export function setUiMode() {
  const root = document.documentElement;
  if (root.dataset.ui === CABLE_GUIDE_UI) return;
  root.dataset.ui = CABLE_GUIDE_UI;
  runCoreHooks('ui-mode-change', CABLE_GUIDE_UI);
}
