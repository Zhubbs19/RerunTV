// Controller button icons in the on-screen hints. While a controller with
// lettered face buttons (A B X Y, LB/RB, LT/RT, View, Menu) is the last thing
// used, the hint bars show its buttons instead of keyboard letters or remote
// words; a key press or the mouse switches them straight back.
// html[data-input] is "gamepad" while the icons are up (overlays.css hides the
// hints a controller has no button for).
//
// Which button stands for a hint comes from the saved assignments
// (`config.gamepad.buttons`, tv/gamepad.js), so a reassigned button shows
// where it now is. The parsing is pure (node:test covers it); installPadGlyphs
// is the DOM half.
import { GAMEPAD_CONTROLS, GUIDE_TARGETS, gamepadSettings, gamepadTarget, onGamepadActivity } from './gamepad.js';

/**
 * @typedef {object} PadGlyph One button icon.
 * @property {string} kind `'face'`, `'shoulder'`, `'system'`, `'dpad'` or `'stick'`.
 * @property {string} label Text printed on the icon (or the icon's spoken name).
 * @property {string} [tone] Face button colour key (`'a'`, `'b'`, `'x'`, `'y'`).
 * @property {string} [icon] System button icon (`'view'`, `'menu'`, `'home'`).
 * @property {string} [dirs] D-pad or stick arms to light (`'u'`, `'d'`, `'l'`, `'r'`, `'ud'`, `'lr'`).
 */

const FACE = { 0: 'A', 1: 'B', 2: 'X', 3: 'Y' };
const SHOULDER = { 4: 'LB', 5: 'RB', 6: 'LT', 7: 'RT' };
const SYSTEM = { 8: ['view', 'View'], 9: ['menu', 'Menu'], 16: ['home', 'Home'] };
const DPAD = { 12: 'u', 13: 'd', 14: 'l', 15: 'r' };
const STICK_CLICK = { 10: 'LS', 11: 'RS' };

/**
 * Tests whether a controller has the lettered button layout these icons draw.
 * Matches the XInput driver name and the vendor id browsers append for that layout's maker.
 * @param {?string} id `Gamepad.id`.
 * @returns {boolean} True for a lettered-layout controller.
 */
export function letteredPad(id) {
  return /xinput|vendor:\s*045e|^045e-/i.test(String(id || ''));
}

/**
 * The icon for one control.
 * @param {string} control A control id from GAMEPAD_CONTROLS.
 * @returns {?PadGlyph} The icon, or null for an unknown control.
 */
export function glyphFor(control) {
  const id = String(control);
  if (FACE[id]) return { kind: 'face', label: FACE[id], tone: FACE[id].toLowerCase() };
  if (SHOULDER[id]) return { kind: 'shoulder', label: SHOULDER[id] };
  if (SYSTEM[id]) return { kind: 'system', icon: SYSTEM[id][0], label: SYSTEM[id][1] };
  if (DPAD[id]) return { kind: 'dpad', dirs: DPAD[id], label: 'D-pad' };
  if (STICK_CLICK[id]) return { kind: 'stick', label: STICK_CLICK[id] };
  const axis = /^axis([0-3])([+-])$/.exec(id);
  if (axis) {
    const vertical = axis[1] === '1' || axis[1] === '3';
    const dirs = vertical ? (axis[2] === '-' ? 'u' : 'd') : (axis[2] === '-' ? 'l' : 'r');
    return { kind: 'stick', label: Number(axis[1]) < 2 ? 'LS' : 'RS', dirs };
  }
  return null;
}

/**
 * The control a target is assigned to: the first in GAMEPAD_CONTROLS order, so a
 * D-pad direction wins over the stick and B over View.
 * @param {?object} bindings `config.gamepad.buttons`.
 * @param {string} target A RemoteKey (`'ok'`, `'guide'`…).
 * @returns {?string} The control id, or null when no control does it.
 */
export function controlFor(bindings, target) {
  const hit = GAMEPAD_CONTROLS.find((control) => gamepadTarget(bindings, control.id) === target)
    // A GUIDE hint still gets an icon when the pad only has Mini guide / Full page guide buttons.
    || (target === 'guide' && GAMEPAD_CONTROLS.find((control) => GUIDE_TARGETS[gamepadTarget(bindings, control.id)]));
  return hit ? hit.id : null;
}

