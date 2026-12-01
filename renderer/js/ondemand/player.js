// The On Demand player (docs/design/17): a channel built into core that owns
// the picture while a rental or a DVR recording plays.
//
// It registers itself the way a plug-in channel does (registerChannelType),
// so tuning to it stands the schedule, breaks and drift watchdog down through
// the path plug-in channels already use, it gets a row in the guide, and
// PLUGIN CHANNELS can rename or renumber it. What plays is a choice the viewer
// made, not a function of the clock, so the time machine stays off here.
//
// Pause, rewind, fast-forward and stop work as on the boxes, with their
// trick-play bar: title and source on top, a bar from 0 to the running time,
// and the current time with the transport glyph riding along it.
import { S } from '../core/state.js';
import { escapeHtml, formatDuration } from '../core/util.js';
import { registerChannelType, getPluginChannelOverride } from '../plugin/host.js';
import { personalCommand } from '../personal/state.js';

export const ON_DEMAND_CHANNEL_ID = 'on-demand';
export const ON_DEMAND_DEFAULT_NUMBER = 1000;
const SKIP_BACK_S = 10;
const SKIP_AHEAD_S = 30;
const BAR_MS = 4000;
const SAVE_EVERY_MS = 10000;
// Within this many seconds of the end, a title counts as watched.
const WATCHED_TAIL_S = 120;

let session = null; // { key, path, title, source, durationS, startS, onExit }
let pending = null;
let stage = null;
let ctxRef = null;
let barTimer = null;
let saveTimer = null;
let glyph = '▶';
let listeners = [];
// Opens the On Demand Menu; supplied by ondemand/pages.js (no import cycle).
let openMenu = () => {};

/**
 * pages.js supplies the On Demand Menu opener.
 * @param {Function} fn Opens the On Demand Menu.
 */
export function setOnDemandMenuOpener(fn) {
  openMenu = fn;
}

/**
 * Whether On Demand is switched on (`onDemand.enabled`, default on).
 * @returns {boolean} True when the menus and the channel offer it.
 */
export function onDemandEnabled() {
  return !(S.config && S.config.onDemand && S.config.onDemand.enabled === false);
}

/**
 * The number the On Demand channel lives at, after any PLUGIN CHANNELS override.
 * @returns {number} The channel number.
 */
export function onDemandChannelNumber() {
  return getPluginChannelOverride(ON_DEMAND_CHANNEL_ID).number;
}

/**
 * What is playing, for pages that mark it.
 * @returns {?object} `{ key, title }`, or null.
 */
export function nowPlaying() {
  return session ? { key: session.key, title: session.title } : null;
}

/**
 * Plays a title on the On Demand channel, tuning to it first.
 * @param {object} what What to play.
 * @param {string} what.key The resume key: `vod:<itemId>` or `tape:<tapeId>`.
 * @param {string} what.path The file path or media-source ref.
 * @param {string} what.title The title for the bar.
 * @param {string} what.source What the bar names as the source ('On Demand', 'DVR').
 * @param {number} [what.durationS=0] The running time, until the file reports its own.
 * @param {number} [what.startS=0] Where to start, in seconds.
 * @param {Function} [what.onExit] Called with 'stop', 'ended', 'away' or, for a preview, 'preview-end' / 'order'.
 * @param {?object} [what.preview] A preview: `{ lengthS }` plays that much from `startS`, with
 *   the boxes' Video Preview box (Stop Preview / Order Now), and saves no resume point.
 * @param {Function} tune Tunes to a channel number (playback/core.js tuneToChannel).
 */
export function playOnDemand(what, tune) {
  pending = { durationS: 0, startS: 0, onExit: () => {}, preview: null, ...what };
  const number = onDemandChannelNumber();
  if (S.currentNumber === number && stage && ctxRef) startPending();
  else tune(number);
}

/**
 * Starts the waiting title on the stage render() drew.
 */
function startPending() {
  if (!pending || !stage) return;
  endSession();
  session = pending;
  pending = null;
  begin(session).catch((e) => console.warn('[on demand]', e && e.message));
}

/**
 * Loads a session's file into the shared player and starts it.
 * @param {object} s The session.
 * @returns {Promise<void>}
 */
