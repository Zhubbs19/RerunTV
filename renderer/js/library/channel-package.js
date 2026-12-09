// Portable single-channel packages. A package carries the channel plus only
// the flows/presets/pool entries it directly depends on; merge keeps the
// receiving box's unrelated settings intact and remaps collisions.
//
// A second kind, the identity bundle (docs/design/19 §6), carries a channel's look only: logo and card
// positions, its generated station ID / bumper / promo look and words, its broadcast identity and colour,
// its own break settings, its order and daily restart. Never media paths, never its call letters.
import { deepClone as clone } from '../core/util.js';
import { breakOverrides, listOverrides, settingById, writeOverride } from '../core/settings-registry.js';

/**
 * Collects every tag that applies to a channel's files, including the channel's content tags.
 * @param {object} channel The channel config.
 * @returns {Set<string>} The tags.
 */
function fileTags(channel) {
  const tags = new Set();
  const collect = (files) => (files || []).forEach((file) => (file.tags || []).forEach((tag) => tags.add(tag)));
  collect(channel.files);
  (channel.blocks || []).forEach((block) => collect(block.files));
  // The channel's own contentTags (setup-panels.js's ADS tab — see
  // interstitials.js's effectiveContentTags) apply to every file on it for
  // matching purposes, so a flow/preset scoped only via one of those tags
  // still counts as depending on this channel for export purposes too.
  (channel.contentTags || []).forEach((tag) => tags.add(tag));
  return tags;
}

/**
 * Builds a portable package for one channel.
 * Includes only the flows, presets and ad-pool entries that name this channel, one of its
 * blocks, or a tag its files carry.
 * @param {object} config The box config.
 * @param {object} channel The channel config.
 * @returns {object} The package: `{ kind, version, channel, resources }`.
 */
export function buildChannelPackage(config, channel) {
  const blockIds = new Set((channel.blocks || []).map((block) => block.id));
  const tags = fileTags(channel);
  const interstitials = config.interstitials || {};
  const flows = (interstitials.flows || []).filter((flow) =>
    (flow.channels || []).includes(channel.number) ||
    ((flow.contentTags || []).length && flow.contentTags.some((tag) => tags.has(tag))));
  const presets = (interstitials.presets || []).filter((preset) =>
    (preset.channels || []).includes(channel.number) ||
    ((preset.contentTags || []).length && preset.contentTags.some((tag) => tags.has(tag))));
  const pool = (interstitials.pool || []).filter((entry) =>
    entry.channelAffinity === channel.number || blockIds.has(entry.blockAffinity));
  return {
    kind: 'reruntv-channel-package', version: 1,
    channel: clone(channel),
    resources: clone({ flows, presets, pool }),
  };
}

/**
 * Accepts a channel package, or a full config export holding exactly one channel.
 * @param {*} imported The parsed import file.
 * @returns {?object} A copy as a channel package, or `null` when it is neither.
 */
export function normalizeChannelPackage(imported) {
  if (imported && imported.kind === 'reruntv-channel-package' && imported.channel) return clone(imported);
  if (imported && Array.isArray(imported.channels) && imported.channels.length === 1) {
    return { kind: 'reruntv-channel-package', version: 1, channel: clone(imported.channels[0]), resources: { flows: [], presets: [], pool: [] } };
  }
  return null;
}

/**
 * Returns `preferred` if it is free, else a fresh id; either way marks it used.
 * @param {?string} preferred The id to keep if possible.
 * @param {Set<string>} used Ids already taken; the result is added.
 * @param {Function} makeId Makes a new candidate id.
 * @returns {string} The id.
 */
function uniqueId(preferred, used, makeId) {
  if (preferred && !used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }
  let id;
  do { id = makeId(); } while (!id || used.has(id));
  used.add(id);
  return id;
}

/**
 * Merges a channel package into a config in place, remapping ids that collide.
 * @param {object} config The box config, mutated in place.
 * @param {object} pkg A channel package.
 * @param {object} opts Options.
 * @param {number} opts.targetNumber The channel number to import as.
 * @param {boolean} [opts.replace=false] Replace a channel already on that number.
 * @param {Function} opts.makeId Makes a new id for a block or resource that collides.
 * @returns {object} `{ channel, added, replaced, blockIdMap }`.
 * @throws {Error} When the number is taken and `replace` is false.
 */
