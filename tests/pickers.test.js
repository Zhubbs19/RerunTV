// main/ui/pickers.js and main/ui/browse.js — the RerunTV file picker's main
// half (docs/design/15 §5): which picker opens, the window round trip, the
// guard that keeps every native dialog behind pickers.js, and the disk listing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const { choosePicker, toRequest, createPickers, ACK_TIMEOUT_MS } = require('../main/ui/pickers');
const { setMainWindow } = require('../main/config/window-ref');
const { createBrowseService, extensionSet, isHiddenName, crumbsOf } = require('../main/ui/browse');

test('the File & folder picker setting picks the picker', () => {
  assert.equal(choosePicker('auto', true), 'rerun');
  assert.equal(choosePicker('auto', false), 'windows');
  assert.equal(choosePicker('rerun', false), 'rerun');
  assert.equal(choosePicker('rerun', true), 'rerun');
  assert.equal(choosePicker('windows', true), 'windows');
  assert.equal(choosePicker(undefined, true), 'rerun');
  assert.equal(choosePicker('nonsense', false), 'windows');
});

test('Electron dialog options become a picker request', () => {
  const folder = toRequest('open', { properties: ['openDirectory'], title: 'Pick' });
  assert.equal(folder.folder, true);
  assert.equal(folder.multiple, false);
  assert.equal(folder.title, 'Pick');
  const files = toRequest('open', { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Videos', extensions: ['MP4', 'mkv'] }] });
  assert.deepEqual(files.extensions, ['mp4', 'mkv']);
  assert.equal(files.multiple, true);
  assert.equal(files.folder, false);
  const bare = toRequest('save', { defaultPath: 'backup.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
  assert.equal(bare.defaultName, 'backup.json');
  assert.equal(bare.defaultPath, '', 'a bare file name is not a folder to start in');
  const full = toRequest('save', { defaultPath: path.join(os.tmpdir(), 'x.json') });
  assert.equal(full.defaultName, 'x.json');
  assert.equal(full.defaultPath, path.join(os.tmpdir(), 'x.json'));
});

/**
 * A stand-in main window that records what it was sent.
 * @returns {object} The fake window, with `sent`.
 */
function fakeWindow() {
  const win = { sent: [], isDestroyed: () => false, webContents: { send: (channel, payload) => win.sent.push({ channel, payload }) } };
  return win;
}

test('"windows" and no window both use the native dialog', async () => {
  setMainWindow(null);
  const calls = [];
  const native = { open: async (o) => { calls.push(['open', o]); return { canceled: true, filePaths: [] }; }, save: async (o) => { calls.push(['save', o]); return { canceled: true }; } };
  const off = createPickers({ getConfig: () => ({ controls: { filePicker: 'windows' } }), native });
  off.setRemoteContext(true);
  await off.showOpenDialog({ properties: ['openDirectory'] });
  const on = createPickers({ getConfig: () => ({ controls: { filePicker: 'rerun' } }), native });
  await on.showSaveDialog({ defaultPath: 'a.json' });
  assert.deepEqual(calls.map((c) => c[0]), ['open', 'save']);
});

test('the RerunTV picker round trip answers like Electron, and remembers the pick', async () => {
  const win = fakeWindow();
  setMainWindow(win);
  const remembered = [];
  const browse = { remember: (p, o) => remembered.push([p, o]), lastFolder: () => 'D:\\Shows' };
  const native = { open: async () => assert.fail('native should not open'), save: async () => assert.fail('native should not open') };
  const pickers = createPickers({ getConfig: () => ({ controls: {} }), getBrowse: () => browse, native });
  pickers.setRemoteContext(true); // auto + a remote → the RerunTV picker

  const open = pickers.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'Videos', extensions: ['mp4'] }] });
  await new Promise((r) => setImmediate(r));
  const req = win.sent[0];
  assert.equal(req.channel, 'picker:open');
  assert.equal(req.payload.multiple, true);
  assert.equal(req.payload.lastFolder, 'D:\\Shows');
  pickers.handleAck(req.payload.id);
  pickers.handleResult(req.payload.id, { paths: ['D:\\Shows\\a.mp4', 'D:\\Shows\\b.mp4'] });
  assert.deepEqual(await open, { canceled: false, filePaths: ['D:\\Shows\\a.mp4', 'D:\\Shows\\b.mp4'] });
  assert.equal(remembered[0][0], 'D:\\Shows\\a.mp4');

  const save = pickers.showSaveDialog({ defaultPath: 'backup.json' });
  await new Promise((r) => setImmediate(r));
  const saveReq = win.sent[1].payload;
  assert.equal(saveReq.mode, 'save');
  assert.equal(saveReq.defaultName, 'backup.json');
  pickers.handleResult(saveReq.id, { cancel: true });
  assert.deepEqual(await save, { canceled: true, filePath: undefined });

  // A single pick never returns more than one path.
  const single = pickers.showOpenDialog({ properties: ['openFile'] });
  await new Promise((r) => setImmediate(r));
  pickers.handleResult(win.sent[2].payload.id, { paths: ['a', 'b'] });
  assert.deepEqual(await single, { canceled: false, filePaths: ['a'] });
  setMainWindow(null);
});

