// The On Demand catalogue (docs/design/17): the media library's items turned
// into titles, shelves, prices and rental states. Pure: no DOM, no S, no
// clock of its own — callers pass the time in.
//
// A title is one library item. Movies, episodes and shorts are the shelves the
// boxes had (Movies, TV, Free); a title the library added in the last
// `newReleaseDays` days is a New Release. Prices are pretend, part of the look:
// nothing is ever charged.

// What a title costs, in cents, when prices are on.
export const PRICE_CENTS = Object.freeze({ newMovie: 499, movie: 399, episode: 199, free: 0, packageCap: 2999 });

// The On Demand Menu's buttons, in the boxes' two-column order.
export const MENU_SHELVES = Object.freeze([
  { id: 'new', label: 'New Releases', help: 'View new On Demand releases.' },
  { id: 'rentals', label: 'My Rentals', help: 'Watch what you have rented again, or pick up where you stopped.' },
  { id: 'movies', label: 'Movies', help: 'Every movie On Demand.' },
  { id: 'tv', label: 'TV Shows', help: 'Episodes of the shows in your library.' },
  { id: 'free', label: 'Free On Demand', help: 'Shorts and other titles at no charge.' },
  { id: 'premium', label: 'Premium Channels', help: 'Each channel\'s titles On Demand, included with the channel.' },
  { id: 'kids', label: 'Kids', help: 'Titles rated for the whole family.' },
  { id: 'categories', label: 'Categories', help: 'Browse On Demand by genre.' },
  { id: 'az', label: 'A-Z Listings', help: 'Every title, in alphabetical order.' },
]);

const KIDS_RATINGS = ['TV-Y', 'TV-Y7', 'TV-G', 'G'];
const KIDS_GENRES = ['kids', 'children', 'family', 'animation', 'cartoon', 'cartoons'];
const DAY_MS = 86400000;

/**
 * Whether a profile's rating restriction lets a title show, by the rule the channel list uses.
 * @param {string} restriction 'none', 'kids' or 'teen'.
 * @param {string} [rating=''] The title's rating; '' when it has none.
 * @returns {boolean} True when the title may be listed.
 */
export function ratingAllowed(restriction, rating = '') {
  if (restriction === 'kids') return ['', ...KIDS_RATINGS].includes(rating);
  if (restriction === 'teen') return !['TV-MA', 'NC-17', 'R'].includes(rating);
  return true;
}

/**
 * Finds a four-digit year in a title or a file name, "Space Patrol (1985)" style.
 * @param {...string} texts Places to look, in order.
 * @returns {?number} The year, or null.
 */
