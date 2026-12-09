// What order a channel's or block's files play in, and whether its lineup
// starts over every day (docs/design/18 §10, Tier 1). Pure: a function of
// (channel, block, files, instant), so the schedule stays one modulo per
// pass and the time machine needs nothing stored.
//   - Play order: as listed, shuffled, shows in rotation (episodes in order),
//     or seasons in order with each season's episodes shuffled. A "show" or
//     "season" is a file's folder.
//   - Restart the lineup each day at an hour: the source's anchor is the most
//     recent restart, so every day begins with the first show; a shuffled
//     order is then new each day (seeded by the day), else fixed.
// The ordered lists are cached per file list (and invalidated with
// S.configGeneration), so the break plan and fit caches, which key on the
// list's identity, keep working.
import { S } from './state.js';
import { hashString, mulberry32 } from './util.js';
import { settingFor } from './settings-registry.js';

export const PLAY_ORDERS = ['asListed', 'shuffle', 'rotation', 'seasons'];
const DAY_MS = 86400000;

/**
 * The folder a file sits in: its show, or its season.
 * @param {object} file A playlist file.
 * @returns {string} The folder part of its path ('' for none).
 */
export function folderOf(file) {
  const p = String((file && file.path) || '');
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return cut > 0 ? p.slice(0, cut) : '';
}

/**
 * A seeded shuffle (Fisher-Yates) that returns a new array.
 * @param {Array} list The items.
 * @param {string} seed The seed text.
 * @returns {Array} The shuffled copy.
 */
function shuffled(list, seed) {
  const out = list.slice();
  const rand = mulberry32(hashString(seed));
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Files grouped by folder, folders in the order they first appear.
 * @param {Array<object>} files The files.
 * @returns {Array<Array<object>>} One list per folder.
 */
function byFolder(files) {
  const groups = new Map();
  files.forEach((f) => {
    // A unit of parts (orderFiles) is filed under its first part's folder.
    const key = folderOf(Array.isArray(f) ? f[0] : f);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  });
  return [...groups.values()];
}

/**
 * Files in a play order (pure; see the file header).
 * @param {Array<object>} files The files as listed.
 * @param {string} order One of PLAY_ORDERS.
 * @param {string} seed Seeds the shuffles.
 * @returns {Array<object>} The files in that order (the same objects).
 */
export function orderFiles(files, order, seed) {
  if (!files || files.length < 2 || order === 'asListed' || !PLAY_ORDERS.includes(order)) return files;
  // An episode in parts (files sharing `partOf`, next to each other) moves as one program. With no parts
  // every unit is one file, and each order below is exactly what it was.
  if (files.some((f) => f && f.partOf)) {
    const units = [];
    files.forEach((f) => {
      const last = units[units.length - 1];
      if (f && f.partOf && last && last[0].partOf === f.partOf) last.push(f); else units.push([f]);
    });
    if (units.length < files.length) return orderUnits(units, order, seed).flat();
  }
  return orderUnits(files, order, seed);
}

/**
 * Units (files, or an episode's parts as one array) in a play order.
 * @param {Array} units The units, in listed order.
 * @param {string} order One of PLAY_ORDERS.
 * @param {string} seed Seeds the shuffles.
 * @returns {Array} The units in that order.
 */
function orderUnits(units, order, seed) {
  if (units.length < 2) return units;
  if (order === 'shuffle') return shuffled(units, `shuffle:${seed}`);
  const groups = byFolder(units);
  if (order === 'seasons') return groups.flatMap((g, i) => shuffled(g, `season:${seed}:${i}`));
  // Rotation: one episode of each show in turn; a show that runs out drops out.
  const out = [];
  const longest = Math.max(...groups.map((g) => g.length));
  for (let k = 0; k < longest; k += 1) groups.forEach((g) => { if (k < g.length) out.push(g[k]); });
  return out;
}

/**
 * The most recent local `hour`:00 at or before an instant.
 * @param {number} atMs The instant, in ms.
 * @param {number} hour The hour, 0-23.
 * @returns {number} That restart, in ms.
 */
export function lastRestartMs(atMs, hour) {
  const d = new Date(atMs);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() > atMs) d.setDate(d.getDate() - 1);
  return d.getTime();
}

/**
 * Local calendar day number of an instant (whole days since the epoch, DST-proof).
 * @param {number} ms The instant.
 * @returns {number} The day number.
 */
function dayNumber(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
}

/**
 * The restart hour that applies (block, then channel), or null for none.
 * @param {?object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @returns {?number} The hour, 0-23, or null.
 */
export function restartHourFor(ch, block) {
  const v = settingFor('restart-hour', { ch, block, config: S.config || {} });
  const n = Number(v);
  return v === 'off' || v == null || v === '' || !Number.isInteger(n) || n < 0 || n > 23 ? null : n;
}

/**
 * The old SHUFFLE ORDER switch (ch.shuffle) shuffled the stored list once; Play order replaced it. A
 * channel that had it on plays shuffled, unless it already has a play order of its own.
 * @param {object} ch The channel config (changed in place).
 * @returns {object} The same channel.
 */
export function migrateShuffleSwitch(ch) {
  if (ch && Object.prototype.hasOwnProperty.call(ch, 'shuffle')) {
    if (ch.shuffle === true && !ch.playOrder) ch.playOrder = 'shuffle';
    delete ch.shuffle;
  }
  return ch;
}

let cacheGen = -1;
let cache = new WeakMap(); // files array -> Map(`${order}|${seed}` -> ordered array)

/**
 * The cached ordered copy of a file list.
 * @param {Array<object>} files The files.
 * @param {string} order The play order.
 * @param {string} seed The seed.
 * @returns {Array<object>} The ordered list (stable identity per order and seed).
 */
function cachedOrder(files, order, seed) {
  if (S.configGeneration !== cacheGen) {
    cache = new WeakMap();
    cacheGen = S.configGeneration;
  }
  let perList = cache.get(files);
  if (!perList) {
    perList = new Map();
    cache.set(files, perList);
  }
  const key = `${order}|${seed}`;
  let hit = perList.get(key);
  if (!hit) {
    if (perList.size > 64) perList.clear();
    hit = orderFiles(files, order, seed);
    perList.set(key, hit);
  }
  return hit;
}

/**
 * The source with its play order and daily restart applied, or unchanged when neither is set. A
 * daily or weekly block's single-file source is left alone.
 * @param {object} ch The channel.
 * @param {object} source The active source ({ files, anchor, key, block }).
 * @param {number} atMs The instant, in ms.
 * @returns {object} The source, or a copy with reordered files, a restart anchor and a key that
 *   changes at each restart.
 */
export function applyPlayOrder(ch, source, atMs) {
  if (!ch || !source || !source.files || !source.files.length || source.single) return source;
  const where = { ch, block: source.block || null, config: S.config || {} };
  const order = settingFor('play-order', where) || 'asListed';
  const hour = restartHourFor(ch, source.block || null);
  if ((order === 'asListed' || source.files.length < 2) && hour == null) return source;
  const restart = hour == null ? null : lastRestartMs(atMs, hour);
  const day = restart == null ? 0 : dayNumber(restart);
  const owner = source.block ? source.block.id : 'channel';
  const files = cachedOrder(source.files, order, `${ch.number}:${owner}:${day}`);
  return {
    ...source,
    files,
    anchor: restart == null ? source.anchor : restart,
    key: restart == null ? source.key : `${source.key}@d${day}`,
  };
}
