// Era programming (docs/design/19 §2): an applied era's programming values as a settings layer, on for the
// box or per channel; a channel's own value still wins, and clearing the era leaves nothing behind.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

test('the era layer: on with the box switch, per channel, under a channel’s own values', async () => {
  const registry = await fx.load('core/settings-registry.js');
  const eras = await fx.load('display/eras.js');
  const config = { display: {}, commercials: {} };
  eras.applyEra(config, '1980s');
  const src = (id, where = {}) => registry.settingSource(id, { config, ...where });
  assert.deepEqual(src('commercials-ad-cap'), { value: 0, layer: 'default' }, 'off by default');

  config.display.eraProgramming = true;
  assert.deepEqual(src('commercials-ad-cap'), { value: 9, layer: 'era' });
  assert.deepEqual(src('commercials-break-seconds'), { value: 90, layer: 'era' });
  assert.deepEqual(src('stationid-timing'), { value: 'between', layer: 'era' });
  assert.deepEqual(src('commercials-ad-variety'), { value: 'same', layer: 'era' });
  assert.equal(src('commercials-interval').layer === 'era', false, 'only the era’s own settings');

  const own = { number: 3, maxAdMinutesPerHour: 12 };
  assert.deepEqual(src('commercials-ad-cap', { ch: own }), { value: 12, layer: 'channel' }, 'a channel’s own value wins');
  const optedOut = { number: 4, eraProgramming: 'off' };
  assert.equal(src('commercials-ad-cap', { ch: optedOut }).layer, 'default', 'a channel set off reads the box');

  config.display.eraProgramming = false;
  const optedIn = { number: 5, eraProgramming: 'on' };
  assert.deepEqual(src('commercials-ad-cap', { ch: optedIn }), { value: 9, layer: 'era' }, 'a channel set on reads its era with the box switch off');
  assert.equal(src('commercials-ad-cap').layer, 'default');

  // A box value of its own loses to the era (the era is a bundle the person applied), a channel's never does.
  config.display.eraProgramming = true;
  config.commercials.maxAdMinutesPerHour = 4;
  assert.equal(src('commercials-ad-cap').value, 9);

  eras.clearEra(config);
  assert.deepEqual(src('commercials-ad-cap'), { value: 4, layer: 'box' }, 'no era applied, no era layer');
});

test('every built-in era programs the same five settings, each a value its setting accepts', async () => {
  const registry = await fx.load('core/settings-registry.js');
  const eras = await fx.load('display/eras.js');
  eras.BUILT_IN_ERAS.forEach((era) => {
    assert.deepEqual(Object.keys(era.programming).sort(), eras.ERA_PROGRAMMING_FIELDS.map((f) => f.key).sort(), era.id);
    eras.ERA_PROGRAMMING_FIELDS.forEach((f) => {
      const checked = registry.coerceSettingValue(registry.settingById(f.setting), era.programming[f.key]);
      assert.ok(checked.ok && checked.value === era.programming[f.key], `${era.id} ${f.key}`);
    });
  });
});

test('the schedule reads the era: a channel’s breaks follow it', async () => {
  const m = await fx.modules();
  const eras = await fx.load('display/eras.js');
  const ib = m.ib;
  const ch = fx.channel(9, { anchor: new Date(2026, 11, 7).getTime(), adsEnabled: true });
  const config = fx.config({ channels: [ch], display: { eraProgramming: true } });
  eras.applyEra(config, '2016');
  fx.use(m, config);
  assert.equal(ib.airingSetting('commercials-ad-cap', ch, null), 16);
  assert.equal(ib.airingSetting('commercials-first-break', ch, null), 10);
});
