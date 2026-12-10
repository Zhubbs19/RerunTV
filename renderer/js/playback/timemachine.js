import { seekOffsetOf } from '../core/fit.js';
import { sfxGuideToggle, sfxVolumeTick } from '../core/audio.js';
import { formatChannelNumber, getChannel } from '../core/channels.js';
import { channelCallLetters, listingOf } from '../guide/model.js';
import { guideClock } from '../cable-guide/model.js';
import {
  crtToggleFlash, dynamicBumperTextEl, player, tapeFxEl, timeShiftBadgeEl,
  fitSlotCardEl, fitSlotHeaderEl, fitSlotTextEl, triviaCardEl, triviaTextEl, vcrModeEl, vcrOsdEl, vcrProgEl, vcrSpeedEl, vcrTimeEl,
} from '../core/dom.js';
import { breakEndAt, nextBreakStart, prevBreakStart, resolveBreakAt } from '../core/interstitials.js';
import { playChannelLive, scheduleBlockBoundaryRetune } from './core.js';
import { cancelUpNextBar, checkBreakState, renderDynamicText, resetActiveBreakState } from './breaks.js';
import { applyTvBezel, flashMessage, pushRemoteState } from './power.js';
import { resetCreditsSpeedup } from './broadcast-fx.js';
import { computeLivePosition } from '../core/schedule.js';
import { MONTHS, S, SHUTTLE_SPEEDS, WEEKDAYS, viewNow, breakHasPlayer } from '../core/state.js';
import { querySchedule } from '../core/schedule-query.js';
import {
  boundaryAfter, boundaryBefore, dvrBarLayout, dvrTabState, isFarJump, programAt, scrubStepMs, scrubWindow, timeMachineOptions,
} from '../timeline/scrubber.js';
import { breakMarkEl, spanPercent, timeAtFraction } from '../timeline/render.js';
import { formatClock, formatOffset, getDisplayTitle } from '../core/util.js';
import {
  isVirtualChannel, virtualChannelInfo, virtualChannelSupportsTimeMachine, virtualChannelTimeMachineText,
} from './virtual.js';
import { Toast } from '../ui/toast.js';
import { isSlideshowFile, slideshowFrameAt } from '../core/slideshow.js';
import { clearSlideshow, showSlideshowPhoto } from './slideshow.js';
import { hideStationId, showGeneratedBumper, showStationId } from './station-ident.js';

// OSD label for each break type while the viewed time is inside a break.
const BREAK_OSD_LABELS = {
  commercial: 'COMMERCIAL BREAK', trivia: 'TRIVIA', channelId: 'STATION ID',
  upNext: 'UP NEXT', adBreakIn: 'COMMERCIAL BREAK', adBreakOut: 'BACK TO THE SHOW',
  promo: 'COMING SOON', signOff: 'SIGNING OFF', signOn: 'SIGNING ON',
  localAvail: 'STATION MESSAGE', preemption: 'SPECIAL REPORT', premiereJingle: 'PREMIERING NOW', sweepsPromo: 'A SPECIAL EVENT',
};

/**
 * Whether the time machine can be used on the current channel.
 * @returns {boolean} True when it is enabled in settings and the channel supports it.
 */
export function timeMachineAvailable() {
  if (!(S.config.timeMachine && S.config.timeMachine.enabled)) return false;
  // A plugin channel can opt in when its own playback is a pure function of
  // a timestamp, exactly like core's schedule.js — scrubbing then works for
  // free, because the plugin re-derives from viewNow() the same way. Without
  // the opt-in, the old "no real channel record, so no time machine" rule
  // still holds.
  if (isVirtualChannel(S.currentNumber)) return virtualChannelSupportsTimeMachine(S.currentNumber);
  return !!getChannel(S.currentNumber);
}

/**
 * The REW/FF ladder up to "Fastest shuttle" (GUIDE & TIME MACHINE).
 * @returns {Array<number>} The shuttle speeds, slowest first (always at least one).
 */
function shuttleSpeeds() {
  const max = timeMachineOptions(S.config).maxShuttle;
  const speeds = SHUTTLE_SPEEDS.filter((v) => v <= max);
  return speeds.length ? speeds : [SHUTTLE_SPEEDS[0]];
}

/**
 * Shows or hides the TIME SHIFT badge for the current offset from real time.
 */
export function updateTimeShiftBadge() {
  const showBadge = !(S.config.timeMachine && S.config.timeMachine.showTimeShiftBadge === false);
  if (!showBadge || Math.abs(S.timeOffsetMs) < 1000) {
    timeShiftBadgeEl.classList.add('hidden');
    return;
  }
  timeShiftBadgeEl.textContent = `TIME SHIFT ${formatOffset(S.timeOffsetMs)}`;
  timeShiftBadgeEl.classList.remove('hidden');
}

/**
 * Refreshes the VCR on-screen display: mode, speed, viewed clock, what airs at the viewed time, and the scrubber.
 */
export function updateVcrOsd() {
  const ch = getChannel(S.currentNumber);
  if (S.shuttleDir === 0) {
    vcrModeEl.textContent = 'PLAY';
    vcrSpeedEl.textContent = '';
  } else {
    vcrModeEl.textContent = S.shuttleDir < 0 ? '◀◀ REW' : 'FF ▶▶';
    vcrSpeedEl.textContent = `×${shuttleSpeeds()[S.shuttleSpeedIdx]}`;
  }
  const d = new Date(viewNow());
  const day = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  vcrTimeEl.textContent = `${day}  ${formatClock(d)}   (${formatOffset(S.timeOffsetMs)})`;
  if (ch) {
    // resolveBreakAt is the same pure function live playback uses — this is
    // the literal "time machine remembers past/future commercials" feature:
    // scrubbing to any instant, not just live "now," shows exactly what
    // would/did air there.
    const brk = resolveBreakAt(ch, viewNow());
    if (brk) {
      vcrProgEl.textContent = BREAK_OSD_LABELS[brk.type] || 'BREAK';
    } else {
      const pos = computeLivePosition(ch);
      vcrProgEl.textContent = pos ? getDisplayTitle(pos.file) : '—';
    }
  } else {
    // No channel record means a plugin channel that opted in above; it is
    // the only thing that knows what it is playing at the scrubbed instant.
    vcrProgEl.textContent = virtualChannelTimeMachineText(S.currentNumber, viewNow());
  }
  updateTimeShiftBadge();
  renderScrubber();
  renderDvrBar();
}

