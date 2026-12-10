// The On Demand catalogue (renderer/js/ondemand/catalog.js, docs/design/17):
// library items become titles with shelves, prices and rental states.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'ondemand', 'catalog.js')).href);
const DAY = 86400000;
const NOW = 1_800_000_000_000;

const items = {
  m1: { id: 'm1', ref: '/m/Big Adventure (1985).mp4', title: 'Big Adventure', kind: 'movie', duration: 6960, addedAt: NOW - 90 * DAY, facets: { genre: ['sci-fi'] }, tmdb: { cast: ['A', 'B', 'C', 'D', 'E'] } },
  m2: { id: 'm2', ref: '/m/New Film (2024).mp4', kind: 'movie', duration: 5400, addedAt: NOW - 2 * DAY, facets: { genre: [] }, rating: 'R' },
  e1: { id: 'e1', ref: '/tv/Show/s01e02.mp4', title: 'Pilot Two', kind: 'episode', series: { name: 'The Show', season: 1, episode: 2 }, duration: 1320, addedAt: NOW - 40 * DAY },
  s1: { id: 's1', ref: '/tv/Cartoons/short.mp4', title: 'A Short', kind: 'short', duration: 400, addedAt: NOW - 40 * DAY, facets: { genre: ['Animation'] } },
  bad: { id: 'bad', ref: '/x.mp4', duration: 0 },
};
const opts = { nowMs: NOW, newReleaseDays: 30, showPrices: true };

test('titles take a year from the name, the shelf kind, a price and a NEW flag', async () => {
  const { buildCatalog, formatPrice } = await load();
  const catalog = buildCatalog(items, opts);
  assert.deepEqual(catalog.map((t) => t.id), ['m1', 'm2', 's1', 'e1'], 'A-Z without a leading article; an episode files under its show');
  const bttf = catalog.find((t) => t.id === 'm1');
  assert.equal(bttf.year, 1985);
  assert.equal(bttf.cast.length, 4);
  assert.equal(formatPrice(bttf.priceCents), '$3.99');
  const fresh = catalog.find((t) => t.id === 'm2');
  assert.equal(fresh.title, 'New Film', 'the year comes off a title read from the file name');
  assert.equal(fresh.isNew, true);
  assert.equal(formatPrice(fresh.priceCents), '$4.99');
  assert.equal(catalog.find((t) => t.id === 'e1').priceCents, 199);
  assert.equal(catalog.find((t) => t.id === 's1').free, true);
  assert.ok(buildCatalog(items, { ...opts, showPrices: false }).every((t) => t.free), 'prices off makes everything free');
});

test('a profile restriction hides titles the way it hides channels', async () => {
  const { buildCatalog, ratingAllowed } = await load();
  assert.equal(buildCatalog(items, { ...opts, restriction: 'kids' }).some((t) => t.id === 'm2'), false);
  assert.equal(buildCatalog(items, { ...opts, restriction: 'teen' }).some((t) => t.id === 'm2'), false);
  assert.equal(ratingAllowed('kids', ''), true, 'unrated passes, as for channels');
  assert.equal(ratingAllowed('kids', 'PG-13'), false);
});

test('shelves and folders', async () => {
  const { buildCatalog, shelfTitles, shelfGroups, rowName } = await load();
  const catalog = buildCatalog(items, opts);
  assert.deepEqual(shelfTitles(catalog, 'new').map((t) => t.id), ['m2']);
  assert.deepEqual(shelfTitles(catalog, 'movies').map((t) => t.id), ['m1', 'm2']);
  assert.deepEqual(shelfTitles(catalog, 'free').map((t) => t.id), ['s1']);
  assert.deepEqual(shelfTitles(catalog, 'kids').map((t) => t.id), ['s1']);
  assert.deepEqual(shelfGroups(catalog, 'tv').map((g) => g.name), ['The Show']);
  assert.deepEqual(shelfGroups(catalog, 'categories').map((g) => g.name), ['Animation', 'Movies', 'Sci-Fi']);
  const ep = catalog.find((t) => t.id === 'e1');
  assert.equal(rowName(ep), 'The Show: S1E02 Pilot Two');
  assert.equal(rowName(ep, true), 'S1E02 Pilot Two');
});

test('rentals: time left, expiry, and the list My Rentals shows', async () => {
  const { rentalState, formatLeft, activeRentals, percentFull } = await load();
  assert.deepEqual(rentalState({ expiresAt: NOW + 1000 }, NOW), { rented: true, expired: false, leftMs: 1000 });
  assert.equal(rentalState({ expiresAt: NOW - 1 }, NOW).expired, true);
  assert.equal(formatLeft(23 * 3600000 + 5 * 60000), '23 hr 5 min left');
  assert.equal(formatLeft(40 * 60000), '40 min left');
  assert.equal(formatLeft(10 * 60000), 'Last Chance');
  const list = activeRentals({ a: { orderedAt: 1, expiresAt: NOW + 10 }, b: { orderedAt: 2, expiresAt: NOW + 20 }, c: { orderedAt: 3, expiresAt: NOW - 5 } }, NOW);
  assert.deepEqual(list.map((r) => r.itemId), ['b', 'a']);
  assert.equal(percentFull([{ bytes: 2.5e9 }], 10), 25);
  assert.equal(percentFull([{ bytes: 1 }], 0), null);
});

