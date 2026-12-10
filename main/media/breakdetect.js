// Act breaks: the fades to black where a broadcast once cut away to
// commercials. A show recorded or released without its ads still carries
// them — a second or two of black, usually with the sound gone — and a
// break placed there looks like the real thing instead of cutting a scene
// in half.
//
// One ffmpeg pass per file reads both signals at once: blackdetect on a
// tiny scaled copy of the picture, silencedetect on the sound. Each black
// stretch becomes a candidate mark with a strength: longer black is
// stronger, and silence at the same moment makes it much stronger. The
// schedule (renderer/js/core/interstitials.js) snaps its mid-show breaks to
// nearby marks; it never invents breaks of its own from them.
//
// A second, short pass over the end of the file finds where its end credits
// start (findCreditsStart): the centre of a credits frame sits on the video
// black floor, with text on it, and the credits are the run of such frames
// that carries on to the end. Only credits on black are found; credits over
// picture or a coloured backdrop give null, and the channel's own lead time
// applies.
//
// Two cheap reads find the rest of what a fitted slot needs (docs/design/20 C11, phase 2a): the
// file's chapters (parseChapters, from the header ffmpeg prints when it opens the file; named
// chapters like "Intro" or "End Credits" are exact) and where the program really ends (findContentEnd,
// from the credits pass's frames: the last frame that isn't black). A file already looked at gets only
// these two, never the long pass again.
//
// Same shape as cropdetect.js and loudness.js: one ffmpeg at a time at
// below-normal priority, results cached in <dir>/break-marks-cache.json
// keyed by path, size and mtime. A 22-minute episode takes 20-50 seconds, a
// film a few minutes; the credits pass adds a few seconds.

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { atomicWriteFile } = require('../util/atomic-write');

// v2: the end margin became a share of the file (credits); v1 results are redone.
const CACHE_VERSION = 2;
// Most cached files kept; the oldest are dropped past this.
const MAX_CACHE_ENTRIES = 50000;
// Longest one ffmpeg pass may run before it is killed.
const RUN_TIMEOUT_MS = 20 * 60 * 1000;
// Openings and end credits fade to black too; neither is an act break. A
// film's credits run for minutes with black between cards, so the end
// margin grows with the file: the last 8%, and never under a minute.
const EDGE_START_S = 30;
const EDGE_END_S = 60;
const EDGE_END_SHARE = 0.08;
// Fades closer together than this are one transition (fade out, a black
// title card, fade in).
const MERGE_S = 8;
// A blip of black with nothing else going for it is a cut, not a fade.
const MIN_STRENGTH = 0.05;
// A frame this dark on average (0-255) is black for findContentEnd; shorter trailing black than
// CONTENT_END_MIN_S isn't worth trimming.
const CONTENT_BLACK_Y = 24;
const CONTENT_END_MIN_S = 1;
// How long the header probe may take.
const PROBE_TIMEOUT_MS = 30 * 1000;

/**
 * Black stretches from blackdetect output.
 * @param {string} stderr ffmpeg's detector lines.
 * @returns {Array<object>} `{ start, end }` in seconds.
 */
function parseBlackLines(stderr) {
  const out = [];
  const re = /black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/g;
  let m;
  while ((m = re.exec(stderr))) out.push({ start: Number(m[1]), end: Number(m[2]) });
  return out.filter((r) => Number.isFinite(r.start) && r.end > r.start);
}

/**
 * Silent stretches from silencedetect output (start/end pairs).
 * @param {string} stderr ffmpeg's detector lines.
 * @returns {Array<object>} `{ start, end }` in seconds.
 */
function parseSilenceLines(stderr) {
  const out = [];
  let open = null;
  const re = /silence_(start|end):\s*([\d.]+)/g;
  let m;
  while ((m = re.exec(stderr))) {
    const t = Number(m[2]);
    if (m[1] === 'start') open = t;
    else if (open != null && t > open) { out.push({ start: open, end: t }); open = null; }
  }
  return out;
}

