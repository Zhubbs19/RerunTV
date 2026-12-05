// setup › LIBRARY › IMPORT: the shows show memory remembers (docs/design/20 C12.1), and teaching one.
//
// - The list: each show with what it knows (episodes, its theme, credits music and sting, its picture,
//   whether somebody taught it), DETAILS for everything it remembers, FORGET by part or whole, EXPORT
//   (an .rtvshow file: signatures, marks and names, never folders or media) and IMPORT A SHOW.
// - Teaching (C12.1 "Teaching it a new show"): one file of the show in the one marks editor
//   (setup/marks-editor.js, C13.4), the title sequence and credits that matching found on its marks lane
//   and a second story as a split, to confirm, move, drop or add. Saving takes the show's signatures from
//   those stretches and lists the show's other files that don't match the pattern, with the reason.
// The host does the reading and the storing (main/library/service.js); this file asks and shows.
import { basename, formatDuration, plural } from '../core/util.js';
import { Button } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { keptCuts, marksOf, modelFromPieces } from '../library/splice-plan.js';
import { alertDialog } from './dialogs.js';
import { runAsJob } from '../library/jobs.js';
import { openMarksEditor } from './marks-editor.js';
import { beginTask } from './tasks.js';
import { call } from './library.js';
import { safeApi } from './util.js';
import { localPathOf } from '../library/local-metadata.js';

const PARTS = [
  ['sound', 'its sound and picture'], ['episodes', 'its episodes'], ['marks', 'its marks'], ['naming', 'its folders'], ['corrections', 'your corrections'],
];

const M = { open: null, details: new Map(), teach: null };

/**
 * A remembered show's line: what it knows, in a few words.
 * @param {object} show A summary from 'listShows'.
 * @returns {string} The line.
 */
function showLine(show) {
  const bits = [plural(show.episodes, 'episode')];
  if (show.intro) bits.push('its theme');
  if (show.credits) bits.push('its credits music');
  if (show.stories === 2) bits.push('two stories a file');
  if (show.picture) bits.push('its titles’ picture');
  if (show.taught) bits.push('taught');
  return `${show.name} · ${bits.join(' · ')}`;
}

/**
 * Seconds as m:ss, or a dash.
 * @param {?number} s Seconds.
 * @returns {string} The time.
 */
function time(s) {
  return Number.isFinite(Number(s)) ? formatDuration(Number(s)) : '—';
}

/**
 * Everything one show remembers, with FORGET for each part.
 * @param {object} d Details from 'getShow'.
 * @param {Function} onChange Called after a part is forgotten.
 * @returns {HTMLElement} The block.
 */
function detailsBlock(d, onChange) {
  const lines = [];
  const m = d.marks || {};
  lines.push(`Title sequence: ${d.sound.intro ? `${d.sound.intro} s of its theme` : 'not known'}${m.introStartS != null ? `, usually from ${time(m.introStartS)} for ${Math.round(m.introLengthS || 0)} s` : ''}.`);
  lines.push(`End credits: ${d.sound.credits ? `${d.sound.credits} s of their music` : 'not known'}${m.creditsFromEndS != null ? `, usually ${Math.round(m.creditsFromEndS)} s before the end` : ''}.`);
  lines.push(d.stories === 2 ? `Two stories a file${d.sound.sting ? ', with the sting before the second' : ''}.` : 'One story a file.');
  lines.push(d.picture ? 'Its title sequence’s picture is known, so a copy with other sound is still recognised.' : 'Its title sequence’s picture isn’t known yet.');
  if (d.taught) lines.push(`Taught from ${d.taught.file}.`);
  if (d.aliases.length) lines.push(`Folders it came in: ${d.aliases.join(', ')}.`);
  const eps = d.episodeList.slice(0, 12).map((e) => `${e.season != null ? `${e.season}x${e.episode}` : (e.file || '?')}${e.title ? ` ${e.title}` : ''}`);
  if (eps.length) lines.push(`Episodes: ${eps.join(' · ')}${d.episodeList.length > 12 ? ` and ${d.episodeList.length - 12} more` : ''}.`);
  const fixes = d.corrections.map((c) => (c.kind === 'name' ? `“${c.from}” is this show` : `${c.file} isn’t this show`));
  if (fixes.length) lines.push(`Your corrections: ${fixes.join('; ')}.`);
  const block = h('div', { className: 'show-memory-details' }, ...lines.map((text) => h('p', { className: 'library-reason', text })));
  block.appendChild(h('div', { className: 'library-actions' }, ...PARTS.map(([part, label]) => Button({
    label: `FORGET ${label.toUpperCase()}`,
    variant: 'quiet',
    onPress: async () => {
      await call('forgetShow', { id: d.id, part });
      // Stays open, showing what it remembers now.
      try { M.details.set(d.id, await call('getShow', { id: d.id })); } catch (e) { M.details.delete(d.id); M.open = null; }
      onChange();
    },
  }))));
  return block;
}

