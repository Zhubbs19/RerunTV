// The setup screen with a remote (docs/design/15 §2–§4): one navigator for the
// phone's D-pad, a game controller, a USB IR receiver or the Android client. The setup
// screen was built for a mouse and keyboard; this lets every remote move around
// it, change its controls and get back out.
//
// - Four zones (data-nav-zone in index.html): the sidebar, the header (help and
//   search), the page content and the status bar. Focus moves by position inside
//   a zone and leaves it only at an edge; each zone remembers where it was.
// - ◀▶ change the focused list, slider, number or segmented choice; OK presses,
//   switches, or opens the on-screen keyboard on a text box; CH ▲▼ page the
//   content; MENU (or a long OK) opens a row's ⋯ menu.
// - Back climbs: close the ⋯ menu, back to the list's selected row, back to the
//   sidebar, then back to live TV.
//
// tv/input.js calls remoteOnSetup for every remote; the pure rules are in
// tv/setup-nav-model.js. A physical keyboard in desktop mode never comes here.
import { setupScreen } from '../core/dom.js';
import { viewNow } from '../core/state.js';
import { isTvMode } from './usage-mode.js';
import { focusables, nextSpatialIndex } from '../ui/focus.js';
import { Menu } from '../ui/menu.js';
import { openChoicePicker, openColorPicker, openDateTimePicker } from '../ui/tv-pickers.js';
import { LONG_SELECT, backStep, setupHint, stepInputValue, toDateTimeLocal, zoneExit } from './setup-nav-model.js';

// html class while a remote or controller is driving: on the setup screen it shows
// the focus ring and the hint line, and everywhere the focus flash
// (overlays.css). The mouse clears it (tv/input.js).
export const REMOTE_NAV_CLASS = 'remote-nav';

const DIRECTIONS = new Set(['up', 'down', 'left', 'right']);
const ROW_MENU_HOST = '[data-row-menu]';
const OPEN_MENU = '.row-menu';
const NATIVE_CONTROL = /^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/;
// A list + detail page's two panes (ui/list-detail.js markers): moves stay in
// the pane focus is in until its edge.
const PANES = '[data-ui-list], [data-ui-detail]';
// A row a list reorders by dragging; MENU on it offers Move… (docs/design/15 §4).
const DRAGGABLE = '[draggable="true"]';
const CONTROL_INSIDE = 'button, input, select, textarea, [href], [tabindex]';

// Last focused element per zone; the content zone's is kept per section, so
// coming back to a section returns to the control that was in use there.
const remembered = new Map();

/**
 * Whether the setup screen is showing.
 * @returns {boolean} True while setup is on screen.
 */
export function setupShowing() {
  return !!setupScreen && !setupScreen.classList.contains('hidden');
}

/**
 * Marks the page as remote-driven: the focus ring and the hint line show.
 */
export function markRemoteNav() {
  const root = document.documentElement;
  if (!root.classList.contains(REMOTE_NAV_CLASS)) {
    root.classList.add(REMOTE_NAV_CLASS);
    updateHint();
    reportPickerContext();
  }
}

/**
 * Tells main whether a remote is in use here, which the File & folder picker
 * setting's AUTO goes by (main/ui/pickers.js): TV mode, or a remote driving setup.
 */
export function reportPickerContext() {
  const remote = isTvMode() || document.documentElement.classList.contains(REMOTE_NAV_CLASS);
  if (window.api && typeof window.api.setPickerContext === 'function') window.api.setPickerContext({ remote });
}

/**
 * The section the sidebar has open, as its `data-tab` value.
 * @returns {string} The open section, or '' when none is marked.
 */
function activeSection() {
  const btn = setupScreen.querySelector('.setup-tab-btn.active');
  return (btn && btn.dataset.tab) || '';
}

/**
 * The key a zone's remembered focus is stored under.
 * @param {string} zone The zone.
 * @returns {string} The key.
 */
function memoryKey(zone) {
  return zone === 'content' ? `content:${activeSection()}` : zone;
}

/**
 * The element that holds a zone.
 * @param {string} zone The zone name.
 * @returns {?HTMLElement} The zone's element.
 */
function zoneEl(zone) {
  return setupScreen.querySelector(`[data-nav-zone="${zone}"]`);
}

