// The MCP server (docs/design/21): the stdio protocol, each tool's argument checking, the tools
// against a synthetic box, and the loopback bridge's gates (pairing scopes, the writes switch, the
// MCP command list and the LAN remote deny-list it sits on top of).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { createProtocolHandler, PROTOCOL_VERSIONS } = require('../main/mcp/protocol');
const { TOOLS, listTools, callTool, validateArgs, createToolContext, parseTime } = require('../main/mcp/tools');
const { startMcpBridge, mcpCommandDenial, mcpLibraryDenial, mcpSwitches, connectCommand } = require('../main/mcp/bridge');
const { createLanAccess } = require('../main/lan/security');
const { createConfigHost, REMOTE_DENIED_SETTINGS } = require('../main/config/host');

const commandsUrl = pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'core/commands.js')).href;
const tool = (name) => TOOLS.find((t) => t.name === name);

// ---------- Argument checking, per tool ----------

// For each tool: arguments that must pass, and ones that must be refused (with a word of the reason).
const CASES = {
  pair: { ok: [{ code: '1234 5678' }], bad: [[{}, 'code is required'], [{ code: 'abc' }, 'expected form'], [{ code: '12345678', x: 1 }, 'not an argument']] },
  box_status: { ok: [{}], bad: [[{ verbose: true }, 'not an argument']] },
  list_channels: { ok: [{}, { text: 'news' }], bad: [[{ text: 5 }, 'must be text']] },
  whats_on: { ok: [{}, { channel: 5, at: '2026-12-09T20:00' }, { at: 1700000000000 }], bad: [[{ channel: 5.5 }, 'whole number'], [{ at: true }, 'text or a number']] },
  get_schedule: { ok: [{ channel: 5 }, { channel: 5, hours: 48, breaks: true }], bad: [[{}, 'channel is required'], [{ channel: 5, hours: 500 }, 'at most 168'], [{ channel: -1 }, 'at least 0']] },
  get_guide: { ok: [{}, { hours: 6, channels: [2, 5] }], bad: [[{ hours: 13 }, 'at most 12'], [{ channels: ['5'] }, 'whole number']] },
  get_grid: { ok: [{ channel: 5 }], bad: [[{}, 'channel is required'], [{ channel: 5, airings: 50 }, 'at most 20']] },
  search_library: { ok: [{ text: 'cheers' }, { where: { kind: 'episode' }, limit: 10 }], bad: [[{ limit: 0 }, 'at least 1'], [{ where: [] }, 'must be an object']] },
  list_series: { ok: [{}], bad: [[{ text: 1 }, 'must be text']] },
  list_formats: { ok: [{}], bad: [[{ id: 'x' }, 'not an argument']] },
  list_dayparts: { ok: [{}, { channel: 3 }], bad: [[{ channel: 'three' }, 'whole number']] },
  list_ads: { ok: [{ type: 'commercial', limit: 5 }], bad: [[{ limit: 1000 }, 'at most 500']] },
  list_settings: { ok: [{ text: 'crt' }], bad: [[{ text: 'x'.repeat(81) }, 'longer than']] },
  get_channel: { ok: [{ channel: 5 }], bad: [[{}, 'channel is required']] },
  explain_airing: { ok: [{ channel: 5 }, { channel: 5, at: 'now' }], bad: [[{ at: 'now' }, 'channel is required']] },
  find_airings: { ok: [{ text: 'office', days: 3 }], bad: [[{}, 'text is required'], [{ text: 'a' }, 'too short'], [{ text: 'office', days: 8 }, 'at most 7']] },
  get_setting: { ok: [{ id: 'crt-enabled' }, { id: 'commercials-weights', channel: 5, block: 'b1', at: 'now' }], bad: [[{}, 'id is required'], [{ id: 'x', block: 5 }, 'must be text']] },
  list_saved_queries: { ok: [{}], bad: [[{ all: true }, 'not an argument']] },
  preview_grid_slot: { ok: [{ channel: 5, days: [1], start: '16:00', length: 30, program: 'Show', daysAhead: 3 }], bad: [[{ channel: 5, days: [1], start: '16:00', length: 30, daysAhead: 9 }, 'at most 7'], [{ channel: 5, days: [1], start: '16:00' }, 'length is required']] },
  update_grid_slot: { ok: [{ channel: 5, slot: 'slot-1', format: '', perAiring: 0 }], bad: [[{ channel: 5, slot: 'slot-1', perAiring: -1 }, 'at least 0'], [{ channel: 5, slot: 'slot-1', order: 'backwards' }, 'one of']] },
  set_channel_setting: { ok: [{ channel: 5, id: 'commercials-weights', value: null }, { channel: 5, block: 'b1', id: 'commercials-weights', value: true }], bad: [[{ channel: 5, id: 'commercials-weights' }, 'value is required'], [{ id: 'commercials-weights', value: true }, 'channel is required']] },
  get_program_log: { ok: [{ channel: 5 }, { channel: 5, hours: 3, text: true }], bad: [[{ channel: 5, hours: 25 }, 'at most 24'], [{}, 'channel is required']] },
  book_exception: {
    ok: [{ channel: 5, kind: 'special', date: '2026-12-10', start: '20:00', length: 60, program: 'Show', overrun: 15 }, { channel: 5, kind: 'stunt', date: '2026-12-10', start: '20:00', length: 60, parts: [{ program: 'Show', length: 30 }] }],
    bad: [[{ channel: 5, kind: 'stunt night', date: '2026-12-10', start: '20:00', length: 60 }, 'one of'], [{ channel: 5, kind: 'stunt', date: '2026-12-10', start: '20:00', length: 60, parts: [{ program: 'Show' }] }, 'length is required'], [{ channel: 5, kind: 'special', date: 'tomorrow', start: '20:00', length: 60 }, 'expected form'], [{ channel: 5, kind: 'special', date: '2026-12-10', start: '20:00', length: 60, overrun: 300 }, 'at most 240']],
  },
  remove_exception: { ok: [{ channel: 5, exception: 'x-1' }], bad: [[{ channel: 5 }, 'exception is required']] },
  set_block_schedule: { ok: [{ channel: 5, block: 'b1', days: [1, 2], startHour: 6, endHour: 9 }], bad: [[{ channel: 5, block: 'b1', startHour: 24, endHour: 2 }, 'at most 23'], [{ channel: 5 }, 'block is required']] },
  set_ad_traffic: { ok: [{ id: 'ad-1', category: 'auto', flight: { from: '2026-12-01', to: '2026-12-24' }, position: null }], bad: [[{ id: 'ad-1', position: 'middle' }, 'one of'], [{ id: 'ad-1', flight: { from: 'soon' } }, 'expected form'], [{ id: 'ad-1', price: 5 }, 'not an argument']] },
  update_library_items: { ok: [{ ids: ['a'], addTags: ['holiday'] }], bad: [[{ ids: [] }, 'at least 1'], [{ ids: ['a'], series: { network: 'x' } }, 'not an argument']] },
  tune: { ok: [{ channel: 4 }], bad: [[{}, 'channel is required'], [{ channel: '4' }, 'whole number']] },
  book_grid_slot: {
    ok: [{ channel: 5, days: [1, 2, 3, 4, 5], start: '16:00', length: 30, program: 'Show' }],
    bad: [
      [{ channel: 5, days: [1], start: '16:00' }, 'length is required'],
      [{ channel: 5, days: [], start: '16:00', length: 30 }, 'at least 1'],
      [{ channel: 5, days: [7], start: '16:00', length: 30 }, 'at most 6'],
      [{ channel: 5, days: [1, 1], start: '16:00', length: 30 }, 'repeats'],
      [{ channel: 5, days: [1], start: '4pm', length: 30 }, 'expected form'],
      [{ channel: 5, days: [1], start: '16:00', length: 2 }, 'at least 5'],
      [{ channel: 5, days: [1], start: '16:00', length: 30, order: 'random' }, 'one of'],
      [{ channel: 5, days: [1], start: '16:00', length: 30, from: '12/09/2026' }, 'expected form'],
    ],
  },
  move_grid_slot: { ok: [{ channel: 5, slot: 'slot-1', start: '17:30' }], bad: [[{ channel: 5 }, 'slot is required'], [{ channel: 5, slot: '' }, 'too short']] },
  remove_grid_slot: { ok: [{ channel: 5, slot: 'slot-1' }], bad: [[{ slot: 'slot-1' }, 'channel is required']] },
  set_setting: { ok: [{ id: 'crt-enabled', value: false }, { id: 'volume', value: null }], bad: [[{ id: 'crt-enabled' }, 'value is required'], [{ id: 'CRT!', value: 1 }, 'expected form'], [{ id: 'x', value: { a: 1 } }, 'must be text']] },
};

