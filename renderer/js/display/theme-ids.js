// Which theme packs are RerunTV's own looks now (docs/design/22): the three
// primary skins, the default, the packs being retired, and each pack's
// accent colour, which a channel keeps when its identity theme is migrated
// away (R3: a channel no longer swaps the box's look). Pure, so it is tested.
//
// main/config/renamed-plugins.js keeps the same retired ids and accents for
// the load-time config migration; tests/theme-ids.test.js checks the two match.

// The three skins RerunTV is built around, in the order the theme page lists them.
export const PRIMARY_THEME_IDS = Object.freeze(['cable-guide-classic-05', 'cable-guide-hd-15', 'cloud-guide-16']);

// The look a new install, or a config with no theme, gets.
export const DEFAULT_THEME_ID = 'cable-guide-hd-15';

// Theme packs being retired (doc 22 §5), each to the primary skin that
// replaces it. They still ship until the pack removal step, but nothing
// offers them any more and a stored id is moved to its replacement on load.
export const RETIRED_THEME_IDS = Object.freeze({
  'wood-console-70s': 'cable-guide-classic-05',
  'vhs-retro-80s': 'cable-guide-classic-05',
  'uhf-public-access-80s': 'cable-guide-classic-05',
  'analog-90s': 'cable-guide-classic-05',
  'scrolling-guide-94': 'cable-guide-classic-05',
  'network-primetime-90s': 'cable-guide-classic-05',
  'cable-box-osd': 'cable-guide-classic-05',
  'digital-2000s': 'cable-guide-hd-15',
  'digital-satellite-2000s': 'cable-guide-hd-15',
  'master-control': 'cable-guide-hd-15',
  'outrun-synthwave': 'cable-guide-hd-15',
});

// Each pack's accent colour (its registerThemePack preview accent). A channel
// whose identity named a theme keeps that theme's accent as its own.
export const THEME_ACCENTS = Object.freeze({
  'cable-guide-classic-05': '#eaef8b',
  'cable-guide-hd-15': '#207baa',
  'cloud-guide-16': '#4f83ff',
  'wood-console-70s': '#b5893a',
  'vhs-retro-80s': '#ffe600',
  'uhf-public-access-80s': '#ff2bd6',
  'analog-90s': '#ffb000',
  'scrolling-guide-94': '#ffd23f',
  'network-primetime-90s': '#e76f61',
  'cable-box-osd': '#ffe33d',
  'digital-2000s': '#00bfff',
  'digital-satellite-2000s': '#00bfff',
  'master-control': '#e8a33d',
  'outrun-synthwave': '#ff2ec4',
});

/**
 * The theme id to use for a stored one: a retired pack's replacement, or the id itself.
 * @param {?string} id A stored theme id.
 * @returns {?string} The id to use.
 */
export function currentThemeId(id) {
  return (id && RETIRED_THEME_IDS[id]) || id;
}

/**
 * Whether a theme pack may be offered in a theme picker: anything but a retired pack.
 * @param {string} id The theme id.
 * @returns {boolean} True when it can be offered.
 */
export function isSelectableTheme(id) {
  return !!id && !Object.prototype.hasOwnProperty.call(RETIRED_THEME_IDS, id);
}

/**
 * Moves a channel's identity theme to its accent colour (doc 22 R3): the theme field is dropped,
 * and a channel with no accent of its own takes the theme's. Idempotent.
 * @param {object} ch The channel config (changed in place).
 * @returns {boolean} True when it changed the channel.
 */
export function identityThemeToAccent(ch) {
  const identity = ch && ch.broadcastIdentity;
  if (!identity || typeof identity !== 'object' || !Object.prototype.hasOwnProperty.call(identity, 'theme')) return false;
  const accent = typeof identity.theme === 'string' ? THEME_ACCENTS[identity.theme] : null;
  if (accent && !identity.accent) identity.accent = accent;
  delete identity.theme;
  if (!Object.keys(identity).length) delete ch.broadcastIdentity;
  return true;
}
