// Matching across a series (docs/design/20 C11, phase 2a): the episodes of one series share their title
// sequence and their end-credits music, so comparing a short audio fingerprint of each episode with its
// neighbours finds those shared stretches wherever they are. This is how media servers find intros, and
// it works for credits over picture, which the black-frame pass in breakdetect.js can't see.
//
// - Fingerprint: ffmpeg decodes a low-rate mono copy of the sound (no video is decoded); for every
//   0.1 s, the energy in 16 bands (250-2400 Hz) over a 0.2 s window is turned into 15 bits, each the
//   sign of how the difference between two neighbouring bands changed since the last frame (the
//   Haitsma-Kalker scheme). Near-silent frames are masked: silence matches everything.
// - Matching: frames whose codes are equal vote for an offset between two episodes; the best offsets
//   are checked frame by frame, and a stretch where the codes stay close (few differing bits, averaged
//   over 2 s) is a shared stretch.
// - What a shared stretch means: near the start of both episodes, the title sequence; near the end of
//   both, the credits music (and a separate short one at the very end, the trailing cards); in the
//   first two minutes of one episode but elsewhere in another, a recap of that episode.
//
// The trailing cards (production logos) are also found by picture: tiny grey frames of each file's
// last 40 seconds are compared across episodes (matchTailPictures), and a run of shared, non-blank
// frames that ends where the picture does is the cards. A picture match beats the sound's guess.
//
// Fingerprints are cached in rerun.db (`cacheTable` 'fingerprint'), keyed by path, size and modified
// time, so a re-run never decodes a file again. One decode at a time, at below-normal priority, like
// breakdetect.js; the matching itself is plain JavaScript that yields between pairs.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RATE = 5000;
const HOP = 500; // 0.1 s
const WIN = 1000; // 0.2 s
const FFT_N = 1024;
const BANDS = 16;
const BAND_LO_HZ = 250;
const BAND_HI_HZ = 2400;
const MASK = 0x8000; // a masked (near-silent) frame
const CODE_BITS = 0x7fff;
// A frame quieter than this (mean square of 16-bit samples) is masked.
const SILENT_POWER = 2000;
// Fingerprints are cached at this version; a change to the scheme bumps it.
const PRINT_VERSION = 1;
// Longest decode before it is killed.
const RUN_TIMEOUT_MS = 10 * 60 * 1000;

// The picture pass: the last TAIL_S seconds, TAIL_FPS frames a second, TAIL_PX x TAIL_PX grey.
const TAIL_S = 40;
const TAIL_FPS = 2;
const TAIL_PX = 16;
// Frames this close (mean difference, 0-255) are the same picture; flatter than TAIL_FLAT is blank.
const TAIL_SAME = 10;
const TAIL_FLAT = 6;

// Matching.
const STEP_S = HOP / RATE;
const SMOOTH = 20; // frames averaged (2 s)
const MATCH_MEAN_BITS = 5; // of 15: random sound differs in about 7.5
const MIN_RUN_S = 3;
const MAX_PEAKS = 24;
const MIN_VOTES = 12;
const MAX_CODE_LIST = 300; // codes this common say nothing
const JOIN_GAP = 40; // frames (4 s)

let fftTables = null;

/**
 * The FFT's bit-reversal and twiddle tables, made once.
 * @returns {object} `{ rev, cos, sin, window, bandBins }`.
 */
function tables() {
  if (fftTables) return fftTables;
  const bits = Math.log2(FFT_N);
  const rev = new Uint16Array(FFT_N);
  for (let i = 0; i < FFT_N; i += 1) {
    let r = 0;
    for (let b = 0; b < bits; b += 1) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(FFT_N / 2);
  const sin = new Float64Array(FFT_N / 2);
  for (let i = 0; i < FFT_N / 2; i += 1) {
    cos[i] = Math.cos((2 * Math.PI * i) / FFT_N);
    sin[i] = -Math.sin((2 * Math.PI * i) / FFT_N);
  }
  const window = new Float64Array(WIN);
  for (let i = 0; i < WIN; i += 1) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1));
  // Log-spaced band edges, as FFT bins.
  const bandBins = [];
  for (let b = 0; b <= BANDS; b += 1) {
    const hz = BAND_LO_HZ * (BAND_HI_HZ / BAND_LO_HZ) ** (b / BANDS);
    bandBins.push(Math.round((hz / RATE) * FFT_N));
  }
  fftTables = { rev, cos, sin, window, bandBins };
  return fftTables;
}

/**
 * In-place radix-2 FFT.
 * @param {Float64Array} re Real parts.
 * @param {Float64Array} im Imaginary parts.
 */
