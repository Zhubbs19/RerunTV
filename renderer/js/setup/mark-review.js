// setup › LIBRARY › REVIEW › MARKS TO CHECK (docs/design/20 C11): the parts of episodes that content
// analysis found with too little certainty to use unseen (the box's "Ask me to check marks" setting).
// Each can be accepted or rejected from its row, or checked in the one marks editor (setup/marks-editor.js,
// C13.4) with EDIT MARKS: the file's marks on its marks lane, with their source and confidence, to move,
// drop or restore; saving accepts what was to be checked and left alone. A decision is a hand mark, which
// the next analysis never replaces. The marks live on the channels' file entries, so this reads S.config,
// not the library index, and saves through one labelled config patch per decision (one per editor save).
import { S, commitConfigPatch } from '../core/state.js';
import { MARK_LABELS, REVIEW_THRESHOLDS } from '../core/content-marks.js';
import { basename, formatDuration, plural } from '../core/util.js';
import { Button, EmptyState } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { fileCopies, shareFileFields } from '../library/file-copies.js';
import { marksForReview, reviewDecisions, reviewFields, reviewModel } from '../library/break-marks.js';
import { localPathOf } from '../library/local-metadata.js';
import { openMarksEditor } from './marks-editor.js';

// How many rows are drawn at once; the rest wait for the ones above to be decided.
const MAX_ROWS = 60;
// The file open in the marks editor: `{ path, model, host, editor }` (all outlive a redraw).
let editing = null;

/**
 * Closes the marks editor (its player stops; a detached video would keep playing).
 */
function closeEditor() {
  editing?.editor?.video()?.pause();
  editing = null;
}

/**
 * The confidence below which marks are listed, from the box's setting.
 * @returns {number} The threshold (0 lists nothing).
 */
function threshold() {
  const v = S.config && S.config.analysis && S.config.analysis.reviewBelow;
  return REVIEW_THRESHOLDS[v] ?? REVIEW_THRESHOLDS.low;
}

/**
 * Applies one decision on every copy of the file (no commit).
 * @param {object} file The file's entry.
 * @param {string} kind The mark's kind.
 * @param {'accept'|'move'|'reject'} decision What was decided.
 * @param {object} [times] `{ startS, endS }` for a move.
 * @returns {boolean} True when it applied.
 */
function apply(file, kind, decision, times) {
  const fields = reviewFields(file, kind, decision, times);
  if (!fields) return false;
  // Each copy's own marks, so a copy decided separately keeps its other decisions.
  fileCopies(S.config, file.path).forEach((copy) => shareFileFields(S.config, copy, reviewFields(copy, kind, decision, times) || fields));
  return true;
}

/**
 * Saves one decision from a row.
 * @param {object} row A marksForReview row.
 * @param {'accept'|'reject'} decision What was decided.
 * @returns {boolean} True when it was saved.
 */
function decide(row, decision) {
  if (!apply(row.file, row.kind, decision)) return false;
  const verb = { accept: 'Accept', reject: 'Reject' }[decision];
  commitConfigPatch(`${verb} ${MARK_LABELS[row.kind].toLowerCase()} of ${basename(row.file.path)}`, { delay: 0 });
  return true;
}

/**
 * Saves what the marks editor says about a file: every decision, as one undo step.
 * @param {object} file The file's entry.
 * @param {object} model The edited model.
 * @returns {number} How many marks were decided.
 */
export function saveEditedMarks(file, model) {
  const done = reviewDecisions(file, model, threshold()).filter((d) => apply(file, d.kind, d.decision, d.times));
  if (done.length) commitConfigPatch(`Check ${plural(done.length, 'mark')} of ${basename(file.path)}`, { delay: 0 });
  return done.length;
}

/**
 * The marks editor on one file, with SAVE MARKS and CANCEL.
 * @param {object} file The file's entry.
 * @returns {HTMLElement} The editor's host.
 */
