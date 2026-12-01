// The pieces the On Demand and DVR screens are made of (docs/design/17): a
// cable-guide page holding a stack of views (Back goes up one), the Main
// Menu's two-column buttons, full-width list rows with a tag at the right,
// an information view with the boxes' square action tiles, and a bordered
// choice dialog ("BUY Order / ⊘ Don't order").
//
// Every view draws into the page body and tells the header what is in
// focus. The same markup serves both layouts: cable-guide.css styles it on
// the cable-guide layout and overlays.css on the legacy one.
import { escapeHtml } from '../core/util.js';
import { iconSvg } from '../cable-guide/icons.js';
import { openCgPage } from '../cable-guide/page.js';

/**
 * Opens a page that shows a stack of views.
 * @param {object} opts The page.
 * @param {string} opts.name The page name (class `cg-page-<name>`).
 * @param {boolean} [opts.art=false] True to show the On Demand art in the picture corner instead of live TV.
 * @param {object} opts.root The first view.
 * @returns {object} The stack: `{ page, push, pop, replace, refresh, close }`.
 */
export function openStackPage({ name, art = false, root }) {
  const views = [];
  let dialog = null;
  const stack = {
    page: null,
    push(view) {
      if (views.length) views[views.length - 1].focusAt = focusedIndex();
      views.push(view);
      draw();
    },
    pop() {
      if (views.length <= 1) { stack.close(); return; }
      views.pop();
      draw();
    },
    replace(view) {
      views[views.length - 1] = view;
      draw();
    },
    // Redraws the top view where its focus is (after an order, a delete).
    refresh() {
      if (!views.length) return;
      views[views.length - 1].focusAt = focusedIndex();
      draw();
    },
    close() { if (stack.page) stack.page.close(); },
    // A bordered choice box over the view; resolves with the chosen value, or null on Back.
    choose(choices, prompt = '') {
      return new Promise((resolve) => {
        closeDialog(null);
        const box = document.createElement('div');
        box.className = 'vod-dialog';
        box.setAttribute('role', 'dialog');
        box.innerHTML = `${prompt ? `<div class="vod-dialog-prompt">${escapeHtml(prompt)}</div>` : ''}${choices.map((c, i) => `
          <button type="button" class="vod-choice" data-index="${i}">${glyph(c.icon)}<span>${escapeHtml(c.label)}</span></button>`).join('')}`;
        stack.page.el.querySelector('.cg-frame').appendChild(box);
        dialog = { box, resolve, previous: document.activeElement };
        box.addEventListener('click', (e) => {
          const btn = e.target.closest('.vod-choice');
          if (btn) closeDialog(choices[Number(btn.dataset.index)].value);
        });
        box.querySelector('.vod-choice').focus({ preventScroll: true });
      });
    },
  };

  /**
   * Closes the open choice box, answering its promise.
   * @param {*} value The chosen value, or null.
   */
  function closeDialog(value) {
    if (!dialog) return;
    const { box, resolve, previous } = dialog;
    dialog = null;
    box.remove();
    if (previous && previous.isConnected) previous.focus({ preventScroll: true });
    resolve(value);
  }

  /**
   * Gives the index of the focused item in the current view.
   * @returns {number} The `data-index` of the focused element, or 0.
   */
  function focusedIndex() {
    const el = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-index]');
    return el && stack.page && stack.page.body.contains(el) ? Number(el.dataset.index) : 0;
  }

  /**
   * Draws the top view and puts focus back where it was.
   */
  function draw() {
    const view = views[views.length - 1];
    const body = stack.page.body;
    body.className = `cg-page-body vod-body vod-view-${view.kind || 'custom'}`;
    body.innerHTML = '';
    view.render(body, stack);
    const items = body.querySelectorAll('[data-index]');
    const target = items[Math.min(items.length - 1, view.focusAt || 0)] || body.querySelector('button');
    if (target) target.focus({ preventScroll: false });
    else stack.page.el.focus({ preventScroll: true });
    if (!items.length && view.onFocus) view.onFocus(-1, stack);
  }

  stack.page = openCgPage({
    name,
    build(body, page) {
      page.el.classList.add('vod-page');
      if (art) {
        page.el.classList.add('vod-art-on');
        const artEl = document.createElement('div');
        artEl.className = 'vod-art';
        artEl.setAttribute('aria-hidden', 'true');
        artEl.innerHTML = '<span class="vod-art-on-text">ON</span><span class="vod-art-play">▶</span><span class="vod-art-word">DEMAND</span>';
        page.el.appendChild(artEl);
      }
      page.el.addEventListener('focusin', (e) => {
        const view = views[views.length - 1];
        const el = e.target.closest && e.target.closest('[data-index]');
        if (view && view.onFocus && el && body.contains(el)) view.onFocus(Number(el.dataset.index), stack);
      });
      views.push(root);
      stack.page = page;
      draw();
    },
    onKey(e) {
      const view = views[views.length - 1];
      if (dialog) {
        if (e.key === 'Escape' || e.key === 'Backspace') { closeDialog(null); return true; }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          const choices = [...dialog.box.querySelectorAll('.vod-choice')];
          const at = choices.indexOf(document.activeElement);
          const next = choices[Math.max(0, Math.min(choices.length - 1, at + (e.key === 'ArrowUp' ? -1 : 1)))];
          if (next) next.focus();
          return true;
        }
        if (e.key === 'Enter' || e.key === ' ') { if (document.activeElement && dialog.box.contains(document.activeElement)) document.activeElement.click(); return true; }
        return true;
      }
      if (view && view.onKey && view.onKey(e, stack)) return true;
      if (e.key === 'Escape' || (e.key === 'Backspace' && !(e.target && e.target.matches('input, textarea')))) {
        stack.pop();
        return true;
      }
      return false;
    },
  });
  return stack;
}

