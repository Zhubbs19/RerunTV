// The one marks editor (docs/design/20 C13.4): a recording's player over a timeline with three lanes
// (the pieces by type, the cuts between them, and the marks found in it), a toolbar for the selected cut
// or mark, and the pieces list. The data is library/splice-plan.js's model; this file only draws it and
// turns clicks and keys into that model's calls. The IMPORT page opens it on a recording's pieces; it is
// built to take the Splicer's cuts, teaching and mark review the same way.
import { Button, Chip, IconButton } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { formatDuration, plural } from '../core/util.js';
import {
  MARK_KINDS, PIECE_TYPES, addMark, clipsOf, keptCuts, marksOf, mergeWithNext, moveCut, moveMark, setClipMeta,
  setKept, setMarkDropped, setPieceType, splitAt,
} from '../library/splice-plan.js';

// What each mark kind is called on the marks lane and in the "add a mark" list.
const MARK_NAMES = {
  recap: 'Recap', intro: 'Title sequence', credits: 'End credits', postCredits: 'Scene after the credits', cards: 'Trailing cards', tag: 'Tag', actBreak: 'Act break',
};
// Where a mark came from, in words.
const SOURCE_NAMES = { hand: 'yours', nfo: 'from an NFO file', chapters: 'from its chapters', series: 'from the series', text: 'from on-screen text', black: 'from black frames' };

/**
 * A time with tenths: "1:02.5".
 * @param {number} t Seconds.
 * @returns {string} The time.
 */
function timeText(t) {
  const tenths = Math.round((Number(t) || 0) * 10) % 10;
  return `${formatDuration(Math.floor(Number(t) || 0))}.${tenths}`;
}

/**
 * Opens the marks editor in a container.
 * @param {HTMLElement} container Where it is drawn (its children are replaced).
 * @param {object} model A splice-plan.js model (changed in place as you edit).
 * @param {object} opts Options.
 * @param {Function} opts.onSave Called with the model when you save.
 * @param {Function} opts.onCancel Called when you close it without saving.
 * @param {Function} [opts.toUrl] Turns the recording's path into a playable URL (window.api.toFileUrl).
 * @param {string} [opts.saveLabel='SAVE PIECES'] The save button's label.
 * @returns {{render: Function, state: object}} Redraws it; its state (selection) for tests.
 */
