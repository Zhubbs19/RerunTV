// Shared window references — the LAN servers and any plugin's own
// main-process module all need to reach the same BrowserWindow (webContents.send) that
// main.js owns and re-assigns on createWindow(), but none of them should
// hold their own separate variable that could go stale independently. A
// getter (rather than passing the window instance itself at require-time,
// before it exists) means every module always reads whatever main.js most
// recently set, including staying null in --headless mode.
//
// Two windows can be open (docs/design/16): the TV window (the main window,
// where the box plays) and at most one desk setup window. "The main window"
// keeps meaning the TV window everywhere; code that answers something a person
// just did (a dialog, a picker) asks for the active window instead.
let mainWindow = null;
let deskWindow = null;

/**
 * Records the current main window (or null).
 * @param {?Electron.BrowserWindow} win The window main.js just created, or null.
 */
function setMainWindow(win) { mainWindow = win; }
/**
 * The main window main.js most recently set.
 * @returns {?Electron.BrowserWindow} The current main window, or null (always null in headless mode).
 */
function getMainWindow() { return mainWindow; }

/**
 * Records the desk setup window (or null once it closes).
 * @param {?Electron.BrowserWindow} win The desk window, or null.
 */
function setDeskWindow(win) { deskWindow = win; }
/**
 * The desk setup window, if one is open.
 * @returns {?Electron.BrowserWindow} The desk window, or null.
 */
function getDeskWindow() { return deskWindow && !deskWindow.isDestroyed() ? deskWindow : null; }

/**
 * Every live app window: the TV window first, then the desk window.
 * @returns {Electron.BrowserWindow[]} The windows.
 */
function getAppWindows() {
  return [mainWindow, deskWindow].filter((win) => win && !win.isDestroyed());
}

/**
 * Whether a webContents belongs to one of the app's windows.
 * @param {?Electron.WebContents} contents The sender of an IPC message.
 * @returns {boolean} True for the TV or the desk window.
 */
function isAppWindowContents(contents) {
  return getAppWindows().some((win) => win.webContents === contents);
}

/**
 * The window a person is using now, for a dialog or picker that answers what
 * they just did: the focused app window, else the TV window.
 * @param {?function(): ?Electron.BrowserWindow} [focused] Returns the focused window (BrowserWindow.getFocusedWindow; a stand-in in tests).
 * @returns {?Electron.BrowserWindow} The window.
 */
function getActiveWindow(focused = null) {
  let win;
  try {
    win = focused ? focused() : require('electron').BrowserWindow.getFocusedWindow();
  } catch (e) { win = null; }
  if (win && getAppWindows().includes(win)) return win;
  return getDeskWindow() && getDeskWindow().isFocused && getDeskWindow().isFocused() ? getDeskWindow() : mainWindow;
}

/**
 * Sends an event to every app window: for what the setup screen listens to,
 * which can be open in the desk window as well as on the TV.
 * @param {string} channel The IPC channel.
 * @param {*} payload The payload.
 */
function sendToAppWindows(channel, payload) {
  getAppWindows().forEach((win) => {
    if (!win.webContents.isDestroyed()) win.webContents.send(channel, payload);
  });
}

/**
 * Whether an IPC message came from the desk setup window. TV-window controls
 * (fullscreen, UI scale, aspect lock, screen choice) ignore it, so setup's own
 * display code in the desk window never resizes the TV.
 * @param {?object} event The IPC event.
 * @returns {boolean} True for the desk window.
 */
function fromDeskWindow(event) {
  const desk = getDeskWindow();
  return !!desk && !!event && event.sender === desk.webContents;
}

module.exports = {
  setMainWindow, getMainWindow, setDeskWindow, getDeskWindow, getAppWindows, isAppWindowContents, getActiveWindow,
  sendToAppWindows, fromDeskWindow,
};
