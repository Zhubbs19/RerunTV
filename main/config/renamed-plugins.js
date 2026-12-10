// One-time config migration for plugins whose ids were renamed (the old ids
// carried third-party trademarks) and theme packs that were removed. Pure: takes a parsed channels.json object,
// moves everything keyed by an old id to the new id, and returns whether it
// changed anything. loadConfig() calls it on every load; it is idempotent.
//
// What is keyed by plugin id in config:
//   plugins.disabled[]               ids of switched-off plugins
//   plugins.approvedCapabilities{}   id -> approved capability signature
//   pluginSettings{} / pluginSettingsMeta{}   id -> settings / version stamp
// Theme packs also register a theme id that is stored as config.theme (and in
// era snapshots), so renamed theme ids are rewritten wherever they appear as a
// string value.

// Old plugin id to new plugin id.
const RENAMED_PLUGIN_IDS = {
  'music-choice-channel': 'digital-music-channel',
  prevue: 'guide-channel',
  'theme-prevue-guide-94': 'theme-scrolling-guide-94',
};

// Old theme id to new theme id, for the renamed theme packs above.
const RENAMED_THEME_IDS = {
  'prevue-guide-94': 'scrolling-guide-94',
};

// Theme packs removed in 2026-11 (old guide grids the cable-guide layout
// covers, near-duplicates, and looks not tied to a TV box), and the packs
// retired in 2026-12 when RerunTV settled on three skins (docs/design/22
// §5). Each maps to the skin closest to it, so a box, era snapshot or
// profile that used one keeps a look of the same kind. The pack's own
// plugin-keyed config is dropped. The 2026-12 rows are also in
// renderer/js/display/theme-ids.js (tests/theme-ids.test.js keeps them equal).
const RETIRED_THEME_IDS = {
  'addressable-converter-89': 'cable-guide-classic-05',
  'hotel-headend-92': 'cable-guide-classic-05',
  'passport-03': 'cable-guide-classic-05',
  'dual-tuner-dvr-05': 'cable-guide-classic-05',
  'aqua-grid-06': 'cable-guide-classic-05',
  'slate-grid-10': 'cable-guide-hd-15',
  'dark-grid-12': 'cable-guide-hd-15',
  'widescreen-grid-13': 'cable-guide-hd-15',
  'cyberpunk-synth': 'cable-guide-hd-15',
  'ops-dashboard': 'cable-guide-hd-15',
  'emerald-matrix': 'cable-guide-hd-15',
  'midnight-oled': 'cable-guide-hd-15',
  'neo-brutalist': 'cable-guide-hd-15',
  'frutiger-aero': 'cable-guide-hd-15',
  // 2026-12: three skins.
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
};
// Each theme's accent colour (its pack's preview accent). A channel whose
// broadcast identity named a theme keeps the accent instead (docs/design/22
// R3: a channel no longer swaps the box's look). Same table as
// renderer/js/display/theme-ids.js THEME_ACCENTS.
const THEME_ACCENTS = {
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
};
// Plugin ids of the retired theme packs; their plugin-keyed config is dropped.
const RETIRED_PLUGIN_IDS = new Set(Object.keys(RETIRED_THEME_IDS).map((id) => `theme-${id}`));

// Every old theme id (renamed or retired) to the id that finally replaces it,
// following chains (a renamed id whose new id was later retired), so one pass
// is enough and the migration stays idempotent.
const THEME_ID_MAP = (() => {
  const direct = { ...RENAMED_THEME_IDS, ...RETIRED_THEME_IDS };
  const resolved = {};
  for (const from of Object.keys(direct)) {
    let to = direct[from];
    for (let hops = 0; direct[to] && hops < 10; hops += 1) to = direct[to];
    resolved[from] = to;
  }
  return resolved;
})();

/**
 * The theme id to use for a stored one (config, era snapshot, profile).
 * @param {string} id A stored theme id.
 * @returns {string} The replacement id, or `id` unchanged.
 */
function currentThemeId(id) {
  return THEME_ID_MAP[id] || id;
}

/**
 * Whether a value is a plain (non-array) object.
 * @param {*} v The value.
 * @returns {boolean} True for a non-null, non-array object.
 */
function isObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

/**
 * Drops retired plugin ids and moves renamed ones to their new id in an object keyed by plugin id. Mutates `obj` in place.
 * @param {?object} obj An id-keyed object such as `pluginSettings`.
 * @returns {boolean} True when anything changed.
 */
