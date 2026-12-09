// The backend groundwork from docs/design/19 §12 (doc 20 phase 0): override accessors (G1),
// setting commands (G2), the layered resolver (G3), the effective-settings memo (G4), the channel
// reference table (G5), the plan pipeline (G6), config indexes (G7), channel migrations (G10), and
// invariants over generated configs (G11). None of it changes what airs; these pin that down.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const { MIN, HOUR, D0 } = fx;

// ---------- G1: override accessors ----------

test('G1: writeOverride stores at the entry path in its stored form; readOverride reads it back', async () => {
  const m = await fx.modules();
  const { registry } = m;
  const ch = fx.channel(4);
  // A box switch that a channel stores as 'on'/'off'.
  assert.ok(registry.writeOverride('stationid-enabled', ch, 'channel', true));
  assert.equal(ch.stationIdCadence.enabled, 'on');
  assert.equal(registry.readOverride('stationid-enabled', ch, 'channel'), true);
  assert.ok(registry.writeOverride('commercials-pod-min', ch, 'channel', 3));
  assert.deepEqual(registry.listOverrides(ch, 'channel').map((r) => [r.entry.id, r.value]),
    [['commercials-pod-min', 3], ['stationid-enabled', true]].sort((a, b) =>
      registry.SETTINGS.findIndex((e) => e.id === a[0]) - registry.SETTINGS.findIndex((e) => e.id === b[0])));
  // undefined removes it, and removing what isn't there creates nothing on the way.
  registry.writeOverride('stationid-enabled', ch, 'channel', undefined);
  assert.equal(registry.readOverride('stationid-enabled', ch, 'channel'), undefined);
  const bare = fx.channel(5);
  registry.writeOverride('stationid-interval', bare, 'channel', undefined);
  assert.equal(bare.stationIdCadence, undefined);
  // No override at this level: refused.
  assert.equal(registry.writeOverride('guide-theme', ch, 'channel', 'x'), false);
});

test('G1: clearOverrides by page leaves other pages alone; overrideFields names the top-level fields', async () => {
  const { registry } = await fx.modules();
  const ch = fx.channel(4);
  registry.writeOverride('stationid-interval', ch, 'channel', 20);
  registry.writeOverride('commercials-pod-min', ch, 'channel', 3);
  const homeOf = (id) => registry.settingById(id).home;
  const cleared = registry.clearOverrides(ch, 'channel', [homeOf('stationid-interval')]);
  assert.deepEqual(cleared.map((e) => e.id), ['stationid-interval']);
  assert.equal(registry.readOverride('commercials-pod-min', ch, 'channel'), 3);
  assert.deepEqual(registry.overrideFields(['stationid-interval', 'stationid-enabled'], 'channel'), ['stationIdCadence']);
});

// ---------- G3: layered resolver ----------

test('G3: settingSource names the layer; settingFor matches the old block > channel > box > default', async () => {
  const { registry } = await fx.modules();
  const cfg = fx.config({ commercials: { podMin: 4 } });
  const ch = fx.channel(4);
  const block = { id: 'b', trigger: { type: 'dayOfWeek', startHour: 1, endHour: 2, days: [] } };
  const where = { ch, block, config: cfg };
  assert.deepEqual(registry.settingSource('commercials-pod-min', where), { value: 4, layer: 'box' });
  registry.writeOverride('commercials-pod-min', ch, 'channel', 2);
  assert.deepEqual(registry.settingSource('commercials-pod-min', where), { value: 2, layer: 'channel' });
  registry.writeOverride('commercials-pod-min', block, 'block', 1);
  assert.deepEqual(registry.settingSource('commercials-pod-min', where), { value: 1, layer: 'block' });
  assert.equal(registry.settingSource('stationid-interval', { config: {} }).layer, 'default');
  assert.deepEqual(registry.settingSource('no-such-setting'), { value: undefined, layer: null });
  assert.deepEqual(registry.SETTING_LAYERS.map((l) => l.id), ['block', 'channel-daypart', 'channel', 'daypart', 'era', 'box', 'default']);
  // The value-only wrapper agrees with the explicit rule for every overridable setting.
  for (const e of registry.overridableSettings('channel')) {
    const own = registry.overrideValue(e, block, 'block') ?? registry.overrideValue(e, ch, 'channel');
    assert.deepEqual(registry.settingFor(e.id, where), own !== undefined ? own : registry.boxValue(e, cfg), e.id);
  }
});