/**
 * Input duration from ffmpeg's `Duration:` line.
 * @param {string} stderr ffmpeg output containing the line.
 * @returns {?number} Seconds, or null when not found.
 */
function parseDuration(stderr) {
  const m = /Duration:\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(stderr);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

/**
 * Candidate act breaks from one pass's black and silent stretches:
 * [{ at, strength }] sorted by time, `at` in seconds into the file (once
 * the picture has gone black), `strength` 0-1.
 * @param {object} pass One detection pass.
 * @param {Array<object>} pass.black `{ start, end }` black stretches.
 * @param {Array<object>} pass.silence `{ start, end }` silent stretches.
 * @param {number} pass.duration File duration in seconds.
 * @returns {Array<object>} The marks; empty for a file too short to have any.
 */
function findBreakMarks({ black, silence, duration }) {
  if (!Number.isFinite(duration) || duration <= EDGE_START_S + EDGE_END_S) return [];
  const candidates = black.map((b) => {
    const length = b.end - b.start;
    const quiet = silence.some((s) => s.start <= b.end + 0.75 && s.end >= b.start - 0.75);
    const strength = Math.min(1, length / 1.5) * 0.6 + (quiet ? 0.4 : 0);
    return { at: Math.min(b.start + 1, b.start + length / 2), strength };
  }).filter((c) => c.at >= EDGE_START_S && c.at <= duration - Math.max(EDGE_END_S, duration * EDGE_END_SHARE) && c.strength >= MIN_STRENGTH);
  const merged = [];
  candidates.sort((a, b) => a.at - b.at).forEach((c) => {
    const last = merged[merged.length - 1];
    if (last && c.at - last.at < MERGE_S) {
      if (c.strength > last.strength) merged[merged.length - 1] = c;
      return;
    }
    merged.push(c);
  });
  return merged.map((c) => ({ at: Math.round(c.at * 10) / 10, strength: Math.round(c.strength * 100) / 100 }));
}

// Credits: how much of the end is read, what a credits frame is (in the
// centre 60% of the picture, so letterbox bars don't count: its darkest
// tenth on the black floor and an average under CREDITS_MAX_YAVG), and what
// a run of them must look like to be believed.
const CREDITS_TAIL_FILM_S = 900;
const CREDITS_TAIL_SHOW_S = 240;
const CREDITS_FILM_MIN_S = 3600;
const CREDITS_MAX_YLOW = 17;
const CREDITS_MAX_YAVG = 80;
const CREDITS_GAP_S = 15;
// A closing logo or a last card on picture can follow the credits.
const CREDITS_END_SLACK_S = 60;
const CREDITS_MIN_S = 20;
const CREDITS_MIN_DENSITY = 0.6;

/**
 * Chapters from the header ffmpeg prints when it opens a file:
 *   Chapter #0:1: start 120.000000, end 900.000000
 *     Metadata:
 *       title           : Act One
 * @param {string} stderr ffmpeg's header lines.
 * @returns {Array<object>} `{ start, end, title }` in seconds (title '' when it has none), by start.
 */
function parseChapters(stderr) {
  const out = [];
  let current = null;
  String(stderr || '').split(/\r?\n/).forEach((line) => {
    const head = /Chapter #\d+:\d+: start (-?[\d.]+), end (-?[\d.]+)/.exec(line);
    if (head) {
      current = { start: Math.max(0, Math.round(Number(head[1]) * 10) / 10), end: Math.round(Number(head[2]) * 10) / 10, title: '' };
      out.push(current);
      return;
    }
    const title = /^\s+title\s*:\s*(.*)$/.exec(line);
    if (title && current && !current.title) current.title = title[1].trim().slice(0, 120);
    // A stream line ends the chapter list.
    if (/^\s*Stream #/.test(line)) current = null;
  });
  return out.filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start).sort((a, b) => a.start - b.start);
}

/**
 * Where the program really ends: after the last frame of the credits pass that isn't black. Trailing
 * black shorter than CONTENT_END_MIN_S doesn't count.
 * @param {Array<object>} frames `{ t, yavg }` from the credits pass, in time order.
 * @param {number} duration The file's length, in seconds.
 * @returns {?number} The end in seconds, or null when the file doesn't end on black (or wasn't read).
 */
function findContentEnd(frames, duration) {
  if (!Array.isArray(frames) || !frames.length || !(duration > 0)) return null;
  let last = null;
  frames.forEach((f) => { if (f.yavg > CONTENT_BLACK_Y) last = f.t; });
  if (last == null) return null;
  const end = Math.min(duration, last + 0.5);
  return duration - end >= CONTENT_END_MIN_S ? Math.round(end * 10) / 10 : null;
}

/**
 * Reads a file's header (chapters) without decoding it: ffmpeg with only an input exits at once and
 * prints what it found.
 * @param {string} ffmpegPath Path of the ffmpeg binary.
 * @param {string} filePath The media file.
 * @returns {Promise<?string>} The header text, or null on failure.
 */
function runProbe(ffmpegPath, filePath) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffmpegPath, ['-hide_banner', '-nostdin', '-i', filePath], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      resolve(null);
      return;
    }
    let text = '';
    child.stderr.on('data', (chunk) => { if (text.length < 200000) text += chunk.toString('utf8'); });
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } }, PROBE_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    // ffmpeg exits with an error ("At least one output file must be specified"); the header is what matters.
    child.on('close', () => { clearTimeout(timer); resolve(text || null); });
  });
}