test('every tool has argument cases, and every tool\'s schema is checked', () => {
  assert.deepEqual(Object.keys(CASES).sort(), TOOLS.map((t) => t.name).sort());
  for (const [name, { ok, bad }] of Object.entries(CASES)) {
    for (const args of ok) assert.equal(validateArgs(tool(name), args), null, `${name} accepts ${JSON.stringify(args)}`);
    for (const [args, why] of bad) {
      const problem = validateArgs(tool(name), args);
      assert.ok(problem && problem.includes(why), `${name} refuses ${JSON.stringify(args)} (${why}); said: ${problem}`);
    }
  }
  assert.equal(validateArgs(tool('box_status'), null), 'arguments must be an object');
});

test('tools/list describes every tool with a closed object schema and hints', () => {
  for (const t of listTools()) {
    assert.ok(t.name && t.title && t.description, t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(t.inputSchema.additionalProperties, false, `${t.name} refuses unknown arguments`);
    const write = tool(t.name).write === true;
    assert.equal(t.annotations.readOnlyHint, !write && t.name !== 'pair', `${t.name} read-only hint`);
  }
});

test('times: ISO with and without an offset, dates at local midnight, epoch ms, now', () => {
  const now = 1765300000000;
  assert.equal(parseTime(undefined, now), now);
  assert.equal(parseTime('now', now), now);
  assert.equal(parseTime(42, now), 42);
  assert.equal(parseTime('2026-12-09', now), new Date(2026, 11, 9).getTime());
  assert.equal(parseTime('2026-12-09T20:00', now), new Date(2026, 11, 9, 20, 0).getTime());
  assert.equal(parseTime('2026-12-09T20:00:00Z', now), Date.UTC(2026, 11, 9, 20));
  assert.throws(() => parseTime('tonight', now), /not a time/);
});

// ---------- The protocol ----------

test('protocol: initialize negotiates the version, notifications get no reply, errors are typed', async () => {
  const handler = createProtocolHandler({
    serverInfo: { name: 'reruntv', version: '1' },
    listTools: () => [{ name: 'x' }],
    callTool: async (name) => { if (name === 'boom') throw new Error('kaput'); return { content: [{ type: 'text', text: 'ok' }] }; },
  });
  const init = await handler.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  const future = await handler.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
  assert.equal(future.result.protocolVersion, PROTOCOL_VERSIONS[0]);
  assert.equal(await handler.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await handler.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).result, { tools: [{ name: 'x' }] });
  assert.equal((await handler.handle({ jsonrpc: '2.0', id: 4, method: 'resources/list' })).error.code, -32601);
  assert.equal((await handler.handle({ jsonrpc: '1.0', id: 5, method: 'ping' })).error.code, -32600);
  const boom = await handler.handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'boom', arguments: {} } });
  assert.equal(boom.result.isError, true);
  assert.match(boom.result.content[0].text, /kaput/);
});

