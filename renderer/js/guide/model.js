// The guide grid's model, the DOM-free half (docs/design/11 §2). Which rows
// the grid has, in what order, which one is selected, and where the rows
// container must scroll to so that row is fully on screen. guide.js renders
// and handles input; everything here is plain data so node:test covers it.

// ---------- Rows ----------
/**
 * One ordered list. A special (plugin/virtual) channel is a normal row in its
 * numeric place — it used to sit pinned above the lineup, outside arrow-key
 * selection, which left it unreachable with a remote. `specialsAtTop` keeps
 * the old placement for people who liked it; the rows stay selectable either
 * way.
 *
 * channels: real channel records, already filtered and sorted.
 * specials: [{ number, name, nowText }] from virtual.js.
 * @param {Array<object>} channels Channel configs, already filtered and sorted.
 * @param {Array<object>} specials Special channel info, `{ number, name, nowText }`.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.specialsAtTop=false] Put the specials above the lineup.
 * @param {string} [opts.query=''] Text a special's name or number must contain.
 * @returns {Array<object>} Rows: `{ kind: 'special', number, info }` or `{ kind: 'channel', number, ch }`.
 */
export function guideRows(channels, specials, { specialsAtTop = false, query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const specialRows = (specials || [])
    .filter((s) => !q || String(s.name || '').toLowerCase().includes(q) || String(s.number).includes(q))
    .map((s) => ({ kind: 'special', number: s.number, info: s }))
    .sort((a, b) => a.number - b.number);
  const channelRows = (channels || []).map((ch) => ({ kind: 'channel', number: ch.number, ch }));
  if (specialsAtTop) return [...specialRows, ...channelRows];
  const out = [];
  let i = 0;
  channelRows.forEach((row) => {
    while (i < specialRows.length && specialRows[i].number < row.number) out.push(specialRows[i++]);
    out.push(row);
  });
  while (i < specialRows.length) out.push(specialRows[i++]);
  return out;
}

// ---------- Selection ----------
// Selection is a channel number, not a row index: filtering, a plugin channel
// appearing, or the specials moving would otherwise silently move the
// highlight onto a different channel.

/**
 * Finds the row for a channel number.
 * @param {Array<object>} rows Guide rows.
 * @param {number} number The channel number.
 * @returns {number} The row index, or -1.
 */
export function indexOfNumber(rows, number) {
  return rows.findIndex((row) => row.number === number);
}

/**
 * The selected row's index, falling back to the first row when the selected
 * channel isn't in this list (filtered out, removed).
 * @param {Array<object>} rows Guide rows.
 * @param {number} number The selected channel number.
 * @returns {number} The row index, or -1 when there are no rows.
 */
export function selectedIndex(rows, number) {
  if (!rows.length) return -1;
  const idx = indexOfNumber(rows, number);
  return idx === -1 ? 0 : idx;
}

/**
 * ▲▼ wrap round the list; a page (CH±) stops at the ends.
 * Moves the selection by some rows.
 * @param {Array<object>} rows Guide rows.
 * @param {number} number The selected channel number.
 * @param {number} delta Rows to move; negative moves up.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.wrap=true] Wrap at the ends instead of stopping.
 * @returns {?number} The newly selected channel number, or `null` when there are no rows.
 */
export function moveSelection(rows, number, delta, { wrap = true } = {}) {
  if (!rows.length) return null;
  const from = selectedIndex(rows, number);
  const to = wrap
    ? ((from + delta) % rows.length + rows.length) % rows.length
    : Math.max(0, Math.min(rows.length - 1, from + delta));
  return rows[to].number;
}

// ---------- Scrolling ----------
/**
 * Where the rows container should scroll so the selected row is fully
 * visible. Rows have min-height (a wrapped title makes one taller), so this
 * takes real offsets rather than assuming a fixed step.
 *
 * docked: the selected row keeps one neighbouring row of margin above and
 *         below when there's room, scrolling only as far as needed, and the
 *         result never leaves a row cut through at the top edge.
 * full:   the selected row is centred.
 *
 * rows: [{ top, height }] in scroll-content coordinates. Returns a scrollTop.
 * @param {object} opts Layout measurements.
 * @param {Array<object>} opts.rows Row `{ top, height }` offsets.
 * @param {number} opts.selIdx The selected row index.
 * @param {number} opts.viewportH The visible height of the rows container.
 * @param {number} [opts.scrollTop=0] The current scroll position.
 * @param {?number} [opts.contentH] The full content height; defaults to the last row's bottom.
 * @param {string} [opts.mode='docked'] `'docked'` or `'full'`.
 * @returns {number} The scrollTop to use.
 */
export function rowScrollTop({ rows, selIdx, viewportH, scrollTop = 0, contentH = null, mode = 'docked' }) {
  if (!rows || !rows.length || selIdx < 0 || selIdx >= rows.length || !(viewportH > 0)) return scrollTop;
  const last = rows[rows.length - 1];
  const maxTop = Math.max(0, (contentH == null ? last.top + last.height : contentH) - viewportH);
  const clamp = (v) => Math.max(0, Math.min(maxTop, v));
  const sel = rows[selIdx];
  const selBottom = sel.top + sel.height;
  const fits = (top) => sel.top >= top && selBottom <= top + viewportH;

  if (mode === 'full') {
    return clamp(Math.round(sel.top + sel.height / 2 - viewportH / 2));
  }

  const prev = rows[selIdx - 1];
  const next = rows[selIdx + 1];
  const wantTop = prev ? prev.top : sel.top;
  const wantBottom = next ? next.top + next.height : selBottom;
  let top = scrollTop;
  if (wantBottom - wantTop <= viewportH) {
    if (wantTop < top) top = wantTop;
    else if (wantBottom > top + viewportH) top = wantBottom - viewportH;
  } else if (!fits(top)) {
    // Not enough room for both margins: the row itself still has to fit.
    top = selBottom - sel.top <= viewportH && sel.top < top ? sel.top : selBottom - viewportH;
  }
  top = clamp(top);

  // A row straddling the top edge reads as a glitch. Snap to a row edge,
  // whichever direction keeps the selected row whole.
  const straddling = rows.find((row) => row.top < top && row.top + row.height > top);
  if (straddling) {
    const up = clamp(straddling.top);
    const down = clamp(straddling.top + straddling.height);
    if (fits(up)) top = up;
    else if (fits(down)) top = down;
  }
  return top;
}

// ---------- Micro-program runs ----------
// A stretch of consecutive entries each too short to carry a readable label
// (bumpers, shorts) becomes one cell, "Shorts & bumpers (N)", that opens
// into a list (docs/design/11 §2.2). Pure presentation over the schedule:
// nothing about what airs changes.
//
// entries: getChannelSchedule entries ({ file, start, end, ... }), in order.
// minMs:   an entry shorter than this is "micro". guide.js derives it from the
//          label-hiding width, so a run merges exactly when its cells would
//          otherwise have gone label-less.
// Returns cells: { kind: 'program', entry, start, end } or
//                { kind: 'run', items: [entry…], start, end }.
// Whole durations decide, not the part inside the visible window, so a long
// show cut to a sliver at the window's edge stays itself and the cells don't
// change as the window scrolls. A run needs at least two entries that follow
// each other without a gap; a lone short stays a program.
export const RUN_GAP_TOLERANCE_MS = 1000;

/**
 * Merges runs of very short entries into single run cells.
 * See the section comment above for the rules.
 * @param {Array<object>} entries Schedule entries `{ file, start, end }`, in order.
 * @param {number} minMs Entries shorter than this are micro; 0 turns merging off.
 * @returns {Array<object>} Program and run cells.
 */
export function mergeMicroPrograms(entries, minMs) {
  const cells = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) {
      cells.push({ kind: 'run', items: run, start: run[0].start, end: run[run.length - 1].end });
    } else if (run.length === 1) {
      cells.push({ kind: 'program', entry: run[0], start: run[0].start, end: run[0].end });
    }
    run = [];
  };
  (entries || []).forEach((entry) => {
    const micro = minMs > 0 && entry.end - entry.start < minMs;
    if (!micro) {
      flush();
      cells.push({ kind: 'program', entry, start: entry.start, end: entry.end });
      return;
    }
    const last = run[run.length - 1];
    if (last && Math.abs(entry.start - last.end) > RUN_GAP_TOLERANCE_MS) flush();
    run.push(entry);
  });
  flush();
  return cells;
}

