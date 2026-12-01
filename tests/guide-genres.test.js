// Guide genre colours (renderer/js/guide/genres.js): the cable-guide skins
// colour cells by category the way their boxes did, so colours start on there
// and a file with no genre gets one guessed from what it does carry.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'guide', 'genres.js')).href);

test('a file with no genre gets a category from TMDB, TVmaze, tags or the channel', async () => {
  const { guideCategoryForFile } = await load();
  assert.equal(guideCategoryForFile({ tmdb: { mediaType: 'movie' } }), 'movie');
  assert.equal(guideCategoryForFile({ tags: ['family_movie'] }), 'movie');
  assert.equal(guideCategoryForFile({ tvmaze: { network: 'Kids First' } }), 'kids');
  assert.equal(guideCategoryForFile({ tmdb: { mediaType: 'tv' } }, { name: 'Tri-State Sports Channel' }), 'sports');
  assert.equal(guideCategoryForFile({}, { name: 'Local News 4' }), 'news');
  assert.equal(guideCategoryForFile({}, { name: 'Cartoon Classics' }), 'kids');
  assert.equal(guideCategoryForFile({}, { name: 'Classic Movie Channel' }), 'movie');
  // A sitcom on a general channel stays uncoloured, as on the real guide.
  assert.equal(guideCategoryForFile({ tvmaze: { network: 'Channel Four' } }, { name: 'Sitcom Channel' }), null);
  // "Newsies" is not news.
  assert.equal(guideCategoryForFile({}, { name: 'Newsies Network' }), null);
});

test('colours start on where the caller says so, and a saved switch wins', async () => {
  const { guideGenreStyleForFile } = await load();
  const file = { tmdb: { mediaType: 'movie' } };
  assert.equal(guideGenreStyleForFile(file, {}, 'legacy'), null);
  assert.equal(guideGenreStyleForFile(file, {}, 'cg', { defaultEnabled: true, guess: true }).key, 'movie');
  const off = { display: { guideGenreStyles: { cg: { enabled: false, colors: {} } } } };
  assert.equal(guideGenreStyleForFile(file, off, 'cg', { defaultEnabled: true, guess: true }), null);
  // A real genre wins over the guess.
  assert.equal(guideGenreStyleForFile({ ...file, facets: { genre: ['Sports'] } }, {}, 'cg', { defaultEnabled: true, guess: true }).key, 'sports');
});