/**
 * Draws an icon, or a short word in a tile ("BUY") when the name isn't an icon.
 * @param {string} icon An icon name from cable-guide/icons.js, or text.
 * @returns {string} The markup.
 */
function glyph(icon) {
  const svg = iconSvg(icon);
  return `<span class="vod-glyph">${svg || `<span class="cg-tile-text">${escapeHtml(String(icon || '').toUpperCase())}</span>`}</span>`;
}

/**
 * The Main Menu's two columns of buttons.
 * @param {HTMLElement} body The page body.
 * @param {Array<object>} items `{ label, run }`.
 */
export function renderMenu(body, items) {
  body.innerHTML = `<div class="vod-menu" role="menu">${items.map((item, i) => `
    <button type="button" class="cg-btn cg-menu-btn" role="menuitem" data-index="${i}"${item.disabled ? ' disabled' : ''}>${escapeHtml(item.label)}</button>`).join('')}</div>`;
  body.querySelector('.vod-menu').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-index]');
    if (btn) items[Number(btn.dataset.index)].run();
  });
}

/**
 * A section bar over full-width rows, each with a tag at its right edge.
 * @param {HTMLElement} body The page body.
 * @param {object} opts The list.
 * @param {string} opts.heading The section bar's text.
 * @param {string} [opts.side=''] Text at the bar's right end ("◀ View by Title ▶").
 * @param {Array<object>} opts.rows `{ text, tag, badge, run }`; `badge` draws the tag as a badge.
 * @param {string} [opts.empty=''] What to say when there are no rows.
 * @param {object} stack The page stack (for whole-row fitting).
 */
export function renderList(body, { heading, side = '', rows, empty = '' }, stack) {
  body.innerHTML = `
    <div class="vod-section"><span class="vod-section-mark">ON</span><span class="vod-section-text">${escapeHtml(heading)}</span><span class="vod-section-side">${escapeHtml(side)}</span></div>
    ${rows.length ? '' : `<div class="vod-empty">${escapeHtml(empty)}</div>`}
    <div class="vod-list" role="list">${rows.map((row, i) => `
      <button type="button" class="vod-row" role="listitem" data-index="${i}">
        <span class="vod-row-text">${escapeHtml(row.text)}</span>
        <span class="vod-row-tag">${row.tag ? (row.badge ? `<span class="cg-badge">${escapeHtml(row.tag)}</span>` : escapeHtml(row.tag)) : ''}</span>
      </button>`).join('')}</div>`;
  const list = body.querySelector('.vod-list');
  stack.page.wholeRows(list);
  list.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-index]');
    if (btn) rows[Number(btn.dataset.index)].run();
  });
}

