// Generated station IDs on screen (core/station-ident.js is the pure half).
// A channel with no station ID of its own in the pool gets one of these at its
// station ID slot: the "YOU'RE WATCHING" bar, a lower third, a card over a
// dimmed picture, or a full-screen ident. None of them stops the show: the
// schedule treats every text-only station ID as laid over the program, so a
// covering style only hides the picture (and turns its sound down) while the
// show runs on underneath, the way a real station's ID did.
//
// Animation is CSS only and keyed to the airing's window: the length comes from
// the window and a negative delay starts it part-way through when you tune in
// (or scrub the time machine) mid-ID, so every look at the same airing matches.
// The same builder draws the setup screen's live preview.

import { S, viewNow } from '../core/state.js';
import { stationIdBarEl, stationIdNameEl, stationIdentEl } from '../core/dom.js';
import { resolveStationIdent, fillIdentTokens, identAirsAt, pickAlternative } from '../core/station-ident.js';
import { settingFor } from '../core/settings-registry.js';
import { channelColor, formatChannelNumber, isVideoMediaPath, resolveEffectiveIcon, setIconSrc } from '../core/channels.js';
import { channelCallLetters } from '../guide/model.js';
import { formatClock, getDisplayTitle } from '../core/util.js';
import { playConfiguredSound, playNoiseBurst, playTone } from '../core/audio.js';
import { computeLivePosition, getChannelSchedule, resolveActiveSource } from '../core/schedule.js';
import { savedOverlayLayout } from '../display/mode.js';
import { readableInk } from '../display/contrast.js';
import { nextBookedAiring, promoWhen } from '../core/grid.js';
import { channelByNumber } from '../core/config-index.js';
import { applyVolume } from './power.js';
import { renderDynamicText } from './breaks.js';
import { channelIdTextDurationS } from '../core/interstitials.js';

// The exit animation at the end of every style, in ms (before the speed setting).
const EXIT_MS = 450;
// A jingle only plays when the ident is seen from (near) its start.
const JINGLE_LATE_MS = 1200;
// The styles the live overlay layout editor can place (its GENERATED STATION ID target).
const PLACEABLE_STYLES = new Set(['lowerThird', 'osd']);
// previewOnTv's interstitialId for "show this channel's generated station ID" (app.js).
export const STATION_IDENT_PREVIEW_ID = '__generated-station-id__';

/**
 * The main and accent colours as CSS values for an ident's colour source.
 * @param {object} ident A resolveStationIdent result.
 * @param {?object} ch The channel config.
 * @returns {{main: string, accent: string}} CSS colours.
 */
function identColors(ident, ch) {
  if (ident.colors === 'custom') return { main: ident.color, accent: ident.accent };
  if (ident.colors === 'theme') {
    return {
      main: 'var(--block-accent, var(--channel-accent, var(--accent)))',
      accent: 'var(--block-accent2, var(--channel-accent2, var(--accent-2)))',
    };
  }
  const main = ch ? channelColor(ch) : ident.color;
  return { main, accent: `color-mix(in srgb, ${main} 25%, #ffffff)` };
}

/**
 * The schedule block airing on a channel at a moment, whose own station ID settings win.
 * @param {object} ch The channel config.
 * @param {number} atMs The moment, in ms.
 * @returns {?object} The block, or null.
 */
export function identBlockAt(ch, atMs) {
  try { return resolveActiveSource(ch, atMs).block || null; } catch (e) { return null; }
}

/**
 * The words an ident shows for a channel, with every template filled.
 * @param {object} ident A resolveStationIdent result.
 * @param {object} ch The channel config.
 * @param {number} atMs The moment it airs (for the clock and date), in ms.
 * @returns {{title: string, tagline: string, smallPrint: string, callsign: string, number: string, clock: string, next: string}} The text.
 */
export function identText(ident, ch, atMs) {
  const callsign = channelCallLetters(ch);
  const number = formatChannelNumber(ch.number);
  const date = new Date(atMs).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const fill = (template) => {
    const filled = fillIdentTokens(template, { number, callsign, date, community: ident.community || '' });
    try { return renderDynamicText(filled, ch, { type: 'channelId' }); } catch (e) { return filled; }
  };
  let next = '';
  if (ident.showNext) {
    try { next = renderDynamicText('{nextTitle}', ch, { type: 'channelId' }); } catch (e) { next = ''; }
  }
  return {
    title: fill(ident.title).trim() || (ch.name || `CHANNEL ${ch.number}`).toUpperCase(),
    tagline: ident.tagline ? fill(ident.tagline).trim() : '',
    smallPrint: ident.smallPrint ? fill(ident.smallPrint).trim() : '',
    callsign,
    number,
    clock: ident.showClock ? formatClock(new Date(atMs)) : '',
    next: next ? `${ident.nextLabel ? `${ident.nextLabel.trim()} ` : ''}${next}` : '',
  };
}

