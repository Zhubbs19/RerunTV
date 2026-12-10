// The three-skin theme ids (renderer/js/display/theme-ids.js, docs/design/22): the renderer's
// retired-pack table and accents must match main's load-time migration
// (main/config/renamed-plugins.js), every retired pack maps to a primary skin, a channel's
// identity theme becomes its accent, and pickers never offer a retired pack.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const main = require('../main/config/renamed-plugins');

const load = (name) => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', name)).href);

test('renderer and main agree on the retired packs and accents', async () => {
  const ids = await load('display/theme-ids.js');
  for (const [from, to] of Object.entries(ids.RETIRED_THEME_IDS)) {
    assert.equal(main.RETIRED_THEME_IDS[from], to, `${from} maps the same in main`);
    assert.equal(main.currentThemeId(from), to);
  }
  assert.deepEqual({ ...ids.THEME_ACCENTS }, { ...main.THEME_ACCENTS });
});

test('every retired pack maps to a primary skin, and each skin has an accent', async () => {
  const ids = await load('display/theme-ids.js');
  for (const to of Object.values(ids.RETIRED_THEME_IDS)) assert.ok(ids.PRIMARY_THEME_IDS.includes(to));
  for (const id of [...ids.PRIMARY_THEME_IDS, ...Object.keys(ids.RETIRED_THEME_IDS)]) assert.match(ids.THEME_ACCENTS[id], /^#[0-9a-f]{6}$/);
  assert.ok(ids.PRIMARY_THEME_IDS.includes(ids.DEFAULT_THEME_ID));
});

test('each accent is the pack preview accent', async () => {
  const ids = await load('display/theme-ids.js');
  for (const [id, accent] of Object.entries(ids.THEME_ACCENTS)) {
    const file = path.join(__dirname, '..', 'plugins', `theme-${id}`, 'renderer.js');
    if (!fs.existsSync(file)) continue; // digital-2000s is core's own palette, not a pack
    const m = fs.readFileSync(file, 'utf8').match(/preview:\s*\{[^}]*accent:\s*'(#[0-9a-fA-F]{6})'/);
    assert.ok(m, `${id} has a preview accent`);
    assert.equal(m[1].toLowerCase(), accent, id);
  }
});

test('a channel identity theme becomes its accent, idempotently', async () => {
  const { identityThemeToAccent } = await load('display/theme-ids.js');
  const a = { number: 1, broadcastIdentity: { theme: 'outrun-synthwave' } };
  assert.equal(identityThemeToAccent(a), true);
  assert.deepEqual(a.broadcastIdentity, { accent: '#ff2ec4' });
  assert.equal(identityThemeToAccent(a), false);
  const b = { number: 2, broadcastIdentity: { theme: 'unknown-pack' } };
  identityThemeToAccent(b);
  assert.ok(!('broadcastIdentity' in b), 'an empty identity is removed');
  const c = { number: 3 };
  assert.equal(identityThemeToAccent(c), false);
});

test('pickers offer the primary skins, never a retired pack', async () => {
  const { isSelectableTheme, currentThemeId } = await load('display/theme-ids.js');
  assert.equal(isSelectableTheme('cable-guide-classic-05'), true);
  assert.equal(isSelectableTheme('a-third-party-pack'), true);
  assert.equal(isSelectableTheme('wood-console-70s'), false);
  assert.equal(isSelectableTheme('digital-2000s'), false);
  assert.equal(currentThemeId('analog-90s'), 'cable-guide-classic-05');
  assert.equal(currentThemeId('cloud-guide-16'), 'cloud-guide-16');
});
