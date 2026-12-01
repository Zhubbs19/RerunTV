// Every open and save dialog the app shows goes through here (docs/design/15
// §5.1), so one setting decides what a person sees: the RerunTV picker
// (renderer/js/picker/file-picker.js), built for a remote and also usable at a
// desk, or the Windows dialog. tests/pickers.test.js fails if anything else
// calls dialog.showOpenDialog or dialog.showSaveDialog.
//
// The two functions take and return what Electron's own do, so callers swap
// `dialog.showOpenDialog(win, options)` for `showOpenDialog(options)` and
// change nothing else:
//   open  → { canceled, filePaths }
//   save  → { canceled, filePath }
//
// `controls.filePicker`:
//   auto     the RerunTV picker while a remote is in use (TV mode, or a remote
//            has been driving setup), the Windows dialog otherwise
//   rerun    always the RerunTV picker
//   windows  always the Windows dialog (the setting turned off)
const { dialog, ipcMain } = require('electron');
const path = require('path');
const { getActiveWindow, isAppWindowContents } = require('../config/window-ref');

// How long the window has to say it opened the picker before the Windows
// dialog is used instead (a reloading or hung renderer must never strand a pick).
const ACK_TIMEOUT_MS = 4000;

/**
 * Which picker a request gets.
 * @param {string} preference `controls.filePicker`: `auto`, `rerun` or `windows`.
 * @param {boolean} remote Whether a remote is in use on the window.
 * @returns {string} `rerun` or `windows`.
 */
function choosePicker(preference, remote) {
  if (preference === 'rerun') return 'rerun';
  if (preference === 'windows') return 'windows';
  return remote ? 'rerun' : 'windows';
}

/**
 * An Electron open/save options object as the RerunTV picker's request.
 * @param {string} mode `open` or `save`.
 * @param {object} options Electron dialog options (`title`, `defaultPath`, `properties`, `filters`).
 * @returns {object} `{ mode, folder, multiple, extensions, title, defaultPath, defaultName }`.
 */
function toRequest(mode, options = {}) {
  const props = new Set(options.properties || []);
  const extensions = [];
  for (const filter of options.filters || []) for (const ext of filter.extensions || []) extensions.push(String(ext).toLowerCase());
  const defaultPath = options.defaultPath ? String(options.defaultPath) : '';
  return {
    mode,
    folder: mode === 'open' && props.has('openDirectory'),
    multiple: mode === 'open' && props.has('multiSelections'),
    extensions,
    title: options.title || '',
    // A save's defaultPath may be a bare file name or a full path.
    defaultPath: mode === 'save' && defaultPath && !path.isAbsolute(defaultPath) ? '' : defaultPath,
    defaultName: mode === 'save' && defaultPath ? path.basename(defaultPath) : '',
  };
}

/**
 * The picker switch, with its renderer round trip.
 * @param {object} deps Dependencies.
 * @param {() => object} deps.getConfig Returns the current config.
 * @param {() => ?object} [deps.getBrowse] Returns the browse service, to remember picks.
 * @param {object} [deps.native] Stand-ins for Electron's dialog functions (tests).
 * @returns {object} `{ showOpenDialog, showSaveDialog, setRemoteContext, handleResult, handleAck }`.
 */
