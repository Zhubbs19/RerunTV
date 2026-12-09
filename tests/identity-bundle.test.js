// Channel identity bundles (docs/design/19 §6, library/channel-package.js): a channel's look without its media
// or call letters; export then apply reproduces every included field, unchecked groups are left alone, and a
// bundle with a path in it is refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const source = () => ({
  number: 6, name: 'Dunder', callLetters: 'WDMN', files: [{ path: 'C:\\Media\\a.mkv', duration: 1300 }],
  logoBugProfiles: { default: { corner: 'br', opacity: 0.8 } },
  color: '#ffaa00',
  broadcastIdentity: { tagline: 'Your office station', sounds: { change: 'click' } },
  playOrder: 'shuffle', restartHour: 6,
  maxAdMinutesPerHour: 10,
  stationIdAuto: { style: 'retro' },
});

test('export then apply to a blank channel reproduces every included field, never media or call letters', async () => {
  const pkg = await fx.load('library/channel-package.js');
  const registry = await fx.load('core/settings-registry.js');
  const bundle = pkg.normalizeIdentityBundle(JSON.parse(JSON.stringify(pkg.buildIdentityBundle(source()))));
  assert.equal(bundle.kind, 'reruntv-identity');
  assert.ok(!JSON.stringify(bundle).includes('Media'), 'no media');
  assert.ok(!JSON.stringify(bundle).includes('WDMN'), 'no call letters');
  const blank = { number: 9, name: 'Nine', files: [] };
  const changed = pkg.applyIdentityBundle(blank, bundle, { callLetters: 'WNIN' });
  ['logoBugProfiles', 'color', 'broadcastIdentity', 'playOrder', 'restartHour'].forEach((f) => assert.deepEqual(blank[f], source()[f], f));
  assert.equal(registry.overrideValue('commercials-ad-cap', blank), 10, 'break settings come along');
  assert.ok(registry.listOverrides(blank, 'channel').some((r) => r.entry.ident), 'the station ID look comes along');
  assert.equal(blank.callLetters, 'WNIN');
  assert.ok(changed.includes('call letters') && changed.includes('colour') && changed.includes('logo'));
  assert.deepEqual(blank.files, [], 'its own media untouched');
  assert.deepEqual(pkg.applyIdentityBundle(blank, bundle), [], 'applying again changes nothing');
});

test('unchecked groups are left alone; a group carried replaces the channel’s own settings in it', async () => {
  const pkg = await fx.load('library/channel-package.js');
  const registry = await fx.load('core/settings-registry.js');
  const bundle = pkg.buildIdentityBundle(source(), ['logo']);
  assert.deepEqual(Object.keys(bundle.fields), ['logoBugProfiles']);
  assert.deepEqual(bundle.settings, {});
  const target = { number: 9, files: [], color: '#000000', maxAdMinutesPerHour: 4 };
  pkg.applyIdentityBundle(target, bundle);
  assert.equal(target.color, '#000000');
  assert.equal(target.maxAdMinutesPerHour, 4);
  // A breaks-only bundle from a channel with no own break settings puts the target back to the box's.
  const plain = pkg.buildIdentityBundle({ number: 1, files: [] }, ['breaks']);
  pkg.applyIdentityBundle(target, plain);
  assert.equal(registry.breakOverrides(target).length, 0);
});

test('a bundle with a path, an unknown field or setting is refused', async () => {
  const pkg = await fx.load('library/channel-package.js');
  const good = pkg.buildIdentityBundle(source());
  assert.throws(() => pkg.normalizeIdentityBundle({ ...good, fields: { ...good.fields, logoBugProfiles: { default: { image: 'C:\\Users\\x\\logo.png' } } } }), /files on another computer/);
  assert.throws(() => pkg.normalizeIdentityBundle({ ...good, fields: { files: [] } }), /can’t set “files”/);
  assert.throws(() => pkg.normalizeIdentityBundle({ ...good, settings: { 'volume': 1 } }), /can’t set/);
  assert.throws(() => pkg.normalizeIdentityBundle({ kind: 'reruntv-channel-package' }), /isn’t a channel look/);
  // A field holding a path is left out when the bundle is built, not carried.
  const withIcon = pkg.buildIdentityBundle({ ...source(), icon: 'C:\\Logos\\dunder.png' });
  assert.equal(withIcon.fields.icon, undefined);
});
