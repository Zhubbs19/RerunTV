// Controller button icons in hints (renderer/js/tv/pad-glyphs.js): which pads get
// them, which button stands for a hint, and how hint text is split into icons.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false }), api: {} };

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'tv', 'pad-glyphs.js')).href);
const labels = (parts) => parts.map((part) => (typeof part === 'string' ? part : `[${part.map((g) => g.label + (g.dirs ? `:${g.dirs}` : '')).join('+')}]`)).join('');

test('only the lettered layout gets icons', async () => {
  const { letteredPad } = await load();
  assert.equal(letteredPad('Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)'), true);
  assert.equal(letteredPad('Controller (XInput STANDARD GAMEPAD)'), true);
  assert.equal(letteredPad('Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)'), false);
  assert.equal(letteredPad(''), false);
});

test('a target shows the first control it is assigned to', async () => {
  const { controlFor, glyphsFor } = await load();
  assert.equal(controlFor({}, 'back'), '1', 'B');
  assert.equal(controlFor({}, 'live'), '8', 'View goes live');
  assert.equal(controlFor({ 8: 'action:live' }, 'live'), '8', 'the old Back to live shortcut is the same thing');
  assert.equal(controlFor({}, 'up'), '12', 'D-pad before the stick');
  assert.equal(controlFor({ 3: 'none' }, 'guide'), null, 'unassigned');
  assert.equal(controlFor({ 2: 'guide', 3: 'info' }, 'guide'), '2', 'follows a reassignment');
  assert.deepEqual(glyphsFor({}, ['up', 'down']), [{ kind: 'dpad', dirs: 'ud', label: 'D-pad' }], 'opposite directions share one D-pad');
  assert.deepEqual(glyphsFor({}, ['chDown', 'chUp']).map((g) => g.label), ['LB', 'RB']);
  assert.deepEqual(glyphsFor({}, ['captions']), [], 'nothing does it');
});

test('TV hints swap remote words for buttons', async () => {
  const { tvHintSegments } = await load();
  assert.equal(labels(tvHintSegments('OK: BROWSE CHANNELS', {})), '[A]: BROWSE CHANNELS');
  assert.equal(labels(tvHintSegments('HOLD OK: MENU', {})), 'HOLD [A]: MENU', 'MENU here is what opens');
  assert.equal(labels(tvHintSegments('MENU: DOCK · BREAKS', {})), '[Menu]: DOCK · BREAKS');
  assert.equal(labels(tvHintSegments('● GUIDE', {})), '[Y] GUIDE');
  assert.equal(labels(tvHintSegments('CH ▲▼ PAGE', {})), '[LB+RB] PAGE');
  assert.equal(labels(tvHintSegments('◀▶ STEP   ▲▼ SHOWS   OK PLAY   BACK LIVE', {})), '[D-pad:lr] STEP   [D-pad:ud] SHOWS   [A] PLAY   [B] CLOSE   [View] LIVE');
  assert.equal(labels(tvHintSegments('BACK LIVE', { 8: 'none' })), '[B] CLOSE', 'no live button');
  assert.equal(labels(tvHintSegments('● GUIDE', { 3: 'none' })), '● GUIDE', 'no button: the word stays');
});

test('desktop hints swap keys for buttons and drop the rest', async () => {
  const { desktopHintSegments } = await load();
  assert.equal(labels(desktopHintSegments('G / ESC CLOSE', {})), '[Y] / [B] CLOSE');
  assert.equal(labels(desktopHintSegments('↑↓ CHANNEL', {})), '[D-pad:ud] CHANNEL');
  assert.equal(labels(desktopHintSegments('T TIME MACHINE / PLAY', {})), '[RT] TIME MACHINE / PLAY');
  assert.equal(desktopHintSegments('A ACTIONS', {}), null, 'no button for A-the-key');
  assert.equal(desktopHintSegments('H HIDE HINTS', {}), null);
  const vcr = labels(desktopHintSegments('←→ SHUTTLE   [ ] PREV/NEXT BREAK   T/ENTER PLAY   L LIVE   ESC CLOSE', {}));
  assert.equal(vcr, '[D-pad:lr] SHUTTLE   [RT] / [A] PLAY   [View] LIVE   [B] CLOSE');
});