function createPickers({ getConfig, getBrowse = () => null, native = null }) {
  // Dialogs and the picker go to the window the person is using (docs/design/16):
  // the desk setup window when it has focus, else the TV window.
  const nativeOpen = native ? native.open : (opts) => dialog.showOpenDialog(getActiveWindow(), opts);
  const nativeSave = native ? native.save : (opts) => dialog.showSaveDialog(getActiveWindow(), opts);
  // Whether a remote is in use, per window (the TV can be remote-driven while
  // the desk window is at a mouse); `fallbackRemote` for a window that hasn't said.
  let fallbackRemote = false;
  const remoteByWindow = new Map();
  const remoteNow = () => {
    const win = getActiveWindow();
    const id = win && !win.isDestroyed() ? win.webContents.id : null;
    return id != null && remoteByWindow.has(id) ? remoteByWindow.get(id) : fallbackRemote;
  };
  let nextId = 1;
  const pending = new Map();

  /**
   * Remembers a finished pick for the recent list and "opens at the last folder".
   * @param {object} request The picker request.
   * @param {object} result The Electron-shaped result.
   */
  function rememberPick(request, result) {
    const browse = getBrowse();
    if (!browse || !result || result.canceled) return;
    const first = result.filePath || (result.filePaths && result.filePaths[0]);
    const kind = request.folder ? 'folder' : (request.extensions[0] || 'file');
    if (first) browse.remember(first, { folder: request.folder, kind });
  }

  /**
   * Runs the Windows dialog for a request.
   * @param {string} mode `open` or `save`.
   * @param {object} options Electron dialog options.
   * @returns {Promise<object>} The Electron result.
   */
  function runNative(mode, options) {
    return mode === 'save' ? nativeSave(options) : nativeOpen(options);
  }

  /**
   * Asks the window to show the RerunTV picker and waits for the answer; the Windows dialog if it doesn't answer.
   * @param {string} mode `open` or `save`.
   * @param {object} options Electron dialog options.
   * @returns {Promise<object>} The Electron-shaped result.
   */
  function viaWindow(mode, options) {
    const win = getActiveWindow();
    if (!win || win.isDestroyed()) return runNative(mode, options);
    const request = toRequest(mode, options);
    const browse = getBrowse();
    const id = nextId++;
    return new Promise((resolve) => {
      const entry = { request, mode, options, resolve, acked: false, timer: null };
      entry.timer = setTimeout(() => {
        if (entry.acked || !pending.has(id)) return;
        pending.delete(id);
        resolve(runNative(mode, options));
      }, ACK_TIMEOUT_MS);
      pending.set(id, entry);
      try {
        win.webContents.send('picker:open', { id, ...request, lastFolder: browse ? browse.lastFolder(request.folder ? 'folder' : (request.extensions[0] || 'file')) : null });
      } catch (e) {
        clearTimeout(entry.timer);
        pending.delete(id);
        resolve(runNative(mode, options));
      }
    });
  }

  /**
   * Shows an open dialog: the RerunTV picker or the Windows one, by the setting.
   * @param {object} [options={}] Electron `showOpenDialog` options.
   * @returns {Promise<{canceled: boolean, filePaths: string[]}>} What Electron's would return.
   */
  async function showOpenDialog(options = {}) {
    const pref = ((getConfig() || {}).controls || {}).filePicker || 'auto';
    const result = choosePicker(pref, remoteNow()) === 'rerun' ? await viaWindow('open', options) : await runNative('open', options);
    rememberPick(toRequest('open', options), result);
    return result;
  }

  /**
   * Shows a save dialog: the RerunTV picker or the Windows one, by the setting.
   * @param {object} [options={}] Electron `showSaveDialog` options.
   * @returns {Promise<{canceled: boolean, filePath?: string}>} What Electron's would return.
   */
  async function showSaveDialog(options = {}) {
    const pref = ((getConfig() || {}).controls || {}).filePicker || 'auto';
    const result = choosePicker(pref, remoteNow()) === 'rerun' ? await viaWindow('save', options) : await runNative('save', options);
    rememberPick(toRequest('save', options), result);
    return result;
  }

  /**
   * The window saying it showed the picker for a request.
   * @param {number} id The request id.
   */
  function handleAck(id) {
    const entry = pending.get(id);
    if (entry) { entry.acked = true; clearTimeout(entry.timer); }
  }

  /**
   * The window's answer to a request.
   * @param {number} id The request id.
   * @param {object} answer `{ paths: string[] }` for a pick, `{ cancel: true }`, or `{ native: true }` for USE WINDOWS DIALOG.
   */
  function handleResult(id, answer) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    if (answer && answer.native) { entry.resolve(runNative(entry.mode, entry.options)); return; }
    const paths = answer && Array.isArray(answer.paths) ? answer.paths.filter((p) => typeof p === 'string' && p) : [];
    if (entry.mode === 'save') entry.resolve(paths.length ? { canceled: false, filePath: paths[0] } : { canceled: true, filePath: undefined });
    else entry.resolve(paths.length ? { canceled: false, filePaths: entry.request.multiple ? paths : [paths[0]] } : { canceled: true, filePaths: [] });
  }

  return {
    showOpenDialog,
    showSaveDialog,
    setRemoteContext: (value, windowId = null) => {
      if (windowId == null) fallbackRemote = !!value;
      else remoteByWindow.set(windowId, !!value);
    },
    handleAck,
    handleResult,
  };
}

// The app's one instance, set up by registerPickerIpc.
let instance = null;

/**
 * Registers the picker and browse IPC (host window only) and makes the app's picker instance.
 * @param {object} deps Dependencies.
 * @param {() => object} deps.getConfig Returns the current config.
 * @param {() => object} deps.getBrowse Returns the browse service (main/ui/browse.js), made on first use.
 */
function registerPickerIpc({ getConfig, getBrowse }) {
  instance = createPickers({ getConfig, getBrowse });
  const fromWindow = (event) => isAppWindowContents(event.sender);
  ipcMain.on('picker:context', (event, ctx) => { if (fromWindow(event)) instance.setRemoteContext(ctx && ctx.remote, event.sender.id); });
  ipcMain.on('picker:ack', (event, id) => { if (fromWindow(event)) instance.handleAck(id); });
  ipcMain.on('picker:result', (event, id, answer) => { if (fromWindow(event)) instance.handleResult(id, answer); });
  ipcMain.handle('browse:places', (event) => (fromWindow(event) ? getBrowse().places() : []));
  ipcMain.handle('browse:list', (event, dir, opts) => (fromWindow(event) ? getBrowse().list(dir, opts) : { error: 'Not available here.' }));
  ipcMain.handle('browse:mkdir', (event, dir, name) => (fromWindow(event) ? getBrowse().makeFolder(dir, name) : { error: 'Not available here.' }));
  ipcMain.handle('browse:clearRecent', (event) => { if (fromWindow(event)) getBrowse().clearRecent(); return true; });
}

/**
 * The app's open dialog (the RerunTV picker or Windows', by the setting).
 * @param {object} [options] Electron `showOpenDialog` options.
 * @returns {Promise<{canceled: boolean, filePaths: string[]}>} The result.
 */
function showOpenDialog(options) {
  if (!instance) return dialog.showOpenDialog(getActiveWindow(), options);
  return instance.showOpenDialog(options);
}

/**
 * The app's save dialog (the RerunTV picker or Windows', by the setting).
 * @param {object} [options] Electron `showSaveDialog` options.
 * @returns {Promise<{canceled: boolean, filePath?: string}>} The result.
 */
function showSaveDialog(options) {
  if (!instance) return dialog.showSaveDialog(getActiveWindow(), options);
  return instance.showSaveDialog(options);
}

module.exports = { choosePicker, toRequest, createPickers, registerPickerIpc, showOpenDialog, showSaveDialog, ACK_TIMEOUT_MS };
