// tv/setup-nav-model.js — the setup screen with a remote: zone exits, the
// Back ladder, number stepping and hint text (docs/design/15 §2–§4).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'tv/setup-nav-model.js')).href);

test('a press at a zone edge goes to the neighbouring zone, or stops', async () => {
  const { zoneExit, SETUP_ZONES, SETUP_ZONE_EXITS } = await load();
  assert.equal(zoneExit('content', 'left'), 'sidebar');
  assert.equal(zoneExit('content', 'up'), 'header');
  assert.equal(zoneExit('content', 'down'), 'status');
  assert.equal(zoneExit('sidebar', 'right'), 'content');
  assert.equal(zoneExit('header', 'down'), 'content');
  assert.equal(zoneExit('status', 'up'), 'content');
  // The sidebar is the left edge of the screen: ◀ and ▲▼ past its ends stop there.
  assert.equal(zoneExit('sidebar', 'left'), null);
  assert.equal(zoneExit('sidebar', 'up'), null);
  assert.equal(zoneExit('content', 'right'), null);
  assert.equal(zoneExit('nowhere', 'left'), null);
  // Every exit leads to a real zone, and every zone can reach the sidebar in at most two exits.
  for (const zone of SETUP_ZONES) {
    for (const target of Object.values(SETUP_ZONE_EXITS[zone])) assert.ok(SETUP_ZONES.includes(target), `${zone} → ${target}`);
    const one = Object.values(SETUP_ZONE_EXITS[zone]);
    const two = one.flatMap((z) => Object.values(SETUP_ZONE_EXITS[z]));
    assert.ok(zone === 'sidebar' || one.includes('sidebar') || two.includes('sidebar'), zone);
  }
});

test('Back climbs one rung at a time: menu, row, sidebar, live TV', async () => {
  const { backStep } = await load();
  assert.equal(backStep({ popup: true, inDetail: true, zone: 'content' }), 'popup');
  assert.equal(backStep({ inDetail: true, zone: 'content' }), 'row');
  assert.equal(backStep({ zone: 'content' }), 'sidebar');
  assert.equal(backStep({ zone: 'header' }), 'sidebar');
  assert.equal(backStep({ zone: 'status' }), 'sidebar');
  assert.equal(backStep({ zone: 'sidebar' }), 'leave');
  assert.equal(backStep({}), 'leave');
  assert.equal(backStep(), 'leave');
});

test('a number box steps on its grid and stays in range', async () => {
  const { stepInputValue } = await load();
  assert.equal(stepInputValue('10', 1, { min: '0', max: '20', step: '5' }), 15);
  assert.equal(stepInputValue('20', 1, { min: '0', max: '20', step: '5' }), 20);
  assert.equal(stepInputValue('0', -1, { min: '0', max: '20', step: '5' }), 0);
  // Off the grid: back onto it, then one step.
  assert.equal(stepInputValue('12', 1, { min: '0', step: '5' }), 15);
  assert.equal(stepInputValue('12', -1, { min: '0', step: '5' }), 5);
  // Decimal steps without float noise.
  assert.equal(stepInputValue('0.8', 1, { min: '0.2', max: '3', step: '0.1' }), 0.9);
  assert.equal(stepInputValue('0.3', -1, { min: '0.2', max: '3', step: '0.1' }), 0.2);
  // Blank attributes are open; a blank or unreadable value starts from min (or 0).
  assert.equal(stepInputValue('7', 1, { min: '', max: '', step: '' }), 8);
  assert.equal(stepInputValue('', 1, { min: '3', step: '1' }), 4);
  assert.equal(stepInputValue('abc', -1, {}), -1);
  assert.equal(stepInputValue('5', 0, { step: '2' }), 6);
});

test('the hint line names what the remote does on the focused control', async () => {
  const { setupHint } = await load();
  assert.match(setupHint('change'), /◀ ▶ CHANGE/);
  assert.match(setupHint('select'), /OK NEXT/);
  assert.match(setupHint('text'), /OK TYPE/);
  assert.match(setupHint('toggle'), /OK SWITCH/);
  assert.match(setupHint('section'), /BACK TO TV/);
  assert.match(setupHint('row'), /MENU OPTIONS/);
  assert.match(setupHint('menu'), /BACK CLOSE/);
  assert.equal(setupHint('anything'), setupHint('other'));
  assert.match(setupHint('other'), /CH ▲▼ PAGE/);
});