// ---------- The tools, against a synthetic box ----------

const SHOW = 'C:\\TV\\Show';
function boxConfig() {
  const anchor = new Date(2026, 0, 5).getTime();
  return {
    network: { mcpEnabled: true, mcpWrites: false },
    commercials: { timing: 'interval', intervalMinutes: 10 },
    interstitials: {
      pool: [
        { id: 'ad-1', type: 'commercial', channelAffinity: 'any', advertiser: 'Acme Cars', category: 'auto', dayparts: ['prime'], file: { path: 'C:\\Ads\\acme.mp4', duration: 30 } },
        { id: 'bump-1', type: 'bumper', channelAffinity: 'any', file: { path: 'C:\\Ads\\bump.mp4', duration: 5 } },
      ],
      presets: [],
      flows: [],
    },
    channels: [{
      number: 5,
      name: 'REWIND',
      anchor,
      adsEnabled: false,
      blocks: [],
      folders: [],
      files: [1, 2, 3, 4].map((n) => ({ path: `${SHOW}\\e${n}.mp4`, duration: 1320, title: `Episode ${n}` })),
    }],
  };
}

// A stand-in for the bridge: answers the routes the tools use from an in-memory config, applying
// command batches with the real command layer.
async function fakeBox({ writes = false, scope = 'control' } = {}) {
  const commands = await import(commandsUrl);
  const box = { config: boxConfig(), revision: 1, sent: [], tuned: [] };
  box.config.network.mcpWrites = writes;
  const client = {
    get: async (route) => {
      if (route === '/api/mcp/state') return { revision: box.revision, writes: box.config.network.mcpWrites, scope, box: { number: 5, powered: true } };
      if (route === '/api/mcp/config') return { revision: box.revision, config: JSON.parse(JSON.stringify(box.config)) };
      throw new Error(`unexpected GET ${route}`);
    },
    post: async (route, body) => {
      if (route === '/api/mcp/commands') {
        box.sent.push(body);
        body.commands.forEach((cmd) => commands.applyCommand(box.config, cmd));
        box.revision += 1;
        return { ok: true, revision: box.revision };
      }
      if (route === '/api/mcp/tune') { box.tuned.push(body.channel); return { ok: true }; }
      if (route === '/api/mcp/library/applyItemUpdates') { box.libraryUpdates = (box.libraryUpdates || []).concat(body.updates); return { ok: true, result: { changed: body.updates.length } }; }
      if (route === '/api/mcp/library/getIndex') {
        return { ok: true, result: { items: { a: { id: 'a', ref: `${SHOW}\\e1.mp4`, kind: 'episode', title: 'Pilot', series: { name: 'Show', season: 1, episode: 1 } }, b: { id: 'b', ref: 'C:\\Ads\\acme.mp4', kind: 'commercial', title: 'Acme' } }, series: {}, queries: { q1: { id: 'q1', name: 'Episodes', where: { kind: 'episode' } } }, presets: { p1: { id: 'p1', name: 'Sitcom night' } } } };
      }
      throw new Error(`unexpected POST ${route}`);
    },
    pair: async () => ({ scope }),
  };
  return { box, ctx: createToolContext(client) };
}

const run = async (ctx, name, args) => {
  const result = await callTool(ctx, name, args);
  return { error: result.isError ? result.content[0].text : null, value: result.isError ? null : JSON.parse(result.content[0].text) };
};

test('read tools: lineup, what is on, schedule, guide, grid, library, ads, formats, dayparts, settings', async () => {
  const { ctx } = await fakeBox();
  const at = new Date(2026, 11, 9, 20, 5).getTime();
  assert.deepEqual((await run(ctx, 'list_channels', {})).value, [{ number: 5, name: 'REWIND', files: 4, blocks: 0, gridSlots: 0 }]);

  const on = (await run(ctx, 'whats_on', { channel: 5, at })).value;
  assert.equal(on.channels.length, 1);
  assert.match(on.channels[0].now.title, /^Episode \d$/);
  assert.ok(on.channels[0].next);

  const sched = (await run(ctx, 'get_schedule', { channel: 5, from: at, hours: 2 })).value;
  assert.ok(sched.programs.length >= 5 && sched.programs.every((p) => p.minutes === 22));
  assert.equal((await run(ctx, 'get_schedule', { channel: 5, from: at, hours: 1, to: at - 1 })).error, 'to must be after from');
  assert.match((await run(ctx, 'get_schedule', { channel: 9 })).error, /no channel 9/);

  const guide = (await run(ctx, 'get_guide', { from: at, hours: 1 })).value;
  assert.equal(guide.channels[0].channel, 5);

  const grid = (await run(ctx, 'get_grid', { channel: 5 })).value;
  assert.deepEqual(grid.slots, []);
  assert.equal(grid.programs.length, 1);
  assert.equal(grid.programs[0].program, 'Show');

  const lib = (await run(ctx, 'search_library', { kind: 'episode' })).value;
  assert.deepEqual(lib.items.map((i) => i.id), ['a']);
  assert.match((await run(ctx, 'search_library', { where: { kind: { nope: 1 } } })).error, /./);
  assert.deepEqual((await run(ctx, 'list_series', {})).value, [{ name: 'Show', items: 1 }]);

  const ads = (await run(ctx, 'list_ads', { type: 'commercial' })).value;
  assert.equal(ads.total, 1);
  assert.equal(ads.ads[0].advertiser, 'Acme Cars');
  assert.deepEqual(ads.ads[0].dayparts, ['prime']);

  assert.ok((await run(ctx, 'list_formats', {})).value.some((f) => f.id === 'sitcom-1990s' && f.builtIn));
  assert.ok((await run(ctx, 'list_dayparts', {})).value.some((d) => d.id === 'prime' && d.start === '20:00'));
  const settings = (await run(ctx, 'list_settings', {})).value;
  assert.ok(settings.length > 10);
  assert.ok(!settings.some((s) => /^mcp-|^viewer-/.test(s.id)), 'host-only settings are not offered');
});