function fft(re, im) {
  const { rev, cos, sin } = tables();
  for (let i = 0; i < FFT_N; i += 1) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= FFT_N; size <<= 1) {
    const half = size >> 1;
    const step = FFT_N / size;
    for (let start = 0; start < FFT_N; start += size) {
      for (let k = 0; k < half; k += 1) {
        const wr = cos[k * step];
        const wi = sin[k * step];
        const a = start + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

/**
 * Builds a fingerprint from samples pushed in chunks, so a long decode is handled as it arrives.
 * @returns {{push: Function, finish: Function}} `push(Int16Array)` adds samples (5000 a second, mono);
 *   `finish()` returns the fingerprint.
 */
function createFingerprinter() {
  const { window, bandBins } = tables();
  let buf = new Int16Array(0);
  let consumed = 0; // samples dropped from the front of buf
  let next = 0; // the next frame's first sample, absolute
  const codes = [];
  let prev = null;
  const re = new Float64Array(FFT_N);
  const im = new Float64Array(FFT_N);
  const frame = (start) => {
    let power = 0;
    re.fill(0); im.fill(0);
    for (let i = 0; i < WIN; i += 1) {
      const s = buf[start + i];
      power += s * s;
      re[i] = s * window[i];
    }
    fft(re, im);
    const energy = new Float64Array(BANDS);
    for (let b = 0; b < BANDS; b += 1) {
      let e = 0;
      for (let k = bandBins[b]; k < Math.max(bandBins[b] + 1, bandBins[b + 1]); k += 1) e += re[k] * re[k] + im[k] * im[k];
      energy[b] = e;
    }
    let code = 0;
    if (prev) {
      for (let b = 0; b < BANDS - 1; b += 1) {
        if ((energy[b] - energy[b + 1]) - (prev[b] - prev[b + 1]) > 0) code |= 1 << b;
      }
    }
    if (power / WIN < SILENT_POWER || !prev) code |= MASK;
    prev = energy;
    codes.push(code);
  };
  return {
    push(samples) {
      const merged = new Int16Array(buf.length + samples.length);
      merged.set(buf, 0);
      merged.set(samples, buf.length);
      buf = merged;
      while (next + WIN - consumed <= buf.length) {
        frame(next - consumed);
        next += HOP;
      }
      const drop = next - consumed;
      if (drop > 0) {
        buf = buf.slice(drop);
        consumed += drop;
      }
    },
    finish() {
      return { version: PRINT_VERSION, stepS: STEP_S, codes: Uint16Array.from(codes) };
    },
  };
}

/**
 * A fingerprint of a whole buffer of samples (5000 a second, mono, 16-bit).
 * @param {Int16Array} samples The sound.
 * @returns {{version: number, stepS: number, codes: Uint16Array}} One code per 0.1 s.
 */
function fingerprintSamples(samples) {
  const fp = createFingerprinter();
  fp.push(samples);
  return fp.finish();
}

const POP = (() => {
  const t = new Uint8Array(1 << 15);
  for (let i = 1; i < t.length; i += 1) t[i] = (i & 1) + t[i >> 1];
  return t;
})();

/**
 * Shared stretches between two fingerprints.
 * @param {Uint16Array} a The first episode's codes.
 * @param {Uint16Array} b The second episode's codes.
 * @param {object} [opts] Options.
 * @param {number} [opts.minRunS=MIN_RUN_S] Shortest stretch kept, in seconds.
 * @returns {Array<object>} `{ aStart, aEnd, bStart, bEnd }` in seconds, by `aStart`.
 */
function matchPair(a, b, { minRunS = MIN_RUN_S } = {}) {
  if (!a || !b || !a.length || !b.length) return [];
  // Where each code sits in b.
  const where = new Map();
  for (let j = 0; j < b.length; j += 1) {
    if (b[j] & MASK) continue;
    let list = where.get(b[j]);
    if (!list) { list = []; where.set(b[j], list); }
    if (list.length <= MAX_CODE_LIST) list.push(j);
  }
  const base = a.length;
  const votes = new Int32Array(a.length + b.length + 1);
  // A code votes with its exact twins and the ones a single bit away: a re-encode flips a bit here and
  // there, and a short stretch (a title-card sting) has too few exact twins to stand out otherwise.
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] & MASK) continue;
    for (let bit = -1; bit < 15; bit += 1) {
      const list = where.get(bit < 0 ? a[i] : a[i] ^ (1 << bit));
      if (!list || list.length > MAX_CODE_LIST) continue;
      for (let k = 0; k < list.length; k += 1) votes[list[k] - i + base] += 1;
    }
  }
  // The best offsets, each with its neighbours' votes (a frame either way).
  const peaks = [];
  for (let s = 1; s < votes.length - 1; s += 1) {
    const v = votes[s - 1] + votes[s] + votes[s + 1];
    if (v >= MIN_VOTES && votes[s] >= votes[s - 1] && votes[s] >= votes[s + 1]) peaks.push({ s: s - base, v });
  }
  peaks.sort((x, y) => y.v - x.v);
  const chosen = [];
  peaks.forEach((p) => {
    if (chosen.length < MAX_PEAKS && !chosen.some((c) => Math.abs(c.s - p.s) < 3)) chosen.push(p);
  });
  const minRun = Math.round(minRunS / STEP_S);
  const runs = [];
  chosen.forEach(({ s }) => {
    const from = Math.max(0, -s);
    const to = Math.min(a.length, b.length - s);
    if (to - from < minRun) return;
    const err = new Float64Array(to - from);
    for (let i = from; i < to; i += 1) {
      const x = a[i];
      const y = b[i + s];
      // Silence in both counts as neither a match nor a miss; in one only, as a miss.
      if ((x & MASK) && (y & MASK)) err[i - from] = MATCH_MEAN_BITS;
      else if ((x & MASK) || (y & MASK)) err[i - from] = 7.5;
      else err[i - from] = POP[(x ^ y) & CODE_BITS];
    }
    // Running mean over SMOOTH frames, centred.
    const half = SMOOTH >> 1;
    let sum = 0;
    const prefix = new Float64Array(err.length + 1);
    for (let i = 0; i < err.length; i += 1) { sum += err[i]; prefix[i + 1] = sum; }
    let start = -1;
    // Stretches at this offset with a short gap between them are one stretch (a few bad frames, a
    // line of dialogue over the music).
    const spans = [];
    const close = (end) => {
      if (start >= 0) {
        const last = spans[spans.length - 1];
        if (last && start - last[1] <= JOIN_GAP) last[1] = end; else spans.push([start, end]);
      }
      start = -1;
    };
    for (let i = 0; i < err.length; i += 1) {
      const lo = Math.max(0, i - half);
      const hi = Math.min(err.length, i + half);
      const mean = (prefix[hi] - prefix[lo]) / (hi - lo);
      if (mean < MATCH_MEAN_BITS) { if (start < 0) start = i; } else close(i);
    }
    close(err.length);
    spans.filter(([x, y]) => y - x >= minRun).forEach(([x, y]) => {
      runs.push({ aStart: (x + from) * STEP_S, aEnd: (y + from) * STEP_S, bStart: (x + from + s) * STEP_S, bEnd: (y + from + s) * STEP_S });
    });
  });
  // Overlapping runs from neighbouring offsets: keep the longer.
  runs.sort((x, y) => (y.aEnd - y.aStart) - (x.aEnd - x.aStart));
  const kept = [];
  runs.forEach((r) => {
    if (!kept.some((k) => r.aStart < k.aEnd && r.aEnd > k.aStart && r.bStart < k.bEnd && r.bEnd > k.bStart)) kept.push(r);
  });
  const round = (x) => Math.round(x * 10) / 10;
  return kept.map((r) => ({ aStart: round(r.aStart), aEnd: round(r.aEnd), bStart: round(r.bStart), bEnd: round(r.bEnd) }))
    .sort((x, y) => x.aStart - y.aStart);
}