/**
 * Makes an element with a class and optional text.
 * @param {string} tag The tag name.
 * @param {string} className The class list.
 * @param {string} [text] Its text.
 * @returns {HTMLElement} The element.
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * The main line, one span per letter for the typewriter animation (each with its own index).
 * @param {string} title The main line.
 * @param {boolean} perLetter Split it into letters.
 * @returns {HTMLElement} The title element.
 */
function titleEl(title, perLetter) {
  const node = el('div', 'si-title');
  node.dataset.text = title;
  if (!perLetter) {
    node.textContent = title;
    return node;
  }
  [...title].forEach((ch, i) => {
    const span = el('span', 'si-letter', ch);
    span.style.setProperty('--i', String(i));
    node.appendChild(span);
  });
  node.style.setProperty('--letters', String(Math.max(1, title.length)));
  return node;
}

/**
 * Points an element's background at a picture file (the "picture of your own" background).
 * @param {HTMLElement} node The element.
 * @param {string} filePath The picture's path.
 */
function setBackgroundImage(node, filePath) {
  Promise.resolve(window.api && window.api.toFileUrl ? window.api.toFileUrl(filePath) : filePath)
    .then((url) => { if (url) node.style.backgroundImage = `url("${String(url).replace(/"/g, '%22')}")`; })
    .catch(() => {});
}

/**
 * Draws an ident into `host` (the TV's #station-ident, or the setup preview frame), replacing what was there.
 * @param {HTMLElement} host Where to draw it.
 * @param {object} ident A resolveStationIdent result (not the bar or off styles).
 * @param {object} ch The channel config.
 * @param {object} opts Timing.
 * @param {number} opts.durationMs The whole time on screen.
 * @param {number} [opts.elapsedMs=0] How far into it this moment is.
 * @param {number} [opts.atMs] The moment it airs, for the clock; defaults to now on the viewing clock.
 * @param {?object} [opts.placed] A placement from the live overlay layout editor ({ x, y, scale }) for a
 *   lower third or channel readout; null leaves it where its corner setting puts it.
 * @param {boolean} [opts.future=false] Allow a negative elapsed time: the ident waits that long, hidden,
 *   before coming on (a later scene of a network promo).
 */