// ---------- Scrubber strip (docs/design/11 §3.1) ----------
// A window of ±3 h around the viewed time along the bottom of the screen:
// programs as segments, break pods as ticks (the same marks as SCHEDULE > ON
// AIR, timeline-render.js), a cursor at the viewed time and a LIVE marker.
// Built from querySchedule, so it's the same pure schedule live playback and
// the guide read; nothing is recorded.
let scrubEl = null;
let scrubWin = null;
let scrubSig = '';
let scrubPrograms = [];
let scrubDragging = false;

/**
 * Creates an element with an optional class name and text.
 * @param {string} tag Tag name.
 * @param {string} [className] Class attribute.
 * @param {?string} [text] Text content.
 * @returns {HTMLElement} The new element.
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * Formats a timestamp as weekday, month, day and clock time.
 * @param {number} ms Epoch milliseconds.
 * @returns {string} Text such as `Mon Jan 5 8:30 PM`.
 */
function dayClock(ms) {
  const d = new Date(ms);
  return `${WEEKDAYS[d.getDay()].slice(0, 3)} ${MONTHS[d.getMonth()]} ${d.getDate()} ${formatClock(d)}`;
}

/**
 * Builds the scrubber strip inside the VCR OSD the first time it is needed.
 * @returns {HTMLElement} The scrubber element.
 */
function ensureScrubber() {
  if (scrubEl) return scrubEl;
  scrubEl = el('div', 'tm-scrubber');
  const labels = el('div', 'tm-scrub-labels');
  labels.append(el('span', 'tm-scrub-from'), el('span', 'tm-scrub-at'), el('span', 'tm-scrub-to'));
  const track = el('div', 'tm-scrub-track');
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', 'Time machine position');
  track.append(el('div', 'tm-scrub-programs'), el('div', 'tm-scrub-breaks'), el('div', 'tm-scrub-live'), el('div', 'tm-scrub-cursor'));
  // The LIVE tag rides a lane of its own over the strip: inside it, it sat on
  // whichever program title started at the live line.
  const lane = el('div', 'tm-scrub-lane');
  lane.appendChild(el('span', 'tm-scrub-live-label', 'LIVE ▶'));
  const banner = el('div', 'tm-scrub-banner hidden');
  scrubEl.append(labels, lane, track, banner);
  installScrubberPointer(track);
  vcrOsdEl.appendChild(scrubEl);
  return scrubEl;
}

/**
 * Redraws the scrubber strip around the viewed time.
 * Program and break segments are rebuilt only when the window, channel or config generation changes; the cursor, LIVE marker and labels update every call.
 */
function renderScrubber() {
  if (!S.timeMachineOn) return;
  const strip = ensureScrubber();
  const viewed = viewNow();
  // Held still while a pointer drags, so the strip doesn't slide under it.
  if (!scrubDragging) scrubWin = scrubWindow(viewed, scrubWin, timeMachineOptions(S.config).halfWindowMs);
  const { from, to } = scrubWin;
  const ch = getChannel(S.currentNumber);
  const sig = [from, to, S.currentNumber, S.configGeneration].join('|');
  if (sig !== scrubSig) {
    scrubSig = sig;
    const programsEl = strip.querySelector('.tm-scrub-programs');
    const breaksEl = strip.querySelector('.tm-scrub-breaks');
    programsEl.innerHTML = '';
    breaksEl.innerHTML = '';
    scrubPrograms = [];
    if (ch) {
      let q = null;
      try { q = querySchedule(ch, from, to, { offAir: false }); } catch (e) { console.warn('[time machine] scrubber schedule failed', e); }
      if (q) {
        scrubPrograms = q.programs;
        q.programs.forEach((p, i) => {
          const pos = spanPercent(p.start, p.end, from, to, { minWidthPct: 0.15 });
          if (!pos) return;
          const seg = el('div', `tm-scrub-program${i % 2 ? ' alt' : ''}`);
          seg.style.left = `${pos.left}%`;
          seg.style.width = `${pos.width}%`;
          const title = getDisplayTitle(p.file);
          seg.title = `${formatClock(new Date(p.start))} ${title}`;
          seg.appendChild(el('span', 'tm-scrub-program-label', title));
          programsEl.appendChild(seg);
        });
        q.breaks.forEach((b) => {
          const pos = spanPercent(b.start, b.end, from, to, { minWidthPct: 0.25 });
          if (!pos) return;
          const mark = breakMarkEl(b, { className: 'tm-scrub-break' });
          mark.style.left = `${pos.left}%`;
          mark.style.width = `${pos.width}%`;
          breaksEl.appendChild(mark);
        });
      }
    }
    strip.querySelector('.tm-scrub-from').textContent = dayClock(from);
    strip.querySelector('.tm-scrub-to').textContent = dayClock(to);
  }

  const pct = (ms) => ((ms - from) / (to - from)) * 100;
  const cursor = strip.querySelector('.tm-scrub-cursor');
  cursor.style.left = `${Math.max(0, Math.min(100, pct(viewed)))}%`;
  // The LIVE marker is real now, deliberately Date.now() rather than
  // viewNow(): it marks where "return to live" would land, which the viewed
  // clock by definition isn't.
  const liveMs = Date.now();
  const live = strip.querySelector('.tm-scrub-live');
  const liveOut = liveMs < from || liveMs > to;
  live.classList.toggle('hidden', liveOut);
  live.style.left = `${pct(liveMs)}%`;
  const tag = strip.querySelector('.tm-scrub-live-label');
  tag.classList.toggle('hidden', liveOut);
  // Centred on the line, kept inside the strip at either end.
  tag.style.left = `${Math.max(3, Math.min(97, pct(liveMs)))}%`;
  const current = programAt(scrubPrograms, viewed);
  const atText = current ? getDisplayTitle(current.file) : vcrProgEl.textContent;
  strip.querySelector('.tm-scrub-at').textContent = `▲ ${formatClock(new Date(viewed))} (${formatOffset(S.timeOffsetMs)})${atText ? ` · ${atText}` : ''}`;
  strip.querySelector('.tm-scrub-track').setAttribute('aria-valuetext', dayClock(viewed));
}

/**
 * Shows a message banner on the scrubber strip.
 * @param {string} text Banner text.
 */
function showScrubBanner(text) {
  const banner = ensureScrubber().querySelector('.tm-scrub-banner');
  banner.textContent = text;
  banner.classList.remove('hidden');
}

/**
 * Hides the scrubber's message banner.
 */
function hideScrubBanner() {
  if (scrubEl) scrubEl.querySelector('.tm-scrub-banner').classList.add('hidden');
}

