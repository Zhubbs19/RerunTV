// setup › LIBRARY › REVIEW › MARKS TO CHECK (docs/design/20 C11): the parts of episodes that content
// analysis found with too little certainty to use unseen (the box's "Ask me to check marks" setting).
// Each can be accepted as it is, moved to new times, or rejected; a decision is a hand mark, which the
// next analysis never replaces. The marks live on the channels' file entries, so this reads S.config,
// not the library index, and saves through one labelled config patch per decision.
import { S, commitConfigPatch } from '../core/state.js';
import { MARK_LABELS, REVIEW_THRESHOLDS } from '../core/content-marks.js';
import { basename, formatDuration, parseTimecode } from '../core/util.js';
import { Button, EmptyState } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { fileCopies, shareFileFields } from '../library/file-copies.js';
import { marksForReview, reviewFields } from '../library/break-marks.js';
import { localPathOf } from '../library/local-metadata.js';

// How many rows are drawn at once; the rest wait for the ones above to be decided.
const MAX_ROWS = 60;
let previewKey = null;

/**
 * The confidence below which marks are listed, from the box's setting.
 * @returns {number} The threshold (0 lists nothing).
 */
function threshold() {
  const v = S.config && S.config.analysis && S.config.analysis.reviewBelow;
  return REVIEW_THRESHOLDS[v] ?? REVIEW_THRESHOLDS.low;
}

/**
 * Saves one decision on every copy of the file.
 * @param {object} row A marksForReview row.
 * @param {'accept'|'move'|'reject'} decision What was decided.
 * @param {object} [times] `{ startS, endS }` for a move.
 * @returns {boolean} True when it was saved.
 */
function decide(row, decision, times) {
  const fields = reviewFields(row.file, row.kind, decision, times);
  if (!fields) return false;
  // Each copy's own marks, so a copy decided separately keeps its other decisions.
  fileCopies(S.config, row.file.path).forEach((copy) => shareFileFields(S.config, copy, reviewFields(copy, row.kind, decision, times) || fields));
  const verb = { accept: 'Accept', move: 'Move', reject: 'Reject' }[decision];
  commitConfigPatch(`${verb} ${MARK_LABELS[row.kind].toLowerCase()} of ${basename(row.file.path)}`, { delay: 0 });
  return true;
}

/**
 * A small player over the mark, with a scrub bar from half a minute before it to half a minute after,
 * and buttons that take the start or end time from where the bar is.
 * @param {object} row A marksForReview row.
 * @param {HTMLInputElement} startEl The row's start time field.
 * @param {HTMLInputElement} endEl The row's end time field.
 * @returns {HTMLElement} The preview.
 */
function preview(row, startEl, endEl) {
  const from = Math.max(0, row.mark.startS - 30);
  const to = row.mark.endS + 30;
  const video = h('video', { className: 'mark-review-video', attrs: { preload: 'metadata' } });
  const bar = h('input', { className: 'mark-review-scrub', attrs: { type: 'range', min: String(from), max: String(to), step: '0.5', value: String(row.mark.startS), 'aria-label': 'Scrub' } });
  const at = h('span', { className: 'library-reason', text: formatDuration(row.mark.startS) });
  const seek = (t) => { at.textContent = formatDuration(t); if (video.readyState) video.currentTime = t; };
  bar.addEventListener('input', () => seek(Number(bar.value)));
  video.addEventListener('loadedmetadata', () => { video.currentTime = Number(bar.value); });
  video.addEventListener('timeupdate', () => {
    if (video.paused) return;
    bar.value = String(video.currentTime);
    at.textContent = formatDuration(video.currentTime);
    if (video.currentTime >= to) video.pause();
  });
  const path = localPathOf(row.file.path);
  if (path && window.api && typeof window.api.toFileUrl === 'function') {
    window.api.toFileUrl(path).then((url) => { video.src = url; }).catch(() => {});
  }
  return h('div', { className: 'mark-review-preview' },
    video,
    h('div', { className: 'library-actions' },
      bar, at,
      Button({ label: 'PLAY', onPress: () => { if (video.paused) video.play().catch(() => {}); else video.pause(); } }),
      Button({ label: 'START HERE', onPress: () => { startEl.value = formatDuration(Number(bar.value)); } }),
      Button({ label: 'END HERE', onPress: () => { endEl.value = formatDuration(Number(bar.value)); } })));
}

/**
 * One mark's row: what it is, where, how sure, and the three decisions.
 * @param {object} row A marksForReview row.
 * @returns {HTMLElement} The row.
 */
function renderRow(row) {
  const key = `${row.file.path}\n${row.kind}`;
  const start = h('input', { className: 'title-row-input mark-review-time', attrs: { type: 'text', value: formatDuration(row.mark.startS), 'aria-label': 'Start' } });
  const end = h('input', { className: 'title-row-input mark-review-time', attrs: { type: 'text', value: formatDuration(row.mark.endS), 'aria-label': 'End' } });
  const status = h('span', { className: 'library-reason' });
  const title = row.file.title || basename(row.file.path);
  const confidence = Math.round((Number(row.mark.confidence) || 0) * 100);
  const where = `CH ${row.channels.join(', ')} · found by ${row.mark.source === 'series' ? 'comparing the series' : row.mark.source} · ${confidence}% sure`;
  const item = h('div', { className: 'mark-review-row', attrs: { 'data-mark-kind': row.kind, 'data-nav-zone': 'mark-review' } },
    h('div', { className: 'mark-review-head' },
      h('strong', { text: `${MARK_LABELS[row.kind]} · ${title}` }),
      h('span', { className: 'library-reason', text: ` ${where}` })),
    h('div', { className: 'library-actions' },
      start, h('span', { text: ' to ' }), end,
      Button({ label: 'PREVIEW', onPress: () => { previewKey = previewKey === key ? null : key; renderMarkReview(); } }),
      Button({ label: 'ACCEPT', onPress: () => { if (decide(row, 'accept')) renderMarkReview(); } }),
      Button({
        label: 'MOVE',
        onPress: () => {
          const startS = parseTimecode(start.value);
          const endS = parseTimecode(end.value);
          if (startS == null || endS == null || !decide(row, 'move', { startS, endS })) { status.textContent = ' Type a start before the end, like 1:05.'; return; }
          renderMarkReview();
        },
      }),
      Button({ label: 'REJECT', onPress: () => { if (decide(row, 'reject')) renderMarkReview(); } }),
      status));
  if (previewKey === key) item.appendChild(preview(row, start, end));
  return item;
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
    root.appendChild(EmptyState({ message: 'BREAKS › AD BREAKS › Ask me to check marks is set to never.' }));
    return;
  }
  const rows = marksForReview(S.config, below);
  if (!rows.length) {
    root.appendChild(EmptyState({ message: 'Nothing to check. Marks appear here after FIND FADES or FIND ACT BREAKS finds a part it isn’t sure of.' }));
    return;
  }
  root.appendChild(h('p', { className: 'panel-status library-note', text: `${rows.length} mark${rows.length === 1 ? '' : 's'} to check.`, attrs: { role: 'status' } }));
  rows.slice(0, MAX_ROWS).forEach((row) => root.appendChild(renderRow(row)));
}