// Credits over picture (docs/design/20 C11, a weaker fallback when there is no series to compare):
// a credits roll moves the picture up steadily, frame after frame, with sharp text edges in it. Read
// from a tiny grey copy of the end of the file, two frames a second.
const ROLL_W = 96;
const ROLL_H = 54;
const ROLL_MAX_DY = 8;
const ROLL_MIN_S = 20;

/**
 * Where a credits roll starts, from tiny grey frames of the end of a file: the last long run of frames
 * whose picture moved up by the same few rows since the frame before.
 * @param {Array<Uint8Array>} frames Grey frames, ROLL_W x ROLL_H, two a second.
 * @param {object} info Where they came from.
 * @param {number} info.startS Where the read started, in seconds.
 * @param {number} [info.fps=2] Frames a second.
 * @param {number} [info.w=ROLL_W] Frame width.
 * @param {number} [info.h=ROLL_H] Frame height.
 * @returns {?{startS: number, endS: number, confidence: number}} The roll, or null.
 */
function findRollingCredits(frames, { startS, fps = 2, w = ROLL_W, h = ROLL_H }) {
  if (!Array.isArray(frames) || frames.length < 2) return null;
  const moves = [null];
  for (let i = 1; i < frames.length; i += 1) {
    const cur = frames[i];
    const prev = frames[i - 1];
    const sad = (dy) => {
      let sum = 0;
      let n = 0;
      for (let y = 0; y < h - dy; y += 1) {
        for (let x = 4; x < w - 4; x += 1) {
          sum += Math.abs(cur[y * w + x] - prev[(y + dy) * w + x]);
          n += 1;
        }
      }
      return n ? sum / n : 0;
    };
    const still = sad(0);
    let best = 0;
    let bestSad = still;
    for (let dy = 1; dy <= ROLL_MAX_DY; dy += 1) {
      const v = sad(dy);
      if (v < bestSad) { bestSad = v; best = dy; }
    }
    // Sharp edges: text on screen.
    let edges = 0;
    for (let p = 0; p < cur.length - 1; p += 1) if (Math.abs(cur[p] - cur[p + 1]) > 40) edges += 1;
    const rolling = best > 0 && still > 2 && bestSad < still * 0.6 && edges / cur.length > 0.01;
    moves.push(rolling ? best : null);
  }
  // Runs of rolling frames at a steady speed, allowing a frame or two that didn't read.
  const runs = [];
  let run = null;
  moves.forEach((dy, i) => {
    if (dy != null && run && i - run.last <= 3 && Math.abs(dy - run.dy) <= 1) { run.last = i; run.hits += 1; return; }
    if (dy != null) { if (run) runs.push(run); run = { first: i, last: i, dy, hits: 1 }; }
  });
  if (run) runs.push(run);
  const good = runs.filter((r) => (r.last - r.first) / fps >= ROLL_MIN_S && r.hits / (r.last - r.first + 1) >= 0.6);
  const roll = good[good.length - 1];
  if (!roll) return null;
  const round = (x) => Math.round(x * 10) / 10;
  // A roll that starts where the read did may have started earlier: less sure.
  const confidence = roll.first <= 2 ? 0.3 : 0.45;
  return { startS: round(startS + (roll.first - 1) / fps), endS: round(startS + roll.last / fps), confidence };
}