export function mergeChannelPackage(config, pkg, { targetNumber, replace = false, makeId }) {
  const channel = clone(pkg.channel);
  const sourceNumber = channel.number;
  channel.number = targetNumber;
  const existingIndex = (config.channels || []).findIndex((entry) => entry.number === targetNumber);
  if (existingIndex >= 0 && !replace) throw new Error(`Channel ${targetNumber} already exists.`);

  const usedBlockIds = new Set();
  (config.channels || []).forEach((entry, index) => {
    if (index === existingIndex && replace) return;
    (entry.blocks || []).forEach((block) => usedBlockIds.add(block.id));
  });
  const blockIdMap = new Map();
  (channel.blocks || []).forEach((block) => {
    const oldId = block.id;
    block.id = uniqueId(oldId, usedBlockIds, makeId);
    blockIdMap.set(oldId, block.id);
  });

  if (existingIndex >= 0) config.channels.splice(existingIndex, 1, channel);
  else config.channels.push(channel);

  if (!config.interstitials) config.interstitials = {};
  const resources = pkg.resources || {};
  const added = { flows: 0, presets: 0, pool: 0 };
  ['flows', 'presets', 'pool'].forEach((kind) => {
    if (!Array.isArray(config.interstitials[kind])) config.interstitials[kind] = [];
    const used = new Set(config.interstitials[kind].map((entry) => entry.id));
    (resources[kind] || []).forEach((original) => {
      const entry = clone(original);
      entry.id = uniqueId(entry.id, used, makeId);
      if ((kind === 'flows' || kind === 'presets') && Array.isArray(entry.channels)) {
        entry.channels = entry.channels.map((number) => number === sourceNumber ? targetNumber : number);
      }
      if (kind === 'pool') {
        if (entry.channelAffinity === sourceNumber) entry.channelAffinity = targetNumber;
        if (blockIdMap.has(entry.blockAffinity)) entry.blockAffinity = blockIdMap.get(entry.blockAffinity);
      }
      config.interstitials[kind].push(entry);
      added[kind] += 1;
    });
  });
  return { channel, added, replaced: existingIndex >= 0, blockIdMap };
}

// ---------- Identity bundles (docs/design/19 §6) ----------

// The groups a bundle can carry, in the order EXPORT LOOK lists them.
export const IDENTITY_GROUPS = [
  { id: 'logo', label: 'Logo and card positions', fields: ['logoBugProfiles', 'overlayLayouts', 'tickerLayout'] },
  { id: 'ident', label: 'Station ID, bumper and promo look', settings: (e) => !!(e.ident || e.bump || e.promo) },
  { id: 'identity', label: 'Identity and colour', fields: ['broadcastIdentity', 'color', 'icon'] },
  { id: 'breaks', label: 'Break settings', settings: (e) => !(e.ident || e.bump || e.promo) },
  { id: 'order', label: 'Order and daily restart', fields: ['playOrder', 'restartHour'] },
];

// What a bundle's channel fields are called when it says what changed.
const FIELD_WORDS = {
  logoBugProfiles: 'logo', overlayLayouts: 'card positions', tickerLayout: 'ticker position', broadcastIdentity: 'identity',
  color: 'colour', icon: 'icon', playOrder: 'play order', restartHour: 'daily restart',
};

/**
 * Whether a value holds something that looks like a path on a disk (a bundle never carries one).
 * @param {*} value Any JSON value.
 * @returns {boolean} True when some string in it does.
 */
function hasPath(value) {
  if (typeof value === 'string') return /^[a-zA-Z]:[\\/]|^\\\\|^\/(?!\/)|^file:/i.test(value.trim());
  if (Array.isArray(value)) return value.some(hasPath);
  if (value && typeof value === 'object') return Object.values(value).some(hasPath);
  return false;
}

/**
 * Builds an identity bundle from a channel.
 * @param {object} channel The channel.
 * @param {string[]} [groups] The IDENTITY_GROUPS ids to carry (all by default).
 * @returns {object} `{ kind: 'reruntv-identity', version: 1, name, groups, fields, settings }`; a field or
 *   setting holding a media path is left out.
 */