/**
 * The first part of an episode where a title sequence may be: two fifths of it, at most 10 minutes.
 * @param {number} d Duration in seconds.
 * @returns {number} Seconds.
 */
function headLimit(d) {
  return Math.min(d * 0.4, 600);
}

/**
 * Where an episode's end part starts, where credits may be: the last 30%, at most 8 minutes.
 * @param {number} d Duration in seconds.
 * @returns {number} Seconds.
 */
function tailStart(d) {
  return d - Math.min(d * 0.3, 480);
}

/**
 * The median of a list of numbers.
 * @param {Array<number>} list Numbers.
 * @returns {number} The median.
 */
function median(list) {
  const s = list.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * How sure a mark is from how many partners agree on it.
 * @param {number} agree Partners that found it there.
 * @param {number} compared Partners compared with.
 * @returns {number} 0..1.
 */
function agreement(agree, compared) {
  if (agree >= 3) return 0.95;
  if (agree === 2) return 0.85;
  return compared <= 1 ? 0.6 : 0.45;
}

/**
 * The stretch most partners agree on: groups `{ startS, endS }` whose starts and ends are within 3 s.
 * @param {Array<object>} found One stretch per partner.
 * @param {number} compared Partners compared with.
 * @returns {?object} `{ startS, endS, confidence, agree }`, or null.
 */
function consensus(found, compared) {
  if (!found.length) return null;
  let best = null;
  found.forEach((f) => {
    const group = found.filter((g) => Math.abs(g.startS - f.startS) <= 3 && Math.abs(g.endS - f.endS) <= 3);
    if (!best || group.length > best.length) best = group;
  });
  const round = (x) => Math.round(x * 10) / 10;
  return {
    startS: round(median(best.map((g) => g.startS))), endS: round(median(best.map((g) => g.endS))),
    confidence: agreement(best.length, compared), agree: best.length,
  };
}

/**
 * How much a tiny grey frame varies: a blank (black, one colour) frame is close to 0.
 * @param {Uint8Array} f A frame.
 * @returns {number} The standard deviation of its pixels.
 */
function spread(f) {
  let sum = 0;
  for (let i = 0; i < f.length; i += 1) sum += f[i];
  const mean = sum / f.length;
  let v = 0;
  for (let i = 0; i < f.length; i += 1) v += (f[i] - mean) ** 2;
  return Math.sqrt(v / f.length);
}

/**
 * The mean difference between two frames.
 * @param {Uint8Array} a A frame.
 * @param {Uint8Array} b A frame of the same size.
 * @returns {number} 0-255.
 */
function frameDiff(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

/**
 * The end of one episode as seen against another's: the run of frames at the end that also appear at
 * the end of the other (not blank), ending where its picture does, at least 2 seconds long. A run of 20 s
 * or less is the trailing cards. A longer one is the credits (the same every week), and frames at its end
 * much busier than the rest (logos after text on black) are the cards.
 * @param {Array<Uint8Array>} a The first episode's last frames, oldest first, TAIL_FPS a second.
 * @param {Array<Uint8Array>} b The second episode's.
 * @returns {?{fromEndS: number, toEndS: number, cardsFromEndS: ?number}} Seconds before the end of
 *   `a`'s frames where the shared run starts and stops, and where cards start in it (null for none), or
 *   null.
 */
function matchTailPictures(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) return null;
  const solid = b.filter((f) => spread(f) >= TAIL_FLAT);
  const shared = a.map((f) => spread(f) >= TAIL_FLAT && solid.some((g) => frameDiff(f, g) < TAIL_SAME));
  // The last frame with a picture: black after it isn't part of the cards.
  let last = a.length - 1;
  while (last >= 0 && spread(a[last]) < TAIL_FLAT) last -= 1;
  if (last < 0 || !shared[last]) return null;
  let first = last;
  let gap = 0;
  for (let i = last - 1; i >= 0; i -= 1) {
    if (shared[i]) { first = i; gap = 0; } else if (++gap > 2) break;
  }
  const len = (last - first + 1) / TAIL_FPS;
  if (len < 2) return null;
  const fromEnd = (i) => (a.length - i) / TAIL_FPS;
  let cards = len <= 20 ? first : null;
  if (cards == null) {
    const spreads = a.slice(first, last + 1).map(spread).sort((x, y) => x - y);
    const busy = Math.max(30, 2 * spreads[spreads.length >> 1]);
    let i = last;
    while (i > first && spread(a[i - 1]) >= busy) i -= 1;
    if (spread(a[last]) >= busy && (last - i + 1) / TAIL_FPS >= 2 && (last - i + 1) / TAIL_FPS <= 20) cards = i;
  }
  return { fromEndS: fromEnd(first), toEndS: (a.length - 1 - last) / TAIL_FPS, cardsFromEndS: cards == null ? null : fromEnd(cards) };
}

/**
 * What one episode's shared stretches say: its title sequence, recap, end credits, trailing cards and
 * a scene after the credits.
 * @param {object} target The episode: `{ duration, contentEndS? }` (seconds).
 * @param {Array<object>} pairs One per partner episode: `{ duration, runs, cards?, credits? }`, runs
 *   from matchPair with the target as `a`, and the trailing cards and credits the two share by picture
 *   (`{ startS, endS }` in the target's seconds).
 * @returns {object} Marks by kind (`{ startS, endS, source: 'series', confidence }`); empty when none.
 */
function classifyEpisode(target, pairs) {
  const d = Number(target.duration) || 0;
  const end = Number(target.contentEndS) > 0 ? Math.min(d, Number(target.contentEndS)) : d;
  const marks = {};
  if (!(d > 0) || !pairs.length) return marks;
  const intros = [];
  const credits = [];
  const recapClips = [];
  const pictureCards = [];
  const stings = [];
  let compared = 0;
  pairs.forEach(({ duration, runs, cards: seen, credits: creditsSeen }) => {
    const pd = Number(duration) || 0;
    if (!(pd > 0)) return;
    // A copy of the same episode shares nearly everything: it says nothing about the series.
    const shared = runs.reduce((sum, r) => sum + (r.aEnd - r.aStart), 0);
    if (shared > 0.5 * Math.min(d, pd)) return;
    compared += 1;
    if (seen) pictureCards.push(seen);
    const intro = runs.filter((r) => r.aStart < headLimit(d) && r.bStart < headLimit(pd) && r.aEnd - r.aStart >= 8 && r.aEnd - r.aStart <= 180)
      .sort((x, y) => (y.aEnd - y.aStart) - (x.aEnd - x.aStart))[0];
    if (intro) intros.push({ startS: intro.aStart, endS: intro.aEnd });
    // A short stretch both share in their middles: the title-card sting that starts a second story
    // (C12.1, files with two stories). Not the title sequence, which comes first.
    const sting = runs.filter((r) => r.aStart >= d * 0.3 && r.aEnd <= d * 0.7 && r.bStart >= pd * 0.3 && r.bEnd <= pd * 0.7
      && r.aEnd - r.aStart >= 2.5 && r.aEnd - r.aStart <= 30 && (!intro || r.aStart > intro.aEnd + 30))
      .sort((x, y) => (y.aEnd - y.aStart) - (x.aEnd - x.aStart))[0];
    if (sting) stings.push({ startS: sting.aStart, endS: sting.aEnd });
    // The end: shared stretches in both tails, joined across gaps up to 3 s.
    const tail = runs.filter((r) => r.aEnd > tailStart(d) && r.bEnd > tailStart(pd) && r.aEnd - r.aStart >= 4)
      .sort((x, y) => x.aStart - y.aStart);
    const groups = [];
    tail.forEach((r) => {
      const last = groups[groups.length - 1];
      if (last && r.aStart - last.endS <= 3) last.endS = Math.max(last.endS, r.aEnd);
      else groups.push({ startS: r.aStart, endS: r.aEnd });
    });
    if (groups.length) {
      const last = groups[groups.length - 1];
      let cards = null;
      let main = groups.filter((g) => g.endS - g.startS >= 8);
      // A short separate stretch at the very end is the trailing cards (production logos).
      if (groups.length >= 2 && end - last.endS <= 10 && last.endS - last.startS <= 40) {
        cards = last;
        main = groups.slice(0, -1).filter((g) => g.endS - g.startS >= 8);
      }
      if (main.length) {
        const c = main[main.length - 1];
        credits.push({ startS: c.startS, endS: c.endS, cards });
      } else if (creditsSeen) credits.push({ ...creditsSeen, cards: null });
    } else if (creditsSeen) {
      // Credits the sound didn't share (silent, or too short) but the picture did.
      credits.push({ ...creditsSeen, cards: null });
    }
    // Clips near the start that sit somewhere else in the other episode: a recap of it.
    runs.filter((r) => r.aStart < 150 && r.bStart > Math.min(headLimit(pd), 150) && r.bEnd < tailStart(pd) && r.aEnd - r.aStart <= 60)
      .forEach((r) => recapClips.push(r));
  });
  if (!compared) return marks;
  const intro = consensus(intros, compared);
  if (intro) marks.intro = { startS: intro.startS, endS: intro.endS, source: 'series', confidence: intro.confidence };
  // Where a second story starts: its sting, agreed by the partners. Not a cut mark; the importer may
  // split the file there (C12.1).
  const story = consensus(stings, compared);
  if (story && (story.agree >= 2 || compared === 1)) marks.story2 = { startS: story.startS, endS: story.endS, source: 'series', confidence: story.confidence };
  const cred = consensus(credits, compared);
  // Cards seen in the picture beat the sound's guess; the credits stop where they start.
  // A long shared picture, or one that starts with the credits, is the credits themselves (the same
  // backdrop every week), not logo cards.
  const picSeen = consensus(pictureCards, compared);
  const pic = picSeen && picSeen.endS - picSeen.startS <= 20 && (!cred || picSeen.startS >= cred.startS + 8) ? picSeen : null;
  if (cred && pic && cred.endS > pic.startS) cred.endS = Math.max(cred.startS, pic.startS);
  if (cred && cred.endS - cred.startS >= 8) {
    const agreeing = credits.filter((c) => Math.abs(c.startS - cred.startS) <= 3);
    const unsure = agreeing.length && agreeing.every((c) => c.edge);
    marks.credits = { startS: cred.startS, endS: cred.endS, source: 'series', confidence: unsure ? Math.min(0.45, cred.confidence) : cred.confidence };
    const withCards = credits.filter((c) => c.cards && Math.abs(c.startS - cred.startS) <= 3);
    let cardsStart = null;
    // Cards start after the credits most partners agree on; cards inside them were credits music.
    const cardsFrom = withCards.length ? Math.max(cred.endS, Math.round(median(withCards.map((c) => c.cards.startS)) * 10) / 10) : null;
    if (pic) {
      cardsStart = pic.startS;
      marks.cards = { startS: pic.startS, endS: pic.endS, source: 'series', confidence: pic.confidence };
    } else if (withCards.length && end - cardsFrom >= 3) {
      cardsStart = cardsFrom;
      marks.cards = {
        startS: cardsStart, endS: Math.round(end * 10) / 10, source: 'series',
        confidence: Math.round(cred.confidence * Math.min(1, withCards.length / cred.agree) * 100) / 100,
      };
    }
    // Something that differs per episode between the credits and the cards (or the end) is a scene after
    // the credits, or a "next week on": always worth a look.
    const afterEnd = cardsStart != null ? cardsStart : end;
    if (afterEnd - cred.endS >= 10) {
      marks.postCredits = { startS: cred.endS, endS: Math.round(afterEnd * 10) / 10, source: 'series', confidence: Math.min(0.4, cred.confidence) };
    }
  }
  if (pic && !marks.cards) marks.cards = { startS: pic.startS, endS: pic.endS, source: 'series', confidence: pic.confidence };
  // The recap: from the first clip (in the first 20 s) to the last one before the title sequence.
  const before = intro ? intro.startS + 1 : 150;
  const clips = recapClips.filter((r) => r.aEnd <= before).sort((x, y) => x.aStart - y.aStart);
  if (clips.length && clips[0].aStart <= 20) {
    const startS = clips[0].aStart;
    const endS = Math.max(...clips.map((r) => r.aEnd));
    if (endS - startS >= 8) {
      marks.recap = { startS: Math.round(startS * 10) / 10, endS: Math.round(endS * 10) / 10, source: 'series', confidence: clips.length >= 2 ? 0.6 : 0.45 };
    }
  }
  return marks;
}

/**
 * Where to split a file before its second story: the start of the quiet just before the sting, within
 * 3 s, else the sting itself.
 * @param {Uint16Array} codes The file's fingerprint.
 * @param {number} stingS Where the sting starts, seconds.
 * @returns {number} The split, seconds.
 */
function storyCutAt(codes, stingS) {
  const at = Math.round(stingS / STEP_S);
  for (let i = at - 1; i >= Math.max(0, at - 30); i -= 1) {
    if (codes[i] & MASK) {
      let start = i;
      while (start > 0 && (codes[start - 1] & MASK) && at - start < 60) start -= 1;
      return Math.round(start * STEP_S * 10) / 10;
    }
  }
  return Math.round(stingS * 10) / 10;
}

/**
 * Which episodes each one is compared with: up to `around` on each side in the list's order (the
 * series' episode order), so a recap's previous episode is among them.
 * @param {number} count How many episodes.
 * @param {number} [around=2] Neighbours on each side.
 * @returns {Array<Array<number>>} Partner indexes per episode.
 */
function partnersOf(count, around = 2) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const list = [];
    for (let k = 1; k <= around; k += 1) {
      if (i - k >= 0) list.push(i - k);
      if (i + k < count) list.push(i + k);
    }
    // Short lists borrow from further away.
    for (let k = around + 1; list.length < Math.min(2 * around, count - 1); k += 1) {
      if (i - k >= 0) list.push(i - k);
      if (i + k < count && list.length < 2 * around) list.push(i + k);
    }
    out.push(list);
  }
  return out;
}