// ---------- DVR status bar (Classic '05 / HD '15) ----------
// The reference guide's trick-play bar in place of the VCR readout and strip
// (the reference DVR status bar screens): a navy title bar,
// the program's start and end either side of a bar whose fill is the buffered
// part, a tick at the viewed moment and a tab under it with the viewed clock and
// ▶ LIVE or pause. cable-guide.css draws it only on the Classic and HD skins;
// Cloud keeps the VCR readout, which stays in the DOM under it.
let dvrEl = null;
let dvrSpan = null;
let dvrTimer = null;

/**
 * Whether the DVR status bar setting is on (the skin decides the rest, in CSS).
 * @returns {boolean} True unless GUIDE & TIME MACHINE › DVR status bar is off.
 */
function dvrStatusBarOn() {
  return !(S.config.timeMachine && S.config.timeMachine.dvrStatusBar === false);
}

/**
 * Builds the DVR status bar inside the VCR OSD the first time it is needed.
 * @returns {HTMLElement} The bar element.
 */
function ensureDvrBar() {
  if (dvrEl) return dvrEl;
  dvrEl = el('div', 'tm-dvr');
  const head = el('div', 'tm-dvr-head');
  head.append(el('span', 'tm-dvr-title'), el('span', 'tm-dvr-chan'));
  const track = el('div', 'tm-dvr-track');
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', 'Time machine position in this show');
  track.append(el('div', 'tm-dvr-fill'), el('div', 'tm-dvr-tick'));
  const band = el('div', 'tm-dvr-band');
  band.append(el('span', 'tm-dvr-start'), track, el('span', 'tm-dvr-end'));
  const tab = el('div', 'tm-dvr-tab');
  tab.append(el('span', 'tm-dvr-clock'), el('span', 'tm-dvr-state'));
  const lane = el('div', 'tm-dvr-lane');
  lane.appendChild(tab);
  dvrEl.append(head, band, lane);
  installDvrPointer(track);
  vcrOsdEl.insertBefore(dvrEl, vcrOsdEl.firstChild);
  return dvrEl;
}

/**
 * The program the bar shows: the one airing at the viewed moment, or inside a
 * break between two, the one the break follows.
 * @param {number} viewed The viewed moment, epoch ms.
 * @returns {?object} A schedule entry from the strip's window, or null.
 */
function dvrProgram(viewed) {
  const at = programAt(scrubPrograms, viewed);
  if (at) return at;
  let prev = null;
  scrubPrograms.forEach((p) => { if (p.start <= viewed && (!prev || p.start > prev.start)) prev = p; });
  return prev;
}

/**
 * Whether the DVR is recording this airing right now (the 2015 HD guide colours the bar red then).
 * @param {object} program The schedule entry on the bar.
 * @returns {boolean} True when a queued recording of this channel covers it and is under way.
 */
function recordingInProgress(program) {
  const recordings = S.personalProfile && S.personalProfile.state && S.personalProfile.state.recordings;
  if (!recordings || !program) return false;
  // A recording runs on the real clock, not the viewed one.
  const now = Date.now();
  return Object.values(recordings).some((r) => r && r.status === 'queued' && r.channel === S.currentNumber
    && r.start <= now && now < r.end && r.start < program.end && r.end > program.start);
}

/**
 * Redraws the DVR status bar, or takes the look off the OSD when the setting is off.
 */
function renderDvrBar() {
  const on = S.timeMachineOn && dvrStatusBarOn();
  vcrOsdEl.classList.toggle('dvr-look', on);
  if (!on) return;
  const bar = ensureDvrBar();
  const part = (selector) => bar.querySelector(selector);
  const viewed = viewNow();
  // The buffer ends at real now, the same instant the strip's LIVE marker shows.
  const liveMs = Date.now();
  const clock24 = !!(S.config.display && S.config.display.clock24);
  const clock = (ms) => guideClock(new Date(ms), clock24, true);
  const number = S.currentNumber;
  const ch = getChannel(number);
  const program = ch ? dvrProgram(viewed) : null;
  const title = program ? listingOf(program, getDisplayTitle).title : vcrProgEl.textContent;
  const station = ch ? (channelCallLetters(ch) || ch.name || '') : ((virtualChannelInfo(number) || {}).name || '');
  const layout = program
    ? dvrBarLayout({ start: program.start, end: program.end, viewedMs: viewed, liveMs, recording: recordingInProgress(program) })
    : null;
  dvrSpan = layout ? { start: program.start, end: program.end } : null;
  part('.tm-dvr-title').textContent = title || '';
  part('.tm-dvr-chan').textContent = `${formatChannelNumber(number)} ${station}`.trim();
  part('.tm-dvr-start').textContent = layout ? clock(program.start) : '';
  part('.tm-dvr-end').textContent = layout ? clock(program.end) : '';
  const fill = part('.tm-dvr-fill');
  fill.style.width = `${layout ? layout.fillPct : 0}%`;
  fill.dataset.tone = layout ? layout.tone : 'buffer';
  const tickPct = layout ? layout.tickPct : 100;
  part('.tm-dvr-tick').style.left = `${tickPct}%`;
  // Centred under the tick, kept inside the band at either end.
  part('.tm-dvr-tab').style.left = `${Math.max(10, Math.min(90, tickPct))}%`;
  const state = dvrTabState({
    offsetMs: S.timeOffsetMs, paused: !!S.scrubPending, shuttleDir: S.shuttleDir, speed: shuttleSpeeds()[S.shuttleSpeedIdx],
  });
  part('.tm-dvr-clock').textContent = clock(viewed);
  const stateEl = part('.tm-dvr-state');
  stateEl.textContent = state.text;
  stateEl.dataset.kind = state.kind;
  part('.tm-dvr-track').setAttribute('aria-valuetext', `${dayClock(viewed)} ${title || ''}`.trim());
}

/**
 * Keeps the bar's fill growing with the live edge while the time machine is open.
 * @param {boolean} on Start (true) or stop (false) the once-a-second refresh.
 */
function setDvrTicking(on) {
  if (dvrTimer) clearInterval(dvrTimer);
  dvrTimer = null;
  // Real seconds: the buffer grows with the wall clock whatever the viewed time is.
  if (on) dvrTimer = setInterval(() => { if (S.timeMachineOn && dvrStatusBarOn()) updateVcrOsd(); }, 1000);
}

/**
 * Desktop pointer on the DVR bar: click or drag inside the show to move there (paused).
 * @param {HTMLElement} track The bar's track element.
 */