export function drawStationIdent(host, ident, ch, { durationMs, elapsedMs = 0, atMs = viewNow(), placed = null, future = false }) {
  const text = identText(ident, ch, atMs);
  const colors = identColors(ident, ch);
  host.replaceChildren();
  host.className = [
    'station-ident',
    `si-style-${ident.style}`, `si-motion-${ident.motion}`, `si-exit-${ident.exit}`, `si-bg-${ident.backdrop}`,
    `si-font-${ident.font}`, `si-pos-${ident.position}`, `si-layout-${ident.layout}`, `si-align-${ident.align}`,
    `si-corners-${ident.corners}`, `si-effect-${ident.textEffect}`, `si-case-${ident.case}`,
    `si-num-${ident.numberStyle}`, `si-logo-${ident.logoSize}`, `si-fx-${ident.fx}`,
    ident.border ? 'si-border' : 'si-no-border', ident.ambient ? 'si-ambient' : '',
    placed && PLACEABLE_STYLES.has(ident.style) ? 'si-placed' : '',
  ].filter(Boolean).join(' ');
  if (placed && PLACEABLE_STYLES.has(ident.style)) {
    host.style.setProperty('--si-px', `${placed.x}%`);
    host.style.setProperty('--si-py', `${placed.y}%`);
    host.style.setProperty('--si-ps', String(placed.scale || 1));
  }
  const speed = ident.speedFactor || 1;
  const vars = {
    '--si-main': colors.main,
    '--si-accent': colors.accent,
    // The number chip's ink: dark on a light accent, white on a dark one.
    '--si-accent-ink': readableInk(colors.accent),
    '--si-text': ident.textColor,
    '--si-dur': `${Math.max(1000, durationMs)}ms`,
    '--si-exit': `${ident.exit === 'cut' ? 40 : Math.round((ident.exit === 'tvoff' ? 650 : EXIT_MS) * speed)}ms`,
    '--si-speed': String(speed),
    '--si-scale': String(ident.scale / 100),
    '--si-opacity': String(ident.opacity / 100),
    '--si-dim': String(ident.dim / 100),
    // A negative delay starts every animation part-way through.
    '--si-t': `${-(future ? elapsedMs : Math.max(0, elapsedMs))}ms`,
  };
  Object.entries(vars).forEach(([k, v]) => host.style.setProperty(k, v));

  if (ident.covers) host.appendChild(el('div', 'si-scrim'));
  const panel = el('div', 'si-panel');
  const backdrop = el('div', 'si-backdrop');
  const icon = resolveEffectiveIcon(ch, atMs);
  const usableIcon = icon && !isVideoMediaPath(icon) ? icon : null;
  if (ident.backdrop === 'image') {
    const picture = ident.image || usableIcon;
    if (picture) setBackgroundImage(backdrop, picture);
  }
  panel.appendChild(backdrop);

  const mark = el('div', 'si-mark');
  if (ident.showLogo && usableIcon) {
    const img = el('img', 'si-logo');
    img.alt = '';
    setIconSrc(img, usableIcon);
    mark.appendChild(img);
  }
  if (ident.showNumber && ident.numberStyle !== 'big') mark.appendChild(el('div', 'si-number', text.number));
  if (ident.showNumber && ident.numberStyle === 'big') panel.appendChild(el('div', 'si-bignum', text.number));

  const words = el('div', 'si-words');
  if (ident.showCallsign && text.callsign && text.callsign !== text.title) words.appendChild(el('div', 'si-callsign', text.callsign));
  words.appendChild(titleEl(text.title, ident.motion === 'type'));
  if (text.tagline) words.appendChild(el('div', 'si-tagline', text.tagline));
  if (text.next) words.appendChild(el('div', 'si-next', text.next));

  const body = el('div', 'si-body');
  if (ident.layout === 'nameFirst') {
    body.appendChild(words);
    if (mark.childNodes.length) body.appendChild(mark);
  } else {
    if (mark.childNodes.length) body.appendChild(mark);
    body.appendChild(words);
  }
  panel.appendChild(body);
  if (text.smallPrint) panel.appendChild(el('div', 'si-smallprint', text.smallPrint));
  if (text.clock) panel.appendChild(el('div', 'si-clock', text.clock));
  if (ident.fx !== 'none') panel.appendChild(el('div', 'si-fx'));
  host.appendChild(panel);
}

// ---------- Jingles ----------

/**
 * Plays a generated jingle through the sound-effects bus (master volume and mute apply).
 * @param {string} kind A jingle id (see the Jingle setting); anything else is silent.
 * @param {number} [volume=1] 0-1, on top of the box volume.
 */