// What a merged run is called when it isn't a mix: the series every episode
// in it shares ("Harbor Patrol"), so a stretch of 11-minute episodes
// reads as one show. Bumpers and promos between them don't count either way.
// seriesOf(file) gives a file's series or null; returns null for a mix.
const RUN_FILLER = new Set(['bumper', 'promo']);
/**
 * Names a merged run after the one series all its episodes share.
 * Bumpers and promos are skipped.
 * @param {Array<object>} items The run's schedule entries.
 * @param {(file: object) => ?string} seriesOf Gives a file's series name or null.
 * @returns {?string} The series name, or `null` for a mix.
 */
export function runSeriesName(items, seriesOf) {
  let name = null;
  for (const entry of items || []) {
    const file = entry && entry.file;
    if (file && file.facets && RUN_FILLER.has(file.facets.contentType)) continue;
    const series = file ? seriesOf(file) : null;
    if (!series) return null;
    if (name === null) name = series;
    else if (series.toLowerCase() !== name.toLowerCase()) return null;
  }
  return name;
}

/**
 * The cell containing an instant, or -1.
 * @param {Array<object>} cells Guide cells with `start` and `end`.
 * @param {number} atMs The instant, epoch ms.
 * @returns {number} The cell index, or -1.
 */
export function cellIndexAt(cells, atMs) {
  return cells.findIndex((cell) => atMs >= cell.start && atMs < cell.end);
}

