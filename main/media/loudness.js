// Per-file loudness for the volume leveler (renderer/js/playback/leveler.js).
// ffmpeg's EBU R128 meter runs over each whole file's audio (video is not
// decoded, so an episode takes a second or two). That gives the file's
// integrated loudness and a short-term loudness curve, one point every
// CURVE_STEP_S seconds, which the leveler's SMOOTH mode uses to ride the
// level inside a file. A file that can't be read whole in time falls back to
// three short samples (start, middle, end) and gets no curve. Results are
// cached in <userData>/rerun.db (main/util/db.js), keyed by path and checked
// against the file's size and mtime.
//
// Why not a compressor in Web Audio: media is served from app://media, a
// different origin from the app://bundle page, so a MediaElementSource on the
// player hears only silence. Opening that route to cross-origin reads would
// let the page read any file on disk, which is a line this app doesn't cross
// (see the tier-2 notes on canvas snapshots), and plugin streams on loopback
// http would go silent. Measuring in main and setting the element's volume
// needs no such access.
//
// One ffmpeg at a time, below-normal priority: a file asked for by the player
// jumps the queue, the background sweep of the lineup waits behind it.

const { spawn } = require('child_process');
const fs = require('fs');
const { cacheTable } = require('../util/db');
const os = require('os');
const path = require('path');

// Version of the pre-SQLite loudness-cache.json that is still imported.
const CACHE_VERSION = 1;
// Version of a measurement row: 1 = three samples, no curve; 2 = whole file with a curve.
// An older row still answers at once but is measured again in the background.
const MEASURE_VERSION = 2;
const MAX_CACHE_ENTRIES = 50000;
const SAMPLE_SECONDS = 30;
const SAMPLE_TIMEOUT_MS = 60000;
// A whole-file read gets this long plus a second per 4 minutes of running
// time (a slow network share); past that it falls back to samples.
const WHOLE_TIMEOUT_MS = 90000;
const SWEEP_GAP_MS = 1500;
// ebur128's floor for silence; a sample this quiet says nothing about the file.
const SILENT_LUFS = -69;
// Seconds between points of the loudness curve.
const CURVE_STEP_S = 2;
// Longest curve kept (a 12-hour file at CURVE_STEP_S).
const MAX_CURVE_POINTS = 21600;

/**
 * "    I:         -23.4 LUFS" in ebur128's closing summary.
 * @param {string} stderr ffmpeg's stderr from an `ebur128` run.
 * @returns {?number} The integrated loudness in LUFS, or null when absent.
 */
function parseIntegratedLoudness(stderr) {
  const summary = String(stderr || '').split(/Summary:/).pop();
  const match = /I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/.exec(summary);
  return match ? Number(match[1]) : null;
}

/**
 * Energy-domain mean of several integrated measurements, ignoring silent ones.
 * @param {Array<?number>} values Integrated loudness readings in LUFS.
 * @returns {?number} The combined loudness rounded to 0.1 LUFS, or null when none is usable.
 */
function combineLoudness(values) {
  const usable = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v > SILENT_LUFS);
  if (!usable.length) return null;
  const meanPower = usable.reduce((sum, v) => sum + 10 ** (v / 10), 0) / usable.length;
  return Math.round(10 * Math.log10(meanPower) * 10) / 10;
}

/**
 * Sample start times (seconds) for a file of `duration` seconds.
 * @param {number} duration The file's length in seconds.
 * @returns {number[]} Start times; a short or unknown-length file gets just `[0]`.
 */
function sampleStarts(duration) {
  if (!(duration > SAMPLE_SECONDS * 4)) return [0];
  return [0.1, 0.45, 0.8].map((f) => Math.floor(duration * f));
}

/**
 * Builds a short-term loudness curve from ebur128's per-frame log lines, fed a chunk at a time.
 * Each point is the short-term (3 s) loudness at the end of its CURVE_STEP_S
 * window, rounded to whole LUFS and floored at -70 (silence).
 * @param {number} [step=CURVE_STEP_S] Seconds per point.
 * @returns {{ push: function(string): void, finish: function(): number[] }} Feed stderr text, then read the curve.
 */