/**
 * The zone an element sits in.
 * @param {?Element} el The element.
 * @returns {?string} The zone name, or null outside every zone.
 */
function zoneOf(el) {
  const host = el && el.closest && el.closest('[data-nav-zone]');
  return host && setupScreen.contains(host) ? host.dataset.navZone : null;
}

/**
 * The controls a remote can land on in a zone: focusable, shown, and not a
 * stand-in the page hides from assistive tech.
 * @param {HTMLElement} zone The zone's element.
 * @returns {HTMLElement[]} The controls, in document order.
 */
function stops(zone) {
  return focusables(zone).filter((el) => {
    if (el.closest('[aria-hidden="true"], [hidden], .hidden')) return false;
    // A stepper's − and + are reached through its number box (◀▶).
    if (el.closest('.ui-stepper') && el.tagName === 'BUTTON') return false;
    // A row that takes focus itself is the stop; its ⋯ button is reached with
    // MENU or a long OK, so ▼ goes row to row instead of ⋯ to ⋯.
    if (el.classList.contains('row-menu-btn')) {
      const row = el.parentElement && el.parentElement.closest(ROW_MENU_HOST);
      if (row && row.hasAttribute('tabindex')) return false;
    }
    // tabindex=-1 marks two things: a roving list's or tab bar's other items
    // (stops), and a scrolling container made focusable for the keyboard (not a
    // stop: its contents are).
    if (el.getAttribute('tabindex') === '-1' && !NATIVE_CONTROL.test(el.tagName) && el.querySelector(CONTROL_INSIDE)
      && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  });
}

/**
 * Focuses a control, scrolls it into view and refreshes the hint.
 * @param {?HTMLElement} el The control.
 * @returns {boolean} True when focus moved there.
 */
function focusControl(el) {
  if (!el || !el.focus) return false;
  el.focus({ preventScroll: true });
  if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const zone = zoneOf(el);
  if (zone) remembered.set(memoryKey(zone), el);
  updateHint();
  return document.activeElement === el;
}

/**
 * Whether a control is still a good place to put focus back.
 * @param {?HTMLElement} el The control.
 * @param {HTMLElement} zone The zone it should be in.
 * @returns {boolean} True when it is connected, shown and in that zone.
 */
function stillThere(el, zone) {
  return !!el && el.isConnected && zone.contains(el) && el.getClientRects().length > 0 && stops(zone).includes(el);
}

/**
 * The first control of the content zone that is in view, so a fresh visit or a
 * page step lands on something on screen.
 * @param {HTMLElement} zone The content zone.
 * @returns {?HTMLElement} The control.
 */
function firstInView(zone) {
  const items = stops(zone);
  const box = zone.getBoundingClientRect();
  return items.find((el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > box.top + 1 && r.top < box.bottom - 1;
  }) || items[0] || null;
}

/**
 * Puts focus in a zone: where it last was, or the zone's natural first stop.
 * @param {string} zone The zone name.
 * @returns {boolean} True when focus moved.
 */
function enterZone(zone) {
  const el = zoneEl(zone);
  if (!el) return false;
  const last = remembered.get(memoryKey(zone));
  if (stillThere(last, el)) return focusControl(last);
  if (zone === 'sidebar') {
    const tab = el.querySelector('.setup-tab-btn.active') || el.querySelector('.setup-tab-btn');
    if (tab) return focusControl(tab);
  }
  if (zone === 'status') {
    const done = el.querySelector('#done-btn');
    if (done) return focusControl(done);
  }
  return focusControl(zone === 'content' ? firstInView(el) : stops(el)[0]);
}

/**
 * Focuses the setup screen's starting point for a remote: the open section's sidebar button.
 */
export function focusSetupEntry() {
  if (!setupShowing()) return;
  markRemoteNav();
  enterZone('sidebar');
}

// ---------- Controls ----------

/**
 * Tells a control's listeners its value changed, as typing or a mouse would.
 * @param {HTMLElement} el The control.
 */
function reportChange(el) {
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * The kind of control, for the hint line and for what ◀▶ and OK do.
 * @param {?Element} el The focused element.
 * @returns {string} `select`, `change`, `text`, `toggle`, `section`, `row`, `menu` or `other`.
 */
function controlKind(el) {
  if (!el || el === document.body) return 'other';
  if (el.closest(OPEN_MENU)) return 'menu';
  if (el.tagName === 'SELECT') return el.options.length > LONG_SELECT ? 'list' : 'select';
  if (el.tagName === 'INPUT') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'range' || type === 'number') return 'change';
    if (type === 'color' || type === 'datetime-local') return 'pick';
    if (type === 'checkbox' || type === 'radio') return 'toggle';
    if (['text', 'search', 'password', 'url', 'email', 'tel'].includes(type)) return 'text';
  }
  if (el.tagName === 'TEXTAREA') return 'text';
  if (el.closest('[data-ui-arrows="horizontal"]')) return 'change';
  if (el.classList.contains('setup-tab-btn') && el.closest('[data-nav-zone="sidebar"]')) return 'section';
  if (el.closest(ROW_MENU_HOST) && el.closest(ROW_MENU_HOST).querySelector('.row-menu-btn')) return 'row';
  return 'other';
}

