// The MCP server's tools (docs/design/21 §4): what an assistant can read on the box and, when the
// owner allows it, change.
//
// Schedules are computed here, in the MCP server's own process, with the renderer's pure modules
// (core/schedule-query.js, core/grid.js, ...) run under Node, against the config the box hands out.
// "Now" is viewNow(): this process has no time-machine offset, so it is the real clock, and a tool's
// `at` evaluates the same pure functions at another instant. Writes are config commands sent to the
// box's config host through the loopback bridge (main/mcp/bridge.js), which applies the LAN remote
// deny-list to them.
//
// Each tool is `{ name, title, description, write, inputSchema, run(args, ctx) }`. `validateArgs`
// checks a call against the tool's schema (a small JSON Schema subset) before `run` sees it.
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const RENDERER_JS = path.join(__dirname, '..', '..', 'renderer', 'js');
const HOUR = 3600000;
const DAY = 24 * HOUR;
// How long a fetched library index is reused before it is fetched again.
const LIBRARY_CACHE_MS = 60000;

// ---------- Argument checking ----------

/**
 * Checks one value against a schema (type, enum, pattern, length, range, items, properties).
 * @param {object} schema The schema.
 * @param {*} value The value.
 * @param {string} where The argument's name, for the message.
 * @returns {?string} What is wrong, or null.
 */
function checkValue(schema, value, where) {
  if (!schema || typeof schema !== 'object') return null;
  const types = schema.type ? [].concat(schema.type) : null;
  if (types) {
    const ok = types.some((t) => (t === 'integer' ? Number.isInteger(value)
      : t === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : t === 'array' ? Array.isArray(value)
          : t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
            : t === 'null' ? value === null
              : typeof value === t));
    const noun = { integer: 'a whole number', number: 'a number', string: 'text', boolean: 'true or false', array: 'a list', object: 'an object', null: 'null' };
    if (!ok) return `${where} must be ${types.map((t) => noun[t] || t).join(' or ')}`;
  }
  if (schema.enum && !schema.enum.includes(value)) return `${where} must be one of: ${schema.enum.join(', ')}`;
  if (typeof value === 'string') {
    if (schema.minLength != null && value.length < schema.minLength) return `${where} is too short`;
    if (schema.maxLength != null && value.length > schema.maxLength) return `${where} is longer than ${schema.maxLength} characters`;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${where} is not in the expected form${schema.description ? ` (${schema.description})` : ''}`;
  }
  if (typeof value === 'number') {
    if (schema.minimum != null && value < schema.minimum) return `${where} must be at least ${schema.minimum}`;
    if (schema.maximum != null && value > schema.maximum) return `${where} must be at most ${schema.maximum}`;
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) return `${where} needs at least ${schema.minItems} item(s)`;
    if (schema.maxItems != null && value.length > schema.maxItems) return `${where} takes at most ${schema.maxItems} items`;
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) return `${where} has repeats`;
    for (let i = 0; i < value.length; i += 1) {
      const bad = checkValue(schema.items, value[i], `${where}[${i}]`);
      if (bad) return bad;
    }
  }
  if (schema.properties && value && typeof value === 'object' && !Array.isArray(value)) return checkObject(schema, value, where);
  return null;
}

/**
 * Checks an object's properties: required ones, unknown ones (when additionalProperties is false), each value.
 * @param {object} schema An object schema.
 * @param {object} obj The object.
 * @param {string} [where] Its name, for nested messages.
 * @returns {?string} What is wrong, or null.
 */
function checkObject(schema, obj, where = '') {
  const name = (key) => (where ? `${where}.${key}` : key);
  for (const key of schema.required || []) {
    if (obj[key] === undefined) return `${name(key)} is required`;
  }
  if (schema.additionalProperties === false) {
    const unknown = Object.keys(obj).find((k) => !Object.prototype.hasOwnProperty.call(schema.properties || {}, k));
    if (unknown) return `${name(unknown)} is not an argument of this tool`;
  }
  for (const [key, sub] of Object.entries(schema.properties || {})) {
    if (obj[key] === undefined) continue;
    const bad = checkValue(sub, obj[key], name(key));
    if (bad) return bad;
  }
  return null;
}

/**
 * Checks a tool call's arguments against the tool's input schema.
 * @param {object} tool The tool.
 * @param {*} args The arguments.
 * @returns {?string} What is wrong, or null when they are fine.
 */
function validateArgs(tool, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  return checkObject(tool.inputSchema, args);
}

// ---------- Small helpers ----------

/**
 * An instant as local ISO 8601 with its UTC offset, the way a person reads a schedule.
 * @param {number} ms The instant.
 * @returns {string} e.g. `2026-12-09T20:00:00-05:00`.
 */
function localIso(ms) {
  const d = new Date(Math.round(ms));
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${off >= 0 ? '+' : '-'}${pad(off / 60)}:${pad(off % 60)}`;
}

/**
 * Reads a time argument: epoch ms, an ISO date-time (no offset means local), a date (local midnight) or "now".
 * @param {*} value The argument.
 * @param {number} now The current instant.
 * @returns {number} The instant in ms.
 * @throws {Error} When it is not a time.
 */
function parseTime(value, now) {
  if (value === undefined || value === null || value === 'now') return now;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = String(value).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])).getTime();
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw new Error(`"${text}" is not a time. Use ISO 8601 (2026-12-09T20:00) or "now".`);
  return ms;
}

/**
 * A file's name without its folder.
 * @param {string} p A path.
 * @returns {string} The name.
 */
function baseName(p) {
  return String(p || '').split(/[\\/]/).pop();
}

/**
 * A playlist entry as a tool reports it: title, path and whatever describes the episode.
 * @param {?object} f A file entry.
 * @returns {?object} The description.
 */
function describeFile(f) {
  if (!f) return null;
  const out = { title: f.title || baseName(f.path).replace(/\.[^.]+$/, ''), path: f.path };
  ['series', 'season', 'episode', 'year', 'rating', 'kind', 'item'].forEach((k) => { if (f[k] != null && f[k] !== '') out[k] = f[k]; });
  if (f.gridNew) out.new = true;
  return out;
}

/**
 * A schedule entry as a tool reports it.
 * @param {object} e A getChannelSchedule entry (`{ file, start, end, block }`).
 * @returns {object} `{ start, end, minutes, ...program }`.
 */
function describeAiring(e) {
  return {
    start: localIso(e.start),
    end: localIso(e.end),
    minutes: Math.round((e.end - e.start) / 60000),
    ...describeFile(e.file),
    ...(e.block && e.block.label ? { block: e.block.label } : {}),
  };
}

/**
 * Today (or the given instant's day) as 'YYYY-MM-DD', local.
 * @param {number} ms The instant.
 * @returns {string} The date.
 */
function dateOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * A channel by number, or an error naming the numbers there are.
 * @param {object} config The config.
 * @param {number} number The channel number.
 * @returns {object} The channel.
 * @throws {Error} When there is no such channel.
 */
function channelOf(config, number) {
  const ch = (config.channels || []).find((c) => c && Number(c.number) === Number(number));
  if (!ch) throw new Error(`There is no channel ${number}. Call list_channels for the lineup.`);
  return ch;
}

// ---------- The tool context: config and core modules ----------

/**
 * Loads the renderer's pure modules into this Node process (once).
 * @returns {Promise<object>} The modules by short name.
 */
async function loadCore() {
  if (!globalThis.window) globalThis.window = { matchMedia: () => ({ matches: false }), api: {} };
  const load = (rel) => import(pathToFileURL(path.join(RENDERER_JS, rel)).href);
  const [state, query, grid, dayparts, formats, registry, library, traffic, log, weights] = await Promise.all([
    load('core/state.js'), load('core/schedule-query.js'), load('core/grid.js'), load('core/dayparts.js'),
    load('core/formats.js'), load('core/settings-registry.js'), load('library/query.js'), load('core/traffic.js'),
    load('core/program-log.js'), load('core/ad-weights.js'),
  ]);
  return { state, query, grid, dayparts, formats, registry, library, traffic, log, weights };
}

/**
 * Creates what the tools share: the box client, the core modules, and config kept current by revision.
 * @param {object} client A `createBoxClient` result.
 * @param {object} [opts] Options.
 * @param {Function} [opts.loadCore] Loads the core modules (tests pass their own).
 * @returns {object} `{ client, core, refresh, state, library, send }`.
 */