/**
 * Matches the episodes of one series against each other and classifies each one's shared stretches.
 * @param {Array<object>} episodes `{ codes, duration, contentEndS?, tail? }` in episode order (`tail`:
 *   the last frames, for the trailing cards by picture).
 * @param {object} [opts] Options.
 * @param {Function} [opts.yieldNow] Awaited between pairs, so a long series doesn't hold up the process.
 * @returns {Promise<Array<object>>} Marks per episode (classifyEpisode), and `partners`.
 */
async function matchSeries(episodes, { yieldNow = () => new Promise((r) => setImmediate(r)) } = {}) {
  const partners = partnersOf(episodes.length);
  const pairRuns = new Map();
  const runsFor = async (i, j) => {
    const key = i < j ? `${i}:${j}` : `${j}:${i}`;
    if (!pairRuns.has(key)) {
      const [x, y] = i < j ? [i, j] : [j, i];
      pairRuns.set(key, matchPair(episodes[x].codes, episodes[y].codes));
      await yieldNow();
    }
    const runs = pairRuns.get(key);
    return i < j ? runs : runs.map((r) => ({ aStart: r.bStart, aEnd: r.bEnd, bStart: r.aStart, bEnd: r.aEnd }));
  };
  const out = [];
  for (let i = 0; i < episodes.length; i += 1) {
    const pairs = [];
    for (const j of partners[i]) {
      if (!episodes[i].codes || !episodes[j].codes) continue;
      // eslint-disable-next-line no-await-in-loop -- one pair at a time, yielding between them
      const pair = { duration: episodes[j].duration, runs: await runsFor(i, j) };
      const seen = matchTailPictures(episodes[i].tail, episodes[j].tail);
      if (seen) {
        const round = (x) => Math.round(x * 10) / 10;
        const d = episodes[i].duration;
        const endS = round(d - seen.toEndS);
        if (seen.cardsFromEndS != null) pair.cards = { startS: round(d - seen.cardsFromEndS), endS };
        // A long shared picture is the credits, up to the cards.
        if (seen.fromEndS - seen.toEndS > 20) {
          // A run that starts where the frames do may have started earlier.
          pair.credits = { startS: round(d - seen.fromEndS), endS: pair.cards ? pair.cards.startS : endS, edge: seen.fromEndS >= TAIL_S - 1 };
        }
      }
      pairs.push(pair);
    }
    const marks = episodes[i].codes ? classifyEpisode(episodes[i], pairs) : {};
    if (marks.story2) marks.story2.atS = storyCutAt(episodes[i].codes, marks.story2.startS);
    out.push({ marks, partners: pairs.length });
  }
  return out;
}