function createCurveReader(step = CURVE_STEP_S) {
  const curve = [];
  let partial = '';
  const line = (text) => {
    const m = /\bt:\s*([\d.]+)\s.*?\bS:\s*(-?[\d.]+)/.exec(text);
    if (!m) return;
    const t = Number(m[1]);
    const shortTerm = Number(m[2]);
    if (!Number.isFinite(t) || !Number.isFinite(shortTerm)) return;
    const i = Math.floor(t / step);
    if (i < 0 || i >= MAX_CURVE_POINTS) return;
    while (curve.length <= i) curve.push(curve.length ? curve[curve.length - 1] : -70);
    curve[i] = Math.max(-70, Math.min(0, Math.round(shortTerm)));
  };
  return {
    push(chunk) {
      const lines = (partial + chunk).split(/\r?\n/);
      partial = lines.pop();
      lines.forEach(line);
    },
    finish() {
      if (partial) line(partial);
      partial = '';
      return curve;
    },
  };
}

/**
 * Runs ffmpeg's ebur128 meter over a stretch of a file (or all of it) at below-normal priority.
 * @param {string} ffmpegPath The ffmpeg binary.
 * @param {string} filePath The media file.
 * @param {object} opts What to read.
 * @param {number} [opts.start=0] Where to start, in seconds.
 * @param {?number} [opts.seconds=null] How long to read, or null for the rest of the file.
 * @param {boolean} [opts.curve=false] Whether to log every frame and build a curve.
 * @param {number} [opts.timeoutMs=SAMPLE_TIMEOUT_MS] When to give up.
 * @returns {Promise<{lufs: ?number, curve: ?number[], timedOut: boolean}>} The reading.
 */
function runMeter(ffmpegPath, filePath, { start = 0, seconds = null, curve = false, timeoutMs = SAMPLE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const args = ['-hide_banner', '-nostats', '-nostdin'];
    if (start > 0) args.push('-ss', String(start));
    if (seconds > 0) args.push('-t', String(seconds));
    args.push('-i', filePath, '-map', '0:a:0?', '-vn', '-sn', '-dn',
      '-af', `ebur128=framelog=${curve ? 'info' : 'quiet'}`, '-f', 'null', '-');
    let child;
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      resolve({ lufs: null, curve: null, timedOut: false });
      return;
    }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
    const reader = curve ? createCurveReader() : null;
    // Only the tail is kept: the summary is at the end, and a whole-file
    // frame log runs to megabytes.
    let tail = '';
    let timedOut = false;
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (reader) reader.push(text);
      tail += text;
      if (tail.length > 64000) tail = tail.slice(-16000);
    });
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) { /* gone */ } }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve({ lufs: null, curve: null, timedOut }); });
    child.on('close', () => {
      clearTimeout(timer);
      if (timedOut) { resolve({ lufs: null, curve: null, timedOut }); return; }
      resolve({ lufs: parseIntegratedLoudness(tail), curve: reader ? reader.finish() : null, timedOut });
    });
  });
}

/**
 * Measures a file's loudness: the whole file with a curve, or three samples when that takes too long.
 * @param {string} ffmpegPath The ffmpeg binary.
 * @param {string} filePath The media file.
 * @param {number} duration The file's length in seconds (0 when unknown).
 * @returns {Promise<{lufs: ?number, curve: ?number[]}>} The integrated loudness (null when the file has no measurable audio) and its curve.
 */
async function measureLoudness(ffmpegPath, filePath, duration) {
  const timeoutMs = WHOLE_TIMEOUT_MS + Math.max(0, Number(duration) || 0) * 250;
  const whole = await runMeter(ffmpegPath, filePath, { curve: true, timeoutMs });
  if (!whole.timedOut) {
    const lufs = whole.lufs != null && whole.lufs > SILENT_LUFS ? whole.lufs : null;
    return { lufs, curve: lufs == null ? null : whole.curve };
  }
  const starts = sampleStarts(duration);
  const values = [];
  for (const start of starts) {
    values.push((await runMeter(ffmpegPath, filePath, { start, seconds: starts.length === 1 ? SAMPLE_SECONDS * 3 : SAMPLE_SECONDS })).lufs);
  }
  return { lufs: combineLoudness(values), curve: null };
}

