// Traffic (docs/design/20 A7, C6): how a station's traffic department books ads into breaks. Each pool
// entry can carry traffic fields:
//   advertiser   who the ad is for (separation counts by advertiser too)
//   category     a product category (TRAFFIC_CATEGORIES) for separation
//   flight       { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }: the dates it runs (seasons, generalised)
//   dayparts     the daypart ids it may air in (core/dayparts.js); empty means any
//   ratings      the program ratings it may air in ('TV-Y', 'TV-PG', …); empty means any
//   position     'first' or 'last' in its break ('any' or unset: wherever it falls)
//   perDay       about how many times a day it airs at most
//   perHour      how many times a program hour it airs at most (planned with the show)
//
// Everything here is pure: a break's ads are a function of the break's time, its length and the
// program it sits in, never of what aired before. Separation across breaks (a 15 or 30 minute window)
// uses a hash of the clock window instead of the previous picks: each category or advertiser gets one
// half of each window by seed, so two breaks in different halves never share one, without a chain.
// A daily frequency works the same way: the day is cut into `perDay` windows and the ad is only booked
// in a seeded 12 minutes of each (about one break).
//
// The rules never change a break's length: they decide which spot fills a slot of a fixed length (the
// airing-time pass in core/interstitials.js, the same one that swaps spots for variety). When no spot
// of that length fits the rules, unsold time is filled with a PSA, then a network promo, as set.
import { hashString } from './util.js';
import { daypartAt, daypartsFor } from './dayparts.js';

// Product categories, in the order the editor lists them. The importer's guesses (library/importer.js
// AD_CATEGORIES) use the same ids.
export const TRAFFIC_CATEGORIES = [
  ['auto', 'Cars and dealers'], ['food', 'Food and restaurants'], ['toys', 'Toys and games'], ['retail', 'Stores and sales'],
  ['phone', 'Phones'], ['finance', 'Banks and insurance'], ['health', 'Health'], ['movie', 'Movies'], ['beer', 'Beer and wine'],
  ['household', 'Household goods'], ['legal', 'Lawyers'], ['travel', 'Travel'], ['local', 'Local business'], ['psa', 'PSA'],
  ['promo', 'Station promo'], ['other', 'Other'],
];

// Program ratings an ad can be limited to.
export const TRAFFIC_RATINGS = ['TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA', 'G', 'PG', 'PG-13', 'R', 'NR'];

const DAY_MS = 24 * 60 * 60 * 1000;
// How long a stretch of each daily window an ad with `perDay` may be booked in: about one break's
// spacing, so it lands in one break of each window, or two where breaks are close together.
const PER_DAY_BOOKED_MS = 12 * 60 * 1000;

/**
 * Whether a pool entry has any traffic field that limits where it airs or what airs beside it.
 * @param {?object} entry A pool entry.
 * @returns {boolean} True when it has one.
 */
export function hasTraffic(entry) {
  if (!entry) return false;
  return !!(entry.advertiser || entry.category || entry.flight || (Array.isArray(entry.dayparts) && entry.dayparts.length)
    || (Array.isArray(entry.ratings) && entry.ratings.length) || (entry.position && entry.position !== 'any') || entry.perDay > 0);
}

/**
 * Whether any entry of a pool has traffic fields (so the traffic pass can be skipped entirely when none does).
 * @param {Array<object>} pool The pool.
 * @returns {boolean} True when one does.
 */
export function poolHasTraffic(pool) {
  return Array.isArray(pool) && pool.some(hasTraffic);
}

/**
 * A local date as 'YYYY-MM-DD'.
 * @param {number} atMs The instant.
 * @returns {string} The date.
 */
