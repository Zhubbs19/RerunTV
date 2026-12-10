// Analysing new files in the background (docs/design/20 C11, PROGRAMMING › AD BREAKS › "Analyse new files
// in the background"): while the setting is on, every local file on a channel that hasn't been looked
// at gets the same read FIND FADES gives it (fades, credits, chapters, content end), one file at a time
// with a pause between, and once a series' files are all read its episodes are compared
// (library/break-marks.js matchSeriesMarks; fingerprints are cached, so a series is decoded once).
// Off by default: a library of a few thousand files is many hours of reading.
//
// Runs only in the window that owns background jobs (core/util.js isBackgroundOwner), never twice.
import { S, commitConfigPatch } from '../core/state.js';
import { basename, isBackgroundOwner } from '../core/util.js';
import { filesNeedingMarks, findFades, matchSeriesMarks, seriesGroups, seriesKeyOf } from './break-marks.js';
import { localPathOf } from './local-metadata.js';
import { addJob, finishJob } from './jobs.js';

// The first look waits for the box to settle after start-up.
const FIRST_DELAY_MS = 3 * 60 * 1000;
// Between files while there is work, and between looks when there is none.
const BUSY_GAP_MS = 20 * 1000;
const IDLE_GAP_MS = 30 * 60 * 1000;

const state = { timer: null, running: false, matched: new Set(), skipped: new Set(), done: 0, compared: 0, current: null, left: null };

/**
 * Whether background analysis is switched on.
 * @param {?object} config The box config.
 * @returns {boolean} True when it is.
 */
export function analysingNewFiles(config) {
  return !!(config && config.analysis && config.analysis.newFiles);
}

/**
 * What the next background step is: a file to read, a series to compare, or nothing.
 * @param {object} config The box config.
 * @param {Set<string>} matched Series keys already compared this session.
 * @param {Set<string>} [skipped] Paths that couldn't be read this session (a drive that's away).
 * @returns {?object} `{ file }`, `{ group, key }`, or null.
 */
export function nextAnalysisStep(config, matched, skipped = new Set()) {
  const channels = config.channels || [];
  const unread = filesNeedingMarks(channels).filter((f) => localPathOf(f.path) && f.outS == null && !skipped.has(f.path));
  if (unread.length) return { file: unread[0] };
  if (config.analysis && config.analysis.matchSeries === false) return null;
  const all = channels.flatMap((ch) => [ch.files || [], ...(ch.blocks || []).map((b) => b.files || [])].flat()).filter((f) => f && localPathOf(f.path));
  const group = seriesGroups(config, all).find((g) => !matched.has(seriesKeyOf(g[0])));
  return group ? { group, key: seriesKeyOf(group[0]) } : null;
}

/**
 * Whether background analysis may read now: any time, or only between 1 and 6 a.m. when
 * `analysis.overnight` is set.
 * @param {?object} config The box config.
 * @param {Date} now The wall-clock time.
 * @returns {boolean} True when it may.
 */
export function inAnalysisHours(config, now) {
  if (!(config && config.analysis && config.analysis.overnight)) return true;
  const h = now.getHours();
  return h >= 1 && h < 6;
}

/**
 * Background analysis's progress this session, for the setting's help line.
 * @returns {{running: boolean, done: number, current: ?string}} Files read, and what is being read now.
 */
export function analysisQueueStatus() {
  return { running: state.running, done: state.done, compared: state.compared, current: state.current, left: state.left, overnight: !!(S.config && S.config.analysis && S.config.analysis.overnight) };
}

/**
 * Background analysis's progress in words, for the setup row.
 * @param {object} status analysisQueueStatus().
 * @param {boolean} on Whether the setting is on.
 * @returns {string} The line ('' when off and nothing was done).
 */
export function analysisStatusText(status, on) {
  if (!on) return status.done ? `Read ${status.done} this session.` : '';
  const parts = [];
  if (status.overnight) parts.push('reads 1–6 a.m.');
  if (status.left != null) parts.push(status.left ? `${status.left} to read` : 'all read');
  if (status.done) parts.push(`${status.done} read this session`);
  if (status.compared) parts.push(`${status.compared} series compared`);
  if (status.running && status.current) parts.push(`now: ${basename(String(status.current))}`);
  return parts.length ? parts.join(' · ') : 'Waiting to start.';
}

/**
 * Takes one step, then arms the next.
 */
async function step() {
  state.timer = null;
  if (!analysingNewFiles(S.config) || !window.api || typeof window.api.libraryCall !== 'function') { arm(IDLE_GAP_MS); return; }
  // Overnight only (an import's "Analyse new files after import: Overnight"): the wall clock, not the
  // viewed time, because this is about when the computer is free.
  if (!inAnalysisHours(S.config, new Date())) { arm(IDLE_GAP_MS); return; }
  const next = nextAnalysisStep(S.config, state.matched, state.skipped);
  state.left = filesNeedingMarks(S.config.channels || []).filter((f) => localPathOf(f.path) && f.outS == null && !state.skipped.has(f.path)).length;
  if (!next) { arm(IDLE_GAP_MS); return; }
  state.running = true;
  // Listed in the one JOBS list (library/jobs.js) as background analysis.
  const job = addJob({
    kind: 'analysis', background: true,
    label: next.file ? `Background: read ${basename(next.file.path)}` : `Background: compare ${basename(next.group[0].path)}’s series`,
    status: next.file ? 'Reading…' : `Comparing ${next.group.length} episodes…`,
  });
  let ended = null;
  try {
    if (next.file) {
      state.current = next.file.path;
      const result = await findFades(S.config, [next.file]);
      if (result.unavailable) { ended = { error: 'ffmpeg wasn’t found' }; arm(IDLE_GAP_MS); return; }
      // A file that can't be read now (its drive may be away) is tried again next session.
      if (!result.checked) { state.skipped.add(next.file.path); ended = { error: 'couldn’t be read now; tried again next session' }; } else {
        state.done += 1;
        commitConfigPatch('Analyse new files', { delay: 2000, skipUndo: true });
        ended = { status: result.withFades ? 'Done · fades found' : 'Done' };
      }
    } else {
      state.current = next.group[0].path;
      state.matched.add(next.key);
      const before = JSON.stringify(next.group.map((f) => [f.contentMarks, f.creditsFound]));
      await matchSeriesMarks(S.config, next.group);
      state.compared += 1;
      if (JSON.stringify(next.group.map((f) => [f.contentMarks, f.creditsFound])) !== before) {
        commitConfigPatch('Find intros and credits in series', { delay: 2000, skipUndo: true });
      }
    }
  } catch (e) {
    console.warn('[analysis] background step failed:', e && e.message);
    ended = { error: (e && e.message) || 'failed' };
  } finally {
    finishJob(job.id, ended || { status: 'Done' });
    state.running = false;
    state.current = null;
  }
  arm(BUSY_GAP_MS);
}

/**
 * Arms the next step.
 * @param {number} ms When.
 */
function arm(ms) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => { step(); }, ms);
  // Under node (the unit tests) a pending look mustn't keep the process alive.
  if (state.timer && typeof state.timer.unref === 'function') state.timer.unref();
}

/**
 * Looks again soon, after the setting was switched on.
 */
export function kickAnalysisQueue() {
  if (!isBackgroundOwner() || state.running) return;
  arm(5000);
}

if (typeof window !== 'undefined' && isBackgroundOwner()) arm(FIRST_DELAY_MS);
