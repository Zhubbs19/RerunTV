// The rest of the media importer (docs/design/20 C12, C12.1): genre, decade and kids' channels; multi-part
// episodes kept together; double episodes split; stories named from their title cards and paired in
// order; online details from a metadata plugin; Organise files with its undo log; title-card pictures
// per story in show memory; and the Windows OCR helper's edges.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fx = require('./helpers/schedule-fixtures.js');
const memory = require('../main/library/show-memory.js');
const ocr = require('../main/library/ocr.js');
const { createLibraryService } = require('../main/library/service');

let n = 0;
const item = (ref, duration, extra = {}) => ({ id: `i${++n}`, ref, duration, ...extra });
const ep = (show, s, e, extra = {}) => item(`D:/TV/${show}/Season ${s}/${show.replace(/ /g, '.')}.S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}.mkv`, 22 * 60 + 7, extra);

test('theme channels: kids, genre and decade mixes of several shows, unticked and never a name already in use', async () => {
  const imp = await fx.load('library/importer.js');
  const items = [
    ...Array.from({ length: 12 }, (_, i) => ep('Toon Town', 1, i + 1, { rating: 'TV-Y7', facets: { genre: ['comedy'], era: '1990s' } })),
    ...Array.from({ length: 12 }, (_, i) => ep('Bear Camp', 1, i + 1, { rating: 'TV-G', facets: { genre: ['comedy'], era: '1990s' } })),
    ...Array.from({ length: 30 }, (_, i) => ep('Solo Show', 1, i + 1, { facets: { genre: ['drama'] } })),
  ];
  const themes = imp.suggestThemeChannels(items, { channels: [{ number: 9, name: 'The 1990s' }] }, {});
  const keys = themes.map((t) => t.key);
  assert.ok(keys.includes('theme:kids:kids'), 'two kids-rated shows make a kids channel');
  assert.ok(keys.includes('theme:genre:comedy'));
  assert.ok(!keys.includes('theme:era:1990s'), 'a channel named "The 1990s" already exists');
  assert.ok(!keys.includes('theme:genre:drama'), 'one show alone is not a genre channel');
  assert.equal(themes.find((t) => t.key === 'theme:kids:kids').files.length, 24);
  assert.equal(themes[0].playOrder, 'shuffle');
  assert.deepEqual(imp.themeOf(items[0]).kids, true);
  assert.equal(imp.themeOf(item('D:/Temp/20481936512/Show/Show.S01E01.mkv', 1300)).era, null, 'digits in a folder aren’t a year');
});

test('an episode in parts is kept together: titled, and moved as one program by a shuffle', async () => {
  const imp = await fx.load('library/importer.js');
  const po = await fx.load('core/play-order.js');
  const files = Array.from({ length: 10 }, (_, i) => ({ path: `/tv/Show/e${i}.mkv`, duration: 1300, item: `x${i}`, title: `Episode ${i}` }));
  files[4].title = 'Pilot Part 1';
  delete files[7].title;
  files[7].path = '/tv/Show/Pilot - Part 2.mkv';
  const merged = imp.mergeParts(files, [{ type: 'parts', ids: ['x4', 'x7'] }]);
  assert.equal(merged.length, 10);
  const at = merged.findIndex((f) => f.item === 'x4');
  assert.equal(merged[at + 1].item, 'x7', 'part 2 follows part 1');
  assert.equal(merged[at].title, 'Pilot (part 1 of 2)');
  assert.equal(merged[at + 1].title, 'Pilot (part 2 of 2)', 'a part with no title of its own is named from its file');
  for (const seed of ['a', 'b', 'c', 'd', 'e']) {
    const order = po.orderFiles(merged, 'shuffle', seed);
    const i = order.findIndex((f) => f.item === 'x4');
    assert.equal(order[i + 1].item, 'x7', `seed ${seed}: the parts stay together`);
  }
  // Without parts, a shuffle is exactly what it always was.
  const plain = files.map((f) => ({ ...f }));
  assert.deepEqual(po.orderFiles(plain, 'shuffle', 'a').map((f) => f.item), po.orderFiles(files, 'shuffle', 'a').map((f) => f.item));
});

