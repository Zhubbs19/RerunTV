// Setup on the desk monitor (docs/design/16): a second window that opens the
// setup screen on the PC's own screen while the TV window keeps playing.
//
// It is the same renderer bundle loaded with ?role=desk, so it boots straight
// into setup and is just another client of the config host (host.js): its edits
// are command batches like any window's, and the TV window applies them live.
// It never plays anything: its audio is muted here, and its previews are handed
// to the TV window (deskSetup:preview).
//
// The settings live in config.deskSetup: enabled, screen ('auto' or a display
// id), openFrom, openAtLaunch, onClose. chooseDeskDisplay is pure, so it is tested.
const path = require('path');
const fs = require('fs');
const { setDeskWindow, getDeskWindow, getMainWindow } = require('../config/window-ref');

const STATE_FILE = 'desk-window-state.json';

/**
 * The desk setup settings with their defaults filled in.
 * @param {object} config The app config.
 * @returns {{enabled: boolean, screen: string, openFrom: string, openAtLaunch: boolean, onClose: string}} The settings.
 */
function deskSetupSettings(config) {
  const d = (config && config.deskSetup) || {};
  return {
    enabled: d.enabled === true,
    screen: d.screen == null || d.screen === '' ? 'auto' : String(d.screen),
    openFrom: ['keyboard', 'everything', 'button'].includes(d.openFrom) ? d.openFrom : 'keyboard',
    openAtLaunch: d.openAtLaunch === true,
    onClose: d.onClose === 'live' ? 'live' : 'stay',
  };
}

/**
 * Picks the screen for the desk window: the chosen one when it is connected and
 * isn't the TV's, else the first screen that isn't the TV's (the primary first).
 * @param {Array<{id: number, primary?: boolean}>} displays The connected screens.
 * @param {?number} tvDisplayId The screen the TV window is on.
 * @param {string} [preference='auto'] `auto` or a display id.
 * @returns {?object} The display, or null when the TV's is the only screen.
 */
function chooseDeskDisplay(displays, tvDisplayId, preference = 'auto') {
  const others = (displays || []).filter((d) => d.id !== tvDisplayId);
  if (!others.length) return null;
  if (preference !== 'auto') {
    const chosen = others.find((d) => String(d.id) === String(preference));
    if (chosen) return chosen;
  }
  return others.find((d) => d.primary) || others[0];
}

/**
 * Bounds for the desk window on a display: the saved ones when they still fit
 * on it, else 80% of its work area, centred.
 * @param {{workArea: {x: number, y: number, width: number, height: number}}} display The display.
 * @param {?{x: number, y: number, width: number, height: number}} saved Bounds saved last time.
 * @returns {{x: number, y: number, width: number, height: number}} The bounds.
 */
function deskBounds(display, saved) {
  const a = display.workArea;
  const fits = saved && saved.width >= 900 && saved.height >= 600
    && saved.x >= a.x && saved.y >= a.y && saved.x + saved.width <= a.x + a.width && saved.y + saved.height <= a.y + a.height;
  if (fits) return { x: saved.x, y: saved.y, width: saved.width, height: saved.height };
  const width = Math.max(900, Math.min(a.width, Math.round(a.width * 0.8)));
  const height = Math.max(600, Math.min(a.height, Math.round(a.height * 0.8)));
  return { x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2), width, height };
}

/**
 * Makes the desk setup service.
 * @param {object} deps Dependencies.
 * @param {() => object} deps.getConfig Returns the current config.
 * @param {object} deps.electron `{ BrowserWindow, screen, app }`.
 * @param {(file: string, text: string) => void} deps.writeFile Atomic write.
 * @returns {object} `{ open, close, status, preview, openAtLaunchIfWanted, notify }`.
 */