function dateKey(atMs) {
  const d = new Date(atMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Whether an entry's flight covers the day of an instant (no flight: always).
 * @param {object} entry The pool entry.
 * @param {number} atMs The instant.
 * @returns {boolean} True when it runs then.
 */
export function flightAllows(entry, atMs) {
  const f = entry && entry.flight;
  if (!f || !Number.isFinite(atMs)) return true;
  const day = dateKey(atMs);
  const ok = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (ok(f.from) && day < f.from) return false;
  if (ok(f.to) && day > f.to) return false;
  return true;
}

/**
 * Whether an entry may air in the daypart on at an instant on a channel.
 * @param {object} entry The pool entry.
 * @param {object} where `{ ch, config, atMs }`.
 * @returns {boolean} True when it may.
 */
export function daypartAllows(entry, where) {
  const list = entry && Array.isArray(entry.dayparts) ? entry.dayparts : [];
  if (!list.length || !where || !Number.isFinite(where.atMs)) return true;
  const row = daypartAt(daypartsFor(where.config || {}, where.ch || null), where.atMs);
  return !row || list.includes(row.id);
}

/**
 * Whether an entry may air inside a program of a rating (unknown rating: yes).
 * @param {object} entry The pool entry.
 * @param {?string} rating The program's rating.
 * @returns {boolean} True when it may.
 */
export function ratingAllows(entry, rating) {
  const list = entry && Array.isArray(entry.ratings) ? entry.ratings : [];
  if (!list.length || !rating) return true;
  return list.map((r) => String(r).toUpperCase()).includes(String(rating).toUpperCase().replace(/\s+/g, ''));
}

/**
 * Whether an entry with a daily frequency is booked at an instant: the day is cut into `perDay` windows
 * and the ad runs only in a seeded 12 minutes of each, so it airs about that often (one break a window,
 * sometimes two where breaks come close together).
 * @param {object} entry The pool entry.
 * @param {number} atMs The break's start.
 * @returns {boolean} True when it may air then.
 */
export function frequencyAllows(entry, atMs) {
  const n = Number(entry && entry.perDay);
  if (!(n > 0) || !Number.isFinite(atMs)) return true;
  const d = new Date(atMs);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const span = DAY_MS / Math.min(96, Math.round(n));
  const index = Math.floor((atMs - midnight) / span);
  const share = Math.min(span, PER_DAY_BOOKED_MS);
  const offset = (hashString(`perDay:${entry.id || entry.file && entry.file.path || ''}:${midnight}:${index}`) % 1000) / 1000 * (span - share);
  const into = atMs - midnight - index * span;
  return into >= offset && into < offset + share;
}

/**
 * The keys an entry is separated by: its category and its advertiser.
 * @param {object} entry The pool entry.
 * @returns {Array<string>} Keys like 'c:auto' and 'a:acme motors'.
 */
export function separationKeys(entry) {
  const out = [];
  if (entry && entry.category && entry.category !== 'other') out.push(`c:${entry.category}`);
  if (entry && entry.advertiser) out.push(`a:${String(entry.advertiser).trim().toLowerCase()}`);
  return out;
}

/**
 * Whether an entry's category and advertiser may air in the half of a separation window an instant is
 * in (each key gets one half of each window, by seed).
 * @param {object} entry The pool entry.
 * @param {number} atMs The break's start.
 * @param {number} windowMin The separation window in minutes (0: only within one break).
 * @returns {boolean} True when it may.
 */
export function windowAllows(entry, atMs, windowMin) {
  if (!(windowMin > 0) || !Number.isFinite(atMs)) return true;
  const span = windowMin * 60000;
  const index = Math.floor(atMs / span);
  const half = (atMs - index * span) < span / 2 ? 0 : 1;
  return separationKeys(entry).every((key) => hashString(`sep:${key}:${index}`) % 2 === half);
}

/**
 * Whether an entry may be booked into a break, by every rule that looks only at the break (not at the
 * other spots in it).
 * @param {object} entry The pool entry.
 * @param {object} where `{ ch, config, atMs, rating, windowMin }`.
 * @returns {boolean} True when it may.
 */
export function trafficAllows(entry, where) {
  if (!entry || entry.generated) return true;
  return flightAllows(entry, where.atMs) && daypartAllows(entry, where) && ratingAllows(entry, where.rating)
    && frequencyAllows(entry, where.atMs) && windowAllows(entry, where.atMs, where.windowMin);
}

/**
 * The spots of one break after traffic (C6): each commercial that breaks a rule, or shares a category or
 * advertiser with an earlier spot in the break (when separation is on), is swapped for another of the
 * same length that doesn't; failing that, unsold time is filled (a PSA, then a network promo, as set);
 * then ads booked first or last move there. Handpicked spots (`lead`) and anything that isn't a
 * commercial stay where they are. Lengths never change, so the break's length never does.
 * @param {Array<object>} spots `{ type, entry, durMs, options?, lead? }` in break order; `options` are the
 *   same-length entries that may take the spot's place.
 * @param {object} rules `{ separate, windowMin, unsold }` (trafficRulesFor).
 * @param {object} where `{ ch, config, atMs, rating }`.
 * @param {object} helpers `{ pick(list, salt), psaFor(durMs), promoFor(durMs) }`: a seeded pick, and the
 *   unsold fillers of a length (or null).
 * @returns {Array<object>} The spots, each `{ ...spot, entry, traffic? }` (`traffic` says why it changed).
 */
export function bookBreak(spots, rules, where, helpers) {
  const w = { ...where, windowMin: rules.windowMin || 0 };
  const taken = new Set();
  const conflicts = (e) => rules.separate && separationKeys(e).some((k) => taken.has(k));
  const out = spots.map((spot, j) => {
    if (spot.type !== 'commercial' || !spot.entry || spot.entry.generated) return spot;
    let entry = spot.entry;
    let why = null;
    if (!spot.lead && (!trafficAllows(entry, w) || conflicts(entry))) {
      const options = (spot.options || []).filter((e) => e !== entry && !e.generated && trafficAllows(e, w) && !conflicts(e)
        && !spots.some((s, k) => k !== j && s.entry === e));
      const alt = options.length ? helpers.pick(options, `traffic:${j}`) : null;
      if (alt) {
        entry = alt;
        why = 'swapped';
      } else if (rules.unsold !== 'keep') {
        const order = rules.unsold === 'promo' ? ['promo'] : rules.unsold === 'psa' ? ['psa'] : ['psa', 'promo'];
        for (const kind of order) {
          const fill = kind === 'psa' ? helpers.psaFor(spot.durMs, (e) => trafficAllows(e, w) && !conflicts(e) && !spots.some((s) => s.entry === e)) : helpers.promoFor(spot.durMs);
          if (fill) { entry = fill; why = `unsold:${kind}`; break; }
        }
      }
    }
    separationKeys(entry).forEach((k) => taken.add(k));
    return why ? { ...spot, entry, traffic: why } : spot;
  });
  // Booked first or last in the break: within the run of ads, stable otherwise.
  const ads = out.map((s, i) => [s, i]).filter(([s]) => s.type === 'commercial' && s.entry);
  if (!ads.some(([s]) => s.entry.position === 'first' || s.entry.position === 'last')) return out;
  const rank = (s) => (s.lead ? -1 : s.entry.position === 'first' ? 0 : s.entry.position === 'last' ? 2 : 1);
  const sorted = ads.slice().sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([s]) => s);
  const result = out.slice();
  ads.forEach(([, i], k) => { result[i] = sorted[k]; });
  return result;
}