test('a double episode splits at a chapter near its middle, else a strong fade, else not at all', async () => {
  const imp = await fx.load('library/importer.js');
  assert.deepEqual(imp.doubleSplitAt({ chapters: [{ start: 0 }, { start: 1290 }, { start: 2400 }], marks: [] }, 2640), { atS: 1290, how: 'a chapter' });
  assert.deepEqual(imp.doubleSplitAt({ chapters: [], marks: [{ at: 600, strength: 1 }, { at: 1310, strength: 0.9 }] }, 2640), { atS: 1310, how: 'a fade to black' });
  assert.equal(imp.doubleSplitAt({ chapters: [], marks: [{ at: 1310, strength: 0.4 }] }, 2640), null, 'a weak mark is not trusted');
  const files = [{ path: '/tv/a.mkv', duration: 2640, title: 'Show S01E01-E02' }, { path: '/tv/b.mkv', duration: 1320, title: 'Show S01E03' }];
  const out = imp.splitDoubles(files, new Map([['/tv/a.mkv', { atS: 1290, episodes: [1, 2] }]]));
  assert.equal(out.length, 3);
  assert.deepEqual([out[0].inS, out[0].outS, out[1].inS, out[1].outS], [0, 1290, 1290, 2640]);
  assert.deepEqual([out[0].episodeNumber, out[1].episodeNumber], [1, 2]);
  assert.match(out[1].title, /episode 2/);
});

test('stories named from their cards, and paired in order by their own numbers', async () => {
  const imp = await fx.load('library/importer.js');
  const list = [{ season: 1, number: 1, name: 'Sky Pirates / The Lost Lighthouse' }, { season: 1, number: 2, name: 'Mole Day' }, { season: 1, number: 5, name: 'Rainy Picnic' }];
  assert.deepEqual(imp.matchEpisodeTitle('THE LOST LIGHTHOUSE', list), { season: 1, number: 1, title: 'The Lost Lighthouse', likeness: 1 });
  assert.equal(imp.matchEpisodeTitle('Something Else Entirely', list), null);
  assert.equal(imp.cardTitleText([['Toon Town', 'Written by A. Person'], ['TOON TOWN', 'The Lost', 'Lighthouse', '© 1993']], 'Toon Town'), 'The Lost Lighthouse');
  assert.equal(imp.cardTitleText([['1 2 3 !!'], []], null), null);
  const files = [{ path: '/t/a.mkv', duration: 1320, title: 'A' }, { path: '/t/b.mkv', duration: 1320, title: 'B' }];
  const splits = new Map([
    ['/t/a.mkv', { atS: 660, stories: [{ title: 'One', season: 1, number: 1 }, { title: 'Five', season: 1, number: 5 }] }],
    ['/t/b.mkv', { atS: 660, stories: [{ title: 'Two', season: 1, number: 2 }, {}] }],
  ]);
  const parts = imp.splitStories(files, splits);
  assert.deepEqual(parts.map((p) => p.title), ['One', 'Five', 'Two', 'B (2 of 2)']);
  assert.deepEqual(imp.storiesInOrder(parts).map((p) => p.title), ['One', 'Two', 'Five', 'B (2 of 2)']);
  // A plain number still works (the folder watch passes one).
  assert.equal(imp.splitStories(files, new Map([['/t/a.mkv', 660]]))[0].title, 'A (1 of 2)');
});

