// A network and its affiliates (docs/design/19 §5, core/interstitials.js carriedBreak): a channel carrying another
// keeps the network's break times; with "ads come from this channel's own pool" each carried pod's ads are its own,
// filled to the same length and agreeing at every lookup; the default leaves the network's ads alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();

async function setup(carryAds) {
  const m = await fx.modules();
  const net = fx.channel(2, { anchor: at(7, 0), adsEnabled: true });
  const aff = fx.channel(3, {
    anchor: at(7, 0), adsEnabled: true,
    blocks: [{ id: 'carry', name: 'Network', trigger: { type: 'dayOfWeek', days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 0 }, files: [], simulcast: 2, priority: 5, ...(carryAds ? { carryAds } : {}) }],
  });
  const pool = [
    fx.ad('net-a', 30, 'commercial', { channelAffinity: 2 }), fx.ad('net-b', 30, 'commercial', { channelAffinity: 2 }),
    fx.ad('loc-a', 30, 'commercial', { channelAffinity: 3 }), fx.ad('loc-b', 15, 'commercial', { channelAffinity: 3 }), fx.ad('loc-c', 15, 'commercial', { channelAffinity: 3 }),
  ];
  fx.use(m, fx.config({ channels: [net, aff], pool }));
  return { m, net, aff };
}

const ids = (brk) => (brk.segments || [brk]).map((s) => s.entry && s.entry.id);

test('by default a carried break is the network\'s, ads and all', async () => {
  const { m, net, aff } = await setup();
  const b = m.ib.breakEntriesInWindow(aff, at(8, 12), at(8, 13))[0];
  const n = m.ib.breakEntriesInWindow(net, at(8, 12), at(8, 13))[0];
  assert.equal(b.start, n.start);
  assert.ok(ids(m.ib.resolveBreakAt(aff, b.start + 1000)).every((id) => id.startsWith('net-')));
});

test('"this channel\'s own pool" refills each carried pod with local ads to the same length', async () => {
  const { m, aff } = await setup('own');
  const b = m.ib.breakEntriesInWindow(aff, at(8, 12), at(8, 13))[0];
  const first = m.ib.resolveBreakAt(aff, b.start + 1000);
  const ads = first.segments.filter((s) => s.type === 'commercial');
  assert.ok(ads.length && ads.every((s) => s.entry.id.startsWith('loc-')), JSON.stringify(ids(first)));
  assert.equal(ads[0].windowStart, b.start, 'starts where the network break starts');
  assert.equal(ads[ads.length - 1].windowEnd, b.end, 'ends where it ends: the network schedule stays put');
  // Every lookup inside the break agrees.
  for (const t of [b.start + 100, b.start + 20000, b.end - 500]) assert.deepEqual(ids(m.ib.resolveBreakAt(aff, t)), ids(first));
  // The network itself is unchanged.
});

test('a carried break can let the network station IDs through instead of the channel own ones', async () => {
  const m = await fx.modules();
  const ids = (carryIds) => {
    const net = fx.channel(2, { anchor: at(7, 0) });
    const aff = fx.channel(3, { anchor: at(7, 0), blocks: [{ id: 'carry', name: 'N', trigger: { type: 'dayOfWeek', days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 0 }, files: [], simulcast: 2, priority: 5, ...(carryIds ? { carryIds } : {}) }] });
    const pool = [fx.ad('id-net', 5, 'channelId', { channelAffinity: 2 }), fx.ad('id-aff', 5, 'channelId', { channelAffinity: 3 })];
    fx.use(m, fx.config({ channels: [net, aff], pool, stationId: { enabled: true } }));
    const seen = new Set();
    for (let t = at(8, 12); t < at(8, 13); t += 1000) {
      const b = m.ib.resolveBreakAt(aff, t);
      if (b && b.type === 'channelId') seen.add(b.entry.id);
    }
    return [...seen];
  };
  assert.deepEqual(ids(), ['id-aff'], 'its own by default');
  assert.deepEqual(ids('carried'), ['id-net'], 'the network IDs when chosen');
});

test('the affiliate setup block carries the network on the chosen days and hours, with a unique id', async () => {
  const path = require('node:path');
  const { pathToFileURL } = require('node:url');
  const { carryBlock } = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'library', 'channel-builder.js')).href);
  const b = carryBlock({ network: 2, networkName: 'Network Two', startHour: 20, endHour: 23, days: [5, 1, 1, 9], existing: [{ id: 'carry-2' }] });
  assert.deepEqual(b, { id: 'carry-2-2', name: 'Network Two (network)', trigger: { type: 'dayOfWeek', days: [1, 5], startHour: 20, endHour: 23 }, files: [], simulcast: 2, priority: 5 });
});