async function begin(s) {
  const player = ctxRef.player;
  stage.innerHTML = `
    <div class="vod-stage-msg hidden"></div>
    <div class="vod-bar hidden" role="status" aria-live="polite">
      <div class="vod-bar-top"><span class="vod-bar-title">${escapeHtml(s.title)}</span><span class="vod-bar-source">${escapeHtml(s.source || 'On Demand')}</span></div>
      <div class="vod-bar-track">
        <span class="vod-bar-start">0:00</span>
        <div class="vod-bar-line"><div class="vod-bar-fill"></div><div class="vod-bar-pos"><span class="vod-bar-time">0:00</span><span class="vod-bar-glyph">▶</span></div></div>
        <span class="vod-bar-end">${escapeHtml(clockOf(s.durationS))}</span>
      </div>
    </div>
    ${s.preview ? `<div class="vod-preview" role="dialog" aria-label="Video Preview">
      <div class="vod-preview-title">Video Preview</div>
      <div class="vod-preview-acts">
        <button type="button" class="vod-preview-act focus" data-act="stop"><span class="vod-glyph">■</span><span>Stop Preview</span></button>
        <button type="button" class="vod-preview-act" data-act="order"><span class="vod-glyph"><span class="cg-tile-text">BUY</span></span><span>Order Now</span></button>
      </div>
    </div>` : ''}`;
  stage.querySelectorAll('.vod-preview-act').forEach((btn) => btn.addEventListener('click', () => finish(btn.dataset.act === 'order' ? 'order' : 'stop')));
  let url;
  try {
    const resolved = await window.api.resolvePlayablePath('local', s.path);
    url = await window.api.toFileUrl(resolved.path);
  } catch (e) {
    if (session === s) message('THIS TITLE COULD NOT BE PLAYED');
    return;
  }
  if (session !== s) return;
  player.loop = false;
  player.src = url;
  on(player, 'loadedmetadata', () => {
    if (session !== s) return;
    if (Number.isFinite(player.duration) && player.duration > 0) s.durationS = player.duration;
    stage.querySelector('.vod-bar-end').textContent = clockOf(s.durationS);
    if (s.startS > 0 && s.startS < s.durationS - 5) player.currentTime = s.startS;
    player.play().catch(() => {});
    showBar('▶');
  });
  on(player, 'timeupdate', () => {
    paintBar();
    if (s.preview && session === s && (Number(player.currentTime) || 0) >= s.startS + s.preview.lengthS) finish('preview-end');
  });
  on(player, 'ended', () => { if (session === s) finish('ended'); });
  on(player, 'error', () => { if (session === s) message('THIS TITLE COULD NOT BE PLAYED'); });
  clearInterval(saveTimer);
  saveTimer = setInterval(() => saveResume(s), SAVE_EVERY_MS);
}

/**
 * Adds a player listener that endSession removes.
 * @param {HTMLMediaElement} player The shared player.
 * @param {string} type The event type.
 * @param {Function} fn The handler.
 */
function on(player, type, fn) {
  player.addEventListener(type, fn);
  listeners.push([player, type, fn]);
}

/**
 * Shows a line in the middle of the screen in place of the picture.
 * @param {string} text The message.
 */
function message(text) {
  const el = stage && stage.querySelector('.vod-stage-msg');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('hidden');
}

/**
 * Formats seconds as h:mm:ss or m:ss.
 * @param {number} seconds Seconds.
 * @returns {string} The clock text.
 */
function clockOf(seconds) {
  return formatDuration(Math.floor(Number(seconds) || 0));
}

/**
 * Shows the trick-play bar with a transport glyph; it hides again unless paused.
 * @param {string} mark The glyph: ▶, ❚❚, ◀◀ or ▶▶.
 */
function showBar(mark) {
  glyph = mark;
  const bar = stage && stage.querySelector('.vod-bar');
  if (!bar) return;
  bar.classList.remove('hidden');
  paintBar();
  clearTimeout(barTimer);
  if (mark !== '❚❚') barTimer = setTimeout(() => { if (ctxRef && !ctxRef.player.paused) bar.classList.add('hidden'); }, BAR_MS);
}

/**
 * Moves the bar's fill and time marker to the player's position.
 */
function paintBar() {
  if (!stage || !session || !ctxRef) return;
  const at = Number(ctxRef.player.currentTime) || 0;
  const pct = session.durationS > 0 ? Math.min(100, (at / session.durationS) * 100) : 0;
  const fill = stage.querySelector('.vod-bar-fill');
  const pos = stage.querySelector('.vod-bar-pos');
  if (fill) fill.style.width = `${pct}%`;
  if (pos) pos.style.left = `${pct}%`;
  const time = stage.querySelector('.vod-bar-time');
  if (time) time.textContent = clockOf(at);
  const g = stage.querySelector('.vod-bar-glyph');
  if (g) g.textContent = glyph;
}

/**
 * Saves where a session is, so Resume picks up there.
 * @param {object} s The session.
 */
function saveResume(s) {
  if (!ctxRef || !s.key || s.preview) return;
  const at = Number(ctxRef.player.currentTime) || 0;
  if (!(at > 0)) return;
  const watched = s.durationS > 0 && at >= s.durationS - WATCHED_TAIL_S;
  personalCommand({ type: 'resume.set', key: s.key, positionMs: Math.round(at * 1000), durationMs: Math.round(s.durationS * 1000), watched })
    .catch(() => {});
}

/**
 * Stops the session, saving its place, and hands control back to the pages.
 * @param {string} why 'stop' or 'ended'.
 */
function finish(why) {
  const s = session;
  if (!s) return;
  if (s.preview) { /* a preview leaves no resume point */ } else if (why === 'ended') {
    personalCommand({ type: 'resume.set', key: s.key, positionMs: 0, durationMs: Math.round(s.durationS * 1000), watched: true }).catch(() => {});
  } else saveResume(s);
  endSession();
  if (ctxRef) { ctxRef.player.pause(); ctxRef.player.removeAttribute('src'); }
  paintIdle();
  try { s.onExit(why); } catch (e) { console.warn('[on demand]', e && e.message); }
}