export function playIdentJingle(kind, volume = 1) {
  const v = Math.max(0, Math.min(1, volume));
  if (v === 0) return;
  // [freq, delay s, duration ms, wave, gain, endFreq]
  const notes = {
    chime: [[523.25, 0, 420, 'triangle', 0.16], [783.99, 0.26, 420, 'triangle', 0.16], [659.25, 0.52, 420, 'triangle', 0.16], [1046.5, 0.78, 900, 'triangle', 0.14]],
    fanfare: [[392, 0, 150, 'sawtooth', 0.07], [392, 0.17, 150, 'sawtooth', 0.07], [523.25, 0.34, 220, 'sawtooth', 0.08], [659.25, 0.58, 220, 'sawtooth', 0.08], [783.99, 0.82, 800, 'sawtooth', 0.09], [392, 0.82, 800, 'square', 0.04]],
    synth: [[180, 0, 650, 'sawtooth', 0.06, 900], [1318.5, 0.62, 700, 'sine', 0.16], [1975.5, 0.62, 500, 'sine', 0.06]],
    bells: [[1318.5, 0, 900, 'sine', 0.12], [2637, 0, 500, 'sine', 0.04], [1174.7, 0.3, 900, 'sine', 0.12], [987.8, 0.6, 1200, 'sine', 0.12], [1975.5, 0.6, 600, 'sine', 0.04]],
    news: [[220, 0, 180, 'square', 0.07], [220, 0.2, 180, 'square', 0.07], [329.6, 0.4, 600, 'sawtooth', 0.08], [440, 0.4, 600, 'square', 0.05], [880, 0.4, 600, 'sine', 0.06]],
    arcade: [[523.25, 0, 90, 'square', 0.07], [659.25, 0.09, 90, 'square', 0.07], [783.99, 0.18, 90, 'square', 0.07], [1046.5, 0.27, 90, 'square', 0.07], [1318.5, 0.36, 300, 'square', 0.07]],
    whoosh: [[300, 0, 500, 'sine', 0.05, 1600], [1600, 0.45, 600, 'triangle', 0.12]],
    // A converter's two short tuning beeps.
    converter: [[1200, 0, 70, 'square', 0.06], [1600, 0.11, 110, 'square', 0.06]],
    // A slow, soft major chord with a little lilt, like a community channel's background music.
    organ: [[261.6, 0, 1600, 'sine', 0.07], [329.6, 0.02, 1600, 'sine', 0.06], [392, 0.04, 1600, 'sine', 0.06], [523.25, 0.5, 1100, 'triangle', 0.05], [659.25, 0.9, 900, 'triangle', 0.05]],
    beep: [[1000, 0, 450, 'sine', 0.14]],
  }[kind];
  if (!notes) return;
  if (kind === 'whoosh') playNoiseBurst({ duration: 550, gain: 0.18 * v, filterFreq: 1400 });
  notes.forEach(([freq, delay, duration, type, gain, endFreq]) => playTone({ freq, delay, duration, type, gain: gain * v, endFreq }));
}

// ---------- On air ----------

let duckActive = false;

/**
 * Turns the show's sound down or off under a covering ident, or back up.
 * @param {?number} gain The multiplier, or null to restore.
 */
function setProgramDuck(gain) {
  S.stationIdDuckGain = gain;
  duckActive = gain != null;
  applyVolume();
}

/**
 * Puts a text-only station ID on screen: the channel's generated ident (no pool
 * entry), or the bar with a pool entry's own text.
 * @param {object} ch The channel config.
 * @param {object} brk The resolved break: `{ entry, windowStart, windowEnd }`.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.sound=true] Play its jingle (off for the time machine's silent preview).
 * @param {number} [opts.seed] Overrides the airing's seed (a setup preview picks fresh each time).
 * @param {boolean} [opts.always=false] Show it even on a slot "How often it airs" skips (previews).
 */
export function showStationId(ch, brk, { sound = true, seed, always = false } = {}) {
  const entry = brk && brk.entry;
  const atMs = viewNow();
  const block = entry ? null : identBlockAt(ch, brk.windowStart);
  const ident = entry ? null : resolveStationIdent(ch, S.config, seed != null ? seed : brk.windowStart, block, brk.windowStart);
  if (ident && !always && !identAirsAt(ident.frequency, brk.windowStart, S.config.stationId && S.config.stationId.intervalMinutes)) {
    hideStationId();
    return;
  }
  if (!ident || ident.style === 'bar') {
    hideIdentOnly();
    stationIdNameEl.textContent = (entry && entry.text) || (ch.name || `CHANNEL ${ch.number}`).toUpperCase();
    stationIdBarEl.classList.add('show');
    if (sound) playConfiguredSound('card', ch.number);
    return;
  }
  stationIdBarEl.classList.remove('show');
  if (ident.style === 'off') {
    hideIdentOnly();
    return;
  }
  const durationMs = Math.max(1000, brk.windowEnd - brk.windowStart);
  const elapsedMs = Math.max(0, atMs - brk.windowStart);
  drawStationIdent(stationIdentEl, ident, ch, { durationMs, elapsedMs, atMs: brk.windowStart, placed: savedOverlayLayout('station-ident-spot') });
  stationIdentEl.classList.remove('hidden');
  if (ident.covers && ident.programSound !== 'keep') setProgramDuck(ident.programSound === 'mute' ? 0 : ident.duckPct / 100);
  else if (duckActive) setProgramDuck(null);
  if (sound && elapsedMs < JINGLE_LATE_MS && !playConfiguredSound('stationId', ch.number)) playIdentJingle(ident.sound, ident.jingleVolume / 100);
}

/**
 * Hides the generated ident and restores the show's sound, leaving the bar alone.
 */
