// Electron main-process entry point: single-instance lock, portable userData migration, the
// main window, the IPC handlers (grouped by section dividers below), LAN servers, plugin
// loading and the boot sequence.

const { app, BrowserWindow, ipcMain, dialog, shell, screen, powerSaveBlocker, Notification } = require('electron');

// `RerunTV.exe --mcp` is the MCP server (docs/design/21) for Claude Code and other MCP clients, run by
// them over stdio. It is not the app: no window, no single-instance lock, no updater, no config. It talks
// to the RerunTV that is already running, through its loopback bridge. The packaged build turns off
// Electron's run-as-Node fuse, so this switch is how the installed app runs the server.
if (process.argv.includes('--mcp')) {
  // Chromium's own runtime files go to a temp folder, never the app's userData.
  app.setPath('userData', require('path').join(require('os').tmpdir(), 'reruntv-mcp'));
  if (app.dock) app.dock.hide();
  require('./mcp/server').main({ exitOnEnd: true }).catch((e) => {
    process.stderr.write(`[reruntv-mcp] ${e.stack || e.message}\n`);
    process.exit(1);
  });
  return;
}

// Two running instances would each hold an independent in-memory config and
// independently debounce-save (saveConfigDebounced, state.js) to the same
// channels.json — whichever instance's timer fires last silently clobbers
// the other's edits, and both would also try to bind the same remote/
// plugin-owned HTTP ports. Refusing a second launch (and focusing the
// existing window instead) avoids both.
//
// --allow-multiple-instances skips the lock for development and the UI test
// harness, which run against a throwaway copy of userData and so can run
// beside a real, open RerunTV. Never used by the installed app's shortcuts.
// This is a TV: it keeps playing behind other windows, on a second screen, or while another app is
// in front. Chromium decides a covered window is hidden and then pauses its video (a bare <video>
// in plain Electron on this setup paused by itself for 14 s and never restarted), so tell it not
// to track occlusion or background a covered window. Must be set before the app is ready.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const gotSingleInstanceLock = process.argv.includes('--allow-multiple-instances') || app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  // Nothing expensive has run yet (no window, no config load, no server
  // ports bound) — exit immediately rather than letting the rest of this
  // script's top-level setup run pointlessly before app.quit() takes effect.
  app.quit();
  process.exit(0);
}
const path = require('path');
const fs = require('fs');

// Portable install: see main-config.js's own header comment for the full
// rationale. The one-time migration logic itself lives there
// (migrateUserDataIfNeeded), but it has to be CALLED from right here, first —
// before any other require() below has a chance to capture
// app.getPath('userData') at module-load time. Requiring main-config.js is
// itself safe to do this early: none of its own top-level code touches
// app.getPath('userData') (see its own header comment).
require('./config/config').migrateUserDataIfNeeded();
const { installMainLogCapture, registerDiagnosticsIpc } = require('./diagnostics/diagnostics');
installMainLogCapture();

// "Server mode" — a --headless launch never creates or shows the full
// RerunTV BrowserWindow on this machine. --server opens the loopback-only
// server/pairing webpage after boot; --headless only prints its URL. Every
// LAN-facing server (viewer,
// remote, discovery, a plugin's own bridge/stream server) still starts exactly as normal
// — see app.whenReady() below. Every existing mainWindow reference (via
// main-window-ref.js's getMainWindow()) is already either null-guarded or
// only ever reachable from IPC calls a host renderer would make — which
// never exists in this mode — so mainWindow simply staying unset forever is
// safe with no further changes needed elsewhere. See package.json's
// "server" script / run-server.bat for how this is meant to be launched.
const SERVER_CONTROL = process.argv.includes('--server');
// Usage mode launch flags (docs/design/01 §4, §9): `--mode=tv` starts the
// renderer in TV mode unless this device already chose a mode in its own
// settings; `--kiosk` is a mini-PC under a TV — fullscreen, no OS chrome.
const LAUNCH_MODE = (process.argv.find((arg) => /^--mode=(tv|desktop)$/.test(arg)) || '').slice('--mode='.length) || null;
const KIOSK = process.argv.includes('--kiosk');
const HEADLESS = process.argv.includes('--headless') || SERVER_CONTROL;
// Server-control mode is windowless after boot, but it deliberately uses the
// updater's small BrowserWindow before opening the local control site. Keep
// window-all-closed from treating that updater window as the whole app while
// the remaining server/plugin boot is still in progress.
const STARTUP_UPDATE_UI = !HEADLESS || SERVER_CONTROL;
let interactiveBootInProgress = STARTUP_UPDATE_UI;

// Split out of this file into focused main-*.js modules — config/backups,
// window-state, LAN address discovery, the app:// protocol handler,
// media/transcode helpers, the mainWindow reference, and each LAN-facing
// server (remote/viewer/discovery/party) — plus any plugin's own
// main-process work (a child process, an HTTP bridge, etc.), which lives
// entirely in that plugin's own main.js, not here. What's left in main.js
// itself is app lifecycle, window creation, and the ipcMain registrations
// that tie all of the above to the renderer.
const { registerAppSchemePrivileges, registerAppProtocol, setMediaDispatchServices, setAllowedMediaSrcPorts, mimeFor } = require('./media/protocol');
const { FFMPEG_STATIC_PATH, getFfmpegPath, setFfmpegPath } = require('./media/media');
const { createLoudnessService, registerLoudnessIpc } = require('./media/loudness');
const { createCropDetectService, registerCropDetectIpc } = require('./media/cropdetect');
const { loadConfig, loadSettingsRegistry, registerBackupsIpc, registerConfigIpc, applyHeadlessSettingsPatch, onViewerRelevantConfigChange, onConfigApplied, configHost } = require('./config/config');
const { createLibraryService, registerLibraryIpc } = require('./library/service');
const { createSplicerService, registerSplicerIpc } = require('./splicer/service');
const { createPersonalService, registerPersonalIpc } = require('./personal/service');
const { loadWindowState, saveWindowState } = require('./config/window-state');
const { planLaunch, trackScreenPlacement } = require('./ui/screen-placement');
const { getViewerUrls, getLanAddresses, VIEWER_PORT, registerLanIpc } = require('./lan/lan');
const { trackConnection, registerConnectionsIpc } = require('./lan/connections');
const { fetchJsonCached } = require('./updater/api-cache');
const { readJsonBody, serveStaticFile } = require('./util/http');
const { closeAll: closeDatabases } = require('./util/db');
const { setMainWindow, getMainWindow, sendToAppWindows, fromDeskWindow, isAppWindowContents } = require('./config/window-ref');
const { createDeskSetup, registerDeskSetupIpc } = require('./ui/desk-setup');
const { atomicWriteFileSync: writeFileAtomic } = require('./util/atomic-write');
const { startViewerServer } = require('./lan/viewer-server');
const { registerMcpHost, connectCommand } = require('./mcp/bridge');
const { sanitizeAppliedUpdate } = require('./lan/viewer-projection');
const { startMediaBridge } = require('./media/bridge');
const { startDiscoveryServer } = require('./lan/discovery-server');
const { isLanServiceEnabled, createLanAccess } = require('./lan/security');
const { registerDialogIpc } = require('./ui/dialogs');
const { registerPickerIpc, showOpenDialog, showSaveDialog } = require('./ui/pickers');
const { createBrowseService } = require('./ui/browse');
const { registerFfmpegInstallIpc } = require('./media/ffmpeg-install');
const { applyWindowUiScale, normalizeUiScaleMultiplier, normalizeUiScalePreference } = require('./ui/scale');
const { RETIRED_THEME_IDS } = require('./config/renamed-plugins');
const { registerStartupServerIpc } = require('./lan/startup-server');
const { registerHistoryIpc, viewingHistory } = require('./diagnostics/history');
const { createShutdownController, registerShutdownIpc } = require('./system/shutdown');