/**
 * Decodes a file's sound to 5000 samples a second, mono, and fingerprints it as it arrives.
 * @param {string} ffmpegPath Path of the ffmpeg binary.
 * @param {string} filePath The media file.
 * @returns {Promise<?object>} The fingerprint (`codes`, `stepS`), or null when the file has no sound or
 *   can't be read.
 */
function runFingerprint(ffmpegPath, filePath) {
  return new Promise((resolve) => {
    const args = ['-hide_banner', '-nostats', '-nostdin', '-i', filePath, '-vn', '-sn', '-dn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'];
    let child;
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      resolve(null);
      return;
    }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
    const fp = createFingerprinter();
    let odd = null;
    let bytes = 0;
    child.stdout.on('data', (chunk) => {
      let data = odd ? Buffer.concat([odd, chunk]) : chunk;
      odd = null;
      if (data.length % 2) { odd = data.subarray(data.length - 1); data = data.subarray(0, data.length - 1); }
      bytes += data.length;
      const samples = new Int16Array(data.length / 2);
      for (let i = 0; i < samples.length; i += 1) samples[i] = data.readInt16LE(i * 2);
      fp.push(samples);
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) { /* gone */ } }, RUN_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut || code !== 0 || bytes < RATE * 2 * 5) { resolve(null); return; }
      resolve(fp.finish());
    });
  });
}