function renameKeys(obj) {
  let changed = false;
  if (!isObject(obj)) return false;
  for (const id of RETIRED_PLUGIN_IDS) {
    if (!Object.prototype.hasOwnProperty.call(obj, id)) continue;
    delete obj[id];
    changed = true;
  }
  for (const [from, to] of Object.entries(RENAMED_PLUGIN_IDS)) {
    if (!Object.prototype.hasOwnProperty.call(obj, from)) continue;
    // If the new id somehow already has a value, it wins; the old one is dropped.
    if (!Object.prototype.hasOwnProperty.call(obj, to)) obj[to] = obj[from];
    delete obj[from];
    changed = true;
  }
  return changed;
}

/**
 * Rewrites old theme ids found as string values anywhere in a tree. Mutates in place.
 * @param {object|Array} node The tree to walk.
 * @returns {boolean} True when anything changed.
 */
function renameThemeValues(node) {
  let changed = false;
  if (Array.isArray(node)) {
    node.forEach((v, i) => {
      if (typeof v === 'string' && THEME_ID_MAP[v]) { node[i] = THEME_ID_MAP[v]; changed = true; }
      else if (v && typeof v === 'object' && renameThemeValues(v)) changed = true;
    });
  } else if (isObject(node)) {
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (typeof v === 'string' && THEME_ID_MAP[v]) { node[k] = THEME_ID_MAP[v]; changed = true; }
      else if (v && typeof v === 'object' && renameThemeValues(v)) changed = true;
    }
  }
  return changed;
}

/**
 * Moves every channel's broadcast identity theme to its accent colour: the theme is dropped, and a
 * channel with no accent of its own takes the theme's. Runs before theme ids are renamed, so the
 * accent is the original theme's. Mutates `config` in place; idempotent.
 * @param {object} config The parsed channels.json object.
 * @returns {boolean} True when anything changed.
 */
function identityThemesToAccents(config) {
  let changed = false;
  for (const ch of Array.isArray(config.channels) ? config.channels : []) {
    const identity = ch && ch.broadcastIdentity;
    if (!isObject(identity) || !Object.prototype.hasOwnProperty.call(identity, 'theme')) continue;
    const accent = typeof identity.theme === 'string' ? THEME_ACCENTS[identity.theme] : null;
    if (accent && !identity.accent) identity.accent = accent;
    delete identity.theme;
    if (!Object.keys(identity).length) delete ch.broadcastIdentity;
    changed = true;
  }
  return changed;
}

/**
 * Carries renamed plugins' config over to their new ids and drops retired theme packs. Mutates `config` in place; idempotent.
 * @param {object} config The parsed channels.json object.
 * @returns {boolean} True when anything changed.
 */
function migrateRenamedPlugins(config) {
  if (!isObject(config)) return false;
  let changed = false;
  if (isObject(config.plugins)) {
    if (Array.isArray(config.plugins.disabled)) {
      const seen = new Set();
      const next = [];
      for (const id of config.plugins.disabled) {
        if (RETIRED_PLUGIN_IDS.has(id)) { changed = true; continue; }
        const mapped = RENAMED_PLUGIN_IDS[id] || id;
        if (mapped !== id) changed = true;
        if (!seen.has(mapped)) { seen.add(mapped); next.push(mapped); } else changed = true;
      }
      if (changed) config.plugins.disabled = next;
    }
    if (renameKeys(config.plugins.approvedCapabilities)) changed = true;
  }
  if (renameKeys(config.pluginSettings)) changed = true;
  if (renameKeys(config.pluginSettingsMeta)) changed = true;
  if (identityThemesToAccents(config)) changed = true;
  // Settings kept per theme (fonts, guide genre colours) were made for that
  // pack's look; a retired pack's are dropped rather than laid over a skin.
  if (isObject(config.display)) {
    for (const key of ['themeFontOverrides', 'guideGenreStyles']) {
      const byTheme = config.display[key];
      if (!isObject(byTheme)) continue;
      for (const id of Object.keys(byTheme)) {
        if (!RETIRED_THEME_IDS[id]) continue;
        delete byTheme[id];
        changed = true;
      }
    }
  }
  if (renameThemeValues(config)) changed = true;
  return changed;
}

module.exports = { migrateRenamedPlugins, currentThemeId, RENAMED_PLUGIN_IDS, RENAMED_THEME_IDS, RETIRED_PLUGIN_IDS, RETIRED_THEME_IDS, THEME_ACCENTS };
