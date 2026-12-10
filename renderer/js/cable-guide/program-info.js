// Program info on the cable-guide layout: what the legacy guide shows as a
// program-actions popover becomes a page inside #guide-grid. The guide's own
// header (title, time, channel, rating, description) stays on top; below it
// sit the full description and a row of square action tiles, with the
// focused tile's meaning on one line underneath.
//
// It takes the same items the popover would (label, run, className, icon),
// so plugin actions from the guide-program-actions hook come along, and it
// returns the same controller shape guide.js keeps in `popover`.
import { escapeHtml } from '../core/util.js';
import { actionIcon, actionMeaning, stepTile } from './model.js';
import { iconSvg } from './icons.js';


/**
 * Builds one action tile's button markup.
 * @param {object} item The action (`label`, optional `icon` and `className`).
 * @param {number} index The tile's index.
 * @returns {string} The button HTML.
 */
function tileHtml(item, index) {
  const icon = actionIcon(item.label, item.icon);
  const inner = icon
    ? iconSvg(icon)
    : `<span class="cg-tile-text">${escapeHtml(String(item.label).slice(0, 4))}</span>`;
  const muted = item.className && item.className.split(/\s+/).includes('past') ? ' cg-tile-muted' : '';
  return `<button type="button" class="cg-tile${muted}" data-index="${index}" aria-label="${escapeHtml(actionMeaning(item.label))}">${inner}</button>`;
}

/**
 * Opens program info inside the guide grid, with a Back tile before the actions.
 * @param {object} opts What to show.
 * @param {HTMLElement} opts.grid The `#guide-grid` element.
 * @param {Array<object>} opts.items The program actions (`label`, `run`, `className`, `icon`).
 * @param {string} [opts.description=''] The program description.
 * @param {?Function} opts.onClose Called after the page closes.
 * @returns {object} The controller guide.js keeps as its `popover` (`key`, `handleKey`, `close`).
 */
export function openProgramInfo({ grid, items, description = '', onClose }) {
  const back = { label: 'Back', icon: 'back', run: () => {} };
  const all = [back, ...items];
  let index = all.length > 1 ? 1 : 0;
  let closed = false;

  const el = document.createElement('div');
  el.className = 'cg-program-info';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Program info');
  el.innerHTML = `
    <div class="cg-info-desc"></div>
    <div class="cg-tiles" role="toolbar" aria-label="Program actions">${all.map(tileHtml).join('')}</div>
    <div class="cg-tile-meaning"></div>`;
  const descEl = el.querySelector('.cg-info-desc');
  descEl.textContent = description || 'No description available.';
  descEl.classList.toggle('cg-info-desc-empty', !description);
  const tiles = Array.from(el.querySelectorAll('.cg-tile'));
  const meaning = el.querySelector('.cg-tile-meaning');

  const paint = () => {
    tiles.forEach((tile, i) => tile.classList.toggle('focus', i === index));
    meaning.textContent = actionMeaning(all[index] && all[index].label === 'Back' ? 'Go back to the guide' : all[index].label);
  };

  // The Mini Guide band is sized for three guide rows, too short in a 16:9 skin
  // for the description, tiles and meaning (they flow there, cable-guide.css).
  // The grid is a size container, so it can't grow by itself: grow it to fit
  // while the info is open, upward over the picture.
  let grewBand = false;
  const fitBand = () => {
    if (!grid.classList.contains('docked')) return;
    const need = Math.ceil(el.getBoundingClientRect().bottom - grid.getBoundingClientRect().top
      + (parseFloat(getComputedStyle(grid).paddingBottom) || 0));
    if (need > grid.clientHeight) {
      grid.style.height = `${need}px`;
      grewBand = true;
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    if (grewBand) grid.style.height = '';
    grid.classList.remove('cg-info-open');
    el.remove();
    if (onClose) onClose();
  };

  const activate = (i) => {
    const item = all[i];
    close();
    if (item && item !== back) item.run();
  };

  tiles.forEach((tile, i) => {
    // Only a real mouse move takes focus. The page can open under a resting
    // pointer, and Chromium's synthetic moves after layout carry no movement.
    tile.addEventListener('pointermove', (e) => {
      if (!e.movementX && !e.movementY) return;
      if (index !== i) { index = i; paint(); }
    });
    tile.addEventListener('click', (e) => { e.stopPropagation(); activate(i); });
  });

  grid.appendChild(el);
  grid.classList.add('cg-info-open');
  paint();
  fitBand();

  const controller = {
    // guide.js's popover contract: 'up' | 'down' | 'ok' | 'close'.
    key(action) {
      if (action === 'ok') activate(index);
      else if (action === 'close') close();
    },
    // Full key events, so left/right can walk the tiles.
    handleKey(e) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        index = stepTile(index, tiles.length, e.key === 'ArrowLeft' ? -1 : 1);
        paint();
        return true;
      }
      if (e.key === 'Enter' || e.key === ' ') { activate(index); return true; }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return true;
      close();
      return true;
    },
    close,
  };
  return controller;
}