export function yearOf(...texts) {
  for (const text of texts) {
    const m = /[([\s._-]((?:19|20)\d{2})[)\]\s._-]/.exec(` ${String(text || '')} `);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * Gives a library item's shelf kind: movie, episode or short.
 * @param {object} item A library item.
 * @returns {string} 'movie', 'episode' or 'short'.
 */
export function shelfKind(item) {
  if (item.kind === 'movie' || item.kind === 'episode' || item.kind === 'short') return item.kind;
  if (item.series && item.series.name) return 'episode';
  const minutes = (Number(item.duration) || 0) / 60;
  if (minutes >= 70) return 'movie';
  return minutes > 0 && minutes < 15 ? 'short' : 'episode';
}

/**
 * Turns one library item into an On Demand title.
 * @param {object} item A library item (`id`, `ref`, `title`, `kind`, `series`, `duration`, ...).
 * @param {object} opts How the catalogue prices and dates titles.
 * @param {number} opts.nowMs The time to judge "new" against.
 * @param {number} [opts.newReleaseDays=30] How many days a title stays a New Release.
 * @param {boolean} [opts.showPrices=true] False makes every title free.
 * @param {object} [opts.roots={}] The library's roots by id, for a movie's collection folder.
 * @returns {?object} The title, or null for an item that can't be played (no ref or length).
 */
export function toTitle(item, { nowMs, newReleaseDays = 30, showPrices = true, roots = {} }) {
  if (!item || !item.ref || !(Number(item.duration) > 0)) return null;
  const kind = shelfKind(item);
  const fileName = String(item.ref).split(/[\\/]/).pop();
  const name = String(item.title || fileName.replace(/\.[^.]+$/, '')).trim();
  const series = item.series && item.series.name ? item.series : null;
  const isNew = Number.isFinite(item.addedAt) && nowMs - item.addedAt < newReleaseDays * DAY_MS;
  let priceCents = PRICE_CENTS.free;
  if (showPrices && kind === 'movie') priceCents = isNew ? PRICE_CENTS.newMovie : PRICE_CENTS.movie;
  else if (showPrices && kind === 'episode') priceCents = PRICE_CENTS.episode;
  const genres = ((item.facets && item.facets.genre) || []).map(String);
  const tmdb = item.tmdb || {};
  const root = roots[item.root];
  return {
    id: item.id,
    ref: item.ref,
    kind,
    title: name.replace(/\s*\((?:19|20)\d{2}\)\s*$/, ''),
    series: series ? { name: String(series.name), season: series.season ?? null, episode: series.episode ?? null } : null,
    year: yearOf(name, fileName),
    durationS: Number(item.duration),
    description: String(item.description || ''),
    cast: Array.isArray(tmdb.cast) ? tmdb.cast.slice(0, 4).map(String) : [],
    // A matched poster (TMDB), else the show's image (TVmaze); the Cloud skin's poster rows use it.
    posterUrl: tmdb.posterUrl || (item.tvmaze && item.tvmaze.imageUrl) || null,
    rating: String(item.rating || tmdb.rating || ''),
    genres,
    collection: kind === 'movie' && root ? collectionName(root.ref, name) : null,
    addedAt: Number(item.addedAt) || 0,
    isNew,
    priceCents,
    free: priceCents === 0,
  };
}

/**
 * A movie's collection: the name of the library folder it was found in
 * ("Holiday Movies"), unless that folder is just the movie's own.
 * @param {string} rootRef The library root's path.
 * @param {string} title The movie's title.
 * @returns {?string} The collection name, or null.
 */
export function collectionName(rootRef, title) {
  if (!rootRef || /^mediasource:/i.test(rootRef)) return null;
  const folder = String(rootRef).split(/[\\/]/).filter(Boolean).pop() || '';
  const plain = (text) => text.toLowerCase().replace(/\((?:19|20)\d{2}\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const f = plain(folder);
  const t = plain(title);
  return f && f !== t && !t.includes(f) ? folder.replace(/[_.]+/g, ' ').trim() : null;
}

/**
 * Builds the whole catalogue from the library index.
 * @param {object} items The library's items, keyed by id.
 * @param {object} opts `toTitle` options plus `restriction` (the profile's rating restriction) and `roots` (the library's root list).
 * @returns {Array<object>} Titles sorted A-Z.
 */
export function buildCatalog(items, opts) {
  const restriction = opts.restriction || 'none';
  const roots = Object.fromEntries((opts.roots || []).map((root) => [root.id, root]));
  return Object.values(items || {})
    .map((item) => toTitle(item, { ...opts, roots }))
    .filter((t) => t && ratingAllowed(restriction, t.rating))
    .sort((a, b) => sortName(a).localeCompare(sortName(b), undefined, { numeric: true }));
}

/**
 * The name a title files under in A-Z order: its show's name for an episode, without a leading "The".
 * @param {object} title A title.
 * @returns {string} The sort key.
 */
function sortName(title) {
  const head = title.series ? `${title.series.name} ${String(title.series.season ?? '').padStart(3, '0')} ${String(title.series.episode ?? '').padStart(4, '0')}` : title.title;
  return head.replace(/^(the|a|an)\s+/i, '');
}

/**
 * Whether a title belongs on the Kids shelf.
 * @param {object} title A title.
 * @returns {boolean} True for a family rating or a kids genre.
 */
function isKids(title) {
  return KIDS_RATINGS.includes(title.rating) || title.genres.some((g) => KIDS_GENRES.includes(g.toLowerCase()));
}

/**
 * Lists one shelf's titles. TV and Categories return groups instead (see `shelfGroups`).
 * @param {Array<object>} catalog The catalogue.
 * @param {string} shelf A shelf id from MENU_SHELVES (not 'rentals').
 * @returns {Array<object>} The titles, newest first for New Releases, else A-Z.
 */
export function shelfTitles(catalog, shelf) {
  if (shelf === 'new') return catalog.filter((t) => t.isNew).sort((a, b) => b.addedAt - a.addedAt);
  if (shelf === 'movies') return catalog.filter((t) => t.kind === 'movie');
  if (shelf === 'free') return catalog.filter((t) => t.free);
  if (shelf === 'kids') return catalog.filter(isKids);
  return catalog.slice();
}

/**
 * A few titles to preview a Main Menu shelf with (the Cloud skin's poster row beside the menu,
 * docs/design/22 §4): one per show for TV, titles with a poster first, at most `limit`.
 * @param {Array<object>} catalog The catalogue.
 * @param {string} shelf A shelf id from MENU_SHELVES; 'rentals' takes `rented` instead.
 * @param {object} [opts] Options.
 * @param {Array<object>} [opts.rented=[]] The profile's rented titles, for 'rentals'.
 * @param {number} [opts.limit=8] The most titles to return.
 * @returns {Array<object>} Titles.
 */
export function shelfPreview(catalog, shelf, { rented = [], limit = 8 } = {}) {
  let titles;
  if (shelf === 'rentals') titles = rented.slice();
  else if (shelf === 'tv') titles = shelfGroups(catalog, 'tv').map((show) => show.titles[0]).filter(Boolean);
  else if (shelf === 'categories') titles = catalog.filter((t) => t.genres.length);
  else if (shelf === 'premium') titles = catalog.slice();
  else titles = shelfTitles(catalog, shelf);
  const withPoster = titles.filter((t) => t.posterUrl);
  return [...withPoster, ...titles.filter((t) => !t.posterUrl)].slice(0, limit);
}

/**
 * Groups a shelf into folders: shows for TV, genres for Categories.
 * @param {Array<object>} catalog The catalogue.
 * @param {string} shelf 'tv' or 'categories'.
 * @returns {Array<object>} `{ name, titles }`, A-Z.
 */
export function shelfGroups(catalog, shelf) {
  const groups = new Map();
  const add = (name, title) => {
    if (!groups.has(name)) groups.set(name, { name, titles: [] });
    groups.get(name).titles.push(title);
  };
  for (const title of catalog) {
    if (shelf === 'tv') {
      if (title.kind === 'episode' || (title.kind === 'short' && title.series)) add(title.series ? title.series.name : title.title, title);
    } else {
      title.genres.forEach((genre) => add(genre.replace(/\b\w/g, (c) => c.toUpperCase()), title));
      if (title.kind === 'movie' && !title.genres.length) add('Movies', title);
    }
  }
  return [...groups.values()].sort((a, b) => a.name.replace(/^the\s+/i, '').localeCompare(b.name.replace(/^the\s+/i, ''), undefined, { numeric: true }));
}

/**
 * Title-cases a genre for a folder name ("sci-fi" → "Sci-Fi").
 * @param {string} text The genre.
 * @returns {string} The folder name.
 */
function folderName(text) {
  return String(text).replace(/_+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Sorts folders A-Z, ignoring a leading "The".
 * @param {Array<object>} folders `{ name }`.
 * @returns {Array<object>} The same folders, sorted.
 */
function byName(folders) {
  return folders.sort((a, b) => a.name.replace(/^the\s+/i, '').localeCompare(b.name.replace(/^the\s+/i, ''), undefined, { numeric: true }));
}

/**
 * The Movies shelf's folders: All Movies, then one per genre and per
 * collection folder holding two movies or more, A-Z.
 * @param {Array<object>} catalog The catalogue.
 * @returns {Array<object>} `{ name, titles }`.
 */
export function movieCategories(catalog) {
  const movies = catalog.filter((t) => t.kind === 'movie');
  const folders = new Map();
  const add = (name, title) => {
    const key = name.toLowerCase();
    if (!folders.has(key)) folders.set(key, { name, titles: [] });
    if (!folders.get(key).titles.includes(title)) folders.get(key).titles.push(title);
  };
  movies.forEach((t) => {
    t.genres.forEach((g) => add(folderName(g), t));
    if (t.collection) add(t.collection, t);
  });
  const shown = byName([...folders.values()].filter((f) => f.titles.length >= 2));
  return movies.length ? [{ name: 'All Movies', titles: movies }, ...shown] : [];
}

/**
 * The TV Shows shelf's folders: All Shows, one per genre, and Cartoons &
 * Shorts. Each folder holds shows (`{ name, titles }`), not episodes.
 * @param {Array<object>} catalog The catalogue.
 * @returns {Array<object>} `{ name, shows }`.
 */
export function showCategories(catalog) {
  const shows = shelfGroups(catalog, 'tv');
  if (!shows.length) return [];
  const folders = new Map();
  const add = (name, show) => {
    const key = name.toLowerCase();
    if (!folders.has(key)) folders.set(key, { name, shows: [] });
    if (!folders.get(key).shows.includes(show)) folders.get(key).shows.push(show);
  };
  shows.forEach((show) => {
    new Set(show.titles.flatMap((t) => t.genres.map(folderName))).forEach((g) => add(g, show));
    if (show.titles.every((t) => t.kind === 'short')) add('Cartoons & Shorts', show);
  });
  return [{ name: 'All Shows', shows }, ...byName([...folders.values()])];
}

/**
 * Premium Channels: each channel's own titles, as a network's On Demand folder.
 * @param {Array<object>} catalog The catalogue.
 * @param {Array<object>} channels The lineup (`number`, `name`, `files`).
 * @returns {Array<object>} `{ number, name, titles }` for channels with any titles, in number order.
 */
export function networkShelves(catalog, channels) {
  const byId = new Map(catalog.map((t) => [t.id, t]));
  const byRef = new Map(catalog.map((t) => [t.ref, t]));
  return (channels || [])
    .filter((ch) => ch && !ch.hidden && Array.isArray(ch.files))
    .map((ch) => {
      const titles = [];
      const seen = new Set();
      ch.files.forEach((file) => {
        const title = (file.item && byId.get(file.item)) || byRef.get(file.path);
        if (title && !seen.has(title.id)) { seen.add(title.id); titles.push(title); }
      });
      return { number: ch.number, name: String(ch.name || `CH ${ch.number}`), titles };
    })
    .filter((n) => n.titles.length)
    .sort((a, b) => a.number - b.number);
}

/**
 * The package a title is part of: every episode of its show, for less than
 * renting them one by one (the boxes' "also available as part of a package").
 * @param {Array<object>} catalog The catalogue.
 * @param {object} title A title.
 * @returns {?object} `{ id, name, titles, priceCents }`, or null for a title in no package.
 */
export function packageFor(catalog, title) {
  if (!title || !title.series || title.free) return null;
  const titles = catalog.filter((t) => t.series && t.series.name === title.series.name && !t.free);
  if (titles.length < 2) return null;
  const each = titles.reduce((sum, t) => sum + t.priceCents, 0);
  // Roughly 40% off, ending in .99, between one new movie and a season pack's price.
  const priceCents = Math.min(PRICE_CENTS.packageCap, Math.max(PRICE_CENTS.newMovie, Math.round((each * 0.6) / 100) * 100 - 1));
  return { id: `show:${title.series.name}`, name: `${title.series.name}: Complete Collection`, titles, priceCents };
}

/**
 * A title's name as a list row shows it: an episode leads with its show and number.
 * @param {object} title A title.
 * @param {boolean} [inShow=false] True inside the show's own folder, where the show's name is left off.
 * @returns {string} The row text.
 */
export function rowName(title, inShow = false) {
  if (!title.series) return title.title;
  const { season, episode } = title.series;
  const number = season != null && episode != null ? `S${season}E${String(episode).padStart(2, '0')} ` : (episode != null ? `#${episode} ` : '');
  const name = title.title && title.title !== title.series.name ? title.title : '';
  return inShow ? `${number}${name}`.trim() || title.series.name : `${title.series.name}${number || name ? ': ' : ''}${number}${name}`.trim();
}

/**
 * Formats a price as the boxes printed it.
 * @param {number} cents The price in cents.
 * @returns {string} "$3.99", or "Free".
 */
export function formatPrice(cents) {
  return cents > 0 ? `$${(cents / 100).toFixed(2)}` : 'Free';
}

/**
 * Formats a running time, "98min" style.
 * @param {number} seconds The length in seconds.
 * @returns {string} The length in whole minutes.
 */
export function formatLength(seconds) {
  return `${Math.max(1, Math.round((Number(seconds) || 0) / 60))}min`;
}

/**
 * Where a rental stands at a moment.
 * @param {?object} rental `{ orderedAt, expiresAt }` from the profile, or null.
 * @param {number} nowMs The time to judge it at (real time: a rental is not part of the schedule).
 * @returns {object} `{ rented, expired, leftMs }`.
 */
export function rentalState(rental, nowMs) {
  if (!rental || !Number.isFinite(rental.expiresAt)) return { rented: false, expired: false, leftMs: 0 };
  const leftMs = rental.expiresAt - nowMs;
  return { rented: leftMs > 0, expired: leftMs <= 0, leftMs: Math.max(0, leftMs) };
}

/**
 * Says how long a rental has left, the way My Rentals listed it.
 * @param {number} leftMs Milliseconds left.
 * @returns {string} "23 hr 5 min left", "45 min left", or "Last Chance" under 15 minutes.
 */
export function formatLeft(leftMs) {
  const minutes = Math.floor(leftMs / 60000);
  if (minutes < 15) return 'Last Chance';
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} hr ${minutes % 60} min left` : `${minutes} min left`;
}

/**
 * The rentals a profile holds that have not expired, newest order first.
 * @param {object} rentals `profile.state.rentals`, keyed by item id.
 * @param {number} nowMs The time to judge expiry at.
 * @returns {Array<object>} `{ itemId, ...rental, leftMs }`.
 */
export function activeRentals(rentals, nowMs) {
  return Object.entries(rentals || {})
    .map(([itemId, rental]) => ({ itemId, ...rental, leftMs: rentalState(rental, nowMs).leftMs }))
    .filter((r) => r.leftMs > 0)
    .sort((a, b) => (b.orderedAt || 0) - (a.orderedAt || 0));
}

/**
 * How full the DVR is, for the "DVR Recordings 23% Full" line.
 * @param {Array<object>} tapes The tapes (`bytes`).
 * @param {number} quotaGb The profile's DVR quota in GB; 0 when it has none.
 * @returns {?number} A whole percentage, or null without a quota.
 */
export function percentFull(tapes, quotaGb) {
  if (!(quotaGb > 0)) return null;
  const bytes = (tapes || []).reduce((sum, tape) => sum + (Number(tape.bytes) || 0), 0);
  return Math.min(100, Math.round((bytes / (quotaGb * 1e9)) * 100));
}