test('write tools are refused while changes are switched off, and send nothing', async () => {
  const { box, ctx } = await fakeBox({ writes: false });
  for (const [name, args] of [['tune', { channel: 5 }], ['book_grid_slot', { channel: 5, days: [1], start: '16:00', length: 30, program: 'Show' }], ['set_setting', { id: 'crt-enabled', value: false }], ['remove_grid_slot', { channel: 5, slot: 'slot-1' }]]) {
    assert.match((await run(ctx, name, args)).error, /switched off/, name);
  }
  assert.equal(box.sent.length, 0);
  assert.equal(box.tuned.length, 0);
});

test('book, move and remove a grid slot: one channel.setFields of the grid each', async () => {
  const { box, ctx } = await fakeBox({ writes: true });
  const booked = (await run(ctx, 'book_grid_slot', { channel: 5, days: [5, 1, 3], start: '9:00', length: 60, program: 'show', order: 'inOrder', from: '2026-12-01' })).value;
  assert.equal(booked.ok, true);
  assert.equal(booked.slot.id, 'slot-1');
  assert.deepEqual(booked.slot.days, [1, 3, 5]);
  assert.equal(booked.slot.start, '09:00');
  assert.equal(booked.slot.episodes, 4);
  assert.equal(booked.nextAirings.length, 3);
  assert.deepEqual(box.sent[0].commands.map((c) => [c.type, Object.keys(c.fields)]), [['channel.setFields', ['grid']]]);
  assert.equal(box.sent[0].baseRevision, 1);
  const stored = box.config.channels[0].grid.slots[0];
  assert.equal(stored.program, `channel|${SHOW}`);
  assert.deepEqual(stored.rotation, { order: 'inOrder', from: '2026-12-01' });
  assert.ok(stored.files.every((f) => !('fit' in f) && !('gridNew' in f)));

  assert.match((await run(ctx, 'book_grid_slot', { channel: 5, days: [1], start: '16:00', length: 30, program: 'Nope' })).error, /no program "Nope"/);
  assert.match((await run(ctx, 'book_grid_slot', { channel: 5, days: [1], start: '16:00', length: 30 })).error, /either program or paths/);
  assert.match((await run(ctx, 'book_grid_slot', { channel: 5, days: [1], start: '16:00', length: 30, paths: ['C:\\elsewhere.mp4'] })).error, /Not on CH 5/);
  assert.match((await run(ctx, 'book_grid_slot', { channel: 5, days: [1], start: '25:00', length: 30, program: 'Show' })).error, /time of day/);
  assert.match((await run(ctx, 'book_grid_slot', { channel: 5, days: [1], start: '16:00', length: 30, program: 'Show', format: 'nope' })).error, /No format/);
  const byPath = (await run(ctx, 'book_grid_slot', { channel: 5, days: [0], start: '20:00', length: 30, paths: [`${SHOW}\\e2.mp4`], label: 'Sunday' })).value;
  assert.equal(byPath.slot.id, 'slot-2');

  const moved = (await run(ctx, 'move_grid_slot', { channel: 5, slot: 'slot-1', start: '10:30' })).value;
  assert.equal(moved.slot.start, '10:30');
  assert.match((await run(ctx, 'move_grid_slot', { channel: 5, slot: 'slot-1' })).error, /Give days, start or length/);
  assert.match((await run(ctx, 'move_grid_slot', { channel: 5, slot: 'slot-9', length: 30 })).error, /no slot "slot-9"/);

  const removed = (await run(ctx, 'remove_grid_slot', { channel: 5, slot: 'slot-1' })).value;
  assert.equal(removed.slots, 1);
  assert.deepEqual(box.config.channels[0].grid.slots.map((s) => s.id), ['slot-2']);
});

test('set_setting writes only remote-editable settings, with checked values', async () => {
  const { box, ctx } = await fakeBox({ writes: true });
  const done = (await run(ctx, 'set_setting', { id: 'crt-enabled', value: false })).value;
  assert.equal(done.value, false);
  assert.deepEqual(box.sent.at(-1).commands, [{ type: 'settings.set', path: ['crtEnabled'], value: false }]);
  assert.match((await run(ctx, 'set_setting', { id: 'crt-enabled', value: 'yes' })).error, /expected on or off/);
  assert.match((await run(ctx, 'set_setting', { id: 'mcp-writes', value: true })).error, /only be changed at the box/);
  assert.match((await run(ctx, 'set_setting', { id: 'viewer-enabled', value: true })).error, /only be changed at the box/);
  assert.match((await run(ctx, 'set_setting', { id: 'no-such-thing', value: 1 })).error, /No setting/);
  assert.equal(box.sent.length, 1);
  assert.equal((await run(ctx, 'tune', { channel: 5 })).value.tuned, true);
  assert.deepEqual(box.tuned, [5]);
});

