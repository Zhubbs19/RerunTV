// PROGRAMMING > AIR CHECK — a QA surface over the real pure resolvers. It
// does not simulate a second schedule; every line comes from the same
// functions live playback and the guide use.
import { previewOnTv } from '../app.js';
import { getChannel, sortedChannels } from '../core/channels.js';
import { explainAt } from '../core/schedule-query.js';
import { S, viewNow } from '../core/state.js';
import { getDisplayTitle, toDatetimeLocalValue } from '../core/util.js';
import { adAirs, airsLabel } from '../core/ad-weights.js';
import { settingFor } from '../core/settings-registry.js';
import { formatById } from '../core/formats.js';

const channelEl = document.getElementById('aircheck-channel');
const datetimeEl = document.getElementById('aircheck-datetime');
const nowBtn = document.getElementById('aircheck-now');
const prevBtn = document.getElementById('aircheck-prev');
const nextBtn = document.getElementById('aircheck-next');
const runBtn = document.getElementById('aircheck-run');
const summaryEl = document.getElementById('aircheck-summary');
const poolEl = document.getElementById('aircheck-pool-entry');
const forceBtn = document.getElementById('aircheck-force');

/**
 * Reads the chosen moment from the date-time field, falling back to the viewed time.
 * @returns {number} The moment in epoch milliseconds.
 */
function chosenTime() {
  const value = new Date(datetimeEl.value).getTime();
  return Number.isFinite(value) ? value : viewNow();
}

/**
 * A flow/preset by its NAME where it has one — the resolver key only carries
 * the generated id (preset:preset-mtg…), which told nobody which one matched.
 * @param {string} kind The interstitials collection: 'flows' or 'presets'.
 * @param {string} id The flow or preset id.
 * @returns {string} The quoted name, or the id when it has none.
 */
function interstitialName(kind, id) {
  const list = (S.config.interstitials && S.config.interstitials[kind]) || [];
  const found = list.find((item) => item.id === id);
  return found && found.name ? `"${found.name}"` : id;
}

/**
 * Explains in a sentence why an ad policy is the active one.
 * @param {object} active The `resolveActiveCommercials` result (its `key` names the match).
 * @returns {string} The explanation shown on the AD POLICY row.
 */
export function reasonForCommercials(active) {
  if (active.key === 'disabled') return 'Channel ads are disabled.';
  if (typeof active.key === 'string' && active.key.startsWith('flow:')) return `Matched show/ad flow ${interstitialName('flows', active.key.slice(5))}.`;
  if (typeof active.key === 'string' && active.key.startsWith('preset:')) return `Matched tagged-content preset ${interstitialName('presets', active.key.slice(7))}.`;
  if (active.key !== -1) return `Matched block override ${active.key}.`;
  return 'Using the channel/global fallback cadence.';
}

/**
 * explainAt (schedule-query.js) is the shared per-instant resolution; the
 * names below are this console's own, kept so its rows read as before.
 * @param {object} ch The channel config.
 * @param {number} atMs The instant to inspect, in epoch milliseconds.
 * @returns {object} `{ source, pos, activeCommercials, resolvedBreak, slot, onAir }`.
 */
function inspect(ch, atMs) {
  const info = explainAt(ch, atMs);
  return {
    source: info.source, pos: info.position, activeCommercials: info.commercials,
    resolvedBreak: info.break, slot: info.slot, onAir: info.onAir,
  };
}

/**
 * Builds a string that changes whenever what airs at an instant changes (on air, source, file, ad policy, break).
 * @param {object} ch The channel config.
 * @param {number} atMs The instant, in epoch milliseconds.
 * @returns {string} The pipe-joined signature.
 */
function signature(ch, atMs) {
  const info = inspect(ch, atMs);
  return [
    info.onAir ? 'on' : 'off', info.source.key,
    info.pos ? info.pos.file.path : 'none',
    info.activeCommercials.key,
    info.resolvedBreak ? `${info.resolvedBreak.type}:${info.resolvedBreak.entry && info.resolvedBreak.entry.id}` : 'content',
  ].join('|');
}