// ---------- G4: the effective-settings memo ----------

test('G4: airingSetting follows a generation bump, a replaced config, and never mixes channel objects', async () => {
  const m = await fx.modules();
  const ch = fx.channel(4);
  const cfg = fx.use(m, fx.config({ channels: [ch], stationId: { enabled: true, intervalMinutes: 15 } }));
  assert.equal(m.ib.airingSetting('stationid-interval', ch, null), 15);
  cfg.stationId.intervalMinutes = 25; // an in-place edit, committed through the funnel
  m.state.bumpConfigGeneration();
  assert.equal(m.ib.airingSetting('stationid-interval', ch, null), 25);
  fx.use(m, fx.config({ channels: [ch], stationId: { enabled: true, intervalMinutes: 40 } }));
  assert.equal(m.ib.airingSetting('stationid-interval', ch, null), 40);
  // A proposed copy of the channel (schedule-query's proposeEdit) has its own entry.
  const copy = JSON.parse(JSON.stringify(ch));
  m.registry.writeOverride('stationid-interval', copy, 'channel', 7);
  assert.equal(m.ib.airingSetting('stationid-interval', copy, null), 7);
  assert.equal(m.ib.airingSetting('stationid-interval', ch, null), 40);
});

// ---------- G2: setting commands ----------

test('G2: owner.setSettings writes one setting and undoes to exactly what was there', async () => {
  const { commands, registry } = await fx.modules();
  const cfg = fx.config({ channels: [fx.channel(4, { blocks: [{ id: 'night', trigger: { type: 'dayOfWeek', startHour: 22, endHour: 2, days: [] }, files: [] }] })] });
  const ch = cfg.channels[0];
  const inverse = commands.applyCommand(cfg, { type: 'owner.setSettings', channel: 4, values: { 'stationid-enabled': true, 'commercials-pod-min': 3 } });
  assert.equal(ch.stationIdCadence.enabled, 'on');
  assert.equal(registry.readOverride('commercials-pod-min', ch, 'channel'), 3);
  assert.deepEqual(inverse, [{ type: 'owner.setSettings', channel: 4, values: { 'stationid-enabled': null, 'commercials-pod-min': null } }]);
  commands.applyCommand(cfg, inverse[0]);
  assert.equal(registry.listOverrides(ch, 'channel').length, 0);
  // A block's own value.
  commands.applyCommand(cfg, { type: 'owner.setSettings', channel: 4, block: 'night', values: { 'commercials-pod-min': 1 } });
  assert.equal(registry.readOverride('commercials-pod-min', ch.blocks[0], 'block'), 1);
  assert.deepEqual(commands.commandTouches({ type: 'owner.setSettings', channel: 4, block: 'night', values: { 'commercials-pod-min': 1 } }),
    [`channels/4/blocks/night/${registry.settingById('commercials-pod-min').override.block[0]}`]);
});

