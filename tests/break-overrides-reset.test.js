// A channel's own break settings and putting them back to the box's (docs/design/19 §7): the list the TV menu
// and the channel's BREAKS tab show, and owner.clearSettings over the Breaks pages, one undo step, leaving the
// channel's other own settings alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

test('break overrides: listed, reset to the box, undone', async () => {
  const registry = await fx.load('core/settings-registry.js');
  const commands = await fx.load('core/commands.js');
  const ch = { number: 6, name: 'Six', files: [], maxAdMinutesPerHour: 10, programFit: { mode: 'on', format: 'sitcom-1990s' }, logoBugHideNumber: true };
  const config = { channels: [ch] };
  assert.deepEqual(registry.breakOverrides(ch).map((r) => r.entry.id).sort(), ['commercials-ad-cap', 'program-fit-enabled', 'program-fit-format'], 'the logo setting is not a break setting');
  const inverse = commands.applyCommand(config, { type: 'owner.clearSettings', channel: 6, homes: registry.BREAK_HOMES });
  assert.equal(registry.breakOverrides(ch).length, 0);
  assert.equal(ch.logoBugHideNumber, true, 'other own settings stay');
  assert.equal(ch.maxAdMinutesPerHour, undefined);
  inverse.forEach((cmd) => commands.applyCommand(config, cmd));
  assert.deepEqual(registry.breakOverrides(ch).map((r) => [r.entry.id, r.value]).sort(), [['commercials-ad-cap', 10], ['program-fit-enabled', true], ['program-fit-format', 'sitcom-1990s']].sort());
  assert.ok(registry.BREAK_HOMES.every((h) => h.startsWith('programming/')));
});