function installDvrPointer(track) {
  let dragging = false;
  const moveTo = (event) => {
    if (!dvrSpan) return;
    const rect = track.getBoundingClientRect();
    scrubToTime(timeAtFraction((event.clientX - rect.left) / rect.width, dvrSpan.start, dvrSpan.end));
  };
  track.addEventListener('pointerdown', (event) => {
    if (!S.timeMachineOn) return;
    dragging = true;
    try { track.setPointerCapture(event.pointerId); } catch (e) { /* not capturable */ }
    moveTo(event);
    event.preventDefault();
  });
  track.addEventListener('pointermove', (event) => { if (dragging) moveTo(event); });
  const end = () => { dragging = false; };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
}

/**
 * Desktop pointer: click or drag anywhere on the strip to move there (paused);
 * Enter/T plays from it, like OK on a remote.
 * @param {HTMLElement} track The scrubber track element.
 */
function installScrubberPointer(track) {
  const moveTo = (event) => {
    if (!scrubWin) return;
    const rect = track.getBoundingClientRect();
    scrubToTime(timeAtFraction((event.clientX - rect.left) / rect.width, scrubWin.from, scrubWin.to));
  };
  track.addEventListener('pointerdown', (event) => {
    if (!S.timeMachineOn) return;
    scrubDragging = true;
    try { track.setPointerCapture(event.pointerId); } catch (e) { /* not capturable */ }
    moveTo(event);
    event.preventDefault();
  });
  track.addEventListener('pointermove', (event) => { if (scrubDragging) moveTo(event); });
  const end = () => {
    if (!scrubDragging) return;
    scrubDragging = false;
    renderScrubber();
  };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
}

// ---------- Scrubbing ----------
// Paused-and-positioned, not shuttling: S.scrubPending says the viewed time
// was moved and not yet committed. OK/Enter/T commit it (shuttlePlay), Back
// returns to live. Entering it clears break tracking exactly like starting a
// shuttle does (pauseForScrubbing).
let scrubPreviewTimer = null;
let holdStartedAt = 0;
let holdDir = 0;
let lastBoundaryStepAt = 0;
// Minimum gap between program-boundary steps while a key is held.
const BOUNDARY_REPEAT_MS = 400;

/**
 * Schedules one preview refresh shortly after a scrub step, so rapid steps share a reload.
 */
function queueScrubPreview() {
  if (scrubPreviewTimer) return;
  scrubPreviewTimer = setTimeout(() => {
    scrubPreviewTimer = null;
    if (S.timeMachineOn && S.scrubPending) updateShuttlePreview();
  }, 150);
}

/**
 * Enters the paused scrub state, stopping any shuttle and pausing playback.
 * @returns {boolean} False when the time machine is off.
 */
function beginScrub() {
  if (!S.timeMachineOn) return false;
  if (S.shuttleDir !== 0) {
    // From shuttling straight into stepping: keep the tape paused where it is.
    S.shuttleDir = 0;
    S.shuttleSpeedIdx = 0;
    if (S.shuttleRAF) cancelAnimationFrame(S.shuttleRAF);
    S.shuttleRAF = null;
  }
  if (!S.scrubPending) {
    S.scrubPending = true;
    pauseForScrubbing();
  }
  return true;
}

/**
 * The moment the picture on screen belongs to. A paused scrub keeps the schedule clock
 * running (viewNow() is real time plus a fixed offset), so by the time play is pressed
 * the clock is ahead of the frame being watched — a few seconds on a 30 s ad is enough
 * to land on the next ad, or back in the show. Committing to this moment instead puts
 * play exactly where the screen is. previewOffsetMs says which offset it was taken at, so
 * a different writer moving the offset (the guide, an air check) is not overridden.
 * @param {number} ms The viewed time of the frame on screen, epoch milliseconds.
 */
function holdAt(ms) {
  S.previewMs = ms;
  S.previewOffsetMs = S.timeOffsetMs;
}

/**
 * A parked scrub is a paused tape: the viewed time stays where it was put. Without this the
 * schedule clock ran on under the preview, so the frame on screen, the OSD, ◀▶ steps and the
 * moment Enter committed to were all slightly different instants, and each press landed
 * somewhere new.
 * @param {number} ms The viewed time to hold, epoch milliseconds.
 */
function freezeView(ms) {
  S.frozenViewMs = ms;
  S.frozenOffsetMs = S.timeOffsetMs;
}

/**
 * Let the clock run again from the frozen moment (play, shuttle or leaving).
 */
function thawView() {
  if (S.frozenViewMs != null && S.timeOffsetMs === S.frozenOffsetMs) S.timeOffsetMs = S.frozenViewMs - Date.now();
  S.frozenViewMs = null;
}

/**
 * Moves the viewed time to a given moment and parks there, paused, until play is pressed.
 * @param {number} targetMs Viewed time to move to, epoch milliseconds.
 */
export function scrubToTime(targetMs) {
  if (!Number.isFinite(targetMs) || !beginScrub()) return;
  hideScrubBanner();
  S.timeOffsetMs = targetMs - Date.now();
  freezeView(targetMs);
  holdAt(targetMs);
  updateVcrOsd();
  queueScrubPreview();
}

/**
 * Moves the viewed time by a relative amount and parks there.
 * @param {number} deltaMs Milliseconds to move, negative for back.
 */
export function scrubBy(deltaMs) {
  scrubToTime(viewNow() + deltaMs);
}

/**
 * ◀▶ in TV mode: 10 s, then 30 s, then 2 min, then whole programs the longer
 * the key is held (scrubber-model.js). repeat is the key's auto-repeat flag;
 * a fresh press restarts the ramp. Hold time is UI gesture timing, so
 * performance.now(), not the viewed clock.
 * @param {number} direction 1 for forward, -1 for back.
 * @param {object} [opts] Key options.
 * @param {boolean} [opts.repeat=false] Whether this is a key auto-repeat.
 */
export function scrubStep(direction, { repeat = false } = {}) {
  if (!S.timeMachineOn) return;
  const now = performance.now();
  if (!repeat || holdDir !== direction) {
    holdStartedAt = now;
    holdDir = direction;
  }
  const step = scrubStepMs(now - holdStartedAt, timeMachineOptions(S.config).firstStepMs);
  if (step === 'boundary') {
    if (now - lastBoundaryStepAt < BOUNDARY_REPEAT_MS) return;
    lastBoundaryStepAt = now;
    scrubProgramBoundary(direction);
    return;
  }
  scrubBy(direction * step);
}

/**
 * ▲▼ in TV mode: the previous/next program start (replacing [ and ] on a
 * remote that has no such buttons).
 * @param {number} direction 1 for the next program start, -1 for the previous one.
 */