/**
 * Steps the focused control one place, as its own arrow keys would.
 * @param {HTMLElement} el The focused control.
 * @param {number} direction 1 for the next value, -1 for the previous.
 * @param {boolean} wrap Whether a list goes round from its last choice to its first.
 * @returns {boolean} True when `el` was a control that steps (even at its end).
 */
export function stepControl(el, direction, wrap) {
  if (!el) return false;
  if (el.tagName === 'SELECT') {
    const options = Array.from(el.options);
    let i = el.selectedIndex;
    for (let n = 0; n < options.length; n += 1) {
      i += direction;
      if (wrap) i = (i + options.length) % options.length;
      if (i < 0 || i >= options.length) return true;
      if (!options[i].disabled) break;
    }
    if (i !== el.selectedIndex) { el.selectedIndex = i; reportChange(el); }
    return true;
  }
  if (el.tagName === 'INPUT' && el.type === 'range') {
    const step = Number(el.step) || 1;
    const next = Math.min(Number(el.max), Math.max(Number(el.min), Number(el.value) + direction * step));
    if (String(next) !== el.value) { el.value = String(next); reportChange(el); }
    return true;
  }
  // A kit control that takes ◀▶ itself (NumberStepper, Segmented, a horizontal
  // list): hand it the key, the way a keyboard would.
  if (el.closest('[data-ui-arrows="horizontal"]')) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: direction > 0 ? 'ArrowRight' : 'ArrowLeft', bubbles: true, cancelable: true }));
    return true;
  }
  if (el.tagName === 'INPUT' && el.type === 'number') {
    if (el.disabled || el.readOnly) return true;
    const next = String(stepInputValue(el.value, direction, { min: el.min, max: el.max, step: el.step === 'any' ? '' : el.step }));
    if (next !== el.value) { el.value = next; reportChange(el); }
    return true;
  }
  return false;
}

// ---------- The ⋯ menu ----------

/**
 * The open ⋯ menu, if one is up.
 * @returns {?HTMLElement} The menu's popup.
 */
function openRowMenu() {
  const active = document.activeElement;
  const around = active && active.closest && active.closest(OPEN_MENU);
  if (around) return around;
  return Array.from(document.querySelectorAll(OPEN_MENU)).find((menu) => menu.getClientRects().length > 0) || null;
}

/**
 * A remote key while a ⋯ menu is open: the menu's own keys move and close it, OK runs the item.
 * @param {HTMLElement} menu The open menu.
 * @param {string} remoteKey The RemoteKey name.
 * @returns {boolean} True when the key was used.
 */
function keyInMenu(menu, remoteKey) {
  const el = menu.contains(document.activeElement) ? document.activeElement : menu;
  const key = { up: 'ArrowUp', down: 'ArrowDown', back: 'Escape', left: 'Escape', chUp: 'Home', chDown: 'End', menu: 'Escape' }[remoteKey];
  if (key) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    updateHint();
    return true;
  }
  if (remoteKey === 'ok' || remoteKey === 'right') {
    if (el !== menu && el.click) el.click();
    updateHint();
    return true;
  }
  return false;
}