/**
 * Draws the shows show memory remembers.
 * @param {HTMLElement} root Where to draw.
 * @param {object} opts Options.
 * @param {Array<object>} opts.shows Summaries from 'listShows'.
 * @param {Function} opts.onChange Called when the list changed (refetch and redraw).
 * @param {Function} opts.redraw Redraws without refetching.
 */
export function renderShowMemory(root, { shows, onChange, redraw }) {
  root.appendChild(h('div', { className: 'import-step-head' }, h('strong', { text: 'Shows it remembers' }),
    h('span', { className: 'library-reason', text: ' Their sound, picture and names, so the next file of each is recognised whatever it’s called. Kept on this computer.' })));
  if (!shows.length) root.appendChild(h('p', { className: 'library-reason', text: 'None yet. Each series an import accepts is learned, or teach one from its files.' }));
  shows.forEach((show) => {
    const open = M.open === show.id;
    root.appendChild(h('div', { className: 'import-row', attrs: { 'data-nav-zone': 'import-shows' } },
      h('span', { text: showLine(show) }),
      Button({
        label: open ? 'HIDE' : 'DETAILS',
        onPress: async () => {
          M.open = open ? null : show.id;
          if (M.open && !M.details.has(show.id)) {
            try { M.details.set(show.id, await call('getShow', { id: show.id })); } catch (e) { alertDialog(e.message); M.open = null; }
          }
          redraw();
        },
      }),
      Button({
        label: 'EXPORT',
        onPress: async () => {
          const data = await call('exportShow', { id: show.id });
          await safeApi('Saving the show', () => window.api.exportConfig(data, `${show.id}.rtvshow`));
        },
      }),
      Button({
        label: 'FORGET', variant: 'danger',
        onPress: async () => {
          await call('forgetShow', { id: show.id });
          M.details.delete(show.id);
          onChange();
        },
      })));
    if (open && M.details.has(show.id)) root.appendChild(detailsBlock(M.details.get(show.id), onChange));
    else if (open) call('getShow', { id: show.id }).then((d) => { M.details.set(show.id, d); redraw(); }).catch(() => { M.open = null; redraw(); });
  });
  root.appendChild(h('div', { className: 'library-actions' }, Button({
    label: 'IMPORT A SHOW…',
    onPress: async () => {
      const data = await safeApi('Opening the show file', () => window.api.importConfig());
      if (!data) return;
      try {
        await call('importShow', { data });
      } catch (e) {
        alertDialog(e.message);
      }
      onChange();
    },
  })));
}

// ---------- Teaching a show ----------

/**
 * Starts teaching a show from its files: compares a few of them for the marks to confirm.
 * @param {string} name The show's name.
 * @param {Array<object>} items Its library items (in episode order).
 * @param {Function} redraw Redraws the page.
 * @returns {Promise<void>}
 */
export async function startTeaching(name, items, redraw) {
  const refs = items.map((item) => localPathOf(item.ref)).filter(Boolean);
  if (!refs.length) return;
  const task = beginTask(`LISTENING TO ${name.toUpperCase()}…`);
  try {
    const { results, available } = await runAsJob({ kind: 'analysis', label: `Read ${name} to teach it`, status: `Comparing ${plural(Math.min(6, refs.length), 'file')}…` },
      () => call('sampleShow', { refs: refs.slice(0, 6) }));
    if (available === false) { alertDialog('Shows can’t be taught without ffmpeg (SYSTEM › ffmpeg).'); return; }
    const ref = refs[0];
    const found = (results && results[ref]) || { marks: {}, duration: 0 };
    const mk = found.marks || {};
    M.teach = {
      name, ref, refs, duration: found.duration, result: null, model: null, host: null, editor: null,
      found: { intro: mk.intro || null, credits: mk.credits || null },
      intro: mk.intro ? [mk.intro.startS, mk.intro.endS] : ['', ''],
      credits: mk.credits ? [mk.credits.startS, mk.credits.endS] : ['', ''],
      story2: mk.story2 ? mk.story2.atS : '',
    };
  } catch (e) {
    alertDialog(e.message);
  } finally {
    task.end();
    redraw();
  }
}

/**
 * Whether a show is being taught now.
 * @param {string} name The show's name.
 * @returns {boolean} True while its teaching panel is open.
 */
export function teaching(name) {
  return !!(M.teach && M.teach.name === name);
}

/**
 * The teaching model: the sample file as one piece (two stories when a second one was found), with the
 * title sequence and credits on the marks lane, from where matching found them and how sure it was.
 * @param {object} t The teaching state (`M.teach`).
 * @returns {object} A splice-plan.js model.
 */