export function scrubProgramBoundary(direction) {
  if (!S.timeMachineOn) return;
  const ch = getChannel(S.currentNumber);
  if (!ch) return;
  const viewed = viewNow();
  let programs;
  try {
    programs = querySchedule(ch, viewed - 6 * 3600000, viewed + 6 * 3600000, { breaks: false, offAir: false }).programs;
  } catch (e) {
    return;
  }
  const target = direction > 0 ? boundaryAfter(programs, viewed) : boundaryBefore(programs, viewed);
  if (target != null) scrubToTime(target);
}

/**
 * TV menu › Time Machine › Go to… (§3.2). A jump inside the strip's window
 * plays straight away; a far one lands paused on a banner and plays on OK.
 * play: true is for a date the viewer picked on purpose (the calendar): it always plays
 * straight away, with a toast saying where it landed, instead of parking on the banner.
 * @param {number} targetMs Viewed time to jump to, epoch milliseconds.
 * @param {string} label Name of the destination shown on the banner or toast.
 * @param {object} [opts] Jump options.
 * @param {boolean} [opts.play=false] Always play straight away and show a toast.
 * @returns {Promise<void>} Resolves once the jump has played or parked.
 */
export async function timeMachineGoTo(targetMs, label, { play = false } = {}) {
  if (!Number.isFinite(targetMs)) return;
  if (!S.timeMachineOn) enterTimeMachine();
  if (!S.timeMachineOn) return;
  const far = isFarJump(viewNow(), targetMs, timeMachineOptions(S.config).halfWindowMs);
  if (!beginScrub()) return;
  S.timeOffsetMs = targetMs - Date.now();
  holdAt(targetMs);
  if (far && !play) freezeView(targetMs);
  if (!far || play) {
    await shuttlePlay();
    if (play && label) flashMessage(`${label} · ${dayClock(targetMs)}`, 'timeJumpFlashTimer');
    return;
  }
  scrubWin = null;
  updateVcrOsd();
  updateShuttlePreview();
  showScrubBanner(`${label} · ${dayClock(targetMs)} — OK TO PLAY`);
}

/**
 * What's airing at the viewed time on this channel (for "Start of this show").
 * @returns {?number} Start time of the program at the viewed time, or null when unknown.
 */
export function currentProgramStart() {
  const ch = getChannel(S.currentNumber);
  if (!ch) return null;
  const viewed = viewNow();
  try {
    const p = programAt(querySchedule(ch, viewed - 3600000, viewed + 60000, { breaks: false, offAir: false }).programs, viewed);
    return p ? p.start : null;
  } catch (e) {
    return null;
  }
}

/**
 * Hides the trivia card, station ID bar and dynamic bumper text used by the shuttle preview.
 */
function hideShuttleBreakOverlays() {
  triviaCardEl.classList.add('hidden');
  fitSlotCardEl.classList.add('hidden');
  hideStationId();
  dynamicBumperTextEl.classList.add('hidden');
}

/**
 * While shuttling the player is paused and scrubbed like a tape: seek
 * within the current file (or bumper, if scrubbed into a break window),
 * reload only when the schedule crosses into a different one. Deliberately
 * bypasses playChannelLive's decode watchdog and transcode path — this is a
 * preview, not a tune-in.
 * @returns {Promise<void>} Resolves once the preview frame is loaded or seeked.
 */
export async function updateShuttlePreview() {
  const ch = getChannel(S.currentNumber);
  if (!ch) return;
  holdAt(viewNow());

  const brk = resolveBreakAt(ch, viewNow());
  // A dynamic entry (looping background clip + templated text — see the
  // DYNAMIC checkbox, setup-interstitials.js) has no entry.file of its own
  // (its content lives in entry.bgFile instead — see entryDurationS,
  // interstitials.js), but startBreak's own dynamic branch (playback.js)
  // still swaps player.src to that background clip just like an ordinary
  // video bumper. Without also matching it here, scrubbing across a dynamic
  // break used to fall through to the plain-content preview below, showing
  // the underlying show instead of any indication a bumper is airing there.
  const previewFile = brk && brk.entry && (brk.entry.dynamic ? brk.entry.bgFile : brk.entry.file);
  if (brk && previewFile) {
    // Video-kind break — preview the bumper itself, seeked to the same
    // point within it the scrubbed instant falls at.
    hideShuttleBreakOverlays();
    const offsetS = (viewNow() - brk.windowStart) / 1000;
    const previewKey = `break:${previewFile.path}`;
    // {time}/{daysUntil}-style placeholders keep advancing while scrubbing
    // stays inside the same dynamic entry (previewKey, keyed on the bg clip's
    // path alone, doesn't change tick to tick the way offsetS does) — so this
    // refreshes every tick regardless of whether the src reload below runs.
    if (brk.entry.dynamic) {
      dynamicBumperTextEl.textContent = renderDynamicText(brk.entry.text, ch, brk.entry);
      dynamicBumperTextEl.classList.remove('hidden');
    }
    if (previewKey !== S.shuttlePreviewPath) {
      S.shuttlePreviewPath = previewKey;
      try {
        const resolved = await window.api.resolvePlayablePath(previewFile.source || 'local', previewFile.path);
        const url = await window.api.toFileUrl(resolved.path);
        if (!S.timeMachineOn || S.shuttlePreviewPath !== previewKey) return;
        player.loop = !!brk.entry.dynamic;
        clearSlideshow();
        player.src = url;
      } catch (err) {
        return;
      }
      if (S.metaHandler) player.removeEventListener('loadedmetadata', S.metaHandler);
      const onMeta = () => {
        player.removeEventListener('loadedmetadata', onMeta);
        if (S.metaHandler === onMeta) S.metaHandler = null;
        applyTvBezel(player.videoWidth, player.videoHeight, ch);
        try { player.currentTime = offsetS; } catch (e) {}
      };
      S.metaHandler = onMeta;
      player.addEventListener('loadedmetadata', onMeta);
    } else if (player.readyState >= 1) {
      try { player.currentTime = offsetS; } catch (e) {}
    }
    return;
  }

  if (brk && brk.entry && brk.entry.generated) {
    hideShuttleBreakOverlays();
    showGeneratedBumper(ch, brk, { sound: false });
  } else if (brk && brk.type === 'fitPlaceholder') {
    hideShuttleBreakOverlays();
    fitSlotHeaderEl.textContent = brk.entry.role === 'bumper' ? (ch.name || `CHANNEL ${ch.number}`).toUpperCase() : 'COMMERCIAL BREAK';
    fitSlotTextEl.textContent = brk.entry.text;
    fitSlotCardEl.classList.remove('hidden');
  } else if (brk && brk.type === 'trivia') {
    hideShuttleBreakOverlays();
    triviaTextEl.textContent = brk.entry.text;
    triviaCardEl.classList.remove('hidden');
  } else if (brk && brk.type === 'channelId') {
    // Text-only — doesn't interrupt content, so the underlying video
    // preview below still tracks live content position as usual.
    hideShuttleBreakOverlays();
    showStationId(ch, brk, { sound: false });
  } else {
    hideShuttleBreakOverlays();
  }

  const pos = computeLivePosition(ch);
  if (!pos) return;

  // A photo slideshow previews as the photo due at the scrubbed instant.
  if (isSlideshowFile(pos.file)) {
    const frame = slideshowFrameAt(pos.file, seekOffsetOf(pos));
    const key = `${pos.file.path}#${frame ? frame.index : -1}`;
    if (key === S.shuttlePreviewPath) return;
    S.shuttlePreviewPath = key;
    if (S.metaHandler) { player.removeEventListener('loadedmetadata', S.metaHandler); S.metaHandler = null; }
    if (player.getAttribute('src')) { player.pause(); player.removeAttribute('src'); player.load(); }
    if (!frame) { clearSlideshow(); return; }
    let url;
    try { url = await window.api.toFileUrl(frame.photo); } catch (err) { return; }
    if (!S.timeMachineOn || S.shuttlePreviewPath !== key) return;
    showSlideshowPhoto(url);
    return;
  }

  if (pos.file.path !== S.shuttlePreviewPath) {
    S.shuttlePreviewPath = pos.file.path;
    let resolved, url;
    try {
      resolved = await window.api.resolvePlayablePath(pos.file.source || 'local', pos.file.path);
      url = await window.api.toFileUrl(resolved.path);
    } catch (err) {
      return; // file moved/missing while shuttling — nothing to preview
    }
    if (!S.timeMachineOn || S.shuttlePreviewPath !== pos.file.path) return;
    player.loop = false; // a countdown/dynamic bumper previewed just before leaves the loop flag on
    clearSlideshow();
    player.src = url;
    if (S.metaHandler) player.removeEventListener('loadedmetadata', S.metaHandler);
    const onMeta = () => {
      player.removeEventListener('loadedmetadata', onMeta);
      if (S.metaHandler === onMeta) S.metaHandler = null;
      applyTvBezel(player.videoWidth, player.videoHeight, ch);
      try { player.currentTime = seekOffsetOf(pos); } catch (e) {}
    };
    S.metaHandler = onMeta;
    player.addEventListener('loadedmetadata', onMeta);
  } else if (player.readyState >= 1) {
    try { player.currentTime = seekOffsetOf(pos); } catch (e) {}
  }
}

