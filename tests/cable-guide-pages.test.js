// Pages that use the screen (docs/design/22 §11): Search's suggestions before anything is typed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/schedule-fixtures');

test('most-watched shows count an episode for its series and fall back to the logged title', async () => {
  const { mostWatchedShows } = await load('cable-guide/model.js');
  const channels = [
    { number: 6, files: [
      { path: '/o/s02e01.mp4', series: { name: 'The Office', season: 2, episode: 1 } },
      { path: '/o/s02e02.mp4', series: { name: 'The Office', season: 2, episode: 2 } },
    ] },
    { number: 9, blocks: [{ files: [{ path: '/m/rocky.mp4' }] }] },
  ];
  const rows = [
    { path: '/o/s02e01.mp4', title: 'The Dundies' },
    { path: '/o/s02e02.mp4', title: 'Sexual Harassment' },
    { path: '/m/rocky.mp4', title: 'Rocky' },
    { path: '/gone.mp4', title: 'Old Show' },
    { path: '/gone.mp4', title: 'Old Show' },
    { path: '/x.mp4', title: '' },
  ];
  assert.deepEqual(mostWatchedShows(rows, channels), ['Old Show', 'The Office', 'Rocky']);
  assert.deepEqual(mostWatchedShows(rows, channels, 1), ['Old Show']);
  assert.deepEqual(mostWatchedShows([], channels), []);
});