// Still credits over a scene: rows of sharp, bright strokes (lines of text) on frames that otherwise
// change little, card after card. Weaker still than a roll: a busy scene can look like text, so what this
// finds always waits in REVIEW.
const TEXT_EDGE = 40;
const TEXT_ROW_EDGES = 8;
const TEXT_CONFIDENCE = 0.35;

/**
 * How many rows of a tiny grey frame look like a line of text: many sharp steps across the row, with
 * bright pixels in it.
 * @param {Uint8Array} f A frame.
 * @param {number} w Its width.
 * @param {number} h Its height.
 * @returns {number} The rows.
 */
function textRows(f, w, h) {
  let rows = 0;
  for (let y = 0; y < h; y += 1) {
    let steps = 0;
    let bright = 0;
    for (let x = 0; x < w - 1; x += 1) {
      const p = f[y * w + x];
      if (Math.abs(p - f[y * w + x + 1]) > TEXT_EDGE) steps += 1;
      if (p > 180) bright += 1;
    }
    if (steps >= TEXT_ROW_EDGES && bright >= 2) rows += 1;
  }
  return rows;
}

/**
 * Where still text credits over a scene start, from the same tiny grey frames as findRollingCredits:
 * the last run of at least 20 s where most frames carry a few lines of text (not a whole frame of
 * detail), ending in the last minute read.
 * @param {Array<Uint8Array>} frames Grey frames, ROLL_W x ROLL_H, two a second.
 * @param {object} info Where they came from.
 * @param {number} info.startS Where the read started, in seconds.
 * @param {number} [info.fps=2] Frames a second.
 * @param {number} [info.w=ROLL_W] Frame width.
 * @param {number} [info.h=ROLL_H] Frame height.
 * @returns {?{startS: number, endS: number, confidence: number, kind: string}} The credits, or null.
 */
function findStillTextCredits(frames, { startS, fps = 2, w = ROLL_W, h = ROLL_H }) {
  if (!Array.isArray(frames) || frames.length < 2) return null;
  const isText = frames.map((f) => {
    const rows = textRows(f, w, h);
    return rows >= 2 && rows <= h * 0.4;
  });
  const runs = [];
  let run = null;
  isText.forEach((yes, i) => {
    if (yes && run && i - run.last <= 4) { run.last = i; run.hits += 1; return; }
    if (yes) { if (run) runs.push(run); run = { first: i, last: i, hits: 1 }; }
  });
  if (run) runs.push(run);
  const good = runs.filter((r) => (r.last - r.first) / fps >= ROLL_MIN_S && r.hits / (r.last - r.first + 1) >= 0.6
    && (frames.length - 1 - r.last) / fps <= 60);
  const found = good[good.length - 1];
  if (!found) return null;
  const round = (x) => Math.round(x * 10) / 10;
  return {
    startS: round(startS + found.first / fps), endS: round(startS + found.last / fps),
    confidence: found.first <= 2 ? 0.25 : TEXT_CONFIDENCE, kind: 'text',
  };
}