// ---------- Call letters ----------
// Abbreviated channel names, the way a period cable box's guide showed "TMC"
// or "NICK" in its channel rail (DISPLAY > Guide > Channel names:
// Abbreviated). A channel's own `callLetters` wins; otherwise one is derived:
//   several words → initials ("The Movie Channel" → TMC, "WV Sports Channel"
//     → WVSC: a word already in capitals, like WV, keeps all its letters);
//   one word → itself when 6 letters or fewer ("GIGGLE"), else its first
//     letter plus consonants up to 6 ("Retrovision" → RTRVSN).
// "The" only counts when initials would otherwise be under 3 letters.
export const CALL_LETTERS_MAX = 6;

/**
 * Derives call letters from a channel name, following the rules above.
 * @param {string} name The channel name.
 * @returns {string} Up to `CALL_LETTERS_MAX` capital letters or digits; empty for a blank name.
 */
export function abbreviateChannelName(name) {
  const words = String(name || '').toUpperCase().match(/[A-Z0-9]+/g) || [];
  if (!words.length) return '';
  const rawWords = String(name || '').match(/[A-Za-z0-9]+/g) || [];
  const significant = words.filter((w) => w !== 'THE' && w !== 'A' && w !== 'OF' && w !== 'AND');
  const pick = significant.length ? significant : words;
  if (pick.length === 1) {
    const w = pick[0];
    if (w.length <= CALL_LETTERS_MAX) return w;
    return (w[0] + w.slice(1).replace(/[AEIOU]/g, '')).slice(0, CALL_LETTERS_MAX);
  }
  const initialsOf = (list) => list.map((w) => {
    const raw = rawWords.find((r) => r.toUpperCase() === w) || w;
    return raw.length <= 3 && raw === raw.toUpperCase() && /[A-Z]/.test(raw) ? w : w[0];
  }).join('');
  let initials = initialsOf(pick);
  if (initials.length < 3 && pick !== words) initials = initialsOf(words);
  return initials.slice(0, CALL_LETTERS_MAX);
}

/**
 * Returns a channel's call letters: its own `callLetters` if set, else derived from its name.
 * @param {object} ch The channel config.
 * @returns {string} Up to `CALL_LETTERS_MAX` characters.
 */
export function channelCallLetters(ch) {
  const own = ch && typeof ch.callLetters === 'string' ? ch.callLetters.trim().toUpperCase() : '';
  return own ? own.slice(0, CALL_LETTERS_MAX) : abbreviateChannelName(ch && ch.name);
}

// ---------- The listing (docs/design/20 C10) ----------

/**
 * How the guide lists an airing. On a grid the program is the slot (its name), the episode is the
 * rotation's pick, NEW is its first time round, and an exception says what it preempted; anywhere
 * else the program is the file's own title, as before.
 * @param {object} entry A schedule entry (`{ file, start, end, block }`).
 * @param {Function} titleOf A file's own title (core/util.js getDisplayTitle; passed in so this file imports nothing).
 * @returns {{title: string, episode: ?string, isNew: boolean, kind: ?string, preempted: Array<string>, stunt?: string, live?: boolean}} The listing.
 */
export function listingOf(entry, titleOf) {
  const file = (entry && entry.file) || {};
  const own = titleOf(file);
  const block = entry && entry.block;
  const isNew = file.gridNew === true;
  if (block && block.exception) {
    const title = block.label || own;
    const x = block.exception;
    return {
      title, episode: title !== own ? own : null, isNew: x.kind === 'special' || x.kind === 'stunt' || isNew, kind: x.kind, preempted: x.preempts || [],
      ...(x.stunt ? { stunt: x.stunt } : {}), ...(x.live ? { live: true } : {}),
    };
  }
  if (block && block.grid && block.label) {
    return { title: block.label, episode: block.label !== own ? own : null, isNew, kind: 'slot', preempted: [] };
  }
  return { title: own, episode: null, isNew, kind: null, preempted: [] };
}

/**
 * The details line a listing adds to a program's description: what a special preempted, a marathon.
 * @param {ReturnType<typeof listingOf>} listing The listing.
 * @returns {string} The line, or ''.
 */
export function listingNote(listing) {
  const parts = [];
  if (listing.kind === 'marathon') parts.push('Marathon.');
  if (listing.stunt) parts.push(`Part of ${listing.stunt}.`);
  if (listing.live) parts.push('Live: it runs as long as it runs.');
  if (listing.preempted.length) parts.push(`Preempted: ${listing.preempted.join(', ')}.`);
  return parts.join(' ');
}
