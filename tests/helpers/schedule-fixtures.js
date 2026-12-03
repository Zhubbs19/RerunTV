// Shared fixtures for schedule and break tests (docs/design/19 G11): one place that builds a
// channel, its blocks, an ad pool and the box config, plus a seeded generator of varied configs
// for invariant and golden tests. Not a test file itself (scripts/run-tests.js only runs
// tests/*.test.js).
process.env.TZ = process.env.TZ || 'America/New_York';
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false }), api: {} };

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// A fixed Monday, local midnight, so every test reads the same clock.
const D0 = new Date(2026, 11, 1, 0, 0, 0, 0).getTime();

/**
 * Imports a renderer module by its path under renderer/js.
 * @param {string} name e.g. 'core/schedule.js'.
 * @returns {Promise<object>} The module.
 */
const load = (name) => import(pathToFileURL(path.join(__dirname, '..', '..', 'renderer', 'js', name)).href);

/**
 * The schedule modules most tests need, loaded once.
 * @returns {Promise<object>} `{ state, schedule, ib, fit, registry, commands, index }`.
 */
async function modules() {
  const [state, schedule, ib, fit, registry, commands, index] = await Promise.all([
    load('core/state.js'), load('core/schedule.js'), load('core/interstitials.js'), load('core/fit.js'),
    load('core/settings-registry.js'), load('core/commands.js'), load('core/config-index.js'),
  ]);
  return { state, schedule, ib, fit, registry, commands, index };
}

/**
 * An ad pool entry.
 * @param {string} id Its id (also its file name).
 * @param {number} duration Seconds.
 * @param {string} [type='commercial'] The pool type.
 * @param {object} [extra] More fields.
 * @returns {object} The entry.
 */
function ad(id, duration, type = 'commercial', extra = {}) {
  return { id, type, channelAffinity: 'any', weight: 1, file: { path: `${id}.mp4`, duration }, ...extra };
}

/**
 * A channel.
 * @param {number} number Its number.
 * @param {object} [extra] Fields to set or replace.
 * @returns {object} The channel.
 */
function channel(number, extra = {}) {
  return {
    number, name: `CH${number}`, anchor: D0, adsEnabled: true, blocks: [],
    files: [{ path: `c${number}-1.mp4`, duration: 1320 }, { path: `c${number}-2.mp4`, duration: 1290 }],
    ...extra,
  };
}

/**
 * A box config.
 * @param {object} [parts] `{ channels, pool, commercials, stationId, trivia, programFit, ... }`.
 * @returns {object} The config.
 */
function config(parts = {}) {
  const { channels = [], pool = [], commercials = {}, ...rest } = parts;
  return {
    commercials: { enabled: true, pauseForBreaks: true, timing: 'interval', intervalMinutes: 10, podMin: 2, podMax: 2, ...commercials },
    interstitials: { pool, presets: [], flows: [] },
    stationId: { enabled: false },
    trivia: { enabled: false },
    channels,
    ...rest,
  };
}

/**
 * Makes a config current (S.config) and bumps the generation, as the command funnel does.
 * @param {object} m modules().
 * @param {object} cfg The config.
 * @returns {object} The same config.
 */
function use(m, cfg) {
  m.state.S.config = cfg;
  m.state.bumpConfigGeneration();
  return cfg;
}

/**
 * A small seeded random source (mulberry32).
 * @param {number} seed The seed.
 * @returns {Function} () => a number in [0, 1).
 */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TIMINGS = ['interval', 'everyNMinutes', 'breakpoints', 'pre', 'post', 'both'];

/**
 * A varied config, the same for the same seed: break timing, pod sizes, a first-break minimum, an
 * hourly ad cap, station IDs and trivia between programs, up-next idents, tag-forced rolls,
 * credits, and a night block with its own break settings. Two channels, one with blocks.
 * @param {number} seed The seed.
 * @returns {object} The config.
 */
function randomConfig(seed) {
  const r = rng(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const chance = (p) => r() < p;
  const lengths = [10, 15, 15, 20, 30, 30, 30, 45, 60];
  const pool = [];
  const n = 3 + Math.floor(r() * 8);
  for (let k = 0; k < n; k += 1) pool.push(ad(`ad${k}`, pick(lengths)));
  if (chance(0.6)) { pool.push(ad('in1', 5, 'adBreakIn')); pool.push(ad('out1', 5, 'adBreakOut')); }
  if (chance(0.4)) pool.push(ad('up1', 8, 'upNext'));
  if (chance(0.4)) pool.push(ad('id1', 6, 'channelId'));
  if (chance(0.3)) pool.push({ id: 'tv1', type: 'trivia', channelAffinity: 'any', weight: 1, text: 'Q?' });
  if (chance(0.3)) pool.push(ad('roll1', 20, 'commercial', { contentTags: ['kids'], contentTiming: pick(['pre', 'post', 'both']) }));
  pool.forEach((e) => { if (chance(0.2)) e.weight = 1 + Math.floor(r() * 4); });

  const timing = pick(TIMINGS);
  const podMin = 1 + Math.floor(r() * 3);
  const commercials = {
    timing, intervalMinutes: pick([4, 6, 8, 10, 15]), podMin, podMax: podMin + Math.floor(r() * 3),
    breakpoints: [25, 50, 75],
    ...(chance(0.3) ? { firstBreakMinutes: pick([2, 5, 8]) } : {}),
    ...(chance(0.3) ? { maxAdMinutesPerHour: pick([4, 8, 12]) } : {}),
  };
  const fileLens = [600, 1290, 1320, 1350, 1500, 2640, 5400];
  const files = (k) => Array.from({ length: 2 + Math.floor(r() * 4) }, (_, j) => ({
    path: `s${seed}-${k}-${j}.mp4`, duration: pick(fileLens),
    ...(chance(0.3) ? { tags: ['kids'] } : {}),
    ...(chance(0.2) ? { creditsStartS: pick(fileLens) - 60 } : {}),
  }));
  const night = {
    id: 'night', priority: 5, mode: 'loop', anchor: D0,
    trigger: { type: 'dayOfWeek', startHour: 22, endHour: 2, days: [] },
    files: files(9),
    ...(chance(0.5) ? { commercials: { podMin: 1, podMax: 1 } } : {}),
    ...(chance(0.3) ? { stationIdCadence: { enabled: 'on', timing: 'between' } } : {}),
  };
  const channels = [
    channel(2, { files: files(2), ...(chance(0.3) ? { stationIdCadence: { enabled: 'on', timing: 'between' } } : {}) }),
    channel(3, { files: files(3), blocks: [night], ...(chance(0.3) ? { creditsSpeedup: { enabled: 'on', rate: 2, applies: 'always' } } : {}) }),
  ];
  return config({
    channels, pool, commercials,
    stationId: { enabled: chance(0.5), intervalMinutes: 15, ...(chance(0.4) ? { timing: 'between' } : {}) },
    trivia: { enabled: chance(0.3), intervalMinutes: 20, ...(chance(0.4) ? { timing: 'between' } : {}) },
  });
}

module.exports = { MIN, HOUR, DAY, D0, load, modules, ad, channel, config, use, rng, randomConfig };