/**
 * Tiny grey frames of a file from `startS` on, two a second, for findRollingCredits.
 * @param {string} ffmpegPath Path of the ffmpeg binary.
 * @param {string} filePath The media file.
 * @param {number} startS Offset to start reading at, in seconds.
 * @returns {Promise<?Array<Uint8Array>>} The frames, or null on failure or timeout.
 */
function runRollPass(ffmpegPath, filePath, startS) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner', '-nostats', '-nostdin', '-ss', String(startS), '-i', filePath, '-an', '-sn', '-dn',
      '-vf', `fps=2,scale=${ROLL_W}:${ROLL_H},format=gray`, '-f', 'rawvideo', '-',
    ];
    let child;
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      resolve(null);
      return;
    }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
    const size = ROLL_W * ROLL_H;
    const frames = [];
    let pending = Buffer.alloc(0);
    child.stdout.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= size) {
        frames.push(new Uint8Array(pending.subarray(0, size)));
        pending = pending.subarray(size);
      }
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) { /* gone */ } }, RUN_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(timedOut || code !== 0 ? null : frames);
    });
  });
}

/**
 * Where the credits pass starts reading: the last 15 minutes of a film or 4 of a show, never more than half the file.
 * @param {number} duration File duration in seconds.
 * @returns {number} Start offset in seconds.
 */
function creditsTailStart(duration) {
  const tail = duration > CREDITS_FILM_MIN_S ? CREDITS_TAIL_FILM_S : CREDITS_TAIL_SHOW_S;
  return Math.max(0, duration - Math.min(tail, duration / 2));
}

/**
 * Where the end credits start, from per-frame stats over the end of a file
 * ([{ t, ylow, yavg }], t in seconds into the file):
 * { at, leadS, density } or null. Credits frames no more than
 * CREDITS_GAP_S apart make one run; the credits are the last run long and
 * dense enough to believe, ending within CREDITS_END_SLACK_S of the end. A
 * run that starts at the edge of what was read could be longer than the
 * read, so it isn't believed either.
 * @param {object} input Credits pass inputs.
 * @param {Array<object>} input.frames Per-frame stats.
 * @param {number} input.duration File duration in seconds.
 * @param {number} input.tailStart Where the pass started reading, in seconds.
 * @returns {?object} The credits start, or null.
 */
function findCreditsStart({ frames, duration, tailStart }) {
  if (!Array.isArray(frames) || !frames.length || !(duration > 0)) return null;
  const isCredits = (f) => f.ylow <= CREDITS_MAX_YLOW && f.yavg < CREDITS_MAX_YAVG;
  const runs = [];
  let run = null;
  frames.forEach((f) => {
    if (run && f.t - run.end > CREDITS_GAP_S) { runs.push(run); run = null; }
    if (run) run.seen += 1;
    if (!isCredits(f)) return;
    if (!run) run = { start: f.t, end: f.t, hits: 0, seen: 1 };
    run.end = f.t;
    run.hits += 1;
    // Frames after the run's last credits frame aren't part of it yet.
    run.seenAtEnd = run.seen;
  });
  if (run) runs.push(run);
  const believable = runs.filter((r) => r.end - r.start >= CREDITS_MIN_S && r.hits / r.seenAtEnd >= CREDITS_MIN_DENSITY);
  const credits = believable[believable.length - 1];
  if (!credits || duration - credits.end > CREDITS_END_SLACK_S || credits.start <= tailStart + 5) return null;
  const density = credits.hits / credits.seenAtEnd;
  return { at: Math.round(credits.start * 10) / 10, leadS: Math.round(duration - credits.start), density: Math.round(density * 100) / 100 };
}

/**
 * Per-frame luma stats, two a second, over the file from `startS` on.
 * @param {string} ffmpegPath Path of the ffmpeg binary.
 * @param {string} filePath The media file.
 * @param {number} startS Offset to start reading at, in seconds.
 * @returns {Promise<?Array<object>>} `{ t, ylow, yavg }` frames, or null on failure or timeout.
 */
