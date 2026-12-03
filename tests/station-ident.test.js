// Generated station IDs (renderer/js/core/station-ident.js): how the settings
// resolve for one channel and one airing — box values, a channel's own
// `stationIdAuto` overrides, the "different each time" picks (stable for one
// airing, varied across airings), colours and the text tokens.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(root, 'renderer', 'js', 'core', 'station-ident.js')).href);
const registry = () => import(pathToFileURL(path.join(root, 'renderer', 'js', 'core', 'settings-registry.js')).href);

test('defaults: the bar, as before, with the main line on the channel name', async () => {
  const { resolveStationIdent } = await load();
  const ident = resolveStationIdent({ number: 7, name: 'Retro' }, {}, 1000);
  assert.equal(ident.style, 'bar');
  assert.equal(ident.motion, 'slide');
  assert.equal(ident.title, '{channel}');
  assert.equal(ident.tagline, '');
  assert.equal(ident.color, '#1e5aa8');
  assert.equal(ident.accent, '#ffd23f');
  assert.equal(ident.covers, false);
  assert.equal(ident.showLogo, true);
  assert.equal(ident.programSound, 'duck');
});

test('a channel’s own setting beats the box, which beats the default', async () => {
  const { resolveStationIdent } = await load();
  const config = { stationId: { autoStyle: 'card', autoTagline: 'Box slogan', autoShowClock: true } };
  const plain = resolveStationIdent({ number: 3 }, config, 0);
  assert.equal(plain.style, 'card');
  assert.equal(plain.covers, true);
  assert.equal(plain.tagline, 'Box slogan');
  assert.equal(plain.showClock, true);
  const own = resolveStationIdent({ number: 4, stationIdAuto: { style: 'fullscreen', tagline: 'Mine', showClock: 'off' } }, config, 0);
  assert.equal(own.style, 'fullscreen');
  assert.equal(own.tagline, 'Mine');
  assert.equal(own.showClock, false);
  // A blank channel text follows the box.
  assert.equal(resolveStationIdent({ number: 5, stationIdAuto: { tagline: '' } }, config, 0).tagline, 'Box slogan');
});

test('"a different one each time" is stable for one airing and varies across airings', async () => {
  const { resolveStationIdent, ROTATE_STYLES, RANDOM_MOTIONS } = await load();
  const config = { stationId: { autoStyle: 'rotate', autoMotion: 'random', autoBackdrop: 'random', autoSound: 'random' } };
  const ch = { number: 12 };
  const a = resolveStationIdent(ch, config, 1700000000000);
  const b = resolveStationIdent(ch, config, 1700000000000);
  assert.deepEqual(a, b, 'same airing, same ident');
  assert.ok(ROTATE_STYLES.includes(a.style));
  assert.ok(RANDOM_MOTIONS.includes(a.motion));
  const styles = new Set();
  const motions = new Set();
  for (let i = 0; i < 40; i += 1) {
    const ident = resolveStationIdent(ch, config, 1700000000000 + i * 900000);
    styles.add(ident.style);
    motions.add(ident.motion);
  }
  assert.ok(styles.size >= 3, `styles vary (${[...styles]})`);
  assert.ok(motions.size >= 4, `motions vary (${[...motions]})`);
  // Two channels at the same slot don't have to match.
  const others = new Set(Array.from({ length: 20 }, (_, n) => resolveStationIdent({ number: n + 1 }, config, 0).style));
  assert.ok(others.size >= 2);
});

test('colours are checked hex, and a bad one falls back to the default', async () => {
  const { normalizeHexColor, resolveStationIdent } = await load();
  assert.equal(normalizeHexColor('#ABC'), '#aabbcc');
  assert.equal(normalizeHexColor('12ab9F'), '#12ab9f');
  assert.equal(normalizeHexColor('red'), null);
  assert.equal(normalizeHexColor('#12345'), null);
  assert.equal(normalizeHexColor(null), null);
  const ident = resolveStationIdent({ number: 1 }, { stationId: { autoColor: 'not a colour', autoAccent: '#0F0' } }, 0);
  assert.equal(ident.color, '#1e5aa8');
  assert.equal(ident.accent, '#00ff00');
});

test('text: the ident tokens are filled and a blank main line becomes the channel name', async () => {
  const { fillIdentTokens, resolveStationIdent } = await load();
  assert.equal(fillIdentTokens('{callsign} {number} · {channel}', { number: '07', callsign: 'WRTV' }), 'WRTV 07 · {channel}');
  assert.equal(fillIdentTokens('', { number: 1, callsign: 'X' }), '');
  assert.equal(resolveStationIdent({ number: 1 }, { stationId: { autoTitle: '   ' } }, 0).title, '{channel}');
});