/**
 * Opens the ⋯ menu of the row holding a control.
 * @param {?Element} el The focused control.
 * @returns {boolean} True when a menu opened.
 */
function openMenuFor(el) {
  const row = el && el.closest && el.closest(ROW_MENU_HOST);
  const button = row && row.querySelector('.row-menu-btn');
  if (!button) return false;
  button.click();
  updateHint();
  return true;
}

// ---------- Move… for rows a list reorders by dragging ----------

/**
 * The draggable row a control sits in, if the setup screen has one there.
 * @param {?Element} el The focused control.
 * @returns {?HTMLElement} The row.
 */
function dragRowOf(el) {
  const row = el && el.closest && el.closest(DRAGGABLE);
  return row && setupScreen.contains(row) && row.parentElement ? row : null;
}

/**
 * The rows a draggable row can be moved among: its draggable siblings.
 * @param {HTMLElement} parent The list holding the rows.
 * @returns {HTMLElement[]} The rows, in order.
 */
function dragRowsIn(parent) {
  return Array.from(parent.children).filter((child) => child.matches(DRAGGABLE));
}

/**
 * Moves a row onto another row's place by replaying a drag and drop, so the
 * list's own drop code makes the change (its command, confirmation and undo).
 * @param {HTMLElement} row The row being moved.
 * @param {HTMLElement} target The row whose place it takes.
 */
function replayDrop(row, target) {
  const data = new DataTransfer();
  const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
  fire(row, 'dragstart');
  fire(target, 'dragenter');
  fire(target, 'dragover');
  fire(target, 'drop');
  fire(row, 'dragend');
}

/**
 * Opens a Move menu for the draggable row holding a control.
 * @param {?Element} el The focused control.
 * @returns {boolean} True when a menu opened.
 */
function openMoveMenu(el) {
  const row = dragRowOf(el);
  if (!row) return false;
  const parent = row.parentElement;
  const rows = dragRowsIn(parent);
  const at = rows.indexOf(row);
  if (rows.length < 2 || at === -1) return false;
  const moveTo = (index) => () => {
    replayDrop(row, rows[index]);
    // The list redraws: land on the moved row's new place, or back in the page.
    setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body && setupScreen.contains(active)) return;
      const now = parent.isConnected ? dragRowsIn(parent)[index] : null;
      const spot = now && (now.matches(CONTROL_INSIDE) ? now : now.querySelector(CONTROL_INSIDE));
      if (spot) focusControl(spot);
      else enterZone('content');
    }, 60);
  };
  Menu({
    label: 'Move',
    heading: 'MOVE',
    groups: [[
      { label: 'Move up', run: moveTo(at - 1), disabled: at <= 0 },
      { label: 'Move down', run: moveTo(at + 1), disabled: at >= rows.length - 1 },
      { label: 'Move to the top', run: moveTo(0), disabled: at <= 0 },
      { label: 'Move to the bottom', run: moveTo(rows.length - 1), disabled: at >= rows.length - 1 },
    ]],
    focus: true,
  }).open({ anchor: el, align: 'start', openerEl: el });
  updateHint();
  return true;
}

// ---------- Pickers ----------

/**
 * The label a person would read for a control, for a picker's title.
 * @param {HTMLElement} el The control.
 * @returns {string} The label, upper-cased.
 */
function labelFor(el) {
  const row = el.closest('.setting-row');
  const label = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label')
    || (row && row.querySelector('.setting-row-label, label'));
  const text = (label && label.textContent) || el.getAttribute('aria-label') || el.getAttribute('title') || 'Choose';
  return text.replace(/\s+/g, ' ').replace(/[….:]+$/g, '').trim().toUpperCase().slice(0, 60);
}

/**
 * Writes a picker's answer into its control and puts focus back on it.
 * @param {HTMLElement} el The control.
 * @param {?string} value The chosen value, or null when cancelled.
 */
function applyPicked(el, value) {
  if (!el.isConnected) return;
  if (value != null && value !== el.value) {
    el.value = value;
    reportChange(el);
  }
  focusControl(el);
}

/**
 * OK on a control a D-pad can't work in place: a long dropdown, a colour or a date and time.
 * @param {HTMLElement} el The control.
 * @returns {boolean} True when a picker opened.
 */