/**
 * Animation-frame step while shuttling: advances the time offset by the shuttle speed and refreshes the OSD and preview about every 180 ms.
 * @param {number} ts The `requestAnimationFrame` timestamp.
 */
export function shuttleTick(ts) {
  if (!S.timeMachineOn || S.shuttleDir === 0) return;
  const dt = S.shuttleLastTs ? (ts - S.shuttleLastTs) : 16;
  S.shuttleLastTs = ts;

  S.timeOffsetMs += S.shuttleDir * shuttleSpeeds()[S.shuttleSpeedIdx] * dt;

  // The OSD readout resolves the current program, which walks the whole
  // file list — far too costly to redo every frame on a 1000-file channel,
  // and the clock only needs tenth-of-a-second granularity anyway.
  S.shuttleSeekAccum += dt;
  if (S.shuttleSeekAccum > 180) {
    S.shuttleSeekAccum = 0;
    updateVcrOsd();
    updateShuttlePreview();
  }
  S.shuttleRAF = requestAnimationFrame(shuttleTick);
}

/**
 * Starts rewinding or fast-forwarding, or steps up the speed when already going that way.
 * @param {number} dir 1 for fast-forward, -1 for rewind.
 */
export function startShuttle(dir) {
  if (!S.timeMachineOn) return;
  thawView();
  if (S.shuttleDir === dir) {
    // Same direction again steps up the speed, like tapping FF on a VCR.
    S.shuttleSpeedIdx = Math.min(S.shuttleSpeedIdx + 1, shuttleSpeeds().length - 1);
  } else {
    S.shuttleDir = dir;
    S.shuttleSpeedIdx = 0;
  }
  sfxVolumeTick(dir > 0);
  if (S.scrubPending) {
    S.scrubPending = false;
    hideScrubBanner();
  }
  pauseForScrubbing();
  S.shuttleLastTs = 0;
  if (S.shuttleRAF) cancelAnimationFrame(S.shuttleRAF);
  S.shuttleRAF = requestAnimationFrame(shuttleTick);
  updateVcrOsd();
  pushRemoteState();
}

/**
 * Everything that has to stop the moment the tape leaves live playback,
 * whether it's shuttling (startShuttle) or stepping/dragging (beginScrub).
 */
function pauseForScrubbing() {
  cancelUpNextBar();
  // Restores rate/mute/squeeze panel if a credits speedup was mid-flight.
  resetCreditsSpeedup();
  clearTimeout(S.breakTimer);
  clearTimeout(S.blockBoundaryTimer);
  // The shuttle preview (updateShuttlePreview) tracks break overlays itself
  // as the scrubbed time moves, independent of this — so once shuttling
  // starts, activeBreakKey just goes stale (frozen at whatever it was when
  // shuttling began) for the whole session. Left alone, shuttlePlay/
  // returnToLive would later see that stale key, think a break the length
  // of the whole shuttle session just ended, and credit that entire span to
  // S.contentLostMs while also firing a redundant, racing playChannelLive.
  // Clearing it here means resuming always re-evaluates fresh at wherever
  // the shuttle actually landed.
  resetActiveBreakState();
  crtToggleFlash.classList.remove('show');
  hideShuttleBreakOverlays();
  player.pause();
  tapeFxEl.classList.remove('hidden');
}

/**
 * Stops shuttling or scrubbing and clears the tape effect and preview overlays, without starting playback.
 */
export function stopShuttle() {
  thawView();
  S.shuttleDir = 0;
  S.shuttleSpeedIdx = 0;
  S.scrubPending = false;
  clearTimeout(scrubPreviewTimer);
  scrubPreviewTimer = null;
  scrubDragging = false;
  hideScrubBanner();
  if (S.shuttleRAF) cancelAnimationFrame(S.shuttleRAF);
  S.shuttleRAF = null;
  tapeFxEl.classList.add('hidden');
  hideShuttleBreakOverlays();
}