test('every generated-ID setting is in the registry and a channel can set it on its STATION ID page', async () => {
  const { IDENT_SETTINGS } = await load();
  const { settingById, channelOverrides } = await registry();
  const page = new Set(channelOverrides('stationid').map((e) => e.id));
  for (const [key, id] of Object.entries(IDENT_SETTINGS)) {
    const e = settingById(id);
    assert.ok(e, `${id} is in the registry`);
    assert.ok(e.ident, `${id} is drawn on the station breaks page`);
    assert.deepEqual(e.override.channel, ['stationIdAuto', key], `${id} overrides stationIdAuto.${key}`);
    assert.deepEqual(e.override.block, ['stationIdAuto', key], `${id}: a block can set it too`);
    assert.ok(e.group, `${id} has a group heading`);
    assert.ok(page.has(id), `${id} is on the channel's STATION ID page`);
    assert.equal(e.path[0], 'stationId');
  }
});

test('a block’s own setting beats the channel’s (a marathon’s look)', async () => {
  const { resolveStationIdent } = await load();
  const ch = { number: 9, stationIdAuto: { style: 'card', tagline: 'Channel slogan' } };
  const block = { id: 'b1', stationIdAuto: { tagline: 'Sitcom Marathon all day', sound: 'fanfare' } };
  const during = resolveStationIdent(ch, {}, 0, block);
  assert.equal(during.style, 'card', 'block leaves style to the channel');
  assert.equal(during.tagline, 'Sitcom Marathon all day');
  assert.equal(during.sound, 'fanfare');
  assert.equal(resolveStationIdent(ch, {}, 0, null).tagline, 'Channel slogan');
});

test('several slogans separated by | rotate per airing; colours can rotate as pairs', async () => {
  const { resolveStationIdent, RANDOM_PALETTES } = await load();
  const config = { stationId: { autoTagline: 'One | Two | Three', autoColors: 'random' } };
  const seen = new Set();
  for (let i = 0; i < 30; i += 1) {
    const ident = resolveStationIdent({ number: 2 }, config, i * 900000);
    seen.add(ident.tagline);
    assert.equal(ident.colors, 'custom');
    assert.ok(RANDOM_PALETTES.some(([m, a]) => m === ident.color && a === ident.accent));
  }
  assert.deepEqual([...seen].sort(), ['One', 'Three', 'Two']);
});

test('how often it airs: every Nth slot, from the clock', async () => {
  const { identAirsAt } = await load();
  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  const slots = Array.from({ length: 8 }, (_, i) => base + i * 15 * 60000);
  assert.ok(slots.every((t) => identAirsAt(1, t, 15)));
  assert.equal(slots.filter((t) => identAirsAt(2, t, 15)).length, 4);
  assert.equal(slots.filter((t) => identAirsAt(4, t, 15)).length, 2);
});

test('numbers are clamped and speeds become a multiplier', async () => {
  const { resolveStationIdent } = await load();
  const ident = resolveStationIdent({ number: 1 }, { stationId: { autoScale: 900, autoDim: -5, autoSpeed: 'fast', autoDuckPct: 'x' } }, 0);
  assert.equal(ident.scale, 150);
  assert.equal(ident.dim, 0);
  assert.equal(ident.duckPct, 25);
  assert.equal(ident.speedFactor, 0.6);
});

test('every look sets real settings to values they accept', async () => {
  const { IDENT_LOOKS, IDENT_SETTINGS } = await load();
  const { settingById } = await registry();
  assert.ok(IDENT_LOOKS.some((l) => l.id === 'retroCable') && IDENT_LOOKS.some((l) => l.id === 'publicAccess') && IDENT_LOOKS.some((l) => l.id === 'converter'));
  for (const look of IDENT_LOOKS) {
    for (const [key, value] of Object.entries(look.values)) {
      const e = settingById(IDENT_SETTINGS[key]);
      assert.ok(e, `${look.id}: ${key} is a setting`);
      if (e.choices) assert.ok(e.choices.some(([v]) => v === value), `${look.id}: ${key}=${value} is a choice`);
      if (e.type === 'switch') assert.equal(typeof value, 'boolean', `${look.id}: ${key}`);
      if (e.format === 'color') assert.match(value, /^#[0-9a-f]{6}$/, `${look.id}: ${key}`);
    }
  }
});

test('{community} fills in for a legal ID line', async () => {
  const { fillIdentTokens } = await load();
  assert.equal(fillIdentTokens('{callsign} {community}', { number: 1, callsign: 'WRTV', community: 'Springfield' }), 'WRTV Springfield');
});