// A device that's already entered a LAN service's pairing code once stays
// paired across restarts (createLanAccess's opts.sessionsFile/
// sessionTtlMs) — 90 days, not the module's short un-persisted default,
// since the whole point of persisting is not asking again for as long as
// the device still has the box on its LAN. Shared by every core-owned LAN
// service (currently just the viewer); plugin-owned ones (universal-remote,
// companion-app, party-channel) keep their own copy of this constant since
// they can't import a core main-*.js file by path once packaged (see
// plugins/companion-app/main.js's isPathContained comment for why).
const LAN_SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const { getPluginsDir, discoverPlugins, loadMainPlugins, seedBundledPlugins, registerFallbackHandlers, registerPluginsIpc } = require('./plugins/plugins');
const { wireAppQuitPropagation } = require('./plugins/isolation');
const { setApprovedMediaSourceProviders, registerMediaDispatchIpc } = require('./media/dispatch');
const { initAutoUpdater, registerThemeIpc, getLatestThemeList } = require('./updater/updater');
// Handed to the party-channel/universal-remote plugins via ctx — both need
// these npm packages (multipart upload parsing, QR code generation) but
// can't require() them directly themselves (they run from userData/plugins/,
// outside this app's own node_modules resolution path — same reason
// ffmpeg-static's path has to be resolved here and handed over too).
const busboy = require('busboy');
const QRCode = require('qrcode');
const { startCecHelper } = require('./ui/cec');

// The renderer is served over a custom app:// scheme rather than file://
// because Chromium refuses to load ES modules from a file:// origin. That
// choice cascades: a non-file:// page also can't load file:// media, so
// video is streamed through the same handler (see main-protocol.js's
// serveFile — the schedule math seeks constantly, so partial requests are
// not optional here). Must run before app is ready, same as in the original
// single-file version.
registerAppSchemePrivileges();

/**
 * overrides.hideTitleBar lets window:setTitleBarHidden (below) pass the
 * just-requested value straight through when it recreates the window —
 * frame is a BrowserWindow constructor-only option, so toggling it live has
 * no other way in than tearing down and rebuilding. Every other caller
 * (initial boot, macOS 'activate' with no windows open) omits it and falls
 * back to whatever's already saved in config, same as before this existed.
 * Creates (or recreates) the main window on its remembered screen and wires its lifecycle events.
 * @param {object} [overrides={}] Options for this one creation.
 * @param {boolean} [overrides.hideTitleBar] Frameless or not, overriding the saved setting.
 */
function createWindow(overrides = {}) {
  // Which screen, where on it, and whether maximized/fullscreen — per screen,
  // so a TV that was off at launch or went to sleep gets the window back once
  // it reappears (screen-placement.js). A fresh box fills the screen the
  // cursor is on: a flat 1280x800 default read as a cramped layout on a 4K
  // monitor, since every cqw/cqh-scaled panel sizes itself off the window.
  const savedState = loadWindowState();
  const placement = planLaunch({
    displays: screen.getAllDisplays(),
    state: savedState,
    cursorDisplay: screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),
  });
  const bounds = placement.bounds;
  const bootConfig = loadConfig();
  const hideTitleBar = overrides.hideTitleBar !== undefined
    ? overrides.hideTitleBar
    : !!((bootConfig.display || {}).hideTitleBar);
  let uiScalePreference = normalizeUiScalePreference((bootConfig.display || {}).uiScale);
  // Extra zoom while setup is open in TV mode (the renderer sends it; 1 otherwise).
  let uiScaleMultiplier = 1;

  const mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#060606',
    frame: !hideTitleBar,
    kiosk: KIOSK,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // This app's whole point is to keep "broadcasting" while the user
      // works in another window — Chromium's default background throttling
      // (timers clamped, rendering/video-decode deprioritized once the
      // window loses focus or is occluded) reads to playback.js's
      // decode-frame watchdog as a stalled/unplayable file and was
      // triggering unnecessary real ffmpeg transcodes purely from being
      // backgrounded (found live: reported as "happens often when I leave
      // the app and work in another window").
      backgroundThrottling: false,
    },
  });
  setMainWindow(mainWindow);
  mainWindow.setMenuBarVisibility(false);
  // The renderer is an app:// document with a privileged preload bridge;
  // never let in-page content replace it with an arbitrary origin or spawn
  // a child renderer that inherits desktop-app expectations.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://bundle/')) event.preventDefault();
  });
  if (placement.isMaximized) mainWindow.maximize();
  // SYSTEM › Start full screen: Always overrides how the window was left.
  const launchFullScreen = ((bootConfig.controls || {}).launchFullScreen) === 'always';
  if ((placement.isFullScreen || launchFullScreen) && !KIOSK) mainWindow.setFullScreen(true);
  // The launch flag rides on the page URL, the same ?mode= a browser client
  // uses, so usage-mode.js has one place to read it from.
  mainWindow.loadURL(`app://bundle/renderer/index.html${LAUNCH_MODE ? `?mode=${LAUNCH_MODE}` : ''}`);
  mainWindow.webContents.on('did-finish-load', () => {
    applyWindowUiScale(mainWindow, uiScalePreference, uiScaleMultiplier);
    // Fullscreen restored above happened before the page could hear about it.
    sendFullscreenState();
    // Setup › "Keep it open at launch" (docs/design/16): once per run, after the TV is up.
    if (!deskSetupLaunchChecked) {
      deskSetupLaunchChecked = true;
      setTimeout(() => deskSetup.openAtLaunchIfWanted(), 1500);
    }
  });
  // The desk setup window goes with the TV window, so closing the TV quits the
  // app as it always did (a title-bar recreate keeps it).
  mainWindow.on('closed', () => { if (!intentionalWindowRecreate) deskSetup.close(); });

  // Also owns window-state persistence (resize/move/fullscreen/close).
  mainWindow.__screenPlacement = trackScreenPlacement(mainWindow, {
    screen,
    state: savedState,
    saveState: saveWindowState,
    plan: placement,
    kiosk: KIOSK,
    onScreenChange: (ref) => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send('window:screenChanged', ref);
    },
    onScreenPower: (state, ref) => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send('window:screenPower', { state, screen: ref });
    },
  });

  // Auto follows the window's size, and every size follows the scale factor of
  // the display it is on (main/ui/scale.js), so a resize or a move to another
  // screen re-applies it.
  let uiScaleTimer = null;
  const reapplyUiScale = () => {
    clearTimeout(uiScaleTimer);
    uiScaleTimer = setTimeout(() => applyWindowUiScale(mainWindow, uiScalePreference, uiScaleMultiplier), 100);
  };
  mainWindow.on('resize', reapplyUiScale);
  mainWindow.on('move', reapplyUiScale);

  // Covers every way fullscreen can be entered/left — the F-key toggle
  // below (window:toggleFullscreen), OS-level window controls (macOS green
  // traffic light, double-clicking the title bar), and OS fullscreen
  // shortcuts (F11) — not just the app's own toggle, so the renderer's
  // hint-bar-hiding stays correct regardless of trigger.
  const sendFullscreenState = () => {
    if (mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('window:fullscreenChanged', mainWindow.isFullScreen());
  };
  mainWindow.on('enter-full-screen', sendFullscreenState);
  mainWindow.on('leave-full-screen', sendFullscreenState);

  // The renderer can change this live from DISPLAY > INTERFACE without a
  // restart. Kept on the BrowserWindow so automatic mode can also reapply
  // after later resize/fullscreen changes without rereading a debounced
  // config file that may not have been flushed yet.
  // The multiplier is setup's TV-mode size while setup is open in TV mode; a
  // call without one keeps the current multiplier.
  mainWindow.__setUiScalePreference = (preference, multiplier) => {
    uiScalePreference = normalizeUiScalePreference(preference);
    if (multiplier !== undefined) uiScaleMultiplier = normalizeUiScaleMultiplier(multiplier);
    return applyWindowUiScale(mainWindow, uiScalePreference, uiScaleMultiplier);
  };
}

