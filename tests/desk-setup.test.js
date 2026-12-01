// Setup on the desk monitor (docs/design/16): which screen the desk window
// opens on, its bounds, its settings' defaults, and that the desk window is
// always the desktop layout whatever the TV window's device choice is.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { chooseDeskDisplay, deskBounds, deskSetupSettings } = require('../main/ui/desk-setup');

const desk = { id: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const tv = { id: 2, primary: false, workArea: { x: 1920, y: 0, width: 1280, height: 720 } };
const third = { id: 3, primary: false, workArea: { x: -1280, y: 0, width: 1280, height: 1024 } };

test('the desk window never opens on the TV’s screen', () => {
  assert.equal(chooseDeskDisplay([desk, tv], 2), desk);
  assert.equal(chooseDeskDisplay([desk, tv], 1), tv, 'TV on the primary: the other screen');
  assert.equal(chooseDeskDisplay([tv], 2), null, 'one screen: no desk window');
  assert.equal(chooseDeskDisplay([], null), null);
});

test('a chosen screen wins when connected and not the TV’s', () => {
  assert.equal(chooseDeskDisplay([desk, tv, third], 2, '3'), third);
  assert.equal(chooseDeskDisplay([desk, tv, third], 2, 3), third, 'a number works too');
  assert.equal(chooseDeskDisplay([desk, tv, third], 2, '2'), desk, 'the TV’s own screen falls back to automatic');
  assert.equal(chooseDeskDisplay([desk, tv], 2, '9'), desk, 'a disconnected screen falls back to automatic');
});

test('saved bounds are kept only while they fit the screen', () => {
  const saved = { x: 100, y: 50, width: 1200, height: 800 };
  assert.deepEqual(deskBounds(desk, saved), saved);
  const centred = deskBounds(desk, { x: 1800, y: 50, width: 1200, height: 800 });
  assert.equal(centred.width, 1536);
  assert.equal(centred.x, Math.round((1920 - 1536) / 2));
  assert.ok(deskBounds(tv, null).width >= 900, 'never below the minimum size');
  assert.deepEqual(deskBounds(desk, { x: 0, y: 0, width: 400, height: 300 }).width, 1536, 'too small to keep');
});

test('settings default to off and keyboard-and-mouse', () => {
  assert.deepEqual(deskSetupSettings({}), { enabled: false, screen: 'auto', openFrom: 'keyboard', openAtLaunch: false, onClose: 'stay' });
  assert.deepEqual(
    deskSetupSettings({ deskSetup: { enabled: true, screen: 3, openFrom: 'everything', openAtLaunch: true, onClose: 'live' } }),
    { enabled: true, screen: '3', openFrom: 'everything', openAtLaunch: true, onClose: 'live' },
  );
  assert.equal(deskSetupSettings({ deskSetup: { openFrom: 'nonsense', onClose: 'nonsense' } }).openFrom, 'keyboard');
});

test('the desk window resolves to the desktop layout whatever the device choice', async () => {
  const url = pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'tv', 'usage-mode.js')).href;
  const { resolveUsageMode } = await import(url);
  assert.deepEqual(resolveUsageMode({ desk: true, preference: 'tv', onTvScreen: true }), { mode: 'desktop', source: 'desk setup window' });
  assert.equal(resolveUsageMode({ preference: 'tv' }).mode, 'tv', 'the TV window still follows the device choice');
});
