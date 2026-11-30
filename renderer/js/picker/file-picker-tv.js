// The RerunTV file picker on the TV (docs/design/15 §5.3): built like the TV
// menu and TV SETUP, because that is what reads from the couch. One column of
// big rows, one highlight, the box's own header saying where you are.
//
// - Places first: recent folders, channel folders, this PC, drives.
// - In a folder the thing you came to do is the top row (USE THIS FOLDER, ADD
//   3 VIDEOS, SAVE HERE), then subfolders, then (when picking files) the files.
//   Picking a folder lists no files, it counts them.
// - ▲▼ move, OK or ▶ open a folder or act, ◀ or Back go up a folder, Back from
//   the places closes it. MENU (or MORE OPTIONS… at the bottom) has the rest:
//   type a path, new folder, sort, filter, hidden files, the Windows dialog.
// - On the cable-guide layout it is a cable-guide page (the guide header and
//   the skin's buttons); on the legacy layout the theme's own colours.
// Same request and answer as picker/file-picker.js, which hands TV requests here.
import { S, dispatch } from '../core/state.js';
import { isTvMode } from '../tv/usage-mode.js';
import { currentUiMode } from '../cable-guide/mode.js';
import { CABLE_GUIDE_UI } from '../cable-guide/model.js';
import { createGuideHeader } from '../cable-guide/header.js';
import { wholeRows } from '../cable-guide/page.js';
import { Dialog, ModalSurface } from '../ui/dialog.js';
import { h } from '../ui/kit-core.js';
import { openOnScreenKeyboard } from '../ui/on-screen-keyboard.js';
import { openChoicePicker } from '../ui/tv-pickers.js';
import { formatSize, joinPath, keepBothName } from './file-picker-model.js';

const SORTS = ['name', 'date', 'size'];
const SORT_NAMES = { name: 'Name', date: 'Newest first', size: 'Largest first' };
const GROUPS = { recent: 'Recent', channels: 'Channel folders', home: 'This PC', drives: 'Drives', network: 'Network' };
// Places in this order, whatever order main lists them in.
const GROUP_ORDER = ['recent', 'channels', 'home', 'drives', 'network'];
const VIDEO = /^(mp4|mkv|avi|mov|webm|m4v|mpg|mpeg|ts|wmv|flv)$/i;
const IMAGE = /^(png|jpe?g|gif|webp|bmp)$/i;
const AUDIO = /^(mp3|wav|ogg|m4a|aac|flac)$/i;

/**
 * What the request picks, in words.
 * @param {object} request The picker request.
 * @returns {{one: string, many: string}} e.g. `{ one: 'video', many: 'videos' }`.
 */
function nouns(request) {
  const ext = request.extensions || [];
  if (ext.some((e) => VIDEO.test(e))) return { one: 'video', many: 'videos' };
  if (ext.some((e) => IMAGE.test(e))) return { one: 'picture', many: 'pictures' };
  if (ext.some((e) => AUDIO.test(e))) return { one: 'audio file', many: 'audio files' };
  return { one: 'file', many: 'files' };
}

/**
 * Counts a thing: "1 video", "3 videos".
 * @param {number} n The count.
 * @param {{one: string, many: string}} noun The words.
 * @returns {string} The phrase.
 */
const count = (n, noun) => `${n} ${n === 1 ? noun.one : noun.many}`;

/**
 * Opens the couch picker for one request.
 * @param {object} request From main (see picker/file-picker.js).
 * @returns {Promise<object>} `{ paths }`, `{ cancel: true }` or `{ native: true }`.
 */