// Set for the duration of window:setTitleBarHidden's own close()->createWindow()
// swap below, so the momentary zero-window gap that recreate requires doesn't
// trip the window-all-closed handler's app.quit() the same way
// interactiveBootInProgress already guards the pre-launch updater window's
// own zero-window interval.
let intentionalWindowRecreate = false;

app.on('second-instance', (event, commandLine) => {
  if (HEADLESS) {
    const requestedServer = commandLine.includes('--server');
    const requestedHeadless = commandLine.includes('--headless');
    if (requestedServer) {
      shell.openExternal(`http://127.0.0.1:${VIEWER_PORT}/server`);
      return;
    }
    if (!requestedHeadless) {
      // A login-started server owns the single-instance lock. If the user
      // later opens RerunTV normally, restart cleanly into the full desktop
      // UI instead of making that launch appear to do nothing.
      const args = app.isPackaged ? [] : [path.join(__dirname, '..')];
      app.relaunch({ args });
      app.quit();
    }
    return;
  }
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

// Populated once at boot by loadMainPlugins() below — {pluginId: errorMessage}
// for any plugin whose main.js threw on require()/activate(). Read by the
// plugins:list IPC handler so a broken plugin shows up in the PLUGINS setup
// panel instead of just vanishing silently.
let pluginMainLoadErrors = {};
// Plugin ids loadMainPlugins() skipped because their current manifest
// capabilities aren't in config.plugins.approvedCapabilities yet — surfaced
// to plugins:list the same way pluginMainLoadErrors is, so the PLUGINS tab
// can show an APPROVE PERMISSIONS prompt instead of silently not-activating.
let pluginsNeedingApproval = [];
let pluginsNeedingIntegrityApproval = [];
// providerId -> pluginId, for every media-source provider actually
// activated this boot — see loadMainPlugins()'s doc comment
// (main-plugins.js) and setApprovedMediaSourceProviders
// (main-media-dispatch.js), which this same value also feeds. Read by
// plugins:listMediaSourceProviders below so the CHANNELS tab's CHOOSE
// SOURCE picker only ever offers a provider that's real and callable right
// now, not just declared in some plugin's manifest.json.
let activatedMediaSourceProviders = {};
// Module-scope so registerPluginsIpc/registerMediaDispatchIpc/
// registerDiagnosticsIpc (called below, outside whenReady) can reach it via
// a getter for their non-local dispatch branch (callMediaService,
// main-media-dispatch.js) — same object loadMainPlugins() populates inside
// whenReady below, just referenced from a wider scope than before this
// existed.
let pluginServicesRef = {};
// LAN viewer pairing URLs, one per adapter, filled in at boot once the viewer server is up.
let viewerAccessUrls = [];
// The control pairing code embedded in these (docs/design/06 §4) used to be
// visible only on the loopback /server page — surfaced here too so it shows
// on the host window/TV setup screen with the rest of the control surface.
let viewerControlAccessUrls = [];
// Always set once app.whenReady() starts main-media-bridge.js's host-only
// server (never null past that point, and set unconditionally — not tied to
// whether LAN viewer access is on). This is deliberately NOT the real LAN
// viewer server's own projection even when that service is enabled: that
// server's /media route sits behind main-lan-security.js's pairing/session
// gate, which the host window's own fetch() has no way to satisfy (a
// <video src> can't carry a session cookie/Bearer header the way a paired
// browser tab's request does) — found live, see main.js's whenReady for the
// full story. This bridge has no such gate, so the host window always uses
// it instead, regardless of LAN viewer state.
let viewerProjectionRef = null;
// main-media-bridge.js's own OS-assigned ephemeral port — the port
// path:toFileUrl (main-media-dispatch.js) targets for every mediaSource-
// plugin ref played in the host window. Never null past whenReady().
let mediaBridgePort = null;
// Plugin ids that were disabled when this process booted, for the restart-required check.
let pluginDisabledAtBoot = [];

// Every IPC handler whose logic already lives in a focused main-*.js module
// (see CLAUDE.md's directory map) is registered by that module's own
// registerXIpc() export rather than inline here — main.js just hands over
// accessor functions (not raw values) for the `let`s just above, since
// loadMainPlugins()/startViewerServer() below don't populate their real
// values until app.whenReady() runs, well after these calls. See each
// module's own registerXIpc for the handlers it now owns; what's left below
// is only the handful tightly coupled to createWindow()/mainWindow itself,
// which stays main.js's job per CLAUDE.md's directory map.
registerConnectionsIpc(ipcMain);
registerThemeIpc(ipcMain);
registerLanIpc(ipcMain, {
  getViewerAccessUrls: () => viewerAccessUrls,
  getViewerControlAccessUrls: () => viewerControlAccessUrls,
  getCompanionAccessUrls: () => pluginServicesRef.companionAccessUrls || [],
  getUserDataDir: () => app.getPath('userData'),
  QRCode,
});
registerDialogIpc(ipcMain);
// Every open/save dialog goes through ui/pickers.js: the RerunTV file picker or
// the Windows dialog, by SYSTEM › This device › File & folder picker
// (docs/design/15 §5). The browse service opens rerun.db, so it's made on first use.
let browseService = null;
registerPickerIpc({
  getConfig: () => loadConfig(),
  getBrowse: () => browseService || (browseService = createBrowseService({ userDataDir: app.getPath('userData'), getConfig: () => loadConfig() })),
});
registerFfmpegInstallIpc(ipcMain, { getMainWindow });
// Setup on the desk monitor (docs/design/16): a second window for setup on the
// PC's own screen while the TV window keeps playing.
const deskSetup = createDeskSetup({ getConfig: () => loadConfig(), electron: { BrowserWindow, screen, app }, writeFile: writeFileAtomic });
registerDeskSetupIpc(ipcMain, deskSetup, isAppWindowContents);
let deskSetupLaunchChecked = false;
// The volume leveler's per-file loudness (media/loudness.js). The ffmpeg-
// transcode plugin's path once it's active, else whatever core found itself.
registerLoudnessIpc(ipcMain, createLoudnessService({
  userDataDir: app.getPath('userData'),
  getFfmpegPath: () => getFfmpegPath() || FFMPEG_STATIC_PATH,
}));
// Baked-in black bars (media/cropdetect.js), same ffmpeg as the leveler.
registerCropDetectIpc(ipcMain, createCropDetectService({
  userDataDir: app.getPath('userData'),
  getFfmpegPath: () => getFfmpegPath() || FFMPEG_STATIC_PATH,
}));
registerStartupServerIpc(ipcMain);
registerPluginsIpc(ipcMain, {
  getPluginMainLoadErrors: () => pluginMainLoadErrors,
  getPluginsNeedingApproval: () => pluginsNeedingApproval,
  getActivatedMediaSourceProviders: () => activatedMediaSourceProviders,
  getPluginServicesRef: () => pluginServicesRef,
});
registerMediaDispatchIpc(ipcMain, {
  getPluginServicesRef: () => pluginServicesRef,
  getViewerProjectionRef: () => viewerProjectionRef,
  getMediaBridgePort: () => mediaBridgePort,
  getMainWindow,
});
registerBackupsIpc(ipcMain);
registerConfigIpc(ipcMain);

// ---------- Media library (docs/design/07) ----------
// Created on first use rather than at require time: userData is repointed by
// the portable-data migration at startup, and the library directory must be
// resolved after that, not captured before it.
let libraryService = null;
/**
 * The library service, created on first use (see above).
 * @returns {object} The library service from `createLibraryService`.
 */
function getLibraryService() {
  if (!libraryService) {
    const { VIDEO_EXTENSIONS } = require('./media/media');
    const { callMediaService, wrapMediaRef, MEDIA_LIST_TIMEOUT_MS } = require('./media/dispatch');
    const { utilityProcess } = require('electron');
    libraryService = createLibraryService({
      dir: path.join(app.getPath('userData'), 'library'),
      // Series matching (main/media/fingerprint.js) runs in its own utility process.
      fork: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options),
      dbDir: app.getPath('userData'),
      videoExtensions: VIDEO_EXTENSIONS,
      // A provider root is listed through its media-source plugin, the same
      // call folder sync uses. The listing carries no etags today, so provider
      // items keep their identity by their stable ref (identity.js).
      listProvider: async (root) => {
        const result = await callMediaService(pluginServicesRef, root.source, 'list', [root.ref], MEDIA_LIST_TIMEOUT_MS);
        if (!result || result.error) throw new Error((result && result.error) || `${root.source} did not answer.`);
        return (result.refs || []).map((ref) => ({ ref: wrapMediaRef(root.source, ref), etag: null }));
      },
      // Container tags for readLocalMetadata, read with whichever ffmpeg the
      // leveler and crop detection use.
      getFfmpegPath: () => getFfmpegPath() || FFMPEG_STATIC_PATH,
    });
  }
  return libraryService;
}
registerLibraryIpc(ipcMain, { getService: getLibraryService });

// ---------- Video Splicer (setup › LIBRARY › SPLICER) ----------
// Created on first use, for the same userData reason as the library above.
// ffmpeg is the transcode plugin's once it's active, else core's own, like
// the volume leveler's.
let splicerService = null;
/**
 * The Video Splicer service, created on first use.
 * @returns {object} The splicer service from `createSplicerService`.
 */
function getSplicerService() {
  if (!splicerService) {
    const { utilityProcess } = require('electron');
    splicerService = createSplicerService({
      dataDir: path.join(app.getPath('userData'), 'video-splicer'),
      getFfmpegPath: () => getFfmpegPath() || FFMPEG_STATIC_PATH,
      fork: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options),
      dialogs: {
        open: async (options) => {
          const result = await showOpenDialog(options);
          return result.canceled ? null : result.filePaths;
        },
        save: async (options) => {
          const result = await showSaveDialog(options);
          return result.canceled ? null : result.filePath;
        },
      },
      showItemInFolder: (target) => shell.showItemInFolder(target),
      emit: (event) => {
        // The Splicer is a setup page, so it can be open in the desk window too.
        sendToAppWindows('splicer:job', event);
      },
    });
  }
  return splicerService;
}
registerSplicerIpc(ipcMain, { getService: getSplicerService });
app.on('before-quit', () => { if (splicerService) splicerService.dispose(); });