export function openMarksEditor(container, model, { onSave, onCancel, toUrl = null, saveLabel = 'SAVE PIECES' }) {
  const state = { selected: null, note: '', addKind: 'intro' };
  let video = null;
  const seek = (t) => { if (video) video.currentTime = Math.max(0, t); };
  const now = () => (video ? video.currentTime || 0 : 0);
  const frame = 1 / (model.fps || 30);
  const pct = (t) => `${(t / model.duration) * 100}%`;
  const selectedCut = () => (state.selected && state.selected.kind === 'cut' ? model.cuts.find((c) => c.id === state.selected.id) : null);
  const selectedMark = () => (state.selected && state.selected.kind === 'mark' ? (model.marks || []).find((m) => m.id === state.selected.id) : null);

  /**
   * Nudges whatever is selected.
   * @param {number} delta Seconds.
   */
  function nudge(delta) {
    const cut = selectedCut();
    const mark = selectedMark();
    if (cut) { moveCut(model, cut.id, delta); seek(cut.from - 1); }
    if (mark) { moveMark(model, mark.id, delta); seek(mark.startS - 1); }
    render();
  }

  /**
   * Keys on a focused cut or mark: arrows nudge (a frame, Shift a second), Delete drops or restores.
   * @param {KeyboardEvent} event The key.
   * @param {object} what `{ kind, id }`.
   */
  function onItemKey(event, what) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      state.selected = what;
      nudge((event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : frame));
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      toggleDropped(what);
    }
  }

  /**
   * Drops or restores a cut or mark.
   * @param {object} what `{ kind, id }`.
   */
  function toggleDropped(what) {
    if (what.kind === 'cut') {
      const cut = model.cuts.find((c) => c.id === what.id);
      if (cut) setKept(model, cut.id, !cut.kept);
    } else {
      const mark = (model.marks || []).find((m) => m.id === what.id);
      if (mark) setMarkDropped(model, mark.id, !mark.dropped);
    }
    if (!model.cuts.some((c) => c.id === what.id) && !(model.marks || []).some((m) => m.id === what.id)) state.selected = null;
    render();
  }

  /**
   * The three lanes: pieces, cuts, marks, with the playhead across them.
   * @param {Array<object>} clips The model's clips.
   * @returns {{lanes: HTMLElement, head: HTMLElement}} The lanes and the playhead.
   */
  function lanes(clips) {
    const pieces = h('div', { className: 'splicer-timeline marks-lane marks-lane-pieces', attrs: { role: 'group', 'aria-label': 'Pieces. Click to move the player.' } });
    clips.forEach((clip) => pieces.appendChild(h('div', {
      className: `splicer-tl-clip cat-${clip.category}`,
      style: { left: pct(clip.start), width: pct(clip.duration) },
      attrs: { title: `#${clip.index} · ${(PIECE_TYPES.find(([id]) => id === clip.type) || [])[1] || clip.type} · ${formatDuration(clip.duration)}` },
    })));
    model.cuts.forEach((cut) => {
      const on = state.selected && state.selected.id === cut.id;
      const marker = h('button', {
        type: 'button', className: `splicer-tl-cut${cut.kept ? '' : ' is-dropped'}${on ? ' is-selected' : ''}`,
        style: { left: pct(cut.at) }, dataset: { cutId: cut.id },
        attrs: { 'aria-label': `Cut at ${timeText(cut.at)}${cut.kept ? '' : ', removed'}`, 'aria-pressed': String(!!on) },
      });
      marker.addEventListener('click', (event) => { event.stopPropagation(); state.selected = { kind: 'cut', id: cut.id }; seek(cut.from - 1.5); render(); });
      marker.addEventListener('keydown', (event) => onItemKey(event, { kind: 'cut', id: cut.id }));
      pieces.appendChild(marker);
    });
    const marks = h('div', { className: 'marks-lane marks-lane-marks', attrs: { role: 'group', 'aria-label': 'Marks found in the recording' } });
    marksOf(model, { withDropped: true }).forEach((mark) => {
      const on = state.selected && state.selected.id === mark.id;
      const width = mark.endS == null ? null : pct(mark.endS - mark.startS);
      const el = h('button', {
        type: 'button',
        className: `marks-tl-mark mark-${mark.kind}${mark.endS == null ? ' is-point' : ''}${mark.dropped ? ' is-dropped' : ''}${on ? ' is-selected' : ''}`,
        style: { left: pct(mark.startS), ...(width ? { width } : {}) }, dataset: { markId: mark.id },
        attrs: {
          'aria-label': `${MARK_NAMES[mark.kind]} at ${timeText(mark.startS)}${mark.endS != null ? ` to ${timeText(mark.endS)}` : ''}, ${SOURCE_NAMES[mark.source] || mark.source}${mark.dropped ? ', dropped' : ''}`,
          'aria-pressed': String(!!on),
          title: `${MARK_NAMES[mark.kind]} (${SOURCE_NAMES[mark.source] || mark.source}, ${Math.round(mark.confidence * 100)}% sure)`,
        },
      });
      el.addEventListener('click', () => { state.selected = { kind: 'mark', id: mark.id }; seek(mark.startS - 1); render(); });
      el.addEventListener('keydown', (event) => onItemKey(event, { kind: 'mark', id: mark.id }));
      marks.appendChild(el);
    });
    const wrap = h('div', { className: 'marks-lanes' }, pieces, marks);
    const head = h('div', { className: 'splicer-tl-playhead', attrs: { 'aria-hidden': 'true' } });
    wrap.appendChild(head);
    pieces.addEventListener('click', (event) => {
      if (event.target !== pieces && !event.target.classList.contains('splicer-tl-clip')) return;
      const rect = pieces.getBoundingClientRect();
      seek(((event.clientX - rect.left) / rect.width) * model.duration);
    });
    return { lanes: wrap, head };
  }

  /**
   * The toolbar: split here, add a mark here, and nudge, play across, drop or restore the selected item.
   * @returns {HTMLElement} The toolbar.
   */
  function toolbar() {
    const kind = h('select', { attrs: { 'aria-label': 'Kind of mark to add' } });
    MARK_KINDS.forEach((k) => kind.appendChild(new Option(MARK_NAMES[k], k)));
    kind.value = state.addKind;
    kind.addEventListener('change', () => { state.addKind = kind.value; });
    const bar = h('div', { className: 'library-actions splicer-cut-tools marks-tools', attrs: { 'data-nav-zone': 'marks-tools' } },
      Button({ label: 'SPLIT HERE', onPress: () => {
        const cut = splitAt(model, now());
        state.note = cut ? `Split at ${timeText(cut.at)}.` : 'There is already a cut there.';
        if (cut) state.selected = { kind: 'cut', id: cut.id };
        render();
      } }),
      kind,
      Button({ label: 'ADD A MARK HERE', variant: 'quiet', onPress: () => {
        const stretch = state.addKind !== 'actBreak' && state.addKind !== 'tag';
        const start = now();
        const mark = addMark(model, { kind: state.addKind, startS: start, endS: stretch ? Math.min(model.duration, start + 30) : null });
        state.note = mark ? `Added ${MARK_NAMES[mark.kind].toLowerCase()} at ${timeText(mark.startS)}${mark.endS != null ? '; move its end with the toolbar' : ''}.` : 'A mark can’t go there.';
        if (mark) state.selected = { kind: 'mark', id: mark.id };
        render();
      } }));
    const cut = selectedCut();
    const mark = selectedMark();
    const item = cut || mark;
    if (item) {
      const label = cut ? `Cut at ${timeText(cut.at)}${cut.moved ? ' (moved)' : ''}` : `${MARK_NAMES[mark.kind]} ${timeText(mark.startS)}${mark.endS != null ? `–${timeText(mark.endS)}` : ''}`;
      const dropped = cut ? !cut.kept : mark.dropped;
      bar.append(...[
        h('span', { className: 'splicer-cut-label', text: label }),
        IconButton({ icon: '⏪', label: 'Move it 1 second earlier', onPress: () => nudge(-1) }),
        IconButton({ icon: '◀', label: 'Move it 1 frame earlier', onPress: () => nudge(-frame) }),
        IconButton({ icon: '▶', label: 'Move it 1 frame later', onPress: () => nudge(frame) }),
        IconButton({ icon: '⏩', label: 'Move it 1 second later', onPress: () => nudge(1) }),
        mark && mark.endS != null ? Button({ label: 'END HERE', variant: 'quiet', onPress: () => { moveMark(model, mark.id, now() - mark.endS, 'end'); render(); } }) : null,
        Button({ label: 'PLAY ACROSS IT', variant: 'quiet', onPress: () => { seek((cut ? cut.from : mark.startS) - 2); video?.play().catch(() => {}); } }),
        Button({ label: dropped ? 'RESTORE' : 'DROP', variant: dropped ? 'default' : 'danger', onPress: () => toggleDropped(state.selected) }),
      ].filter(Boolean));
    }
    return bar;
  }

  /**
   * The pieces list: when, how long, what it is, its name, play and merge.
   * @param {Array<object>} clips The model's clips.
   * @returns {HTMLElement} The table.
   */
  function piecesTable(clips) {
    const rows = clips.map((clip) => {
      const type = h('select', { attrs: { 'aria-label': `What piece ${clip.index} is` } });
      PIECE_TYPES.forEach(([id, label]) => type.appendChild(new Option(label, id)));
      type.value = clip.type;
      type.addEventListener('change', () => { setPieceType(model, clip.key, type.value); render(); });
      const name = h('input', { type: 'text', className: 'title-row-input', value: clip.name, placeholder: 'Automatic name', spellcheck: false, attrs: { 'aria-label': `Name for piece ${clip.index}` } });
      name.addEventListener('change', () => setClipMeta(model, clip.key, { name: name.value.trim() }));
      return h('tr', { className: clip.category === 'skip' ? 'is-skipped' : '' },
        h('td', { className: 'num', text: String(clip.index) }),
        h('td', { className: 'num', text: timeText(clip.start) }),
        h('td', { className: 'num', text: formatDuration(clip.duration) }),
        h('td', {}, type),
        h('td', {}, name),
        h('td', {}, h('span', { className: 'library-row-actions' },
          IconButton({ icon: '▶', label: `Play piece ${clip.index}`, onPress: () => { seek(clip.start); video?.play().catch(() => {}); } }),
          clip.nextId !== 'end' ? Button({ label: 'MERGE WITH NEXT', variant: 'quiet', onPress: () => { mergeWithNext(model, clip); render(); } }) : null)));
    });
    return h('table', { className: 'library-table splicer-table marks-pieces' },
      h('thead', {}, h('tr', {}, ['#', 'Starts', 'Length', 'What it is', 'Name', ''].map((label) => h('th', { text: label, attrs: { scope: 'col' } })))),
      h('tbody', {}, rows));
  }

  /**
   * Draws the editor again from the model; the player survives, so editing never stops playback.
   */
  function render() {
    const clips = clipsOf(model);
    if (!video) {
      video = h('video', { className: 'splicer-edit-video', controls: true, preload: 'metadata' });
      if (toUrl) Promise.resolve(toUrl(model.sourcePath)).then((url) => { if (url) video.src = url; }).catch(() => {});
    }
    const { lanes: laneEl, head } = lanes(clips);
    const moveHead = () => { head.style.left = pct(video.currentTime || 0); };
    video.ontimeupdate = moveHead;
    moveHead();
    const kept = keptCuts(model).length;
    const live = marksOf(model).length;
    container.replaceChildren(
      h('div', { className: 'marks-editor', attrs: { 'data-nav-zone': 'marks-editor' } },
        h('p', { className: 'library-reason', text: `${model.sourceFile}: ${plural(clips.length, 'piece')}, ${plural(kept, 'cut')}, ${plural(live, 'mark')}. Arrow keys move a selected cut or mark (Shift for a second); Delete drops or restores it.` }),
        h('div', { className: 'splicer-player' }, video, laneEl),
        toolbar(),
        h('p', { className: 'panel-status', text: state.note, attrs: { role: 'status', 'aria-live': 'polite' } }),
        piecesTable(clips),
        h('div', { className: 'library-actions' },
          live ? Chip({ text: plural(live, 'MARK'), tone: 'accent' }) : null,
          Button({ label: 'CANCEL', variant: 'quiet', onPress: () => { video?.pause(); onCancel(); } }),
          Button({ label: saveLabel, variant: 'primary', onPress: () => { video?.pause(); onSave(model); } }))));
    const sel = state.selected;
    if (sel) container.querySelector(sel.kind === 'cut' ? `[data-cut-id="${sel.id}"]` : `[data-mark-id="${sel.id}"]`)?.focus();
  }

  render();
  return { render, state };
}
