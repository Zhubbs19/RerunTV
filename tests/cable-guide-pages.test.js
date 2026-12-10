// Pages that use the screen (docs/design/22 §11): Search's suggestions before anything is typed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/schedule-fixtures');

test('most-watched shows count an episode for its series and fall back to the logged title', async () => {
  const { mostWatchedShows } = await load('cable-guide/model.js');
  const channels = [
    { number: 6, files: [
      { path: '/d/s02e01.mp4', series: { name: 'Desk Jockeys', season: 2, episode: 1 } },
      { path: '/d/s02e02.mp4', series: { name: 'Desk Jockeys', season: 2, episode: 2 } },
    ] },
    { number: 9, blocks: [{ files: [{ path: '/m/big-fight.mp4' }] }] },
  ];
  const rows = [
    { path: '/d/s02e01.mp4', title: 'Award Night' },
    { path: '/d/s02e02.mp4', title: 'Second Day' },
    { path: '/m/big-fight.mp4', title: 'Big Fight' },
    { path: '/gone.mp4', title: 'Old Show' },
    { path: '/gone.mp4', title: 'Old Show' },
    { path: '/x.mp4', title: '' },
  ];
  assert.deepEqual(mostWatchedShows(rows, channels), ['Desk Jockeys', 'Old Show', 'Big Fight'], 'a tie goes alphabetically');
  assert.deepEqual(mostWatchedShows(rows, channels, 1), ['Desk Jockeys']);
  assert.deepEqual(mostWatchedShows([], channels), []);
});