// ---------- Household profiles and personal state (docs/design/09) ----------
let personalService = null;
/**
 * Sends a personal-state event to the host window and to paired LAN viewers.
 * @param {string} channel The event channel name.
 * @param {*} data The event payload.
 */
function publishPersonalEvent(channel, data) {
  sendToAppWindows(channel, data);
  const bridge = pluginServicesRef && pluginServicesRef.viewerRemoteBridge;
  if (bridge) bridge.publish(channel, data);
}
/**
 * The household profiles service, created on first use.
 * @returns {object} The personal service from `createPersonalService`.
 */
function getPersonalService() {
  if (!personalService) personalService = createPersonalService({
    dir: path.join(app.getPath('userData'), 'profiles'),
    getConfig: loadConfig,
    // Seeds the first household profile from the box-wide viewing log.
    getLegacyHistory: () => viewingHistory().all(),
    publish: publishPersonalEvent,
  });
  return personalService;
}
registerPersonalIpc(ipcMain, { getService: getPersonalService });
registerHistoryIpc();
registerDiagnosticsIpc(ipcMain, {
  app,
  dialog,
  fs,
  getMainWindow,
  discoverPlugins,
  loadConfig,
  getPluginDisabledAtBoot: () => pluginDisabledAtBoot,
  getPluginMainLoadErrors: () => pluginMainLoadErrors,
  getPluginsNeedingApproval: () => pluginsNeedingApproval,
  getPluginsNeedingIntegrityApproval: () => pluginsNeedingIntegrityApproval,
  getActivatedMediaSourceProviders: () => activatedMediaSourceProviders,
  getPluginServicesRef: () => pluginServicesRef,
});

/**
 * Runs the boot sequence once the app is ready: shared plugin services, the startup update check, the media bridge, the LAN viewer server, main-process plugins, discovery, then the first window (or headless mode).
 * @returns {Promise<void>}
 */
