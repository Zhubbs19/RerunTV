// Generated station IDs: what a channel with no station ID of its own in the
// interstitial pool airs at its station ID slot (resolveBreakAt's channelId
// branch with `entry: null`, core/interstitials.js). This file is the pure
// half: it reads the settings (the airing block's own `stationIdAuto`, then the
// channel's, then the box value, through the settings registry) and turns them
// into one concrete ident for one airing. playback/station-ident.js draws it.
//
// "A different one each time" choices are picked from the airing's own
// window start, so the same airing looks the same on every look (tuning in
// mid-ID, the time machine, a second TV) and the next one differs.
// Pure: no DOM, no app state; callers pass the config.

import { SETTINGS, settingById, settingFor, toOverride, writeOverride } from './settings-registry.js';

// Settings keys (the `stationIdAuto` field each registry entry overrides) → registry id.
export const IDENT_SETTINGS = Object.fromEntries(
  SETTINGS.filter((entry) => entry.ident).map((entry) => [entry.override.channel[1], entry.id]),
);

// What "a different one each time" picks from, per setting.
export const ROTATE_STYLES = ['bar', 'lowerThird', 'card', 'fullscreen', 'osd', 'cablebox', 'cg'];
export const RANDOM_MOTIONS = ['slide', 'fade', 'zoom', 'pop', 'drop', 'wipe', 'iris', 'spin', 'flip', 'type', 'flicker', 'glitch'];
export const RANDOM_BACKDROPS = ['gradient', 'solid', 'stripes', 'rays', 'grid', 'stars', 'checker', 'waves', 'dots', 'plasma', 'bluescreen', 'colorbars'];
export const RANDOM_SOUNDS = ['chime', 'fanfare', 'synth', 'bells', 'news', 'arcade', 'whoosh', 'converter', 'organ', 'beep'];
export const RANDOM_FONTS = ['bold', 'classic', 'digital', 'rounded', 'condensed', 'script', 'typewriter', 'blocky'];
export const RANDOM_FX = ['none', 'scanlines', 'vhs', 'grain', 'vignette', 'shine'];
// [main, accent] pairs for "a different pair each time".
export const RANDOM_PALETTES = [
  ['#1e5aa8', '#ffd23f'], ['#c62828', '#ffffff'], ['#2e7d32', '#ffeb3b'], ['#6a1b9a', '#00e5ff'],
  ['#ef6c00', '#1a237e'], ['#00838f', '#ff4081'], ['#263238', '#ff9100'], ['#ad1457', '#fff176'],
  ['#0d47a1', '#ff5252'], ['#33691e', '#ffab40'],
];

// Styles that cover the picture (the show's sound follows programSound under them).
export const COVERING_STYLES = new Set(['card', 'fullscreen', 'cablebox', 'cg']);

const DEFAULT_TITLE = '{channel}';

