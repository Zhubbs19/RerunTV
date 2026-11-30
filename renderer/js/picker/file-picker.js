// The RerunTV file and folder picker (docs/design/15 §5), the desk layout: what opens instead of
// the Windows dialog when the File & folder picker setting says so
// (main/ui/pickers.js decides and sends `picker:open`). One component for both
// modes: full screen and remote-first on the TV, a large dialog over setup at a
// desk.
//
// - Places on the left: drives, home folders, the folders channels use, recent
//   and network folders (main/ui/browse.js).
// - The folder in the middle: subfolders first, then the files being picked;
//   other files are listed dimmed, so a folder is recognisable but they can't
//   be picked.
// - Folder mode: USE THIS FOLDER returns the folder on screen, with a count of
//   what it holds. File mode: OK picks a file (or ticks it when picking several).
//   Save mode: a file-name box and SAVE HERE.
// - A remote: OK opens a folder or picks a file, Back goes up a folder and then
//   cancels, a text box opens the on-screen keyboard. A mouse: click selects,
//   double-click opens or picks. A keyboard: arrows, Enter, Backspace up a
//   folder, typing filters, Esc cancels, Ctrl+A selects every file.
import { S, dispatch } from '../core/state.js';
import { isTvMode } from '../tv/usage-mode.js';
import { Button } from '../ui/button.js';
import { Dialog, ModalSurface } from '../ui/dialog.js';
import { h } from '../ui/kit-core.js';
import { openOnScreenKeyboard } from '../ui/on-screen-keyboard.js';
import { formatLength, formatSize, joinPath, keepBothName } from './file-picker-model.js';
import { openCouchPicker } from './file-picker-tv.js';

const SORTS = ['name', 'date', 'size'];
const SORT_LABELS = { name: 'NAME', date: 'NEWEST', size: 'LARGEST' };
const GROUP_LABELS = { drives: 'DRIVES', home: 'THIS PC', channels: 'CHANNEL FOLDERS', recent: 'RECENT', network: 'NETWORK' };
const KIND_ICONS = { folder: '📁', video: '🎞', image: '🖼', audio: '🎵', file: '📄', place: '📁' };
const VIDEO_EXT = /\.(mp4|mkv|avi|mov|webm|m4v|mpg|mpeg|ts|wmv|flv)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

/**
 * The picker's settings from the config, with their defaults.
 * @returns {object} `{ start, previews, hidden, sort }`.
 */
function pickerSettings() {
  const c = (S.config && S.config.controls) || {};
  return {
    start: c.filePickerStart === 'places' ? 'places' : 'last',
    previews: c.filePickerPreviews !== false,
    hidden: !!c.filePickerHidden,
    sort: SORTS.includes(c.filePickerSort) ? c.filePickerSort : 'name',
  };
}

/**
 * What the request is picking, in words, for the title and the count line.
 * @param {object} request The picker request.
 * @returns {string} e.g. `videos`, `pictures`, `files`.
 */
function pickNoun(request) {
  const ext = request.extensions || [];
  if (ext.some((e) => VIDEO_EXT.test(`.${e}`))) return 'videos';
  if (ext.some((e) => IMAGE_EXT.test(`.${e}`))) return 'pictures';
  if (ext.some((e) => /^(mp3|wav|ogg|m4a|aac|flac)$/i.test(e))) return 'audio files';
  return 'files';
}

/**
 * Whether the picker should use its remote-sized layout.
 * @returns {boolean} True in TV mode or while a remote drives setup.
 */
function tvSized() {
  return isTvMode() || document.documentElement.classList.contains('remote-nav');
}

/**
 * Whether a click came from a remote's OK or the keyboard's Enter (no pointer), not a mouse.
 * @param {MouseEvent} event The click.
 * @returns {boolean} True for a press without a pointer.
 */
const pressed = (event) => !event || event.detail === 0;

/**
 * Opens the picker for one request and resolves with the answer for main.
 * @param {object} request From main: `{ mode, folder, multiple, extensions, title, defaultPath, defaultName, lastFolder }`.
 * @returns {Promise<object>} `{ paths }`, `{ cancel: true }` or `{ native: true }`.
 */