/**
 * Jump straight to the next/previous break's start instead of shuttling
 * through content to find one by eye. Unlike ordinary shuttling (which
 * leaves the player paused on a scrubbed preview frame until T/Enter commits
 * it — updateShuttlePreview), this commits and starts real playback
 * immediately via shuttlePlay: landing exactly on a break is the whole
 * point, so there's nothing meaningful left to preview, and leaving it
 * paused just means a frozen frame (occasionally a visibly stuck/stale one,
 * since a paused <video> doesn't always repaint promptly after a seek) with
 * no indication anything happened. Silent no-op outside the time machine or
 * when there's genuinely nothing to find (Infinity/-Infinity), rather than
 * jumping to a nonsense timestamp.
 * @returns {Promise<void>} Resolves once playback starts at the break.
 */
export async function jumpToNextBreak() {
  if (!S.timeMachineOn) return;
  const ch = getChannel(S.currentNumber);
  if (!ch) return;
  const target = nextBreakStart(ch, viewNow());
  if (!isFinite(target)) return;
  S.timeOffsetMs = target - Date.now();
  holdAt(target);
  await shuttlePlay();
}

/**
 * Jumps to the previous break's start and plays from there; see `jumpToNextBreak`.
 * @returns {Promise<void>} Resolves once playback starts at the break.
 */
export async function jumpToPrevBreak() {
  if (!S.timeMachineOn) return;
  const ch = getChannel(S.currentNumber);
  if (!ch) return;
  const target = prevBreakStart(ch, viewNow());
  if (!isFinite(target)) return;
  S.timeOffsetMs = target - Date.now();
  holdAt(target);
  await shuttlePlay();
}

/**
 * The \ key: jumps to a few seconds before the show comes back from the break that is
 * on (or the next one) and plays from there, so the end of a break and the cut
 * back to the show can be checked without sitting through the ads.
 * @returns {Promise<void>} Resolves once playback starts near the break's end.
 */
export async function jumpToBreakEnd() {
  if (!S.timeMachineOn) return;
  const ch = getChannel(S.currentNumber);
  if (!ch) return;
  // EXTRAS › "End-of-break jump lands": seconds before the show returns (0-30, default 5).
  const leadS = Number(S.config.timeMachine && S.config.timeMachine.breakEndLeadSeconds);
  const found = breakEndAt(ch, viewNow(), (Number.isFinite(leadS) && leadS >= 0 ? Math.min(30, leadS) : 5) * 1000);
  if (!found) {
    flashMessage('NO BREAK AHEAD', 'timeJumpFlashTimer');
    return;
  }
  S.timeOffsetMs = found.target - Date.now();
  holdAt(found.target);
  await shuttlePlay();
}

/**
 * Commit wherever the shuttle landed: resume normal playback at the
 * shifted time. Everything downstream reads viewNow(), so the channel
 * simply behaves as if that were the current moment.
 * @returns {Promise<void>} Resolves once playback has resumed at the shifted time.
 */
export async function shuttlePlay() {
  // Play where the picture is, not where the clock has run on to (see holdAt). While
  // shuttling the preview lags the clock by up to a tick; while parked it lags by however
  // long the tape has sat there.
  const scrubbing = S.shuttleDir !== 0 || S.scrubPending;
  const held = scrubbing && Number.isFinite(S.previewMs)
    && (S.shuttleDir !== 0 || Math.abs(S.timeOffsetMs - S.previewOffsetMs) < 2000) ? S.previewMs : null;
  stopShuttle();
  if (held != null) S.timeOffsetMs = held - Date.now();
  S.previewMs = null;
  S.shuttlePreviewPath = null;
  const ch = getChannel(S.currentNumber);
  if (ch) {
    // A time jump means any break that already played in live-viewing mode
    // should be eligible to play again at the newly committed position.
    // completedBreakKeys exists only to stop a still-active break window from
    // re-firing immediately after its bumper ends — it has no meaning across
    // a jump to a different point in time.
    S.completedBreakKeys = null;
    // Same reasoning as completedBreakKeys above: awaitingBumperEnd/
    // breakOverrunSince track "a real video bumper is mid-play, defer up to
    // BUMPER_OVERRUN_GRACE_MS of REAL wall-clock time for its own 'ended'
    // event instead of cutting it off" (checkBreakState, playback.js) — set
    // by startBreak and normally cleared by that same bumper's natural end.
    // A time-machine jump abandons whatever was playing before it without
    // ever firing that event, so left alone this stale flag makes
    // checkBreakState defer starting the NEWLY jumped-to break for up to 8
    // real seconds, and overlapping deferrals from repeated ']'/'[' presses
    // race each other — the visible symptom was player.src staying stuck on
    // the previous break's bumper for one or more presses before catching up.
    S.awaitingBumperEnd = false;
    S.breakOverrunSince = null;
    // S.activeBreakKey/S.breakEnteredAtMs describe whatever break was
    // showing BEFORE this jump. checkBreakState/endBreak (playback.js) both
    // credit `viewNow() - S.breakEnteredAtMs` into S.contentLostMs when
    // moving off an active break — correct for live playback (both
    // timestamps advance together in real time), but after a time-machine
    // jump viewNow() has just moved by however far the jump went while
    // breakEnteredAtMs is still stamped from the OLD position, so that
    // credit becomes a huge bogus delta. That corrupted S.contentLostMs is
    // shared, global state, so it then throws off the LIVE position too —
    // "the LIVE button doesn't return to what the guide says is playing,"
    // worse the further repeated ']'/'[' presses had jumped beforehand.
    // resetActiveBreakState() clears the two fields both credit sites gate
    // on, the same protection startShuttle() already gives ordinary
    // scrubbing — jumpToNextBreak/jumpToPrevBreak/returnToLive need it too
    // since they commit straight to shuttlePlay without going through
    // startShuttle first.
    resetActiveBreakState();
    // If a break is already due exactly where we landed, skip loading
    // content at all — starting it first (even faded) races startBreak's
    // own async chain: content's loadedmetadata/decoded-frame watchers are
    // still pending when checkBreakState's startBreak kicks off a moment
    // later, and awaiting playChannelLive first only guarantees the *src
    // assignments* land in order, not that content's still-pending
    // 'loadedmetadata' (which can fire any time after) doesn't land after
    // startBreak has already begun fading out for the break. When that
    // happens, content's watcher's own fade-in call is the last thing to
    // run and the screen is left stuck on whatever the fade-out left it at —
    // most visible right after a jump-to-break, which by design always
    // lands inside a break. Skipping content playback when a break is
    // already active removes the race outright: startBreak fades cleanly
    // from whatever was already on screen (or nothing) instead of from a
    // content load still in flight. jumpToNextBreak/jumpToPrevBreak
    // (interstitials.js) always land here; an ordinary shuttle-then-commit
    // only sometimes does, and behaves exactly as before otherwise.
    // Only video-kind breaks (entry.file — commercial/adBreakIn/adBreakOut/
    // signOff/signOn/a video upNext or promo — OR entry.dynamic, a looping
    // background clip: startBreak's dynamic branch swaps player.src to
    // entry.bgFile exactly like an ordinary video bumper) actually compete
    // for player.src/screen-fade-out, so only those need the content load
    // skipped; text-only breaks (channelId's station-id bar, trivia) never
    // touch either, so loading content first is harmless there and keeps
    // it correctly positioned underneath the overlay as before.
    const dueBreak = resolveBreakAt(ch, viewNow());
    const dueVideoBreak = dueBreak && dueBreak.entry && (dueBreak.entry.file || dueBreak.entry.dynamic);
    if (!dueVideoBreak) {
      await playChannelLive(ch, { fadeInOnReady: true, reuseLoaded: true });
    }
    checkBreakState(ch);
    if (S.currentNumber === ch.number) scheduleBlockBoundaryRetune(ch); // tuned away during the awaits
  }
  updateVcrOsd();
  sfxGuideToggle(true);
  pushRemoteState();
}