function createToolContext(client, opts = {}) {
  let corePromise = null;
  let cached = { revision: null, config: null };
  let libraryCache = { at: 0, index: null };
  const ctx = {
    client,
    core: () => { corePromise = corePromise || (opts.loadCore || loadCore)(); return corePromise; },
    /** The box's state answer (revision, writes, what the TV shows). */
    state: () => client.get('/api/mcp/state'),
    /**
     * Config, refetched only when the host revision moved; installs it as S.config.
     * @returns {Promise<{config: object, revision: number, box: object, writes: boolean}>} Current config and state.
     */
    async refresh() {
      const core = await ctx.core();
      const st = await ctx.state();
      if (cached.revision !== st.revision || !cached.config) {
        const data = await client.get('/api/mcp/config');
        cached = { revision: data.revision, config: data.config };
        core.state.S.config = cached.config;
        core.state.bumpConfigGeneration();
      }
      return { config: cached.config, revision: cached.revision, box: st.box, writes: st.writes };
    },
    /**
     * The library index, cached for a minute.
     * @param {boolean} [force=false] Fetch it again whatever the cache holds.
     * @returns {Promise<object>} The index.
     */
    async library(force = false) {
      if (!force && libraryCache.index && Date.now() - libraryCache.at < LIBRARY_CACHE_MS) return libraryCache.index;
      const data = await client.post('/api/mcp/library/getIndex', {});
      libraryCache = { at: Date.now(), index: data.result || {} };
      return libraryCache.index;
    },
    /** Drops the cached library index (after a library edit). */
    forgetLibrary() { libraryCache = { at: 0, index: null }; },
    /**
     * Sends a command batch to the box's config host.
     * @param {Array<object>} commands The commands.
     * @param {number} baseRevision The revision they were built against.
     * @returns {Promise<object>} The host's answer.
     */
    async send(commands, baseRevision) {
      try {
        const result = await client.post('/api/mcp/commands', { commands, baseRevision, id: `mcp-${crypto.randomUUID()}` });
        cached.revision = null; // the next refresh fetches the changed config
        return result;
      } catch (e) {
        if (e.status === 403 && /not paired for control/i.test(e.message)) {
          throw new Error('This session can only read. Ask for the WRITE pairing code at SYSTEM › NETWORK › AI ASSISTANTS and call pair with it.', { cause: e });
        }
        if (e.data && e.data.ok === false) throw new Error(`The box refused the change: ${e.data.error || e.data.reason}`, { cause: e });
        throw e;
      }
    },
  };
  return ctx;
}

/**
 * Throws unless writes are switched on (the bridge checks again; this just answers sooner).
 * @param {object} live A `refresh()` result.
 */
function requireWrites(live) {
  if (!live.writes) throw new Error('Changes by assistants are switched off on the box. The owner can allow them at SYSTEM › NETWORK › AI ASSISTANTS.');
}

// ---------- Shared schemas ----------

const CHANNEL = { type: 'integer', minimum: 0, maximum: 100000, description: 'Channel number' };
const TIME = { type: ['string', 'number'], description: 'ISO 8601 (no offset means local time), a date, epoch ms, or "now"' };
const SLOT_ID = { type: 'string', minLength: 1, maxLength: 64, description: 'A slot id from get_grid' };
const DAYS = { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, minItems: 1, maxItems: 7, uniqueItems: true, description: 'Days of the week, 0 = Sunday … 6 = Saturday' };
const START = { type: 'string', pattern: '^\\d{1,2}:\\d{2}$', description: 'HH:MM, 24-hour' };
const LENGTH = { type: 'integer', minimum: 5, maximum: 1440, description: 'Minutes' };
const READ = { readOnlyHint: true, openWorldHint: false };

// What book_grid_slot and preview_grid_slot take.
const BOOK_SCHEMA = {
  type: 'object',
  properties: {
    channel: CHANNEL,
    days: DAYS,
    start: START,
    length: LENGTH,
    program: { type: 'string', maxLength: 300, description: 'A program label or key from get_grid' },
    paths: { type: 'array', items: { type: 'string', maxLength: 1000 }, minItems: 1, maxItems: 500, description: 'Files from the channel\'s own playlists, instead of a program' },
    label: { type: 'string', maxLength: 60 },
    format: { type: 'string', maxLength: 64, description: 'A format id from list_formats' },
    perAiring: { type: 'integer', minimum: 1, maximum: 24, description: 'Episodes per airing (default: as many as fit)' },
    order: { type: 'string', enum: ['inOrder', 'seasons', 'shuffle', 'sequence'], description: 'sequence: the same files every airing, in the order given, unfitted, no ad breaks (length follows the files)' },
    from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Rotation start date, YYYY-MM-DD (default today)' },
    share: { type: 'string', maxLength: 40, description: 'Slots with the same share key rotate through one list together' },
  },
  required: ['channel', 'days', 'start', 'length'],
  additionalProperties: false,
};

/**
 * Builds a new slot from book_grid_slot's arguments, and the channel's slot list with it added (copies).
 * @param {object} core The core modules.
 * @param {object} config The config.
 * @param {object} ch The channel.
 * @param {object} args The tool arguments.
 * @returns {{slots: Array<object>, slot: object}} The new list and the new slot.
 * @throws {Error} When the program, paths, start or format don't fit.
 */
function buildBooking(core, config, ch, args) {
  if (core.grid.minutesOf(args.start) == null) throw new Error('start must be a time of day, HH:MM');
  if (!args.program === !args.paths) throw new Error('Give either program or paths, not both or neither.');
  const programs = core.grid.programsFor(ch);
  let files;
  let label = args.label;
  let program;
  if (args.program) {
    const want = args.program.toLowerCase();
    const p = programs.find((x) => x.key.toLowerCase() === want) || programs.find((x) => x.label.toLowerCase() === want)
      || programs.find((x) => x.label.toLowerCase().includes(want));
    if (!p) throw new Error(`CH ${ch.number} has no program "${args.program}". Its programs: ${programs.map((x) => x.label).join(', ') || 'none'}.`);
    files = p.files.map(core.grid.slotFile);
    program = p.key;
    label = label || p.label;
  } else {
    const byPath = new Map(programs.flatMap((p) => p.files).map((f) => [f.path, f]));
    const missing = args.paths.filter((p) => !byPath.has(p));
    if (missing.length) throw new Error(`Not on CH ${ch.number}'s playlists (or no known length): ${missing.slice(0, 5).join(', ')}`);
    files = args.paths.map((p) => core.grid.slotFile(byPath.get(p)));
  }
  if (args.format && !core.formats.allFormats(config).some((f) => f.id === args.format)) throw new Error(`No format "${args.format}". Call list_formats.`);
  const slots = copySlots(ch);
  let n = slots.length + 1;
  while (slots.some((s) => s.id === `slot-${n}`)) n += 1;
  const slot = {
    id: `slot-${n}`,
    days: args.days.slice().sort((a, b) => a - b),
    start: args.start.padStart(5, '0'),
    // A sequence lasts exactly as long as its files.
    length: args.order === 'sequence' ? Math.max(1, core.grid.sequenceMinutes(files)) : args.length,
    ...(label ? { label: label.slice(0, 60) } : {}),
    files,
    ...(program ? { program } : {}),
    ...(args.format ? { format: args.format } : {}),
    ...(args.perAiring ? { perAiring: args.perAiring } : {}),
    rotation: { order: args.order || 'inOrder', from: args.from || dateOf(core.state.viewNow()), ...(args.share ? { share: args.share } : {}) },
  };
  slots.push(slot);
  return { slots, slot };
}

/**
 * A deep copy of a channel's grid slots.
 * @param {object} ch The channel.
 * @returns {Array<object>} The copies.
 */
function copySlots(ch) {
  return ch.grid && Array.isArray(ch.grid.slots) ? ch.grid.slots.map((x) => JSON.parse(JSON.stringify(x))) : [];
}

/**
 * A block by id on a channel, or an error naming the ids there are.
 * @param {object} ch The channel.
 * @param {string} id The block id.
 * @returns {object} The block.
 * @throws {Error} When there is no such block.
 */
function blockOf(ch, id) {
  const block = (ch.blocks || []).find((b) => b && b.id === id);
  if (!block) throw new Error(`CH ${ch.number} has no block "${id}". Its blocks: ${(ch.blocks || []).map((b) => b.id).join(', ') || 'none'}.`);
  return block;
}

/**
 * A block, a flow, a preset or a grid slot named the way a person would.
 * @param {?object} item The item.
 * @returns {?string} Its name.
 */
function itemName(item) {
  if (!item) return null;
  return item.name || item.label || item.title || item.id || null;
}

/**
 * What a schedule source is: the grid slot, block or channel loop it came from.
 * @param {?object} source A resolveActiveSource result.
 * @param {?object} ch The channel (for a grid slot's name).
 * @returns {object} `{ from, id?, name? }`.
 */
function describeSource(source, ch) {
  if (!source) return { from: 'nothing' };
  if (source.grid) {
    const slot = ((ch && ch.grid && ch.grid.slots) || []).find((x) => x.id === source.grid.slotId);
    return { from: 'grid slot', id: source.grid.slotId, name: itemName(slot), slotStart: localIso(source.grid.startMs), slotEnd: localIso(source.grid.endMs) };
  }
  if (source.block) return { from: 'block', id: source.block.id, name: itemName(source.block) };
  return { from: 'channel loop' };
}