function openPickerFor(el) {
  if (el.disabled) return false;
  if (el.tagName === 'SELECT' && el.options.length > LONG_SELECT) {
    const options = Array.from(el.options).map((o) => ({ value: o.value, label: o.textContent.trim() || o.value, disabled: o.disabled }));
    openChoicePicker({ title: labelFor(el), options, value: el.value }).then((v) => applyPicked(el, v));
    return true;
  }
  if (el.tagName === 'INPUT' && el.type === 'color') {
    openColorPicker({ title: labelFor(el), value: el.value }).then((v) => applyPicked(el, v));
    return true;
  }
  if (el.tagName === 'INPUT' && el.type === 'datetime-local') {
    // A blank box starts at the time being viewed (time-machine aware).
    const value = el.value || toDateTimeLocal(new Date(viewNow()));
    openDateTimePicker({ title: labelFor(el), value, min: el.min, max: el.max }).then((v) => applyPicked(el, v));
    return true;
  }
  return false;
}

// ---------- Moving ----------

/**
 * Moves focus one step by position inside its zone, or into the next zone at an edge.
 * @param {HTMLElement} el The focused control.
 * @param {string} direction `up`, `down`, `left` or `right`.
 */
function move(el, direction) {
  const zone = zoneOf(el);
  if (!zone) { enterZone('sidebar'); return; }
  const host = zoneEl(zone);
  const items = stops(host);
  const current = items.indexOf(el);
  if (current === -1) { enterZone(zone); return; }
  // The sidebar is a list of sections: ▶ opens the one in focus and goes into it.
  if (zone === 'sidebar' && direction === 'right') {
    if (el.classList.contains('setup-tab-btn') && !el.classList.contains('active')) el.click();
    enterZone('content');
    return;
  }
  // Inside a list or a detail pane, stay in it until its edge: ▼ down the
  // channel list walks the list, not across into the editor beside it.
  const pane = el.closest(PANES);
  if (pane && host.contains(pane)) {
    const inPane = items.filter((item) => pane.contains(item));
    const at = inPane.indexOf(el);
    const step = nextSpatialIndex(inPane.map((item) => item.getBoundingClientRect()), at, direction);
    if (step !== at && step !== -1) { focusControl(inPane[step]); return; }
  }
  const next = nextSpatialIndex(items.map((item) => item.getBoundingClientRect()), current, direction);
  if (next !== current && next !== -1) { focusControl(items[next]); return; }
  const target = zoneExit(zone, direction);
  if (target) enterZone(target);
}

/**
 * Pages the content a screen up or down and lands focus on the first control in view.
 * @param {number} direction 1 for down, -1 for up.
 */
function page(direction) {
  const content = zoneEl('content');
  if (!content) return;
  content.scrollBy({ top: direction * Math.max(120, content.clientHeight * 0.85), behavior: 'auto' });
  focusControl(firstInView(content));
}

/**
 * Back, one rung at a time (docs/design/15 §3).
 * @param {?HTMLElement} el The focused control.
 * @param {Function} leave Goes back to live TV.
 */
function back(el, leave) {
  const detail = el && el.closest && el.closest('[data-ui-detail]');
  const wrapper = detail && detail.closest('[data-ui-list-detail]');
  const row = wrapper && wrapper.querySelector('[data-ui-list] .selected, [data-ui-list] [aria-selected="true"]');
  const step = backStep({ popup: false, inDetail: !!row && row.getClientRects().length > 0, zone: zoneOf(el) });
  if (step === 'row') {
    wrapper.classList.remove('is-detail-open');
    const focusable = row.matches('[tabindex], button') ? row : row.querySelector('[tabindex], button');
    focusControl(focusable || row);
    return;
  }
  if (step === 'sidebar') {
    const zone = zoneOf(el);
    if (zone) remembered.set(memoryKey(zone), el);
    enterZone('sidebar');
    return;
  }
  leave();
}

// ---------- Hint line ----------

/**
 * Shows what the remote's buttons do on the focused control, in the status bar.
 */
