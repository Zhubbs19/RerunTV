// How often each ad airs (docs/design/19 §14.1): an AIRS level per pool entry, which a channel or a
// schedule block can set differently. Pure: callers pass the channel, the block and whether the
// "Use each ad's AIRS setting" switch is on.
//
//   handpicked  placed first in every break it fits (within its hourly limits), weight 1 otherwise
//   often       3 × as likely as normal
//   normal      1, today's default
//   rarely      0.25
//   never       0, left out (a channel's or block's own value only)
//   custom      the entry's own `weight`, 0.1–100
//
// An entry saved before AIRS existed has only a numeric `weight`: 1 reads as normal, 3 as often,
// anything else as custom with that number (clamped to 1–100, as the old picker did), so nothing
// changes how often it airs. A channel's or block's own levels live in `owner.adWeights`, keyed by
// the pool entry's id.

export const AIRS_LEVELS = [
  ['handpicked', 'Handpicked', 1],
  ['often', 'Often', 3],
  ['normal', 'Normal', 1],
  ['rarely', 'Rarely', 0.25],
  ['never', 'Never here', 0],
  ['custom', 'Custom', null],
];
const LEVELS = new Map(AIRS_LEVELS.map(([id, label, weight]) => [id, { label, weight }]));

/**
 * A custom weight, clamped to what the editor allows.
 * @param {*} w The stored weight.
 * @returns {number} 0.1–100 (1 when not a number).
 */
function customWeight(w) {
  const n = Number(w);
  return Number.isFinite(n) && n > 0 ? Math.min(100, Math.max(0.1, n)) : 1;
}

/**
 * How often an entry airs by its own setting (the pool's), before any channel or block.
 * @param {?object} entry The pool entry.
 * @returns {{airs: string, weight: number}} Its level and weight.
 */
export function entryAirs(entry) {
  const level = entry && entry.airs;
  if (level === 'custom') return { airs: 'custom', weight: customWeight(entry.weight) };
  if (level && level !== 'never' && LEVELS.has(level)) return { airs: level, weight: LEVELS.get(level).weight };
  // Saved before AIRS: the numeric weight, as the old picker read it.
  const w = Number(entry && entry.weight);
  if (!Number.isFinite(w) || w === 1) return { airs: 'normal', weight: 1 };
  if (w === 3) return { airs: 'often', weight: 3 };
  return { airs: 'custom', weight: Math.min(100, Math.max(1, w)) };
}

/**
 * A channel's or block's own level for an entry, or undefined when it follows the level above.
 * @param {?object} owner The channel or block.
 * @param {?object} entry The pool entry.
 * @returns {?{airs: string, weight: number}} Its level and weight.
 */
export function ownAirs(owner, entry) {
  const raw = owner && owner.adWeights && entry && entry.id != null ? owner.adWeights[entry.id] : undefined;
  if (raw == null || raw === '') return undefined;
  if (typeof raw === 'number') return { airs: 'custom', weight: customWeight(raw) };
  return LEVELS.has(raw) && raw !== 'custom' ? { airs: raw, weight: LEVELS.get(raw).weight } : undefined;
}

/**
 * How often an entry airs on a channel and block: the block's own level, else the channel's, else
 * the entry's own. With the switch off, every entry is normal.
 * @param {?object} entry The pool entry.
 * @param {?object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @param {boolean} [useWeights=true] The "Use each ad's AIRS setting" switch for this channel and block.
 * @returns {{airs: string, weight: number, lead: boolean, layer: string}} The level, its weight,
 *   whether it leads its break, and where it was set ('block', 'channel', 'pool' or 'off').
 */
export function adAirs(entry, ch, block, useWeights = true) {
  if (!useWeights) return { airs: 'normal', weight: 1, lead: false, layer: 'off' };
  const fromBlock = ownAirs(block, entry);
  const fromChannel = fromBlock ? null : ownAirs(ch, entry);
  const hit = fromBlock || fromChannel || entryAirs(entry);
  const layer = fromBlock ? 'block' : (fromChannel ? 'channel' : 'pool');
  return { ...hit, lead: hit.airs === 'handpicked', layer };
}

/**
 * The label for a level ("Often", "Never here").
 * @param {string} airs The level id.
 * @returns {string} Its label.
 */
export function airsLabel(airs) {
  return (LEVELS.get(airs) || LEVELS.get('normal')).label;
}
