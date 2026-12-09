// The on-this-page index (docs/design/18 §3.3): on a setup page with three or
// more cards, a row of links under the sub-tab bar, one per card. A link
// scrolls its card into view, lights up while that card is on screen, and
// counts the rows on that card that differ from their defaults. The cards
// are the page's `.panel`s; the registry's (`data-card`, core/settings-registry.js
// cardsIn) give the counts, and any other titled panel is listed without one.
// The cable-guide layout hides it (cable-guide.css): its reference screens show
// no such row. Buttons inside #setup-content, so a remote reaches them by
// position like any other control there (docs/design/15).
import { S } from '../core/state.js';
import { boxValue, cardsIn, readPath, settingById } from '../core/settings-registry.js';
import { renderDiffersStrip } from './differs.js';

const MIN_CARDS = 3;
const INDEX_CLASS = 'page-index';

/**
 * The visible titled panels of a sub-tab page, in page order.
 * @param {HTMLElement} page The `.setup-subtab-panel`.
 * @returns {Array<HTMLElement>} The panels.
 */
function pagePanels(page) {
  return [...page.querySelectorAll('.panel')].filter((panel) => {
    if (panel.parentElement.closest('.panel')) return false; // only top-level cards
    if (panel.hidden || getComputedStyle(panel).display === 'none') return false;
    return !!panel.querySelector(':scope > .panel-toggle');
  });
}

/**
 * The card's title for its link: its heading, in sentence case.
 * @param {HTMLElement} panel The card.
 * @returns {string} The title.
 */
function panelTitle(panel) {
  const text = panel.querySelector(':scope > .panel-toggle').textContent.replace(/^[^A-Za-z0-9]+/, '').trim().toLowerCase()
    .replace(/\b(ai|tv|crt|dvr|pin|lan|mcp|id|ids|pc)\b/g, (w) => w.toUpperCase());
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * How many box-wide settings on a card differ from their defaults.
 * @param {string} home The page, as 'section/page'.
 * @param {string} cardId The card's id.
 * @returns {number} The count.
 */
export function changedOnCard(home, cardId) {
  const card = cardsIn(home).find((c) => c.id === cardId);
  if (!card) return 0;
  return card.settings.filter((id) => {
    const entry = settingById(id);
    if (!entry || !entry.path || entry.kind === 'action') return false;
    const saved = readPath(S.config || {}, entry.path);
    if (saved === undefined || saved === null) return false;
    return JSON.stringify(boxValue(entry, S.config)) !== JSON.stringify(entry.default ?? null) && entry.default !== undefined;
  }).length;
}

/**
 * The page's 'section/page' home, from its tab and sub-tab ids.
 * @param {HTMLElement} page The `.setup-subtab-panel`.
 * @returns {string} The home.
 */
function homeOf(page) {
  const tab = page.closest('[data-tab-panel]');
  return `${tab ? tab.dataset.tabPanel : ''}/${page.dataset.subtabPanel || ''}`;
}

const observers = new WeakMap();

/**
 * Builds (or rebuilds) the index of one sub-tab page; removes it when the page has too few cards.
 * @param {HTMLElement} page The `.setup-subtab-panel`, showing.
 */
export function renderPageIndex(page) {
  if (!page || page.classList.contains('hidden')) return;
  renderDiffersStrip(page, homeOf(page));
  let nav = page.querySelector(`:scope > .${INDEX_CLASS}`);
  const panels = pagePanels(page);
  if (panels.length < MIN_CARDS) {
    if (nav) nav.remove();
    return;
  }
  if (!nav) {
    nav = document.createElement('nav');
    nav.className = INDEX_CLASS;
    nav.setAttribute('aria-label', 'On this page');
    page.prepend(nav);
  }
  const home = homeOf(page);
  nav.replaceChildren(...panels.map((panel) => {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'page-index-link';
    const changed = panel.dataset.card ? changedOnCard(home, panel.dataset.card) : 0;
    link.textContent = panelTitle(panel);
    if (changed) {
      const count = document.createElement('span');
      count.className = 'page-index-count';
      count.textContent = String(changed);
      count.title = `${changed} changed from the default`;
      link.append(' ', count);
    }
    link.addEventListener('click', () => {
      panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
      const first = panel.querySelector('input, select, textarea, button:not(.panel-reset-btn)');
      if (first) setTimeout(() => first.focus({ preventScroll: true }), 300);
    });
    link.panel = panel;
    return link;
  }));
  // Light up the card that is on screen.
  const old = observers.get(page);
  if (old) old.disconnect();
  if (typeof IntersectionObserver !== 'function') return;
  const root = document.getElementById('setup-content');
  const visible = new Set();
  const observer = new IntersectionObserver((records) => {
    records.forEach((r) => { if (r.isIntersecting) visible.add(r.target); else visible.delete(r.target); });
    const top = panels.find((p) => visible.has(p));
    nav.querySelectorAll('.page-index-link').forEach((link) => link.classList.toggle('active', link.panel === top));
  }, { root, threshold: 0.15 });
  panels.forEach((p) => observer.observe(p));
  observers.set(page, observer);
}

/** Rebuilds the index of whichever sub-tab page is showing. */
export function renderVisiblePageIndex() {
  const page = [...document.querySelectorAll('.setup-tab-panel:not(.hidden) .setup-subtab-panel:not(.hidden)')][0];
  renderPageIndex(page);
}

let pending = false;
// Waits two frames so a page that just appeared has laid out its panels.
const later = () => {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => requestAnimationFrame(() => { pending = false; renderVisiblePageIndex(); }));
};
// A page shows (a tab, a sub-tab, search, opening setup) or the Simple/Advanced view changes.
const watched = [document.getElementById('setup-screen'), ...document.querySelectorAll('.setup-tab-panel, .setup-subtab-panel')].filter(Boolean);
if (typeof MutationObserver === 'function') {
  const mo = new MutationObserver(later);
  watched.forEach((el) => mo.observe(el, { attributes: true, attributeFilter: ['class', 'data-settings-view'] }));
}
// Counts follow edits from anywhere (rows, undo, search, a reset).
document.getElementById('setup-content')?.addEventListener('change', () => setTimeout(renderVisiblePageIndex, 250));
window.addEventListener('reruntv:config-replaced', later);
