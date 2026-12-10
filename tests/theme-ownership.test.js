// Who decides the painted theme (renderer/js/display/identity.js): the box theme, unless a
// household profile other than Everyone has its own. Everyone is the box itself, so a theme saved
// on it must never override Setup › On Screen › Theme. Also checks that the three primary packs
// name the screen shape of their set (registerThemePack `screenShape`, used by Auto screen shape),
// the cap on the guide and menu size (cable-guide/model.js), and contrast.js's readableInk.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = (name) => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', name)).href);

test('the Everyone profile never overrides the box theme', async () => {
  const { profileThemeOverride, paintedBoxThemeId } = await load('display/identity.js');
  const config = { theme: 'cable-guide-classic-05' };
  const everyone = { id: 'everyone', name: 'Everyone', state: { theme: 'digital-2000s' } };
  assert.equal(profileThemeOverride(config, everyone), null);
  assert.equal(paintedBoxThemeId(config, everyone), 'cable-guide-classic-05');
});

test('another profile with its own theme overrides the box theme', async () => {
  const { profileThemeOverride, paintedBoxThemeId } = await load('display/identity.js');
  const config = { theme: 'cable-guide-classic-05' };
  const kids = { id: 'profile_1', name: 'Kids', state: { theme: 'cable-guide-hd-15' } };
  assert.deepEqual(profileThemeOverride(config, kids), { profile: kids, themeId: 'cable-guide-hd-15' });
  assert.equal(paintedBoxThemeId(config, kids), 'cable-guide-hd-15');
});

test('a profile that follows the box, or picked the same theme, is no override', async () => {
  const { profileThemeOverride, paintedBoxThemeId } = await load('display/identity.js');
  const config = { theme: 'cable-guide-hd-15' };
  assert.equal(profileThemeOverride(config, { id: 'p', name: 'P', state: { theme: null } }), null);
  assert.equal(profileThemeOverride(config, { id: 'p', name: 'P', state: { theme: 'cable-guide-hd-15' } }), null);
  assert.equal(profileThemeOverride(config, null), null);
  assert.equal(paintedBoxThemeId(config, null), 'cable-guide-hd-15');
  assert.equal(paintedBoxThemeId({}, null), 'cable-guide-hd-15', 'no theme set: the default skin');
});

test('the three primary theme packs name their screen shape', () => {
  const shapeOf = (id) => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins', `theme-${id}`, 'renderer.js'), 'utf8');
    const match = src.match(/screenShape:\s*'([^']+)'/);
    return match && match[1];
  };
  assert.equal(shapeOf('cable-guide-classic-05'), '4:3');
  assert.equal(shapeOf('cable-guide-hd-15'), '16:9');
  assert.equal(shapeOf('cloud-guide-16'), '16:9');
});

test('the guide and menu size is capped where the header and description still fit', async () => {
  const { effectiveGridScale, MIN_GRID_UNITS, MIN_GRID_HEIGHT } = await load('cable-guide/model.js');
  const wide = 16 / 9;
  const tube = 4 / 3;
  assert.equal(effectiveGridScale(100, 84, wide), 1);
  assert.equal(effectiveGridScale(50, 84, wide), 0.75, 'held to the 75 % minimum');
  assert.equal(effectiveGridScale(150, 84, wide), 1.5);
  // 16:9: the height decides (about 158 % on a desktop, 113 % in TV mode).
  assert.equal(effectiveGridScale(200, 84, wide), 84 / (MIN_GRID_HEIGHT * wide));
  assert.equal(effectiveGridScale(200, 60, wide), 60 / (MIN_GRID_HEIGHT * wide));
  // 4:3: the width decides (175 % on a desktop, 125 % in TV mode).
  assert.equal(effectiveGridScale(200, 84, tube), 84 / MIN_GRID_UNITS);
  assert.equal(effectiveGridScale(200, 60, tube), 60 / MIN_GRID_UNITS);
  assert.equal(effectiveGridScale(undefined, 60, wide), 1);
  assert.equal(effectiveGridScale(200, NaN, wide), 2); // a legacy layout has no base grid
});

test('readableInk picks the ink that reads on a colour', async () => {
  const { readableInk } = await load('display/contrast.js');
  assert.equal(readableInk('#f9fe82'), '#111111');
  assert.equal(readableInk('#00264a'), '#ffffff');
  assert.equal(readableInk('not a colour'), '#111111');
});

test('config 3 -> 4: the one guide size becomes the desk size, at least 75 %', async () => {
  // config-schema.js needs the renderer stubs the schedule fixtures install.
  const schema = await require('./helpers/schedule-fixtures.js').load('core/config-schema.js');
  const a = { schemaVersion: 3, display: { cableGuideScale: 50 } };
  schema.runConfigMigrations(a);
  assert.equal(a.display.cableGuideScaleDesktop, 75);
  assert.ok(!('cableGuideScale' in a.display));
  assert.ok(!('cableGuideScaleTv' in a.display), 'the TV size starts at its default');
  const b = { schemaVersion: 3, display: { cableGuideScale: 152 } };
  schema.runConfigMigrations(b);
  assert.equal(b.display.cableGuideScaleDesktop, 150, 'rounded to the 5 % step');
  const c = { schemaVersion: 3, display: { cableGuideScale: 120, cableGuideScaleDesktop: 160 } };
  schema.runConfigMigrations(c);
  assert.equal(c.display.cableGuideScaleDesktop, 160, 'a desk size already set wins');
  const d = { schemaVersion: 3, display: {} };
  schema.runConfigMigrations(d);
  assert.deepEqual(d.display, {});
  assert.equal(d.schemaVersion, schema.CONFIG_SCHEMA_VERSION);
});

test('the two guide sizes default to 140 % at a desk and 100 % in TV mode', async () => {
  const { registryDefaultForPath } = await load('core/settings-registry.js');
  assert.equal(registryDefaultForPath(['display', 'cableGuideScaleDesktop']), 140);
  assert.equal(registryDefaultForPath(['display', 'cableGuideScaleTv']), 100);
  assert.equal(registryDefaultForPath(['display', 'cableGuideScale']), undefined);
});

test('Behind Cloud Guide menus defaults to the picture in the corner', async () => {
  const { registryDefaultForPath, settingById } = await load('core/settings-registry.js');
  assert.equal(registryDefaultForPath(['display', 'cloudBackdrop']), 'picture');
  assert.deepEqual(settingById('cloud-backdrop').choices.map(([value]) => value), ['picture', 'dimmed']);
});