function hideIdentOnly() {
  if (stationIdentEl && !stationIdentEl.classList.contains('hidden')) {
    stationIdentEl.classList.add('hidden');
    stationIdentEl.replaceChildren();
  }
  if (duckActive) setProgramDuck(null);
}

/**
 * Takes any station ID off screen (the bar and the generated ident) and restores the show's sound.
 */
export function hideStationId() {
  stationIdBarEl.classList.remove('show');
  hideIdentOnly();
}

let previewTimer = null;

/**
 * Shows a channel's generated station ID on the TV now, once, for setup's PREVIEW ON TV. A fresh
 * seed each time, so "a different one each time" choices show their variety.
 * @param {object} ch The channel config.
 */
export function previewStationIdOnTv(ch) {
  const now = viewNow();
  const brk = { entry: null, windowStart: now, windowEnd: now + channelIdTextDurationS(ch, resolveActiveSource(ch, now).block) * 1000 };
  clearTimeout(previewTimer);
  showStationId(ch, brk, { seed: Date.now(), always: true });
  // Taken down when it ends, unless a real station ID has the screen by then.
  previewTimer = setTimeout(() => { if (S.activeBreakKind !== 'channelId') hideStationId(); }, brk.windowEnd - now);
}

// ---------- Generated bump-ins and bump-outs ----------

/**
 * The ident a generated bump-in or bump-out shows: the channel's station ID look (a block's own
 * first), always covering the picture, with the bumper's wording as its main line and the channel
 * name under it.
 * @param {object} ch The channel config.
 * @param {object} brk The resolved break segment (`entry.kind` 'in' or 'out', its window).
 * @returns {object} A resolveStationIdent-shaped ident.
 */
export function generatedBumperIdent(ch, brk) {
  const block = identBlockAt(ch, brk.windowStart);
  // The daypart on when it airs can set its own look and words (docs/design/20 C5).
  const where = { ch, block, config: S.config, atMs: brk.windowStart };
  const ident = resolveStationIdent(ch, S.config, brk.windowStart, block, brk.windowStart);
  const chosen = settingFor('commercials-auto-bump-style', where);
  const style = chosen === 'same' ? (ident.covers ? ident.style : 'fullscreen') : chosen;
  const kind = brk.entry && brk.entry.kind === 'out' ? 'out' : 'in';
  const template = settingFor(kind === 'out' ? 'commercials-auto-bump-out-text' : 'commercials-auto-bump-in-text', where);
  let show;
  try {
    const pos = computeLivePosition(ch);
    show = pos && pos.file ? getDisplayTitle(pos.file).toUpperCase() : '';
  } catch (e) { show = ''; }
  const line = pickAlternative(template, `${ch.number}:${brk.windowStart}`, `bump-${kind}`)
    .replace(/\{show\}/g, show || 'OUR PROGRAM');
  return {
    ...ident,
    style,
    covers: true,
    title: line || (kind === 'out' ? 'AND NOW, BACK TO OUR PROGRAM' : 'WE’LL BE RIGHT BACK'),
    tagline: '{channel}',
    showNext: false,
    showClock: false,
    smallPrint: '',
    sound: settingFor('commercials-auto-bump-sound', where) === 'none' ? 'none' : ident.sound,
  };
}

/**
 * Draws the classic sign-off's closing message (or sign-on's good morning) in the channel's generated station ID
 * look, full screen, for its window (docs/design/19 §9).
 * @param {object} ch The channel config.
 * @param {object} brk The sequence's message segment (`type` 'signOff' or 'signOn').
 */
export function showSignOffMessage(ch, brk) {
  const block = identBlockAt(ch, brk.windowStart);
  const ident = resolveStationIdent(ch, S.config, brk.windowStart, block, brk.windowStart);
  const where = { ch, block, config: S.config, atMs: brk.windowStart };
  const words = brk.type === 'signOn'
    ? 'GOOD MORNING. THIS IS {channel}'
    : String(settingFor('signoff-message', where) || 'THIS CONCLUDES OUR BROADCAST DAY');
  const atMs = viewNow();
  stationIdBarEl.classList.remove('show');
  drawStationIdent(stationIdentEl, { ...ident, style: 'fullscreen', covers: true, title: words, tagline: '{channel}', showNext: false, showClock: false }, ch, {
    durationMs: Math.max(1000, brk.windowEnd - brk.windowStart), elapsedMs: Math.max(0, atMs - brk.windowStart), atMs: brk.windowStart,
  });
  stationIdentEl.classList.remove('hidden');
}

