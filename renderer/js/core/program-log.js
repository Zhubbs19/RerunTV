// The PROGRAM LOG (docs/design/20 Part D, phase 9): a channel's resolved schedule for a span, second by
// second, the way a station's printed log read. Each program is listed with where it came from (a grid slot
// and its format, a block, an exception, the loop), cut into its parts by the breaks inside it; each break
// lists its spots in order with why each one is there (handpicked, its traffic fields, swapped by traffic for
// separation or a flight, unsold time, generated).
//
// Pure: a function of (channel, span) over the same resolvers playback uses (querySchedule,
// breakEntriesInWindow, resolveBreakAt), so the log says exactly what airs. Air Check reads the same
// reasons (`spotReason`, `sourceOf`).
import { querySchedule } from './schedule-query.js';
import { breakEntriesInWindow, resolveBreakAt } from './interstitials.js';
import { adAirs, airsLabel } from './ad-weights.js';
import { getDisplayTitle } from './util.js';

// The most rows one log returns (a day of a busy channel is a few thousand).
const MAX_ROWS = 4000;
// The types a break's segment can be, as the log names them.
const SPOT_LABELS = {
  commercial: 'Commercial', bumper: 'Bumper', adBreakIn: 'Bump-in', adBreakOut: 'Bump-out', channelId: 'Station ID',
  stationId: 'Station ID', upNext: 'Up next', promo: 'Promo', trivia: 'Trivia', psa: 'PSA', ident: 'Station ID',
  fitPlaceholder: 'Unfilled',
};

/**
 * Where a program came from, as the log and Air Check say it.
 * @param {?object} block The schedule entry's block (a grid slot's or an exception's stand-in, a block, or null).
 * @returns {{kind: string, name: ?string, format: ?string}} `kind` is 'slot', 'special', 'marathon', 'preempt',
 *   'block' or 'loop'.
 */
export function sourceOf(block) {
  if (!block) return { kind: 'loop', name: null, format: null };
  const format = block.programFit && block.programFit.format ? block.programFit.format : null;
  if (block.exception) return { kind: block.exception.kind, name: block.label || null, format };
  if (block.grid) return { kind: 'slot', name: block.label || null, format };
  return { kind: 'block', name: block.name || block.label || block.id || null, format: null };
}

/**
 * Why a spot is in its break, in a few words.
 * @param {object} seg A break segment (`{ type, entry, traffic? }`).
 * @param {?object} ch The channel.
 * @param {?object} block The block airing (for its own ad weights).
 * @returns {string} The reason.
 */
export function spotReason(seg, ch, block) {
  const entry = seg && seg.entry;
  if (seg && seg.type === 'fitPlaceholder') return 'unfilled: nothing in the pool fits this length';
  if (!entry) return seg && seg.type ? 'break shape' : '';
  if (entry.generated) return seg.type === 'commercial' && entry.kind === 'promo' ? 'generated network promo' : 'generated';
  if (seg.traffic === 'swapped') return 'traffic: swapped in for separation or a flight';
  if (seg.traffic === 'unsold:psa') return 'unsold time: PSA';
  if (seg.traffic === 'unsold:promo') return 'unsold time: network promo';
  const parts = [];
  if (seg.type === 'commercial') {
    const airs = adAirs(entry, ch, block);
    if (airs.lead) parts.push(`handpicked${airs.layer !== 'pool' ? ` (${airs.layer})` : ''}`);
    else if (airs.airs && airs.airs !== 'normal') parts.push(`airs ${String(airsLabel(airs.airs)).toLowerCase()}`);
    if (entry.advertiser) parts.push(entry.advertiser);
    if (entry.category) parts.push(entry.category);
    if (entry.flight && (entry.flight.from || entry.flight.to)) parts.push(`flight ${entry.flight.from || '…'} to ${entry.flight.to || '…'}`);
    if (Array.isArray(entry.dayparts) && entry.dayparts.length) parts.push(`dayparts ${entry.dayparts.join(', ')}`);
    if (entry.position && entry.position !== 'any') parts.push(`booked ${entry.position}`);
    if (!parts.length) parts.push('rotation');
  } else {
    parts.push('break shape');
  }
  return parts.join(' · ');
}

/**
 * A pool entry's name for the log.
 * @param {?object} entry The entry.
 * @returns {string} The name.
 */
function entryName(entry) {
  if (!entry) return 'Untitled';
  if (entry.name || entry.title) return String(entry.name || entry.title);
  if (entry.file && entry.file.path) return getDisplayTitle(entry.file);
  if (entry.generated) return entry.kind === 'promo' ? 'Network promo' : 'Generated';
  return entry.text ? String(entry.text).slice(0, 60) : entry.id || '';
}

/**
 * The log for a span: one row per program, part, break and spot, in time order.
 * @param {object} ch The channel.
 * @param {number} fromMs Start.
 * @param {number} toMs End.
 * @returns {{rows: Array<object>, truncated: boolean}} Rows `{ startMs, endMs, kind, title, detail, reason }`
 *   where kind is 'program', 'part', 'break', 'spot' or 'offair'.
 */