async function bootApp() {
  // `services` is a single shared object, mutated in place by whichever
  // plugins publish a capability onto it (ffmpeg-transcode -> ffmpegPath,
  // party-channel -> partyReactionEmoji/viewerLiveLinkUrls) — see
  // loadMainPlugins()'s doc comment in main-plugins.js. Declared before
  // startViewerServer() below (which reads it on every request, well after
  // boot has had time to populate it) so that server can be handed the same
  // reference rather than a snapshot.
  const pluginServices = {};
  // Sidecar subtitle lookup for isolated plugins: their fs reads can't reach a
  // media file's own folder, so core answers "which of these exist" for the
  // fixed subtitle names next to a given file (and nothing else).
  pluginServices['core.findSidecars'] = async (filePath, exts) => {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return [];
    const allowed = new Set(['.vtt', '.srt', '.ass', '.ssa']);
    const dir = path.dirname(filePath);
    const base = path.basename(filePath, path.extname(filePath));
    const found = [];
    for (const ext of (Array.isArray(exts) ? exts : ['.vtt', '.srt'])) {
      if (!allowed.has(ext)) continue; // eslint-disable-line no-continue
      const candidate = path.join(dir, base + ext);
      try { await fs.promises.access(candidate); found.push(candidate); } catch (e) { /* not there */ }
    }
    return found;
  };
  // The companion remote's SHUT DOWN PC button (plugins/companion-app/main.js)
  // starts and cancels the same countdown the host window uses, so neither
  // side can lose track of the other's. Published before any plugin loads.
  pluginServices.pcShutdown = pcShutdown;
  pluginServicesRef = pluginServices;
  setMediaDispatchServices(pluginServices);
  wireAppQuitPropagation();
  // The remote/party servers, and any plugin's own bridge/stream server,
  // used to start here too — now started by the universal-remote/
  // party-channel plugins' (and any other plugin's) own activate(), below.

  // Loaded before the window so a plugin's main.js (e.g. registering its own
  // ipcMain handlers) is ready before the renderer's first config:load/
  // plugins:list round-trip. Runs in headless/server mode too — an
  // integration plugin may have nothing to do with the on-screen UI at all.
  const bootConfig = loadConfig();
  if (STARTUP_UPDATE_UI) {
    // The updater's small pre-launch window is served through app:// too,
    // so the protocol must exist before the startup gate. A genuinely fresh
    // install skips the gate once; renderer onboarding explains and saves
    // the user's update policy before later launches enforce it.
    registerAppProtocol(path.join(__dirname, '..'), getPluginsDir());
    // seedBundledPlugins() is synchronous fs work with no dependency on the
    // update check (or vice versa) — running them via Promise.all overlaps
    // the updater's network round-trip with the seeding pass instead of
    // paying for both in sequence (the updater's own startup-check can take
    // up to 12s on the "startup-auto" strategy; see CLAUDE.md's test notes).
    const [installingUpdate] = await Promise.all([
      initAutoUpdater(getMainWindow, { skipStartupCheck: !!bootConfig._isFirstRun }),
      Promise.resolve().then(seedBundledPlugins),
    ]);
    if (installingUpdate) return;
  } else {
    seedBundledPlugins();
  }
  // The host window's own mediaSource-plugin playback ALWAYS goes through
  // this bridge, never through the real LAN viewer server below, even when
  // LAN viewer access is on. Found live: reusing the LAN viewer's own
  // /media route for the host window (the original shape of this fix)
  // looked right — same route, same serveMediaRef dispatch — but that
  // route sits behind main-lan-security.js's pairing/session-cookie gate,
  // and the host window's own fetch() never goes through the /_pair
  // handshake a real paired browser tab does. It came back the pairing
  // HTML page instead of media bytes, and the <video> element's request
  // failed outright — a latent bug since LAN hardening was added, since
  // nobody had exercised a plugin channel with LAN viewer also turned on.
  // This bridge has no such gate (loopback-only, ephemeral port, never
  // advertised) specifically so the host window's own use case needs none.
  const bridge = await startMediaBridge();
  viewerProjectionRef = bridge.projection;
  mediaBridgePort = bridge.port;
  // Starting with --headless/--server is itself an explicit request to host
  // RerunTV for a viewer. Do not make a windowless process silently expose
  // nothing just because WATCH ON OTHER DEVICES was last switched off in
  // the desktop UI. The service remains protected by the same pairing code,
  // persisted session, rate limits, and opaque media projection as normal
  // viewer mode; this changes availability, not its security boundary.
  const viewerEnabledForThisRun = HEADLESS || isLanServiceEnabled(bootConfig, 'viewer');
  if (viewerEnabledForThisRun) {
    // Independent of the bridge above — this server's own /media route (and
    // its own separate projection instance) is what an actual remote LAN
    // device uses, gated by pairing same as everything else it serves.
    const viewerRuntime = startViewerServer(pluginServices, {
      pluginsDir: getPluginsDir(),
      // docs/design/06 §5 "asset upload": a control client's own device may
      // have a logo/overlay image that only exists there, not anywhere the
      // folder browser can see. Size/type-limited (see asset-upload.js).
      assetsDir: path.join(app.getPath('userData'), 'assets'),
      access: createLanAccess('viewer', {
        // Two pairing codes, two session classes (docs/design/06 §4). A device
        // that enters the view code can only watch; the control code is the
        // only way to a session that may POST commands, and it is shown on the
        // host window and the loopback server page, never over the LAN.
        scopes: ['view', 'control'],
        readLimit: 1200, writeLimit: 30,
        sessionsFile: path.join(app.getPath('userData'), 'lan-sessions', 'viewer.json'),
        sessionTtlMs: LAN_SESSION_TTL_MS,
      }),
      // The LAN write path. Same single writer as the Electron renderer's
      // config:command; the route itself forces origin to 'client', so a LAN
      // batch can never arrive claiming to be a trusted host edit.
      // The route supplies origin and remote itself — see the POST /api/commands
      // handler. What separates a LAN editor from the Electron window is that
      // `remote` flag: both are origin-'client' writers with the same conflict
      // rules, but only the window may touch plugin permissions, network
      // services, updates or the PIN lock (docs/design/06 §4).
      applyCommands: (batch, meta) => configHost.applyCommands(batch, meta),
      getRevision: () => configHost.getRevision(),
      snapshot: () => configHost.snapshot(),
      // The library API for a control session. The route sets `remote`, which
      // keeps whole-library rewrites (migration, root moves) on the host.
      libraryCall: (method, payload, opts) => getLibraryService().call(method, payload, opts),
      personalCall: (method, payload, opts) => getPersonalService().call(method, payload, opts),
      listPlugins: () => discoverPlugins().map((plugin) => (
        plugin.error ? plugin : {
          ...plugin,
          loadError: pluginMainLoadErrors[plugin.id] || null,
          needsIntegrityApproval: plugin.integrityStatus === 'unverified' || plugin.integrityStatus === 'modified',
        }
      )),
      getControlState: () => ({
        viewerUrls: viewerAccessUrls,
        companionUrls: pluginServices.companionAccessUrls || [],
        mode: HEADLESS ? 'headless' : 'desktop',
      }),
      requestStop: HEADLESS ? () => app.quit() : null,
    });
    const viewerStarted = await viewerRuntime.ready;
    // Host-window visibility and revocation for paired LAN devices. Handlers
    // only; the preload/api-contract exposure belongs with the setup UI.
    ipcMain.handle('lan:listSessions', async () => viewerRuntime.access.listSessions());
    ipcMain.handle('lan:revokeSessions', async (event, scope) => viewerRuntime.access.revokeAll(
      scope === 'view' || scope === 'control' ? scope : undefined,
    ));
    if (viewerStarted) {
      viewerAccessUrls = getViewerUrls().map((entry) => ({ ...entry, url: viewerRuntime.access.pairingUrl(entry.url) }));
      // /control is what sets window.__controlClient (browser-api-shim.js
      // reads location.pathname, not an injected marker — see doc 06 §3) —
      // the path has to be in the URL before pairingUrl adds the code, not
      // just the bare origin getViewerUrls() returns for the view link.
      viewerControlAccessUrls = viewerRuntime.access.pairingCodes && viewerRuntime.access.pairingCodes.control
        ? getViewerUrls().map((entry) => ({ ...entry, url: viewerRuntime.access.pairingUrl(`${entry.url}/control`, 'control') }))
        : [];
      // Paired viewers refetch as soon as the host writes a change they'd
      // see, instead of waiting for their slow fallback poll. Only a notice
      // goes out — never config itself; each viewer fetches its own redacted
      // projection through the normal authenticated /api/config.
      onViewerRelevantConfigChange(() => pluginServices.viewerRemoteBridge?.publish('config:changed', null));
      // Paired CONTROL clients get the commands themselves, not just a notice,
      // so a LAN editor reconciles exactly the way the Electron window does
      // (docs/design/05 §2.2). /api/remote-events drops these for a `view`
      // session, since they carry real config values.
      onConfigApplied((update) => pluginServices.viewerRemoteBridge?.publish('config:applied', sanitizeAppliedUpdate(update)));
    }
  }
  // The MCP server's loopback bridge (docs/design/21): Claude Code and other MCP
  // clients on this computer, off by default. The setup row's IPC is always there.
  await registerMcpHost({
    ipcMain,
    bootConfig,
    userDataDir: app.getPath('userData'),
    sessionTtlMs: LAN_SESSION_TTL_MS,
    snapshot: () => configHost.snapshot(),
    getRevision: () => configHost.getRevision(),
    applyCommands: (batch, meta) => configHost.applyCommands(batch, meta),
    libraryCall: (method, payload, opts) => getLibraryService().call(method, payload, opts),
    // The TV window when there is one, else the paired viewers (headless).
    tune: (number) => {
      const win = getMainWindow();
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('remote:tune', { number });
        return true;
      }
      return !!pluginServices.viewerRemoteBridge?.publish('remote:tune', { number });
    },
    command: connectCommand({ appPath: app.getAppPath(), packaged: app.isPackaged, execPath: process.execPath }),
    appVersion: app.getVersion(),
  });
  const disabledPluginIds = (bootConfig.plugins && bootConfig.plugins.disabled) || [];
  pluginDisabledAtBoot = [...disabledPluginIds];
  const approvedCapabilities = (bootConfig.plugins && bootConfig.plugins.approvedCapabilities) || {};
  if (HEADLESS) {
    pluginServices.applyCompanionSettings = async (patch) => {
      await applyHeadlessSettingsPatch(patch);
      // Send only an invalidation, never an unredacted config/credential patch.
      pluginServices.viewerRemoteBridge?.publish('companion:configChanged', null);
      return true;
    };
  }
  const loadResult = await loadMainPlugins(disabledPluginIds, {
    fetchJsonCached, getMainWindow, getLanAddresses, readJsonBody,
    serveStatic: serveStaticFile,
    trackConnection, mimeFor, loadConfig, busboy, QRCode,
    getViewerUrls: () => viewerAccessUrls,
    // The settings registry's remote-editable entries (no config values), for
    // the companion app's GET /api/settings/registry.
    getSettingsCatalogue: async () => (await loadSettingsRegistry()).remoteSettingsCatalogue(),
    // The companion app's calendar edits (POST /api/calendar). Always a remote
    // client batch, whatever the caller passes: the conflict checks and the
    // host-only deny-lists (main/config/host.js) apply to every phone edit.
    applyConfigCommands: (batch, meta = {}) => configHost.applyCommands(batch, { ...meta, origin: 'client', remote: true }),
    getConfigRevision: () => configHost.getRevision(),
    getInstalledThemes: () => {
      const reported = getLatestThemeList();
      if (reported.length) return reported;
      // Bundled theme pack ids follow theme-<registered id>. Server mode
      // has no desktop renderer to report its theme registry over IPC.
      const disabled = new Set(loadConfig().plugins?.disabled || []);
      // Retired packs (docs/design/22 §5) still ship until they are removed, but are never offered.
      return discoverPlugins().filter((plugin) => !plugin.error
          && plugin.bundled && plugin.category === 'theme' && plugin.id.startsWith('theme-')
          && plugin.integrityStatus === 'bundled' && !disabled.has(plugin.id)
          && !RETIRED_THEME_IDS[plugin.id.slice(6)])
        .map((plugin) => ({ id: plugin.id.slice(6), label: plugin.name.toUpperCase() }));
    },
    ffmpegStaticPath: FFMPEG_STATIC_PATH, services: pluginServices,
  }, approvedCapabilities);
  pluginMainLoadErrors = loadResult.loadErrors;
  pluginsNeedingApproval = loadResult.needsApproval;
  pluginsNeedingIntegrityApproval = loadResult.needsIntegrityApproval;
  registerFallbackHandlers(disabledPluginIds.concat(pluginsNeedingApproval, pluginsNeedingIntegrityApproval, Object.keys(loadResult.loadErrors || {})), ipcMain, loadResult.allPlugins);
  setFfmpegPath(pluginServices.ffmpegPath || null);
  activatedMediaSourceProviders = loadResult.activatedMediaSourceProviders;
  setApprovedMediaSourceProviders(loadResult.activatedMediaSourceProviders);
  // Every port a plugin actually needs approved (capabilities.net) is now
  // known — turn that into index.html's dynamic media-src CSP allowance
  // (see setAllowedMediaSrcPorts's doc comment, main-protocol.js) instead of
  // requiring a hand-maintained port list in that static <meta> tag.
  // mediaBridgePort is VIEWER_PORT itself when the LAN viewer is enabled
  // (already covered) or main-media-bridge.js's own ephemeral port when it
  // isn't — either way path:toFileUrl may point a mediaSource-plugin
  // channel's <video src> at it, so it always needs to be CSP-allowed too.
  setAllowedMediaSrcPorts([VIEWER_PORT, mediaBridgePort, ...loadResult.activatedNetPorts]);
  const companionEnabled = Array.isArray(pluginServices.companionAccessUrls) && pluginServices.companionAccessUrls.length > 0;
  if (viewerAccessUrls.length || companionEnabled) {
    startDiscoveryServer({ viewerEnabled: !!viewerAccessUrls.length, companionEnabled });
  }

  if (HEADLESS) {
    // No window, no app:// protocol (only ever used to load the host's own
    // renderer — nothing to register it for here) — just the LAN servers
    // above, which is the whole point of this mode. window-all-closed
    // never fires with zero windows ever created, so the process simply
    // keeps running until it's stopped externally (Ctrl+C in the console
    // this was launched from, or the process being killed).
    console.log('RerunTV is running in HEADLESS VIEWER mode — no window on this machine.');
    console.log('The viewer is available to paired devices:');
    viewerAccessUrls.forEach((u) => console.log(`  Watch at ${u.url}  (${u.name})`));
    (pluginServices.companionAccessUrls || []).forEach((u) => console.log(`  Companion/remote at ${u.url}  (${u.name})`));
    const controlUrl = `http://127.0.0.1:${VIEWER_PORT}/server`;
    console.log(`Local control panel: ${controlUrl}`);
    if (SERVER_CONTROL && viewerAccessUrls.length) {
      console.log('Opening the local control panel in your browser.');
      shell.openExternal(controlUrl);
    } else if (SERVER_CONTROL) {
      console.log('The control panel could not open because the viewer server did not start.');
    } else {
      console.log('Press Ctrl+C to stop.');
    }
    interactiveBootInProgress = false;
    return;
  }

  createWindow();
  interactiveBootInProgress = false;
  // HDMI-CEC for a mini-PC under a TV (docs/design/01 Phase E): opt-in with
  // --cec, needs libcec's cec-client installed. Presses go to whichever window
  // is current, as remote keys (main-cec.js).
  if (app.commandLine.hasSwitch('cec')) {
    startCecHelper({
      onKey: (press) => { const win = getMainWindow(); if (win && !win.isDestroyed()) win.webContents.send('cec:key', press); },
      onError: (e) => console.warn('[cec] cec-client unavailable:', e.message),
    });
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

// A throw anywhere in the boot chain (config, updater, bridge, plugins) used to
// become an unhandled rejection: no window, no message, and the process kept
// running because interactiveBootInProgress suppressed the quit.
app.whenReady().then(() => bootApp()).catch((err) => {
  console.error('[boot] startup failed:', err && err.stack || err);
  interactiveBootInProgress = false;
  try {
    dialog.showErrorBox('RerunTV could not start', String(err && err.message || err));
  } catch (e) { /* dialog unavailable (headless) — the log line above is the record */ }
  if (BrowserWindow.getAllWindows().length === 0) app.quit();
});

// Log (not swallow) anything that escapes every other handler, so it reaches
// the support-bundle log capture instead of vanishing.
process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException:', err && err.stack || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason && reason.stack || reason);
});