test('online details fill only what is empty, with genres as the box’s own words', async () => {
  const imp = await fx.load('library/importer.js');
  const a = ep('Harbor Days', 1, 2);
  const b = { ...ep('Harbor Days', 1, 3), title: 'My Own Title', description: 'mine' };
  const movie = item('D:/Movies/Lost River (1994).mkv', 6000, { kind: 'movie' });
  const found = {
    series: { 'Harbor Days': { source: 'TVmaze', genres: ['Comedy', 'Science-Fiction', 'Unknown'], episodes: [{ season: 1, number: 2, name: 'The Dock', summary: '<p>Boats.</p>' }, { season: 1, number: 3, name: 'Fog', summary: 'Grey.' }] } },
    movies: { [movie.id]: { source: 'TMDB', overview: 'A river.', year: 1994, genres: ['Drama'] } },
  };
  const ups = imp.onlineDetailUpdates([a, b, movie], found);
  const of = (id) => ups.find((u) => u.id === id);
  assert.equal(of(a.id).fields.title, 'The Dock');
  assert.equal(of(a.id).fields.description, 'Boats.');
  assert.deepEqual(of(a.id).fields.facets.genre, ['comedy', 'sci-fi']);
  assert.equal(of(a.id).fields.provenance.title, 'online:TVmaze');
  assert.equal(of(b.id).fields.title, undefined, 'a title you set stays');
  assert.equal(of(b.id).fields.description, undefined);
  assert.equal(of(movie.id).fields.description, 'A river.');
  assert.equal(of(movie.id).fields.facets.era, '1990s');
  assert.equal(imp.boxGenreOf('Children'), 'kids');
});

test('Organise files: Show/Season names, never a file a channel uses, and config paths follow a move', async () => {
  const imp = await fx.load('library/importer.js');
  const e1 = { ...ep('Harbor Days', 1, 2), ref: 'D:/Import/harbor.days.s01e02.mkv', title: 'The Dock', series: { name: 'Harbor Days', season: 1, episode: 2 } };
  const e2 = { ...ep('Harbor Days', 1, 3), ref: 'D:/Import/harbor.days.s01e03.mkv', series: { name: 'Harbor Days', season: 1, episode: 3 } };
  const film = item('D:/Import/lost.river.1994.mkv', 6000, { kind: 'movie', title: 'Lost River' });
  const double = { ...ep('Harbor Days', 1, 5), ref: 'D:/Import/Harbor.Days.S01E05-E06.mkv', series: { name: 'Harbor Days', season: 1, episode: 5 } };
  assert.equal(imp.planRenames([{ ...double, title: 'E06' }], 'D:/Import', { channels: [] })[0].to, 'D:/Import/Harbor Days/Season 01/Harbor Days - S01E05-E06.mkv', 'a double episode keeps both numbers');
  const config = { channels: [{ number: 4, files: [{ path: 'D:/Import/harbor.days.s01e03.mkv' }] }], interstitials: { pool: [] } };
  const moves = imp.planRenames([e1, e2, film], 'D:/Import', config);
  assert.deepEqual(moves.map((m) => m.to), [
    'D:/Import/Harbor Days/Season 01/Harbor Days - S01E02 - The Dock.mkv',
    'D:/Import/Lost River (1994).mkv',
  ]);
  const cmds = imp.remapPathCommands(config, new Map([['d:/import/harbor.days.s01e03.mkv', 'D:/Import/x.mkv']]));
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].fields.files[0].path, 'D:/Import/x.mkv');
});

test('the host renames files with their sidecars, logs the batch, and puts it all back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reruntv-rename-'));
  const media = path.join(dir, 'media');
  fs.mkdirSync(media);
  const from = path.join(media, 'harbor.days.s01e02.mkv');
  fs.writeFileSync(from, 'video');
  fs.writeFileSync(path.join(media, 'harbor.days.s01e02.nfo'), '<episodedetails/>');
  fs.writeFileSync(path.join(media, 'harbor.days.s01e02.en.srt'), '1');
  const svc = createLibraryService({ dir, videoExtensions: new Set(['.mkv']) });
  const it = svc.store.addItem({ ref: from, root: null, fingerprint: 'f', duration: 1300, provenance: {} });
  const to = path.join(media, 'Harbor Days', 'Season 01', 'Harbor Days - S01E02.mkv');
  const blocked = path.join(media, 'taken.mkv');
  fs.writeFileSync(blocked, 'x');
  const result = svc.api.renameFiles({ moves: [{ id: it.id, from, to }, { id: it.id, from: '/nope.mkv', to: blocked }] });
  assert.equal(result.done.length, 1);
  assert.equal(result.failed.length, 1);
  assert.ok(fs.existsSync(to) && !fs.existsSync(from));
  assert.ok(fs.existsSync(path.join(media, 'Harbor Days', 'Season 01', 'Harbor Days - S01E02.nfo')), 'the .nfo went with it');
  assert.ok(fs.existsSync(path.join(media, 'Harbor Days', 'Season 01', 'Harbor Days - S01E02.en.srt')), 'so did the subtitles');
  assert.equal(svc.store.getItem(it.id).ref, to, 'the catalogue follows');
  assert.equal(svc.api.listRenames()[0].count, 1);
  const undone = svc.api.undoRenames({ batchId: result.batchId });
  assert.equal(undone.done.length, 1);
  assert.ok(fs.existsSync(from) && fs.existsSync(path.join(media, 'harbor.days.s01e02.nfo')));
  assert.equal(svc.store.getItem(it.id).ref, from);
  assert.equal(svc.api.listRenames()[0].undone, true);
  // rerun.db stays open for the process; the media is what this test made.
  fs.rmSync(media, { recursive: true, force: true });
});

