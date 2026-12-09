// The sign-off sequence (docs/design/19 §9, core/interstitials.js signOffSequence): the classic sequence's parts end
// exactly at the broadcast day's end, the anthem step closes up when the pool has none, sign-on mirrors it after
// the start hour, a channel can choose its own, and the plain card (the default) is unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const at = (day, h, m = 0, s = 0) => new Date(2026, 11, day, h, m, s, 0).getTime();
const hours = { enabled: true, startHour: 6, endHour: 2 }; // on the air 6 a.m. to 2 a.m.

async function setup(stationId = {}, pool = []) {
  const m = await fx.modules();
  const ch = fx.channel(9, { anchor: at(7, 0), broadcastHours: hours });
  fx.use(m, fx.config({ channels: [ch], pool, stationId }));
  return { m, ch };
}

test('the classic sign-off: message, anthem, test pattern with its tone, ending exactly at 2 a.m.', async () => {
  const { m, ch } = await setup({ signOffStyle: 'classic', signOffPatternMinutes: 3, signOffTonePitch: 1500, signOffToneLevel: 'loud' }, [fx.ad('anthem-1', 95, 'anthem')]);
  const end = at(9, 2);
  const seq = m.ib.signOffSequence(ch, null, end, 'signOff');
  assert.deepEqual(seq.map((x) => [x.phase, (x.windowEnd - x.windowStart) / 1000]), [['message', 10], ['anthem', 95], ['pattern', 180]]);
  assert.equal(seq[seq.length - 1].windowEnd, end, 'ends exactly at the boundary');
  for (let i = 1; i < seq.length; i += 1) assert.equal(seq[i].windowStart, seq[i - 1].windowEnd, 'back to back');
  assert.deepEqual(seq[2].tone, { pitch: 1500, gain: 0.251 });
  assert.equal(seq[1].entry.id, 'anthem-1');
  // The break lookup finds each part, and the scan reaches the first.
  assert.equal(m.ib.resolveBreakAt(ch, seq[0].windowStart + 2000).phase, 'message');
  assert.equal(m.ib.resolveBreakAt(ch, seq[1].windowStart + 2000).entry.id, 'anthem-1');
  assert.equal(m.ib.resolveBreakAt(ch, end - 1000).phase, 'pattern');
  assert.equal(m.ib.nextBreakStart(ch, seq[0].windowStart - 30000), seq[0].windowStart);
});

test('no anthem in the pool: the rest closes up; no tone when it is off; goodnight is the message alone', async () => {
  const end = at(9, 2);
  let { m, ch } = await setup({ signOffStyle: 'classic', signOffPatternMinutes: 2, signOffTone: false });
  let seq = m.ib.signOffSequence(ch, null, end, 'signOff');
  assert.deepEqual(seq.map((x) => x.phase), ['message', 'pattern']);
  assert.equal(seq[1].tone, undefined);
  assert.equal(seq[1].windowEnd, end);
  ({ m, ch } = await setup({ signOffStyle: 'goodnight' }, [fx.ad('anthem-1', 95, 'anthem')]));
  seq = m.ib.signOffSequence(ch, null, end, 'signOff');
  assert.deepEqual(seq.map((x) => [x.phase, x.windowStart, x.windowEnd]), [['message', end - 10000, end]]);
});

test('sign-on mirrors it after the start hour; a channel can choose its own; the card is unchanged', async () => {
  let { m, ch } = await setup({ signOnStyle: 'classic', signOffPatternMinutes: 1 }, [fx.ad('anthem-1', 60, 'anthem')]);
  const start = at(9, 6);
  const seq = m.ib.signOffSequence(ch, null, start, 'signOn');
  assert.deepEqual(seq.map((x) => [x.phase, (x.windowStart - start) / 1000]), [['pattern', 0], ['anthem', 60], ['message', 120]]);
  assert.equal(m.ib.resolveBreakAt(ch, start + 61000).phase, 'anthem');
  assert.equal(m.ib.signOffSequence(ch, null, at(9, 2), 'signOff'), null, 'sign-off is still the card');

  ({ m, ch } = await setup());
  assert.equal(m.ib.signOffSequence(ch, null, at(9, 2), 'signOff'), null);
  const card = m.ib.resolveBreakAt(ch, at(9, 1, 59, 50));
  assert.deepEqual([card.type, card.windowEnd - card.windowStart, card.phase], ['signOff', 20000, undefined], 'the plain card as before');

  const own = { ...ch, signOffStyle: 'goodnight' };
  assert.deepEqual(m.ib.signOffSequence(own, null, at(9, 2), 'signOff').map((x) => x.phase), ['message'], 'a channel’s own choice');
});

test('your own media, in order: the channel’s Sign-off clips by ORDER IN SEQUENCE, then the pattern; sign-on keeps the clips’ order', async () => {
  const pool = [
    fx.ad('later', 40, 'signOff', { channelAffinity: 9, sequenceOrder: 2 }),
    fx.ad('first', 30, 'signOff', { channelAffinity: 9, sequenceOrder: 1 }),
    fx.ad('unordered', 20, 'signOff', { channelAffinity: 9 }),
    fx.ad('elsewhere', 25, 'signOff', { channelAffinity: 4 }),
    fx.ad('on-a', 15, 'signOn', { channelAffinity: 9, sequenceOrder: 1 }),
    fx.ad('on-b', 25, 'signOn', { channelAffinity: 9, sequenceOrder: 2 }),
  ];
  const { m, ch } = await setup({ signOffStyle: 'media', signOnStyle: 'media', signOffPatternMinutes: 1 }, pool);
  const end = at(9, 2);
  const seq = m.ib.signOffSequence(ch, null, end, 'signOff');
  assert.deepEqual(seq.map((x) => [x.phase, x.entry && x.entry.id, (x.windowEnd - x.windowStart) / 1000]), [['clip', 'first', 30], ['clip', 'later', 40], ['clip', 'unordered', 20], ['pattern', null, 60]]);
  assert.equal(seq[seq.length - 1].windowEnd, end);
  const on = m.ib.signOffSequence(ch, null, at(9, 6), 'signOn');
  assert.deepEqual(on.map((x) => [x.phase, x.entry && x.entry.id]), [['pattern', null], ['clip', 'on-a'], ['clip', 'on-b']]);
  assert.equal(m.ib.resolveBreakAt(ch, seq[1].windowStart + 1000).entry.id, 'later');
  // With no clips of its own, the closing message stands in.
  const bare = await setup({ signOffStyle: 'media', signOffPatternMinutes: 0 });
  assert.deepEqual(bare.m.ib.signOffSequence(bare.ch, null, end, 'signOff').map((x) => x.phase), ['message']);
});
