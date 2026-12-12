// Auto-update: electron-updater wiring, the startup and background checks,
// the update-progress popup window, release notes and the post-update notice.
const { app, ipcMain, BrowserWindow } = require('electron');
const fs = require('fs');
const { atomicWriteFileSync } = require('../util/atomic-write');
const path = require('path');
const { loadConfig, backupUserDataForUpdateAsync } = require('../config/config');
const { getPluginsDir } = require('../plugins/plugins');
const { currentThemeId } = require('../config/renamed-plugins');
const { fetchJsonCached } = require('./api-cache');
const { loadWindowState } = require('../config/window-state');
const { planLaunch } = require('../ui/screen-placement');
const { normalizeUiScalePreference, resolveUiScale } = require('../ui/scale');
const {
  normalizeUpdateStrategy, prepareVersionTransition, rememberDownloadedRelease: recordDownloadedRelease,
  updateUnavailableReason,
} = require('./state');

// Auto-update via electron-updater, fed by this repo's GitHub Releases (see
// electron-builder.config.js's publish). Releases are published by
// .github/workflows/build-installer.yml on every push to the deploy branch
// — that workflow's own "Create GitHub Release" step is what actually
// uploads the installer + latest.yml + .blockmap this depends on (running
// `npm run dist` locally works too, but nothing here requires it). Windows-
// only in practice right now: build.win.target is nsis, which electron-
// updater supports out of the box, while build.mac's target (dmg) and
// build.linux's target (AppImage) need their own auto-update wiring (mac
// needs a "zip" target alongside dmg for Squirrel.Mac; AppImage is
// supported but untested here) — so packaged non-Windows builds skip
// updates entirely (updateUnavailableReason in ./state) rather than error.
//
// This repo (Zhubbs19/RerunTV) is public, so both the release-notes fetch
// below and electron-updater's own check work unauthenticated. A GH_TOKEN or
// GITHUB_TOKEN environment variable is optional: if present it is sent with
// the release-notes request to raise GitHub's anonymous rate limit. No token
// is ever baked into the build.
//
// Never active outside a packaged install: `electron .` in dev has no
// app-update.yml (nothing was ever published for it to compare against) and
// autoUpdater throws immediately if asked to check. checkForUpdates() below
// reports that explicitly ('dev-mode') instead of calling into autoUpdater
// at all — the HELP tab's CHECK NOW button and the settings there both stay
// usable for a developer running from source, just inert.
//
// User-facing control lives in one config.updates.strategy value rather
// than two overlapping toggles: startup-auto, background-auto,
// background-notify, manual, or off. See main-updater-state.js for legacy
// migration. Read fresh at every decision so a settings change takes effect
// without a restart.
let autoUpdater = null;
let progressWindow = null;
let progressWindowReady = false;
let latestProgressState = null;
// Seeded from last session's persisted report (see setThemeColors below) —
// the "CHECKING FOR UPDATES" progress window can show at startup-auto boot
// before the renderer has loaded at all, let alone run applyTheme() once to
// report a theme live, so without this it would always show the hardcoded
// fallback palette on that very first box every launch.
let latestThemeColors = (readUpdateState().themeColors) || null;
let progressCloseTimer = null;
let startupUpdateActive = false;
let startupUpdateResolve = null;
let startupCheckTimer = null;
// Set while a CHECK NOW request is in flight, so its result is shown even under a quiet strategy.
let manualCheckRequested = false;
// The renderer-only theme-pack registry (registerThemePack, plugins.js),
// pushed here after every plugin (re)load — see preload.js's
// reportInstalledThemes. Read by companion-app/main.js's GET /api/themes
// via ctx.getInstalledThemes (main.js hands getLatestThemeList itself, not a
// snapshot, into loadMainPlugins' extraCtx for exactly that reason). Owned
// here rather than in main.js since setThemeColors (the sibling "renderer
// reported something live" report) already lives in this file.
let latestThemeList = [];
/**
 * Returns the theme packs the renderer last reported as installed.
 * @returns {Array} The reported list.
 */