test('a known story’s title card names a copy whose sound says nothing, only when it clearly wins', () => {
  const card = (seed) => Array.from({ length: 8 }, (_, i) => ((seed * 2654435761 + i * 40503) >>> 0).toString(16).padStart(8, '0').repeat(2).slice(0, 16));
  const profile = {
    marks: { introStartS: 0, introLengthS: 30 },
    episodes: [
      { season: 1, episode: 1, title: 'First', cards: [card(1), card(11)], stories: [{ title: 'Story A' }, { title: 'Story B' }] },
      { season: 1, episode: 2, title: 'Second', cards: [card(2), card(12)] },
    ],
  };
  const hit = memory.matchCard(profile, [...card(5), ...card(1)], 0);
  assert.deepEqual([hit.season, hit.episode, hit.title], [1, 1, 'Story A']);
  assert.equal(memory.matchCard(profile, [...card(1), ...card(2)], 0), null, 'two cards equally present name nothing');
  assert.equal(memory.matchCard(profile, card(99), 0), null);
  assert.deepEqual(memory.cardWindows({ intro: { endS: 31 }, story2: { atS: 660, endS: 664 } }).map((w) => [w.story, w.startS]), [[0, 31], [1, 664]]);
  // A profile learned again keeps the cards, and FORGET sound and picture drops them.
  const grown = memory.withCards({ episodes: [{ file: 'a.mkv' }] }, new Map([['a.mkv', [card(1)]]]));
  assert.equal(grown.episodes[0].cards[0].length, 8);
  assert.equal(memory.forgetPart({ ...profile, sound: {} }, 'sound').episodes[0].cards, undefined);
});

test('Windows OCR: lines out, and unavailable when there is no OCR language', async () => {
  if (!ocr.windowsOcrAvailable()) return;
  const lines = await ocr.windowsOcr('x.png', { runner: async () => ({ code: 0, stdout: 'The Lost Lighthouse\r\nWritten by A. Person\r\n' }) });
  assert.deepEqual(lines, ['The Lost Lighthouse', 'Written by A. Person']);
  assert.equal(await ocr.windowsOcr('x.png', { runner: async () => ({ code: 0, stdout: '#NOENGINE\r\n' }) }), null);
  assert.equal(await ocr.windowsOcr('x.png', { runner: async () => ({ code: null, stdout: '' }) }), null);
  assert.equal(ocr.windowsOcrAvailable('linux'), false);
});

test('metadata plugins register as details sources and text readers (ctx v13)', async () => {
  const reg = await fx.load('library/details-sources.js');
  reg.clearSources();
  const off = reg.registerDetailsSource({ id: 'tv', label: 'TV', findSeries: async () => [] });
  reg.registerTextReader({ id: 'ocr', label: 'OCR', read: async () => ['x'] });
  assert.deepEqual(reg.detailsSources().map((s) => s.label), ['TV']);
  assert.equal(reg.textReaderList().length, 1);
  off();
  assert.equal(reg.detailsSources().length, 0);
  assert.throws(() => reg.registerTextReader({ id: 'bad' }));
});
