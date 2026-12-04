// The media importer's pure decisions (docs/design/20 C12, library/importer.js): what imported files
// are, the clean-up findings, ad pool entries with guessed categories, channel suggestions and the one
// undo step that applies them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

let n = 0;
const item = (ref, duration, extra = {}) => ({ id: `i${++n}`, ref, duration, ...extra });
const ep = (show, s, e, mins = 22, suffix = '') => item(`D:/TV/${show}/Season ${s}/${show.replace(/ /g, '.')}.S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}${suffix}.mkv`, mins * 60 + 7);

test('what each imported file is: episodes, movies, ads, bumpers, station IDs and promos', async () => {
  const imp = await fx.load('library/importer.js');
  assert.equal(imp.importKind(ep('Harbor Days', 1, 3)).kind, 'episode');
  assert.equal(imp.importKind(item('D:/Movies/Lost River (1994)/Lost River (1994).mkv', 6200)).kind, 'movie');
  assert.equal(imp.importKind(item('D:/Commercials/1987 Fizz Cola.mp4', 30)).kind, 'commercial');
  assert.equal(imp.importKind(item('D:/Bumpers/Saturday Bump In.mp4', 6)).kind, 'bumper');
  assert.equal(imp.importKind(item('D:/Station IDs/Night ID.mp4', 10)).kind, 'stationId');
  assert.equal(imp.importKind(item('D:/Promos/Next Week.mp4', 25)).kind, 'promo');
  assert.equal(imp.importKind({ ...ep('Harbor Days', 1, 4), kind: 'movie', provenance: { kind: 'user' } }).kind, 'movie', 'a kind you set stays');
});

test('clean-up finds duplicates, parts, double episodes, gaps, extras and the odd one out', async () => {
  const imp = await fx.load('library/importer.js');
  const items = [
    ...[1, 2, 3, 5, 6, 8].map((e) => ep('Harbor Days', 1, e)),
    { ...ep('Harbor Days', 1, 3), ref: 'D:/TV/Harbor Days/copy/Harbor.Days.S01E03.mkv', size: 900 },
    ep('Harbor Days', 1, 9, 22, '-E10'),
    item('D:/TV/Harbor Days/Season 1/Harbor Days blooper reel.mkv', 300),
    item('D:/TV/Harbor Days/Season 1/random clip.mkv', 1327),
    ep('Harbor Days', 1, 11, 4),
    item('D:/TV/Night Shift/Night Shift - Pilot Part 1.mkv', 1500),
    item('D:/TV/Night Shift/Night Shift - Pilot Part 2.mkv', 1500),
  ];
  const found = imp.findCleanup(items);
  const of = (type) => found.filter((f) => f.type === type);
  assert.equal(of('duplicate').length, 1);
  assert.equal(of('duplicate')[0].ids.length, 2);
  assert.equal(of('duplicate')[0].keep, items[6].id, 'the bigger copy is kept');
  assert.deepEqual(of('double')[0].episodes, [9, 10]);
  assert.deepEqual(of('missing')[0].episodes, [4, 7], 'a double episode fills its second number');
  assert.equal(of('extra').length, 1);
  assert.equal(of('parts')[0].ids.length, 2);
  const odd = of('odd').map((f) => f.ids[0]);
  assert.ok(odd.includes(items[9].id), 'the one name without an episode code');
  assert.ok(odd.includes(items[10].id), 'a 4-minute "episode" among 22-minute ones');
});

test('ads go into the pool with their type, a guessed category and decade, once', async () => {
  const imp = await fx.load('library/importer.js');
  let id = 0;
  const items = [
    item('D:/Commercials/80s/1987 Fizz Cola.mp4', 30),
    item('D:/Commercials/Toy Truck Deluxe.mp4', 15),
    item('D:/Bumpers/Weekend Bump Out.mp4', 5),
    item('D:/Bumpers/Weekend Bump In.mp4', 5),
    item('D:/Station IDs/Night ID.mp4', 10),
    item('D:/Promos/Next Week.mp4', 25),
    ep('Harbor Days', 1, 1),
    item('D:/Commercials/Old Spot.mp4', 30),
  ];
  const pool = [{ file: { path: 'D:/Commercials/Old Spot.mp4' } }];
  const entries = imp.adEntriesFromImport(items, pool, () => `pool-${++id}`);
  assert.deepEqual(entries.map((e) => e.type), ['commercial', 'commercial', 'adBreakOut', 'adBreakIn', 'channelId', 'promo']);
  assert.equal(entries[0].category, 'food');
  assert.equal(entries[0].era, '1980s');
  assert.equal(entries[1].category, 'auto', 'a truck');
  assert.equal(entries[0].file.duration, 30);
});