/**
 * Tiny grey frames of a file's last TAIL_S seconds, for the trailing cards by picture.
 * @param {string} ffmpegPath Path of the ffmpeg binary.
 * @param {string} filePath The media file.
 * @returns {Promise<?Array<Uint8Array>>} The frames, oldest first, or null when there is no picture.
 */
function runTailFrames(ffmpegPath, filePath) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner', '-nostats', '-nostdin', '-sseof', String(-TAIL_S), '-i', filePath, '-an', '-sn', '-dn',
      '-vf', `fps=${TAIL_FPS},scale=${TAIL_PX}:${TAIL_PX},format=gray`, '-f', 'rawvideo', '-',
    ];
    let child;
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      resolve(null);
      return;
    }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
    const size = TAIL_PX * TAIL_PX;
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } }, RUN_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const all = Buffer.concat(chunks);
      if (code !== 0 || all.length < size) { resolve(null); return; }
      const frames = [];
      for (let at = 0; at + size <= all.length; at += size) frames.push(new Uint8Array(all.subarray(at, at + size)));
      resolve(frames);
    });
  });
}

/**
 * A 64-bit difference hash of a 9x8 grey frame (each bit: is a pixel brighter than the one to its right),
 * as 16 hex digits. Near-identical pictures differ in a few bits; flat ones hash to (almost) all zeros.
 * @param {Uint8Array} f A 9x8 grey frame.
 * @returns {string} The hash.
 */
