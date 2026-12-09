// Per-channel broadcast identity lookups: which channel a number names, its own identity
// settings, and the theme pack in effect on it.

/**
 * Finds a channel by number.
 * @param {?object} config The app config.
 * @param {number} number The channel number.
 * @returns {?object} The channel, or null.
 */
export function currentChannel(config, number) {
  return ((config && config.channels) || []).find((channel) => channel.number === number) || null;
}

/**
 * A channel's own broadcast identity (`broadcastIdentity`), if it has one.
 * @param {?object} config The app config.
 * @param {number} number The channel number.
 * @returns {?object} The identity, or null.
 */
export function channelIdentity(config, number) {
  const channel = currentChannel(config, number);
  return (channel && channel.broadcastIdentity) || null;
}

/**
 * The theme pack in effect on a channel: its identity's theme, else the box theme, else the
 * default.
 * @param {?object} config The app config.
 * @param {number} number The channel number.
 * @param {boolean} [boxOnly=false] Ignore the channel's identity.
 * @returns {string} The theme id.
 */
export function effectiveThemeId(config, number, boxOnly = false) {
  const identity = boxOnly ? null : channelIdentity(config, number);
  return (identity && identity.theme) || (config && config.theme) || 'digital-2000s';
}

// The household profile everyone starts on (main/personal/service.js). It is
// the box itself, so the box theme is its theme.
export const DEFAULT_PROFILE_ID = 'everyone';

/**
 * The theme a household profile puts in place of the box theme, if any.
 * The default Everyone profile never does: it is the box, and Setup › On Screen › Theme is its
 * theme.
 * @param {?object} config The app config.
 * @param {?object} profile The active household profile.
 * @returns {?{profile: object, themeId: string}} The profile and its theme, or null for the box theme.
 */
export function profileThemeOverride(config, profile) {
  const themeId = profile && profile.state && profile.state.theme;
  if (!themeId || !profile.id || profile.id === DEFAULT_PROFILE_ID) return null;
  if (themeId === (config && config.theme)) return null;
  return { profile, themeId };
}

/**
 * The box theme as it is painted: the active profile's own theme when it has one, else the box
 * theme setting, else the default. Channel identity themes are not included.
 * @param {?object} config The app config.
 * @param {?object} profile The active household profile.
 * @returns {string} The theme id.
 */
export function paintedBoxThemeId(config, profile) {
  const override = profileThemeOverride(config, profile);
  return (override && override.themeId) || (config && config.theme) || 'digital-2000s';
}