// ---------- Service ----------

/**
 * Creates the loudness service: a cached, one-at-a-time measuring queue where player requests jump ahead of the background sweep.
 * @param {object} opts Service options.
 * @param {string} opts.userDataDir The userData folder holding `rerun.db`.
 * @param {Function} opts.getFfmpegPath Returns the active ffmpeg path, or null when ffmpeg is unavailable.
 * @param {Function} [opts.measure=measureLoudness] `(ffmpegPath, filePath, duration)` resolving `{ lufs, curve }` (tests pass a stand-in).
 * @returns {object} `{ get, profile, peek, prefetch, cancelBackground, status }`.
 */
function createLoudnessService({ userDataDir, getFfmpegPath, measure = measureLoudness }) {
  // One row per file in rerun.db (main/util/db.js), so a new measurement is
  // one write instead of a rewrite of every other file's entry.
  const cache = cacheTable(userDataDir, 'loudness', {
    maxEntries: MAX_CACHE_ENTRIES,
    // The pre-SQLite cache: { version, entries: { [path]: { size, mtimeMs, lufs, at } } }.
    importFrom: {
      file: path.join(userDataDir, 'loudness-cache.json'),
      toEntries: (loaded) => (loaded && loaded.version === CACHE_VERSION && loaded.entries && typeof loaded.entries === 'object'
        ? Object.entries(loaded.entries).filter(([, e]) => e && typeof e === 'object').map(([key, e]) => [key, e, e.at || 0])
        : null),
    },
  });

  // Local files only: a mediasource: ref is fetched on demand from a plugin
  // and isn't something ffmpeg can open by path.
  async function statLocal(filePath) {
    if (typeof filePath !== 'string' || !filePath || filePath.startsWith('mediasource:')) return null;
    try {
      const st = await fs.promises.stat(filePath);
      return st.isFile() ? st : null;
    } catch (e) {
      return null;
    }
  }

  // The stored row for an unchanged file, current or older (see `current`).
  function cached(filePath, st) {
    let row = null;
    try { row = cache.get(filePath); } catch (e) { /* unreadable: measure again */ }
    const entry = row && row.value;
    return entry && entry.size === st.size && entry.mtimeMs === st.mtimeMs ? entry : null;
  }
  // Whether a row is from today's whole-file measurement.
  const current = (entry) => !!entry && (entry.v || 1) >= MEASURE_VERSION;
  const asProfile = (entry) => (entry ? { lufs: entry.lufs, step: entry.curve ? (entry.step || CURVE_STEP_S) : null, curve: entry.curve || null } : null);

  const queue = [];
  const inFlight = new Map();
  let running = false;

  async function pump() {
    if (running) return;
    running = true;
    try {
    while (queue.length) {
      const job = queue.shift();
      let entry = null;
      try {
      const ffmpegPath = getFfmpegPath();
      if (ffmpegPath) {
        const st = await statLocal(job.filePath);
        const hit = st && cached(job.filePath, st);
        if (current(hit)) entry = hit;
        else if (st) {
          const result = await measure(ffmpegPath, job.filePath, job.duration);
          // A file with no measurable audio is recorded too, so it isn't retried every sweep.
          const at = Date.now();
          entry = { v: MEASURE_VERSION, size: st.size, mtimeMs: st.mtimeMs, lufs: result.lufs, at };
          if (Array.isArray(result.curve) && result.curve.length) { entry.step = CURVE_STEP_S; entry.curve = result.curve; }
          try { cache.set(job.filePath, entry, at); } catch (e) { /* re-measured next time */ }
        }
      }
      } catch (e) {
        // A failed measurement is "unknown", never a stuck queue: the waiters
        // below still resolve and the next job still runs.
        entry = null;
      } finally {
        inFlight.delete(job.filePath);
        job.resolvers.forEach((resolve) => resolve(entry));
      }
      if (job.background && queue.length) await new Promise((r) => setTimeout(r, SWEEP_GAP_MS));
    }
    } finally {
      running = false;
    }
  }

  // Resolves the job's row (or null).
  function enqueue(filePath, duration, { background = false } = {}) {
    const existing = inFlight.get(filePath);
    if (existing) {
      // The player wants one the sweep had queued: move it to the front.
      if (!background && existing.background) {
        existing.background = false;
        const i = queue.indexOf(existing);
        if (i > 0) { queue.splice(i, 1); queue.unshift(existing); }
      }
      return new Promise((resolve) => existing.resolvers.push(resolve));
    }
    const job = { filePath, duration: Number(duration) || 0, background, resolvers: [] };
    const promise = new Promise((resolve) => job.resolvers.push(resolve));
    inFlight.set(filePath, job);
    if (background) queue.push(job);
    else queue.unshift(job);
    pump();
    return promise;
  }

  // The file's row: cached, or measured now ahead of background work. An
  // older three-sample row answers at once and is re-measured behind the sweep.
  async function entryFor(filePath, duration) {
    const st = await statLocal(filePath);
    if (!st) return null;
    const hit = cached(filePath, st);
    if (current(hit)) return hit;
    if (!getFfmpegPath()) return hit;
    if (hit) { enqueue(filePath, duration, { background: true }); return hit; }
    return enqueue(filePath, duration);
  }

  return {
    // The file's loudness in LUFS. null when unknown or unmeasurable.
    async get(filePath, duration) {
      const entry = await entryFor(filePath, duration);
      return entry ? entry.lufs : null;
    },
    // `{ lufs, step, curve }` for the file (curve null when it has none), or null when unknown.
    async profile(filePath, duration) {
      return asProfile(await entryFor(filePath, duration));
    },
    // Cached loudness only, never measuring: `{ [path]: lufs }` for the paths
    // that have a row (stat is skipped, so a changed file's old value can show).
    async peek(paths) {
      const out = {};
      if (!Array.isArray(paths)) return out;
      for (const p of paths.slice(0, MAX_CACHE_ENTRIES)) {
        if (typeof p !== 'string' || !p) continue;
        let row = null;
        try { row = cache.get(p); } catch (e) { /* skip */ }
        if (row && row.value && typeof row.value.lufs === 'number') out[p] = row.value.lufs;
      }
      return out;
    },
    // Queue files for measuring in the background, in the order given; ones already measured whole are skipped.
    async prefetch(items) {
      if (!getFfmpegPath() || !Array.isArray(items)) return 0;
      let queued = 0;
      for (const item of items.slice(0, MAX_CACHE_ENTRIES)) {
        if (!item || typeof item.path !== 'string') continue;
        const st = await statLocal(item.path);
        if (!st || current(cached(item.path, st)) || inFlight.has(item.path)) continue;
        enqueue(item.path, item.duration, { background: true });
        queued += 1;
      }
      return queued;
    },
    // Drops the background sweep (the leveler was switched off).
    cancelBackground() {
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        const job = queue[i];
        if (!job.background) continue;
        queue.splice(i, 1);
        inFlight.delete(job.filePath);
        job.resolvers.forEach((resolve) => resolve(null));
      }
    },
    status() {
      return { available: !!getFfmpegPath(), queued: queue.length, measured: cache.count() };
    },
  };
}

/**
 * Registers the `loudness:*` IPC handlers on top of a loudness service.
 * @param {object} ipcMain Electron's `ipcMain`.
 * @param {object} service The service from `createLoudnessService`.
 */
function registerLoudnessIpc(ipcMain, service) {
  ipcMain.handle('loudness:get', async (event, filePath, duration) => service.get(filePath, duration));
  ipcMain.handle('loudness:profile', async (event, filePath, duration) => service.profile(filePath, duration));
  ipcMain.handle('loudness:peek', async (event, paths) => service.peek(paths));
  ipcMain.handle('loudness:prefetch', async (event, items) => service.prefetch(items));
  ipcMain.handle('loudness:cancelBackground', async () => { service.cancelBackground(); return true; });
  ipcMain.handle('loudness:status', async () => service.status());
}

module.exports = {
  CURVE_STEP_S,
  combineLoudness,
  createCurveReader,
  createLoudnessService,
  measureLoudness,
  parseIntegratedLoudness,
  registerLoudnessIpc,
  sampleStarts,
};