// Scans in coarse steps, then refines to the second inside the step where the
// signature first changed — the old second-by-second walk was up to 129,600
// synchronous resolutions. A time budget bails out (returns null) instead of
// freezing the setup screen on a channel that never changes. A change that
// appears and disappears again inside one coarse step can be stepped over; the
// console is interactive QA, not a hot path.
const BOUNDARY_COARSE_MS = 30 * 1000;
const BOUNDARY_SCAN_LIMIT_MS = 36 * 3600 * 1000;
const BOUNDARY_BUDGET_MS = 1500;
/**
 * Finds the next moment, before or after `fromMs`, at which the signature changes.
 * @param {object} ch The channel config.
 * @param {number} fromMs Where to start scanning, in epoch milliseconds.
 * @param {number} direction Negative to scan backward, otherwise forward.
 * @returns {?number} The boundary in epoch milliseconds, or null if none was found in time.
 */
function adjacentBoundary(ch, fromMs, direction) {
  const initial = signature(ch, fromMs);
  const dir = direction < 0 ? -1 : 1;
  const startedAt = Date.now();
  let prev = fromMs;
  for (let offset = BOUNDARY_COARSE_MS; offset <= BOUNDARY_SCAN_LIMIT_MS; offset += BOUNDARY_COARSE_MS) {
    if (Date.now() - startedAt > BOUNDARY_BUDGET_MS) return null;
    const at = fromMs + dir * offset;
    if (signature(ch, at) !== initial) {
      // Refine: first whole second after `prev` (in the scan direction) that differs.
      for (let s = 1000; s <= BOUNDARY_COARSE_MS; s += 1000) {
        const probe = prev + dir * s;
        if (signature(ch, probe) !== initial) return probe;
      }
      return at;
    }
    prev = at;
  }
  return null;
}

/**
 * Lists the ad-pool entries whose channel and block affinity allow them here.
 * @param {object} ch The channel config.
 * @param {?object} block The active block, or null for the default lineup.
 * @returns {Array<object>} Eligible pool entries.
 */
function eligiblePool(ch, block) {
  return ((S.config.interstitials && S.config.interstitials.pool) || []).filter((entry) =>
    (entry.channelAffinity === 'any' || entry.channelAffinity === ch.number) &&
    (entry.blockAffinity == null || (block && entry.blockAffinity === block.id)));
}

/**
 * Refills the force-preview entry picker, keeping the previous choice when it is still eligible.
 * @param {object} ch The channel config.
 * @param {?object} block The active block, or null.
 */
function renderPool(ch, block) {
  const previous = poolEl.value;
  poolEl.innerHTML = '<option value="">— choose an eligible entry —</option>';
  eligiblePool(ch, block).forEach((entry) => {
    const option = document.createElement('option');
    option.value = entry.id;
    const file = (entry.file && entry.file.path) || (entry.bgFile && entry.bgFile.path);
    option.textContent = `${String(entry.type || 'item').toUpperCase()} — ${entry.text || (file ? file.split(/[\\/]/).pop() : entry.id)}`;
    poolEl.appendChild(option);
  });
  if (Array.from(poolEl.options).some((option) => option.value === previous)) poolEl.value = previous;
  forceBtn.disabled = !poolEl.value;
}

/**
 * m:ss for a length in ms.
 * @param {number} ms The length.
 * @returns {string} e.g. "2:05".
 */