export function openCouchPicker(request) {
  return new Promise((resolve) => {
    const c = (S.config && S.config.controls) || {};
    const save = request.mode === 'save';
    const folderMode = !!request.folder;
    const multiple = !!request.multiple && !save && !folderMode;
    const noun = folderMode ? { one: 'file', many: 'files' } : nouns(request);
    const title = request.title || (save ? 'Save as' : folderMode ? 'Choose a folder' : multiple ? `Add ${noun.many}` : `Choose a ${noun.one}`);
    const cableGuide = currentUiMode() === CABLE_GUIDE_UI;

    const state = {
      dir: null, listing: null, places: [], selected: new Set(), filter: '',
      sort: SORTS.includes(c.filePickerSort) ? c.filePickerSort : 'name',
      hidden: !!c.filePickerHidden,
      name: request.defaultName || '',
    };
    let settled = false;
    const header = cableGuide ? createGuideHeader() : null;

    const surface = ModalSurface({
      className: `file-picker fp-couch${cableGuide ? ' cg-surface' : ''}`,
      label: title,
      onCancel: () => back(),
    });
    let stopRows = () => {};
    function finish(answer) {
      if (settled) return;
      settled = true;
      stopRows();
      if (header) header.destroy();
      surface.close();
      resolve(answer);
    }

    // ---------- Layout ----------
    const list = h('div', { className: 'fp-c-list', attrs: { role: 'listbox', 'aria-label': title }, dataset: { uiArrows: 'horizontal' } });
    const hint = h('div', { className: 'fp-c-hint' });
    const plainHead = h('div', { className: 'fp-c-head' },
      h('div', { className: 'fp-c-where' }), h('div', { className: 'fp-c-name' }), h('div', { className: 'fp-c-help' }));
    const frame = h('div', { className: cableGuide ? 'cg-frame fp-c-frame' : 'fp-c-frame' }, cableGuide ? header.el : plainHead, list, hint);
    surface.el.appendChild(frame);
    // Whole rows only, as the boxes' menus showed them (cable-guide pages do the same).
    if (cableGuide) stopRows = wholeRows(list);

    const setHead = (where, name, help) => {
      if (header) { header.setFocus({ where, name, help }); return; }
      plainHead.querySelector('.fp-c-where').textContent = where;
      plainHead.querySelector('.fp-c-name').textContent = name;
      plainHead.querySelector('.fp-c-help').textContent = help;
    };

    // ---------- Rows ----------
    /**
     * One row: a label, an optional value on the right, and what OK does.
     * @param {object} row `{ label, value, kind, onOk, onRight, key }`.
     * @returns {HTMLElement} The row button.
     */
    const rowEl = ({ label, value = '', kind = '', onOk, key = '' }) => {
      const btn = h('button', {
        className: `fp-c-row${cableGuide ? ' cg-btn cg-menu-btn' : ''}${kind ? ` is-${kind}` : ''}`,
        attrs: { type: 'button', role: 'option', 'data-key': key },
      },
      h('span', { className: 'fp-c-label', text: label }),
      h('span', { className: 'fp-c-value', text: value }));
      btn.addEventListener('click', () => onOk());
      btn.__onOk = onOk;
      btn.__kind = kind;
      return btn;
    };
    // On the cable-guide layout a label is sized as a row (cg-menu-btn's font and height), so the
    // list keeps an even pitch and whole-row fitting is exact.
    const groupEl = (text) => h('div', { className: `fp-c-group${cableGuide ? ' cg-menu-btn' : ''}`, text, attrs: { 'aria-hidden': 'true' } });

    const visibleEntries = () => {
      const l = state.listing;
      if (!l || l.error) return [];
      const q = state.filter.trim().toLowerCase();
      return l.entries.filter((e) => (!q || e.name.toLowerCase().includes(q)) && (e.folder || (!folderMode && e.matches)));
    };

    function paint({ focusKey = null } = {}) {
      list.textContent = '';
      const rows = [];
      if (!state.dir) {
        setHead(title, 'Places', 'Pick where to start. OK opens a place.');
        const groups = new Map();
        state.places.forEach((p) => { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group).push(p); });
        GROUP_ORDER.filter((g) => groups.has(g)).forEach((g) => {
          list.appendChild(groupEl(GROUPS[g] || g));
          groups.get(g).forEach((p) => {
            const r = rowEl({ label: p.label, value: g === 'drives' || g === 'home' ? '' : p.path, kind: 'folder', key: p.path, onOk: () => open(p.path) });
            list.appendChild(r);
            rows.push(r);
          });
        });
        if (!state.places.length) list.appendChild(groupEl('Looking for drives and folders…'));
      } else {
        const l = state.listing;
        const name = l && l.crumbs && l.crumbs.length ? l.crumbs[l.crumbs.length - 1].label : state.dir;
        const entries = visibleEntries();
        const folders = entries.filter((e) => e.folder);
        const files = entries.filter((e) => !e.folder);
        let help = state.dir;
        if (l && l.error) help = l.error;
        else if (l) help = `${count(l.matching, noun)} · ${folders.length} ${folders.length === 1 ? 'folder' : 'folders'} here${state.filter ? ` · filtered: "${state.filter}"` : ''}`;
        setHead(title, name, help);
        // The action first.
        if (folderMode && l && !l.error) {
          const r = rowEl({ label: 'Use this folder', value: count(l.matching, noun), kind: 'primary', key: '@use', onOk: () => finish({ paths: [state.dir] }) });
          list.appendChild(r); rows.push(r);
        }
        if (save && l && !l.error) {
          const nameRow = rowEl({ label: 'File name', value: state.name || 'Choose a name', kind: 'field', key: '@name', onOk: () => editName() });
          const saveRow = rowEl({ label: 'Save here', value: state.name, kind: 'primary', key: '@save', onOk: () => saveHere() });
          list.appendChild(nameRow); list.appendChild(saveRow); rows.push(nameRow, saveRow);
        }
        if (multiple && state.selected.size) {
          const r = rowEl({ label: `Add ${count(state.selected.size, noun)}`, kind: 'primary', key: '@add', onOk: () => finish({ paths: [...state.selected] }) });
          list.appendChild(r); rows.push(r);
        }
        if (l && !l.error) {
          if (folders.length) list.appendChild(groupEl('Folders'));
          folders.forEach((e) => {
            const r = rowEl({ label: e.name, value: '›', kind: 'folder', key: e.path, onOk: () => open(e.path) });
            list.appendChild(r); rows.push(r);
          });
          if (!folderMode && !save && files.length) list.appendChild(groupEl(noun.many[0].toUpperCase() + noun.many.slice(1)));
          if (!folderMode && !save) {
            files.forEach((e) => {
              const ticked = state.selected.has(e.path);
              const r = rowEl({
                label: multiple ? `${ticked ? '☑' : '☐'}  ${e.name}` : e.name,
                value: formatSize(e.size),
                kind: ticked ? 'file is-ticked' : 'file',
                key: e.path,
                onOk: () => (multiple ? toggle(e.path) : finish({ paths: [e.path] })),
              });
              list.appendChild(r); rows.push(r);
            });
          }
          if (!entries.length) list.appendChild(groupEl(state.filter ? 'Nothing here matches the filter.' : folderMode ? 'No folders inside this one.' : `No ${noun.many} or folders here.`));
          if (l.total > l.offset + l.entries.length) {
            const r = rowEl({ label: `Show more (${l.total - l.offset - l.entries.length} more)`, kind: 'more', key: '@more', onOk: () => loadMore() });
            list.appendChild(r); rows.push(r);
          }
        } else if (!l) {
          list.appendChild(groupEl('Opening…'));
        }
      }
      const more = rowEl({ label: 'More options…', kind: 'options', key: '@options', onOk: () => options() });
      list.appendChild(more); rows.push(more);
      hint.textContent = state.dir
        ? 'OK OPEN  ·  ◀ UP A FOLDER  ·  MENU MORE OPTIONS  ·  BACK UP'
        : 'OK OPEN  ·  MENU MORE OPTIONS  ·  BACK CLOSE';
      // Focus: the row asked for, else the first that makes sense here.
      const wanted = focusKey && rows.find((r) => r.dataset.key === focusKey);
      const first = wanted
        || (folderMode && rows.find((r) => r.__kind === 'folder'))
        || rows.find((r) => r.__kind !== 'options' && r.__kind !== 'field')
        || rows[0];
      if (first) { first.focus({ preventScroll: true }); first.scrollIntoView({ block: 'nearest' }); }
    }

    // ---------- Moving around ----------
    const listOpts = (offset = 0) => ({ extensions: request.extensions || [], showHidden: state.hidden, sort: state.sort, offset });

    async function open(dir, { focusKey = null } = {}) {
      state.dir = dir;
      state.listing = null;
      state.filter = '';
      paint();
      if (!dir) { paint({ focusKey }); return; }
      const listing = await window.api.browseList(dir, listOpts());
      if (settled || state.dir !== dir) return;
      state.listing = listing;
      if (listing && listing.dir) state.dir = listing.dir;
      paint({ focusKey });
    }

    async function loadMore() {
      const l = state.listing;
      if (!l) return;
      const more = await window.api.browseList(state.dir, listOpts(l.offset + l.entries.length));
      if (settled || !more || more.error) return;
      const nextKey = more.entries[0] && more.entries[0].path;
      l.entries = l.entries.concat(more.entries);
      paint({ focusKey: nextKey });
    }

    // Back / ◀: up a folder (focus lands on the folder you came out of); from a
    // drive's top, the places; from the places, close.
    function back() {
      if (!state.dir) { finish({ cancel: true }); return; }
      const parent = state.listing && state.listing.parent;
      const from = state.dir;
      open(parent || null, { focusKey: from });
    }

    function toggle(filePath) {
      if (state.selected.has(filePath)) state.selected.delete(filePath); else state.selected.add(filePath);
      paint({ focusKey: filePath });
    }

    function editName() {
      openOnScreenKeyboard({ title: 'FILE NAME', value: state.name, maxLength: 200, mixedCase: true }).then((text) => {
        if (text != null && text.trim()) state.name = text.trim();
        paint({ focusKey: '@save' });
      });
    }

    async function saveHere() {
      if (!state.dir) return;
      if (!state.name) { editName(); return; }
      const taken = new Set(((state.listing && state.listing.entries) || []).map((e) => e.name.toLowerCase()));
      if (!taken.has(state.name.toLowerCase())) { finish({ paths: [joinPath(state.dir, state.name)] }); return; }
      const choice = await Dialog({
        title: 'A file with that name is already here',
        message: `${state.name} is already in this folder.`,
        actions: [
          { label: 'KEEP BOTH', value: 'both', isDefault: true },
          { label: 'REPLACE IT', value: 'replace', variant: 'danger' },
          { label: 'CANCEL', value: null },
        ],
      }).result;
      if (choice === 'both') finish({ paths: [joinPath(state.dir, keepBothName(state.name, taken))] });
      else if (choice === 'replace') finish({ paths: [joinPath(state.dir, state.name)] });
      else paint({ focusKey: '@save' });
    }

    // ---------- MORE OPTIONS ----------
    async function options() {
      const here = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
      const items = [
        { value: 'path', label: 'Type a folder path' },
        ...(state.dir && (folderMode || save) ? [{ value: 'newfolder', label: 'New folder here' }] : []),
        ...(state.dir ? [{ value: 'filter', label: state.filter ? `Filter: "${state.filter}" (change)` : 'Filter this folder' }] : []),
        ...(state.filter ? [{ value: 'unfilter', label: 'Clear the filter' }] : []),
        ...SORTS.map((s) => ({ value: `sort:${s}`, label: `Sort: ${SORT_NAMES[s]}${s === state.sort ? ' (now)' : ''}` })),
        { value: 'hidden', label: state.hidden ? 'Hide hidden and system files' : 'Show hidden and system files' },
        { value: 'places', label: 'Go to places' },
        { value: 'native', label: 'Use the Windows dialog instead' },
        { value: 'cancel', label: 'Cancel' },
      ];
      const pick = await openChoicePicker({ title: 'MORE OPTIONS', options: items, value: '' });
      if (settled) return;
      if (!pick) { paint({ focusKey: here }); return; }
      if (pick === 'native') { finish({ native: true }); return; }
      if (pick === 'cancel') { finish({ cancel: true }); return; }
      if (pick === 'places') { open(null); return; }
      if (pick === 'hidden') { state.hidden = !state.hidden; if (state.dir) open(state.dir); else paint(); return; }
      if (pick === 'unfilter') { state.filter = ''; paint(); return; }
      if (pick.startsWith('sort:')) {
        state.sort = pick.slice(5);
        dispatch({ type: 'settings.set', path: ['controls', 'filePickerSort'], value: state.sort });
        if (state.dir) open(state.dir); else paint();
        return;
      }
      if (pick === 'filter') {
        const text = await openOnScreenKeyboard({ title: 'FILTER THIS FOLDER', value: state.filter, maxLength: 80, mixedCase: true });
        if (text != null) state.filter = text.trim();
        paint();
        return;
      }
      if (pick === 'path') {
        const text = await openOnScreenKeyboard({ title: 'TYPE A FOLDER PATH', value: state.dir || '', maxLength: 260, mixedCase: true });
        if (text && text.trim()) open(text.trim()); else paint({ focusKey: here });
        return;
      }
      if (pick === 'newfolder') {
        const name = await openOnScreenKeyboard({ title: 'NEW FOLDER NAME', value: '', maxLength: 120, mixedCase: true });
        if (!name || !name.trim()) { paint({ focusKey: here }); return; }
        const made = await window.api.browseMakeFolder(state.dir, name.trim());
        if (made && made.path) open(made.path);
        else { paint({ focusKey: here }); setHead(title, 'Couldn’t make that folder', (made && made.error) || ''); }
      }
    }

    // ---------- Keys ----------
    // ◀ ▶ reach the rows as keys (the list is a data-ui-arrows control, so TV
    // routing hands them over). ▲▼ for a keyboard outside TV mode. MENU arrives as
    // a dialog-menu event from TV routing, or as ? / ContextMenu from a keyboard.
    surface.el.addEventListener('keydown', (event) => {
      const row = event.target && event.target.closest && event.target.closest('.fp-c-row');
      if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); back(); return; }
      if (event.key === 'ArrowRight') {
        event.preventDefault(); event.stopPropagation();
        if (row && row.__kind === 'folder') row.__onOk();
        return;
      }
      if (event.key === '?' || event.key === 'ContextMenu') { event.preventDefault(); event.stopPropagation(); options(); return; }
      if ((event.key === 'PageDown' || event.key === 'PageUp') && row) {
        // CH ▲▼ / LB RB: a screenful of rows at a time.
        event.preventDefault(); event.stopPropagation();
        const rows = Array.from(list.querySelectorAll('.fp-c-row'));
        const per = Math.max(1, Math.floor(list.clientHeight / Math.max(1, row.offsetHeight + 6)) - 1);
        const at = rows.indexOf(row) + (event.key === 'PageDown' ? per : -per);
        const next = rows[Math.max(0, Math.min(rows.length - 1, at))];
        if (next) { next.focus(); next.scrollIntoView({ block: 'nearest' }); }
        return;
      }
      if (event.key === 'Escape' && !isTvMode()) { event.preventDefault(); event.stopPropagation(); back(); return; }
      if (!isTvMode() && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && row) {
        const rows = Array.from(list.querySelectorAll('.fp-c-row'));
        const next = rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
        if (next) { event.preventDefault(); next.focus(); next.scrollIntoView({ block: 'nearest' }); }
      }
    });
    surface.el.addEventListener('dialog-menu', () => options());

    // ---------- Start ----------
    surface.open({ initialFocus: false });
    const start = request.defaultPath || (c.filePickerStart !== 'places' ? request.lastFolder : null) || null;
    window.api.browsePlaces().then((places) => {
      if (settled) return;
      state.places = places || [];
      if (!state.dir) paint();
    }).catch(() => {});
    open(start);
  });
}
