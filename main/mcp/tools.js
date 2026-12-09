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
  const [state, query, grid, dayparts, formats, registry, library, traffic] = await Promise.all([
    load('core/state.js'), load('core/schedule-query.js'), load('core/grid.js'), load('core/dayparts.js'),
    load('core/formats.js'), load('core/settings-registry.js'), load('library/query.js'), load('core/traffic.js'),
  ]);
  return { state, query, grid, dayparts, formats, registry, library, traffic };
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
     * @returns {Promise<object>} The index.
     */
    async library() {
      if (libraryCache.index && Date.now() - libraryCache.at < LIBRARY_CACHE_MS) return libraryCache.index;
      const data = await client.post('/api/mcp/library/getIndex', {});
      libraryCache = { at: Date.now(), index: data.result || {} };
      return libraryCache.index;
    },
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
    description: 'A channel\'s booked grid slots (SCHEDULE › GRID): days, start, length, what each airs, its rotation and its next airings; plus the programs (folders) that can be booked into a slot.',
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
          ? core.grid.nextAirings(ch, slot, now, airings).map((a) => ({ start: localIso(a.startMs), episodes: a.files.map(describeFile) }))
          : [],
      }));
      return {
        channel: ch.number,
        name: ch.name || '',
        slots,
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
    inputSchema: {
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
        order: { type: 'string', enum: ['inOrder', 'seasons', 'shuffle'] },
        from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Rotation start date, YYYY-MM-DD (default today)' },
        share: { type: 'string', maxLength: 40, description: 'Slots with the same share key rotate through one list together' },
      },
      required: ['channel', 'days', 'start', 'length'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, ctx) {
      const live = await ctx.refresh();
      requireWrites(live);
      const core = await ctx.core();
      const ch = channelOf(live.config, args.channel);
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
      if (args.format && !core.formats.allFormats(live.config).some((f) => f.id === args.format)) throw new Error(`No format "${args.format}". Call list_formats.`);
      const slots = ch.grid && Array.isArray(ch.grid.slots) ? ch.grid.slots.map((s) => JSON.parse(JSON.stringify(s))) : [];
      let n = slots.length + 1;
      while (slots.some((s) => s.id === `slot-${n}`)) n += 1;
      const slot = {
        id: `slot-${n}`,
        days: args.days.slice().sort((a, b) => a - b),
        start: args.start.padStart(5, '0'),
        length: args.length,
        ...(label ? { label: label.slice(0, 60) } : {}),
        files,
        ...(program ? { program } : {}),
        ...(args.format ? { format: args.format } : {}),
        ...(args.perAiring ? { perAiring: args.perAiring } : {}),
        rotation: { order: args.order || 'inOrder', from: args.from || dateOf(core.state.viewNow()), ...(args.share ? { share: args.share } : {}) },
      };
      slots.push(slot);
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
      const slots = ch.grid && Array.isArray(ch.grid.slots) ? ch.grid.slots.map((s) => JSON.parse(JSON.stringify(s))) : [];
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