function runCreditsPass(ffmpegPath, filePath, startS) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner', '-nostats', '-nostdin', '-ss', String(startS), '-i', filePath, '-an', '-sn', '-dn',
      '-vf', 'fps=2,crop=iw*0.6:ih*0.6,scale=160:-2,signalstats,metadata=print:file=-',
      '-f', 'null', '-',
    ];
    let child;
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      resolve(null);
      return;
    }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
    const frames = [];
    let current = null;
    let tail = '';
    child.stdout.on('data', (chunk) => {
      const lines = (tail + chunk.toString('utf8')).split(/\r?\n/);
      tail = lines.pop();
      lines.forEach((line) => {
        const pts = /pts_time:([\d.]+)/.exec(line);
        if (pts) {
          current = { t: startS + Number(pts[1]), ylow: 255, yavg: 255 };
          frames.push(current);
          return;
        }
        const stat = /lavfi\.signalstats\.(YLOW|YAVG)=([\d.]+)/.exec(line);
        if (stat && current) current[stat[1] === 'YLOW' ? 'ylow' : 'yavg'] = Number(stat[2]);
      });
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) { /* gone */ } }, RUN_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(timedOut || code !== 0 ? null : frames);
    });
  });
}

/**
 * Runs the blackdetect and silencedetect pass over a whole file.
 * @param {string} ffmpegPath Path of the ffmpeg binary.
 * @param {string} filePath The media file.
 * @returns {Promise<?object>} `{ duration, black, silence }`, or null on failure or timeout.
 */
function runDetect(ffmpegPath, filePath) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner', '-nostats', '-nostdin', '-hwaccel', 'auto', '-i', filePath, '-sn', '-dn',
      '-vf', 'scale=128:-2,blackdetect=d=0.1:pic_th=0.95:pix_th=0.12',
      '-af', 'silencedetect=n=-50dB:d=0.25',
      '-f', 'null', '-',
    ];
    let child;
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      resolve(null);
      return;
    }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
    // Only the detector lines matter; keep them and the duration, drop the rest.
    let duration = null;
    let kept = '';
    let tail = '';
    child.stderr.on('data', (chunk) => {
      const text = tail + chunk.toString('utf8');
      const lines = text.split(/\r?\n/);
      tail = lines.pop();
      lines.forEach((line) => {
        if (duration == null && line.includes('Duration:')) duration = parseDuration(line);
        if (line.includes('black_start') || line.includes('silence_')) kept += `${line}\n`;
      });
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) { /* gone */ } }, RUN_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      kept += tail;
      if (timedOut || code !== 0 || duration == null) { resolve(null); return; }
      resolve({ duration, black: parseBlackLines(kept), silence: parseSilenceLines(kept) });
    });
  });
}

/**
 * detect(filePath) -> { marks: [{ at, strength }], duration, credits: { at, leadS, density } | null,
 *   contentEnd: number | null, chapters: [{ start, end, title }], textCredits?: { startS, endS, confidence } | null } | null
 * Cached; one ffmpeg at a time. null when ffmpeg is missing or the file
 * can't be read. A file cached before credits, its content end or its
 * chapters were looked for only gets the short passes it's missing.
 * Creates the cached, one-at-a-time break detection service.
 * @param {object} opts Options.
 * @param {?string} opts.dir Folder for the cache file; null disables the cache.
 * @param {Function} [opts.getFfmpegPath] Returns the ffmpeg path, or null when missing.
 * @param {Function} [opts.run=runDetect] The black/silence pass (injected for tests).
 * @param {Function} [opts.runCredits=runCreditsPass] The credits pass (injected for tests).
 * @param {Function} [opts.probe=runProbe] The header read for chapters (injected for tests).
 * @param {Function} [opts.runRoll=runRollPass] The credits-roll read (injected for tests).
 * @param {object} [opts.fsImpl=fs] File system module.
 * @param {Function} [opts.now] Clock in ms, for cache entry ages.
 * @returns {object} `{ available(), detect(filePath) }`.
 */