test('more read tools: channel details, why it airs, when it airs, a setting\'s layer, saved queries, a booking preview', async () => {
  const { box, ctx } = await fakeBox({ writes: false });
  const at = new Date(2026, 11, 9, 20, 5).getTime();
  const detail = (await run(ctx, 'get_channel', { channel: 5 })).value;
  assert.equal(detail.name, 'REWIND');
  assert.deepEqual(detail.blocks, []);
  assert.deepEqual(detail.settings, []);

  const why = (await run(ctx, 'explain_airing', { channel: 5, at })).value;
  assert.equal(why.source.from, 'channel loop');
  assert.match(why.program.title, /^Episode \d$/);
  assert.ok(why.program.secondsIntoAiring >= 0 && why.program.secondsIntoAiring <= why.program.airingSeconds);
  assert.ok(why.layers.some((l) => l.kind === 'default' && l.role === 'wins'));

  const found = (await run(ctx, 'find_airings', { text: 'episode 3', from: at, days: 1 })).value;
  assert.ok(found.total >= 10, `${found.total} airings in a day`);
  assert.ok(found.airings.every((a) => a.title === 'Episode 3' && a.channel === 5));
  assert.ok(found.airings[0].start <= found.airings[1].start, 'in time order');
  assert.equal((await run(ctx, 'find_airings', { text: 'nothing like it' })).value.total, 0);

  const crt = (await run(ctx, 'get_setting', { id: 'crt-enabled' })).value;
  assert.deepEqual([crt.from, crt.changeWith], ['default', ['set_setting']]);
  const weights = (await run(ctx, 'get_setting', { id: 'commercials-weights', channel: 5 })).value;
  assert.equal(weights.perChannel, true);
  assert.ok(weights.changeWith.includes('set_channel_setting'));
  assert.match((await run(ctx, 'get_setting', { id: 'commercials-weights', block: 'b1' })).error, /needs its channel/);
  assert.match((await run(ctx, 'get_setting', { id: 'commercials-weights', channel: 5, block: 'b1' })).error, /no block "b1"/);

  const saved = (await run(ctx, 'list_saved_queries', {})).value;
  assert.deepEqual(saved.queries, [{ id: 'q1', name: 'Episodes', where: { kind: 'episode' }, matches: 1 }]);
  assert.deepEqual(saved.presets, [{ id: 'p1', name: 'Sitcom night' }]);

  // A preview needs no write session and sends nothing, but shows what would change.
  const preview = (await run(ctx, 'preview_grid_slot', { channel: 5, days: [0, 1, 2, 3, 4, 5, 6], start: '12:00', length: 60, paths: [`${SHOW}\\e1.mp4`], daysAhead: 2 })).value;
  assert.equal(preview.slot.id, 'slot-1');
  assert.equal(preview.nextAirings.length, 3);
  assert.ok(preview.nextAirings.every((a) => a.episodes.every((e) => e.title === 'Episode 1')));
  assert.ok(preview.changes.changedRanges.length >= 1, 'the schedule changes where the slot airs');
  assert.ok(preview.changes.newlyAiring.some((a) => a.title === 'Episode 1'));
  assert.equal(box.sent.length, 0);
  assert.equal(box.config.channels[0].grid, undefined);
});