/**
 * Icons for a group of targets that one hint names together. Two opposite D-pad
 * directions become one D-pad icon with both arms lit.
 * @param {?object} bindings `config.gamepad.buttons`.
 * @param {string[]} targets RemoteKeys.
 * @returns {PadGlyph[]} The icons; empty when any target has no control.
 */
export function glyphsFor(bindings, targets) {
  const glyphs = [];
  for (const target of targets) {
    const control = controlFor(bindings, target);
    const glyph = control && glyphFor(control);
    if (!glyph) return [];
    glyphs.push(glyph);
  }
  if (glyphs.length === 2 && glyphs.every((g) => g.kind === 'dpad' || (g.kind === 'stick' && g.dirs))
    && glyphs[0].kind === glyphs[1].kind && glyphs[0].label === glyphs[1].label) {
    return [{ ...glyphs[0], dirs: glyphs[0].dirs + glyphs[1].dirs }];
  }
  return glyphs;
}

// Remote words in TV-mode hints. MENU only counts before a colon ("MENU: DOCK"),
// because "HOLD OK: MENU" names what the hold opens.
const TV_TOKENS = [
  [/CH\s*▲▼/, ['chDown', 'chUp']],
  [/▲▼/, ['up', 'down']],
  [/◀▶/, ['left', 'right']],
  [/◀/, ['left']],
  [/▶/, ['right']],
  [/●(?=\s*GUIDE)/, ['guide']],
  [/●(?=\s*INFO)/, ['info']],
  [/\bOK\b/, ['ok']],
  [/\bBACK\b/, ['back']],
  [/\bMENU\b(?=:)/, ['menu']],
  [/⌂/, ['live']], // stands in for the Back to live button (LIVE_MARK)
];
// On a controller, B closes the time machine where it is and Back to live
// (View) goes live, so the time machine's "BACK LIVE" reads as both.
const LIVE_MARK = '⌂';

/**
 * A TV-mode hint with its remote words swapped for the controller buttons that do them.
 * @param {string} text The hint's text.
 * @param {?object} bindings `config.gamepad.buttons`.
 * @returns {Array<string|PadGlyph[]>} Text pieces and icon groups, in order.
 */
export function tvHintSegments(text, bindings) {
  const out = [];
  let rest = String(text).replace(/\bBACK LIVE\b/,
    controlFor(bindings, 'live') ? `BACK CLOSE\u00a0\u00a0 ${LIVE_MARK} LIVE` : 'BACK CLOSE');
  while (rest) {
    let best = null;
    TV_TOKENS.forEach(([re, targets]) => {
      const m = re.exec(rest);
      if (m && (!best || m.index < best.index)) best = { index: m.index, length: m[0].length, targets };
    });
    if (!best) { out.push(rest); break; }
    const glyphs = glyphsFor(bindings, best.targets);
    if (best.index) out.push(rest.slice(0, best.index));
    out.push(glyphs.length ? glyphs : rest.substr(best.index, best.length));
    rest = rest.slice(best.index + best.length);
  }
  return mergeText(out);
}

// Keyboard keys in desktop hints → what a controller button does instead
// (tv/input.js's GAMEPAD_DESKTOP_KEYS read backwards; T opens the time machine,
// as either trigger does).
const DESKTOP_KEYS = {
  '↑↓': ['up', 'down'], '←→': ['left', 'right'], '↑': ['up'], '↓': ['down'], '←': ['left'], '→': ['right'],
  ENTER: ['ok'], ESC: ['back'], L: ['live'], I: ['info'], G: ['guide'], '?': ['menu'], M: ['mute'], K: ['captions'],
  U: ['audioTrack'], R: ['record'], T: ['fastForward'], BACKSPACE: ['last'], '+': ['volUp'], '-': ['volDown'],
};

/**
 * One desktop hint item ("G / ESC CLOSE") with its leading keys swapped for buttons.
 * @param {string} item The item text.
 * @param {?object} bindings `config.gamepad.buttons`.
 * @returns {?Array<string|PadGlyph[]>} The pieces, or null when no key in it has a button.
 */