// One-click looks: a set of generated-ID settings, keyed as in IDENT_SETTINGS. Setup's
// "Start from a look" writes them (box-wide, or as a channel's or block's own); anything a look
// leaves out keeps its value.
export const IDENT_LOOKS = [
  {
    id: 'retroCable', label: 'Retro cable box',
    values: {
      style: 'cablebox', motion: 'flicker', exit: 'tvoff', backdrop: 'bluescreen', font: 'blocky', fx: 'scanlines',
      textEffect: 'none', case: 'upper', numberStyle: 'badge', colors: 'custom', color: '#0d1fb0', accent: '#ffe14d', textColor: '#ffffff', showLogo: false, showNumber: true, showCallsign: true,
      showClock: true, showNext: true, nextLabel: 'NEXT:', tagline: 'YOU ARE WATCHING', smallPrint: '{callsign} {community}',
      sound: 'converter', programSound: 'duck', ambient: false, speed: 'normal', border: true,
    },
  },
  {
    id: 'converter', label: 'Cable box channel readout',
    values: {
      style: 'osd', motion: 'flicker', exit: 'cut', font: 'blocky', fx: 'none', textEffect: 'outline', case: 'upper',
      colors: 'custom', color: '#000000', accent: '#39ff5a', textColor: '#39ff5a', showLogo: false, showNumber: true,
      showCallsign: true, showClock: false, showNext: false, tagline: '', smallPrint: '', sound: 'converter', ambient: false,
    },
  },
  {
    id: 'publicAccess', label: 'Public-access character generator',
    values: {
      style: 'cg', motion: 'type', exit: 'cut', backdrop: 'black', colors: 'custom', color: '#000820', accent: '#ffe14d', textColor: '#ffffff', font: 'blocky', fx: 'vhs', textEffect: 'extrude',
      case: 'upper', showLogo: false, showNumber: true, showCallsign: false, showClock: true, showNext: true,
      nextLabel: 'COMING UP:', tagline: 'COMMUNITY TELEVISION', smallPrint: 'CABLE CHANNEL {number}',
      sound: 'organ', programSound: 'mute', ambient: false, align: 'left',
    },
  },
  {
    id: 'eightiesLocal', label: '’80s local station',
    values: {
      style: 'fullscreen', motion: 'zoom', exit: 'fade', backdrop: 'rays', font: 'bold', fx: 'scanlines',
      textEffect: 'extrude', colors: 'custom', color: '#c62828', accent: '#ffd23f', showLogo: true, showNumber: true,
      showCallsign: true, tagline: 'Your hometown station', sound: 'fanfare', ambient: true, layout: 'stacked', align: 'center',
    },
  },
  {
    id: 'ninetiesCable', label: '’90s cable network',
    values: {
      style: 'card', motion: 'pop', exit: 'zoom', backdrop: 'checker', font: 'rounded', fx: 'none', textEffect: 'outline',
      corners: 'slanted', colors: 'random', numberStyle: 'circle', sound: 'arcade', ambient: true,
    },
  },
  {
    id: 'holiday', label: 'Holiday',
    values: {
      style: 'fullscreen', motion: 'drop', exit: 'fade', backdrop: 'stars', font: 'script', fx: 'shine', textEffect: 'glow',
      colors: 'custom', color: '#a31515', accent: '#ffd54f', textColor: '#ffffff', showLogo: true, showNumber: true,
      showCallsign: true, tagline: 'Season’s greetings', sound: 'bells', ambient: true, layout: 'stacked', align: 'center',
    },
  },
  {
    id: 'neonNight', label: 'Neon late night',
    values: {
      style: 'fullscreen', motion: 'glitch', exit: 'tvoff', backdrop: 'grid', font: 'condensed', fx: 'vhs', textEffect: 'glow',
      colors: 'custom', color: '#6a1b9a', accent: '#00e5ff', sound: 'synth', ambient: true,
    },
  },
  {
    id: 'modern', label: 'Modern network',
    values: {
      style: 'lowerThird', motion: 'slide', exit: 'slide', backdrop: 'gradient', font: 'bold', fx: 'none', textEffect: 'shadow',
      corners: 'rounded', colors: 'channel', sound: 'whoosh', programSound: 'keep', showClock: false, ambient: true,
    },
  },
  { id: 'plainBar', label: 'The plain “You’re watching” bar', values: { style: 'bar' } },
];
// The animation speed choices as a multiplier on every animation's length.
const SPEEDS = { slow: 1.6, normal: 1, fast: 0.6 };

/**
 * A small, stable 32-bit hash of a string (FNV-1a), for seeding picks.
 * @param {string} text The text.
 * @returns {number} An unsigned 32-bit hash.
 */