function dhash(f) {
  let hex = '';
  for (let y = 0; y < 8; y += 1) {
    let byte = 0;
    for (let x = 0; x < 8; x += 1) if (f[y * 9 + x] > f[y * 9 + x + 1]) byte |= 1 << (7 - x);
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * How many bits two hashes differ in.
 * @param {string} a A hash (16 hex digits).
 * @param {string} b Another.
 * @returns {number} 0..64.
 */
function hashDistance(a, b) {
  let n = 0;
  for (let i = 0; i < 16; i += 2) {
    let v = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16);
    while (v) { n += v & 1; v >>= 1; }
  }
  return n;
}

/**
 * Whether a hash is of a picture with something in it (not black or one colour).
 * @param {string} h A hash.
 * @returns {boolean} True when it has enough edges to mean something.
 */
function hashHasDetail(h) {
  let n = 0;
  for (let i = 0; i < 16; i += 2) { let v = parseInt(h.slice(i, i + 2), 16); while (v) { n += v & 1; v >>= 1; } }
  return n >= 8 && n <= 56;
}

/**
 * How much of a picture signature (a title sequence's frame hashes) is in a file's frames: the share of
 * the signature's detailed frames with a close match among them.
 * @param {Array<string>} frames The file's frame hashes.
 * @param {Array<string>} signature The signature's hashes.
 * @param {number} [maxBits=10] Bits two frames may differ in and still match.
 * @returns {number} 0..1.
 */
function pictureShare(frames, signature, maxBits = 10) {
  const sig = (signature || []).filter(hashHasDetail);
  const own = (frames || []).filter(hashHasDetail);
  if (!sig.length || !own.length) return 0;
  return sig.filter((h) => own.some((f) => hashDistance(f, h) <= maxBits)).length / sig.length;
}

/**
 * Frame hashes of a stretch of a file (9x8 grey, dhash), `fps` a second.
 * @param {string} ffmpegPath Path of the ffmpeg binary.
 * @param {string} filePath The media file.
 * @param {number} startS Where to start, seconds.
 * @param {number} durS How long, seconds.
 * @param {number} [fps=1] Frames a second.
 * @returns {Promise<?Array<string>>} The hashes, or null when there is no picture.
 */
function runFrameHashes(ffmpegPath, filePath, startS, durS, fps = 1) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner', '-nostats', '-nostdin', '-ss', String(Math.max(0, startS)), '-t', String(Math.max(1, durS)), '-i', filePath,
      '-an', '-sn', '-dn', '-vf', `fps=${fps},scale=9:8,format=gray`, '-f', 'rawvideo', '-',
    ];
    let child;
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      resolve(null);
      return;
    }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } }, RUN_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const all = Buffer.concat(chunks);
      if (code !== 0 || all.length < 72) { resolve(null); return; }
      const out = [];
      for (let at = 0; at + 72 <= all.length; at += 72) out.push(dhash(new Uint8Array(all.subarray(at, at + 72))));
      resolve(out);
    });
  });
}

/**
 * Packs frames for the cache.
 * @param {Array<Uint8Array>} frames Frames of TAIL_PX x TAIL_PX.
 * @returns {string} Base64.
 */
function packFrames(frames) {
  return Buffer.concat(frames.map((f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength))).toString('base64');
}

/**
 * Unpacks cached frames.
 * @param {string} text Base64.
 * @returns {Array<Uint8Array>} The frames.
 */
function unpackFrames(text) {
  const buf = Buffer.from(String(text || ''), 'base64');
  const size = TAIL_PX * TAIL_PX;
  const out = [];
  for (let at = 0; at + size <= buf.length; at += size) out.push(new Uint8Array(buf.subarray(at, at + size)));
  return out;
}

// Longest a matching process may run before the in-process match takes over.
const MATCH_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Matches a series in a utility process (fingerprint-worker.js), at below-normal priority.
 * @param {Function} fork Electron's `utilityProcess.fork`.
 * @param {Array<object>} episodes `{ codes, tail, duration, contentEndS }`, codes and tail packed.
 * @returns {Promise<?Array<object>>} The results, or null when the process failed (the caller matches in
 *   this process instead).
 */
function matchInWorker(fork, episodes) {
  return new Promise((resolve) => {
    let child;
    try {
      child = fork(path.join(__dirname, 'fingerprint-worker.js'), [], { serviceName: 'RerunTV series matching', stdio: 'ignore' });
    } catch (e) {
      resolve(null);
      return;
    }
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill(); } catch (e) { /* gone */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), MATCH_TIMEOUT_MS);
    child.once('spawn', () => {
      try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
      child.postMessage({ episodes });
    });
    child.once('message', (msg) => finish(msg && Array.isArray(msg.results) ? msg.results : null));
    child.once('exit', () => finish(null));
  });
}

/**
 * Packs codes for the cache.
 * @param {Uint16Array} codes The codes.
 * @returns {string} Base64.
 */
function packCodes(codes) {
  return Buffer.from(codes.buffer, codes.byteOffset, codes.byteLength).toString('base64');
}

/**
 * Unpacks cached codes.
 * @param {string} text Base64.
 * @returns {Uint16Array} The codes.
 */
function unpackCodes(text) {
  const buf = Buffer.from(String(text || ''), 'base64');
  const out = new Uint16Array(buf.length >> 1);
  for (let i = 0; i < out.length; i += 1) out[i] = buf.readUInt16LE(i * 2);
  return out;
}