test('movie categories: All Movies, genres and collection folders; show categories hold shows', async () => {
  const { buildCatalog, movieCategories, showCategories, collectionName } = await load();
  const lib = {
    ...items,
    s1: { ...items.s1, series: { name: 'Toons', season: null, episode: 1 } },
    m3: { id: 'm3', ref: '/m/Holiday Movies/Snow Day (2003).mp4', root: 'r1', title: 'Snow Day', kind: 'movie', duration: 5800, addedAt: 0, facets: { genre: ['sci-fi'] } },
    m4: { id: 'm4', ref: '/m/Holiday Movies/Winter Break (1990).mp4', root: 'r1', title: 'Winter Break', kind: 'movie', duration: 6000, addedAt: 0 },
    m5: { id: 'm5', ref: '/m/Deep Water/Deep Water (1975).mp4', root: 'r2', title: 'Deep Water', kind: 'movie', duration: 7400, addedAt: 0 },
  };
  const roots = [{ id: 'r1', ref: '/m/Holiday Movies' }, { id: 'r2', ref: '/m/Deep Water' }];
  const catalog = buildCatalog(lib, { ...opts, roots });
  assert.equal(collectionName('/m/Deep Water', 'Deep Water'), null, 'a movie\'s own folder is not a collection');
  const movies = movieCategories(catalog);
  assert.equal(movies[0].name, 'All Movies');
  assert.equal(movies[0].titles.length, 5);
  assert.deepEqual(movies.slice(1).map((f) => f.name), ['Holiday Movies', 'Sci-Fi']);
  const shows = showCategories(catalog);
  assert.deepEqual(shows.map((f) => f.name), ['All Shows', 'Animation', 'Cartoons & Shorts']);
  assert.equal(shows[0].shows[0].name, 'The Show');
});

test('premium channels group each channel\'s library titles; a show is a package', async () => {
  const { buildCatalog, networkShelves, packageFor, formatPrice } = await load();
  const lib = { ...items, e2: { id: 'e2', ref: '/tv/Show/s01e03.mp4', kind: 'episode', series: { name: 'The Show', season: 1, episode: 3 }, duration: 1320, addedAt: 0 } };
  const catalog = buildCatalog(lib, opts);
  const nets = networkShelves(catalog, [
    { number: 9, name: 'Movies', files: [{ item: 'm1' }, { path: '/m/New Film (2024).mp4' }, { item: 'm1' }] },
    { number: 4, name: 'Shows', files: [{ item: 'e1' }] },
    { number: 5, name: 'Empty', files: [{ path: '/nowhere.mp4' }] },
    { number: 6, name: 'Hidden', hidden: true, files: [{ item: 'm1' }] },
  ]);
  assert.deepEqual(nets.map((n) => [n.number, n.titles.map((t) => t.id)]), [[4, ['e1']], [9, ['m1', 'm2']]]);
  const ep = catalog.find((t) => t.id === 'e1');
  const pkg = packageFor(catalog, ep);
  assert.equal(pkg.titles.length, 2);
  assert.equal(formatPrice(pkg.priceCents), '$4.99', 'never below a new movie');
  assert.equal(packageFor(catalog, catalog.find((t) => t.id === 'm1')), null, 'a movie is in no package');
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`x${i}`, { id: `x${i}`, ref: `/tv/Big/${i}.mp4`, kind: 'episode', series: { name: 'Big', season: 1, episode: i + 1 }, duration: 1300, addedAt: 0 }]));
  const big = buildCatalog(many, opts);
  assert.equal(formatPrice(packageFor(big, big[0]).priceCents), '$29.99', 'a long show is capped at a season pack price');
});

test('a title carries its poster, and a shelf preview puts titles with posters first (Cloud skin)', async () => {
  const { buildCatalog, shelfPreview } = await load();
  const withArt = {
    ...items,
    m3: { id: 'm3', ref: '/m/Poster Film (1990).mp4', kind: 'movie', duration: 5000, addedAt: NOW - 90 * DAY, tmdb: { posterUrl: 'https://img/p.jpg' } },
    e2: { id: 'e2', ref: '/tv/Show/s01e03.mp4', title: 'Three', kind: 'episode', series: { name: 'The Show', season: 1, episode: 3 }, duration: 1320, addedAt: NOW - 40 * DAY, tvmaze: { imageUrl: 'https://img/show.jpg' } },
  };
  const catalog = buildCatalog(withArt, opts);
  assert.equal(catalog.find((t) => t.id === 'm3').posterUrl, 'https://img/p.jpg');
  assert.equal(catalog.find((t) => t.id === 'e2').posterUrl, 'https://img/show.jpg');
  assert.equal(catalog.find((t) => t.id === 'm1').posterUrl, null);
  assert.deepEqual(shelfPreview(catalog, 'movies').map((t) => t.id), ['m3', 'm1', 'm2']);
  assert.equal(shelfPreview(catalog, 'tv').length, 1, 'one title per show');
  assert.deepEqual(shelfPreview(catalog, 'rentals', { rented: [catalog[0]] }), [catalog[0]]);
  assert.equal(shelfPreview(catalog, 'az', { limit: 2 }).length, 2);
});