export function hashSeed(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Picks one item of a list from a seed and a salt, so each setting rotates on its own.
 * @param {Array} list The choices.
 * @param {string|number} seed The airing's seed.
 * @param {string} salt Which setting is picking.
 * @returns {*} One item.
 */
export function pickSeeded(list, seed, salt) {
  return list[hashSeed(`${salt}:${seed}`) % list.length];
}

/**
 * A colour setting's value as a 6-digit lower-case hex colour, or null when it isn't one.
 * Takes #rgb, #rrggbb, or either without the #.
 * @param {*} value The stored value.
 * @returns {?string} `#rrggbb`, or null.
 */
export function normalizeHexColor(value) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value == null ? '' : value).trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return `#${hex.toLowerCase()}`;
}

/**
 * Fills the ident-only tokens of a text template: {number}, {callsign}, {community} and {date}.
 * The rest ({channel}, {time}, {nextTitle}, the day counters) are the dynamic
 * bumper's own and are filled by playback (renderDynamicText).
 * @param {string} template The template.
 * @param {object} values The values.
 * @param {string|number} values.number The channel number.
 * @param {string} values.callsign The call letters.
 * @param {string} [values.date] The date as it should read.
 * @param {string} [values.community] The city of license.
 * @returns {string} The template with those tokens filled.
 */
export function fillIdentTokens(template, { number, callsign, date = '', community = '' }) {
  return String(template || '')
    .replace(/\{number\}/g, String(number == null ? '' : number))
    .replace(/\{callsign\}/g, String(callsign || ''))
    .replace(/\{community\}/g, String(community || ''))
    .replace(/\{date\}/g, String(date));
}

/**
 * Picks one of several `|`-separated alternatives for this airing, or the text as it is.
 * @param {string} text The text, maybe "A | B | C".
 * @param {string|number} seed The airing's seed.
 * @param {string} salt Which line is picking.
 * @returns {string} One alternative, trimmed.
 */
export function pickAlternative(text, seed, salt) {
  const options = String(text || '').split('|').map((s) => s.trim()).filter(Boolean);
  if (options.length <= 1) return options[0] || '';
  return pickSeeded(options, seed, salt);
}

/**
 * Every generated-ID setting as it applies: the block's own value, else the channel's, else the
 * box's, else the default.
 * @param {?object} ch The channel config.
 * @param {object} config The app config.
 * @param {?object} [block] The schedule block airing, if any.
 * @param {?number} [atMs=null] When it airs: the daypart on then can set its own look (docs/design/20 C5).
 * @returns {object} The settings, keyed as in IDENT_SETTINGS.
 */
export function identSettingsFor(ch, config, block = null, atMs = null) {
  const out = {};
  for (const [key, id] of Object.entries(IDENT_SETTINGS)) out[key] = settingFor(id, { ch, block, config, atMs });
  return out;
}

/**
 * Whether a generated station ID airs at a slot, with "How often it airs": every Nth slot of the
 * day's station ID cadence, counted from the clock so every TV agrees.
 * @param {number} frequency 1 for every slot, 2 for every other, ...
 * @param {number} windowStart The slot's start, in ms.
 * @param {number} intervalMinutes The station ID cadence, in minutes.
 * @returns {boolean} True when this slot airs one.
 */
export function identAirsAt(frequency, windowStart, intervalMinutes) {
  const n = Math.max(1, Math.round(Number(frequency) || 1));
  if (n === 1) return true;
  const slot = Math.round(windowStart / 60000 / Math.max(1, Number(intervalMinutes) || 15));
  return slot % n === 0;
}

/**
 * A number setting clamped to a range, falling back when it isn't a number.
 * @param {*} value The value.
 * @param {number} min The lowest.
 * @param {number} max The highest.
 * @param {number} fallback When it isn't a number.
 * @returns {number} The number.
 */
function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/**
 * The concrete ident one airing shows: every "different each time" choice
 * picked, colours resolved to a source, the main line defaulted.
 * @param {?object} ch The channel config.
 * @param {object} config The app config.
 * @param {string|number} seed The airing's seed: its window start, in ms (a preview passes its own).
 * @param {?object} [block] The schedule block airing then, whose own settings win.
 * @param {?number} [atMs=null] When it airs, for the daypart's own look; a preview passes none.
 * @returns {object} The ident: every setting (see IDENT_SETTINGS) with its picks made, plus
 *   `covers` (it hides the picture) and `speedFactor` (multiplier on animation lengths).
 */