/**
 * Drops the time offset and resumes the current channel at real "now".
 * @returns {Promise<void>} Resolves once live playback has started.
 */
export async function returnToLive() {
  S.frozenViewMs = null;
  S.timeOffsetMs = 0;
  stopShuttle();
  S.shuttlePreviewPath = null;
  // Same reasoning as shuttlePlay's own reset above — jumping back to live
  // "now" is itself a jump to a (potentially already-visited) point in time,
  // most concretely after previewing forward into an upcoming break: without
  // this, real wall-clock time later catching up to that same break window
  // would find its key already "completed" from the earlier preview and
  // silently skip it, even though it was never actually watched live.
  S.completedBreakKeys = null;
  // Same reasoning as shuttlePlay's own reset — see its comment. Returning
  // to live is itself a jump away from wherever the preview left off.
  S.awaitingBumperEnd = false;
  S.breakOverrunSince = null;
  // See shuttlePlay's own resetActiveBreakState() call above — same
  // S.contentLostMs corruption risk applies here.
  resetActiveBreakState();
  updateTimeShiftBadge();
  const ch = getChannel(S.currentNumber);
  if (ch) {
    await playChannelLive(ch, { fadeInOnReady: true });
    checkBreakState(ch);
    if (S.currentNumber === ch.number) scheduleBlockBoundaryRetune(ch); // tuned away during the awaits
  }
  if (S.timeMachineOn) updateVcrOsd();
  Toast('LIVE', { element: crtToggleFlash, key: 'returnToLive', duration: 1200 });
  pushRemoteState();
}

/**
 * J: back to the start of the show on screen, the way a DVR's "start over"
 * does. Uses the time machine's own jump (so the schedule stays honest: you
 * are watching it as it aired, L returns to live) and says so when the time
 * machine is off, since that is the one thing it needs.
 * @returns {Promise<void>} Resolves once the jump is done.
 */
export async function restartCurrentShow() {
  if (!timeMachineAvailable()) {
    flashMessage('START OVER NEEDS THE TIME MACHINE — TURN IT ON IN SETTINGS', 'restartShowFlashTimer');
    return;
  }
  const start = currentProgramStart();
  if (start == null) return;
  await timeMachineGoTo(start, 'START OF THIS SHOW');
}

/**
 * Turns the time machine on and opens the VCR OSD, when the current channel supports it.
 */
export function enterTimeMachine() {
  if (!timeMachineAvailable()) return;
  S.timeMachineOn = true;
  S.shuttlePreviewPath = null;
  scrubWin = null;
  scrubSig = '';
  vcrOsdEl.classList.add('has-scrubber');
  vcrOsdEl.classList.remove('hidden');
  document.documentElement.classList.add('time-machine-on');
  updateVcrOsd();
  setDvrTicking(true);
  pushRemoteState();
}

/**
 * Closes the time machine and keeps watching from the earlier time: a
 * shuttle or parked scrub is committed where the picture is first, as PLAY
 * would, then the bar goes away. A controller's B does this.
 * @returns {Promise<void>} Resolves once playback has resumed.
 */
export async function closeTimeMachine() {
  if (!S.timeMachineOn) return;
  const moved = S.shuttleDir !== 0 || S.scrubPending;
  if (moved) {
    const held = Number.isFinite(S.previewMs)
      && (S.shuttleDir !== 0 || Math.abs(S.timeOffsetMs - S.previewOffsetMs) < 2000) ? S.previewMs : null;
    stopShuttle();
    if (held != null) S.timeOffsetMs = held - Date.now();
    S.previewMs = null;
    resetActiveBreakState();
  }
  await exitTimeMachine({ reload: moved });
}

/**
 * Turns the time machine off and resumes playback, keeping the time offset unless asked to go live.
 * @param {object} [opts] Exit options.
 * @param {boolean} [opts.toLive] Also return to live instead of staying at the shifted time.
 * @param {boolean} [opts.reload] Reload the picture even when it looks like it is already playing (the time was just moved).
 * @returns {Promise<void>} Resolves once playback has resumed.
 */
export async function exitTimeMachine(opts) {
  opts = opts || {};
  // Nothing was being scrubbed or previewed: the player is already on the right content at
  // the right moment, and reloading it would only make the picture hitch.
  const alreadyPlaying = !opts.toLive && !opts.reload && S.shuttleDir === 0 && !S.scrubPending
    && S.shuttlePreviewPath == null && !player.paused && !breakHasPlayer();
  S.timeMachineOn = false;
  stopShuttle();
  S.shuttlePreviewPath = null;
  vcrOsdEl.classList.add('hidden');
  setDvrTicking(false);
  document.documentElement.classList.remove('time-machine-on');
  if (opts.toLive) {
    returnToLive();
    return;
  }
  updateTimeShiftBadge();
  pushRemoteState();
  // Exiting mid-shuttle leaves the player paused on whatever frame the
  // scrub preview last seeked to (updateShuttlePreview never calls play())
  // — without this, nothing else ever resumes it. Same commit shuttlePlay
  // does, just without forcing the VCR OSD back open or resetting the
  // shifted time — including the same completedBreakKeys reset, for the
  // same "resuming at a possibly already-visited instant" reason.
  S.completedBreakKeys = null;
  const ch = getChannel(S.currentNumber);
  if (ch) {
    if (!alreadyPlaying) await playChannelLive(ch, { fadeInOnReady: true });
    checkBreakState(ch);
    if (S.currentNumber === ch.number) scheduleBlockBoundaryRetune(ch); // tuned away during the awaits
  }
}