function mmss(ms) {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * How the break on screen is filled (docs/design/19 §14): its length, the spots in it, and what
 * isn't an ad (a generated promo, a placeholder card); plus how often the airing ad airs here and
 * where that was set (§14.1).
 * @param {object} ch The channel.
 * @param {?object} block The block airing, or null.
 * @param {object} brk The resolved break (resolveBreakAt).
 * @param {?object} [source] The source airing (for its format, on a fitted channel).
 * @param {?object} [pos] The position in it (which break of the slot this is).
 * @returns {?Array<string>} [value, detail] for the row, or null for a break with no segments.
 */
export function describeBreakFill(ch, block, brk, source = null, pos = null) {
  const segs = brk.segments || [];
  if (!segs.length) return null;
  const start = brk.breakStart != null ? brk.breakStart : (brk.fitBreakStart != null ? brk.fitBreakStart : segs[0].windowStart);
  const end = brk.breakEnd != null ? brk.breakEnd : (brk.fitBreakEnd != null ? brk.fitBreakEnd : segs[segs.length - 1].windowEnd);
  const ads = segs.filter((sg) => sg.type === 'commercial' && sg.entry && !sg.entry.generated);
  const generatedMs = segs.filter((sg) => sg.entry && sg.entry.generated && sg.type === 'commercial').reduce((n, sg) => n + (sg.windowEnd - sg.windowStart), 0);
  const placeholderMs = segs.filter((sg) => sg.type === 'fitPlaceholder').reduce((n, sg) => n + (sg.windowEnd - sg.windowStart), 0);
  const extras = [];
  if (generatedMs) extras.push(`${mmss(generatedMs)} generated promo`);
  if (placeholderMs) extras.push(`${mmss(placeholderMs)} placeholder`);
  const localMs = segs.filter((sg) => sg.local).reduce((n, sg) => n + (sg.windowEnd - sg.windowStart), 0);
  const value = `${mmss(end - start)} · ${ads.length} spot${ads.length === 1 ? '' : 's'}${extras.length ? ` + ${extras.join(' + ')}` : ', exact'}${localMs ? ` · ${mmss(localMs)} local` : ''}`;
  const parts = [];
  // On a fitted channel with a format: which format, and which of the slot's breaks this is.
  const format = source && source.fit && source.fit.format ? formatById(source.fit.format, S.config) : null;
  if (format && pos && pos.file && pos.file.fit && pos.fitAt && pos.fitAt.kind === 'break') {
    const count = pos.file.fit.segments.filter((sg) => sg.kind === 'break').length;
    const which = pos.file.fit.segments.filter((sg) => sg.kind === 'break').findIndex((sg) => sg.index === pos.fitAt.index) + 1;
    parts.push(`${format.label}: break ${which} of ${count}${pos.fitAt.stationId ? ', with the station ID' : ''}.`);
  }
  if (brk.entry && brk.type === 'commercial' && !brk.entry.generated) {
    const use = settingFor('commercials-weights', { ch, block, config: S.config }) !== false;
    const a = adAirs(brk.entry, ch, block, use);
    const where = { block: 'set on this block', channel: 'set on this channel', pool: 'the pool’s setting', off: 'AIRS is off here' }[a.layer];
    parts.push(`This ad airs ${a.airs === 'custom' ? `×${a.weight}` : airsLabel(a.airs).toLowerCase()} (${where}).`);
  }
  if (settingFor('commercials-exact-fill', { ch, block, config: S.config }) === false) parts.push('Exact fill is off here.');
  return [value, parts.join(' ') || 'Every spot in the break, from its first second to its last.'];
}

/**
 * Resolves the chosen channel at the chosen moment and shows one row per resolver stage.
 */
function render() {
  const ch = getChannel(Number(channelEl.value));
  if (!ch) { summaryEl.textContent = 'Choose a channel.'; return; }
  const atMs = chosenTime();
  datetimeEl.value = toDatetimeLocalValue(new Date(atMs));
  const info = inspect(ch, atMs);
  summaryEl.innerHTML = '';
  const rows = [
    ['TRANSMITTER', info.onAir ? 'ON AIR' : 'SIGNED OFF', info.onAir ? 'Inside configured broadcast hours.' : 'Outside configured broadcast hours.'],
    ['SOURCE', info.source.block ? (info.source.block.name || info.source.block.id) : 'DEFAULT LINEUP', info.source.block ? `Highest-priority matching block; resolver key ${info.source.key}.` : 'No active block with playable content matched this time.'],
    ['PROGRAM', info.pos ? getDisplayTitle(info.pos.file) : 'NO PLAYABLE CONTENT', info.pos ? `${Math.floor(info.pos.offset)}s into ${Math.floor(info.pos.file.duration || 0)}s · item ${info.pos.fileIndex + 1} of ${info.pos.files.length}.` : 'The active source has no duration-bearing files.'],
    ['AD POLICY', info.activeCommercials.commercials && info.activeCommercials.commercials.timing ? String(info.activeCommercials.commercials.timing).toUpperCase() : 'DISABLED', reasonForCommercials(info.activeCommercials)],
    ['OUTPUT', info.resolvedBreak ? `${String(info.resolvedBreak.type).toUpperCase()}${info.resolvedBreak.entry ? ` · ${info.resolvedBreak.entry.id}` : ''}` : 'PROGRAM CONTENT', info.resolvedBreak ? `Window ${new Date(info.resolvedBreak.windowStart).toLocaleTimeString()}–${new Date(info.resolvedBreak.windowEnd).toLocaleTimeString()}.` : (info.slot ? `Current file window ends ${new Date(info.slot.fileEndMs).toLocaleTimeString()}.` : 'No interstitial window currently resolves.')],
  ];
  const fill = info.resolvedBreak ? describeBreakFill(ch, info.source.block, info.resolvedBreak, info.source, info.pos) : null;
  if (fill) rows.push(['BREAK', fill[0], fill[1]]);
  rows.forEach(([label, value, detail]) => {
    const row = document.createElement('div');
    row.className = 'aircheck-row';
    const heading = document.createElement('strong'); heading.textContent = label;
    const result = document.createElement('span'); result.textContent = value;
    const explanation = document.createElement('small'); explanation.textContent = detail;
    row.append(heading, result, explanation);
    summaryEl.appendChild(row);
  });
  renderPool(ch, info.source.block);
}

/**
 * Refills the channel picker, keeping the previous selection when that channel still exists.
 */
function populateChannels() {
  const previous = channelEl.value;
  channelEl.innerHTML = '';
  sortedChannels().forEach((ch) => {
    const option = document.createElement('option');
    option.value = String(ch.number);
    option.textContent = `CH ${ch.number} — ${ch.name || 'UNNAMED'}`;
    channelEl.appendChild(option);
  });
  channelEl.value = Array.from(channelEl.options).some((option) => option.value === previous) ? previous : channelEl.options[0]?.value || '';
}

nowBtn?.addEventListener('click', () => { datetimeEl.value = toDatetimeLocalValue(new Date(viewNow())); render(); });
runBtn?.addEventListener('click', render);
channelEl?.addEventListener('change', render);
poolEl?.addEventListener('change', () => { forceBtn.disabled = !poolEl.value; });
prevBtn?.addEventListener('click', () => {
  const ch = getChannel(Number(channelEl.value));
  const at = ch && adjacentBoundary(ch, chosenTime() - 1000, -1);
  if (at != null) { datetimeEl.value = toDatetimeLocalValue(new Date(at)); render(); }
});
nextBtn?.addEventListener('click', () => {
  const ch = getChannel(Number(channelEl.value));
  const at = ch && adjacentBoundary(ch, chosenTime() + 1000, 1);
  if (at != null) { datetimeEl.value = toDatetimeLocalValue(new Date(at)); render(); }
});
forceBtn?.addEventListener('click', async () => {
  const ch = getChannel(Number(channelEl.value));
  const entry = ((S.config.interstitials && S.config.interstitials.pool) || []).find((item) => item.id === poolEl.value);
  if (!ch || !entry) return;
  // From the desk setup window this plays on the TV (docs/design/16).
  await previewOnTv({ channel: ch.number, atMs: chosenTime(), interstitialId: entry.id });
});

document.querySelector('.setup-subtab-btn[data-subtab="aircheck"]')?.addEventListener('click', () => {
  populateChannels();
  if (!datetimeEl.value) datetimeEl.value = toDatetimeLocalValue(new Date(viewNow()));
  render();
});