/**
 * The channel's generated station ID for a slot between programs (PROGRAMMING › STATION PROGRAMMING › "Station
 * IDs air: between programs"): its own look, covering the picture since the show waits for it.
 * @param {object} ch The channel config.
 * @param {object} brk The planned segment.
 * @returns {object} The ident to draw.
 */
export function generatedBetweenIdent(ch, brk) {
  const block = identBlockAt(ch, brk.windowStart);
  const ident = resolveStationIdent(ch, S.config, brk.windowStart, block, brk.windowStart);
  return { ...ident, style: ident.covers ? ident.style : 'fullscreen', covers: true };
}

/**
 * Puts a generated bump-in or bump-out on screen for its window. The show is already paused by the
 * break; this only draws over it (and plays the jingle when seen from the start).
 * @param {object} ch The channel config.
 * @param {object} brk The resolved break segment.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.sound=true] Play its jingle.
 */
export function showGeneratedBumper(ch, brk, { sound = true } = {}) {
  if (brk.entry && brk.entry.kind === 'promo') {
    showGeneratedPromo(ch, brk, { sound });
    return;
  }
  // A station ID planned between programs: the channel's own generated ID, full screen while the show waits.
  const ident = brk.entry && brk.entry.kind === 'ident' ? generatedBetweenIdent(ch, brk) : generatedBumperIdent(ch, brk);
  const atMs = viewNow();
  const durationMs = Math.max(1000, brk.windowEnd - brk.windowStart);
  const elapsedMs = Math.max(0, atMs - brk.windowStart);
  stationIdBarEl.classList.remove('show');
  drawStationIdent(stationIdentEl, ident, ch, { durationMs, elapsedMs, atMs: brk.windowStart });
  stationIdentEl.classList.remove('hidden');
  if (duckActive) setProgramDuck(null);
  if (sound && elapsedMs < JINGLE_LATE_MS) playIdentJingle(ident.sound, ident.jingleVolume / 100);
}

// ---------- Generated network promos ----------

/**
 * The next few programs after a moment, as "8:00 PM  THE DUEL" lines, for a promo's lineup scene.
 * @param {object} ch The channel config.
 * @param {number} fromMs From when, in ms.
 * @param {number} [count=3] How many.
 * @returns {string[]} The lines.
 */
export function promoLineup(ch, fromMs, count = 3) {
  try {
    return getChannelSchedule(ch, fromMs, fromMs + 6 * 3600000)
      .filter((e) => e.start > fromMs && e.file)
      .slice(0, count)
      .map((e) => `${formatClock(new Date(e.start))}  ${getDisplayTitle(e.file).toUpperCase()}`);
  } catch (e) {
    return [];
  }
}

/**
 * The scenes of a generated network promo, each an ident with its share of the spot: a headline,
 * what's coming up (when the setting is on and the schedule has something), and an end card.
 * @param {object} ch The channel config.
 * @param {object} brk The resolved break segment (the promo's window).
 * @returns {Array<{ident: object, startMs: number, durationMs: number}>} The scenes, in order.
 */
export function generatedPromoScenes(ch, brk) {
  const block = identBlockAt(ch, brk.windowStart);
  // The daypart on when it airs can set its own look and words (docs/design/20 C5).
  const where = { ch, block, config: S.config, atMs: brk.windowStart };
  const base = resolveStationIdent(ch, S.config, brk.windowStart, block, brk.windowStart);
  const chosen = settingFor('commercials-auto-promo-style', where);
  const style = chosen === 'same' ? (base.covers ? base.style : 'fullscreen') : chosen;
  const seed = `${ch.number}:${brk.windowStart}`;
  const headline = pickAlternative(settingFor('commercials-auto-promo-headline', where), seed, 'promo-headline') || 'THIS IS {channel}';
  const closer = pickAlternative(settingFor('commercials-auto-promo-closer', where), seed, 'promo-closer') || base.tagline;
  const lineup = settingFor('commercials-auto-promo-lineup', where) ? promoLineup(ch, brk.windowStart) : [];
  const common = { ...base, style, covers: true, showClock: false, showNext: false, smallPrint: '', tagline: '' };
  const total = Math.max(3000, brk.windowEnd - brk.windowStart);
  // The middle scenes: what's booked (this channel's grid, then another channel's), then the lineup.
  const middle = [...bookedPromoScenes(ch, brk.windowStart, where).map((scene) => ({ ...common, ...scene, showLogo: false }))];
  if (lineup.length) middle.push({ ...common, title: 'COMING UP', tagline: lineup.join('\n'), showLogo: false });
  const parts = middle.length
    ? [[{ ...common, title: headline }, 0.28], ...middle.map((ident) => [ident, 0.47 / middle.length]), [null, 0.25]]
    : [[{ ...common, title: headline }, 0.5], [null, 0.5]];
  // The end card: the channel's name and slogan, the small print and the jingle's sting.
  parts[parts.length - 1][0] = { ...common, title: '{channel}', tagline: closer || '', smallPrint: base.smallPrint, showCallsign: true, motion: base.motion === 'type' ? 'zoom' : base.motion };
  let at = 0;
  return parts.map(([ident, share]) => {
    const durationMs = Math.round(total * share);
    const scene = { ident, startMs: at, durationMs };
    at += durationMs;
    return scene;
  });
}

