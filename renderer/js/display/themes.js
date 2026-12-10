// Guide/OSD skin. Sets the data-theme attribute on <html>, which the active
// theme pack's style.css keys its tokens off. Set on <html> (not just
// #tv-screen) so the setup screen re-skins along with the TV screen.
import { applyCrtState, applyTvBezel, pushRemoteState } from '../playback/power.js';
import { getThemePack, pluginStylesReady, runCoreHooks, themePackEntries } from '../plugin/host.js';
import { checkThemesWhenIdle } from './theme-check.js';
import { S } from '../core/state.js';
import { player } from '../core/dom.js';
import { getChannel } from '../core/channels.js';
import { effectiveThemeId, profileThemeOverride as profileOverrideFor } from './identity.js';
import { setUiMode } from '../cable-guide/mode.js';
import { applyDisplayMode } from './mode.js';
import { CABLE_GUIDE_UI, isCableGuidePack } from '../cable-guide/model.js';
import { companionThemeReport } from './companion-theme.js';

// The palette the frameless update-progress window (main-updater.js) knows,
// by its long-standing names. Read from body, where those names are
// read-aliases of the semantic tokens (tokens.css), so a converted pack that
// only sets --accent/--surface-1 reports correctly too.
const REPORTED_THEME_VARS = [
  '--ink', '--ink-deep', '--gold', '--cyan', '--paper', '--paper-dim', '--line',
  '--gradient-page', '--gradient-panel',
  // The cable-guide skins' dialog tokens, so the popup draws as that skin's
  // dialog; empty (so not sent) on a legacy theme.
  '--cg-font', '--cg-weight', '--cg-weight-strong', '--cg-text', '--cg-text-dim', '--cg-hilite',
  '--cg-text-shadow', '--cg-dialog', '--cg-dialog-rim', '--cg-radius', '--cg-focus', '--cg-focus-sheen',
  '--cg-sheen', '--cg-lift',
];

/**
 * Tells the phone companion about the box theme (companion-theme.js), pushing
 * fresh remote state only when the report changed.
 * @param {?string} boxThemeId The box theme id.
 * @param {?string} themeId The theme painted now.
 * @param {string} uiMode The on-screen layout.
 */
function reportCompanionTheme(boxThemeId, themeId, uiMode) {
  const computed = getComputedStyle(document.body || document.documentElement);
  const report = companionThemeReport({
    boxThemeId,
    paintedThemeId: themeId,
    uiMode,
    label: getThemePack(boxThemeId)?.label || null,
    readVar: (name) => computed.getPropertyValue(name),
    previous: S.companionTheme,
  });
  if (JSON.stringify(report) === JSON.stringify(S.companionTheme)) return;
  S.companionTheme = report;
  if (window.api && typeof window.api.sendRemoteState === 'function') pushRemoteState();
}

/**
 * The theme the active household profile puts in place of the box theme, if any
 * (identity.js profileThemeOverride, for the live config and profile).
 * @returns {?{profile: object, themeId: string}} The profile and its theme, or null for the box theme.
 */
export function profileThemeOverride() {
  return profileOverrideFor(S.config, S.personalProfile);
}

/**
 * Applies the effective theme to the document.
 * Picks the box or channel theme (or the personal profile's), sets the UI layout, `data-theme`,
 * the guide layout, font overrides, and refreshes theme audio, CRT bias and the bezel.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.boxOnly=false] Use the box theme even if the tuned channel has its own.
 */
export function applyTheme({ boxOnly = false } = {}) {
  const personalTheme = profileThemeOverride()?.themeId;
  const themeConfig = personalTheme ? { ...S.config, theme: personalTheme } : S.config;
  const boxThemeId = effectiveThemeId(themeConfig, S.currentNumber, true);
  // One layout (docs/design/22 §5.5): the box skin paints everything, and a channel's own theme is
  // only an accent (identity.js), so the look never changes while you surf.
  const uiMode = CABLE_GUIDE_UI;
  setUiMode();
  const themeId = boxThemeId;
  document.documentElement.dataset.theme = themeId;
  // A pack's guide composition (registerThemePack's guideLayout, docs/design/04
  // §4.1): layout is core's, chosen by name, never a theme's structural CSS. A pack made before the
  // three skins maps its colours onto the HD shape (cable-guide.css data-cg-mapped, §5.4).
  const pack = getThemePack(themeId);
  const mapped = !!pack && !isCableGuidePack(pack);
  document.documentElement.toggleAttribute('data-cg-mapped', mapped);
  if (pack && typeof pack.guideLayout === 'string') document.documentElement.dataset.guideLayout = pack.guideLayout;
  else if (mapped) document.documentElement.dataset.guideLayout = 'hd';
  else delete document.documentElement.dataset.guideLayout;
  // Lets main-process-owned windows that can't reach the renderer's CSS at
  // all (the frameless auto-update progress popup, main-updater.js) re-skin
  // to match instead of always showing their hardcoded fallback palette —
  // reads the SAME resolved custom properties every theme pack already
  // overrides for the real screens, so this works for every pack, not just
  // ones that also declare a theme-browser preview swatch.
  if (window.api && window.api.reportThemeColors) {
    const computed = getComputedStyle(document.body || document.documentElement);
    const colors = {};
    REPORTED_THEME_VARS.forEach((name) => {
      const value = computed.getPropertyValue(name).trim();
      if (value) colors[name] = value;
    });
    colors['--guide-layout'] = document.documentElement.dataset.guideLayout || 'hd';
    window.api.reportThemeColors(colors);
  }
  reportCompanionTheme(boxThemeId, themeId, uiMode);
  const fontOverrides = S.config.display && S.config.display.themeFontOverrides
    ? S.config.display.themeFontOverrides[themeId] || {}
    : {};
  for (const [token, key] of [['--font-display', 'display'], ['--font-ui', 'ui'], ['--font-body', 'body']]) {
    const value = fontOverrides[key];
    if (value) document.documentElement.style.setProperty(token, value);
    else document.documentElement.style.removeProperty(token);
  }
  // The theme engine's audio side (tape hiss/crackle for an analog-feeling
  // theme vs. clean silence for a digital one) is plugin-owned.
  runCoreHooks('theme-audio-refresh');
  // Re-derive the CRT picture bias (power.js) for the newly active theme —
  // applyCrtState() resolves the effective box/channel theme itself, so this
  // fires on every theme switch, not only when a slider moves.
  applyCrtState();
  // On Auto screen shape a pack can name its set's shape (registerThemePack
  // `screenShape`, display/mode.js), so the frame is re-fitted. The simulated
  // resolution doesn't depend on the theme and comes out the same.
  applyDisplayMode();
  if (player.videoWidth && player.videoHeight) {
    applyTvBezel(player.videoWidth, player.videoHeight, getChannel(S.currentNumber));
  }
}

window.applyTheme = applyTheme;

/**
 * Contrast-checks every theme pack once its stylesheet has loaded, in idle
 * time (theme-check.js). Results feed the theme browser's "Low contrast"
 * badge and Plug-ins › Diagnostics; a failing theme still loads.
 * @returns {Promise<Array<object>>} Every check result, or an empty array if the check failed.
 */
export async function startThemeCheck() {
  try {
    await pluginStylesReady();
    return await checkThemesWhenIdle(themePackEntries());
  } catch (e) {
    console.error('[theme-check] could not run', e);
    return [];
  }
}