/**
 * Forgets the session and its listeners and timers (the caller saves first).
 */
function endSession() {
  listeners.forEach(([player, type, fn]) => player.removeEventListener(type, fn));
  listeners = [];
  clearInterval(saveTimer);
  clearTimeout(barTimer);
  session = null;
}

/**
 * Draws the channel's idle card: what the channel is and how to open the menu.
 */
function paintIdle() {
  if (!stage) return;
  stage.innerHTML = `
    <div class="vod-idle">
      <div class="vod-idle-mark"><span class="vod-idle-on">ON</span><span class="vod-idle-play">▶</span></div>
      <div class="vod-idle-name">On Demand</div>
      <div class="vod-idle-help">Press OK for the On Demand Menu.</div>
    </div>`;
}

/**
 * Seeks by a number of seconds and shows the bar with the matching glyph.
 * @param {number} delta Seconds, negative to go back.
 */
function skip(delta) {
  const player = ctxRef.player;
  const end = session.durationS > 0 ? session.durationS - 1 : Infinity;
  player.currentTime = Math.max(0, Math.min(end, (Number(player.currentTime) || 0) + delta));
  showBar(delta < 0 ? '◀◀' : '▶▶');
}

/**
 * Pauses or resumes, showing the bar.
 */
function togglePause() {
  const player = ctxRef.player;
  if (player.paused) { player.play().catch(() => {}); showBar('▶'); } else { player.pause(); showBar('❚❚'); saveResume(session); }
}

/**
 * Keys while a preview plays: the arrows move between Stop Preview and Order Now, OK picks, Back stops.
 * @param {string} key The key.
 * @returns {boolean} True when the key was the preview's.
 */
function previewKey(key) {
  const acts = stage ? [...stage.querySelectorAll('.vod-preview-act')] : [];
  const at = Math.max(0, acts.findIndex((a) => a.classList.contains('focus')));
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key) && acts.length) {
    // Up and down stay the channel's only when nothing else would take them.
    if ((key === 'ArrowUp' && at === 0) || (key === 'ArrowDown' && at === acts.length - 1)) return false;
    const next = (at + (key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1) + acts.length) % acts.length;
    acts.forEach((a, i) => a.classList.toggle('focus', i === next));
    return true;
  }
  if (key === 'Enter' || key === ' ') { if (acts[at]) acts[at].click(); return true; }
  if (key === 'Escape' || key === 'Backspace' || key === 'MediaStop' || key === 's') { finish('stop'); return true; }
  return key === 'MediaPlayPause' || key === 'MediaRewind' || key === 'MediaFastForward';
}

registerChannelType(ON_DEMAND_CHANNEL_ID, {
  number: ON_DEMAND_DEFAULT_NUMBER,
  label: 'ON DEMAND',
  nowText: () => (session ? `Now playing: ${session.title}` : 'Movies and shows, whenever you like'),
  badge: { bg: '#1d4ed8', label: 'ON' },
  supportsTimeMachine: false,
  // With On Demand off the channel leaves the guide, but a DVR recording still plays here.
  enabled: () => onDemandEnabled() || !!(session || pending),
  render(container, ctx) {
    ctxRef = ctx;
    stage = document.createElement('div');
    stage.className = 'vod-stage';
    container.appendChild(stage);
    if (pending) startPending();
    else {
      paintIdle();
      // Tuned here from the guide or by number: the menu comes up, as the
      // boxes' On Demand channel did.
      setTimeout(() => { if (stage && !session && S.currentNumber === onDemandChannelNumber()) openMenu(); }, 400);
    }
  },
  stop() {
    if (session) {
      // Tuning away stops the title; Resume in My Rentals picks it up again.
      saveResume(session);
      const s = session;
      endSession();
      try { s.onExit('away'); } catch { /* the pages may be closed */ }
    }
    stage = null;
  },
  onAction(action, ctx) {
    const key = ctx && ctx.input ? ctx.input.keyForAction(action) : null;
    return key ? this.onKey(key, ctx) : false;
  },
  onKey(key) {
    if (!session) {
      if (key === 'Enter' || key === ' ') { openMenu(); return true; }
      return false;
    }
    if (session.preview) return previewKey(key);
    if (key === 'Enter' || key === ' ' || key === 'MediaPlayPause' || key === 'p') { togglePause(); return true; }
    if (key === 'ArrowLeft' || key === 'MediaRewind' || key === 'MediaTrackPrevious') { skip(-SKIP_BACK_S); return true; }
    if (key === 'ArrowRight' || key === 'MediaFastForward' || key === 'MediaTrackNext') { skip(SKIP_AHEAD_S); return true; }
    if (key === 'i') { showBar(ctxRef.player.paused ? '❚❚' : '▶'); return true; }
    if (key === 'Escape' || key === 'Backspace' || key === 'MediaStop' || key === 's') { finish('stop'); return true; }
    return false;
  },
});