test('USE WINDOWS DIALOG, and a window that never answers, fall back to the native dialog', async (t) => {
  const win = fakeWindow();
  setMainWindow(win);
  let nativeCalls = 0;
  const native = { open: async () => { nativeCalls += 1; return { canceled: false, filePaths: ['N:\\x'] }; }, save: async () => ({ canceled: true }) };
  const pickers = createPickers({ getConfig: () => ({ controls: { filePicker: 'rerun' } }), native });

  const asked = pickers.showOpenDialog({ properties: ['openDirectory'] });
  await new Promise((r) => setImmediate(r));
  pickers.handleAck(win.sent[0].payload.id);
  pickers.handleResult(win.sent[0].payload.id, { native: true });
  assert.deepEqual(await asked, { canceled: false, filePaths: ['N:\\x'] });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const silent = pickers.showOpenDialog({ properties: ['openDirectory'] });
  await Promise.resolve();
  t.mock.timers.tick(ACK_TIMEOUT_MS + 1);
  assert.deepEqual(await silent, { canceled: false, filePaths: ['N:\\x'] });
  assert.equal(nativeCalls, 2);
  t.mock.timers.reset();
  setMainWindow(null);
});

test('no native open or save dialog is called outside main/ui/pickers.js', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (!entry.name.endsWith('.js')) continue;
      if (path.relative(root, full).replace(/\\/g, '/') === 'main/ui/pickers.js') continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/\bdialog\.show(Open|Save)Dialog\s*\(/.test(text)) offenders.push(path.relative(root, full));
    }
  };
  walk(path.join(root, 'main'));
  assert.deepEqual(offenders, [], 'open/save dialogs go through main/ui/pickers.js (docs/design/15 §5.1)');
});

test('browse: extension sets, hidden names and breadcrumbs', () => {
  assert.ok(extensionSet('video').has('.mp4'));
  assert.ok(extensionSet('', ['JSON']).has('.json'));
  assert.equal(extensionSet('', []), null);
  assert.equal(extensionSet('', ['*']), null);
  assert.ok(isHiddenName('.git'));
  assert.ok(isHiddenName('Thumbs.db'));
  assert.ok(isHiddenName('$RECYCLE.BIN'));
  assert.ok(!isHiddenName('Season 1'));
  const crumbs = crumbsOf(path.join(os.tmpdir(), 'a', 'b'));
  assert.equal(crumbs[crumbs.length - 1].label, 'b');
  assert.equal(crumbs[crumbs.length - 2].label, 'a');
  assert.equal(crumbs[0].path, path.parse(os.tmpdir()).root);
});