export function updateHint() {
  const hint = document.getElementById('setup-remote-hint');
  if (!hint) return;
  const menu = openRowMenu();
  const el = document.activeElement;
  let text = setupHint(menu ? 'menu' : controlKind(el));
  if (!menu && el && el !== document.body && setupScreen.contains(el)) {
    // An icon button (?, ⋯, ↶) whose only explanation is its hover tooltip:
    // say what it is, since a remote never hovers.
    const shown = (el.textContent || '').replace(/[^\p{L}\p{N}]+/gu, '');
    // Keyboard shortcuts in a tooltip, "(G then ?)" or "(Ctrl+Z)", mean nothing on a remote.
    const tip = (el.getAttribute('title') || el.getAttribute('aria-label') || '').replace(/\s*\((?:G then|Ctrl|Shift|Alt)[^)]*\)/gi, '').trim();
    if (tip && shown.length < 3) text = `${tip.toUpperCase()} · ${text}`;
    if (dragRowOf(el) && !el.closest(ROW_MENU_HOST)) text = text.replace(' · BACK', ' · MENU MOVE · BACK');
  }
  hint.textContent = text;
}

// ---------- Entry point ----------

/**
 * One remote button on the setup screen. Returns false for anything it doesn't
 * use, and when setup isn't showing, so the caller's normal routing goes on.
 * @param {string} remoteKey The RemoteKey name.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.long=false] A long press (a long OK opens the row's ⋯ menu).
 * @param {(el: Element) => boolean} [opts.editText] Opens the on-screen keyboard for a text box; true when it did.
 * @param {Function} [opts.leave] Goes back to live TV.
 * @returns {boolean} True when the press was used here.
 */
export function remoteOnSetup(remoteKey, { long = false, editText = () => false, leave = () => {} } = {}) {
  if (!setupShowing()) return false;
  const known = DIRECTIONS.has(remoteKey) || ['ok', 'back', 'exit', 'chUp', 'chDown', 'menu'].includes(remoteKey);
  if (!known) return false;
  markRemoteNav();

  const menu = openRowMenu();
  if (menu) return keyInMenu(menu, remoteKey);

  const el = document.activeElement;
  const inSetup = !!el && el !== document.body && setupScreen.contains(el) && !!zoneOf(el);
  if (remoteKey === 'back' || remoteKey === 'exit') { back(inSetup ? el : null, leave); return true; }
  if (!inSetup) {
    // Nothing in setup has focus yet: any press lands on the open section.
    if (el && el !== document.body && el.blur) el.blur();
    if (remoteKey === 'chUp' || remoteKey === 'chDown') enterZone('content');
    else enterZone('sidebar');
    return true;
  }
  if (DIRECTIONS.has(remoteKey)) {
    if ((remoteKey === 'left' || remoteKey === 'right') && stepControl(el, remoteKey === 'right' ? 1 : -1, false)) {
      updateHint();
      return true;
    }
    move(el, remoteKey);
    return true;
  }
  if (remoteKey === 'chUp' || remoteKey === 'chDown') {
    if (zoneOf(el) !== 'content') enterZone('content');
    page(remoteKey === 'chDown' ? 1 : -1);
    return true;
  }
  if (remoteKey === 'menu' || (remoteKey === 'ok' && long)) {
    return openMenuFor(el) || openMoveMenu(el) || remoteKey === 'menu';
  }
  // OK.
  if (controlKind(el) === 'text' || (el.tagName === 'INPUT' && el.type === 'number' && !el.closest('[data-ui-arrows="horizontal"]'))) {
    if (editText(el)) return true;
  }
  if (openPickerFor(el)) return true;
  if (el.tagName === 'SELECT') { stepControl(el, 1, true); updateHint(); return true; }
  if (el.tagName === 'INPUT' && el.type === 'range') return true;
  if (zoneOf(el) === 'sidebar' && el.classList.contains('setup-tab-btn')) {
    if (!el.classList.contains('active')) el.click();
    enterZone('content');
    return true;
  }
  if (el.click) el.click();
  updateHint();
  return true;
}

/**
 * Keeps the hint line in step with focus while a remote is driving.
 */
export function installSetupNav() {
  document.addEventListener('focusin', () => {
    if (document.documentElement.classList.contains(REMOTE_NAV_CLASS) && setupShowing()) updateHint();
  });
}
