// The PROGRAM LOG (docs/design/20 Part D, phase 9, core/program-log.js): programs with where they came
// from, cut into parts by their breaks, each break's spots in order with why each is there, the printed
// text form, and the reasons Air Check reuses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const at = (day, h, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const eps = (n) => Array.from({ length: n }, (_, i) => ({ path: `/tv/Harbor/Harbor.S01E${String(i + 1).padStart(2, '0')}.mkv`, duration: 22 * 60 + 5, title: `Harbor ${i + 1}` }));

async function setup(extra = {}) {
  const m = await fx.modules();
  const log = await fx.load('core/program-log.js');
  const pool = [
    fx.ad('acme', 30, 'commercial', { name: 'Acme Cars', advertiser: 'Acme', category: 'auto' }),
    fx.ad('bolt', 30, 'commercial', { name: 'Bolt Motors', advertiser: 'Bolt', category: 'auto' }),
    fx.ad('star', 30, 'commercial', { name: 'Star Cola', airs: 'handpicked' }),
    fx.ad('plain', 30, 'commercial', { name: 'Plain Soap' }),
  ];
  const ch = { ...fx.channel(9, { anchor: at(7, 0), adsEnabled: true }), ...extra };
  fx.use(m, fx.config({ channels: [ch], pool }));
  return { m, log, ch };
}

test('the log: programs and their source, parts between breaks, spots with reasons, in time order', async () => {
  const { log, ch } = await setup({ grid: { slots: [{ id: 's', label: 'Harbor Nights', days: [], start: '20:00', length: 30, files: eps(6), format: 'sitcom-1990s', rotation: { order: 'inOrder', from: '2026-12-07' } }] } });
  const { rows, truncated } = log.programLog(ch, at(8, 19, 30), at(8, 21));
  assert.equal(truncated, false);
  for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i].startMs >= rows[i - 1].startMs, 'in time order');
  const slot = rows.find((r) => r.kind === 'program' && r.startMs === at(8, 20));
  assert.equal(slot.title, 'Harbor Nights');
  assert.match(slot.detail, /Harbor 2 · NEW/);
  assert.match(slot.reason, /slot, format sitcom-1990s/);
  const loop = rows.find((r) => r.kind === 'program' && r.startMs < at(8, 20));
  assert.equal(loop.reason, 'the channel’s loop');
  // The slot's parts and breaks fill it exactly.
  const inSlot = rows.filter((r) => (r.kind === 'part' || r.kind === 'break') && r.startMs >= at(8, 20) && r.startMs < at(8, 20, 30));
  assert.ok(inSlot.some((r) => r.kind === 'part' && r.title === 'Part 1'));
  assert.ok(inSlot.some((r) => r.kind === 'break'));
  const covered = inSlot.reduce((sum, r) => sum + (r.endMs - r.startMs), 0);
  assert.ok(Math.abs(covered - 30 * 60000) < 2000, `parts and breaks cover the half hour (${covered / 60000} min)`);
  // Every break lists its spots, which add up to it.
  rows.filter((r) => r.kind === 'break').forEach((b) => {
    const spots = rows.filter((r) => r.kind === 'spot' && r.startMs >= b.startMs && r.endMs <= b.endMs);
    assert.ok(spots.length, 'a break has spots');
    assert.equal(spots.reduce((sum, r) => sum + (r.endMs - r.startMs), 0), b.endMs - b.startMs);
  });
  const reasons = rows.filter((r) => r.kind === 'spot').map((r) => `${r.title}: ${r.reason}`);
  assert.ok(reasons.some((r) => r === 'Star Cola: handpicked'), reasons.join(' | '));
  assert.ok(reasons.some((r) => /^Acme Cars: Acme · auto$|^Bolt Motors: Bolt · auto$/.test(r)), reasons.join(' | '));

  const text = log.logText(ch, rows);
  assert.match(text, /^PROGRAM LOG · CH 9/);
  assert.ok(text.includes('\n20:00:00  30:00  Harbor Nights [Harbor 2 · NEW] (slot, format sitcom-1990s)'), text);
  assert.match(text, /\n\d\d:\d\d:\d\d {3}0:30 {6}Star Cola \[Commercial\] \(handpicked\)/);
  assert.ok(!/fitPlaceholder/.test(text), 'placeholders are named');
});

test('reasons: where a program came from, and why a spot is on', async () => {
  const { log } = await setup();
  assert.deepEqual(log.sourceOf(null), { kind: 'loop', name: null, format: null });
  assert.deepEqual(log.sourceOf({ id: 'b1', name: 'Saturday Morning' }), { kind: 'block', name: 'Saturday Morning', format: null });
  assert.deepEqual(log.sourceOf({ grid: 's', label: 'Prime', programFit: { mode: 'on', format: 'drama-1990s' } }), { kind: 'slot', name: 'Prime', format: 'drama-1990s' });
  assert.deepEqual(log.sourceOf({ grid: 'x-1', label: 'Gala', exception: { kind: 'special' } }), { kind: 'special', name: 'Gala', format: null });
  const seg = (entry, extra = {}) => ({ type: 'commercial', entry, ...extra });
  assert.equal(log.spotReason(seg({ id: 'a' }, { traffic: 'swapped' }), null, null), 'traffic: swapped in for separation or a flight');
  assert.equal(log.spotReason(seg({ id: 'a' }, { traffic: 'unsold:psa' }), null, null), 'unsold time: PSA');
  assert.equal(log.spotReason(seg({ generated: true, kind: 'promo' }), null, null), 'generated network promo');
  assert.equal(log.spotReason(seg({ id: 'a', flight: { from: '2026-12-01', to: '2026-12-24' }, position: 'first' }), null, null), 'flight 2026-12-01 to 2026-12-24 · booked first');
  assert.equal(log.spotReason(seg({ id: 'a', airs: 'often' }), null, null), 'airs often');
  assert.equal(log.spotReason({ type: 'bumper', entry: { id: 'b' } }, null, null), 'break shape');
});