/**
 * The TONIGHT AT scenes of a promo from the grid (docs/design/20 C7): this channel's next booked show or
 * special, and another channel's when the promo is set to promote one. A channel with no grid adds none.
 * @param {object} ch The channel the promo airs on.
 * @param {number} atMs When the promo airs.
 * @param {object} where Where settings are read (`{ ch, block, config, atMs }`).
 * @returns {Array<{title: string, tagline: string}>} The scenes' words.
 */
export function bookedPromoScenes(ch, atMs, where) {
  if (!settingFor('commercials-auto-promo-tonight', where)) return [];
  const scene = (target, onOther) => {
    const next = nextBookedAiring(target, atMs);
    if (!next) return null;
    const show = (next.label || (next.files[0] ? getDisplayTitle(next.files[0]) : '')).toUpperCase();
    const episode = next.kind === 'slot' && next.files[0] ? getDisplayTitle(next.files[0]) : '';
    const lines = [show];
    if (episode && episode.toUpperCase() !== show) lines.push(`“${episode}”`);
    if (next.isNew) lines.push(next.kind === 'slot' ? 'ALL NEW' : 'A SPECIAL PRESENTATION');
    if (next.kind === 'marathon') lines.push('MARATHON');
    const when = promoWhen(next.startMs, atMs, formatClock);
    return { title: onOther ? `${when} ON ${(onOther.name || `CH ${formatChannelNumber(onOther.number)}`).toUpperCase()}` : when, tagline: lines.join('\n') };
  };
  const out = [];
  const own = scene(ch, null);
  if (own) out.push(own);
  const otherNumber = Number(settingFor('commercials-auto-promo-other', where)) || 0;
  const other = otherNumber > 0 && otherNumber !== ch.number ? channelByNumber(otherNumber) : null;
  const theirs = other ? scene(other, other) : null;
  if (theirs) out.push(theirs);
  return out;
}

/**
 * Puts a generated network promo on screen for its window: its scenes stacked, each coming on and
 * going off at its own time, so a look part-way in (tuning in, the time machine) lands mid-scene.
 * @param {object} ch The channel config.
 * @param {object} brk The resolved break segment.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.sound=true] Play the jingle (from the start only).
 * @param {HTMLElement} [opts.host] Where to draw it (the setup preview); the TV's station ID layer by default.
 * @param {number} [opts.atMs] The moment being shown; the viewing clock by default.
 */
export function showGeneratedPromo(ch, brk, { sound = true, host = stationIdentEl, atMs = viewNow() } = {}) {
  const scenes = generatedPromoScenes(ch, brk);
  const elapsedMs = Math.max(0, atMs - brk.windowStart);
  if (host === stationIdentEl) stationIdBarEl.classList.remove('show');
  host.replaceChildren();
  host.className = 'station-ident si-promo';
  scenes.forEach((scene) => {
    const layer = document.createElement('div');
    host.appendChild(layer);
    drawStationIdent(layer, scene.ident, ch, { durationMs: scene.durationMs, elapsedMs: elapsedMs - scene.startMs, atMs: brk.windowStart, future: true });
  });
  host.classList.remove('hidden');
  if (host === stationIdentEl && duckActive) setProgramDuck(null);
  if (sound && elapsedMs < JINGLE_LATE_MS && scenes[0]) playIdentJingle(scenes[0].ident.sound, scenes[0].ident.jingleVolume / 100);
}