/**
 * Creates the fingerprint service: one decode at a time, cached.
 * @param {object} opts Options.
 * @param {?object} opts.cache A cache table (`get(key)`, `set(key, value)`, from db.js cacheTable), or null.
 * @param {Function} [opts.getFfmpegPath] Returns the ffmpeg path, or null when missing.
 * @param {Function} [opts.run=runFingerprint] The decode (injected for tests).
 * @param {Function} [opts.runTail=runTailFrames] The picture pass (injected for tests).
 * @param {?Function} [opts.fork] Electron's `utilityProcess.fork`: matching runs in its own process.
 *   Without it (the unit tests), or when that process fails, it runs here, yielding between pairs.
 * @param {object} [opts.fsImpl=fs] File system module.
 * @returns {object} `{ available(), fingerprint(filePath), matchSeries(entries) }`.
 */
function createFingerprintService({ cache = null, getFfmpegPath = () => null, run = runFingerprint, runTail = runTailFrames, fork = null, fsImpl = fs }) {
  const memory = new Map();
  const lookup = (filePath, st) => {
    const hit = memory.get(filePath) || (cache && cache.get(filePath) && cache.get(filePath).value);
    if (!hit || hit.size !== st.size || hit.mtimeMs !== st.mtimeMs || hit.version !== PRINT_VERSION) return null;
    return hit;
  };
  const store = (filePath, value) => {
    memory.set(filePath, value);
    if (memory.size > 400) memory.delete(memory.keys().next().value);
    if (cache) { try { cache.set(filePath, value); } catch (e) { /* a missed cache write only costs a decode */ } }
  };
  let chain = Promise.resolve();
  async function printNow(filePath) {
    let st;
    try { st = await fsImpl.promises.stat(filePath); } catch (e) { return null; }
    if (!st.isFile()) return null;
    const hit = lookup(filePath, st);
    // A print made before the picture pass existed gets only that pass.
    if (hit && hit.tail !== undefined) return { ...hit, cached: true };
    const ffmpegPath = getFfmpegPath();
    if (!ffmpegPath) return hit ? { ...hit, cached: true } : null;
    let value = hit;
    if (!value) {
      const fp = await run(ffmpegPath, filePath);
      value = {
        version: PRINT_VERSION, size: st.size, mtimeMs: st.mtimeMs, stepS: STEP_S,
        duration: fp ? Math.round(fp.codes.length * STEP_S * 10) / 10 : 0, codes: fp ? packCodes(fp.codes) : '', none: !fp,
      };
    }
    const frames = await runTail(ffmpegPath, filePath);
    value = { ...value, tail: frames && frames.length ? packFrames(frames) : '' };
    store(filePath, value);
    return { ...value, cached: !!hit };
  }
  return {
    available: () => !!getFfmpegPath(),
    /**
     * Fingerprints one file (or finds it in the cache).
     * @param {string} filePath The media file.
     * @returns {Promise<?object>} `{ duration, cached, none }`, or null when the file can't be read.
     */
    fingerprint(filePath) {
      const next = chain.then(() => printNow(filePath).catch(() => null));
      chain = next.catch(() => null);
      return next.then((v) => (v ? { duration: v.duration, cached: v.cached, none: !!v.none } : null));
    },
    /**
     * A file's fingerprint codes, from the cache (fingerprint it first).
     * @param {string} filePath The media file.
     * @returns {Promise<?{codes: Uint16Array, duration: number}>} The codes, or null when there are none.
     */
    async codesOf(filePath) {
      const st = await fsImpl.promises.stat(filePath).catch(() => null);
      const hit = st ? lookup(filePath, st) : null;
      return hit && !hit.none && hit.codes ? { codes: unpackCodes(hit.codes), duration: hit.duration } : null;
    },
    /**
     * Matches a series' episodes, already fingerprinted, against each other.
     * @param {Array<object>} entries `{ ref, contentEndS? }` in episode order.
     * @returns {Promise<object>} `{ results: { [ref]: { marks, partners } }, missing, via }` (`via`:
     *   'process' when its own process matched, 'here' when this one did).
     */
    async matchSeries(entries) {
      const packed = [];
      let missing = 0;
      for (const entry of entries) {
        // eslint-disable-next-line no-await-in-loop -- a stat per file, in order
        const st = await fsImpl.promises.stat(entry.ref).catch(() => null);
        const hit = st ? lookup(entry.ref, st) : null;
        if (!hit || hit.none) missing += 1;
        packed.push({
          ref: entry.ref, codes: hit && !hit.none ? hit.codes : null, duration: hit ? hit.duration : 0,
          contentEndS: entry.contentEndS, tail: hit && hit.tail ? hit.tail : null,
        });
      }
      const episodes = packed;
      let matched = fork ? await matchInWorker(fork, packed.map(({ ref, ...rest }) => rest)) : null;
      const via = matched ? 'process' : 'here';
      if (!matched) {
        matched = await matchSeries(packed.map((ep) => ({
          ...ep, codes: ep.codes ? unpackCodes(ep.codes) : null, tail: ep.tail ? unpackFrames(ep.tail) : null,
        })));
      }
      const results = {};
      episodes.forEach((ep, i) => { results[ep.ref] = matched[i]; });
      return { results, missing, via };
    },
  };
}

module.exports = {
  dhash, hashDistance, hashHasDetail, pictureShare, runFrameHashes,
  createFingerprinter, fingerprintSamples, matchPair, matchTailPictures, classifyEpisode, matchSeries, partnersOf, storyCutAt, createFingerprintService,
  packCodes, unpackCodes, packFrames, unpackFrames, RATE, STEP_S, MASK, TAIL_FPS, TAIL_PX,
};