function desktopItem(item, bindings) {
  const words = item.trim().split(/\s+/);
  const groups = [];
  let i = 0;
  for (; i < words.length; i++) {
    const parts = words[i] === '/' ? [] : words[i].split('/').filter(Boolean);
    if (words[i] !== '/' && !parts.every((part) => DESKTOP_KEYS[part.toUpperCase()])) break;
    parts.forEach((part) => {
      const glyphs = glyphsFor(bindings, DESKTOP_KEYS[part.toUpperCase()]);
      if (glyphs.length) groups.push(glyphs);
    });
  }
  if (!groups.length || i >= words.length) return null;
  const out = [];
  groups.forEach((glyphs, n) => { if (n) out.push(' / '); out.push(glyphs); });
  out.push(` ${words.slice(i).join(' ')}`);
  return out;
}

/**
 * A desktop hint with its keyboard keys swapped for controller buttons. A span
 * may hold several items spaced apart (the time machine's); items with no
 * button are left out.
 * @param {string} text The hint's text.
 * @param {?object} bindings `config.gamepad.buttons`.
 * @returns {?Array<string|PadGlyph[]>} The pieces, or null when nothing in it has a button.
 */
export function desktopHintSegments(text, bindings) {
  const items = String(text).split(/\s{2,}/).map((item) => desktopItem(item, bindings)).filter(Boolean);
  if (!items.length) return null;
  const out = [];
  items.forEach((item, n) => { if (n) out.push('   '); out.push(...item); });
  return mergeText(out);
}

/**
 * Joins neighbouring text pieces.
 * @param {Array<string|PadGlyph[]>} parts The pieces.
 * @returns {Array<string|PadGlyph[]>} The same pieces with adjacent strings joined.
 */
function mergeText(parts) {
  return parts.reduce((out, part) => {
    if (typeof part === 'string' && typeof out[out.length - 1] === 'string') out[out.length - 1] += part;
    else out.push(part);
    return out;
  }, []);
}

// ---------- DOM ----------

const SVG_NS = 'http://www.w3.org/2000/svg';
const HINT_SPANS = '.hint-bar > span, .guide-hint > span, .vcr-hint > span';

/**
 * An SVG element with attributes.
 * @param {string} tag The tag name.
 * @param {object} attrs Attributes.
 * @returns {SVGElement} The element.
 */
function svg(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
  return el;
}

/**
 * Draws one icon.
 * @param {PadGlyph} glyph The icon.
 * @returns {HTMLElement} A `.pad-glyph` span.
 */
export function glyphElement(glyph) {
  const el = document.createElement('span');
  el.className = `pad-glyph pad-${glyph.kind}${glyph.tone ? ` pad-${glyph.tone}` : ''}`;
  el.setAttribute('role', 'img');
  const dirNames = { u: 'up', d: 'down', l: 'left', r: 'right' };
  const dirs = (glyph.dirs || '').split('').map((d) => dirNames[d]).join(' and ');
  el.setAttribute('aria-label', `${glyph.label}${dirs ? ` ${dirs}` : ''}${glyph.kind === 'face' ? ' button' : ''}`);
  if (glyph.kind === 'dpad') {
    const icon = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    const arms = { u: [8.5, 1, 7, 8.5], d: [8.5, 14.5, 7, 8.5], l: [1, 8.5, 8.5, 7], r: [14.5, 8.5, 8.5, 7] };
    icon.appendChild(svg('path', { class: 'pad-dpad-base', d: 'M8.5 1h7v7.5H23v7h-7.5V23h-7v-7.5H1v-7h7.5z' }));
    glyph.dirs.split('').forEach((d) => {
      const [x, y, w, h] = arms[d];
      icon.appendChild(svg('rect', { class: 'pad-dpad-on', x, y, width: w, height: h, rx: 1 }));
    });
    el.appendChild(icon);
  } else if (glyph.kind === 'system') {
    const icon = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    if (glyph.icon === 'view') {
      icon.appendChild(svg('rect', { x: 9, y: 5, width: 9, height: 8, rx: 1.5 }));
      icon.appendChild(svg('rect', { x: 5, y: 10, width: 9, height: 8, rx: 1.5 }));
    } else if (glyph.icon === 'menu') {
      [7, 12, 17].forEach((y) => icon.appendChild(svg('line', { x1: 6, x2: 18, y1: y, y2: y })));
    } else {
      icon.appendChild(svg('circle', { cx: 12, cy: 12, r: 6 }));
    }
    el.appendChild(icon);
  } else {
    el.textContent = glyph.label;
    if (glyph.kind === 'stick' && glyph.dirs) {
      const arrows = { u: '▲', d: '▼', l: '◀', r: '▶' };
      const dir = document.createElement('span');
      dir.className = 'pad-stick-dir';
      dir.textContent = glyph.dirs.split('').map((d) => arrows[d]).join('');
      el.appendChild(dir);
    }
  }
  return el;
}