// ---------- The tools ----------

const TOOLS = [
  {
    name: 'pair',
    title: 'Pair with the box',
    description: 'Pair this assistant with RerunTV using the 8-digit code shown on the box at SYSTEM › NETWORK › AI ASSISTANTS. The READ code allows the read tools; the WRITE code (shown only while changes are allowed) also allows the write tools. The session is remembered.',
    inputSchema: { type: 'object', properties: { code: { type: 'string', pattern: '^[\\d\\s-]{8,12}$', description: '8 digits' } }, required: ['code'], additionalProperties: false },
    annotations: { readOnlyHint: false, openWorldHint: false },
    async run({ code }, ctx) {
      const { scope } = await ctx.client.pair(code);
      return { paired: true, scope, canWrite: scope === 'control' };
    },
  },
  {
    name: 'box_status',
    title: 'Box status',
    description: 'What the TV is showing right now (channel, power, whether a break is on, the time-machine offset), the host revision, and whether this session may make changes.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    async run(args, ctx) {
      const st = await ctx.state();
      return { appVersion: st.appVersion, revision: st.revision, sessionScope: st.scope, writesAllowed: st.writes && st.scope === 'control', tv: st.box || null };
    },
  },
  {
    name: 'list_channels',
    title: 'List channels',
    description: 'The lineup: each channel\'s number, name, how many files and blocks it has, and how many grid slots are booked.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 80, description: 'Only channels whose name contains this' } }, additionalProperties: false },
    annotations: READ,
    async run({ text }, ctx) {
      const { config } = await ctx.refresh();
      const needle = String(text || '').toLowerCase();
      return (config.channels || []).filter((ch) => ch && (!needle || String(ch.name || '').toLowerCase().includes(needle))).map((ch) => ({
        number: ch.number,
        name: ch.name || '',
        files: Array.isArray(ch.files) ? ch.files.length : 0,
        blocks: Array.isArray(ch.blocks) ? ch.blocks.length : 0,
        gridSlots: ch.grid && Array.isArray(ch.grid.slots) ? ch.grid.slots.length : 0,
        ...(ch.plugin ? { plugin: ch.plugin } : {}),
        ...(ch.hidden ? { hidden: true } : {}),
      }));
    },
  },
  {
    name: 'whats_on',
    title: 'What\'s on',
    description: 'The program on now (or at a given time) and the one after it, on one channel or on every channel.',
    inputSchema: { type: 'object', properties: { channel: CHANNEL, at: TIME }, additionalProperties: false },
    annotations: READ,
    async run({ channel, at }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const atMs = parseTime(at, core.state.viewNow());
      const list = channel === undefined ? (config.channels || []).filter(Boolean) : [channelOf(config, channel)];
      const rows = list.map((ch) => {
        try {
          const sched = core.query.querySchedule(ch, atMs - 6 * HOUR, atMs + 6 * HOUR, { breaks: channel !== undefined });
          const nowIdx = sched.programs.findIndex((p) => p.start <= atMs && p.end > atMs);
          const offAir = sched.offAir.some((r) => r.start <= atMs && r.end > atMs);
          const brk = (sched.breaks || []).find((b) => b.start <= atMs && b.end > atMs);
          return {
            channel: ch.number,
            name: ch.name || '',
            ...(offAir ? { offAir: true } : {}),
            now: nowIdx >= 0 ? describeAiring(sched.programs[nowIdx]) : null,
            next: nowIdx >= 0 && sched.programs[nowIdx + 1] ? describeAiring(sched.programs[nowIdx + 1]) : null,
            ...(brk ? { inBreak: { type: brk.breakType, start: localIso(brk.start), end: localIso(brk.end) } } : {}),
          };
        } catch (e) {
          return { channel: ch.number, name: ch.name || '', error: e.message };
        }
      });
      return { at: localIso(atMs), channels: rows };
    },
  },
  {
    name: 'get_schedule',
    title: 'Channel schedule',
    description: 'Every program (and optionally every break) on one channel between two times, up to 7 days. Defaults to the next 24 hours.',
    inputSchema: {
      type: 'object',
      properties: { channel: CHANNEL, from: TIME, to: TIME, hours: { type: 'number', minimum: 0.25, maximum: 168 }, breaks: { type: 'boolean', description: 'Include ad breaks (default false)' } },
      required: ['channel'],
      additionalProperties: false,
    },
    annotations: READ,
    async run({ channel, from, to, hours, breaks = false }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const ch = channelOf(config, channel);
      const fromMs = parseTime(from, core.state.viewNow());
      const toMs = to !== undefined ? parseTime(to, fromMs) : fromMs + (hours || 24) * HOUR;
      if (!(toMs > fromMs)) throw new Error('to must be after from');
      if (toMs - fromMs > 7 * DAY) throw new Error('A schedule window is at most 7 days.');
      const sched = core.query.querySchedule(ch, fromMs, toMs, { breaks });
      return {
        channel: ch.number,
        name: ch.name || '',
        from: localIso(fromMs),
        to: localIso(toMs),
        ...(sched.truncated ? { truncated: true } : {}),
        programs: sched.programs.slice(0, 1000).map(describeAiring),
        ...(breaks ? { breaks: sched.breaks.slice(0, 500).map((b) => ({ start: localIso(b.start), end: localIso(b.end), type: b.breakType })) } : {}),
        offAir: sched.offAir.map((r) => ({ start: localIso(r.start), end: localIso(r.end) })),
      };
    },
  },
  {
    name: 'get_guide',
    title: 'Program guide',
    description: 'The guide grid: every channel\'s programs in a window (default the next 3 hours, at most 12).',
    inputSchema: {
      type: 'object',
      properties: { from: TIME, hours: { type: 'number', minimum: 0.5, maximum: 12 }, channels: { type: 'array', items: CHANNEL, maxItems: 200, description: 'Only these channels' } },
      additionalProperties: false,
    },
    annotations: READ,
    async run({ from, hours = 3, channels }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const fromMs = parseTime(from, core.state.viewNow());
      const toMs = fromMs + hours * HOUR;
      const wanted = channels ? new Set(channels.map(Number)) : null;
      const rows = (config.channels || []).filter((ch) => ch && (!wanted || wanted.has(Number(ch.number)))).slice(0, 200).map((ch) => {
        try {
          const sched = core.query.querySchedule(ch, fromMs, toMs, { breaks: false });
          return { channel: ch.number, name: ch.name || '', programs: sched.programs.slice(0, 40).map((p) => ({ start: localIso(p.start), end: localIso(p.end), title: describeFile(p.file).title })) };
        } catch (e) {
          return { channel: ch.number, name: ch.name || '', error: e.message };
        }
      });
      return { from: localIso(fromMs), to: localIso(toMs), channels: rows };
    },
  },
  {
    name: 'get_grid',
    title: 'Channel grid',
    description: 'A channel\'s booked grid slots (SCHEDULE › GRID): days, start, length, what each airs, its rotation and its next airings (a preempted one says by what); its exceptions (specials, preemptions, marathons, with ids for remove_exception); and the programs (folders) that can be booked.',
    inputSchema: { type: 'object', properties: { channel: CHANNEL, airings: { type: 'integer', minimum: 0, maximum: 20, description: 'Next airings per slot (default 3)' } }, required: ['channel'], additionalProperties: false },
    annotations: READ,
    async run({ channel, airings = 3 }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const ch = channelOf(config, channel);
      const now = core.state.viewNow();
      const slots = (ch.grid && Array.isArray(ch.grid.slots) ? ch.grid.slots : []).map((slot) => ({
        id: slot.id,
        label: slot.label || '',
        days: slot.days,
        start: slot.start,
        length: slot.length,
        episodes: Array.isArray(slot.files) ? slot.files.length : 0,
        perAiring: core.grid.episodesPerAiring({ ...slot, files: slot.files || [] }),
        ...(slot.format ? { format: slot.format } : {}),
        rotation: slot.rotation || null,
        nextAirings: Array.isArray(slot.files) && slot.files.length && airings
          ? core.grid.nextAirings(ch, slot, now, airings).map((a) => ({ start: localIso(a.startMs), ...(a.preemptedBy ? { preemptedBy: a.preemptedBy } : { episodes: a.files.map(describeFile) }) }))
          : [],
      }));
      const exceptions = (ch.grid && Array.isArray(ch.grid.exceptions) ? ch.grid.exceptions : []).map((x) => {
        let when;
        try { const w = core.grid.exceptionWindow(x); when = { start: localIso(w.startMs), end: localIso(w.endMs) }; } catch (e) { when = null; }
        return { id: x.id, kind: x.kind, label: x.label || '', date: x.date, startTime: x.start, length: x.length, ...(x.overrun ? { overrun: x.overrun } : {}), ...(when || {}), programs: Array.isArray(x.files) ? x.files.length : 0 };
      });
      return {
        channel: ch.number,
        name: ch.name || '',
        slots,
        exceptions,
        overlaps: core.grid.overlappingSlots(ch),
        programs: core.grid.programsFor(ch).map((p) => ({ program: p.label, key: p.key, episodes: p.files.length })),
      };
    },
  },
  {
    name: 'search_library',
    title: 'Search the library',
    description: 'Find media library items (episodes, movies, ads, ...) by text, kind, series or a saved-query style `where` (e.g. {"facets.genre": "sitcom"}).',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 120, description: 'Matches title, series, path or tags' },
        kind: { type: 'string', maxLength: 40, description: 'episode, movie, commercial, ...' },
        series: { type: 'string', maxLength: 120 },
        where: { type: 'object', description: 'A library query, as the setup screen saves it' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    annotations: READ,
    async run({ text, kind, series, where, limit = 25 }, ctx) {
      const core = await ctx.core();
      const index = await ctx.library();
      const clause = { ...(where || {}) };
      if (text) clause.text = text;
      if (kind) clause.kind = kind;
      if (series) clause['series.name'] = series;
      if (Object.keys(clause).length) core.library.validateWhere(clause);
      const items = Object.values(index.items || {});
      const hits = core.library.runQuery(items, clause);
      return {
        total: hits.length,
        items: hits.slice(0, limit).map((it) => {
          const out = { id: it.id, title: it.title || baseName(it.ref), ref: it.ref };
          ['kind', 'duration', 'series', 'tags', 'facets', 'rating'].forEach((k) => { if (it[k] != null) out[k] = it[k]; });
          return out;
        }),
      };
    },
  },
  {
    name: 'list_series',
    title: 'List series',
    description: 'The series the library knows, with how many items each has.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 120 } }, additionalProperties: false },
    annotations: READ,
    async run({ text }, ctx) {
      const index = await ctx.library();
      const counts = new Map();
      Object.values(index.items || {}).forEach((it) => {
        const name = it && it.series && it.series.name;
        if (name) counts.set(name, (counts.get(name) || 0) + 1);
      });
      Object.values(index.series || {}).forEach((s) => { if (s && s.name && !counts.has(s.name)) counts.set(s.name, 0); });
      const needle = String(text || '').toLowerCase();
      return [...counts.entries()].filter(([name]) => !needle || name.toLowerCase().includes(needle))
        .sort((a, b) => a[0].localeCompare(b[0])).map(([name, items]) => ({ name, items }));
    },
  },
  {
    name: 'list_formats',
    title: 'List formats',
    description: 'Slot formats (a half hour\'s program length, break shape, credits treatment): the built-in ones and the owner\'s own.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    async run(args, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const builtIn = new Set(core.formats.BUILT_IN_FORMATS.map((f) => f.id));
      return core.formats.allFormats(config).map((f) => {
        const out = { id: f.id, label: f.label, builtIn: builtIn.has(f.id) };
        ['type', 'era', 'slotMinutes', 'programMinutes', 'breaksPerHalfHour', 'coldOpenMinutes', 'credits'].forEach((k) => { if (f[k] != null) out[k] = f[k]; });
        return out;
      });
    },
  },
  {
    name: 'list_dayparts',
    title: 'List dayparts',
    description: 'The broadcast day (early morning, daytime, prime time, ...) with each part\'s start, for the box or one channel.',
    inputSchema: { type: 'object', properties: { channel: CHANNEL }, additionalProperties: false },
    annotations: READ,
    async run({ channel }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const ch = channel === undefined ? null : channelOf(config, channel);
      return core.dayparts.daypartsFor(config, ch).map((d) => ({
        id: d.id,
        label: d.label,
        start: core.dayparts.daypartTimeLabel(d.startMin, true),
        ...(d.sundayStartMin != null ? { sundayStart: core.dayparts.daypartTimeLabel(d.sundayStartMin, true) } : {}),
        ...(d.settings && Object.keys(d.settings).length ? { settings: d.settings } : {}),
      }));
    },
  },
  {
    name: 'list_ads',
    title: 'List the ad pool',
    description: 'Commercials, promos, bumpers and station IDs in the pool, with their traffic fields (advertiser, category, flight dates, dayparts, ratings, position, per-day limit).',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', maxLength: 40, description: 'commercial, bumper, station-id, ...' },
        text: { type: 'string', maxLength: 120 },
        category: { type: 'string', maxLength: 40 },
        advertiser: { type: 'string', maxLength: 120 },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
    annotations: READ,
    async run({ type, text, category, advertiser, limit = 100 }, ctx) {
      const { config } = await ctx.refresh();
      const pool = (config.interstitials && Array.isArray(config.interstitials.pool)) ? config.interstitials.pool : [];
      const needle = String(text || '').toLowerCase();
      const hits = pool.filter((e) => e
        && (!type || e.type === type)
        && (!category || e.category === category)
        && (!advertiser || String(e.advertiser || '').toLowerCase().includes(advertiser.toLowerCase()))
        && (!needle || [e.name, e.title, e.advertiser, e.file && e.file.path].some((v) => v && String(v).toLowerCase().includes(needle))));
      return {
        total: hits.length,
        ads: hits.slice(0, limit).map((e) => {
          const out = { id: e.id, type: e.type, name: e.name || e.title || (e.file ? baseName(e.file.path) : '') };
          if (e.file) { out.path = e.file.path; out.seconds = e.file.duration; }
          ['kind', 'advertiser', 'category', 'flight', 'dayparts', 'ratings', 'position', 'perDay', 'perHour', 'airs', 'weight', 'channelAffinity'].forEach((k) => {
            if (e[k] != null && !(Array.isArray(e[k]) && !e[k].length)) out[k] = e[k];
          });
          return out;
        }),
      };
    },
  },
  {
    name: 'list_settings',
    title: 'List settings',
    description: 'Settings an assistant may change with set_setting, with their current values, types and choices.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 80, description: 'Filter by words in the label, help or id' } }, additionalProperties: false },
    annotations: READ,
    async run({ text }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const needle = String(text || '').toLowerCase();
      return core.registry.SETTINGS.filter(core.registry.remoteEditable)
        .filter((e) => !needle || [e.id, e.label, e.help, e.synonyms].some((v) => v && String(v).toLowerCase().includes(needle)))
        .slice(0, 120)
        .map((e) => ({
          id: e.id,
          label: e.label,
          type: e.type,
          value: core.registry.boxValue(e, config),
          ...(e.choices ? { choices: e.choices.map(([v, l]) => ({ value: v, label: l })) } : {}),
          ...(e.range ? { range: e.range, ...(e.scale ? { storedScale: e.scale } : {}) } : {}),
          ...(e.help ? { help: e.help } : {}),
        }));
    },
  },
  {
    name: 'get_channel',
    title: 'Channel details',
    description: 'One channel in depth: its blocks (id, name, when they air, how many files), grid slots, broadcast hours, ads switch, and every setting it sets for itself (with the box value it overrides).',
    inputSchema: { type: 'object', properties: { channel: CHANNEL }, required: ['channel'], additionalProperties: false },
    annotations: READ,
    async run({ channel }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const ch = channelOf(config, channel);
      const own = (owner, level) => core.registry.listOverrides(owner, level).map(({ entry, value }) => ({
        id: entry.id, label: entry.label, value, box: core.registry.boxValue(entry, config),
      }));
      return {
        number: ch.number,
        name: ch.name || '',
        files: Array.isArray(ch.files) ? ch.files.length : 0,
        adsEnabled: ch.adsEnabled !== false,
        ...(ch.broadcastHours && ch.broadcastHours.enabled ? { broadcastHours: ch.broadcastHours } : {}),
        blocks: (ch.blocks || []).filter(Boolean).map((b) => ({
          id: b.id,
          name: itemName(b) || '',
          trigger: b.trigger || null,
          files: Array.isArray(b.files) ? b.files.length : 0,
          ...(b.priority != null ? { priority: b.priority } : {}),
          ...(b.simulcast != null ? { simulcast: b.simulcast } : {}),
          settings: own(b, 'block'),
        })),
        gridSlots: copySlots(ch).map((x) => ({ id: x.id, label: x.label || '', days: x.days, start: x.start, length: x.length })),
        settings: own(ch, 'channel'),
      };
    },
  },
  {
    name: 'explain_airing',
    title: 'Why this is on',
    description: 'What a channel airs at a moment (now by default) and why: which grid slot, block or loop decided it, which blocks were outranked or empty, how far into the program it is, whether a break is on, and which ad rule (flow, preset, block, channel or box) picks the ads.',
    inputSchema: { type: 'object', properties: { channel: CHANNEL, at: TIME }, required: ['channel'], additionalProperties: false },
    annotations: READ,
    async run({ channel, at }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const ch = channelOf(config, channel);
      const atMs = parseTime(at, core.state.viewNow());
      const info = core.query.explainLayers(ch, atMs);
      const plain = core.query.explainAt(ch, atMs);
      const pos = plain.position;
      return {
        channel: ch.number,
        at: localIso(atMs),
        onAir: info.onAir !== false,
        source: describeSource(info.source, ch),
        program: pos && pos.file ? { ...describeFile(pos.file), secondsIntoAiring: Math.round(pos.offset || 0), airingSeconds: Math.round(pos.file.duration || 0) } : null,
        ...(plain.break ? { break: { type: plain.break.type || 'break', ...(plain.break.label ? { label: plain.break.label } : {}), ...(Number.isFinite(plain.break.windowStart) ? { start: localIso(plain.break.windowStart), end: localIso(plain.break.windowEnd) } : {}) } } : {}),
        layers: info.layers.map((l) => ({ group: l.group, kind: l.kind, role: l.role, reason: l.reason, ...(itemName(l.item) ? { name: itemName(l.item) } : {}) })),
      };
    },
  },
  {
    name: 'find_airings',
    title: 'When is it on',
    description: 'Search the schedule for a title (or file name) across channels over the next days: every airing with its channel and time. Default the next 2 days, at most 7.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 2, maxLength: 120 },
        from: TIME,
        days: { type: 'number', minimum: 0.25, maximum: 7 },
        channels: { type: 'array', items: CHANNEL, maxItems: 200 },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: READ,
    async run({ text, from, days = 2, channels, limit = 50 }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const fromMs = parseTime(from, core.state.viewNow());
      const toMs = fromMs + days * DAY;
      const needle = text.toLowerCase();
      const wanted = channels ? new Set(channels.map(Number)) : null;
      const hits = [];
      (config.channels || []).filter((ch) => ch && (!wanted || wanted.has(Number(ch.number)))).forEach((ch) => {
        let sched;
        try { sched = core.query.querySchedule(ch, fromMs, toMs, { breaks: false, offAir: false }); } catch (e) { return; }
        sched.programs.forEach((p) => {
          const f = describeFile(p.file);
          if ([f.title, f.path, f.series].some((v) => v && String(v).toLowerCase().includes(needle))) {
            hits.push({ channel: ch.number, name: ch.name || '', ...describeAiring(p) });
          }
        });
      });
      hits.sort((a, b) => a.start.localeCompare(b.start));
      return { from: localIso(fromMs), to: localIso(toMs), total: hits.length, airings: hits.slice(0, limit) };
    },
  },
  {
    name: 'get_setting',
    title: 'Read a setting',
    description: 'A setting\'s effective value and where it comes from (block, channel at that daypart, channel, box daypart, box or default), for the box or a channel (and block), at a time when dayparts matter.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', pattern: '^[a-z0-9-]{1,80}$' }, channel: CHANNEL, block: { type: 'string', maxLength: 80 }, at: TIME },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: READ,
    async run({ id, channel, block, at }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const entry = core.registry.settingById(id);
      if (!entry) throw new Error(`No setting "${id}". Call list_settings.`);
      if (block !== undefined && channel === undefined) throw new Error('A block needs its channel.');
      const ch = channel === undefined ? null : channelOf(config, channel);
      const b = block === undefined ? null : blockOf(ch, block);
      const atMs = at === undefined ? null : parseTime(at, core.state.viewNow());
      const { value, layer } = core.registry.settingSource(entry, { ch, block: b, config, ...(atMs != null ? { atMs } : {}) });
      return {
        id: entry.id,
        label: entry.label,
        value,
        from: layer,
        type: entry.type,
        ...(entry.choices ? { choices: entry.choices.map(([v, l]) => ({ value: v, label: l })) } : {}),
        perChannel: !!(entry.override && entry.override.channel),
        perBlock: !!(entry.override && entry.override.block),
        changeWith: [
          ...(core.registry.remoteEditable(entry) ? ['set_setting'] : []),
          ...(entry.override && entry.remote !== false ? ['set_channel_setting'] : []),
        ],
      };
    },
  },
  {
    name: 'list_saved_queries',
    title: 'Saved library queries',
    description: 'The library\'s saved queries (the smart-channel rules) and channel presets, with how many items each query matches now.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    async run(args, ctx) {
      const core = await ctx.core();
      const index = await ctx.library();
      const items = Object.values(index.items || {});
      const count = (where) => { try { return core.library.runQuery(items, where).length; } catch (e) { return null; } };
      return {
        queries: Object.values(index.queries || {}).filter(Boolean).map((q) => ({ id: q.id, name: q.name || q.label || q.id, where: q.where, matches: count(q.where) })),
        presets: Object.values(index.presets || {}).filter(Boolean).map((p) => ({ id: p.id, name: p.name || p.label || p.id })),
      };
    },
  },
  {
    name: 'preview_grid_slot',
    title: 'Preview a grid booking',
    description: 'Try a booking without making it: the slot book_grid_slot would add, its next airings, any slots it would overlap, and what changes on the channel\'s schedule over the next days. Takes the same arguments as book_grid_slot (plus daysAhead). Needs only a READ session.',
    inputSchema: { ...BOOK_SCHEMA, properties: { ...BOOK_SCHEMA.properties, daysAhead: { type: 'integer', minimum: 1, maximum: 7, description: 'How far to compare the schedule (default 2 days)' } } },
    annotations: READ,
    async run(args, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const ch = channelOf(config, args.channel);
      const { slots, slot } = buildBooking(core, config, ch, args);
      const proposed = core.query.proposeEdit(config, ch.number, [{ type: 'channel.setFields', channel: ch.number, fields: { grid: { ...(ch.grid || {}), slots } } }]);
      const now = core.state.viewNow();
      const to = now + (args.daysAhead || 2) * DAY;
      const diff = core.query.diffSchedules(ch, proposed.channel, now, to, { breaks: false, afterConfig: proposed.config });
      return {
        slot: { id: slot.id, label: slot.label || '', days: slot.days, start: slot.start, length: slot.length, episodes: slot.files.length, perAiring: core.grid.episodesPerAiring(slot) },
        nextAirings: core.grid.nextAirings(proposed.channel, slot, now, 3).map((a) => ({ start: localIso(a.startMs), episodes: a.files.map(describeFile) })),
        overlaps: core.grid.overlappingSlots(proposed.channel).filter((pair) => pair.includes(slot.id)),
        changes: {
          window: { from: localIso(now), to: localIso(to) },
          changedRanges: diff.changed.slice(0, 50).map((r) => ({ start: localIso(r.start), end: localIso(r.end) })),
          noLongerAiring: diff.removed.slice(0, 40).map(describeAiring),
          newlyAiring: diff.added.slice(0, 40).map(describeAiring),
        },
      };
    },
  },
  {
    name: 'get_program_log',
    title: 'Program log',
    description: 'A channel\'s program log, like a station\'s printed log: second by second, each program and where it came from (grid slot and format, special, block, loop), its parts, and every break with each spot and why it is there (handpicked, advertiser, category, flight, swapped by traffic, unsold time). Default the next hour from the top of the hour, at most 24.',
    inputSchema: {
      type: 'object',
      properties: { channel: CHANNEL, from: TIME, hours: { type: 'number', minimum: 0.25, maximum: 24 }, text: { type: 'boolean', description: 'Return the printed text instead of rows' } },
      required: ['channel'],
      additionalProperties: false,
    },
    annotations: READ,
    async run({ channel, from, hours = 1, text = false }, ctx) {
      const { config } = await ctx.refresh();
      const core = await ctx.core();
      const ch = channelOf(config, channel);
      const now = core.state.viewNow();
      const fromMs = from === undefined ? new Date(now).setMinutes(0, 0, 0) : parseTime(from, now);
      const { rows, truncated } = core.log.programLog(ch, fromMs, fromMs + hours * HOUR);
      if (text) return { text: core.log.logText(ch, rows), ...(truncated ? { truncated: true } : {}) };
      return {
        channel: ch.number,
        from: localIso(fromMs),
        ...(truncated ? { truncated: true } : {}),
        rows: rows.map((r) => ({ start: localIso(r.startMs), seconds: Math.round((r.endMs - r.startMs) / 1000), kind: r.kind, title: r.title, ...(r.detail ? { detail: r.detail } : {}), ...(r.reason ? { why: r.reason } : {}) })),
      };
    },
  },
  {
    name: 'tune',
    title: 'Tune the TV',
    description: 'Change the channel on the TV (turns it on if needed). Needs a WRITE session and changes allowed on the box.',
    write: true,
    inputSchema: { type: 'object', properties: { channel: CHANNEL }, required: ['channel'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run({ channel }, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const ch = channelOf(live.config, channel);
      const result = await ctx.client.post('/api/mcp/tune', { channel: ch.number });
      return { tuned: !!(result && result.ok), channel: ch.number, name: ch.name || '' };
    },
  },
  {
    name: 'book_grid_slot',
    title: 'Book a grid slot',
    description: 'Book a slot on a channel\'s grid: on these days, from this time, for this long, airing one of the channel\'s programs (a folder, see get_grid\'s programs) or the listed files. Episodes rotate in order (or shuffled) from airing to airing. Needs a WRITE session.',
    write: true,
    inputSchema: BOOK_SCHEMA,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const core = await ctx.core();
      const ch = channelOf(live.config, args.channel);
      const { slots, slot } = buildBooking(core, live.config, ch, args);
      return saveGrid(ctx, live, ch, slots, slot.id);
    },
  },
  {
    name: 'move_grid_slot',
    title: 'Move a grid slot',
    description: 'Change a booked slot\'s days, start time or length. Needs a WRITE session.',
    write: true,
    inputSchema: { type: 'object', properties: { channel: CHANNEL, slot: SLOT_ID, days: DAYS, start: START, length: LENGTH }, required: ['channel', 'slot'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const core = await ctx.core();
      const ch = channelOf(live.config, args.channel);
      if (args.days === undefined && args.start === undefined && args.length === undefined) throw new Error('Give days, start or length to change.');
      if (args.start !== undefined && core.grid.minutesOf(args.start) == null) throw new Error('start must be a time of day, HH:MM');
      const slots = copySlots(ch);
      const slot = slots.find((s) => s.id === args.slot);
      if (!slot) throw new Error(`CH ${ch.number} has no slot "${args.slot}". Call get_grid.`);
      if (args.days !== undefined) slot.days = args.days.slice().sort((a, b) => a - b);
      if (args.start !== undefined) slot.start = args.start.padStart(5, '0');
      if (args.length !== undefined) slot.length = args.length;
      return saveGrid(ctx, live, ch, slots, slot.id);
    },
  },
  {
    name: 'remove_grid_slot',
    title: 'Remove a grid slot',
    description: 'Remove a booked slot from a channel\'s grid; those hours go back to the channel\'s blocks and loop. Needs a WRITE session.',
    write: true,
    inputSchema: { type: 'object', properties: { channel: CHANNEL, slot: SLOT_ID }, required: ['channel', 'slot'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const ch = channelOf(live.config, args.channel);
      const slots = ch.grid && Array.isArray(ch.grid.slots) ? ch.grid.slots : [];
      if (!slots.some((s) => s.id === args.slot)) throw new Error(`CH ${ch.number} has no slot "${args.slot}". Call get_grid.`);
      return saveGrid(ctx, live, ch, slots.filter((s) => s.id !== args.slot).map((s) => JSON.parse(JSON.stringify(s))), null);
    },
  },
  {
    name: 'update_grid_slot',
    title: 'Edit a grid slot',
    description: 'Change a booked slot\'s name, format, episodes per airing or rotation (order, start date, shared list). "" clears format (Auto), share (none) or perAiring 0 (as many as fit). Needs a WRITE session.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        channel: CHANNEL,
        slot: SLOT_ID,
        label: { type: 'string', maxLength: 60 },
        format: { type: 'string', maxLength: 64, description: 'A format id from list_formats, or "" for Auto' },
        perAiring: { type: 'integer', minimum: 0, maximum: 24, description: '0 for as many as fit' },
        order: { type: 'string', enum: ['inOrder', 'seasons', 'shuffle', 'sequence'], description: 'sequence: the same files every airing, in the order given, unfitted, no ad breaks (length follows the files)' },
        from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        share: { type: 'string', maxLength: 40, description: '"" for none' },
      },
      required: ['channel', 'slot'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const core = await ctx.core();
      const ch = channelOf(live.config, args.channel);
      const changes = ['label', 'format', 'perAiring', 'order', 'from', 'share'].filter((k) => args[k] !== undefined);
      if (!changes.length) throw new Error('Give label, format, perAiring, order, from or share to change.');
      const slots = copySlots(ch);
      const slot = slots.find((x) => x.id === args.slot);
      if (!slot) throw new Error(`CH ${ch.number} has no slot "${args.slot}". Call get_grid.`);
      if (args.format && !core.formats.allFormats(live.config).some((f) => f.id === args.format)) throw new Error(`No format "${args.format}". Call list_formats.`);
      const setOrDrop = (obj, key, value) => { if (value === '' || value === 0) delete obj[key]; else obj[key] = value; };
      if (args.label !== undefined) setOrDrop(slot, 'label', args.label);
      if (args.format !== undefined) setOrDrop(slot, 'format', args.format);
      if (args.perAiring !== undefined) setOrDrop(slot, 'perAiring', args.perAiring);
      slot.rotation = { order: 'inOrder', ...(slot.rotation || {}) };
      if (args.order !== undefined) {
        slot.rotation.order = args.order;
        if (args.order === 'sequence') slot.length = Math.max(1, core.grid.sequenceMinutes(slot.files || []));
      }
      if (args.from !== undefined) slot.rotation.from = args.from;
      if (args.share !== undefined) setOrDrop(slot.rotation, 'share', args.share);
      return saveGrid(ctx, live, ch, slots, slot.id);
    },
  },
  {
    name: 'set_channel_setting',
    title: 'Change a channel\'s own setting',
    description: 'Give a channel (or one of its blocks) its own value for a setting that can differ per channel or block (get_setting says which), e.g. ad break timing or fit to time slots. null makes it follow the level above again. Needs a WRITE session.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: { channel: CHANNEL, block: { type: 'string', maxLength: 80 }, id: { type: 'string', pattern: '^[a-z0-9-]{1,80}$' }, value: { type: ['string', 'number', 'boolean', 'null'] } },
      required: ['channel', 'id', 'value'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run({ channel, block, id, value }, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const core = await ctx.core();
      const ch = channelOf(live.config, channel);
      const level = block === undefined ? 'channel' : 'block';
      const owner = block === undefined ? ch : blockOf(ch, block);
      const entry = core.registry.settingById(id);
      if (!entry) throw new Error(`No setting "${id}". Call list_settings or get_setting.`);
      if (!entry.override || !entry.override[level]) throw new Error(`"${entry.label}" can't be set per ${level}.`);
      if (entry.remote === false) throw new Error(`"${entry.label}" can only be changed at the box.`);
      if (value !== null) {
        const checked = core.registry.coerceSettingValue(entry, value);
        if (!checked.ok) throw new Error(`${entry.label}: ${checked.reason}`);
      }
      const before = core.registry.settingSource(entry, { ch, block: level === 'block' ? owner : null, config: live.config });
      const result = await ctx.send([{ type: 'owner.setSettings', channel: ch.number, ...(level === 'block' ? { block } : {}), values: { [id]: value } }], live.revision);
      const after = await ctx.refresh();
      const fresh = channelOf(after.config, ch.number);
      const now = core.registry.settingSource(entry, { ch: fresh, block: level === 'block' ? blockOf(fresh, block) : null, config: after.config });
      return { ok: !!result.ok, id, label: entry.label, before: { value: before.value, from: before.layer }, after: { value: now.value, from: now.layer }, revision: after.revision };
    },
  },
  {
    name: 'book_exception',
    title: 'Book a special, preemption or marathon',
    description: 'Change one date on a channel\'s grid: a special (one program), a marathon (a series in order, as many episodes as fit) or a preemption (the slots it covers don\'t air; the blocks and loop do). Slots it covers are preempted and their episodes slip to the next airing. overrun makes it run long and pushes the rest of that night. Check the result with get_schedule. Needs a WRITE session.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        channel: CHANNEL,
        kind: { type: 'string', enum: ['special', 'preempt', 'marathon', 'stunt'] },
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD' },
        start: START,
        length: { type: 'integer', minimum: 5, maximum: 1440, description: 'Minutes booked' },
        program: { type: 'string', maxLength: 300, description: 'A program label or key from get_grid (special or marathon)' },
        paths: { type: 'array', items: { type: 'string', maxLength: 1000 }, minItems: 1, maxItems: 50, description: 'Files from the channel\'s playlists, instead of a program' },
        fromEpisode: { type: 'integer', minimum: 0, maximum: 10000, description: 'Marathon: index of the first episode' },
        overrun: { type: 'integer', minimum: 0, maximum: 240, description: 'Minutes it runs long' },
        live: { type: 'boolean', description: 'Special only: runs as long as its recording (a sports feed), with its own breaks' },
        parts: {
          type: 'array', minItems: 1, maxItems: 12, description: 'Stunt night: its programs in airing order',
          items: {
            type: 'object',
            properties: {
              program: { type: 'string', maxLength: 300, description: 'A program label or key from get_grid' },
              episode: { type: 'integer', minimum: 0, maximum: 10000, description: 'Index of the episode (default the first)' },
              length: { type: 'integer', minimum: 15, maximum: 360, description: 'Minutes this part fills' },
            },
            required: ['program', 'length'],
            additionalProperties: false,
          },
        },
        label: { type: 'string', maxLength: 60 },
        format: { type: 'string', maxLength: 64 },
      },
      required: ['channel', 'kind', 'date', 'start', 'length'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const core = await ctx.core();
      const ch = channelOf(live.config, args.channel);
      if (core.grid.minutesOf(args.start) == null) throw new Error('start must be a time of day, HH:MM');
      if (args.format && !core.formats.allFormats(live.config).some((f) => f.id === args.format)) throw new Error(`No format "${args.format}". Call list_formats.`);
      let files = null;
      let program = null;
      let label = args.label;
      let parts = null;
      if (args.live && args.kind !== 'special') throw new Error('Only a special can be live.');
      if (args.kind === 'stunt') {
        if (!args.parts || args.program || args.paths) throw new Error('A stunt night needs parts (and no program or paths).');
        const programs = core.grid.programsFor(ch);
        parts = args.parts.map((part) => {
          const want = part.program.toLowerCase();
          const p = programs.find((x) => x.key.toLowerCase() === want) || programs.find((x) => x.label.toLowerCase() === want) || programs.find((x) => x.label.toLowerCase().includes(want));
          if (!p) throw new Error(`CH ${ch.number} has no program "${part.program}". Its programs: ${programs.map((x) => x.label).join(', ') || 'none'}.`);
          const f = p.files[Math.min(p.files.length - 1, part.episode || 0)];
          return { label: p.label, program: p.key, files: [core.grid.slotFile(f)], length: part.length };
        });
      } else if (args.parts) {
        throw new Error('parts are for a stunt night.');
      }
      if (args.kind !== 'preempt' && args.kind !== 'stunt') {
        if (!args.program === !args.paths) throw new Error('A special or marathon needs either program or paths.');
        const programs = core.grid.programsFor(ch);
        if (args.program) {
          const want = args.program.toLowerCase();
          const p = programs.find((x) => x.key.toLowerCase() === want) || programs.find((x) => x.label.toLowerCase() === want) || programs.find((x) => x.label.toLowerCase().includes(want));
          if (!p) throw new Error(`CH ${ch.number} has no program "${args.program}". Its programs: ${programs.map((x) => x.label).join(', ') || 'none'}.`);
          files = (args.kind === 'special' ? p.files.slice(0, 1) : p.files).map(core.grid.slotFile);
          program = p.key;
          label = label || p.label;
        } else {
          const byPath = new Map(programs.flatMap((p) => p.files).map((f) => [f.path, f]));
          const missing = args.paths.filter((x) => !byPath.has(x));
          if (missing.length) throw new Error(`Not on CH ${ch.number}'s playlists (or no known length): ${missing.slice(0, 5).join(', ')}`);
          files = args.paths.map((x) => core.grid.slotFile(byPath.get(x)));
        }
      } else if (args.program || args.paths) {
        throw new Error('A preemption airs what is underneath: give no program or paths.');
      }
      const grid = { slots: [], ...JSON.parse(JSON.stringify(ch.grid || {})) };
      const exceptions = Array.isArray(grid.exceptions) ? grid.exceptions : [];
      let n = exceptions.length + 1;
      while (exceptions.some((x) => x.id === `x-${n}`)) n += 1;
      const ex = {
        id: `x-${n}`, kind: args.kind, date: args.date, start: args.start.padStart(5, '0'),
        length: parts ? parts.reduce((sum, p) => sum + p.length, 0) : args.length,
        ...(parts ? { parts } : {}), ...(args.live ? { live: true } : {}),
        ...(label ? { label: label.slice(0, 60) } : {}), ...(files ? { files } : {}), ...(program ? { program } : {}),
        ...(args.kind === 'marathon' && args.fromEpisode ? { fromEpisode: args.fromEpisode } : {}),
        ...(args.overrun ? { overrun: args.overrun } : {}), ...(args.format ? { format: args.format } : {}),
      };
      grid.exceptions = [...exceptions, ex];
      const result = await ctx.send([{ type: 'channel.setFields', channel: ch.number, fields: { grid } }], live.revision);
      const after = await ctx.refresh();
      const fresh = channelOf(after.config, ch.number);
      const saved = (fresh.grid.exceptions || []).find((x) => x.id === ex.id);
      const w = core.grid.exceptionWindow(saved);
      const preempted = core.grid.slotsOf(fresh).filter((slot) => [-1, 0].some((k) => {
        const d = new Date(w.dayMs); d.setDate(d.getDate() + k);
        const taken = core.grid.preemptionOf(fresh, slot, d.getTime());
        return taken && taken.id === ex.id;
      })).map((slot) => slot.label || slot.id);
      return { ok: !!result.ok, revision: after.revision, exception: { id: ex.id, kind: ex.kind, label: ex.label || '', start: localIso(w.startMs), end: localIso(w.endMs) }, preempts: preempted };
    },
  },
  {
    name: 'remove_exception',
    title: 'Remove a special, preemption or marathon',
    description: 'Remove an exception from a channel\'s grid (ids from get_grid); the slots it covered air as booked. Needs a WRITE session.',
    write: true,
    inputSchema: { type: 'object', properties: { channel: CHANNEL, exception: { type: 'string', minLength: 1, maxLength: 64 } }, required: ['channel', 'exception'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const ch = channelOf(live.config, args.channel);
      const grid = JSON.parse(JSON.stringify(ch.grid || {}));
      const list = Array.isArray(grid.exceptions) ? grid.exceptions : [];
      if (!list.some((x) => x.id === args.exception)) throw new Error(`CH ${ch.number} has no exception "${args.exception}". Call get_grid.`);
      grid.exceptions = list.filter((x) => x.id !== args.exception);
      if (!grid.exceptions.length) delete grid.exceptions;
      const result = await ctx.send([{ type: 'channel.setFields', channel: ch.number, fields: { grid: { slots: [], ...grid } } }], live.revision);
      return { ok: !!result.ok, removed: args.exception };
    },
  },
  {
    name: 'set_block_schedule',
    title: 'Change when a block airs',
    description: 'Change a schedule block\'s days, hours (whole hours, start and end) or priority (get_channel lists blocks). Needs a WRITE session.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        channel: CHANNEL,
        block: { type: 'string', minLength: 1, maxLength: 80 },
        days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, maxItems: 7, uniqueItems: true, description: 'Weekdays, 0 = Sunday; [] for every day' },
        startHour: { type: 'integer', minimum: 0, maximum: 23 },
        endHour: { type: 'integer', minimum: 0, maximum: 23 },
        priority: { type: 'number', minimum: -1000, maximum: 1000 },
      },
      required: ['channel', 'block'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const ch = channelOf(live.config, args.channel);
      blockOf(ch, args.block);
      if ((args.startHour === undefined) !== (args.endHour === undefined)) throw new Error('Give startHour and endHour together.');
      const commands = [];
      if (args.days !== undefined) commands.push({ type: 'block.setDays', channel: ch.number, id: args.block, days: args.days });
      if (args.startHour !== undefined) commands.push({ type: 'block.setHours', channel: ch.number, id: args.block, startHour: args.startHour, endHour: args.endHour });
      if (args.priority !== undefined) commands.push({ type: 'block.setPriority', channel: ch.number, id: args.block, priority: args.priority });
      if (!commands.length) throw new Error('Give days, startHour/endHour or priority to change.');
      const result = await ctx.send(commands, live.revision);
      const after = await ctx.refresh();
      const b = blockOf(channelOf(after.config, ch.number), args.block);
      return { ok: !!result.ok, block: { id: b.id, name: itemName(b) || '', trigger: b.trigger || null, ...(b.priority != null ? { priority: b.priority } : {}) } };
    },
  },
  {
    name: 'set_ad_traffic',
    title: 'Change an ad\'s traffic',
    description: 'Set a pool ad\'s traffic fields (ids from list_ads): advertiser, category, flight dates, dayparts, ratings, position in its break, a daily or hourly limit, and how often it airs. null clears a field. Needs a WRITE session.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, maxLength: 200 },
        advertiser: { type: ['string', 'null'], maxLength: 120 },
        category: { type: ['string', 'null'], maxLength: 40 },
        flight: { type: ['object', 'null'], properties: { from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } }, additionalProperties: false },
        dayparts: { type: ['array', 'null'], items: { type: 'string', maxLength: 40 }, maxItems: 20 },
        ratings: { type: ['array', 'null'], items: { type: 'string', maxLength: 10 }, maxItems: 20 },
        position: { type: ['string', 'null'], enum: ['first', 'last', 'any', null] },
        perDay: { type: ['integer', 'null'], minimum: 0, maximum: 100 },
        perHour: { type: ['integer', 'null'], minimum: 0, maximum: 20 },
        airs: { type: ['string', 'null'], enum: ['handpicked', 'often', 'normal', 'rarely', 'never', null] },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const core = await ctx.core();
      const pool = (live.config.interstitials && live.config.interstitials.pool) || [];
      const entry = pool.find((e) => e && e.id === args.id);
      if (!entry) throw new Error(`No ad "${args.id}" in the pool. Call list_ads.`);
      const { id, ...rest } = args;
      if (!Object.keys(rest).length) throw new Error('Give a traffic field to change.');
      const categories = new Set(core.traffic.TRAFFIC_CATEGORIES.map(([cid]) => cid));
      if (rest.category && !categories.has(rest.category)) throw new Error(`category must be one of: ${[...categories].join(', ')}`);
      const ratings = new Set(core.traffic.TRAFFIC_RATINGS);
      if (rest.ratings && rest.ratings.some((r) => !ratings.has(r))) throw new Error(`ratings must be from: ${[...ratings].join(', ')}`);
      const partIds = new Set(core.dayparts.boxDayparts(live.config).map((d) => d.id));
      if (rest.dayparts && rest.dayparts.some((d) => !partIds.has(d))) throw new Error(`dayparts must be from: ${[...partIds].join(', ')}`);
      // null (and an empty list, 'any', 0, 'normal') clears a field: stored as null, which traffic and the ad
      // weights read as unset (JSON can't carry the undefined that item.set would delete).
      const fields = {};
      Object.entries(rest).forEach(([k, v]) => {
        const clear = v === null || (Array.isArray(v) && !v.length) || (k === 'position' && v === 'any') || ((k === 'perDay' || k === 'perHour') && v === 0) || (k === 'airs' && v === 'normal');
        fields[k] = clear ? null : v;
      });
      const result = await ctx.send([{ type: 'item.set', collection: 'pool', id, fields }], live.revision);
      const after = await ctx.refresh();
      const fresh = ((after.config.interstitials && after.config.interstitials.pool) || []).find((e) => e.id === id) || {};
      const out = {};
      ['advertiser', 'category', 'flight', 'dayparts', 'ratings', 'position', 'perDay', 'perHour', 'airs'].forEach((k) => { if (fresh[k] != null) out[k] = fresh[k]; });
      return { ok: !!result.ok, id, traffic: out };
    },
  },
  {
    name: 'update_library_items',
    title: 'Edit library items',
    description: 'Change library items (ids from search_library): title, kind, rating, description, series name/season/episode, and add or remove tags. At most 100 items a call. Needs a WRITE session.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, minItems: 1, maxItems: 100, uniqueItems: true },
        title: { type: 'string', maxLength: 200, description: 'Only with one id' },
        kind: { type: 'string', maxLength: 40 },
        rating: { type: 'string', maxLength: 10 },
        description: { type: 'string', maxLength: 2000 },
        series: { type: 'object', properties: { name: { type: 'string', maxLength: 200 }, season: { type: 'integer', minimum: 0, maximum: 9999 }, episode: { type: 'integer', minimum: 0, maximum: 9999 } }, additionalProperties: false },
        addTags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 60 }, maxItems: 20 },
        removeTags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 60 }, maxItems: 20 },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      if (args.title !== undefined && args.ids.length !== 1) throw new Error('A title is for one item at a time.');
      const index = await ctx.library(true);
      const items = index.items || {};
      const missing = args.ids.filter((id) => !items[id]);
      if (missing.length) throw new Error(`Not in the library: ${missing.slice(0, 5).join(', ')}`);
      const updates = args.ids.map((id) => {
        const item = items[id];
        const fields = {};
        ['title', 'kind', 'rating', 'description'].forEach((k) => { if (args[k] !== undefined) fields[k] = args[k]; });
        if (args.series) fields.series = { ...(item.series || {}), ...args.series };
        if (args.addTags || args.removeTags) {
          const drop = new Set((args.removeTags || []).map((t) => t.toLowerCase()));
          const tags = (Array.isArray(item.tags) ? item.tags : []).filter((t) => !drop.has(String(t).toLowerCase()));
          (args.addTags || []).forEach((t) => { if (!tags.some((x) => String(x).toLowerCase() === t.toLowerCase())) tags.push(t); });
          fields.tags = tags;
        }
        return { id, fields };
      }).filter((u) => Object.keys(u.fields).length);
      if (!updates.length) throw new Error('Give something to change: title, kind, rating, description, series, addTags or removeTags.');
      const data = await ctx.client.post('/api/mcp/library/applyItemUpdates', { updates }).catch((e) => {
        if (e.status === 403 && /not paired for control/i.test(e.message)) throw new Error('This session can only read. Ask for the WRITE pairing code at SYSTEM › NETWORK › AI ASSISTANTS and call pair with it.');
        throw e;
      });
      ctx.forgetLibrary();
      return { ok: true, changed: data && data.result ? data.result.changed : 0 };
    },
  },
  {
    name: 'set_setting',
    title: 'Change a setting',
    description: 'Set one box setting by id (from list_settings). null puts it back to its default. Settings that only a person at the box may change (network, updates, PIN lock, PC power, plug-ins) are refused. Needs a WRITE session.',
    write: true,
    inputSchema: { type: 'object', properties: { id: { type: 'string', pattern: '^[a-z0-9-]{1,80}$' }, value: { type: ['string', 'number', 'boolean', 'null'] } }, required: ['id', 'value'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run({ id, value }, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const core = await ctx.core();
      const entry = core.registry.settingById(id);
      if (!entry) throw new Error(`No setting "${id}". Call list_settings.`);
      if (!core.registry.remoteEditable(entry)) throw new Error(`"${entry.label}" can only be changed at the box.`);
      const checked = core.registry.coerceSettingValue(entry, value);
      if (!checked.ok) throw new Error(`${entry.label}: ${checked.reason}`);
      const before = core.registry.boxValue(entry, live.config);
      const result = await ctx.send([{ type: 'settings.set', path: entry.path, value: checked.value }], live.revision);
      const after = await ctx.refresh();
      return { ok: !!result.ok, id, label: entry.label, before, value: core.registry.boxValue(entry, after.config), revision: after.revision };
    },
  },
];

/**
 * Sends a channel's new slot list as one channel.setFields and reports the result.
 * @param {object} ctx The tool context.
 * @param {object} live The `refresh()` result the edit was built from.
 * @param {object} ch The channel.
 * @param {Array<object>} slots The new slot list.
 * @param {?string} slotId The slot to report on, or null.
 * @returns {Promise<object>} `{ ok, revision, slot, nextAirings, overlaps }`.
 */
async function saveGrid(ctx, live, ch, slots, slotId) {
  const grid = { ...(ch.grid || {}), slots };
  const result = await ctx.send([{ type: 'channel.setFields', channel: ch.number, fields: { grid } }], live.revision);
  const after = await ctx.refresh();
  const core = await ctx.core();
  const fresh = channelOf(after.config, ch.number);
  const slot = slotId && fresh.grid && fresh.grid.slots ? fresh.grid.slots.find((s) => s.id === slotId) : null;
  return {
    ok: !!result.ok,
    revision: after.revision,
    channel: fresh.number,
    slots: fresh.grid && fresh.grid.slots ? fresh.grid.slots.length : 0,
    ...(slot ? {
      slot: { id: slot.id, label: slot.label || '', days: slot.days, start: slot.start, length: slot.length, episodes: slot.files.length },
      nextAirings: core.grid.nextAirings(fresh, slot, core.state.viewNow(), 3).map((a) => ({ start: localIso(a.startMs), episodes: a.files.map(describeFile) })),
    } : {}),
    overlaps: core.grid.overlappingSlots(fresh),
  };
}

/**
 * The tools as `tools/list` describes them.
 * @returns {Array<object>} `{ name, title, description, inputSchema, annotations }` per tool.
 */
function listTools() {
  return TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));
}

/**
 * Runs a tool call: checks its arguments, runs it, and wraps the answer as an MCP tool result.
 * @param {object} ctx The tool context.
 * @param {string} name The tool.
 * @param {object} args Its arguments.
 * @returns {Promise<object>} `{ content: [{ type: 'text', text }], isError? }`.
 */
async function callTool(ctx, name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { content: [{ type: 'text', text: `No tool "${name}".` }], isError: true };
  const bad = validateArgs(tool, args);
  if (bad) return { content: [{ type: 'text', text: `Invalid arguments: ${bad}.` }], isError: true };
  try {
    const result = await tool.run(args, ctx);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] };
  } catch (e) {
    return { content: [{ type: 'text', text: e && e.message ? e.message : String(e) }], isError: true };
  }
}

module.exports = { TOOLS, listTools, callTool, validateArgs, createToolContext, loadCore, parseTime, localIso };