function createBreakDetectService({ dir, getFfmpegPath = () => null, run = runDetect, runCredits = runCreditsPass, probe = runProbe, runRoll = runRollPass, fsImpl = fs, now = () => Date.now() }) {
  const cachePath = dir ? path.join(dir, 'break-marks-cache.json') : null;
  let cache = { version: CACHE_VERSION, entries: {} };
  if (cachePath) {
    try {
      const loaded = JSON.parse(fsImpl.readFileSync(cachePath, 'utf8'));
      if (loaded && loaded.version === CACHE_VERSION && loaded.entries) cache = loaded;
    } catch (e) { /* no cache yet */ }
  }
  let saveTimer = null;
  const saveSoon = () => {
    if (!cachePath) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const keys = Object.keys(cache.entries);
      if (keys.length > MAX_CACHE_ENTRIES) {
        keys.sort((a, b) => (cache.entries[a].at || 0) - (cache.entries[b].at || 0))
          .slice(0, keys.length - MAX_CACHE_ENTRIES)
          .forEach((k) => { delete cache.entries[k]; });
      }
      atomicWriteFile(cachePath, JSON.stringify(cache), { encoding: 'utf8', mkdir: true }).catch(() => {});
    }, 2000);
  };

  let chain = Promise.resolve();
  async function detectNow(filePath, { textCredits = false } = {}) {
    let st;
    try { st = await fsImpl.promises.stat(filePath); } catch (e) { return null; }
    if (!st.isFile()) return null;
    const hit = cache.entries[filePath];
    const fresh = hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs;
    const complete = (r) => r.credits !== undefined && r.contentEnd !== undefined && r.chapters !== undefined
      && (!textCredits || r.textCredits !== undefined);
    if (fresh && complete(hit.result)) return hit.result;
    const ffmpegPath = getFfmpegPath();
    if (!ffmpegPath) return null;
    let result = fresh ? { ...hit.result } : null;
    if (!result) {
      const pass = await run(ffmpegPath, filePath);
      if (!pass) return null;
      result = { marks: findBreakMarks(pass), duration: Math.round(pass.duration * 10) / 10 };
    }
    if (result.credits === undefined || result.contentEnd === undefined) {
      const tailStart = creditsTailStart(result.duration);
      const frames = await runCredits(ffmpegPath, filePath, tailStart);
      result.credits = frames ? findCreditsStart({ frames, duration: result.duration, tailStart }) : null;
      result.contentEnd = frames ? findContentEnd(frames, result.duration) : null;
    }
    if (result.chapters === undefined) {
      const header = await probe(ffmpegPath, filePath);
      result.chapters = header ? parseChapters(header) : [];
    }
    // Credits over picture, only when asked for (PROGRAMMING › "Look for credits over picture").
    if (textCredits && result.textCredits === undefined) {
      const tailStart = creditsTailStart(result.duration);
      const frames = await runRoll(ffmpegPath, filePath, tailStart);
      // A roll first; still cards over a scene only when there is none.
      result.textCredits = frames ? (findRollingCredits(frames, { startS: tailStart }) || findStillTextCredits(frames, { startS: tailStart })) : null;
    }
    cache.entries[filePath] = { size: st.size, mtimeMs: st.mtimeMs, result, at: now() };
    saveSoon();
    return result;
  }

  return {
    available: () => !!getFfmpegPath(),
    detect(filePath, opts = {}) {
      const next = chain.then(() => detectNow(filePath, opts).catch(() => null));
      chain = next.catch(() => null);
      return next;
    },
  };
}

module.exports = {
  createBreakDetectService, findBreakMarks, findCreditsStart, findContentEnd, findRollingCredits, findStillTextCredits, parseChapters, creditsTailStart, parseBlackLines, parseSilenceLines, parseDuration,
  runDetect, runProbe,
};