function editorFor(file) {
  // A redraw of the page (a library refresh, an ACCEPT on another row) moves the same editor, so its
  // player and selection carry on.
  if (editing.host) { editing.editor.render(); return editing.host; }
  const host = h('div', { className: 'mark-review-editor' });
  editing.host = host;
  if (!editing.model) editing.model = reviewModel(file, localPathOf(file.path) || file.path);
  editing.editor = openMarksEditor(host, editing.model, {
    idPrefix: 'mark-review',
    toUrl: (p) => (window.api && typeof window.api.toFileUrl === 'function' ? window.api.toFileUrl(p) : ''),
    markKinds: [],
    piecesList: false,
    saveLabel: 'SAVE MARKS',
    summary: () => `${file.title || basename(file.path)}: move a mark to where it really starts and ends, DROP one that is wrong, RESTORE one rejected before. SAVE MARKS accepts the marks to check that you leave as they are.`,
    onSave: (m) => { saveEditedMarks(file, m); closeEditor(); renderMarkReview(); },
    onCancel: () => { closeEditor(); renderMarkReview(); },
  });
  return host;
}

/**
 * One mark's row: what it is, where, how sure, and the decisions.
 * @param {object} row A marksForReview row.
 * @returns {HTMLElement} The row.
 */
function renderRow(row) {
  const title = row.file.title || basename(row.file.path);
  const confidence = Math.round((Number(row.mark.confidence) || 0) * 100);
  const where = `CH ${row.channels.join(', ')} · ${formatDuration(row.mark.startS)}–${formatDuration(row.mark.endS)} · found by ${row.mark.source === 'series' ? 'comparing the series' : row.mark.source} · ${confidence}% sure`;
  return h('div', { className: 'mark-review-row', attrs: { 'data-mark-kind': row.kind, 'data-nav-zone': 'mark-review' } },
    h('div', { className: 'mark-review-head' },
      h('strong', { text: `${MARK_LABELS[row.kind]} · ${title}` }),
      h('span', { className: 'library-reason', text: ` ${where}` })),
    h('div', { className: 'library-actions' },
      Button({ label: 'EDIT MARKS', onPress: () => {
        const same = editing && editing.path === row.file.path;
        closeEditor();
        if (!same) editing = { path: row.file.path, model: null, host: null, editor: null };
        renderMarkReview();
      } }),
      Button({ label: 'ACCEPT', onPress: () => { if (decide(row, 'accept')) renderMarkReview(); } }),
      Button({ label: 'REJECT', onPress: () => { if (decide(row, 'reject')) renderMarkReview(); } })));
}

/**
 * Draws REVIEW's marks to check.
 */
export function renderMarkReview() {
  const root = document.getElementById('library-review-marks-root');
  if (!root || !S.config) return;
  root.replaceChildren();
  const below = threshold();
  if (!(below > 0)) {
    closeEditor();
    root.appendChild(EmptyState({ message: 'PROGRAMMING › AD BREAKS › Ask me to check marks is set to never.' }));
    return;
  }
  const rows = marksForReview(S.config, below);
  if (!rows.length) {
    closeEditor();
    root.appendChild(EmptyState({ message: 'Nothing to check. Marks appear here after FIND FADES or FIND ACT BREAKS finds a part it isn’t sure of.' }));
    return;
  }
  root.appendChild(h('p', { className: 'panel-status library-note', text: `${rows.length} mark${rows.length === 1 ? '' : 's'} to check.`, attrs: { role: 'status' } }));
  let drawn = false;
  rows.slice(0, MAX_ROWS).forEach((row) => {
    root.appendChild(renderRow(row));
    // The editor goes under the first row of the file it is open on.
    if (editing && !drawn && editing.path === row.file.path) { root.appendChild(editorFor(row.file)); drawn = true; }
  });
  if (editing && !drawn) closeEditor();
}