export function teachModel(t) {
  const marks = [['intro', t.intro, t.found.intro], ['credits', t.credits, t.found.credits]]
    .filter(([, [a, b]]) => a !== '' && b !== '' && Number(b) > Number(a))
    .map(([kind, [a, b], found]) => ({ kind, startS: Number(a), endS: Number(b), source: 'series', confidence: found && found.confidence != null ? found.confidence : 0.5 }));
  const ends = marks.map((m) => m.endS);
  const duration = Number(t.duration) > 0 ? Number(t.duration) : Math.max(60, ...ends, Number(t.story2) || 0) + 60;
  const s2 = Number(t.story2);
  const pieces = t.story2 !== '' && s2 > 0 && s2 < duration
    ? [{ startS: 0, endS: s2, type: 'story' }, { startS: s2, endS: duration, type: 'story' }]
    : [{ startS: 0, endS: duration, type: 'episode' }];
  return modelFromPieces({ sourcePath: t.ref, duration, pieces, marks });
}

/**
 * What the editor says to teach: the first kept title sequence and credits, and the second story at the
 * first kept split. Also written back to the teaching state, so a redraw shows the same.
 * @param {object} t The teaching state (`M.teach`), its `intro`, `credits` and `story2` updated.
 * @param {object} model The editor's model.
 * @returns {object} `{ intro?, credits?, story2 }` as 'teachShow' takes them.
 */
export function teachMarksOf(t, model) {
  const marks = {};
  ['intro', 'credits'].forEach((kind) => {
    const m = marksOf(model).find((x) => x.kind === kind && x.endS != null);
    t[kind] = m ? [m.startS, m.endS] : ['', ''];
    if (m) marks[kind] = { startS: m.startS, endS: m.endS };
  });
  const cut = keptCuts(model)[0];
  t.story2 = cut ? cut.at : '';
  marks.story2 = cut ? { atS: cut.at } : null;
  return marks;
}

/**
 * Opens the marks editor on the sample file, with SAVE WHAT IT LEARNED and CLOSE.
 * @param {object} t The teaching state (`M.teach`), with `model` and `host`.
 * @param {Function} redraw Redraws the page.
 * @param {Function} onTaught Called after saving (to refresh the shows).
 * @returns {object} The editor's handle.
 */
function openTeachEditor(t, redraw, onTaught) {
  const status = h('span', { className: 'library-reason' });
  return openMarksEditor(t.host, t.model, {
    idPrefix: 'teach',
    toUrl: (p) => (window.api && typeof window.api.toFileUrl === 'function' ? window.api.toFileUrl(p) : ''),
    markKinds: ['intro', 'credits'],
    piecesList: false,
    summary: () => `Teaching ${t.name} from ${basename(t.ref)}. Move the title sequence and end credits to where they start and end (add one it missed), and SPLIT HERE where a second story starts; the rest of its files are compared with this one.`,
    actions: () => [
      Button({
        label: 'SAVE WHAT IT LEARNED', variant: 'primary',
        onPress: async () => {
          const marks = teachMarksOf(t, t.model);
          const task = beginTask(`LEARNING ${t.name.toUpperCase()}…`);
          try {
            t.result = await runAsJob({ kind: 'analysis', label: `Learn ${t.name}`, status: `Checking ${plural(t.refs.length, 'file')} against it…` },
              () => call('teachShow', { name: t.name, ref: t.ref, marks, entries: t.refs.map((ref) => ({ ref })) }));
            onTaught();
          } catch (e) {
            status.textContent = ` ${e.message}`;
          } finally {
            task.end();
            redraw();
          }
        },
      }),
      Button({ label: 'CLOSE', onPress: () => { t.editor?.video()?.pause(); M.teach = null; redraw(); } }),
      status,
    ],
  });
}

/**
 * The teaching panel: the sample file in the marks editor, then what the rest of the show's files did.
 * @param {HTMLElement} root Where to draw.
 * @param {Function} redraw Redraws the page.
 * @param {Function} onTaught Called after saving (to refresh the shows).
 */
export function renderTeach(root, redraw, onTaught) {
  const t = M.teach;
  if (!t) return;
  const panel = h('div', { className: 'show-teach', attrs: { 'data-nav-zone': 'import-teach' } });
  // The model and the editor outlive a redraw of the page: the same editor is moved into the new panel,
  // so an edit in progress, the player and the selection carry on.
  t.model = t.model || teachModel(t);
  if (t.host) {
    panel.appendChild(t.host);
    t.editor.render();
  } else {
    t.host = h('div', { className: 'show-teach-editor' });
    panel.appendChild(t.host);
    t.editor = openTeachEditor(t, redraw, onTaught);
  }
  if (t.result) {
    const miss = t.result.mismatches || [];
    panel.appendChild(h('p', { className: 'panel-status library-note', attrs: { role: 'status' },
      text: miss.length ? `Remembered. ${plural(miss.length, 'file')} didn’t match the pattern:` : `Remembered. Every other file of ${t.name} matches.` }));
    miss.forEach((x) => panel.appendChild(h('p', { className: 'library-reason', text: `${basename(x.ref)}: ${x.reason}.` })));
  }
  root.appendChild(panel);
}

export const __test = { M };
