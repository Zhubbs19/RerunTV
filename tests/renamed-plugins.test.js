const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { migrateRenamedPlugins, currentThemeId, RETIRED_THEME_IDS } = require('../main/config/renamed-plugins');

test('old plugin ids are moved to the new ids in every place config keys on them', () => {
  const cfg = {
    theme: 'prevue-guide-94',
    plugins: {
      disabled: ['prevue', 'ticker'],
      approvedCapabilities: { 'music-choice-channel': '{"ipc":[]}', ticker: 'x' },
    },
    pluginSettings: { 'music-choice-channel': { stations: [1] }, prevue: { label: 'A' } },
    pluginSettingsMeta: { 'music-choice-channel': { v: 2 } },
    eras: { snapshot: { theme: 'prevue-guide-94' } },
  };
  assert.equal(migrateRenamedPlugins(cfg), true);
  // prevue-guide-94 was renamed to scrolling-guide-94, which was later retired: one pass reaches the end.
  assert.equal(cfg.theme, 'cable-guide-classic-05');
  assert.deepEqual(cfg.plugins.disabled, ['guide-channel', 'ticker']);
  assert.deepEqual(Object.keys(cfg.plugins.approvedCapabilities).sort(), ['digital-music-channel', 'ticker']);
  assert.deepEqual(cfg.pluginSettings['digital-music-channel'], { stations: [1] });
  assert.deepEqual(cfg.pluginSettings['guide-channel'], { label: 'A' });
  assert.ok(!('prevue' in cfg.pluginSettings));
  assert.deepEqual(cfg.pluginSettingsMeta['digital-music-channel'], { v: 2 });
  assert.equal(cfg.eras.snapshot.theme, 'cable-guide-classic-05');
});

test('migration is idempotent and leaves unrelated config alone', () => {
  const cfg = { channels: [{ number: 3, name: 'prevue' }], plugins: { disabled: [] }, pluginSettings: { ticker: {} } };
  assert.equal(migrateRenamedPlugins(cfg), false);
  assert.equal(cfg.channels[0].name, 'prevue', 'only theme ids are rewritten as values, never channel names');
  const again = { pluginSettings: { prevue: { a: 1 } } };
  assert.equal(migrateRenamedPlugins(again), true);
  assert.equal(migrateRenamedPlugins(again), false);
});

test('an existing new-id value wins over a stale old-id value', () => {
  const cfg = { pluginSettings: { prevue: { a: 1 }, 'guide-channel': { a: 2 } } };
  migrateRenamedPlugins(cfg);
  assert.deepEqual(cfg.pluginSettings, { 'guide-channel': { a: 2 } });
});

test('a removed theme pack moves to its kept replacement and its plugin config is dropped', () => {
  const cfg = {
    theme: 'widescreen-grid-13',
    plugins: {
      disabled: ['theme-neo-brutalist', 'ticker'],
      approvedCapabilities: { 'theme-dark-grid-12': 'x', ticker: 'y' },
    },
    pluginSettings: { 'theme-frutiger-aero': {} },
    eras: { snapshot: { theme: 'cyberpunk-synth' } },
  };
  assert.equal(migrateRenamedPlugins(cfg), true);
  assert.equal(cfg.theme, 'cable-guide-hd-15');
  assert.equal(cfg.eras.snapshot.theme, 'cable-guide-hd-15');
  assert.deepEqual(cfg.plugins.disabled, ['ticker']);
  assert.deepEqual(cfg.plugins.approvedCapabilities, { ticker: 'y' });
  assert.deepEqual(cfg.pluginSettings, {});
  assert.equal(migrateRenamedPlugins(cfg), false);
});

test('every retired theme maps to one of the three skins, which ship', () => {
  const primary = ['cable-guide-classic-05', 'cable-guide-hd-15', 'cloud-guide-16'];
  for (const [from, to] of Object.entries(RETIRED_THEME_IDS)) {
    assert.ok(primary.includes(to), `${from} -> ${to} must be a primary skin`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'plugins', `theme-${to}`, 'manifest.json')), `${from} -> ${to} must exist`);
  }
  // The 2026-11 trim's packs are gone; the 2026-12 ones still ship until the removal step (doc 22 §14).
  for (const id of ['addressable-converter-89', 'neo-brutalist', 'frutiger-aero']) {
    assert.ok(!fs.existsSync(path.join(__dirname, '..', 'plugins', `theme-${id}`)), `${id} should be gone`);
  }
  assert.equal(currentThemeId('dual-tuner-dvr-05'), 'cable-guide-classic-05');
  assert.equal(currentThemeId('wood-console-70s'), 'cable-guide-classic-05');
  assert.equal(currentThemeId('prevue-guide-94'), 'cable-guide-classic-05');
  assert.equal(currentThemeId('cable-guide-hd-15'), 'cable-guide-hd-15');
});

test('a channel identity theme becomes its accent, and per-theme settings of retired packs are dropped', () => {
  const cfg = {
    channels: [
      { number: 1, broadcastIdentity: { theme: 'vhs-retro-80s' } },
      { number: 2, broadcastIdentity: { theme: 'cable-guide-hd-15', accent: '#123456', staticTint: '#000000' } },
      { number: 3, broadcastIdentity: { theme: 'wood-console-70s', tuneSfx: 'soft' } },
    ],
    display: { themeFontOverrides: { 'wood-console-70s': { ui: 'X' }, 'cable-guide-hd-15': { ui: 'Y' } }, guideGenreStyles: { 'analog-90s': {} } },
  };
  assert.equal(migrateRenamedPlugins(cfg), true);
  assert.deepEqual(cfg.channels[0].broadcastIdentity, { accent: '#ffe600' }, 'the original theme accent, read before ids are renamed');
  assert.deepEqual(cfg.channels[1].broadcastIdentity, { accent: '#123456', staticTint: '#000000' }, 'an own accent wins');
  assert.deepEqual(cfg.channels[2].broadcastIdentity, { tuneSfx: 'soft', accent: '#b5893a' });
  assert.deepEqual(cfg.display.themeFontOverrides, { 'cable-guide-hd-15': { ui: 'Y' } });
  assert.deepEqual(cfg.display.guideGenreStyles, {});
  assert.equal(migrateRenamedPlugins(cfg), false);
});

test('no retired theme pack ships, and the three skins do (docs/design/22 §5)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { RETIRED_PLUGIN_IDS } = require('../main/config/renamed-plugins');
  const root = path.join(__dirname, '..');
  const bundled = JSON.parse(fs.readFileSync(path.join(root, 'build', 'bundled-plugins.json'), 'utf8'));
  const listed = JSON.stringify(bundled);
  for (const id of RETIRED_PLUGIN_IDS) {
    assert.equal(fs.existsSync(path.join(root, 'plugins', id)), false, `${id} still has a folder`);
    assert.equal(listed.includes(`"${id}"`), false, `${id} is still in bundled-plugins.json`);
  }
  for (const id of ['theme-cable-guide-classic-05', 'theme-cable-guide-hd-15', 'theme-cloud-guide-16']) {
    assert.ok(fs.existsSync(path.join(root, 'plugins', id, 'manifest.json')), `${id} ships`);
  }
  assert.ok(RETIRED_PLUGIN_IDS.has('theme-wood-console-70s'));
});