test('update_grid_slot and set_channel_setting', async () => {
  const { box, ctx } = await fakeBox({ writes: true });
  await run(ctx, 'book_grid_slot', { channel: 5, days: [1], start: '16:00', length: 30, program: 'Show', format: 'sitcom-1990s', perAiring: 1, share: 'x' });
  const upd = await run(ctx, 'update_grid_slot', { channel: 5, slot: 'slot-1', label: 'Afternoons', format: '', perAiring: 0, order: 'shuffle', share: '' });
  assert.equal(upd.error, null);
  const slot = box.config.channels[0].grid.slots[0];
  assert.equal(slot.label, 'Afternoons');
  assert.ok(!('format' in slot) && !('perAiring' in slot) && !('share' in slot.rotation));
  assert.equal(slot.rotation.order, 'shuffle');
  assert.match((await run(ctx, 'update_grid_slot', { channel: 5, slot: 'slot-1' })).error, /Give label/);
  assert.match((await run(ctx, 'update_grid_slot', { channel: 5, slot: 'slot-1', format: 'nope' })).error, /No format/);

  const set = (await run(ctx, 'set_channel_setting', { channel: 5, id: 'commercials-weights', value: false })).value;
  assert.deepEqual([set.before.from, set.after], ['default', { value: false, from: 'channel' }]);
  assert.deepEqual(box.sent.at(-1).commands, [{ type: 'owner.setSettings', channel: 5, values: { 'commercials-weights': false } }]);
  const detail = (await run(ctx, 'get_channel', { channel: 5 })).value;
  assert.deepEqual(detail.settings.map((x) => [x.id, x.value]), [['commercials-weights', false]]);
  const reset = (await run(ctx, 'set_channel_setting', { channel: 5, id: 'commercials-weights', value: null })).value;
  assert.equal(reset.after.from, 'default');
  assert.match((await run(ctx, 'set_channel_setting', { channel: 5, id: 'crt-enabled', value: false })).error, /can't be set per channel/);
  assert.match((await run(ctx, 'set_channel_setting', { channel: 5, id: 'commercials-weights', value: 'often' })).error, /expected on or off/);
  assert.match((await run(ctx, 'set_channel_setting', { channel: 5, block: 'nope', id: 'commercials-weights', value: true })).error, /no block/);
});

test('the program log tool, exceptions, block times, ad traffic and library edits', async () => {
  const { box, ctx } = await fakeBox({ writes: true });
  const at = new Date(2026, 11, 9, 20, 0).getTime();
  const log = (await run(ctx, 'get_program_log', { channel: 5, from: at, hours: 1 })).value;
  assert.ok(log.rows.some((r) => r.kind === 'program' && r.why === 'the channel’s loop'));
  const printed = (await run(ctx, 'get_program_log', { channel: 5, from: at, text: true })).value;
  assert.match(printed.text, /^PROGRAM LOG · CH 5 REWIND/);

  // A slot to preempt, then a special over it.
  await run(ctx, 'book_grid_slot', { channel: 5, days: [0, 1, 2, 3, 4, 5, 6], start: '20:00', length: 30, program: 'Show', label: 'Nightly' });
  const special = (await run(ctx, 'book_exception', { channel: 5, kind: 'special', date: '2026-12-10', start: '20:00', length: 60, program: 'Show', label: 'Gala', overrun: 10 })).value;
  assert.equal(special.exception.id, 'x-1');
  assert.deepEqual(special.preempts, ['Nightly']);
  assert.ok(special.exception.end.startsWith('2026-12-10T21:15'), 'a special overruns in quarter hours');
  assert.equal(box.config.channels[0].grid.exceptions[0].files.length, 1, 'a special airs one program');
  assert.equal(box.config.channels[0].grid.slots.length, 1, 'the slot is still booked');
  const marathon = (await run(ctx, 'book_exception', { channel: 5, kind: 'marathon', date: '2026-12-11', start: '18:00', length: 120, program: 'Show', fromEpisode: 2 })).value;
  assert.equal(marathon.exception.id, 'x-2');
  assert.equal(box.config.channels[0].grid.exceptions[1].files.length, 4);
  assert.match((await run(ctx, 'book_exception', { channel: 5, kind: 'preempt', date: '2026-12-12', start: '20:00', length: 30, program: 'Show' })).error, /no program or paths/);
  assert.match((await run(ctx, 'book_exception', { channel: 5, kind: 'special', date: '2026-12-12', start: '20:00', length: 30 })).error, /needs either program or paths/);
  const stunt = (await run(ctx, 'book_exception', { channel: 5, kind: 'stunt', date: '2026-12-13', start: '20:00', length: 30, label: 'Theme Night', parts: [{ program: 'Show', length: 30 }, { program: 'Show', episode: 1, length: 60 }] })).value;
  const savedStunt = box.config.channels[0].grid.exceptions.find((x) => x.id === stunt.exception.id);
  assert.equal(savedStunt.length, 90, 'a stunt lasts as long as its parts');
  assert.equal(savedStunt.parts.length, 2);
  assert.match((await run(ctx, 'book_exception', { channel: 5, kind: 'marathon', date: '2026-12-14', start: '20:00', length: 60, program: 'Show', live: true })).error, /Only a special can be live/);
  assert.equal((await run(ctx, 'remove_exception', { channel: 5, exception: stunt.exception.id })).value.removed, stunt.exception.id);
  const grid = (await run(ctx, 'get_grid', { channel: 5, airings: 5 })).value;
  assert.ok(grid.slots[0].nextAirings.length === 5);
  assert.equal((await run(ctx, 'remove_exception', { channel: 5, exception: 'x-1' })).value.removed, 'x-1');
  assert.deepEqual(box.config.channels[0].grid.exceptions.map((x) => x.id), ['x-2']);
  assert.match((await run(ctx, 'remove_exception', { channel: 5, exception: 'x-9' })).error, /no exception "x-9"/);

  // Block times.
  box.config.channels[0].blocks = [{ id: 'b1', name: 'Mornings', trigger: { type: 'dayOfWeek', days: [1], startHour: 6, endHour: 9 }, files: [] }];
  box.revision += 1;
  const blk = (await run(ctx, 'set_block_schedule', { channel: 5, block: 'b1', days: [1, 3, 5], startHour: 7, endHour: 10, priority: 2 })).value;
  assert.deepEqual([blk.block.trigger.days, blk.block.trigger.startHour, blk.block.trigger.endHour, blk.block.priority], [[1, 3, 5], 7, 10, 2]);
  assert.deepEqual(box.sent.at(-1).commands.map((c) => c.type), ['block.setDays', 'block.setHours', 'block.setPriority']);
  assert.match((await run(ctx, 'set_block_schedule', { channel: 5, block: 'b1', startHour: 7 })).error, /together/);
  assert.match((await run(ctx, 'set_block_schedule', { channel: 5, block: 'nope', days: [1] })).error, /no block "nope"/);

  // Ad traffic.
  const ad = (await run(ctx, 'set_ad_traffic', { id: 'ad-1', category: 'food', flight: { from: '2026-12-01', to: '2026-12-24' }, dayparts: [], position: 'first', airs: 'often' })).value;
  assert.deepEqual(ad.traffic, { advertiser: 'Acme Cars', category: 'food', flight: { from: '2026-12-01', to: '2026-12-24' }, position: 'first', airs: 'often' }, 'an emptied list is cleared');
  assert.deepEqual(box.sent.at(-1).commands[0], { type: 'item.set', collection: 'pool', id: 'ad-1', fields: { category: 'food', flight: { from: '2026-12-01', to: '2026-12-24' }, dayparts: null, position: 'first', airs: 'often' } });
  assert.match((await run(ctx, 'set_ad_traffic', { id: 'ad-1', category: 'cars' })).error, /category must be one of/);
  assert.match((await run(ctx, 'set_ad_traffic', { id: 'ad-1', dayparts: ['brunch'] })).error, /dayparts must be from/);
  assert.match((await run(ctx, 'set_ad_traffic', { id: 'nope', category: 'food' })).error, /No ad "nope"/);

  // Library edits.
  const lib = (await run(ctx, 'update_library_items', { ids: ['a'], addTags: ['Holiday'], series: { season: 2 } })).value;
  assert.equal(lib.changed, 1);
  assert.deepEqual(box.libraryUpdates[0], { id: 'a', fields: { series: { name: 'Show', season: 2, episode: 1 }, tags: ['Holiday'] } });
  assert.match((await run(ctx, 'update_library_items', { ids: ['a', 'b'], title: 'X' })).error, /one item at a time/);
  assert.match((await run(ctx, 'update_library_items', { ids: ['zzz'], kind: 'movie' })).error, /Not in the library/);
});

// ---------- The bridge's gates ----------

test('the bridge refuses everything but the MCP commands, and only grid edits of a channel', () => {
  assert.equal(mcpCommandDenial({ type: 'settings.set', path: ['crtEnabled'], value: true }), null);
  assert.equal(mcpCommandDenial({ type: 'channel.setFields', channel: 5, fields: { grid: { slots: [] } } }), null);
  assert.equal(mcpCommandDenial({ type: 'owner.setSettings', channel: 5, values: { 'commercials-weights': false } }), null);
  assert.equal(mcpCommandDenial({ type: 'block.setHours', channel: 5, id: 'b', startHour: 6, endHour: 9 }), null);
  assert.equal(mcpCommandDenial({ type: 'item.set', collection: 'pool', id: 'a', fields: { category: 'food', airs: 'often' } }), null);
  assert.ok(mcpCommandDenial({ type: 'item.set', collection: 'pool', id: 'a', fields: { file: { path: 'x' } } }), 'not an ad’s file');
  assert.ok(mcpCommandDenial({ type: 'item.set', collection: 'flows', id: 'a', fields: { category: 'x' } }), 'not another collection');
  assert.ok(mcpCommandDenial({ type: 'block.remove', channel: 5, id: 'b' }), 'no removing blocks');
  assert.equal(mcpLibraryDenial({ updates: [{ id: 'a', fields: { tags: ['x'], title: 'y' } }] }), null);
  assert.ok(mcpLibraryDenial({ updates: [{ id: 'a', fields: { duration: 5 } }] }), 'not an item’s duration');
  assert.ok(mcpLibraryDenial({ updates: [] }));
  assert.ok(mcpLibraryDenial(null));
  for (const cmd of [
    { type: 'plugin.setApproval', id: 'x' }, { type: 'config.patch', ops: [] }, { type: 'item.insert' }, { type: 'channel.remove', channel: 5 },
    { type: 'channel.setFields', channel: 5, fields: { grid: {}, files: [] } }, { type: 'channel.setFields', channel: 5, fields: {} }, null, { type: 7 },
  ]) assert.ok(mcpCommandDenial(cmd), JSON.stringify(cmd));
  assert.deepEqual(mcpSwitches({ network: { mcpWrites: true } }), { enabled: false, writes: false });
  assert.deepEqual(mcpSwitches({ network: { mcpEnabled: true, mcpWrites: true } }), { enabled: true, writes: true });
  assert.ok(REMOTE_DENIED_SETTINGS.network, 'the MCP switches live under a section remote clients may never write');
  assert.match(connectCommand({ appPath: 'C:\\repo', packaged: false, execPath: 'x' }), /^claude mcp add reruntv -- node "C:\\repo[\\/]scripts[\\/]mcp-server\.js"$/);
  assert.equal(connectCommand({ appPath: 'C:\\App\\resources\\app.asar', packaged: true, execPath: 'C:\\App\\RerunTV.exe' }), 'claude mcp add reruntv -- "C:\\App\\RerunTV.exe" --mcp');
});

function request(port, pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* HTML or text */ }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function startBridge() {
  const disk = { raw: JSON.stringify({ ...boxConfig(), plugins: { disabled: [] } }) };
  const host = createConfigHost({ load: () => JSON.parse(disk.raw), save: (c) => { disk.raw = JSON.stringify(c); }, loadCommands: () => import(commandsUrl) });
  const access = createLanAccess('mcp', { scopes: ['view', 'control'] });
  const tuned = [];
  const libraryCalls = [];
  const bridge = startMcpBridge({
    access, port: 0,
    snapshot: () => host.snapshot(), getRevision: () => host.getRevision(), applyCommands: (b, m) => host.applyCommands(b, m),
    libraryCall: async (method, payload, opts) => { libraryCalls.push([method, opts]); return { items: {} }; },
    getBoxState: () => ({ number: 5 }),
    tune: (n) => { tuned.push(n); return true; },
  });
  assert.equal(await bridge.ready, true);
  const port = bridge.port();
  const setDisk = (fn) => { const c = JSON.parse(disk.raw); fn(c); disk.raw = JSON.stringify(c); };
  const pairAs = async (scope) => (await request(port, `/api/mcp/state?pair=${access.pairingCodes[scope]}`, { headers: { Accept: 'application/json' } })).json.token;
  return { bridge, port, access, disk, setDisk, pairAs, tuned, libraryCalls };
}

const auth = (token, extra = {}) => ({ Authorization: `Bearer ${token}`, ...extra });
const post = (port, route, token, body) => request(port, route, { method: 'POST', headers: auth(token, { 'Content-Type': 'application/json' }), body });

test('bridge: loopback Host only, switched off answers 503, unpaired gets the pairing page', async (t) => {
  const { bridge, port, setDisk } = await startBridge();
  t.after(() => bridge.server.close());
  assert.equal((await request(port, '/api/mcp/state', { headers: { Host: 'evil.example:80' } })).status, 403);
  const unpaired = await request(port, '/api/mcp/state');
  assert.equal(unpaired.json, null, 'no state without a session');
  assert.equal((await request(port, '/api/mcp/state', { headers: { Authorization: 'Bearer nope' } })).status, 401);
  setDisk((c) => { c.network.mcpEnabled = false; });
  assert.equal((await request(port, '/api/mcp/state')).status, 503);
});

test('bridge: a read session reads, but cannot write or tune', async (t) => {
  const { bridge, port, pairAs, setDisk, tuned, libraryCalls } = await startBridge();
  t.after(() => bridge.server.close());
  setDisk((c) => { c.network.mcpWrites = true; });
  const token = await pairAs('view');
  const st = (await request(port, '/api/mcp/state', { headers: auth(token) })).json;
  assert.equal(st.scope, 'view');
  assert.deepEqual(st.box, { number: 5 });
  const cfg = (await request(port, '/api/mcp/config', { headers: auth(token) })).json;
  assert.equal(cfg.config.channels[0].number, 5);
  assert.equal((await post(port, '/api/mcp/library/getIndex', token, {})).status, 200);
  assert.deepEqual(libraryCalls, [['getIndex', { remote: true }]]);
  assert.equal((await post(port, '/api/mcp/library/scanRoot', token, {})).status, 403, 'library writes are not open');
  assert.equal((await post(port, '/api/mcp/library/applyItemUpdates', token, { updates: [{ id: 'a', fields: { tags: ['x'] } }] })).status, 403, 'a read session cannot edit the library');
  assert.equal((await post(port, '/api/mcp/commands', token, { commands: [{ type: 'settings.set', path: ['crtEnabled'], value: false }] })).status, 403);
  assert.equal((await post(port, '/api/mcp/tune', token, { channel: 5 })).status, 403);
  assert.deepEqual(tuned, []);
});

test('bridge: a write session writes only while changes are on, and the LAN deny-list still applies', async (t) => {
  const { bridge, port, pairAs, setDisk, disk, tuned } = await startBridge();
  t.after(() => bridge.server.close());
  const token = await pairAs('control');
  const crtOff = { baseRevision: 0, commands: [{ type: 'settings.set', path: ['crtEnabled'], value: false }] };
  const off = await post(port, '/api/mcp/commands', token, crtOff);
  assert.equal(off.status, 403);
  assert.match(off.json.error, /switched off/);

  setDisk((c) => { c.network.mcpWrites = true; });
  const ok = await post(port, '/api/mcp/commands', token, crtOff);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.client, 'mcp');
  assert.equal(JSON.parse(disk.raw).crtEnabled, false);

  // The bridge's own list first, then the host's remote deny-list for what it lets through.
  const plugin = await post(port, '/api/mcp/commands', token, { commands: [{ type: 'plugin.setApproval', id: 'x', capabilities: [] }] });
  assert.equal(plugin.json.reason, 'denied');
  for (const section of Object.keys(REMOTE_DENIED_SETTINGS)) {
    const refused = await post(port, '/api/mcp/commands', token, { commands: [{ type: 'settings.set', path: [section, 'x'], value: true }] });
    assert.equal(refused.status, 409, section);
    assert.equal(refused.json.reason, 'forbidden', section);
  }
  const own = await post(port, '/api/mcp/commands', token, { baseRevision: ok.json.revision, commands: [{ type: 'owner.setSettings', channel: 5, values: { 'commercials-weights': false } }] });
  assert.equal(own.json.ok, true, JSON.stringify(own.json));
  assert.equal(JSON.parse(disk.raw).channels[0].useAdWeights, 'off', 'stored in its override form');
  const selfWiden = await post(port, '/api/mcp/commands', token, { commands: [{ type: 'settings.set', path: ['network', 'mcpWrites'], value: true }] });
  assert.equal(selfWiden.json.reason, 'forbidden', 'an assistant cannot widen its own access');
  assert.equal((await post(port, '/api/mcp/commands', token, { commands: [] })).status, 400);
  assert.equal((await request(port, '/api/mcp/commands', { method: 'POST', headers: auth(token, { 'Content-Type': 'text/plain' }), body: JSON.stringify(crtOff) })).status, 403);

  const libOk = await post(port, '/api/mcp/library/applyItemUpdates', token, { updates: [{ id: 'a', fields: { tags: ['x'] } }] });
  assert.equal(libOk.status, 200);
  const libBad = await post(port, '/api/mcp/library/applyItemUpdates', token, { updates: [{ id: 'a', fields: { duration: 1 } }] });
  assert.equal(libBad.json.reason, 'denied');
  assert.equal((await post(port, '/api/mcp/tune', token, { channel: 7 })).json.ok, true);
  assert.deepEqual(tuned, [7]);
  assert.equal((await post(port, '/api/mcp/tune', token, { channel: 'seven' })).status, 400);
});