/**
 * An information view: detail lines, then the action tiles and the focused tile's meaning.
 * @param {HTMLElement} body The page body.
 * @param {object} opts The view.
 * @param {Array<string>} opts.lines Lines of detail; the last one may run long (a description).
 * @param {Array<object>} opts.actions `{ icon, label, run }`; `label` is the tile's meaning.
 * @param {string} [opts.note=''] A line under the meaning, for a message after an action.
 */
export function renderInfo(body, { lines, actions, note = '' }) {
  body.innerHTML = `
    <div class="vod-info">${lines.filter(Boolean).map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</div>
    <div class="vod-actions">
      <div class="vod-tiles">${actions.map((a, i) => `<button type="button" class="cg-tile" data-index="${i}" aria-label="${escapeHtml(a.label)}">${iconSvg(a.icon) || `<span class="cg-tile-text">${escapeHtml(String(a.icon).toUpperCase())}</span>`}</button>`).join('')}</div>
      <div class="vod-meaning"></div>
      <div class="vod-note">${escapeHtml(note)}</div>
    </div>`;
  const meaning = body.querySelector('.vod-meaning');
  body.querySelectorAll('.cg-tile').forEach((tile) => {
    const action = actions[Number(tile.dataset.index)];
    tile.addEventListener('focus', () => { meaning.textContent = action.label; });
    tile.addEventListener('click', () => action.run());
  });
}

/**
 * Shows a line under an information view's tiles.
 * @param {HTMLElement} body The page body.
 * @param {string} text The line.
 */
export function setNote(body, text) {
  const note = body.querySelector('.vod-note');
  if (note) note.textContent = text;
}

/**
 * A page of `Label:  ◀ value ▶` rows and buttons under them (Set a Recording).
 * @param {HTMLElement} body The page body.
 * @param {object} opts The form.
 * @param {Array<object>} opts.rows `{ label, value() , step(dir) }`.
 * @param {Array<object>} opts.actions `{ icon, label, run }`.
 * @returns {Function} repaint(), which redraws the values.
 */
export function renderForm(body, { rows, actions }) {
  body.innerHTML = `
    <div class="vod-form">${rows.map((row, i) => `
      <div class="vod-form-row"><span class="vod-form-label">${escapeHtml(row.label)}:</span>
        <button type="button" class="cg-choice vod-form-value" data-index="${i}"><span class="cg-arrow">‹</span><span class="vod-form-text"></span><span class="cg-arrow">›</span></button></div>`).join('')}
    </div>
    <div class="vod-form-actions">${actions.map((a, i) => `
      <button type="button" class="vod-choice" data-index="${rows.length + i}">${glyph(a.icon)}<span>${escapeHtml(a.label)}</span></button>`).join('')}</div>
    <div class="vod-note"></div>`;
  const repaint = () => body.querySelectorAll('.vod-form-value').forEach((el) => {
    el.querySelector('.vod-form-text').textContent = rows[Number(el.dataset.index)].value();
  });
  body.querySelectorAll('.vod-choice').forEach((el) => {
    el.addEventListener('click', () => actions[Number(el.dataset.index) - rows.length].run());
  });
  body.querySelectorAll('.vod-form-value').forEach((el) => {
    el.addEventListener('click', (e) => {
      const arrow = e.target.closest('.cg-arrow');
      rows[Number(el.dataset.index)].step(arrow && arrow.textContent === '‹' ? -1 : 1);
      repaint();
    });
  });
  repaint();
  return repaint;
}