// A clean close folds rerun.db's WAL back into the main file (main/util/db.js).
app.on('will-quit', () => closeDatabases());

app.on('window-all-closed', () => {
  // The pre-launch updater window can close after an up-to-date/error
  // result while plugin boot is still finishing and before createWindow().
  // That transient zero-window interval is not a user quit.
  if (interactiveBootInProgress || intentionalWindowRecreate) return;
  if (process.platform !== 'darwin') app.quit();
});

// ---------- App / window ----------
// theme:colors/themes:list -> main-updater.js's registerThemeIpc (called
// above), alongside setThemeColors/the theme-pack list it already owns for
// the frameless update-progress popup. network:getConnections ->
// main-connections.js. viewer:getUrl/companion:getUrl -> main-lan.js. The
// three window-lifecycle handlers below stay here: they're tightly coupled
// to createWindow()/intentionalWindowRecreate, both of which are main.js's
// own job per CLAUDE.md's directory map (window creation stays here).
ipcMain.handle('app:getVersion', async () => {
  return app.getVersion();
});

ipcMain.handle('window:toggleFullscreen', async (event) => {
  if (fromDeskWindow(event)) return false; // the desk setup window never resizes the TV
  const mainWindow = getMainWindow();
  if (!mainWindow) return false;
  mainWindow.setFullScreen(!mainWindow.isFullScreen());
  return mainWindow.isFullScreen();
});

