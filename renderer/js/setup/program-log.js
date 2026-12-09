// A channel's SCHEDULE › LOG (docs/design/20 Part D, phase 9): the PROGRAM LOG, the resolved hour second by
// second like a station's printed log, from core/program-log.js. ‹ and › step a span at a time from the
// hour on now; the span is an hour, three hours or the broadcast day; COPY AS TEXT puts the printed form
// on the clipboard. Read-only: it changes nothing.
import { S, viewNow } from '../core/state.js';
import { logText, programLog } from '../core/program-log.js';
import { Button } from '../ui/button.js';
import { h } from '../ui/kit-core.js';
import { flashMessage } from '../playback/power.js';

const HOUR = 3600000;
// The spans the log can show, in hours.
const SPANS = [[1, '1 hour'], [3, '3 hours'], [24, 'The broadcast day']];
// Where each channel's log is looking, kept across redraws: `{ fromMs, hours }`.
const views = new Map();

/**
 * The top of the hour an instant is in.
 * @param {number} ms The instant.
 * @returns {number} The hour's start.
 */
function hourOf(ms) {
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

/**
 * Draws the LOG view into a panel.
 * @param {object} chIn The channel (re-read from S.config on every redraw).
 * @param {HTMLElement} panelEl Where to draw.
 */
export function buildProgramLogPanel(chIn, panelEl) {
  const number = chIn.number;
  if (!views.has(number)) views.set(number, { fromMs: hourOf(viewNow()), hours: 1 });
  const draw = () => {
    const ch = (S.config.channels || []).find((c) => c.number === number) || chIn;
    const view = views.get(number);
    const clock24 = !!(S.config.display && S.config.display.clock24);
    const toMs = view.fromMs + view.hours * HOUR;
    const { rows, truncated } = programLog(ch, view.fromMs, toMs);
    panelEl.replaceChildren();
    panelEl.appendChild(h('p', { className: 'panel-status', text: 'What this channel airs, second by second: each program and where it came from, its parts, and every break with why each spot is in it.' }));

    const when = new Date(view.fromMs);
    const label = `${when.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: !clock24 })}`;
    const span = h('select', { attrs: { id: `log-${number}-span`, 'aria-label': 'How much of the log' } });
    SPANS.forEach(([n, text]) => span.appendChild(new Option(text, String(n))));
    span.value = String(view.hours);
    span.addEventListener('change', () => {
      const hours = Number(span.value);
      // The broadcast day starts at 6 a.m.
      const fromMs = hours === 24 ? (() => { const d = new Date(view.fromMs); if (d.getHours() < 6) d.setDate(d.getDate() - 1); d.setHours(6, 0, 0, 0); return d.getTime(); })() : view.fromMs;
      views.set(number, { fromMs, hours });
      draw();
    });
    const step = (dir) => { views.set(number, { ...view, fromMs: view.fromMs + dir * view.hours * HOUR }); draw(); };
    panelEl.appendChild(h('div', { className: 'program-log-bar', attrs: { 'data-nav-zone': 'program-log-bar' } },
      Button({ label: '‹', variant: 'quiet', attrs: { 'aria-label': 'Earlier' }, onPress: () => step(-1) }),
      h('strong', { className: 'program-log-when', text: label }),
      Button({ label: '›', variant: 'quiet', attrs: { 'aria-label': 'Later' }, onPress: () => step(1) }),
      span,
      Button({ label: 'NOW', variant: 'quiet', onPress: () => { views.set(number, { fromMs: hourOf(viewNow()), hours: view.hours }); draw(); } }),
      Button({
        label: 'COPY AS TEXT', variant: 'quiet',
        onPress: async () => {
          try {
            await navigator.clipboard.writeText(logText(ch, rows, { clock24 }));
            flashMessage('LOG COPIED');
          } catch (e) {
            flashMessage('COULD NOT COPY THE LOG');
          }
        },
      })));

    const table = h('table', { className: 'program-log', attrs: { 'aria-label': `CH ${number} program log` } });
    table.appendChild(h('thead', {}, h('tr', {}, ...['TIME', 'LENGTH', 'WHAT', 'DETAIL', 'WHY'].map((t) => h('th', { attrs: { scope: 'col' }, text: t })))));
    const body = h('tbody');
    const fmt = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: !clock24 });
    const len = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    const now = viewNow();
    rows.forEach((r) => {
      const tr = h('tr', { className: `program-log-${r.kind}${r.startMs <= now && r.endMs > now && r.kind !== 'break' ? ' is-now' : ''}` },
        h('td', { text: fmt(r.startMs) }), h('td', { text: len(r.endMs - r.startMs) }), h('td', { className: 'program-log-title', text: r.title }),
        h('td', { text: r.detail }), h('td', { className: 'program-log-why', text: r.reason }));
      body.appendChild(tr);
    });
    if (!rows.length) body.appendChild(h('tr', {}, h('td', { attrs: { colspan: '5' }, text: 'Nothing airs in this span.' })));
    table.appendChild(body);
    panelEl.appendChild(table);
    if (truncated) panelEl.appendChild(h('p', { className: 'panel-status', text: 'The log is cut short here; pick a shorter span.' }));
  };
  draw();
}