export function programLog(ch, fromMs, toMs) {
  const rows = [];
  const sched = querySchedule(ch, fromMs, toMs, { breaks: false, offAir: true });
  const breaks = breakEntriesInWindow(ch, fromMs, toMs);
  sched.offAir.forEach((r) => rows.push({ startMs: r.start, endMs: r.end, kind: 'offair', title: 'Off the air', detail: '', reason: 'broadcast hours' }));
  sched.programs.forEach((p) => {
    const src = sourceOf(p.block);
    const file = p.file || {};
    const own = getDisplayTitle(file);
    const title = src.name && (src.kind === 'slot' || src.kind === 'special' || src.kind === 'marathon') ? src.name : own;
    const detail = [title !== own ? own : null, file.gridNew ? 'NEW' : null].filter(Boolean).join(' · ');
    const from = [src.kind === 'loop' ? 'the channel’s loop' : `${src.kind}${src.name && title !== src.name ? ` “${src.name}”` : ''}`, src.format ? `format ${src.format}` : null].filter(Boolean).join(', ');
    rows.push({ startMs: p.start, endMs: p.end, kind: 'program', title, detail, reason: from });
    // The parts between the breaks inside it.
    const inside = breaks.filter((b) => b.start >= p.start && b.end <= p.end + 1000).sort((a, b) => a.start - b.start);
    let cursor = Math.max(p.start, fromMs);
    let part = 1;
    inside.forEach((b) => {
      if (b.start - cursor >= 1000) rows.push({ startMs: cursor, endMs: b.start, kind: 'part', title: `Part ${part++}`, detail: '', reason: '' });
      cursor = Math.max(cursor, b.end);
    });
    const end = Math.min(p.end, toMs);
    if (inside.length && end - cursor >= 1000) rows.push({ startMs: cursor, endMs: end, kind: 'part', title: `Part ${part}`, detail: '', reason: '' });
  });
  breaks.forEach((b) => {
    const kind = b.breakType === 'fitPlaceholder' ? 'commercial' : b.breakType;
    rows.push({ startMs: b.start, endMs: b.end, kind: 'break', title: `${SPOT_LABELS[kind] || kind} break`, detail: `${Math.round((b.end - b.start) / 1000)} s`, reason: '' });
    // The block airing round it, for its own ad weights.
    const around = sched.programs.find((p) => p.start <= b.start && p.end > b.start);
    const block = around && around.block && !around.block.grid ? around.block : null;
    let t = b.start;
    let guard = 0;
    while (t < b.end && guard < 80) {
      guard += 1;
      // A break's listed start can sit a few ms before its first spot (float noise in the plan): nudge in.
      const seg = resolveBreakAt(ch, t) || resolveBreakAt(ch, t + 50) || resolveBreakAt(ch, t + 1000);
      if (!seg || !(seg.windowEnd > t)) break;
      rows.push({
        startMs: Math.max(seg.windowStart, b.start), endMs: Math.min(seg.windowEnd, b.end), kind: 'spot',
        title: seg.type === 'fitPlaceholder' ? 'Unfilled time' : entryName(seg.entry), detail: SPOT_LABELS[seg.type] || seg.type || '', reason: spotReason(seg, ch, block),
      });
      t = seg.windowEnd;
    }
  });
  const order = { offair: 0, program: 1, part: 2, break: 3, spot: 4 };
  rows.sort((a, b) => a.startMs - b.startMs || order[a.kind] - order[b.kind]);
  const truncated = rows.length > MAX_ROWS;
  return { rows: truncated ? rows.slice(0, MAX_ROWS) : rows, truncated };
}

/**
 * The log as plain text, one line per row, like a printed log: time, length, kind, title, detail, reason.
 * @param {object} ch The channel.
 * @param {Array<object>} rows programLog rows.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.clock24=true] A 24-hour clock.
 * @returns {string} The text.
 */
export function logText(ch, rows, { clock24 = true } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const time = (ms) => {
    const d = new Date(ms);
    if (clock24) return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const h = d.getHours() % 12 || 12;
    return `${String(h).padStart(2, ' ')}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${d.getHours() < 12 ? 'a' : 'p'}`;
  };
  const len = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
  const indent = { offair: '', program: '', part: '  ', break: '  ', spot: '    ' };
  const head = `PROGRAM LOG · CH ${ch.number}${ch.name ? ` ${ch.name}` : ''}`;
  const lines = rows.map((r) => `${time(r.startMs)} ${len(r.endMs - r.startMs).padStart(6, ' ')}  ${indent[r.kind] || ''}${r.title}`
    + `${r.detail ? ` [${r.detail}]` : ''}${r.reason ? ` (${r.reason})` : ''}`);
  return [head, '', ...lines].join('\n');
}