export function buildIdentityBundle(channel, groups = IDENTITY_GROUPS.map((g) => g.id)) {
  const fields = {};
  const settings = {};
  IDENTITY_GROUPS.filter((g) => groups.includes(g.id)).forEach((g) => {
    (g.fields || []).forEach((f) => {
      if (channel[f] === undefined || channel[f] === null || hasPath(channel[f])) return;
      fields[f] = clone(channel[f]);
    });
    if (g.settings) {
      const own = g.id === 'breaks' ? breakOverrides(channel) : listOverrides(channel, 'channel');
      own.filter(({ entry }) => g.settings(entry)).forEach(({ entry, value }) => {
        if (!hasPath(value)) settings[entry.id] = clone(value);
      });
    }
  });
  return { kind: 'reruntv-identity', version: 1, name: channel.name || `CH ${channel.number}`, groups: groups.slice(), fields, settings };
}

/**
 * Checks an imported identity bundle: its kind, known fields and settings only, and no paths.
 * @param {*} imported The parsed file.
 * @returns {object} A clean copy.
 * @throws {Error} When it is not a bundle, or carries a path, an unknown field or an unknown setting.
 */
export function normalizeIdentityBundle(imported) {
  if (!imported || imported.kind !== 'reruntv-identity' || imported.version !== 1) throw new Error('This isn’t a channel look (an identity bundle).');
  const known = new Set(IDENTITY_GROUPS.flatMap((g) => g.fields || []));
  const fields = imported.fields && typeof imported.fields === 'object' ? imported.fields : {};
  const settings = imported.settings && typeof imported.settings === 'object' ? imported.settings : {};
  Object.keys(fields).forEach((f) => { if (!known.has(f)) throw new Error(`A look can’t set “${f}”.`); });
  Object.keys(settings).forEach((id) => {
    const e = settingById(id);
    if (!e || !e.override || !e.override.channel) throw new Error(`A look can’t set “${id}”.`);
  });
  if (hasPath(fields) || hasPath(settings)) throw new Error('This look names files on another computer, so it can’t be applied.');
  return { kind: 'reruntv-identity', version: 1, name: String(imported.name || 'A look'), groups: Array.isArray(imported.groups) ? imported.groups.slice() : [], fields: clone(fields), settings: clone(settings) };
}

/**
 * Applies a bundle to a channel in place, and says what changed. Settings the bundle's groups cover but
 * doesn't set go back to the box's, so the channel ends up with exactly the look it was given.
 * @param {object} channel The channel (changed in place).
 * @param {object} bundle A normalized bundle.
 * @param {object} [opts] Options.
 * @param {?string} [opts.callLetters] This channel's call letters (a bundle never carries any); undefined leaves them.
 * @returns {Array<string>} What changed, in words.
 */
export function applyIdentityBundle(channel, bundle, { callLetters } = {}) {
  const changed = [];
  const groups = IDENTITY_GROUPS.filter((g) => bundle.groups.includes(g.id));
  groups.forEach((g) => {
    (g.fields || []).forEach((f) => {
      const next = bundle.fields[f];
      if (JSON.stringify(channel[f] ?? null) === JSON.stringify(next ?? null)) return;
      if (next === undefined) delete channel[f]; else channel[f] = clone(next);
      changed.push(FIELD_WORDS[f] || f);
    });
    if (g.settings) {
      const own = (g.id === 'breaks' ? breakOverrides(channel) : listOverrides(channel, 'channel')).filter(({ entry }) => g.settings(entry));
      own.forEach(({ entry }) => {
        if (bundle.settings[entry.id] === undefined) { writeOverride(entry, channel, 'channel', undefined); changed.push(entry.label); }
      });
      Object.entries(bundle.settings).forEach(([id, value]) => {
        const entry = settingById(id);
        if (!entry || !g.settings(entry)) return;
        const before = own.find((r) => r.entry.id === id);
        if (before && JSON.stringify(before.value) === JSON.stringify(value)) return;
        writeOverride(entry, channel, 'channel', clone(value));
        changed.push(entry.label);
      });
    }
  });
  if (callLetters !== undefined && (channel.callLetters || '') !== (callLetters || '')) {
    if (callLetters) channel.callLetters = callLetters; else delete channel.callLetters;
    changed.push('call letters');
  }
  return [...new Set(changed)];
}