export function openFilePicker(request) {
  // On the TV (or with a remote in hand) the couch picker: one column, like the TV menu.
  if (tvSized()) return openCouchPicker(request);
  return new Promise((resolve) => {
    const settings = pickerSettings();
    // The TV layout (remote-sized, text boxes as keyboard buttons) or the desk one.
    const tv = tvSized();
    const save = request.mode === 'save';
    const folderMode = !!request.folder;
    const multiple = !!request.multiple && !save && !folderMode;
    const noun = folderMode ? 'folders' : pickNoun(request);
    const title = (request.title || (save ? 'Save as' : folderMode ? 'Choose a folder' : multiple ? `Choose ${noun}` : `Choose a file`)).toUpperCase();

    const state = { dir: null, listing: null, places: [], selected: new Set(), sort: settings.sort, filter: '', history: [], previewToken: 0 };
    let settled = false;
    const finish = (answer) => {
      if (settled) return;
      settled = true;
      surface.close();
      resolve(answer);
    };

    // Back on a remote: up the folders already visited, then cancel.
    const surface = ModalSurface({
      className: `file-picker${tv ? ' is-tv' : ''}`,
      label: title,
      onCancel: () => {
        if (state.history.length) { const prev = state.history.pop(); load(prev, { push: false }); return; }
        finish({ cancel: true });
      },
    });

    // ---------- Layout ----------
    const crumbs = h('div', { className: 'fp-crumbs', attrs: { 'aria-label': 'Folder path' } });
    const placesEl = h('div', { className: 'fp-places', attrs: { role: 'list', 'aria-label': 'Places' } });
    const listEl = h('div', { className: 'fp-list', attrs: { role: 'listbox', 'aria-label': 'Folder contents', 'aria-multiselectable': multiple ? 'true' : 'false' } });
    const previewEl = h('div', { className: 'fp-preview', attrs: { 'aria-live': 'polite' } });
    const statusEl = h('div', { className: 'fp-status', attrs: { role: 'status' } });
    // A text box. On the TV it is a button that opens the on-screen keyboard:
    // a remote can't leave a focused text input inside a dialog (its arrows
    // move the caret). At a desk it is a real text box.
    const field = ({ label, placeholder, value = '', className, onInput, onEnter }) => {
      let current = value;
      if (tv) {
        const btn = Button({ label: '', className: `${className} fp-field-btn`, onPress: () => {
          openOnScreenKeyboard({ title: label, value: current, maxLength: 240, mixedCase: true }).then((text) => {
            if (text != null) { current = text; paint(); if (onInput) onInput(text); if (onEnter) onEnter(text); }
            btn.focus();
          });
        } });
        const paint = () => { btn.textContent = current ? `${label}: ${current}` : placeholder; };
        paint();
        return { el: btn, get: () => current, set: (v) => { current = v; paint(); }, focus: () => btn.focus() };
      }
      const input = h('input', { className, attrs: { type: 'text', placeholder, 'aria-label': label } });
      input.value = value;
      if (onInput) input.addEventListener('input', () => onInput(input.value));
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && onEnter) { event.preventDefault(); event.stopPropagation(); onEnter(input.value); }
      });
      return { el: input, get: () => input.value, set: (v) => { input.value = v; }, focus: () => input.focus() };
    };
    const filterField = field({ label: 'FILTER', placeholder: tv ? 'FILTER THIS FOLDER' : 'Filter this folder…', className: 'fp-filter', onInput: (text) => { state.filter = text; paintList(); } });
    const nameField = save ? field({ label: 'FILE NAME', placeholder: 'FILE NAME', value: request.defaultName || '', className: 'fp-name', onEnter: tv ? null : () => primary() }) : null;
    const sortBtn = Button({ label: `SORT: ${SORT_LABELS[state.sort]}`, className: 'fp-sort', onPress: () => cycleSort() });
    const primaryBtn = Button({ label: '', variant: 'primary', isDefault: true, className: 'fp-primary', onPress: () => primary() });

    const tools = h('div', { className: 'fp-tools' },
      filterField.el,
      sortBtn,
      Button({ label: 'TYPE A PATH', className: 'fp-typepath', onPress: () => typePath() }),
      ...(folderMode || save ? [Button({ label: 'NEW FOLDER', className: 'fp-newfolder', onPress: () => newFolder() })] : []));
    const footerButtons = h('div', { className: 'fp-actions' },
      Button({ label: 'USE WINDOWS DIALOG…', className: 'fp-native', onPress: () => finish({ native: true }) }),
      Button({ label: 'CANCEL', className: 'fp-cancel', onPress: () => finish({ cancel: true }) }),
      primaryBtn);
    const footer = h('div', { className: 'fp-footer' }, statusEl, ...(nameField ? [h('div', { className: 'fp-name-row' }, ...(tv ? [] : [h('span', { text: 'FILE NAME' })]), nameField.el)] : []), footerButtons);
    const panel = h('div', { className: 'fp-panel' },
      h('div', { className: 'fp-head' }, h('div', { className: 'fp-title', text: title }), crumbs),
      h('div', { className: 'fp-body' }, placesEl, h('div', { className: 'fp-main' }, tools, listEl), settings.previews ? previewEl : h('div', { className: 'fp-preview is-off' })),
      footer);
    surface.el.appendChild(panel);

    // ---------- Painting ----------
    const paintPrimary = () => {
      let label;
      let disabled;
      if (save) { label = 'SAVE HERE'; disabled = !state.dir; }
      else if (folderMode) { label = 'USE THIS FOLDER'; disabled = !state.dir; }
      else if (multiple) { label = `ADD ${state.selected.size} ${noun.toUpperCase()}`; disabled = !state.selected.size; }
      else { label = 'OPEN'; disabled = !state.selected.size; }
      primaryBtn.textContent = label;
      primaryBtn.disabled = disabled;
    };

    const paintStatus = () => {
      const l = state.listing;
      if (!state.dir) { statusEl.textContent = 'Choose a place to start.'; return; }
      if (!l) { statusEl.textContent = 'Opening…'; return; }
      if (l.error) { statusEl.textContent = l.error; return; }
      const folders = l.entries.filter((e) => e.folder).length;
      const parts = [];
      if (folderMode || save) parts.push(`${l.matching} ${l.matching === 1 ? 'file' : 'files'} here`);
      else parts.push(`${l.matching} ${noun} here`);
      if (folders) parts.push(`${folders} ${folders === 1 ? 'folder' : 'folders'}`);
      if (multiple) parts.push(`${state.selected.size} chosen`);
      statusEl.textContent = parts.join(' · ');
    };

    const paintCrumbs = () => {
      crumbs.textContent = '';
      const steps = state.listing && !state.listing.error ? state.listing.crumbs : (state.dir ? [{ label: state.dir, path: state.dir }] : []);
      crumbs.appendChild(Button({ label: 'PLACES', bare: true, className: 'fp-crumb', onPress: () => load(null) }));
      steps.forEach((step) => {
        crumbs.appendChild(h('span', { className: 'fp-crumb-sep', text: '›', attrs: { 'aria-hidden': 'true' } }));
        crumbs.appendChild(Button({ label: step.label, bare: true, className: 'fp-crumb', onPress: () => load(step.path) }));
      });
    };

    const paintPlaces = () => {
      placesEl.textContent = '';
      let group = '';
      state.places.forEach((place) => {
        if (place.group !== group) {
          group = place.group;
          placesEl.appendChild(h('div', { className: 'fp-group', text: GROUP_LABELS[group] || group.toUpperCase() }));
        }
        const here = state.dir && state.dir.toLowerCase() === place.path.toLowerCase();
        placesEl.appendChild(Button({
          label: place.label,
          bare: true,
          className: `fp-place${here ? ' is-here' : ''}`,
          title: place.path,
          onPress: () => load(place.path),
        }));
      });
    };

    const rowMeta = (entry) => {
      if (entry.folder) return 'Folder';
      const bits = [formatSize(entry.size)];
      if (entry.modified) bits.push(new Date(entry.modified).toLocaleDateString());
      return bits.filter(Boolean).join(' · ');
    };

    const visibleEntries = () => {
      const l = state.listing;
      if (!l || l.error) return [];
      const q = state.filter.trim().toLowerCase();
      return q ? l.entries.filter((e) => e.name.toLowerCase().includes(q)) : l.entries;
    };

    const paintList = () => {
      listEl.textContent = '';
      if (!state.dir) {
        listEl.appendChild(h('div', { className: 'fp-empty', text: 'Choose a drive, a folder or a recent place on the left.' }));
        state.places.forEach((place) => listEl.appendChild(entryRow({ name: place.label, path: place.path, folder: true, kind: 'place', matches: true, meta: place.path })));
        paintStatus(); paintPrimary();
        return;
      }
      const l = state.listing;
      if (l && l.error) {
        listEl.appendChild(h('div', { className: 'fp-empty', text: l.error }));
      } else if (l) {
        const entries = visibleEntries();
        if (l.parent) listEl.appendChild(entryRow({ name: '..  Up a folder', path: l.parent, folder: true, kind: 'folder', matches: true, meta: '', up: true }));
        if (!entries.length) listEl.appendChild(h('div', { className: 'fp-empty', text: state.filter ? 'Nothing here matches the filter.' : 'This folder is empty.' }));
        entries.forEach((entry) => listEl.appendChild(entryRow(entry)));
        if (l.total > l.offset + l.entries.length) {
          listEl.appendChild(Button({ label: `SHOW MORE (${l.total - l.offset - l.entries.length} MORE)`, className: 'fp-more', onPress: () => loadMore() }));
        }
      }
      paintStatus(); paintPrimary();
    };

    const entryRow = (entry) => {
      const pickable = entry.folder || (!folderMode && entry.matches);
      const chosen = state.selected.has(entry.path);
      const content = [
        h('span', { className: 'fp-icon', text: entry.up ? '⬑' : (KIND_ICONS[entry.kind] || KIND_ICONS.file), attrs: { 'aria-hidden': 'true' } }),
        h('span', { className: 'fp-name-text', text: entry.name }),
        h('span', { className: 'fp-meta', text: entry.meta != null ? entry.meta : rowMeta(entry) }),
      ];
      if (multiple && !entry.folder && entry.matches) content.unshift(h('span', { className: 'fp-tick', text: chosen ? '☑' : '☐', attrs: { 'aria-hidden': 'true' } }));
      if (!pickable) return h('div', { className: 'fp-row is-other', attrs: { 'aria-disabled': 'true' } }, ...content);
      const row = h('button', {
        className: `fp-row${entry.folder ? ' is-folder' : ''}${chosen ? ' is-chosen' : ''}`,
        attrs: { type: 'button', role: 'option', 'aria-selected': chosen ? 'true' : 'false', 'data-path': entry.path },
      }, ...content);
      row.addEventListener('click', (event) => {
        if (entry.folder) {
          // A remote's OK or Enter opens it; a mouse click just selects it.
          if (pressed(event)) load(entry.path);
          else row.focus();
          return;
        }
        if (multiple) { toggle(entry.path); row.focus(); return; }
        if (pressed(event)) { finish({ paths: [entry.path] }); return; }
        state.selected = new Set([entry.path]);
        listEl.querySelectorAll('.fp-row.is-chosen').forEach((r) => r.classList.remove('is-chosen'));
        row.classList.add('is-chosen');
        paintPrimary();
      });
      row.addEventListener('dblclick', () => {
        if (entry.folder) load(entry.path);
        else if (!multiple) finish({ paths: [entry.path] });
      });
      row.addEventListener('focus', () => preview(entry));
      return row;
    };

    const toggle = (filePath) => {
      if (state.selected.has(filePath)) state.selected.delete(filePath); else state.selected.add(filePath);
      const row = listEl.querySelector(`.fp-row[data-path="${CSS.escape(filePath)}"]`);
      if (row) {
        const on = state.selected.has(filePath);
        row.classList.toggle('is-chosen', on);
        row.setAttribute('aria-selected', on ? 'true' : 'false');
        const tick = row.querySelector('.fp-tick');
        if (tick) tick.textContent = on ? '☑' : '☐';
      }
      paintStatus(); paintPrimary();
    };

    const preview = (entry) => {
      if (!settings.previews) return;
      const token = ++state.previewToken;
      previewEl.textContent = '';
      if (!entry || entry.folder) return;
      previewEl.appendChild(h('div', { className: 'fp-preview-name', text: entry.name }));
      const meta = h('div', { className: 'fp-preview-meta', text: rowMeta(entry) });
      previewEl.appendChild(meta);
      if (IMAGE_EXT.test(entry.name) && window.api && window.api.toFileUrl) {
        window.api.toFileUrl(entry.path).then((url) => {
          if (token !== state.previewToken || !url) return;
          previewEl.insertBefore(h('img', { className: 'fp-thumb', attrs: { src: url, alt: '' } }), previewEl.firstChild);
        }).catch(() => {});
      } else if (VIDEO_EXT.test(entry.name) && window.api && window.api.probeDuration) {
        // Only for the row that stays focused a moment: holding ▼ shouldn't probe every file.
        setTimeout(() => {
          if (token !== state.previewToken) return;
          window.api.probeDuration('local', entry.path).then((seconds) => {
            if (token !== state.previewToken) return;
            const length = formatLength(Number(seconds));
            if (length) meta.textContent = `${length} · ${rowMeta(entry)}`;
          }).catch(() => {});
        }, 350);
      }
    };

    // ---------- Loading ----------
    const listOpts = (offset = 0) => ({ extensions: request.extensions || [], showHidden: settings.hidden, sort: state.sort, offset });

    async function load(dir, { push = true, focusFirst = true } = {}) {
      if (push && state.dir && dir !== state.dir) state.history.push(state.dir);
      if (!push && dir == null) state.history = [];
      state.dir = dir;
      state.listing = null;
      state.filter = '';
      filterField.set('');
      paintCrumbs(); paintPlaces(); paintList();
      if (dir) {
        const listing = await window.api.browseList(dir, listOpts());
        if (settled || state.dir !== dir) return;
        state.listing = listing;
        if (listing && listing.dir) state.dir = listing.dir;
        paintCrumbs(); paintPlaces(); paintList();
      }
      if (focusFirst) {
        const first = listEl.querySelector('.fp-row:not(.is-other)') || listEl.querySelector('button') || primaryBtn;
        if (first) { first.focus({ preventScroll: true }); first.scrollIntoView({ block: 'nearest' }); }
      }
    }

    async function loadMore() {
      const l = state.listing;
      if (!l) return;
      const more = await window.api.browseList(state.dir, listOpts(l.offset + l.entries.length));
      if (settled || !more || more.error) return;
      const firstNew = l.entries.length;
      l.entries = l.entries.concat(more.entries);
      paintList();
      const rows = listEl.querySelectorAll('.fp-row:not(.is-other)');
      const target = rows[Math.min(rows.length - 1, firstNew + (l.parent ? 1 : 0))];
      if (target) target.focus();
    }

    function cycleSort() {
      state.sort = SORTS[(SORTS.indexOf(state.sort) + 1) % SORTS.length];
      sortBtn.textContent = `SORT: ${SORT_LABELS[state.sort]}`;
      dispatch({ type: 'settings.set', path: ['controls', 'filePickerSort'], value: state.sort });
      if (state.dir) load(state.dir, { push: false, focusFirst: false }).then(() => sortBtn.focus());
    }

    function typePath() {
      openOnScreenKeyboard({ title: 'TYPE A FOLDER PATH', value: state.dir || '', maxLength: 260, mixedCase: true }).then((text) => {
        if (text && text.trim()) load(text.trim());
        else primaryBtn.focus();
      });
    }

    function newFolder() {
      if (!state.dir) return;
      openOnScreenKeyboard({ title: 'NEW FOLDER NAME', value: '', maxLength: 120, mixedCase: true }).then(async (name) => {
        if (!name || !name.trim()) return;
        const made = await window.api.browseMakeFolder(state.dir, name.trim());
        if (made && made.path) load(made.path);
        else statusEl.textContent = (made && made.error) || 'The folder could not be made.';
      });
    }

    async function primary() {
      if (primaryBtn.disabled) return;
      if (folderMode) { finish({ paths: [state.dir] }); return; }
      if (!save) { finish({ paths: [...state.selected] }); return; }
      const name = (nameField.get() || '').trim();
      if (!name) { nameField.focus(); statusEl.textContent = 'Type a file name first.'; return; }
      const taken = new Set((state.listing && state.listing.entries ? state.listing.entries : []).map((e) => e.name.toLowerCase()));
      if (!taken.has(name.toLowerCase())) { finish({ paths: [joinPath(state.dir, name)] }); return; }
      const choice = await Dialog({
        title: 'A file with that name is already here',
        message: `${name} is already in this folder.`,
        actions: [
          { label: 'KEEP BOTH', value: 'both', isDefault: true },
          { label: 'REPLACE IT', value: 'replace', variant: 'danger' },
          { label: 'CANCEL', value: null },
        ],
      }).result;
      if (choice === 'both') finish({ paths: [joinPath(state.dir, keepBothName(name, taken))] });
      else if (choice === 'replace') finish({ paths: [joinPath(state.dir, name)] });
      else nameField.focus();
    }

    // ---------- Keyboard and mouse at a desk ----------
    surface.el.addEventListener('keydown', (event) => {
      const target = event.target;
      const typing = target === filterField.el || (nameField && target === nameField.el);
      if (event.key === 'Escape' && !isTvMode()) { event.preventDefault(); event.stopPropagation(); finish({ cancel: true }); return; }
      if (typing) return;
      if (event.key === 'Backspace' && state.listing && state.listing.parent) { event.preventDefault(); load(state.listing.parent); return; }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && multiple) {
        event.preventDefault();
        visibleEntries().filter((e) => !e.folder && e.matches).forEach((e) => state.selected.add(e.path));
        paintList();
        return;
      }
      if (!isTvMode() && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && target.classList && target.classList.contains('fp-row')) {
        const rows = Array.from(listEl.querySelectorAll('.fp-row:not(.is-other)'));
        const next = rows[rows.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1)];
        if (next) { event.preventDefault(); next.focus(); next.scrollIntoView({ block: 'nearest' }); }
        return;
      }
      if (!isTvMode() && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== ' ') {
        filterField.focus();
      }
    });
    // A folder or files dropped from Explorer.
    surface.el.addEventListener('dragover', (event) => { if (event.dataTransfer && event.dataTransfer.types.includes('Files')) event.preventDefault(); });
    surface.el.addEventListener('drop', async (event) => {
      const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
      if (!files.length || !window.api.getPathForFile) return;
      event.preventDefault();
      const paths = files.map((f) => window.api.getPathForFile(f)).filter(Boolean);
      if (!paths.length) return;
      const asFolder = await window.api.browseList(paths[0], listOpts());
      if (asFolder && !asFolder.error) {
        if (folderMode && paths.length === 1) finish({ paths: [asFolder.dir] });
        else load(asFolder.dir);
        return;
      }
      if (!folderMode && !save) {
        const wanted = (request.extensions || []).map((e) => e.toLowerCase());
        const ok = paths.filter((p) => !wanted.length || wanted.includes(p.split('.').pop().toLowerCase()));
        if (ok.length) finish({ paths: multiple ? ok : [ok[0]] });
      }
    });

    // ---------- Start ----------
    surface.open({ initialFocus: false });
    const startDir = request.defaultPath || (settings.start === 'last' ? request.lastFolder : null) || null;
    window.api.browsePlaces().then((places) => {
      if (settled) return;
      state.places = places || [];
      paintPlaces();
      if (!state.dir) paintList();
    }).catch(() => {});
    load(startDir, { push: false });
  });
}

/**
 * Answers main's picker requests (main/ui/pickers.js) and wires the setup row
 * that forgets recent folders. Called once at boot by app.js.
 */
export function installFilePicker() {
  if (!window.api || typeof window.api.onPickerOpen !== 'function') return;
  window.api.onPickerOpen((request) => {
    if (!request || request.id == null) return;
    window.api.pickerAck(request.id);
    openFilePicker(request).then((answer) => window.api.pickerResult(request.id, answer))
      .catch((e) => {
        console.warn('[file-picker] failed; using the Windows dialog', e);
        window.api.pickerResult(request.id, { native: true });
      });
  });
  const clear = document.getElementById('file-picker-clear-recent-btn');
  if (clear) {
    clear.addEventListener('click', async () => {
      await window.api.browseClearRecent();
      clear.textContent = 'CLEARED';
      setTimeout(() => { clear.textContent = 'CLEAR'; }, 2000);
    });
  }
}