function getLatestThemeList() { return latestThemeList; }

/**
 * Returns where the update state is kept.
 * @returns {string} `<userData>/update-state.json`.
 */
function updateStatePath() {
  return path.join(app.getPath('userData'), 'update-state.json');
}

/**
 * Reads the update state; a missing or corrupt file reads as empty.
 * @returns {object} The state.
 */
function readUpdateState() {
  try {
    return JSON.parse(fs.readFileSync(updateStatePath(), 'utf8'));
  } catch (e) {
    return {};
  }
}

/**
 * Writes the update state atomically, logging rather than throwing on failure.
 * @param {object} state The state.
 */
function writeUpdateState(state) {
  try {
    const file = updateStatePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    atomicWriteFileSync(file, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8' });
  } catch (e) {
    console.error('[auto-updater] could not persist update state:', e.message);
  }
}

// Same custom properties themes.js reads live off <html> (renderer/js/
// themes.js) — kept in sync by hand since this file can't import an ES
// module.
const THEME_COLOR_VARS = [
  '--ink', '--ink-deep', '--gold', '--cyan', '--paper', '--paper-dim', '--line',
  '--gradient-page', '--gradient-panel',
  // The cable-guide skins' own dialog tokens (renderer/css/cable-guide.css),
  // so the popup draws as that skin's dialog. A legacy pack sets none of them.
  '--cg-font', '--cg-weight', '--cg-weight-strong', '--cg-text', '--cg-text-dim', '--cg-hilite',
  '--cg-text-shadow', '--cg-dialog', '--cg-dialog-rim', '--cg-radius', '--cg-focus', '--cg-focus-sheen',
  '--cg-sheen', '--cg-lift',
  // Not a CSS property: which cable-guide skin ("hd" | "classic"), or absent.
  '--guide-layout',
];

/**
 * Escapes text for use inside a regular expression.
 * @param {string} text The text.
 * @returns {string} The escaped text.
 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Pulls the resolved values straight out of a `html[data-theme="X"] { ... }`
 * block's source text — a plain balanced-brace scan from the first `{` after
 * the selector, not a real CSS parser, but these blocks are hand-authored
 * and flat (no nested rules), so this is reliable in practice.
 * @param {string} css A theme pack's stylesheet.
 * @param {string} themeId The theme id.
 * @returns {?object} Custom property to value, or null when the block or its colours are missing.
 */
function extractThemeVarsFromCss(css, themeId) {
  const markerIndex = css.indexOf(`[data-theme="${themeId}"]`);
  if (markerIndex === -1) return null;
  const braceStart = css.indexOf('{', markerIndex);
  if (braceStart === -1) return null;
  let depth = 0;
  let braceEnd = -1;
  for (let i = braceStart; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) { braceEnd = i; break; }
  }
  if (braceEnd === -1) return null;
  const block = css.slice(braceStart + 1, braceEnd);
  const colors = {};
  THEME_COLOR_VARS.forEach((name) => {
    const match = block.match(new RegExp(`${escapeRegExp(name)}\\s*:\\s*([^;]+);`));
    if (match) colors[name] = match[1].trim();
  });
  return Object.keys(colors).length ? colors : null;
}

/**
 * Best-effort resolution of a theme's actual palette straight off disk, with
 * no renderer involved at all — lets the startup-auto "CHECKING FOR UPDATES"
 * progress window (shown before the main window, let alone its renderer,
 * exists — see initAutoUpdater below) match the configured theme on the
 * very first launch, not just from the second launch onward (the
 * live-reported latestThemeColors above only exists once a renderer has
 * actually run applyTheme() once and this process has persisted it).
 * A retired or renamed id is read as the skin that replaced it
 * (renamed-plugins.js), since this can run before the config migration has
 * saved. Scans every installed plugin's renderer.js for the
 * `registerThemePack('<themeId>', ...)` call that names it, rather than
 * assuming the bundled packs' `theme-<id>` folder-naming convention, since a
 * third-party pack isn't guaranteed to follow it.
 * @param {?string} themeId The configured theme id.
 * @returns {?object} Custom property to value, or null to keep the fallback palette.
 */
