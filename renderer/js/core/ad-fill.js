// Breaks filled to the second (docs/design/19 §14): which ads from a list add up to a break's
// length. Pure: no config, no clock, no DOM; the same (entries, target, seed) always gives the same
// picks, so the time machine, tune-in and the guide agree.
//
// It's a bounded subset sum. Lengths are counted in half seconds. The entries are put in a
// weighted random order first (seeded; an "Often" ad tends to come early, a "Rarely" one late),
// then a table says, for each place in that order, which totals the entries from there on can
// still make. The walk takes each entry in order when what's left can still be made without it
// being impossible, so:
//   - the fill is exact whenever any combination is (within the tolerance);
//   - an odd-length spot (a 20 s among 30 s) is only taken when the total needs it;
//   - which combination comes out varies from break to break with the seed.
// When no combination reaches the target, it fills the most it can without going over and
// reports the rest as a remainder for the caller to fill (a filler card, a placeholder).
import { hashString, mulberry32 } from './util.js';

const UNIT_MS = 500; // half a second
const MAX_UNITS = 4 * 60 * 60 * 2; // a 4-hour break is the most it will solve for

/**
 * An entry's length in half seconds.
 * @param {number} ms Its length in ms.
 * @returns {number} Half seconds, rounded.
 */
const toUnits = (ms) => Math.max(0, Math.round(ms / UNIT_MS));

/**
 * The entries in a weighted random order (Efraimidis–Spirakis keys): higher weight, earlier on
 * average. Zero or negative weight leaves an entry out. Seeded, so the same seed gives the same
 * order.
 * @param {Array<object>} items `{ entry, units, weight }`.
 * @param {string} seed The seed.
 * @returns {Array<object>} The kept items, in order.
 */
function weightedOrder(items, seed) {
  const rand = mulberry32(hashString(String(seed)));
  return items
    .filter((it) => it.weight > 0 && it.units > 0)
    .map((it) => ({ it, key: Math.log(Math.max(rand(), 1e-12)) / it.weight }))
    .sort((a, b) => b.key - a.key)
    .map((row) => row.it);
}

/**
 * For each place i in `items`, the totals (in units, up to `cap`) that items i.. can make, each
 * used at most once. reach[i] is a Uint8Array of cap + 1.
 * @param {Array<object>} items `{ units }`, in walk order.
 * @param {number} cap The largest total that matters.
 * @returns {Array<Uint8Array>} The table, items.length + 1 rows.
 */
function suffixReach(items, cap) {
  const rows = new Array(items.length + 1);
  rows[items.length] = new Uint8Array(cap + 1);
  rows[items.length][0] = 1;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const next = rows[i + 1];
    const row = next.slice();
    const u = items[i].units;
    for (let t = cap; t >= u; t -= 1) if (next[t - u]) row[t] = 1;
    rows[i] = row;
  }
  return rows;
}

/**
 * Picks entries whose lengths add up to a target.
 * @param {Array<object>} entries The candidates (already filtered by every rule: tags, season,
 *   no-repeat, ad variety).
 * @param {number} targetMs The length to fill, in ms.
 * @param {object} [opts] Options.
 * @param {Function} opts.lengthOf (entry) => its air length in ms.
 * @param {Function} [opts.weightOf] (entry) => its weight (1 = normal, 0 = never); default 1.
 * @param {string} [opts.seed=''] Seeds the order.
 * @param {number} [opts.toleranceMs=0] How far short of the target still counts as exact.
 * @param {Array<object>} [opts.lead] Entries to place first when the rest can still be filled
 *   around them (handpicked ads), in order.
 * @param {number} [opts.maxSpots=64] Most entries in one fill.
 * @returns {{picks: Array<object>, filledMs: number, remainderMs: number, exact: boolean}} The
 *   picks in airing order (lead entries first), what they add up to, what's left, and whether the
 *   fill is within the tolerance.
 */
export function fillToLength(entries, targetMs, opts = {}) {
  const { lengthOf, weightOf = () => 1, seed = '', toleranceMs = 0, lead = [], maxSpots = 64 } = opts;
  const empty = { picks: [], filledMs: 0, remainderMs: Math.max(0, targetMs), exact: targetMs <= toleranceMs };
  if (!(targetMs > 0) || !entries || !entries.length) return empty;
  const target = Math.min(MAX_UNITS, toUnits(targetMs));
  const tol = Math.max(0, Math.floor(toleranceMs / UNIT_MS));
  const seen = new Set();
  const items = [];
  entries.forEach((entry) => {
    if (!entry || seen.has(entry)) return;
    seen.add(entry);
    const ms = Number(lengthOf(entry));
    if (!(ms > 0)) return;
    items.push({ entry, ms, units: toUnits(ms), weight: Number(weightOf(entry)) || 0 });
  });
  // Lead entries go first, each only if the rest can still be made around it.
  const leadSet = new Set((lead || []).filter((e) => seen.has(e)));
  const rest = weightedOrder(items.filter((it) => !leadSet.has(it.entry)), seed);
  const leads = (lead || []).map((e) => items.find((it) => it.entry === e)).filter(Boolean);
  const reach = suffixReach(rest, target);
  const canMake = (t) => t >= 0 && t <= target && reach[0][t] === 1;

  // The most the rest can make without going over `room` units.
  const bestUnder = (room) => {
    for (let t = room; t >= 0; t -= 1) if (canMake(t)) return t;
    return 0;
  };
  // Each lead stays when the break still comes out as full with it as without it (within the
  // tolerance); otherwise it waits for a break it fits.
  const chosenLeads = [];
  let leadUnits = 0;
  for (const it of leads) {
    const room = target - leadUnits;
    if (it.units > room) continue;
    const without = bestUnder(room);
    const withIt = it.units + bestUnder(room - it.units);
    if (withIt >= without - tol) { chosenLeads.push(it); leadUnits += it.units; }
  }
  const goal = bestUnder(target - leadUnits);

  // Walk the order: take an entry when the total left can still be made after it.
  const picks = chosenLeads.map((it) => it.entry);
  let filledMs = chosenLeads.reduce((s, it) => s + it.ms, 0);
  let left = goal;
  for (let i = 0; i < rest.length && left > 0 && picks.length < maxSpots; i += 1) {
    const u = rest[i].units;
    if (u <= left && reach[i + 1][left - u]) {
      picks.push(rest[i].entry);
      filledMs += rest[i].ms;
      left -= u;
    }
  }
  const remainderMs = Math.max(0, targetMs - filledMs);
  return { picks, filledMs, remainderMs, exact: remainderMs <= toleranceMs + UNIT_MS / 2 };
}

/**
 * Every break length a list of entries can fill exactly (each used at most once), in ms, up to a
 * ceiling. For sizing breaks to what the pool can fill.
 * @param {Array<object>} entries The candidates.
 * @param {number} maxMs The longest length that matters, in ms.
 * @param {Function} lengthOf (entry) => its air length in ms.
 * @returns {Array<number>} The lengths, in ms, ascending (0 included).
 */
export function reachableLengths(entries, maxMs, lengthOf) {
  const cap = Math.min(MAX_UNITS, toUnits(maxMs));
  const items = [...new Set(entries || [])].map((e) => ({ units: toUnits(Number(lengthOf(e)) || 0) })).filter((it) => it.units > 0);
  const row = suffixReach(items, cap)[0];
  const out = [];
  for (let t = 0; t <= cap; t += 1) if (row[t]) out.push(t * UNIT_MS);
  return out;
}