test('channel suggestions: a series with enough episodes, movies, music videos; an existing series gets its new files', async () => {
  const imp = await fx.load('library/importer.js');
  const harbor = Array.from({ length: 14 }, (_, i) => ep('Harbor Days', 1 + Math.floor(i / 7), (i % 7) + 1));
  const small = Array.from({ length: 4 }, (_, i) => ep('Short Run', 1, i + 1));
  const movies = [1, 2, 3].map((i) => item(`D:/Movies/Feature ${i} (199${i})/Feature ${i} (199${i}).mkv`, 6000 + i));
  const night = [1, 2].map((e) => ep('Night Shift', 2, e));
  const config = { channels: [{ number: 12, name: 'Nights', files: [{ path: 'D:/TV/Night Shift/Season 2/old.mkv', duration: 1300 }] }] };
  const got = imp.suggestChannels([...harbor, ...small, ...movies, ...night], config, { minEpisodes: 13 });
  assert.deepEqual(got.map((s) => [s.key, s.files.length]), [['series:Harbor Days', 14], ['add:12:Night Shift', 2], ['movies', 3]]);
  assert.match(got[0].files[0].path, /S01E01/, 'episodes in order');
  assert.match(got[0].files[13].path, /S02E07/);
  assert.deepEqual(imp.suggestChannels(harbor, config, { minEpisodes: 20 }), [], 'not enough episodes');
  const elsewhere = [item('D:/Tapes/tape 7.mkv', 1300, { series: { name: 'Harbor Days', season: 2, episode: 9 } })];
  const withHarbor = { channels: [{ number: 30, files: [{ path: 'D:/TV/Harbor Days/Season 1/x.mkv', duration: 1300, series: { name: 'Harbor Days' } }] }] };
  assert.deepEqual(imp.suggestChannels(elsewhere, withHarbor, { minEpisodes: 13 }).map((sug) => [sug.addTo, sug.files.length]), [[30, 1]], 'found by series name in another folder');
  const skip = new Set(harbor.slice(0, 2).map((x) => x.id));
  assert.equal(imp.suggestChannels(harbor, config, { minEpisodes: 12, skip })[0].files.length, 12, 'skipped files stay out');
});

test('applying an import is one undo step, and re-applying changes nothing', async () => {
  globalThis.window.api = { ...(globalThis.window.api || {}), saveConfig: async () => ({ ok: true, revision: 0 }), applyConfigCommands: async (batch) => ({ ok: true, revision: 0, commands: batch }) };
  globalThis.document = globalThis.document || { getElementById: () => null };
  const m = await fx.modules();
  const imp = await fx.load('library/importer.js');
  const cfg = fx.use(m, fx.config({ channels: [fx.channel(12)] }));
  m.state.resetUndoBaseline();
  const before = JSON.stringify(cfg);
  const harbor = Array.from({ length: 13 }, (_, i) => ep('Harbor Days', 1, i + 1));
  const suggestions = imp.suggestChannels(harbor, cfg, { minEpisodes: 13 });
  let next = 40;
  const ads = imp.adEntriesFromImport([item('D:/Commercials/Fizz.mp4', 30)], [], () => 'pool-x');
  const commands = imp.importCommands({ channels: suggestions, ads }, { makeChannel: () => ({ number: next++, files: [] }), config: cfg, atMs: fx.D0 });
  assert.deepEqual(commands.map((c) => c.type), ['channel.insert', 'item.insert']);
  m.state.dispatch(commands, { label: 'Import' });
  assert.equal(cfg.channels.find((c) => c.number === 40).files.length, 13);
  assert.equal(cfg.channels.find((c) => c.number === 40).name, 'Harbor Days');
  m.state.performUndo();
  assert.equal(JSON.stringify(m.state.S.config), before, 'one undo takes it all back');
  // Importing the same folder again: its series now has a channel, so nothing new is suggested.
  m.state.performRedo();
  const again = imp.suggestChannels(harbor, m.state.S.config, { minEpisodes: 13 });
  assert.deepEqual(again, [], 'nothing new');
  assert.deepEqual(imp.adEntriesFromImport([item('D:/Commercials/Fizz.mp4', 30)], m.state.S.config.interstitials.pool, () => 'y'), []);
});

// ---------- Watched folders, known additions, NEW for the first airing ----------

test('an episode added to a running channel reads NEW on its first airing after, then REPEAT', async () => {
  const m = await fx.modules();
  const addedAt = fx.D0 + 10 * fx.HOUR;
  const total = 3 * 1300;
  const pos = (atMs) => ({ loopCount: 5, offset: 100, total, file: { path: 'new.mkv', addedAt } });
  // This airing started after it was added, the previous one (a loop earlier) before.
  const first = addedAt + 1000 * 1000;
  assert.equal(m.schedule.episodeStatusAt(pos(first), first, null), 'NEW EPISODE');
  assert.equal(m.schedule.episodeStatusAt(pos(first + total * 1000), first + total * 1000, null), 'REPEAT', 'the next loop is a repeat');
  assert.equal(m.schedule.episodeStatusAt({ ...pos(first), file: { path: 'old.mkv' } }, first, null), 'REPEAT', 'unmarked files behave as before');
});