function resolveThemeColorsFromDisk(themeId) {
  if (!themeId) return null;
  themeId = currentThemeId(themeId);
  let entries;
  try {
    entries = fs.readdirSync(getPluginsDir(), { withFileTypes: true });
  } catch (e) {
    return null;
  }
  const registration = new RegExp(`registerThemePack\\(\\s*['"\`]${escapeRegExp(themeId)}['"\`]`);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginDir = path.join(getPluginsDir(), entry.name);
    let rendererSrc;
    try {
      rendererSrc = fs.readFileSync(path.join(pluginDir, 'renderer.js'), 'utf8');
    } catch (e) {
      continue;
    }
    if (!registration.test(rendererSrc)) continue;
    try {
      const css = fs.readFileSync(path.join(pluginDir, 'style.css'), 'utf8');
      const colors = extractThemeVarsFromCss(css, themeId);
      // A cable-guide skin pack names its layout in its registration.
      const layout = /ui:\s*['"`]cable-guide['"`]/.test(rendererSrc)
        && (rendererSrc.match(/guideLayout:\s*['"`](\w+)['"`]/) || [])[1];
      if (colors && layout) colors['--guide-layout'] = layout;
      return colors;
    } catch (e) {
      return null;
    }
  }
  return null;
}

/**
 * Called after userData restoration and before the renderer asks for its
 * one-time notice. A brand-new install establishes a baseline silently;
 * only a later version transition creates a pending changelog.
 */
function preparePostUpdateNotice() {
  const currentVersion = app.getVersion();
  const state = readUpdateState();
  const before = JSON.stringify(state);
  prepareVersionTransition(state, currentVersion);
  if (JSON.stringify(state) !== before) writeUpdateState(state);
}

/**
 * Saves a downloaded release's details to the update state.
 * @param {object} info electron-updater's update info.
 */
function rememberDownloadedRelease(info) {
  const state = readUpdateState();
  recordDownloadedRelease(state, info);
  writeUpdateState(state);
}

/**
 * Formats download progress as a size and speed line.
 * @param {object} progress electron-updater's progress (`transferred`, `total`, `bytesPerSecond`).
 * @returns {string} The line shown under the progress bar.
 */
function progressDetail(progress) {
  const transferredMb = Number(progress.transferred || 0) / (1024 * 1024);
  const totalMb = Number(progress.total || 0) / (1024 * 1024);
  const speedMb = Number(progress.bytesPerSecond || 0) / (1024 * 1024);
  const size = totalMb > 0 ? `${transferredMb.toFixed(1)} of ${totalMb.toFixed(1)} MB` : '';
  const speed = speedMb > 0 ? `${speedMb.toFixed(1)} MB/s` : '';
  return [size, speed].filter(Boolean).join('  •  ') || 'Downloading the update package…';
}

/**
 * Stores the progress state and sends it to the popup once it has loaded.
 * @param {object} state The progress state.
 */
function sendProgressState(state) {
  latestProgressState = state;
  if (progressWindowReady && progressWindow && !progressWindow.isDestroyed()) {
    progressWindow.webContents.send('update-progress:state', state);
  }
}

/**
 * Sends the latest theme colours to the popup once it has loaded.
 */
function sendThemeColors() {
  if (progressWindowReady && progressWindow && !progressWindow.isDestroyed()) {
    progressWindow.webContents.send('update-progress:theme', latestThemeColors);
  }
}

/**
 * The report arrives over an unauthenticated IPC send and is written into the
 * progress window's styles, so only the known custom properties are kept and a
 * value may be a colour or gradient, never something that can escape a
 * declaration (no braces, semicolons, angle brackets, url() or @import).
 * @param {*} colors The reported custom-property map.
 * @returns {?object} The safe subset, or null when nothing is usable.
 */
function sanitizeThemeColors(colors) {
  if (!colors || typeof colors !== 'object' || Array.isArray(colors)) return null;
  const out = {};
  THEME_COLOR_VARS.forEach((name) => {
    const value = colors[name];
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 400) return;
    if (/[{};<>\\]|url\s*\(|@import|expression\s*\(/i.test(trimmed)) return;
    out[name] = trimmed;
  });
  return Object.keys(out).length ? out : null;
}

/**
 * Called from main.js's 'theme:colors' listener whenever the renderer's
 * active theme pack changes (themes.js's applyTheme) — cached here (not just
 * forwarded) so a progress window created later, or already open, always has
 * the latest report to draw from, same as latestProgressState above. Also
 * persisted to update-state.json so the NEXT launch's startup-auto "CHECKING
 * FOR UPDATES" box (shown before the renderer has loaded) has something
 * besides the hardcoded fallback to start from — see latestThemeColors above.
 * @param {*} colors The reported custom-property map; sanitized before use.
 */
function setThemeColors(colors) {
  latestThemeColors = sanitizeThemeColors(colors);
  const state = readUpdateState();
  state.themeColors = latestThemeColors;
  writeUpdateState(state);
  sendThemeColors();
}

// The popup's preload, which gives update-progress.html its `window.updateProgress`.
const UPDATE_PROGRESS_PRELOAD = path.join(__dirname, '..', 'update-progress-preload.js');

/**
 * Where the popup goes and how big: the main window's couch-distance scale and
 * bounds, or, before the main window exists (a startup-auto update), the
 * screen and scale the main window is about to open with (the same
 * planLaunch and UI-scale preference main.js uses). The popup needs both a
 * larger native window and the same page zoom: enlarging only its page would
 * clip the fixed 520x250 design, and enlarging only the window would leave
 * the contents tiny in a large empty surface.
 * @param {?BrowserWindow} parent The main window, or null.
 * @returns {{scale: number, area: {x: number, y: number, width: number, height: number}}} The zoom factor and the area to centre on.
 */
function progressPlacement(parent) {
  if (parent) return { scale: parent.webContents.getZoomFactor() || 1, area: parent.getBounds() };
  try {
    const { screen } = require('electron');
    const placement = planLaunch({
      displays: screen.getAllDisplays(),
      state: loadWindowState(),
      cursorDisplay: screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),
    });
    const preference = normalizeUiScalePreference(((loadConfig() || {}).display || {}).uiScale);
    return { scale: resolveUiScale(preference, placement.bounds, placement.display.scaleFactor), area: placement.display.workArea };
  } catch (e) {
    const { screen } = require('electron');
    return { scale: 1, area: screen.getPrimaryDisplay().workArea };
  }
}

/**
 * Opens the update-progress popup over the main window if needed, scaled to match, and shows a state.
 * @param {Function} getMainWindow Returns the main window, or null.
 * @param {object} state The progress state to show.
 */
function showProgressWindow(getMainWindow, state) {
  clearTimeout(progressCloseTimer);
  if (!progressWindow || progressWindow.isDestroyed()) {
    const parent = getMainWindow();
    const hasParent = !!(parent && !parent.isDestroyed());
    const { scale: interfaceScale, area } = progressPlacement(hasParent ? parent : null);
    const width = Math.round(520 * interfaceScale);
    const height = Math.round(250 * interfaceScale);
    progressWindowReady = false;
    progressWindow = new BrowserWindow({
      width,
      height,
      // Centred over the app, or before it exists on the screen it will open
      // on, not on whichever display Windows calls primary.
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      parent: hasParent ? parent : undefined,
      modal: false,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      webPreferences: {
        // In main/, one level up: this file moved into main/updater/ and the
        // old same-folder path left the popup without its bridge, stuck on
        // its placeholder text with no progress and no theme.
        preload: UPDATE_PROGRESS_PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    progressWindow.setMenuBarVisibility(false);
    progressWindow.webContents.setZoomFactor(interfaceScale);
    progressWindow.on('closed', () => {
      progressWindow = null;
      progressWindowReady = false;
    });
    progressWindow.webContents.on('did-finish-load', () => {
      progressWindowReady = true;
      sendThemeColors();
      if (latestProgressState) sendProgressState(latestProgressState);
      if (progressWindow && !progressWindow.isDestroyed()) progressWindow.showInactive();
    });
    progressWindow.loadURL('app://bundle/renderer/update-progress.html');
  }
  sendProgressState(state);
}

/**
 * Closes the popup after a delay.
 * @param {number} [delayMs=0] How long to wait.
 */
function closeProgressWindow(delayMs = 0) {
  clearTimeout(progressCloseTimer);
  progressCloseTimer = setTimeout(() => {
    if (progressWindow && !progressWindow.isDestroyed()) progressWindow.close();
  }, delayMs);
}
/**
 * Loads and configures electron-updater on first use.
 * @returns {object} The `autoUpdater`.
 */
function getAutoUpdater() {
  if (!autoUpdater) {
    ({ autoUpdater } = require('electron-updater'));
    autoUpdater.autoDownload = true;
    // Decided per download by the active strategy below.
    autoUpdater.autoInstallOnAppQuit = false;
    // Every release this repo's CI actually publishes (.github/workflows/
    // build-installer.yml, deploy branch) is tagged --prerelease — there is
    // no separate "stable" channel right now. electron-updater's GitHub
    // provider ignores prereleases by default, which would make every check
    // report "up to date" forever regardless of what's actually been
    // shipped. Revisit this the day a real numbered (non-beta) release
    // process exists.
    autoUpdater.allowPrerelease = true;
  }
  return autoUpdater;
}

/**
 * Reads the update settings fresh from config.
 * @returns {object} `{ strategy }`.
 */
function updatesConfig() {
  const cfg = loadConfig();
  // SYSTEM › UPDATES › "Check for updates every" (0 = only at start-up, default 12 h).
  const hours = Number(cfg.updates && cfg.updates.checkEveryHours != null ? cfg.updates.checkEveryHours : 12);
  return { strategy: normalizeUpdateStrategy(cfg.updates), checkEveryHours: Number.isFinite(hours) && hours > 0 ? Math.min(168, hours) : 0 };
}

let periodicCheckTimer = null;
/**
 * A box left running checks again on the "Check for updates every" schedule,
 * for the background policies only (startup-auto checks before each launch).
 * Re-reads the config each time, so a changed interval or policy takes effect
 * at the next tick. Real time: this is wall-clock housekeeping, not schedule.
 * @param {object} updater The electron-updater autoUpdater.
 */
function schedulePeriodicChecks(updater) {
  clearTimeout(periodicCheckTimer);
  const { checkEveryHours } = updatesConfig();
  const waitMs = (checkEveryHours || 1) * 3600000;
  periodicCheckTimer = setTimeout(() => {
    const current = updatesConfig();
    if (current.checkEveryHours && (current.strategy === 'background-auto' || current.strategy === 'background-notify')) {
      updater.checkForUpdates().catch((e) => console.error('[auto-updater] scheduled check failed:', e.message));
    }
    schedulePeriodicChecks(updater);
  }, waitMs);
}

/**
 * Ends the startup update gate and lets the launch continue.
 * @param {boolean} installing Whether an install is about to restart the app (the popup stays up).
 */
function finishStartupUpdate(installing) {
  if (!startupUpdateActive) return;
  startupUpdateActive = false;
  clearTimeout(startupCheckTimer);
  startupCheckTimer = null;
  const resolve = startupUpdateResolve;
  startupUpdateResolve = null;
  if (!installing) closeProgressWindow();
  if (resolve) resolve(!!installing);
}

/**
 * Sends an `updates:status` event to the main window.
 * @param {Function} getMainWindow Returns the main window, or null.
 * @param {object} payload The status.
 */
function sendStatus(getMainWindow, payload) {
  const win = getMainWindow();
  if (win && !win.isDestroyed()) win.webContents.send('updates:status', payload);
  // The Updates panel can be open in the desk setup window too (docs/design/16).
  const desk = require('../config/window-ref').getDeskWindow();
  if (desk && desk !== win && !desk.webContents.isDestroyed()) desk.webContents.send('updates:status', payload);
}

const GITHUB_OWNER = 'Zhubbs19';
const GITHUB_REPO = 'RerunTV';
// Release cadence here is measured in days, not minutes — no reason to hit
// GitHub's (unauthenticated, 60/hour) API more than once an hour even
// across several HELP-tab visits in one session. Shares fetchJsonCached's
// disk cache/offline-fallback with the TMDB/NOAA integrations (main-api-
// cache.js) — same "never let a slow/unreachable API stall the caller"
// behavior, for free.
const RELEASE_NOTES_TTL_MS = 60 * 60 * 1000;

/**
 * Fetches the latest GitHub releases, cached for an hour.
 * @returns {Promise<Array<object>>} `{ tag, name, body, publishedAt, prerelease, url }` per release; empty on failure.
 */
async function fetchReleaseNotes() {
  try {
    const headers = { 'User-Agent': 'RerunTV', Accept: 'application/vnd.github+json' };
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
    if (token) headers.Authorization = `token ${token}`;
    const data = await fetchJsonCached(
      'github-releases',
      `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=10`,
      { headers },
      RELEASE_NOTES_TTL_MS,
    );
    if (!Array.isArray(data)) return [];
    return data.map((r) => ({
      tag: r.tag_name,
      name: r.name || r.tag_name,
      body: r.body || '',
      publishedAt: r.published_at,
      prerelease: !!r.prerelease,
      url: r.html_url,
    }));
  } catch (e) {
    return [];
  }
}

/**
 * Registers the release-notes and post-update-notice IPC handlers.
 */
function registerReleaseNotesHandler() {
  ipcMain.handle('updates:getReleaseNotes', async () => {
    return fetchReleaseNotes();
  });

  ipcMain.handle('updates:getPostUpdateNotice', async () => {
    const state = readUpdateState();
    const pending = state.pendingNotice;
    if (!pending) return null;
    if (!pending.notes) {
      const releases = await fetchReleaseNotes();
      const version = String(pending.toVersion || '').replace(/^v/i, '');
      const match = releases.find((release) => String(release.tag || '').replace(/^v/i, '') === version);
      if (match) {
        pending.name = match.name;
        pending.notes = match.body;
        pending.publishedAt = match.publishedAt;
        state.pendingNotice = pending;
        writeUpdateState(state);
      }
    }
    return pending;
  });

  ipcMain.handle('updates:acknowledgePostUpdateNotice', async (_event, version) => {
    const state = readUpdateState();
    if (state.pendingNotice && state.pendingNotice.toVersion === version) {
      delete state.pendingNotice;
      writeUpdateState(state);
    }
  });
}

/**
 * Registers update IPC/events, optionally runs the startup gate, and starts
 * a delayed background check for policies that request one. The startup
 * gate runs before the full app window/plugin boot: only this small progress
 * window is visible while a found release downloads and installs. A fresh
 * install skips that gate once so onboarding can explain and save the choice
 * first. Headless mode never calls this function.
 * @param {Function} getMainWindow Returns the main window, or null.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.skipStartupCheck=false] Whether to skip the startup gate (a fresh install).
 * @returns {Promise<boolean>} Resolves true when an update is installing and the launch should stop.
 */
async function initAutoUpdater(getMainWindow, { skipStartupCheck = false } = {}) {
  preparePostUpdateNotice();
  registerReleaseNotesHandler();

  const unavailable = updateUnavailableReason({ isPackaged: app.isPackaged, platform: process.platform });
  if (unavailable) {
    ipcMain.handle('updates:check', async () => ({ status: unavailable }));
    ipcMain.handle('updates:installNow', async () => {});
    return false;
  }

  // Ground-truths latestThemeColors against the theme actually configured
  // right now, straight off disk — covers the very first launch after
  // install/update, before any renderer has ever run applyTheme() to report
  // one live (see resolveThemeColorsFromDisk above). Only overrides the
  // persisted-report seed above when it finds something; a theme this can't
  // resolve (a third-party pack with an unconventional layout, or a report
  // simply not landing here yet) still gets last session's real report
  // instead of silently reverting to the hardcoded fallback.
  // No saved theme means a new install, which starts on the HD skin (app.js).
  const diskColors = resolveThemeColorsFromDisk((loadConfig().theme) || 'cable-guide-hd-15');
  if (diskColors) setThemeColors(diskColors);

  const updater = getAutoUpdater();
  let updateDownloaded = false;

  updater.on('update-available', (info) => {
    // The launch timeout only protects a slow/unreachable check. Once a
    // real release has been found, downloading it is the chosen startup
    // policy and must not suddenly fall through into the full app.
    if (startupUpdateActive) {
      clearTimeout(startupCheckTimer);
      startupCheckTimer = null;
    }
    showProgressWindow(getMainWindow, {
      kind: 'download', title: `DOWNLOADING RERUNTV v${info.version}`,
      detail: 'Starting the update download…', percent: 0,
    });
  });
  updater.on('download-progress', (progress) => {
    showProgressWindow(getMainWindow, {
      kind: 'download', title: 'DOWNLOADING UPDATE',
      detail: progressDetail(progress), percent: progress.percent,
    });
    sendStatus(getMainWindow, { state: 'progress', version: progress.version, percent: progress.percent });
  });
  updater.on('update-not-available', () => {
    manualCheckRequested = false;
    finishStartupUpdate(false);
    closeProgressWindow();
  });

  updater.on('update-downloaded', async (info) => {
    updateDownloaded = true;
    const { strategy } = updatesConfig();
    // Persist release metadata before the safety copy so both the changelog
    // and its previous-version baseline survive an installer that replaces
    // the portable userData directory.
    rememberDownloadedRelease(info);
    await backupUserDataForUpdateAsync();

    if (startupUpdateActive && strategy === 'startup-auto') {
      updater.autoInstallOnAppQuit = false;
      showProgressWindow(getMainWindow, {
        kind: 'install', title: 'APPLYING UPDATE',
        detail: 'RerunTV will open automatically when the update is complete.',
        percent: 100, indeterminate: true,
      });
      finishStartupUpdate(true);
      // Let the applying state paint before Electron hands off to NSIS.
      setTimeout(() => updater.quitAndInstall(true, true), 650);
      return;
    }

    const showPopup = strategy === 'background-notify' || manualCheckRequested;
    updater.autoInstallOnAppQuit = !showPopup;
    showProgressWindow(getMainWindow, {
      kind: 'complete', title: 'UPDATE READY',
      detail: `RerunTV v${info.version} is ready to install.`, percent: 100,
    });
    closeProgressWindow(1200);
    sendStatus(getMainWindow, { state: 'downloaded', version: info.version, showPopup });
    manualCheckRequested = false;
  });
  updater.on('error', (err) => {
    console.error('[auto-updater]', err == null ? err : err.stack || err.message || err);
    manualCheckRequested = false;
    if (progressWindow && !progressWindow.isDestroyed()) {
      showProgressWindow(getMainWindow, {
        kind: 'error', title: 'UPDATE PAUSED',
        detail: 'The update could not be downloaded. RerunTV will keep running normally.', percent: 0,
      });
      closeProgressWindow(4500);
    }
    finishStartupUpdate(false);
  });

  ipcMain.handle('updates:check', async () => {
    const { strategy } = updatesConfig();
    if (strategy === 'off') return { status: 'disabled' };
    manualCheckRequested = true;
    try {
      const result = await updater.checkForUpdates();
      // checkForUpdates() resolves even when there's nothing newer —
      // updateInfo.version is always current-or-newer, so compare against
      // the running version to tell "checked, nothing new" apart from
      // "found one, now downloading" for the HELP tab's status line.
      const latest = result && result.updateInfo && result.updateInfo.version;
      if (latest && latest !== app.getVersion()) return { status: 'downloading', version: latest };
      manualCheckRequested = false;
      return { status: 'up-to-date', version: app.getVersion() };
    } catch (e) {
      manualCheckRequested = false;
      return { status: 'error', message: e.message };
    }
  });

  ipcMain.handle('updates:installNow', async () => {
    // Only an update this process actually finished downloading can be
    // installed; otherwise a stray call would quit the app for nothing.
    if (!updateDownloaded) return { status: 'no-update-downloaded' };
    // The portable userData folder lives inside this app's own install
    // directory (main-config.js) — the NSIS installer quitAndInstall() is
    // about to run can wipe/replace that whole directory as part of laying
    // down the new version. Safety-copy it out first; main-config.js's
    // restoreUserDataIfWiped() reconciles it back on the next boot.
    await backupUserDataForUpdateAsync();
    showProgressWindow(getMainWindow, {
      kind: 'install', title: 'APPLYING UPDATE',
      detail: 'RerunTV will close and reopen automatically. Keep this window open.',
      percent: 100, indeterminate: true,
    });
    // isSilent=true: the NSIS wizard's own generic "Welcome to the RerunTV
    // Setup Wizard" pages look identical to a fresh install with no update-
    // specific wording of their own (customizing that would mean a NSIS
    // script, not a runtime flag) — confusing to see mid-update, and
    // indistinguishable from something else entirely trying to install
    // itself. Skipping straight to a silent install and back into the app
    // (isForceRunAfter=true) puts the "an update is happening" messaging
    // entirely in our own already-trusted UI (the toast that led here)
    // instead of a wizard the user never asked to interact with.
    // Give the frameless progress window enough time to paint its applying
    // state before Electron exits into the silent NSIS update process.
    setTimeout(() => updater.quitAndInstall(true, true), 650);
  });

  const { strategy } = updatesConfig();
  if (!skipStartupCheck && strategy === 'startup-auto') {
    startupUpdateActive = true;
    const gate = new Promise((resolve) => { startupUpdateResolve = resolve; });
    showProgressWindow(getMainWindow, {
      kind: 'check', title: 'CHECKING FOR UPDATES',
      detail: 'Making sure RerunTV is ready before launch…', percent: 0, indeterminate: true,
    });
    // A missing network/token must never make the application unusable.
    // This timeout covers only the availability check; update-available
    // clears it and lets the selected download finish.
    startupCheckTimer = setTimeout(() => {
      console.warn('[auto-updater] startup check timed out; continuing normal launch');
      finishStartupUpdate(false);
    }, 12000);
    updater.checkForUpdates().catch((e) => {
      console.error('[auto-updater] startup check failed:', e.message);
      finishStartupUpdate(false);
    });
    return gate;
  }

  if (strategy === 'background-auto' || strategy === 'background-notify') {
    setTimeout(() => {
      const current = updatesConfig().strategy;
      if (current !== 'background-auto' && current !== 'background-notify') return;
      updater.checkForUpdates().catch((e) => console.error('[auto-updater] background check failed:', e.message));
    }, 2500);
  }
  schedulePeriodicChecks(updater);
  return false;
}

/**
 * Fire-and-forget report of the renderer's active theme pack preview colors
 * (themes.js's applyTheme) — cached here (setThemeColors) so the frameless
 * update-progress popup, a separate BrowserWindow with no access to the
 * renderer's plugin registry, can re-skin to match instead of always
 * showing its hardcoded fallback palette. themes:list is the sibling report
 * of which theme packs are currently installed at all (see latestThemeList
 * above).
 * @param {object} ipcMain Electron's `ipcMain`.
 */
function registerThemeIpc(ipcMain) {
  ipcMain.on('theme:colors', (event, colors) => {
    setThemeColors(colors);
  });

  ipcMain.on('themes:list', (event, list) => {
    latestThemeList = Array.isArray(list) ? list : [];
  });
}

module.exports = {
  sanitizeThemeColors,
  initAutoUpdater, setThemeColors, registerThemeIpc, getLatestThemeList,
};