test('browse: a folder lists subfolders first, then the files being picked, dimmed others last', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-browse-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-browse-db-'));
  try {
    fs.mkdirSync(path.join(dir, 'Season 2'));
    fs.mkdirSync(path.join(dir, 'Season 10'));
    fs.mkdirSync(path.join(dir, '.hidden'));
    fs.writeFileSync(path.join(dir, 'b.mp4'), 'xx');
    fs.writeFileSync(path.join(dir, 'a.mkv'), 'xxxx');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'Thumbs.db'), 'x');
    const browse = createBrowseService({ userDataDir: data, getConfig: () => ({}), home: dir, platform: 'linux' });
    const listed = await browse.list(dir, { extensions: ['mp4', 'mkv'] });
    assert.equal(listed.error, null);
    assert.deepEqual(listed.entries.map((e) => e.name), ['Season 2', 'Season 10', 'a.mkv', 'b.mp4', 'notes.txt']);
    assert.equal(listed.matching, 2);
    assert.equal(listed.entries.find((e) => e.name === 'notes.txt').matches, false);
    assert.equal(listed.entries.find((e) => e.name === 'b.mp4').kind, 'video');
    const bySize = await browse.list(dir, { extensions: ['mp4', 'mkv'], sort: 'size' });
    assert.deepEqual(bySize.entries.filter((e) => !e.folder && e.matches).map((e) => e.name), ['a.mkv', 'b.mp4']);
    const hidden = await browse.list(dir, { showHidden: true });
    assert.ok(hidden.entries.some((e) => e.name === '.hidden') && hidden.entries.some((e) => e.name === 'Thumbs.db'));
    const missing = await browse.list(path.join(dir, 'nope'));
    assert.match(missing.error, /not there/);

    // New folders: bad names refused, a good one made.
    assert.ok((await browse.makeFolder(dir, 'a/b')).error);
    assert.ok((await browse.makeFolder(dir, 'trailing.')).error);
    assert.ok((await browse.makeFolder(dir, 'Season 2')).error);
    const made = await browse.makeFolder(dir, 'Specials');
    assert.equal(made.path, path.join(dir, 'Specials'));
    assert.ok(fs.statSync(made.path).isDirectory());

    // Recent, last-folder and network memory.
    browse.remember(path.join(dir, 'b.mp4'), { kind: 'mp4' });
    browse.remember(path.join(dir, 'Season 2'), { folder: true, kind: 'folder' });
    browse.remember('\\\\nas\\media\\Shows\\x.mkv', { kind: 'mkv' });
    assert.equal(browse.lastFolder('mp4'), dir);
    assert.equal(browse.lastFolder('folder'), path.join(dir, 'Season 2'));
    const places = await browse.places();
    assert.ok(places.some((p) => p.group === 'home' && p.path === dir));
    assert.ok(places.some((p) => p.group === 'recent' && p.path === path.join(dir, 'Season 2')));
    browse.clearRecent();
    assert.ok(!(await browse.places()).some((p) => p.group === 'recent' || p.group === 'network'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    try { require('../main/util/db').closeAll(); } catch (e) { /* not open */ }
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('browse: channel folders become places', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-browse-ch-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-browse-db-'));
  try {
    const show = path.join(dir, 'Cartoons');
    fs.mkdirSync(show);
    const browse = createBrowseService({
      userDataDir: data,
      getConfig: () => ({ channels: [{ number: 5, folders: [{ source: 'local', ref: show }, { source: 'local', ref: path.join(dir, 'gone') }, { source: 'gdrive', ref: 'abc' }] }] }),
      home: dir,
      platform: 'linux',
    });
    const places = await browse.places();
    const ch = places.filter((p) => p.group === 'channels');
    assert.deepEqual(ch.map((p) => p.label), ['CH 5 · Cartoons'], 'a folder that is not there is left out');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    try { require('../main/util/db').closeAll(); } catch (e) { /* not open */ }
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('picker helpers: sizes, lengths, paths and keep-both names', async () => {
  const { formatSize, formatLength, joinPath, keepBothName } = await import(pathToFileURL(path.join(root, 'renderer', 'js', 'picker', 'file-picker-model.js')).href);
  assert.equal(formatSize(0), '');
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(1536), '1.5 KB');
  assert.equal(formatSize(1024 * 1024 * 1024 * 3.25), '3.3 GB');
  assert.equal(formatLength(0), '');
  assert.equal(formatLength(75), '1:15');
  assert.equal(formatLength(3725), '1:02:05');
  assert.equal(joinPath('D:\\Shows', 'a.json'), 'D:\\Shows\\a.json');
  assert.equal(joinPath('D:\\', 'a.json'), 'D:\\a.json');
  assert.equal(joinPath('/home/me', 'a.json'), '/home/me/a.json');
  assert.equal(keepBothName('Backup.json', new Set(['backup.json'])), 'Backup (2).json');
  assert.equal(keepBothName('Backup.json', new Set(['backup.json', 'backup (2).json'])), 'Backup (3).json');
  assert.equal(keepBothName('README', new Set(['readme'])), 'README (2)');
});
