// The one JOBS list (docs/design/20 C13.7): analysis, splits and exports, whichever page started them.
// Anything that reads or writes media for a while adds a job here and reports on it; setup/jobs-list.js
// draws the list (on LIBRARY › IMPORT and the Splicer page). Pure: no DOM and no imports, so the unit
// tests run it directly.
//
// A job: `{ id, kind, label, state, ahead, progress, status, lines, error, cancelled, out, cancelling,
// startedAt, endedAt }`, where kind is one of JOB_KINDS and state 'waiting', 'running' or 'done'. A job
// that can be stopped carries `cancel` (a function); one that wrote files carries `out` (a folder).

// What a job can be, and its label on the list.
export const JOB_KINDS = Object.freeze({ analysis: 'Analysis', split: 'Split', export: 'Export', combine: 'Combine' });

// Finished jobs kept on the list; older ones fall off (background analysis adds one per file).
export const KEEP_FINISHED = 40;

const jobs = new Map();
const listeners = new Set();
let nextId = 1;

/**
 * Tells everyone listening that the list changed.
 */
function changed() {
  listeners.forEach((fn) => { try { fn(); } catch (e) { /* a listener's own problem */ } });
}

/**
 * Drops the oldest finished jobs past KEEP_FINISHED.
 */
function trim() {
  const finished = [...jobs.values()].filter((j) => j.state === 'done').sort((a, b) => a.endedAt - b.endedAt);
  finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)).forEach((j) => jobs.delete(j.id));
}

/**
 * Adds a job, or merges into it when one with that id is already listed (a page that keeps its own
 * records, like the Splicer's runs, lists them by upserting each change).
 * @param {object} job `{ kind, label, id?, state?, cancel?, ahead?, … }`.
 * @returns {object} The job record (kept live; change it through updateJob / finishJob).
 */
export function addJob(job) {
  const id = job.id != null ? String(job.id) : `job${nextId++}`;
  const was = jobs.get(id);
  const record = {
    state: 'running', progress: null, status: '', lines: [], error: null, cancelled: false, out: null, cancelling: false, startedAt: Date.now(), endedAt: null,
    ...(was || {}), ...job, id,
  };
  record.kind = JOB_KINDS[record.kind] ? record.kind : 'analysis';
  if (record.state === 'done' && !record.endedAt) record.endedAt = Date.now();
  jobs.set(id, record);
  if (record.state === 'done') trim();
  changed();
  return record;
}

/**
 * Changes a job's fields (`state`, `status`, `progress`, `ahead`, `label`…).
 * @param {string} id The job's id.
 * @param {object} fields What changes.
 * @returns {?object} The job, or null when it isn't listed.
 */
export function updateJob(id, fields) {
  const job = jobs.get(String(id));
  if (!job) return null;
  Object.assign(job, fields);
  changed();
  return job;
}

/**
 * Adds a line to a job's log (its DETAILS), keeping the last 1000.
 * @param {string} id The job's id.
 * @param {string} line The line.
 */
export function logJob(id, line) {
  const job = jobs.get(String(id));
  if (!job) return;
  job.lines.push(String(line));
  if (job.lines.length > 1000) job.lines.splice(0, job.lines.length - 1000);
  changed();
}

/**
 * Marks a job finished: done, failed or cancelled; waiting jobs of the same queue move up.
 * @param {string} id The job's id.
 * @param {object} [end] `{ error?, cancelled?, out?, status? }`.
 * @returns {?object} The job, or null when it isn't listed.
 */
export function finishJob(id, { error = null, cancelled = false, out = null, status = '' } = {}) {
  const job = jobs.get(String(id));
  if (!job) return null;
  Object.assign(job, { state: 'done', error, cancelled: !!cancelled, out: out || job.out, status, endedAt: Date.now(), cancelling: false });
  if (job.queue) jobs.forEach((other) => { if (other.queue === job.queue && other.state === 'waiting' && other.ahead) other.ahead -= 1; });
  trim();
  changed();
  return job;
}

/**
 * Asks a job to stop (its own `cancel`), and shows it stopping.
 * @param {string} id The job's id.
 * @returns {boolean} False when it can't be stopped.
 */
export function cancelJob(id) {
  const job = jobs.get(String(id));
  if (!job || job.state === 'done' || typeof job.cancel !== 'function') return false;
  job.cancelling = true;
  if (job.state === 'running') job.status = 'Stopping…';
  changed();
  try { job.cancel(); } catch (e) { /* the job ends itself */ }
  return true;
}

/**
 * The jobs, the running and waiting ones first, then the finished ones newest first.
 * @param {object} [opts] Options.
 * @param {?string} [opts.kind] Only this kind.
 * @returns {Array<object>} The jobs.
 */
export function jobsList({ kind = null } = {}) {
  const all = [...jobs.values()].filter((j) => !kind || j.kind === kind);
  const live = all.filter((j) => j.state !== 'done').sort((a, b) => a.startedAt - b.startedAt);
  const done = all.filter((j) => j.state === 'done').sort((a, b) => b.endedAt - a.endedAt);
  return [...live, ...done];
}

/**
 * Takes the finished jobs off the list.
 */
export function clearFinishedJobs() {
  [...jobs.values()].filter((j) => j.state === 'done').forEach((j) => jobs.delete(j.id));
  changed();
}

/**
 * Calls fn whenever the list changes.
 * @param {Function} fn The listener.
 * @returns {Function} Stops listening.
 */
export function onJobsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Runs an async piece of work as a job: it is listed while it runs and finished with its outcome.
 * @param {object} job `{ kind, label, cancel? }`.
 * @param {Function} work `(job) => Promise`; may call updateJob(job.id, …) as it goes.
 * @returns {Promise<*>} What work resolves with (a failure is listed and rethrown).
 */
export async function runAsJob(job, work) {
  const record = addJob({ ...job, state: 'running' });
  try {
    const result = await work(record);
    finishJob(record.id, { cancelled: record.cancelling });
    return result;
  } catch (e) {
    finishJob(record.id, { error: (e && e.message) || String(e), cancelled: record.cancelling });
    throw e;
  }
}

/**
 * Empties the list (the unit tests).
 */
export function resetJobs() {
  jobs.clear();
  nextId = 1;
  changed();
}
