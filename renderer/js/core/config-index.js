// Lookup indexes over config, rebuilt when config changes (docs/design/19 G7). The schedule layer
// looks channels up by number and filters the ad pool by type thousands of times per guide sweep;
// these answer from a map instead of a scan.
//
// Same invalidation rule as every config cache (CLAUDE.md, "Config mutation"): everything here is
// keyed on S.configGeneration and the S.config object, and the pool index is keyed on the pool
// array itself (a WeakMap), so a filtered copy of the pool gets its own index and a live array is
// never read stale after an edit that went through the command funnel.
import { S } from './state.js';

let gen = -1;
let forConfig = null;
let channelsByNumber = null;
let poolIndexes = new WeakMap();

/**
 * Drops every index when config changed since they were built.
 */
function freshen() {
  const config = S.config || null;
  if (gen === S.configGeneration && forConfig === config) return;
  gen = S.configGeneration;
  forConfig = config;
  channelsByNumber = null;
  poolIndexes = new WeakMap();
}

/**
 * The channel with a number, or null.
 * @param {number} number The channel number.
 * @returns {?object} The channel config object.
 */
export function channelByNumber(number) {
  freshen();
  if (!channelsByNumber) {
    channelsByNumber = new Map();
    ((S.config && S.config.channels) || []).forEach((ch) => {
      // The first channel with a number wins, matching Array.find on the list.
      if (ch && !channelsByNumber.has(ch.number)) channelsByNumber.set(ch.number, ch);
    });
  }
  return channelsByNumber.has(number) ? channelsByNumber.get(number) : null;
}

/**
 * The entries of a pool with one type, in pool order (the same array each time until config changes).
 * @param {Array<object>} pool The ad-pool entries (any array of them).
 * @param {string} type The entry type ('commercial', 'adBreakIn'…).
 * @returns {Array<object>} The entries of that type. Don't change it.
 */
export function poolEntriesOfType(pool, type) {
  if (!Array.isArray(pool)) return [];
  freshen();
  let byType = poolIndexes.get(pool);
  if (!byType) {
    byType = new Map();
    pool.forEach((e) => {
      if (!e) return;
      if (!byType.has(e.type)) byType.set(e.type, []);
      byType.get(e.type).push(e);
    });
    poolIndexes.set(pool, byType);
  }
  return byType.get(type) || EMPTY;
}

const EMPTY = Object.freeze([]);