test('a date-and-time box steps by day, hour and a 5-minute grid, inside its range', async () => {
  const { stepDateTimeValue, toDateTimeLocal } = await load();
  assert.equal(stepDateTimeValue('2026-11-29T22:15', 'day', 1), '2026-11-30T22:15');
  assert.equal(stepDateTimeValue('2026-11-30T22:15', 'day', 1), '2026-12-01T22:15');
  assert.equal(stepDateTimeValue('2026-12-31T23:00', 'hour', 1), '2027-01-01T00:00');
  assert.equal(stepDateTimeValue('2026-11-29T22:15', 'minute', 1), '2026-11-29T22:20');
  assert.equal(stepDateTimeValue('2026-11-29T22:15', 'minute', -1), '2026-11-29T22:10');
  // Off the grid: ▶ goes to the next mark, ◀ snaps down to the one below.
  assert.equal(stepDateTimeValue('2026-11-29T22:17', 'minute', 1), '2026-11-29T22:20');
  assert.equal(stepDateTimeValue('2026-11-29T22:17', 'minute', -1), '2026-11-29T22:15');
  assert.equal(stepDateTimeValue('2026-11-29T23:55', 'minute', 1), '2026-11-30T00:00');
  // Clamped to min / max.
  assert.equal(stepDateTimeValue('2026-11-29T22:15', 'day', -1, { min: '2026-11-29T00:00' }), '2026-11-29T00:00');
  assert.equal(stepDateTimeValue('2026-11-29T22:15', 'day', 1, { max: '2026-11-30T12:00' }), '2026-11-30T12:00');
  // Unreadable values come back unchanged.
  assert.equal(stepDateTimeValue('', 'day', 1), '');
  assert.equal(stepDateTimeValue('nonsense', 'hour', 1), 'nonsense');
  assert.equal(toDateTimeLocal(new Date(2026, 0, 5, 7, 3)), '2026-01-05T07:03');
});

test('long dropdowns and colour choices are set up for a remote', async () => {
  const { LONG_SELECT, PICKER_SWATCHES, setupHint } = await load();
  assert.ok(LONG_SELECT >= 4 && LONG_SELECT <= 10);
  assert.equal(new Set(PICKER_SWATCHES).size, PICKER_SWATCHES.length);
  PICKER_SWATCHES.forEach((c) => assert.match(c, /^#[0-9a-f]{6}$/));
  // Six columns in the swatch grid: whole rows.
  assert.equal(PICKER_SWATCHES.length % 6, 0);
  assert.match(setupHint('list'), /OK LIST/);
  assert.match(setupHint('pick'), /OK CHOOSE/);
});

test('date and time boxes go through the picker in their own formats (docs/design/22 §10)', async () => {
  const { DATE_INPUT_FIELDS, toPickerValue, fromPickerValue } = await load();
  const now = new Date(2026, 11, 9, 21, 35);
  assert.deepEqual([...DATE_INPUT_FIELDS.date], ['day']);
  assert.deepEqual([...DATE_INPUT_FIELDS.time], ['hour', 'minute']);
  assert.equal(toPickerValue('date', '2026-10-31', now), '2026-10-31T00:00');
  assert.equal(toPickerValue('date', '', now), '2026-12-09T00:00', 'a blank date starts today');
  assert.equal(toPickerValue('time', '18:30', now), '2026-12-09T18:30');
  assert.equal(toPickerValue('time', '', now), '2026-12-09T21:35');
  assert.equal(toPickerValue('datetime-local', '2026-01-02T03:04', now), '2026-01-02T03:04');
  assert.equal(fromPickerValue('date', '2026-11-01T00:00'), '2026-11-01');
  assert.equal(fromPickerValue('time', '2026-12-09T06:05'), '06:05');
  assert.equal(fromPickerValue('datetime-local', '2026-12-09T06:05'), '2026-12-09T06:05');
  assert.equal(fromPickerValue('date', null), null, 'cancel leaves the box alone');
});