function createDeskSetup({ getConfig, electron, writeFile }) {
  const { BrowserWindow, screen, app } = electron;
  const statePath = () => path.join(app.getPath('userData'), STATE_FILE);
  const readState = () => {
    try { return JSON.parse(fs.readFileSync(statePath(), 'utf-8')); } catch (e) { return null; }
  };
  const tvDisplayId = () => {
    const tv = getMainWindow();
    if (!tv || tv.isDestroyed()) return null;
    try { return screen.getDisplayMatching(tv.getBounds()).id; } catch (e) { return null; }
  };

  /**
   * What the TV window and setup's rows need to know.
   * @returns {{open: boolean, enabled: boolean, available: boolean, screens: number}} The status.
   */
  function status() {
    const settings = deskSetupSettings(getConfig());
    const displays = screen.getAllDisplays();
    return {
      open: !!getDeskWindow(),
      enabled: settings.enabled,
      available: !!chooseDeskDisplay(displays, tvDisplayId(), settings.screen),
      screens: displays.length,
      openFrom: settings.openFrom,
    };
  }

  /** Tells every app window whether the desk window is open. */
  function notify() {
    const s = status();
    [getMainWindow(), getDeskWindow()].forEach((win) => {
      if (win && !win.isDestroyed()) win.webContents.send('deskSetup:changed', s);
    });
  }

  /**
   * Opens the desk window, or brings it forward when it is already open.
   * @returns {{ok: boolean, reason?: string}} Whether it opened.
   */
  function open() {
    const existing = getDeskWindow();
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return { ok: true };
    }
    const settings = deskSetupSettings(getConfig());
    if (!settings.enabled) return { ok: false, reason: 'off' };
    const display = chooseDeskDisplay(screen.getAllDisplays(), tvDisplayId(), settings.screen);
    if (!display) return { ok: false, reason: 'one-screen' };
    const saved = readState();
    const bounds = deskBounds(display, saved && saved.bounds);
    const win = new BrowserWindow({
      ...bounds,
      minWidth: 900,
      minHeight: 600,
      backgroundColor: '#060606',
      title: 'RerunTV Setup',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.setMenuBarVisibility(false);
    // Nothing plays here: a theme's tape hiss or a stray sound effect stays on the TV.
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('app://bundle/')) event.preventDefault();
    });
    if (saved && saved.maximized) win.maximize();
    const remember = () => {
      if (win.isDestroyed()) return;
      try {
        writeFile(statePath(), JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }, null, 2));
      } catch (e) { /* the next open just centres it */ }
    };
    win.on('close', remember);
    win.on('closed', () => {
      setDeskWindow(null);
      notify();
    });
    setDeskWindow(win);
    win.loadURL('app://bundle/renderer/index.html?role=desk');
    notify();
    return { ok: true };
  }

  /** Closes the desk window if it is open. */
  function close() {
    const win = getDeskWindow();
    if (win) win.close();
  }

  /**
   * Hands a preview from the desk window to the TV window, which plays it.
   * @param {object} request `{ channel, atMs, banner, interstitialId }`.
   * @returns {boolean} True when the TV window got it.
   */
  function preview(request) {
    const tv = getMainWindow();
    if (!tv || tv.isDestroyed() || !request || !Number.isFinite(Number(request.channel))) return false;
    tv.webContents.send('deskSetup:preview', {
      channel: Number(request.channel),
      atMs: Number.isFinite(Number(request.atMs)) ? Number(request.atMs) : null,
      banner: typeof request.banner === 'string' ? request.banner.slice(0, 200) : '',
      interstitialId: typeof request.interstitialId === 'string' ? request.interstitialId : null,
    });
    return true;
  }

  /** Opens the desk window at launch when "Keep it open at launch" is on. */
  function openAtLaunchIfWanted() {
    const settings = deskSetupSettings(getConfig());
    if (settings.enabled && settings.openAtLaunch) open();
  }

  return { open, close, status, preview, openAtLaunchIfWanted, notify };
}

/**
 * Registers the desk setup IPC. Every call must come from one of the app's own windows.
 * @param {Electron.IpcMain} ipcMain Electron's ipcMain.
 * @param {object} service From createDeskSetup.
 * @param {(contents: object) => boolean} isAppWindowContents Whether a sender is an app window.
 */
function registerDeskSetupIpc(ipcMain, service, isAppWindowContents) {
  const ok = (event) => isAppWindowContents(event.sender);
  ipcMain.handle('deskSetup:open', (event) => (ok(event) ? service.open() : { ok: false, reason: 'denied' }));
  ipcMain.handle('deskSetup:close', (event) => { if (ok(event)) service.close(); return true; });
  ipcMain.handle('deskSetup:status', (event) => (ok(event) ? service.status() : null));
  ipcMain.handle('deskSetup:preview', (event, request) => (ok(event) ? service.preview(request) : false));
}

module.exports = { deskSetupSettings, chooseDeskDisplay, deskBounds, createDeskSetup, registerDeskSetupIpc };