// TV mode's exit prompt (tv-input.js): Back on bare live TV offers EXIT, so a
// kiosk box driven only by a remote can still be closed on purpose.
ipcMain.handle('window:quit', async () => {
  app.quit();
  return true;
});

// ---------- PC shutdown (SYSTEM › POWER) ----------
// main/system/shutdown.js owns the countdown and the OS command; this is only
// the glue to config (the opt-in switch) and to the host window (a remote
// starting or cancelling the countdown has to show on the TV too).
const pcShutdown = createShutdownController({
  isAllowed: () => {
    try { const cfg = loadConfig(); return !!(cfg && cfg.pcPower && cfg.pcPower.enabled); } catch (e) { return false; }
  },
  onChange: (status) => {
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('system:pcShutdownChanged', status);
    }
  },
});
registerShutdownIpc(ipcMain, pcShutdown);

ipcMain.handle('window:setUiScale', async (event, preference, multiplier) => {
  if (fromDeskWindow(event)) return 1;
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed() || typeof mainWindow.__setUiScalePreference !== 'function') return 1;
  return mainWindow.__setUiScalePreference(preference, multiplier);
});

// PICTURE & SOUND's "Show on screen" (screen-placement.js). The choice lives
// in window-state.json, not channels.json: a display id only means something
// on this machine.
ipcMain.handle('window:listScreens', async () => {
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.__screenPlacement) return null;
  return mainWindow.__screenPlacement.listScreens();
});

ipcMain.handle('window:setPreferredScreen', async (event, ref) => {
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.__screenPlacement) return null;
  return mainWindow.__screenPlacement.setPreferred(ref && typeof ref === 'object' ? ref : null);
});

// DISPLAY tab's "hide title bar" option (config.display.hideTitleBar) — a
// borderless window that still behaves like a normal windowed app (movable,
// resizable, coexists with the taskbar/other windows), unlike the real OS
// fullscreen toggleFullscreen above. `frame` only takes effect at
// BrowserWindow construction, so there's no live way to strip/restore the
// title bar on the existing window — this closes it and opens a replacement
// with the new frame setting, reusing the same bounds-persistence the normal
// close path already writes (screen-placement.js) so the replacement
// opens at the same size/position instead of resetting to a default.
ipcMain.handle('window:setTitleBarHidden', async (event, hidden) => {
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return !!hidden;
  // The actual close+recreate is deferred to the next tick rather than
  // awaited here — this handler's reply goes back to the very webContents
  // that's about to be destroyed by mainWindow.close(), and closing it before
  // this promise resolves risks the reply never reaching a renderer that no
  // longer exists to receive it. Returning first lets that reply flush.
  setImmediate(() => {
    if (mainWindow.isDestroyed()) return;
    intentionalWindowRecreate = true;
    mainWindow.once('closed', () => {
      intentionalWindowRecreate = false;
      createWindow({ hideTitleBar: !!hidden });
    });
    mainWindow.close();
  });
  return !!hidden;
});