export function resolveStationIdent(ch, config, seed, block = null, atMs = null) {
  const s = identSettingsFor(ch, config, block, atMs);
  const chSeed = `${ch ? ch.number : ''}:${seed}`;
  const pick = (value, list, salt, word = 'random') => (value === word ? pickSeeded(list, chSeed, salt) : value);
  const style = pick(s.style, ROTATE_STYLES, 'style', 'rotate');
  const defaultOf = (key) => normalizeHexColor(settingFor(IDENT_SETTINGS[key], { config: {} }));
  let colors = s.colors;
  let color = normalizeHexColor(s.color) || defaultOf('color');
  let accent = normalizeHexColor(s.accent) || defaultOf('accent');
  if (colors === 'random') {
    [color, accent] = pickSeeded(RANDOM_PALETTES, chSeed, 'palette');
    colors = 'custom';
  }
  const title = String(s.title == null ? '' : s.title).trim() ? pickAlternative(s.title, chSeed, 'title') : DEFAULT_TITLE;
  return {
    ...s,
    style,
    motion: pick(s.motion, RANDOM_MOTIONS, 'motion'),
    backdrop: pick(s.backdrop, RANDOM_BACKDROPS, 'backdrop'),
    sound: pick(s.sound, RANDOM_SOUNDS, 'sound'),
    font: pick(s.font, RANDOM_FONTS, 'font'),
    fx: pick(s.fx, RANDOM_FX, 'fx'),
    colors,
    color,
    accent,
    textColor: normalizeHexColor(s.textColor) || defaultOf('textColor'),
    title,
    tagline: pickAlternative(s.tagline, chSeed, 'tagline'),
    smallPrint: pickAlternative(s.smallPrint, chSeed, 'smallPrint'),
    nextLabel: String(s.nextLabel == null ? '' : s.nextLabel),
    image: String(s.image || ''),
    scale: clampNumber(s.scale, 50, 150, 100),
    opacity: clampNumber(s.opacity, 20, 100, 100),
    dim: clampNumber(s.dim, 0, 95, 60),
    jingleVolume: clampNumber(s.jingleVolume, 0, 100, 100),
    duckPct: clampNumber(s.duckPct, 0, 90, 25),
    frequency: clampNumber(s.frequency, 1, 4, 1),
    speedFactor: SPEEDS[s.speed] || 1,
    covers: COVERING_STYLES.has(style),
  };
}

/**
 * MAKE IT A HOLIDAY TAKEOVER (docs/design/19 §3): what it sets on a date-range block, all at once and each
 * still editable: it takes over the channel's grid for its days, in-season ads first, the Holiday station ID
 * look, a marathon's bumper wording, a network promo in every break, and the block starting from its first
 * show. Applied to the block in place; the caller commits the fields it names.
 * @param {object} block The block.
 * @returns {Array<string>} The block fields it changed.
 */
export function applyHolidayTakeover(block) {
  const look = IDENT_LOOKS.find((l) => l.id === 'holiday');
  const own = { ...(block.stationIdAuto || {}) };
  Object.entries(look.values).forEach(([key, value]) => {
    const entry = settingById(IDENT_SETTINGS[key]);
    if (entry) own[key] = toOverride(entry, value);
  });
  block.stationIdAuto = own;
  block.takeover = true;
  [
    ['block-ad-season', 'first'],
    ['commercials-auto-bump-out-text', '{channel} HOLIDAY MARATHON CONTINUES'],
    ['commercials-auto-promos', true],
    ['commercials-auto-promo-every', 1],
    ['block-start', 'first'],
  ].forEach(([id, value]) => writeOverride(id, block, 'block', value));
  return ['stationIdAuto', 'takeover', 'adSeason', 'autoBumpOutText', 'autoPromos', 'autoPromoEvery', 'startMode'];
}