test('G2: setting commands check their values and refuse what a LAN client may not change', async () => {
  const { commands, registry } = await fx.modules();
  const cfg = fx.config({ channels: [fx.channel(4)] });
  assert.throws(() => commands.applyCommand(cfg, { type: 'owner.setSettings', channel: 4, values: { 'stationid-enabled': 'maybe' } }), /expected on or off/);
  assert.throws(() => commands.applyCommand(cfg, { type: 'owner.setSettings', channel: 4, values: { 'guide-theme': 'x' } }), /can't be set per channel/);
  assert.throws(() => commands.applyCommand(cfg, { type: 'owner.setSettings', channel: 9, values: { 'commercials-pod-min': 1 } }));
  assert.throws(() => commands.applyCommand(cfg, { type: 'owner.setSettings', channel: 4, block: 'nope', values: { 'commercials-pod-min': 1 } }));
  const entry = registry.settingById('commercials-pod-min');
  assert.equal(commands.commandRemoteDenial({ type: 'owner.setSettings', channel: 4, values: { 'commercials-pod-min': 1 } }), null);
  const was = entry.remote;
  entry.remote = false;
  try {
    assert.match(commands.commandRemoteDenial({ type: 'owner.setSettings', channel: 4, values: { 'commercials-pod-min': 1 } }), /only be changed on the host/);
  } finally {
    if (was === undefined) delete entry.remote; else entry.remote = was;
  }
});

test('G2: owner.clearSettings resets a page and undoes back', async () => {
  const { commands, registry } = await fx.modules();
  const cfg = fx.config({ channels: [fx.channel(4)] });
  const ch = cfg.channels[0];
  commands.applyCommand(cfg, { type: 'owner.setSettings', channel: 4, values: { 'stationid-interval': 20, 'commercials-pod-min': 3 } });
  const home = registry.settingById('stationid-interval').home;
  const inverse = commands.applyCommand(cfg, { type: 'owner.clearSettings', channel: 4, homes: [home] });
  assert.equal(registry.readOverride('stationid-interval', ch, 'channel'), undefined);
  assert.equal(registry.readOverride('commercials-pod-min', ch, 'channel'), 3);
  commands.applyCommand(cfg, inverse[0]);
  assert.equal(registry.readOverride('stationid-interval', ch, 'channel'), 20);
  assert.deepEqual(commands.applyCommand(cfg, { type: 'owner.clearSettings', channel: 4, homes: ['no/such-page'] }), []);
});

// ---------- G5: channel references ----------

test('G5: a renumber carries every reference in CHANNEL_REFS, and only those', async () => {
  const { commands } = await fx.modules();
  const cfg = fx.config({
    channels: [
      fx.channel(4, { blocks: [{ id: 'b', simulcast: 7, trigger: { type: 'dayOfWeek', startHour: 1, endHour: 2, days: [] } }], broadcastHours: { enabled: true, offAir: 'simulcast', offAirChannel: 7 } }),
      fx.channel(7),
    ],
    pool: [fx.ad('a', 30, 'commercial', { channelAffinity: 7 }), fx.ad('b', 30)],
    pinLock: { channels: [7, 4] },
    preemptionWindows: [{ channelNumber: 7, weekday: 1, startHour: 1, startMinute: 0 }],
  });
  cfg.interstitials.flows = [{ id: 'f', channels: [7] }];
  cfg.interstitials.presets = [{ id: 'p', channels: [4, 7] }];
  commands.applyCommand(cfg, { type: 'channel.renumber', from: 7, to: 12 });
  assert.equal(cfg.channels[0].blocks[0].simulcast, 12);
  assert.equal(cfg.channels[0].broadcastHours.offAirChannel, 12);
  assert.equal(cfg.interstitials.pool[0].channelAffinity, 12);
  assert.equal(cfg.interstitials.pool[1].channelAffinity, 'any');
  assert.deepEqual(cfg.pinLock.channels, [12, 4]);
  assert.deepEqual(cfg.interstitials.flows[0].channels, [12]);
  assert.deepEqual(cfg.interstitials.presets[0].channels, [4, 12]);
  assert.equal(cfg.preemptionWindows[0].channelNumber, 12);
  assert.deepEqual(commands.danglingChannelRefs(cfg), []);
  // Every row's holders are reachable (a row that finds nothing in a full config is a typo).
  for (const ref of commands.CHANNEL_REFS) assert.ok(ref.holders(cfg).length, ref.id);
});

test('G5: danglingChannelRefs finds a block carrying a removed channel; unused overnight carry is not dangling', async () => {
  const { commands } = await fx.modules();
  const cfg = fx.config({
    channels: [fx.channel(4, {
      blocks: [{ id: 'b', name: 'Late', simulcast: 9, trigger: { type: 'dayOfWeek', startHour: 1, endHour: 2, days: [] } }],
      broadcastHours: { enabled: true, offAir: 'off', offAirChannel: 9 },
    })],
  });
  const found = commands.danglingChannelRefs(cfg);
  assert.equal(found.length, 1);
  assert.equal(found[0].ref.id, 'block-simulcast');
  assert.equal(found[0].number, 9);
  assert.equal(found[0].owner, 4);
  cfg.channels[0].broadcastHours.offAir = 'simulcast';
  assert.equal(commands.danglingChannelRefs(cfg).length, 2);
});

// ---------- G6: the plan pipeline ----------

test('G6: the plan steps are listed in their airing order', async () => {
  const { ib } = await fx.modules();
  assert.deepEqual(ib.PLAN_CONTRIBUTORS.map((s) => s.id), ['cadence', 'tag-roll', 'up-next', 'between-station-id', 'between-trivia', 'recorded-break']);
  assert.deepEqual(ib.PLAN_POSITION_SHAPERS.map((s) => s.id), ['clamp-to-body', 'first-break', 'edge-snap']);
  assert.deepEqual(ib.PLAN_SHAPERS.map((s) => s.id), ['handpicked-limits', 'ad-cap']);
  // Position shapers: a break in the cold open moves to the first-break minute; one near the end
  // moves onto it.
  const ctx = { bodyEndS: 1300, firstBreakS: 300, edgeS: 20 };
  const place = (atS) => ib.PLAN_POSITION_SHAPERS.reduce((pos, s) => s.at(pos, ctx), atS);
  assert.equal(place(120), 300);
  assert.equal(place(1290), 1300);
  assert.equal(place(5), 300);
  assert.equal(place(9999), 1300);
});

// ---------- G7: indexes ----------

test('G7: channelByNumber and poolEntriesOfType answer from indexes that follow config changes', async () => {
  const m = await fx.modules();
  const cfg = fx.use(m, fx.config({ channels: [fx.channel(4), fx.channel(7)], pool: [fx.ad('a', 30), fx.ad('i', 5, 'adBreakIn'), fx.ad('b', 15)] }));
  assert.equal(m.index.channelByNumber(7), cfg.channels[1]);
  assert.equal(m.index.channelByNumber(99), null);
  assert.deepEqual(m.index.poolEntriesOfType(cfg.interstitials.pool, 'commercial').map((e) => e.id), ['a', 'b']);
  cfg.channels[1].number = 8;
  cfg.interstitials.pool.push(fx.ad('c', 30));
  m.state.bumpConfigGeneration();
  assert.equal(m.index.channelByNumber(7), null);
  assert.equal(m.index.channelByNumber(8), cfg.channels[1]);
  assert.deepEqual(m.index.poolEntriesOfType(cfg.interstitials.pool, 'commercial').map((e) => e.id), ['a', 'b', 'c']);
  // A filtered copy gets its own index.
  const some = cfg.interstitials.pool.filter((e) => e.id !== 'a');
  assert.deepEqual(m.index.poolEntriesOfType(some, 'commercial').map((e) => e.id), ['b', 'c']);
});

// ---------- G10: migrations ----------

test('G10: a v1 config migrates its channels once; the version is stamped; newer configs are recognised', async () => {
  const schema = await fx.load('core/config-schema.js');
  const cfg = { schemaVersion: 1, channels: [fx.channel(4, { shuffle: true }), fx.channel(5, { shuffle: false, playOrder: 'rotation' })] };
  schema.runConfigMigrations(cfg);
  assert.equal(cfg.schemaVersion, schema.CONFIG_SCHEMA_VERSION);
  assert.equal(cfg.channels[0].playOrder, 'shuffle');
  assert.equal('shuffle' in cfg.channels[0], false);
  assert.equal(cfg.channels[1].playOrder, 'rotation');
  // Idempotent.
  const again = JSON.parse(JSON.stringify(cfg.channels[0]));
  schema.migrateChannel(again);
  assert.deepEqual(again, cfg.channels[0]);
  assert.deepEqual(schema.CHANNEL_MIGRATIONS.map((m) => m.id).slice(0, 1), ['shuffle-to-play-order']);
  assert.equal(schema.configIsNewer({ schemaVersion: schema.CONFIG_SCHEMA_VERSION + 1 }), true);
  assert.equal(schema.configIsNewer(cfg), false);
});

// ---------- G11: invariants over generated configs ----------

test('G11: a planned loop is the same length every pass, and a position repeats one loop later', async () => {
  const m = await fx.modules();
  for (let seed = 1; seed <= 40; seed += 1) {
    const cfg = fx.use(m, fx.randomConfig(seed));
    const ch = cfg.channels[0]; // no blocks: a plain loop
    const a = m.schedule.resolveActiveSource(ch, D0 + 3 * HOUR);
    const total = a.files.reduce((s, f) => s + f.duration, 0);
    const b = m.schedule.resolveActiveSource(ch, D0 + 3 * HOUR + total * 1000 * 3);
    assert.deepEqual(b.files.map((f) => f.duration), a.files.map((f) => f.duration), `seed ${seed}`);
    const t = D0 + 5 * HOUR + 123456;
    const p1 = m.schedule.computeSourcePosition(a, t);
    const p2 = m.schedule.computeSourcePosition(a, t + total * 1000);
    assert.equal(p2.file.path, p1.file.path, `seed ${seed}`);
    assert.ok(Math.abs(p2.offset - p1.offset) < 1e-6, `seed ${seed}`);
  }
});

test('G11: every break nextBreakStart finds is one resolveBreakAt sees, and breakEntriesInWindow lists it', async () => {
  const m = await fx.modules();
  for (let seed = 1; seed <= 25; seed += 1) {
    const cfg = fx.use(m, fx.randomConfig(seed));
    for (const ch of cfg.channels) {
      const from = D0 + 13 * HOUR;
      const start = m.ib.nextBreakStart(ch, from, Date.now() + 5000);
      if (!Number.isFinite(start)) continue;
      const brk = m.ib.resolveBreakAt(ch, start);
      assert.ok(brk, `seed ${seed} CH ${ch.number}: a break at its own start`);
      assert.ok(brk.windowStart <= start && start < brk.windowEnd, `seed ${seed} CH ${ch.number}: inside its window`);
      const listed = m.ib.breakEntriesInWindow(ch, from, start + 10 * MIN);
      assert.ok(listed.some((e) => e.isBreak && e.start <= start && start < e.end), `seed ${seed} CH ${ch.number}: listed`);
    }
  }
});

test('G11: renumbering keeps every reference pointing at the same channel', async () => {
  const { commands } = await fx.modules();
  for (let seed = 1; seed <= 20; seed += 1) {
    const cfg = fx.randomConfig(seed);
    cfg.channels[0].blocks = [{ id: 'carry', simulcast: 3, trigger: { type: 'dayOfWeek', startHour: 1, endHour: 2, days: [] } }];
    cfg.interstitials.pool.push(fx.ad('mine', 30, 'commercial', { channelAffinity: 3 }));
    commands.applyCommand(cfg, { type: 'channel.renumber', from: 3, to: 30 });
    commands.applyCommand(cfg, { type: 'channel.swapNumbers', a: 2, b: 30 });
    assert.deepEqual(commands.danglingChannelRefs(cfg), [], `seed ${seed}`);
    // The block that carried the old CH 3 now carries that same channel under its new number.
    const carrier = cfg.channels.find((c) => (c.blocks || []).some((b) => b.id === 'carry'));
    const carried = cfg.channels.find((c) => c.number === carrier.blocks.find((b) => b.id === 'carry').simulcast);
    assert.equal(carried.name, 'CH3', `seed ${seed}`);
  }
});