/**
 * Fills an element from hint pieces.
 * @param {HTMLElement} el The hint span.
 * @param {Array<string|PadGlyph[]>} parts The pieces.
 */
function fill(el, parts) {
  el.textContent = '';
  parts.forEach((part) => {
    if (typeof part === 'string') el.appendChild(document.createTextNode(part));
    else part.forEach((glyph) => el.appendChild(glyphElement(glyph)));
  });
}

/**
 * The text a hint span had before icons replaced it.
 * @param {HTMLElement} span The hint span.
 * @returns {string} Its original text.
 */
function originalText(span) {
  if (span.dataset.padOriginal == null) return span.textContent;
  const tmp = document.createElement('span');
  tmp.innerHTML = span.dataset.padOriginal;
  return tmp.textContent;
}

/**
 * Puts every hint span back the way it was.
 */
function restoreHints() {
  document.querySelectorAll(HINT_SPANS).forEach((span) => {
    if (span.dataset.padOriginal != null) {
      span.innerHTML = span.dataset.padOriginal;
      delete span.dataset.padOriginal;
    }
    span.classList.remove('pad-unmapped');
  });
}

/**
 * Draws controller buttons into every hint span that has them.
 * @param {?object} bindings `config.gamepad.buttons`.
 */
function drawHints(bindings) {
  const tv = document.documentElement.dataset.mode === 'tv';
  document.querySelectorAll(HINT_SPANS).forEach((span) => {
    if ((span.dataset.hintMode === 'tv') !== tv) return;
    const text = originalText(span);
    const parts = tv ? tvHintSegments(text, bindings) : desktopHintSegments(text, bindings);
    const changed = parts && parts.some((part) => typeof part !== 'string');
    if (span.dataset.padOriginal == null && changed) span.dataset.padOriginal = span.innerHTML;
    if (changed) fill(span, parts);
    else if (span.dataset.padOriginal != null) { span.innerHTML = span.dataset.padOriginal; delete span.dataset.padOriginal; }
    span.classList.toggle('pad-unmapped', !tv && !changed);
  });
}

/**
 * Switches the hints between controller buttons and keys as the input changes:
 * a press on a lettered-layout controller shows its buttons; a real key press,
 * a click or a mouse move puts the keys back. Mode changes and reassigned
 * buttons redraw on the next press.
 * @param {object} opts Options.
 * @param {() => object} opts.config Returns the current app config.
 */
export function installPadGlyphs({ config }) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  let drawnFor = null; // signature of what the icons were last drawn for
  const signature = (cfg) => `${root.dataset.mode}|${JSON.stringify(cfg.buttons)}`;

  const useKeys = () => {
    if (root.dataset.input !== 'gamepad') return;
    delete root.dataset.input;
    drawnFor = null;
    restoreHints();
  };
  const useGamepad = () => {
    const cfg = gamepadSettings(config());
    const sig = signature(cfg);
    if (root.dataset.input === 'gamepad' && drawnFor === sig) return;
    root.dataset.input = 'gamepad';
    drawnFor = sig;
    drawHints(cfg.buttons);
  };

  onGamepadActivity((info) => {
    if (info.type !== 'press' || !info.active) return;
    const cfg = gamepadSettings(config());
    if (cfg.glyphs && letteredPad(info.pad)) useGamepad();
    else useKeys();
  });
  // Only real input switches back: the controller's own desktop presses are
  // synthetic key events (tv/input.js's dispatchDefaultKey).
  window.addEventListener('keydown', (e) => { if (e.isTrusted && !window.__remoteKeyDispatch) useKeys(); }, true);
  window.addEventListener('pointerdown', (e) => { if (e.isTrusted) useKeys(); }, true);
  window.addEventListener('mousemove', (e) => {
    if (e.isTrusted && Math.abs(e.movementX) + Math.abs(e.movementY) > 6) useKeys();
  }, true);
  // TV ⇄ desktop swaps which hint spans show; redraw for the new set.
  new MutationObserver(() => {
    if (root.dataset.input !== 'gamepad') return;
    restoreHints();
    drawnFor = null;
    useGamepad();
  }).observe(root, { attributes: true, attributeFilter: ['data-mode'] });
}