test('adding episodes to an existing channel keeps what is on air, and marks them NEW', async () => {
  const m = await fx.modules();
  const imp = await fx.load('library/importer.js');
  const ch = fx.channel(12, { name: 'Harbor Days' });
  fx.use(m, fx.config({ channels: [ch] }));
  const atMs = fx.D0 + 5 * fx.HOUR + 17 * fx.MIN;
  const before = m.schedule.computeSourcePosition(m.schedule.resolveActiveSource(ch, atMs), atMs);
  const fresh = [ep('Harbor Days', 3, 1), ep('Harbor Days', 3, 2)].map((x) => ({ path: x.ref, duration: x.duration }));
  const commands = imp.importCommands({ channels: [{ addTo: 12, files: fresh, name: 'Harbor Days' }] }, { makeChannel: () => null, config: m.state.S.config, atMs, addedAt: atMs });
  assert.equal(commands.length, 1);
  const { fields } = commands[0];
  assert.equal(fields.files.length, ch.files.length + 2);
  assert.equal(fields.files[fields.files.length - 1].addedAt, atMs);
  const grown = { ...ch, ...fields };
  const after = m.schedule.computeSourcePosition(m.schedule.resolveActiveSource(grown, atMs), atMs);
  assert.equal(after.file.path, before.file.path, 'the same program is on');
  assert.ok(Math.abs(after.offset - before.offset) < 0.01, 'at the same place');
});

test('known additions: a confident recognition or a name joins its show’s channel; a folder guess doesn’t', async () => {
  const imp = await fx.load('library/importer.js');
  const config = { channels: [{ number: 30, name: 'Harbor Days', files: [{ path: 'D:/TV/Harbor Days/x.mkv', duration: 1300 }] }] };
  const items = imp.applyRecognitions([
    item('D:/Tapes/tape 1.mkv', 1300),
    item('D:/Tapes/tape 2.mkv', 1300),
    item('D:/Tapes/tape 3.mkv', 1300),
  ], {
    'D:/Tapes/tape 1.mkv': { name: 'Harbor Days', how: 'episode', confidence: 0.95, season: 1, episode: 2, title: 'Two' },
    'D:/Tapes/tape 2.mkv': { name: 'Harbor Days', how: 'folder', confidence: 0.6 },
  });
  assert.equal(items.recognized, 2);
  const adds = imp.knownAdditions(items.items, config);
  assert.deepEqual(adds.map((a) => [a.addTo, a.files.map((f) => f.path)]), [[30, ['D:/Tapes/tape 1.mkv']]]);
  // An .nfo's own details stay on top of what the sound says.
  const nfo = imp.applyRecognitions([{ ...item('D:/Tapes/tape 9.mkv', 1300), local: { fields: { title: 'From the NFO' }, sources: { title: 'tape 9.nfo' } } }],
    { 'D:/Tapes/tape 9.mkv': { name: 'Harbor Days', how: 'episode', confidence: 0.95, season: 1, episode: 4, title: 'Four' } }).items[0];
  assert.equal(nfo.local.fields.title, 'From the NFO');
  assert.equal(nfo.local.fields.episode, 4);
});

test('a watched folder check adds known episodes to their channel when allowed, and leaves the rest for IMPORT', async () => {
  globalThis.window.api = { ...(globalThis.window.api || {}), saveConfig: async () => ({ ok: true, revision: 0 }), applyConfigCommands: async (batch) => ({ ok: true, revision: 0, commands: batch }) };
  globalThis.document = globalThis.document || { getElementById: () => null };
  const m = await fx.modules();
  const watch = await fx.load('library/import-watch.js');
  const ch = fx.channel(12, { name: 'Harbor Days' });
  fx.use(m, fx.config({ channels: [ch] }));
  m.state.resetUndoBaseline();
  const items = {
    a: { id: 'a', ref: 'D:/Tapes/tape 1.mkv', duration: 1300 },
    b: { id: 'b', ref: 'D:/Tapes/tape 2.mkv', duration: 1300 },
  };
  const calls = [];
  globalThis.window.api.libraryCall = async (method, payload) => {
    calls.push(method);
    const answers = {
      status: { roots: [{ id: 'r1', ref: 'D:/Tapes', kind: 'local', watch: true, label: 'Tapes' }, { id: 'r2', ref: 'D:/Other', kind: 'local' }] },
      scanRoot: { addedItems: ['a', 'b'], needsDuration: [] },
      getIndex: { items },
      recognizeFiles: { results: { 'D:/Tapes/tape 1.mkv': { name: 'Harbor Days', how: 'episode', confidence: 0.95, season: 1, episode: 2 } } },
    };
    void payload;
    return { ok: true, result: answers[method] };
  };
  const filesBefore = ch.files.length;
  m.state.S.config.import = { autoAddKnown: false };
  let r = await watch.checkWatchedFolders();
  assert.deepEqual([r.scanned, r.added, r.waiting], [1, 0, 2], 'off: everything waits; only the watched folder is scanned');
  assert.equal(ch.files.length, filesBefore);
  m.state.S.config.import = { autoAddKnown: true };
  r = await watch.checkWatchedFolders();
  assert.deepEqual([r.added, r.waiting], [1, 1]);
  assert.equal(ch.files.length, filesBefore + 1);
  assert.ok(ch.files[ch.files.length - 1].addedAt > 0, 'marked NEW');
  assert.match(watch.watchStatus().lines.join(' '), /1 new episode of Harbor Days added to CH 12/);
});