// App-wide display mode's "lock window" mode (DISPLAY > APP DISPLAY MODE,
// display-mode.js) — locks real OS window resizing to a fixed aspect, the
// more authentic option vs. just letterboxing inside whatever size the
// window already is. aspect: null clears the lock (used when switching back
// to 'letterbox' mode, or resolution/aspect otherwise no longer needs it).
const ASPECT_RATIO_VALUES = { '16:9': [16, 9], '4:3': [4, 3] };
ipcMain.handle('window:setAspectLock', async (event, { aspect } = {}) => {
  // Setup's display code runs in the desk window too; only the TV follows the video's shape.
  if (fromDeskWindow(event)) return false;
  const mainWindow = getMainWindow();
  if (!mainWindow) return false;
  if (!aspect || !ASPECT_RATIO_VALUES[aspect]) {
    mainWindow.setAspectRatio(0);
    return true;
  }
  const [w, h] = ASPECT_RATIO_VALUES[aspect];
  // A maximized window ignores both setAspectRatio and setContentSize below
  // (its visible bounds stay OS-controlled at the screen's own size/ratio) —
  // unmaximize first so locking to a mismatched aspect (e.g. 4:3 on a 16:9
  // monitor) is actually visible, not silently a no-op.
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  mainWindow.setAspectRatio(w / h);
  // Without an explicit starting size, the window stays at whatever
  // (mismatched) size it already was until the user manually drags it —
  // setAspectRatio alone only constrains future resizes, it doesn't snap the
  // current size to the ratio.
  const [curW] = mainWindow.getContentSize();
  mainWindow.setContentSize(curW, Math.round(curW * (h / w)));
  return true;
});

// A set that's switched on shouldn't let the monitor go dark underneath it.
// Chromium keeps the display up on its own while real video is decoding, but
// a virtual/plugin channel, a no-signal card, an open guide, and a paused
// trivia break are all still-image states where it doesn't — and those are
// exactly the states a cable box is expected to sit in indefinitely. The
// renderer owns the policy (only it knows whether the set is powered on and
// whether the user wants this at all); main just holds the blocker, since
// powerSaveBlocker is main-process-only. Held per-app rather than per-window
// so the title-bar toggle's close-and-recreate (window:setTitleBarHidden
// above) doesn't drop it and leave the renderer believing it's still held —
// the replacement renderer reasserts on boot regardless.
// Passing null/undefined asks what's currently held without changing it.
// Without that, nothing anywhere — diagnostics, a test, or a person reading
// the code — can answer "is the lock actually held right now?", since the
// setter's return value is just the state it was asked for and reads the
// same whether or not it changed anything.
let displayWakeLockId = null;
ipcMain.handle('power:setKeepDisplayAwake', async (event, keepAwake) => {
  const held = displayWakeLockId != null && powerSaveBlocker.isStarted(displayWakeLockId);
  if (keepAwake == null) return held;
  const wanted = !!keepAwake;
  if (wanted === held) return held;
  if (wanted) {
    displayWakeLockId = powerSaveBlocker.start('prevent-display-sleep');
  } else {
    if (displayWakeLockId != null) powerSaveBlocker.stop(displayWakeLockId);
    displayWakeLockId = null;
  }
  return wanted;
});

// Last-resort delivery for a program reminder the user cannot see, because
// the app is deliberately built to keep broadcasting behind other windows —
// which is precisely when guide.js's in-app toast is hidden. The renderer
// decides when that's the case; main only refuses the obviously-wrong case
// of firing one while the window is focused, so a race between the renderer
// checking focus and this handler running can't produce a notification for
// something already on screen.
ipcMain.handle('notify:show', async (event, { title, body } = {}) => {
  if (!Notification.isSupported()) return false;
  const mainWindow = getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return false;
  const notification = new Notification({
    title: String(title || 'RerunTV').slice(0, 120),
    body: String(body || '').slice(0, 400),
  });
  notification.on('click', () => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  notification.show();
  return true;
});

// dialog:select* -> main-dialogs.js (registerDialogIpc, above). plugins:* /
// mediaSource:callHook -> main-plugins.js (registerPluginsIpc, above).
// fs:scanFolder / media:probeDuration / fs:checkPathsExist / path:toFileUrl /
// media:resolvePlayablePath / media:transcode -> main-media-dispatch.js
// (registerMediaDispatchIpc, above — it already owns the local-vs-plugin
// dispatch decision every one of those handlers makes, so the transcode IPC
// surface moved there too rather than splitting it into main-media.js on its
// own). backups:*/config:* -> main-config.js (registerBackupsIpc/
// registerConfigIpc, above). diagnostics:* -> main-diagnostics.js
// (registerDiagnosticsIpc, above).
//
// A plugin that's disabled/missing can still register safe fallback IPC
// handlers for whatever channels its renderer side calls unconditionally,
// via its own main.js's registerFallback(ipcMain) export — see
// registerFallbackHandlers (main-plugins.js) for the generic mechanism.
// remote:state, party:queueState/voteState/triviaState/jukeboxState are all
// ipcMain.on (fire-and-forget, no return value) — registered only by a
// plugin's own activate() when installed+enabled. No fallback needed:
// ipcRenderer.send() to a channel with zero listeners is a silent no-op,
// not an error.

// ---------- Manual, paths ----------
// Both handlers below have zero module-specific state of their own (no
// mutable capture, no natural "owning" module) — left here rather than
// arbitrarily assigned to main-media.js or main-media-dispatch.js.
// The HELP tab's PRINTABLE MANUAL button (setup-settings.js) hands over a
// self-contained HTML string to write out and open — a sandboxed renderer
// can't write files or window.open() itself, so the OS's own browser is the
// simplest way to get a real, printable window with working Ctrl+P.
ipcMain.handle('manual:openPrintable', async (event, html) => {
  if (typeof html !== 'string' || html.length > 5 * 1024 * 1024) throw new Error('The manual could not be opened.');
  // Earlier copies are only needed while their browser window loads, so any
  // older than an hour is swept here instead of piling up in the temp folder.
  try {
    const tempDir = app.getPath('temp');
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const name of fs.readdirSync(tempDir)) {
      if (!/^reruntv-manual-.*[.]html$/.test(name)) continue;
      const stale = path.join(tempDir, name);
      try { if (fs.statSync(stale).mtimeMs < cutoff) fs.unlinkSync(stale); } catch (e) { /* in use or gone */ }
    }
  } catch (e) { /* temp folder unreadable: skip the sweep */ }
  // Unique filename (pid+timestamp) so two rapid clicks don't race a
  // still-open browser window's read against a second click's write.
  const filePath = path.join(app.getPath('temp'), `reruntv-manual-${process.pid}-${Date.now()}.html`);
  fs.writeFileSync(filePath, html, 'utf-8');
  await shell.openPath(filePath);
  return filePath;
});

ipcMain.handle('path:basename', async (event, filePath) => {
  return path.basename(filePath, path.extname(filePath));
});
