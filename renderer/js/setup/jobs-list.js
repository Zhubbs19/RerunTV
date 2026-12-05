// The one JOBS list on screen (docs/design/20 C13.7): every job in library/jobs.js (background and
// FIND FADES analysis, reading a recording for its pieces, the Splicer's finds, splits and combines, and
// EXPORT PIECES), each with its kind, status, progress, CANCEL or OPEN FOLDER, and its log. The same list
// is mounted on LIBRARY › IMPORT and on the Splicer page.
import { Button, Chip } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { plural } from '../core/util.js';
import { JOB_KINDS, cancelJob, clearFinishedJobs, jobsList, onJobsChange } from '../library/jobs.js';

/**
 * Words a job's state.
 * @param {object} job A job from library/jobs.js.
 * @returns {string} Waiting with its place in the queue, done, failed, cancelled, or its live status.
 */
export function jobStatus(job) {
  if (job.state === 'waiting') return job.ahead ? `Waiting · ${plural(job.ahead, 'job')} ahead` : 'Waiting';
  if (job.state === 'done') {
    if (job.cancelled) return 'Cancelled';
    if (job.error) return `Failed: ${job.error}`;
    return job.status || 'Done';
  }
  return job.status || 'Working…';
}

/**
 * Shows a folder in the system file manager (through the Splicer's host service, which owns the call).
 * @param {string} folder The folder.
 */
function showFolder(folder) {
  if (window.api && typeof window.api.splicerCall === 'function') window.api.splicerCall('showInFolder', { path: folder }).catch(() => {});
}

/**
 * One job's row.
 * @param {object} job A job.
 * @returns {HTMLElement} The row.
 */
function jobRow(job) {
  const pct = job.state === 'running' && job.progress && job.progress.total ? Math.round((job.progress.current / job.progress.total) * 100) : null;
  const bar = h('progress', { className: 'jobs-progress', max: 100, attrs: { 'aria-label': job.label } });
  if (pct !== null) bar.value = pct;
  else if (job.state === 'waiting') bar.value = 0;
  const actions = h('span', { className: 'library-row-actions' });
  if (job.state !== 'done' && typeof job.cancel === 'function') actions.appendChild(Button({ label: 'CANCEL', variant: 'danger', disabled: !!job.cancelling, onPress: () => cancelJob(job.id) }));
  if (job.state === 'done' && job.out && !job.error) actions.appendChild(Button({ label: 'OPEN FOLDER', onPress: () => showFolder(job.out) }));
  const row = h('li', { className: `jobs-row is-${job.state}${job.error && !job.cancelled ? ' is-failed' : ''}`, dataset: { jobId: job.id, kind: job.kind } },
    h('div', { className: 'jobs-head' },
      Chip({ text: JOB_KINDS[job.kind].toUpperCase(), className: 'jobs-kind' }),
      h('span', { className: 'jobs-label', text: job.label }),
      h('span', { className: 'jobs-status', text: jobStatus(job), attrs: { role: 'status', 'aria-live': 'polite' } }),
      pct !== null ? h('span', { className: 'jobs-pct', text: `${pct}%` }) : null,
      actions),
    job.state === 'done' ? null : bar);
  if (job.lines.length) {
    const log = h('pre', { className: 'jobs-log', text: job.lines.slice(-200).join('\n') });
    const details = h('details', { className: 'splicer-disclosure jobs-log-wrap', open: !!job.logOpen }, h('summary', { text: 'DETAILS' }), log);
    details.addEventListener('toggle', () => { job.logOpen = details.open; if (details.open) log.scrollTop = log.scrollHeight; });
    row.appendChild(details);
    if (details.open) requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
  }
  return row;
}

/**
 * Mounts the JOBS list: draws it now and whenever a job changes (once per frame), hides its panel while
 * there are none, and wires CLEAR FINISHED.
 * @param {object} els Elements.
 * @param {HTMLElement} els.list The `<ol>` to draw into.
 * @param {?HTMLElement} [els.panel] The panel hidden while the list is empty.
 * @param {?HTMLElement} [els.clear] The CLEAR FINISHED button.
 * @returns {Function} Draws it again now.
 */
export function mountJobsList({ list, panel = null, clear = null }) {
  if (!list) return () => {};
  const draw = () => {
    const jobs = jobsList();
    if (panel) panel.hidden = !jobs.length;
    list.replaceChildren(...jobs.map(jobRow));
  };
  let queued = false;
  onJobsChange(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; draw(); });
  });
  clear?.addEventListener('click', () => clearFinishedJobs());
  draw();
  return draw;
}
