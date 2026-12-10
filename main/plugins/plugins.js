// Plugin discovery + main-process plugin loading.
//
// A plugin is a folder under getPluginsDir() (userData/plugins/<id>/) with a
// manifest.json:
//   { "id": "my-plugin", "name": "My Plugin", "version": "1.0.0",
//     "description": "...", "style": "style.css", "renderer": "index.js",
//     "settings": "settings.js", "main": "main.js" }
// All four entry points are optional — a plugin can be pure CSS, runtime
// renderer UI, settings UI, main-process integration, or any mix.
//
// Trust model: by default, main.js plugin code runs via require() in the
// Electron main process — full Node/Electron access (ipcMain, child_process,
// fs, the works), same privilege level as the app's own code, no sandbox
// between plugins or between a plugin and the app (Phase 1 — a same-process
// capabilities check, buildCheckedCtx() below, not a hard boundary).
// manifest.json's "isolated": true (Phase 2, see the `isolated` field below
// and main-plugin-isolation.js) instead forks main.js into its own real OS
// process with Node's --experimental-permission flags actually enforcing
// what it declared — a genuine boundary, not just a same-process check. Only
// install plugins you trust regardless of which mode they use; see
// PLUGIN_DEVELOPMENT.md's "Trust model" section for the full picture.
const { app, ipcMain, shell, desktopCapturer } = require('electron');
const { showOpenDialog } = require('../ui/pickers');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const os = require('os');
const {
  activateIsolatedPlugin, callAnyService, claimServiceKey, deferIsolatedPlugin,
} = require('./isolation');
const { lazyStartEligible, orderByDependencies, runInDependencyOrder } = require('./activation-order');
const bridge = require('./bridge');
const { isPathContained } = require('../util/path-safety');
const { createLanAccess, isLanServiceEnabled } = require('../lan/security');
const {
  normalizeCapabilities, capabilitiesSignature, capabilityError, allowedSetsFor, resolveUserPaths,
  createCheckedSpawn, createCheckedServer, createCheckedFs,
} = require('./capabilities');
const { recordDiagnostic } = require('../diagnostics/diagnostics');
const { configHost } = require('../config/config');
const { callMediaService } = require('../media/dispatch');
const { RETIRED_PLUGIN_IDS } = require('../config/renamed-plugins');

/**
 * Returns the folder installed plugins live in.
 * @returns {string} `<userData>/plugins`.
 */
function getPluginsDir() {
  return path.join(app.getPath('userData'), 'plugins');
}

/**
 * Returns the plugins folder, creating it when missing.
 * @returns {string} `<userData>/plugins`.
 */
function ensurePluginsDir() {
  const dir = getPluginsDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Plugins the app ships with itself (./plugins/<id>/, bundled the same way
// as main-*.js — included in electron-builder's `files`), as opposed to
// third-party plugins a user drops into userData/plugins/ by hand. App-owned
// copies are refreshed whenever their shipped source hash changes; an
// untracked folder that collides with a bundled id is adopted on the next
// start and synced to the shipped source (see the enrol branch in the seeding
// function below), so a copy that fell out of the ledger can't stay frozen. Local edits to an app-owned bundled copy survive ordinary
// restarts, but a later app update to that same plugin intentionally wins.
// In a packaged build, plugins/ is unpacked from the asar (package.json's
// asarUnpack — the seeding copy below uses fs.cpSync, which doesn't get
// Electron's usual transparent asar-read redirection the way readFile/
// readdir do), so __dirname still points inside the virtual app.asar/
// namespace even though the real files live at app.asar.unpacked/ on disk.
// Rewriting the path is the standard fix for exactly this Electron/asar
// mismatch. In dev (unpackaged), __dirname never contains '.asar' at all,
// so this is a no-op there.
const BUNDLED_PLUGINS_DIR = path.join(__dirname, '..', '..', 'plugins').replace('app.asar', 'app.asar.unpacked');

/**
 * Whether `id` ships with the app's own ./plugins/ folder (as opposed to a
 * user-installed one, by hand or via INSTALL FROM ZIP) — used by the PLUGINS
 * tab to decide whether FULLY UNINSTALL is offered at all. A bundled plugin
 * can't actually be removed that way: seedBundledPlugins() above
 * unconditionally re-copies any bundled folder that's missing from
 * userData/plugins/ on every boot, so deleting one only for it to silently
 * reappear (still enabled, still approved) would be confusing rather than
 * destructive-but-honest. Disabling is the real "off switch" for those.
 * @param {string} id A plugin id or folder name.
 * @returns {boolean} True when the app's own `plugins/` folder has that plugin.
 */
function isBundledPluginId(id) {
  try {
    return fs.statSync(path.join(BUNDLED_PLUGINS_DIR, id)).isDirectory();
  } catch (e) {
    return false;
  }
}

// Tracks which userData/plugins/<id> folders THIS mechanism installed, so a
// bundled plugin removed from a later build (e.g. the FOSS repo dropping a
// plugin from its own plugins/ folder) can be cleaned up automatically on
// the next boot — without ever touching a folder the user installed
// themselves (by hand or INSTALL FROM ZIP), which is never in this list
// regardless of whether its id happens to collide with a formerly-bundled
// one. A plain JSON file rather than a config field: this is loader
// bookkeeping, not user-facing config, and keeping it here means it doesn't
// need to coordinate with channels.json's own separate load/save timing.
// Read/write are both best-effort. A missing/corrupt ledger makes existing
// folders untracked and therefore preserves them; genuinely missing bundled
// folders can still be seeded safely on that boot.
// Plugins whose feature is now part of RerunTV itself. An installed copy is
// skipped by discoverPlugins() so it can't register the same IPC channels
// or show a second, older entry point in PLUG-INS.
const FOLDED_INTO_CORE = {
  'video-splicer': 'the Video Splicer is built in now (setup › LIBRARY › SPLICER).',
};
// Folded-into-core plugin ids already logged this run, so each is reported once.
const reportedFoldedIntoCore = new Set();

/**
 * Why an installed plugin is never loaded any more, or null when it may load: its feature is now
 * part of RerunTV (FOLDED_INTO_CORE), or it is a retired theme pack whose theme id now paints as
 * one of the three cable-guide skins (main/config/renamed-plugins.js, docs/design/22 §5).
 * @param {string} id The plugin's manifest id.
 * @returns {?string} The reason, worded to follow "Skipped the old <name> plugin: ", or null.
 */
function retiredPluginReason(id) {
  if (FOLDED_INTO_CORE[id]) return FOLDED_INTO_CORE[id];
  if (RETIRED_PLUGIN_IDS.has(id)) return 'its theme is retired; RerunTV uses the Classic ’05, HD ’15 and Cloud ’16 cable-guide skins now.';
  return null;
}

/**
 * Returns the path of the ledger of plugin folders that bundled-plugin seeding installed.
 * @returns {string} `<plugins>/.bundled-manifest.json`.
 */
function seededManifestPath() {
  return path.join(getPluginsDir(), '.bundled-manifest.json');
}
/**
 * Reads the bundled-plugin ledger, accepting the old array form; a missing or corrupt file reads as empty.
 * @returns {Map<string, ?string>} Plugin id to the source hash it was seeded from (null for the old form).
 */
function loadSeededManifest() {
  try {
    const parsed = JSON.parse(fs.readFileSync(seededManifestPath(), 'utf-8'));
    if (Array.isArray(parsed)) return new Map(parsed.map((id) => [id, null]));
    if (parsed && parsed.version === 2 && parsed.plugins && typeof parsed.plugins === 'object') {
      return new Map(Object.entries(parsed.plugins));
    }
    return new Map();
  } catch (e) {
    return new Map();
  }
}
/**
 * Writes the bundled-plugin ledger, best-effort.
 * @param {Map<string, ?string>} entries Plugin id to seeded source hash.
 */
function saveSeededManifest(entries) {
  try {
    const plugins = Object.fromEntries(Array.from(entries).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(seededManifestPath(), JSON.stringify({ version: 2, plugins }));
  } catch (e) { /* best-effort — worst case, next boot re-derives from scratch */ }
}

// Per-file content hash, cached on (mtime, size) so a discovery pass that
// finds nothing changed (the common case — boot, every PLUGINS-tab rescan,
// every LAN /api/plugins request) never re-reads file bytes it already
// hashed. Keyed on absolute path; the cache lives for the process lifetime
// since the plugin file set is small and stable.
const fileHashCache = new Map();
/**
 * @param {string} absolute The file's absolute path.
 * @returns {string} The file's SHA-256 hex digest.
 */
function hashFileCached(absolute) {
  const stat = fs.statSync(absolute);
  const cached = fileHashCache.get(absolute);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.hash;
  }
  const hash = crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
  fileHashCache.set(absolute, { mtimeMs: stat.mtimeMs, size: stat.size, hash });
  return hash;
}

/**
 * Hashes a folder's relative file names and contents in a stable order.
 * @param {string} dir The folder to hash.
 * @returns {string} The SHA-256 hex digest.
 */
function hashDirectory(dir) {
  const hash = crypto.createHash('sha256');
  function visit(current, relative = '') {
    fs.readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((entry) => {
        const rel = path.join(relative, entry.name);
        hash.update(rel.replace(/\\/g, '/'));
        const absolute = path.join(current, entry.name);
        if (entry.isDirectory()) visit(absolute, rel);
        else if (entry.isFile()) hash.update(hashFileCached(absolute));
      });
  }
  visit(dir);
  return hash.digest('hex');
}

/**
 * Integrity records live outside plugin folders so plugin code cannot edit
 * its own expected hash. ZIP installs are recorded immediately after a
 * successful extraction; manually copied plugins must be explicitly trusted
 * once. A later byte change blocks main/renderer/CSS activation until the
 * user reviews and trusts the new hash.
 * @returns {string} `<plugins>/.plugin-integrity.json`.
 */
function integrityManifestPath() {
  return path.join(getPluginsDir(), '.plugin-integrity.json');
}
/**
 * Reads the trusted-hash records; a missing or corrupt file reads as empty.
 * @returns {object} Plugin id to `{ hash, trustedAt }`.
 */
function loadIntegrityManifest() {
  try {
    const parsed = JSON.parse(fs.readFileSync(integrityManifestPath(), 'utf-8'));
    return parsed && parsed.version === 1 && parsed.plugins && typeof parsed.plugins === 'object'
      ? parsed.plugins : {};
  } catch (e) { return {}; }
}
/**
 * Writes the trusted-hash records and drops the discovery cache.
 * @param {object} plugins Plugin id to `{ hash, trustedAt }`.
 */
function saveIntegrityManifest(plugins) {
  invalidatePluginDiscovery();
  fs.writeFileSync(integrityManifestPath(), JSON.stringify({ version: 1, plugins }, null, 2));
}
/**
 * Trusts a plugin's current folder hash.
 * @param {string} id The plugin id.
 * @param {string} hash The folder hash from `hashDirectory`.
 */
function recordPluginIntegrity(id, hash) {
  const plugins = loadIntegrityManifest();
  plugins[id] = { hash, trustedAt: new Date().toISOString() };
  saveIntegrityManifest(plugins);
}
/**
 * Forgets a plugin's trusted hash.
 * @param {string} id The plugin id.
 */
function removePluginIntegrity(id) {
  const plugins = loadIntegrityManifest();
  if (plugins[id]) { delete plugins[id]; saveIntegrityManifest(plugins); }
}

/**
 * Refreshing an app-owned copy REPLACES it rather than copying over it.
 * fs.cpSync only adds and overwrites; a file the bundled source no longer
 * ships stays behind forever. That is not cosmetic: the leftover changes the
 * installed folder's hash, so discoverPlugins() reads the copy as 'modified'
 * and loadMainPlugins() then refuses to activate it until the user approves
 * an integrity change they never made. Found exactly that way — the
 * ffmpeg-transcode plugin's settings UI was split out of a renderer.js that
 * the bundled source stopped shipping, the orphan survived the update, and
 * the plugin every ffmpeg feature depends on (codec fix, caption extraction,
 * thumbnail capture, recording) silently stopped loading.
 *
 * Removing the old copy first is an OPTIMISATION for clearing orphans, not a
 * requirement, and it must never be load-bearing: fs.rmSync on Windows
 * throws whenever anything in the tree is still open, which for a folder the
 * app itself just loaded from is entirely possible. So a failed removal
 * falls back to the overwrite-in-place this used to do — the orphan survives
 * another boot, which is the old behaviour and survivable, rather than the
 * removal taking the whole app down with it.
 * @param {string} sourceDir The bundled plugin folder.
 * @param {string} destDir The installed copy to replace.
 */
function replaceBundledCopy(sourceDir, destDir) {
  try {
    fs.rmSync(destDir, { recursive: true, force: true });
  } catch (e) {
    recordDiagnostic('plugin-loader', 'log', `Could not clear ${path.basename(destDir)} before refreshing it; overwriting in place instead (${e.message})`);
  }
  fs.cpSync(sourceDir, destDir, { recursive: true, force: true });
}

/**
 * Copies or refreshes every bundled plugin into userData/plugins and removes copies of bundled plugins that no longer ship.
 */
function seedBundledPlugins() {
  invalidatePluginDiscovery();
  let folders;
  try {
    folders = fs.readdirSync(BUNDLED_PLUGINS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch (e) {
    return; // no bundled plugins directory (e.g. stripped from a custom build)
  }
  const dest = ensurePluginsDir();
  const bundledIds = new Set(folders.map((f) => f.name));
  const seeded = loadSeededManifest();

  for (const folder of folders) {
    // Per plugin, so one unwritable or locked folder costs that plugin's
    // refresh rather than the app's boot. This runs before any window
    // exists, inside the startup promise, so an escaping throw here is not a
    // visible error — it is an app that simply never appears.
    try {
      seedOneBundledPlugin(folder.name, dest, seeded);
    } catch (e) {
      recordDiagnostic('plugin-loader', 'error', `Could not seed bundled plugin ${folder.name}: ${e.message}`);
    }
  }

  // A previously-seeded id whose bundled source no longer exists — remove
  // the stale installed copy. Only ever acts on ids THIS mechanism added to
  // the manifest; a third-party plugin's id is never in it, so it's never a
  // candidate here no matter what. This only catches removals going
  // forward, from whatever this manifest already knew about — a folder that
  // was already stale before this tracking existed isn't retroactively
  // identified (no history to check it against), and needs a one-time
  // manual cleanup the same way it always did.
  for (const id of Array.from(seeded.keys())) {
    if (bundledIds.has(id)) continue;
    try { fs.rmSync(path.join(dest, id), { recursive: true, force: true }); } catch (e) { /* best-effort */ }
    seeded.delete(id);
  }

  try {
    saveSeededManifest(seeded);
  } catch (e) {
    recordDiagnostic('plugin-loader', 'error', `Could not save the bundled-plugin ledger: ${e.message}`);
  }
}

/**
 * One bundled plugin's copy brought up to date. Split out so the caller can
 * contain a failure to this plugin instead of the whole seeding pass.
 * @param {string} name The bundled plugin's folder name.
 * @param {string} dest The installed plugins folder.
 * @param {Map<string, ?string>} seeded The bundled-plugin ledger, updated in place.
 */
function seedOneBundledPlugin(name, dest, seeded) {
  const sourceDir = path.join(BUNDLED_PLUGINS_DIR, name);
  const destDir = path.join(dest, name);
  const sourceHash = hashDirectory(sourceDir);
  if (!fs.existsSync(destDir)) {
    fs.cpSync(sourceDir, destDir, { recursive: true });
    seeded.set(name, sourceHash);
  } else if (seeded.has(name)) {
    // A null hash is the old v1 array ledger: refresh once while upgrading
    // it so existing installs receive newly added settings/runtime files.
    if (seeded.get(name) !== sourceHash) replaceBundledCopy(sourceDir, destDir);
    seeded.set(name, sourceHash);
  } else {
    // destDir already exists but was never enrolled in this ledger — e.g.
    // it was placed there before this tracking existed, or by some path
    // other than this function's own !existsSync branch above. Without
    // this branch such a folder is permanently invisible to the refresh
    // check above (which requires seeded.has() first) and silently never
    // receives any bundled-source update again, no matter how the repo's
    // copy changes. Found live: gdrive-media-source's installed copy sat
    // frozen since its first install, missing a manifest capability
    // (system/shell.openExternal) the repo copy later added for its own
    // SIGN IN button, which made every sign-in attempt fail with a
    // capability-denied error and no obvious cause. Enroll it now and
    // sync it to match the bundled source immediately, same as any other
    // first-party plugin under a bundled id is expected to track.
    replaceBundledCopy(sourceDir, destDir);
    seeded.set(name, sourceHash);
  }
}

// Capability normalization/signing (normalizeCapabilities, used below, and
// capabilitiesSignature, used by main.js/loadMainPlugins()) now live in
// main-plugin-capabilities.js alongside the rest of the capability-checking
// logic — see that file's header comment for why it's a separate module.

/**
 * Checks that a manifest's `dataDir` is a single plain folder name.
 * @param {string} name The declared `dataDir`.
 * @returns {boolean} True for letters, digits, `.`, `_` and `-`, excluding `.` and `..`.
 */
function isSafeDataDirName(name) {
  return /^[A-Za-z0-9._-]+$/.test(name) && name !== '.' && name !== '..';
}

// discoverPlugins() is called from about twenty places (every plugins:list,
// diagnostics, the LAN viewer's plugin list, ...) and each call used to re-read
// every manifest and walk every plugin folder to hash it. The answer only
// changes when a plugin is installed, removed or trusted, or a file inside one
// is edited, so it is kept for a short window and dropped explicitly by the
// operations that change it. Callers get their own copy, so mutating a result
// can never corrupt what the next caller sees.
const DISCOVERY_TTL_MS = 2000;
let discoveryCache = null; // { at, dir, results }

/**
 * Drops the cached discovery result so the next `discoverPlugins()` reads the folders again.
 */
function invalidatePluginDiscovery() { discoveryCache = null; }

/**
 * Returns every installed plugin's manifest entry, from a short-lived cache.
 * @returns {Array<object>} A fresh copy of the discovery result.
 */
function discoverPlugins() {
  const dir = ensurePluginsDir();
  const now = Date.now();
  if (!discoveryCache || discoveryCache.dir !== dir || now - discoveryCache.at > DISCOVERY_TTL_MS) {
    discoveryCache = { at: now, dir, results: discoverPluginsUncached() };
  }
  return structuredClone(discoveryCache.results);
}

/**
 * Reads every <pluginsDir>/<folder>/manifest.json, returning {id, name,
 * version, description, style, renderer, settings, main, dir, error} per entry — a
 * malformed manifest or duplicate id shows up as `error` rather than
 * throwing, so one broken plugin folder can't take the rest down with it.
 * @returns {Array<object>} One entry per plugin folder.
 */
function discoverPluginsUncached() {
  const dir = ensurePluginsDir();
  const seen = new Set();
  const results = [];
  const integrityManifest = loadIntegrityManifest();
  const seededManifest = loadSeededManifest();
  let folders;
  try {
    folders = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch (e) {
    return results;
  }
  for (const folder of folders) {
    const pluginDir = path.join(dir, folder.name);
    const manifestPath = path.join(pluginDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      if (!manifest.id || typeof manifest.id !== 'string') {
        results.push({ dir: folder.name, error: 'manifest.json is missing a string "id".' });
        continue;
      }
      if (seen.has(manifest.id)) {
        results.push({ dir: folder.name, error: `Duplicate plugin id "${manifest.id}" (already loaded from another folder).` });
        continue;
      }
      seen.add(manifest.id);
      const retired = retiredPluginReason(manifest.id);
      if (retired) {
        // Left on disk (it may hold the person's own edits) but never loaded:
        // core now owns its IPC channels and its data folder, or its theme id
        // is mapped to a skin (renamed-plugins.js).
        if (!reportedFoldedIntoCore.has(manifest.id)) {
          reportedFoldedIntoCore.add(manifest.id);
          recordDiagnostic('plugin-loader', 'log', `Skipped the old ${manifest.name || manifest.id} plugin: ${retired}`);
        }
        continue;
      }
      // A matching source id alone is not ownership: an untracked folder may
      // intentionally collide with a bundled id and seedBundledPlugins()
      // promises not to adopt it. Only the external seeding ledger proves
      // this installed copy is app-owned.
      const bundled = isBundledPluginId(manifest.id) && seededManifest.has(folder.name);
      const integrityHash = hashDirectory(pluginDir);
      const integrityRecord = integrityManifest[manifest.id];
      const bundledSourceMatches = bundled && seededManifest.get(folder.name) === integrityHash;
      const integrityStatus = bundledSourceMatches ? 'bundled'
        : integrityRecord && integrityRecord.hash === integrityHash ? 'verified'
          : bundled || integrityRecord ? 'modified' : 'unverified';
      results.push({
        id: manifest.id,
        name: manifest.name || manifest.id,
        version: manifest.version || '0.0.0',
        description: manifest.description || '',
        // Optional one-line version of description for the plugin list.
        summary: typeof manifest.summary === 'string' ? manifest.summary : '',
        // Optional grouping hint for the PLUGINS tab UI — one of
        // 'channel'/'onscreen'/'system'. Purely cosmetic (no behavior keys
        // off it), so an unset or unrecognized value just falls into an
        // "OTHER" bucket in the UI rather than erroring — a third-party
        // plugin author doesn't have to know this taxonomy for their
        // plugin to work correctly, only to be grouped less precisely.
        category: typeof manifest.category === 'string' ? manifest.category : null,
        style: manifest.style || null,
        renderer: manifest.renderer || null,
        settings: manifest.settings || null,
        main: manifest.main || null,
        // Static answers for IPC channels while the plugin is inactive, declared
        // as data so core never has to load an inactive plugin's code. Only
        // JSON-serializable values on string channels are kept.
        fallbackIpc: normalizeFallbackIpc(manifest.fallbackIpc),
        dependsOn: Array.isArray(manifest.dependsOn) ? manifest.dependsOn : [],
        // A root-level userData/ folder this plugin owns beyond its own
        // plugins/<id>/ folder (a download cache, guest uploads, …) — see
        // pluginDeclaredDataDirs() in main-config.js, which reads this same
        // field to carry the folder along during the portable-userData
        // migration.
        // A single plain folder name under userData; anything else (separators,
        // "..", absolute paths) is dropped so it can never aim outside it.
        dataDir: typeof manifest.dataDir === 'string' && isSafeDataDirName(manifest.dataDir) ? manifest.dataDir : null,
        userPaths: typeof manifest.userPaths === 'string' ? manifest.userPaths : null,
        // What this plugin's main.js declares it needs to touch — enforced
        // by buildCheckedCtx() below, and shown to the user as an approval
        // prompt (setup-plugins.js) before a NEW or CHANGED capabilities
        // set is allowed to activate. Every entry needs a human-readable
        // `why` so the approval prompt means something. Malformed/missing
        // capabilities normalizes to "declares nothing" (an empty object)
        // rather than erroring the whole manifest — a plugin with no
        // capabilities block just can't do anything requiring one.
        capabilities: normalizeCapabilities(manifest.capabilities),
        // Phase 2 sandboxing :
        // a plugin whose manifest sets "isolated": true runs its main.js in
        // its own forked OS process (main-plugin-isolation.js) instead of
        // require()d straight into this one — see loadMainPlugins() below.
        // Purely additive: a plugin with no "isolated" field (or any
        // non-`true` value) keeps running exactly the Phase 1 same-process
        // buildCheckedCtx() path, unchanged.
        isolated: manifest.isolated === true,
        // An isolated plugin that must run from boot even though nothing calls it
        // (a background watcher, say) sets "startAtBoot": true; see lazyStartEligible().
        startAtBoot: manifest.startAtBoot === true,
        // See isBundledPluginId() above — gates whether the PLUGINS tab
        // offers FULLY UNINSTALL (bundled plugins would just come back).
        bundled,
        integrityHash,
        integrityStatus,
        dir: folder.name,
      });
    } catch (e) {
      results.push({ dir: folder.name, error: `Couldn't parse manifest.json: ${e.message}` });
    }
  }
  return results;
}

/**
 * Wraps the ipcMain/spawn/http/fs surface a plugin's activate(ctx) receives
 * with versions that check every call against that plugin's own declared
 * `capabilities` (manifest.json) before letting it through — an
 * undeclared channel/binary/port throws immediately, caught by
 * loadMainPlugins() the same way any other activate()-time error is (that
 * one plugin fails to load, everything else is unaffected). This is a
 * same-process check, not a hard OS security boundary — a plugin could
 * still `require('fs')`/`require('child_process')` directly instead of
 * using ctx and bypass it entirely. What it DOES give: every first-party
 * plugin converted to use ctx.fs/ctx.spawn/ctx.createServer/ctx.ipcMain
 * (rather than requiring those modules itself) can no longer touch
 * anything it didn't declare by accident, and the declaration itself is
 * what the approval prompt (setup-plugins.js) shows the user before a new
 * or changed capability set is allowed to activate at all.
 * @param {object} baseCtx The shared plugin context main.js builds.
 * @param {object} manifest The plugin's manifest.
 * @param {string} pluginDir The plugin's install folder.
 * @returns {object} The plugin's `ctx`.
 */
function buildCheckedCtx(baseCtx, manifest, pluginDir) {
  const { allowedIpc, allowedSpawn, allowedPorts } = allowedSetsFor(manifest.capabilities);
  const dataDir = typeof manifest.dataDir === 'string' && isSafeDataDirName(manifest.dataDir)
    ? path.join(baseCtx.app.getPath('userData'), manifest.dataDir) : null;
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const userDirs = resolveUserPaths(manifest, baseCtx);

  // The only piece NOT shared with plugin-isolation-runtime.js's buildCtx()
  // (see main-plugin-capabilities.js's header comment) — this same-process
  // path calls the real ipcMain directly, where an isolated plugin instead
  // proxies IPC registration over RPC to the host.
  const checkedIpcMain = {
    handle: (channel, fn) => {
      if (!allowedIpc.has(channel)) throw capabilityError(manifest.id, 'register IPC channel', channel, 'ipc');
      recordDiagnostic('plugin-capability', 'log', `${manifest.id} registered declared IPC handler ${channel}`);
      // Also reachable through the generic bridge (bridge.js), so the
      // plugin's on-screen code needs no named preload entry.
      bridge.registerPluginHandler(manifest.id, channel, (event, args) => fn(event, ...args));
      return ipcMain.handle(channel, fn);
    },
    on: (channel, fn) => {
      if (!allowedIpc.has(channel)) throw capabilityError(manifest.id, 'register IPC channel', channel, 'ipc');
      recordDiagnostic('plugin-capability', 'log', `${manifest.id} registered declared IPC listener ${channel}`);
      bridge.registerPluginHandler(manifest.id, channel, (event, args) => { fn(event, ...args); });
      return ipcMain.on(channel, fn);
    },
  };

  // ctx.services itself (not just ctx.registerService) has to be gated — a
  // plugin's own convention (e.g. ffmpeg-transcode) is to publish with a
  // plain `ctx.services.ffmpegPath = ...` property assignment, which
  // bypasses registerService() entirely on the non-isolated path. Wrapping
  // the shared object in a Proxy per plugin, same idea as the isolated
  // runtime's own services Proxy (plugin-isolation-runtime.js), closes that
  // for direct assignment too while still reading/writing through to the
  // one real shared object every other consumer (main.js, media-dispatch)
  // already holds a direct reference to.
  const checkedServices = new Proxy(baseCtx.services, {
    set(target, prop, value) {
      if (!claimServiceKey(manifest.id, prop)) {
        recordDiagnostic('plugin-capability', 'error', `Plugin "${manifest.id}" tried to publish services key "${String(prop)}", already owned by another plugin — write ignored.`);
        return true;
      }
      target[prop] = value;
      return true;
    },
  });

  // Keep renderer notifications identical in both plugin modes. Isolated
  // plugins get this helper through the RPC bridge; same-process plugins
  // should not have to branch on execution mode or reach through the raw
  // BrowserWindow just to publish a status update.
  const sendToMainWindow = (channel, data) => {
    const mainWindow = typeof baseCtx.getMainWindow === 'function'
      ? baseCtx.getMainWindow()
      : null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, data);
      // The same message for ctx.ipc.on (bridge.js), tagged with its sender.
      mainWindow.webContents.send('plugins:event', bridge.eventEnvelope(manifest.id, channel, data));
    }
  };

  return {
    ...baseCtx, pluginDir,
    ipcMain: checkedIpcMain,
    spawn: createCheckedSpawn(manifest.id, allowedSpawn),
    createServer: createCheckedServer(manifest.id, allowedPorts),
    fs: createCheckedFs(manifest.id, dataDir, userDirs),
    createLanAccess,
    isLanServiceEnabled,
    sendToMainWindow,
    // Cache entries are per plugin, so one plugin cannot read or poison what
    // another stored under the same key.
    ...(typeof baseCtx.fetchJsonCached === 'function' ? {
      fetchJsonCached: (key, url, opts, ttlMs) => baseCtx.fetchJsonCached(`${manifest.id}:${String(key)}`, url, opts, ttlMs),
    } : {}),
    services: checkedServices,
    // Symmetric with the isolated runtime's ctx.registerService/callService
    // (plugin-isolation-runtime.js) — same shared baseCtx.services object
    // and the same cross-process-aware resolution (callAnyService,
    // main-plugin-isolation.js), so a plugin author (e.g. a media-source
    // provider) writes identical activate(ctx) code whether or not its
    // manifest sets "isolated": true.
    registerService: (key, fn) => { checkedServices[key] = fn; },
    callService: (key, ...args) => callAnyService(baseCtx.services, key, args),
  };
}

/**
 * Runs every discovered plugin's main.js (if present, not disabled, and
 * already approved for its current declared capabilities — see
 * capabilitiesSignature(), main-plugin-capabilities.js) via require(),
 * calling its exported activate(ctx) if the module provides one. A throw
 * during require() or
 * activate() is caught and attached to that plugin's entry (surfaced in
 * the PLUGINS setup panel) rather than crashing boot — one bad plugin
 * shouldn't take the whole app down.
 * `approvedSignatures` is `config.plugins.approvedCapabilities`
 * ({id: signature}, see main.js) — a plugin whose current manifest
 * capabilities don't match what's there is skipped (not activated) and
 * returned in `needsApproval` instead, same "restart to activate" flow as
 * a fresh install already uses (see setup-plugins.js).
 * `extraCtx` is merged into every plugin's activate(ctx) alongside the
 * standard {ipcMain, app, pluginDir} — e.g. { fetchJsonCached } so plugins
 * that fetch external JSON APIs share the same disk cache/timeout/offline-
 * fallback behavior as the app's own former TMDB/NOAA integrations, without
 * each plugin needing a fragile relative require() across the app root.
 * extraCtx.services is expected to be a single shared plain object passed by
 * reference — a plugin can publish a capability onto it (e.g.
 * `ctx.services.ffmpegPath = ...`) for a later-activated dependent plugin
 * (or core, after loadMainPlugins() returns) to read.
 * Async because an isolated plugin (see the `isolated` field above) has to
 * actually fork a real OS process and wait for it to finish activate() —
 * that can't be synchronous the way require()+activate() for a same-process
 * plugin is. Plugins with nothing in common activate side by side, but a
 * plugin is only started once every plugin it `dependsOn` has finished
 * (runInDependencyOrder, activation-order.js) — that is what keeps the "a
 * publisher always finishes activating before a dependent reader starts"
 * guarantee ctx.services (and an isolated plugin's servicesSnapshot, see
 * isolation.js) relies on. Reading another plugin's value without declaring
 * it in dependsOn was never promised to work (PLUGIN_DEVELOPMENT.md's
 * "Loading order"), and now really doesn't.
 * @param {string[]} disabledIds Plugins the user disabled.
 * @param {object} extraCtx The shared context merged into every plugin's `ctx`.
 * @param {object} approvedSignatures Plugin id to approved capabilities signature.
 * @returns {Promise<object>} `{ loadErrors, needsApproval, needsIntegrityApproval, allPlugins, activatedMediaSourceProviders, activatedNetPorts }`.
 */
async function loadMainPlugins(disabledIds, extraCtx, approvedSignatures) {
  const disabled = new Set(disabledIds || []);
  const approved = approvedSignatures || {};
  // Read once and reused for both this function's own filtered list and
  // the full list handed back to the caller — registerFallbackHandlers()
  // (main.js) used to independently call discoverPlugins() again right
  // after this returns, meaning every boot re-read + re-parsed every
  // plugin's manifest.json a second time for no reason.
  const allPlugins = discoverPlugins();
  const plugins = orderByDependencies(allPlugins.filter((plugin) => !plugin.error && plugin.main && !disabled.has(plugin.id)));
  const loadErrors = {};
  const needsApproval = [];
  const needsIntegrityApproval = [];
  // providerId -> pluginId, for every mediaSource capability entry belonging
  // to a plugin that actually activated (not skipped for approval, not
  // errored) — main-media-dispatch.js's dispatch layer checks a
  // `mediasource:<providerId>:...` ref's providerId against this before
  // ever calling into it, so a malformed/spoofed ref in a hand-edited
  // config can't probe for providers that were never actually declared and
  // approved (defense in depth — see main-plugin-capabilities.js's
  // mediaSource doc comment for the full rationale).
  const activatedMediaSourceProviders = {};
  // Every port a successfully activated plugin declared in its manifest's
  // capabilities.net (the same list the approval prompt already showed the
  // user, with the "why" for each) — collected so main.js can build the
  // renderer's media-src CSP allowance dynamically instead of the static
  // meta-tag port list this used to require hand-maintaining (see
  // index.html's CSP comment and main-protocol.js's setAllowedMediaSrcPorts).
  const activatedNetPorts = [];
  const baseCtx = { ipcMain, app, shell, desktopCapturer, ...extraCtx };
  // plugins.js is now main/plugins/plugins.js.  Isolated workers need the
  // application root in their read permission set so Node can resolve the
  // app's bundled dependencies from node_modules; main/ alone is too narrow
  // and makes the worker exit before activate() can report a useful error.
  const appRootDir = path.join(__dirname, '..', '..');
  const eligible = [];
  for (const plugin of plugins) {
    if (plugin.integrityStatus === 'unverified' || plugin.integrityStatus === 'modified') {
      needsIntegrityApproval.push(plugin.id);
      continue; // eslint-disable-line no-continue
    }
    const signature = capabilitiesSignature(plugin.capabilities);
    const hasAnyCapability = plugin.capabilities.ipc.length || plugin.capabilities.spawn.length
      || plugin.capabilities.net.length || plugin.capabilities.mediaSource.length
      || (plugin.capabilities.system && plugin.capabilities.system.length)
      || (plugin.capabilities.internet && plugin.capabilities.internet.length);
    if (hasAnyCapability && approved[plugin.id] !== signature) {
      needsApproval.push(plugin.id);
      continue; // eslint-disable-line no-continue
    }
    eligible.push(plugin);
  }
  const activated = new Set();
  // Each isolated plugin is a process starting up (~100 ms apiece), so a few
  // at once is most of the win; capped by core count so a small mini-PC
  // under a TV isn't swamped at boot.
  const parallel = Math.max(2, Math.min(8, os.availableParallelism()));
  const onDemand = pluginsStartOnDemand(extraCtx) ? lazyStartEligible(eligible) : new Set();
  await runInDependencyOrder(eligible, async (plugin) => {
    const pluginDir = path.join(getPluginsDir(), plugin.dir);
    if (onDemand.has(plugin.id)) {
      // Counts as activated: its channels and providers answer, and the process
      // starts on the first call. A failure then is recorded like a boot failure.
      deferIsolatedPlugin(plugin, pluginDir, baseCtx, extraCtx.services, appRootDir, (error) => { loadErrors[plugin.id] = error; });
      activated.add(plugin.id);
    } else if (plugin.isolated) {
      try {
        const result = await activateIsolatedPlugin(plugin, pluginDir, baseCtx, extraCtx.services, appRootDir);
        if (!result.ok) loadErrors[plugin.id] = result.error;
        else activated.add(plugin.id);
      } catch (e) {
        loadErrors[plugin.id] = e && e.message ? e.message : String(e);
      }
    } else {
      const mainPath = path.join(pluginDir, plugin.main);
      try {
        // eslint-disable-next-line global-require
        const mod = require(mainPath);
        if (mod && typeof mod.activate === 'function') {
          const activation = mod.activate(buildCheckedCtx(baseCtx, plugin, pluginDir));
          if (activation && typeof activation.catch === 'function') {
            activation.catch((err) => { loadErrors[plugin.id] = err && err.message ? err.message : String(err); });
          }
        }
        activated.add(plugin.id);
      } catch (e) {
        loadErrors[plugin.id] = e.message;
      }
    }
    if (onDemand.has(plugin.id)) recordDiagnostic('plugin-loader', 'log', `Ready ${plugin.id} (starts on first use)`, { isolated: true });
    else if (activated.has(plugin.id)) recordDiagnostic('plugin-loader', 'log', `Activated ${plugin.id}`, { isolated: !!plugin.isolated });
  }, parallel);
  // In list order rather than finish order, so the provider map and the CSP
  // port list come out the same on every boot.
  eligible.filter((plugin) => activated.has(plugin.id)).forEach((plugin) => {
    (plugin.capabilities.mediaSource || []).forEach((e) => { activatedMediaSourceProviders[e.providerId] = plugin.id; });
    (plugin.capabilities.net || []).forEach((e) => { activatedNetPorts.push(e.port); });
  });
  return {
    loadErrors, needsApproval, needsIntegrityApproval, allPlugins, activatedMediaSourceProviders, activatedNetPorts,
  };
}

/**
 * Whether the box starts eligible plug-ins only when needed (`pluginProcesses.onDemand`, default on).
 * @param {object} extraCtx The shared plugin context (`loadConfig`).
 * @returns {boolean} False only when the user turned it off.
 */
function pluginsStartOnDemand(extraCtx) {
  try {
    const config = typeof extraCtx.loadConfig === 'function' ? extraCtx.loadConfig() : null;
    return !(config && config.pluginProcesses && config.pluginProcesses.onDemand === false);
  } catch (e) {
    return true;
  }
}

/**
 * Finds manifest.json either at the archive root or exactly one level deep
 * inside a single top-level folder — returns the entry-name prefix to strip
 * off every extracted path ('' for root, 'dir/' for one level deep), or null
 * if neither shape matches (multiple top-level folders, no manifest at all —
 * too ambiguous to auto-detect).
 * @param {Array<object>} entries The zip's `AdmZip` entries.
 * @returns {?string} The prefix, or null.
 */
function findManifestPrefix(entries) {
  const rootManifest = entries.find((e) => !e.isDirectory && e.entryName === 'manifest.json');
  if (rootManifest) return '';
  const topDirs = new Set();
  entries.forEach((e) => {
    const firstSlash = e.entryName.indexOf('/');
    if (firstSlash > 0) topDirs.add(e.entryName.slice(0, firstSlash));
  });
  if (topDirs.size === 1) {
    const dir = [...topDirs][0];
    const nested = entries.find((e) => !e.isDirectory && e.entryName === `${dir}/manifest.json`);
    if (nested) return `${dir}/`;
  }
  return null;
}

/**
 * Installs a plugin from a .zip a user picked (PLUGINS tab "INSTALL FROM
 * ZIP…" button, see setup-plugins.js). Two shapes are accepted: manifest.json
 * right at the zip's root, or nested one level inside a single top-level
 * folder (the common case when a zip tool preserves the source folder name,
 * e.g. "my-plugin/manifest.json") — auto-detected rather than requiring the
 * user to know which their zip tool produced. The install target is always
 * named after manifest.json's own `id`, not the zip's filename or internal
 * folder name, so re-zipping the same plugin under a different name doesn't
 * create a duplicate install.
 * @param {string} zipPath The zip file.
 * @param {object} [opts] Install options.
 * @param {boolean} [opts.overwrite] Whether to replace an existing install with the same id.
 * @returns {object} `{ success: true, id, name, shapeChanged }`, `{ success: false, alreadyExists: true, id, name }` or `{ success: false, error }`.
 */
function installPluginFromZip(zipPath, opts) {
  opts = opts || {};
  let zip;
  try {
    zip = new AdmZip(zipPath);
  } catch (e) {
    return { success: false, error: `Couldn't open that file as a zip (${e.message}).` };
  }
  const entries = zip.getEntries();

  const sourcePrefix = findManifestPrefix(entries);
  if (sourcePrefix === null) {
    return { success: false, error: "Couldn't find manifest.json in that zip (checked the root and one folder deep)." };
  }

  let manifest;
  try {
    const manifestEntry = entries.find((e) => e.entryName === `${sourcePrefix}manifest.json`);
    manifest = JSON.parse(manifestEntry.getData().toString('utf-8'));
  } catch (e) {
    return { success: false, error: `manifest.json in that zip isn't valid JSON (${e.message}).` };
  }
  if (!manifest.id || typeof manifest.id !== 'string') {
    return { success: false, error: 'manifest.json in that zip is missing a string "id".' };
  }

  const pluginsDir = ensurePluginsDir();
  const destDir = path.join(pluginsDir, manifest.id);
  // manifest.id becomes a directory name under the shared plugins folder — a
  // crafted id like "../../../../some/other/folder" must not be allowed to
  // point destDir (and the rmSync/mkdirSync/writeFileSync below) outside it.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(manifest.id) || manifest.id.includes('..')
    || path.resolve(destDir) === path.resolve(pluginsDir) || !isPathContained(pluginsDir, destDir)) {
    return { success: false, error: 'manifest.json "id" must not contain path separators or ".." segments.' };
  }
  if (fs.existsSync(destDir) && !opts.overwrite) {
    return { success: false, alreadyExists: true, id: manifest.id, name: manifest.name || manifest.id };
  }

  // The approval signature covers declared capabilities only. A re-install that
  // flips isolation or widens dataDir/userPaths changes what the plugin may touch
  // without changing that signature, so note it and make the caller revoke approval.
  const sandboxShape = (m) => JSON.stringify([!!(m && m.isolated), (m && m.dataDir) || null, (m && m.userPaths) || null]);
  let shapeChanged = false;
  try {
    const oldManifest = JSON.parse(fs.readFileSync(path.join(destDir, 'manifest.json'), 'utf-8'));
    shapeChanged = sandboxShape(oldManifest) !== sandboxShape(manifest);
  } catch (e) { /* no previous install to compare */ }

  try {
    if (fs.existsSync(destDir)) fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });
    entries.forEach((entry) => {
      if (entry.isDirectory || !entry.entryName.startsWith(sourcePrefix)) return;
      const rel = entry.entryName.slice(sourcePrefix.length);
      if (!rel) return;
      const outPath = path.join(destDir, rel);
      // Same containment check used throughout this app's own extraction/
      // path-serving code — a malicious zip entry name containing ../ must
      // never be allowed to write outside destDir.
      if (!isPathContained(destDir, outPath)) {
        throw new Error(`Refusing to extract "${entry.entryName}" — path escapes the plugin folder.`);
      }
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, entry.getData());
    });
    recordPluginIntegrity(manifest.id, hashDirectory(destDir));
  } catch (e) {
    try { fs.rmSync(destDir, { recursive: true, force: true }); } catch (e2) { /* best-effort cleanup of a partial extract */ }
    return { success: false, error: `Extraction failed (${e.message}).` };
  }

  return { success: true, id: manifest.id, name: manifest.name || manifest.id, shapeChanged };
}

/**
 * Permanently deletes a plugin's own folder under userData/plugins/ — the
 * PLUGINS tab's FULLY UNINSTALL action (setup-plugins.js), distinct from
 * disabling (which keeps the files, just skips activation). Refuses a
 * bundled plugin outright rather than deleting and having it silently
 * reappear on the next boot (see isBundledPluginId() above) — the renderer
 * already hides the button for those, but the main process re-checks here
 * too since this is a destructive filesystem operation that shouldn't trust
 * the caller alone.
 * @param {string} id The plugin id, or the folder name of a plugin whose manifest failed to load.
 * @returns {object} `{ success: true, id, name }` or `{ success: false, error }`.
 */
function uninstallPlugin(id) {
  const plugin = discoverPlugins().find((x) => x.id === id || (x.error && x.dir === id));
  if (!plugin) return { success: false, error: `Plugin "${id}" not found.` };
  if (!plugin.dir || /[/]/.test(plugin.dir) || plugin.dir === '.' || plugin.dir === '..') return { success: false, error: `Plugin "${id}" not found.` };
  if (plugin.bundled || isBundledPluginId(plugin.id || plugin.dir) || isBundledPluginId(plugin.dir)) return { success: false, error: `"${plugin.name || plugin.dir}" ships with the app and can't be fully uninstalled — disable it instead.` };
  const pluginDir = path.join(getPluginsDir(), plugin.dir);
  try {
    fs.rmSync(pluginDir, { recursive: true, force: true });
    removePluginIntegrity(id);
  } catch (e) {
    return { success: false, error: `Couldn't remove the plugin folder (${e.message}).` };
  }
  return { success: true, id, name: plugin.name };
}

/**
 * A plugin that is NOT active (disabled, awaiting a capabilities or integrity
 * approval, or failed to load) still gets safe answers for the IPC channels its
 * renderer calls unconditionally, so those calls resolve with an empty result
 * instead of rejecting with a raw "no handler registered" error. The answers
 * are declared as data in the manifest (`fallbackIpc`: { channel: value }) and
 * registered here by core; an inactive plugin's own code is never loaded, since
 * it has not been approved or integrity-checked.
 * `inactiveIds` covers both disabled plugins and ones pending a capabilities
 * approval prompt (loadMainPlugins()'s `needsApproval`, see main.js) — both
 * need the same safe fallback while they're not actually running.
 * `plugins` is optional — pass loadMainPlugins()'s own returned `allPlugins`
 * (it already did the discoverPlugins() scan this boot) to skip a redundant
 * re-scan/re-parse of every manifest.json; omit it to have this do its own
 * discoverPlugins() call, e.g. if this is ever invoked standalone.
 * @param {string[]} inactiveIds Plugins that are not running.
 * @param {object} ipcMain Electron's `ipcMain`.
 * @param {Array<object>} [plugins] The discovery result to reuse.
 */
function registerFallbackHandlers(inactiveIds, ipcMain, plugins) {
  const inactive = new Set(inactiveIds || []);
  (plugins || discoverPlugins()).forEach((plugin) => {
    if (!inactive.has(plugin.id)) return; // active plugins register their own real handlers via activate()
    const fallbacks = plugin.fallbackIpc || {};
    Object.keys(fallbacks).forEach((channel) => {
      const value = fallbacks[channel];
      // A plugin whose activate() threw may already own some of its channels;
      // a second handler for one of those throws, so each is tried on its own.
      try { ipcMain.handle(channel, async () => JSON.parse(JSON.stringify(value))); } catch (e) { /* already registered */ }
      // The generic bridge answers with the same value (bridge.js).
      bridge.registerPluginFallback(plugin.id, channel, value);
    });
  });
}

/**
 * manifest.fallbackIpc: { "<channel>": <JSON value> }. Anything else is dropped.
 * @param {*} raw The manifest's `fallbackIpc` value.
 * @returns {object} Channel name to a JSON-copied answer.
 */
function normalizeFallbackIpc(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.keys(raw).forEach((channel) => {
    if (!channel || typeof channel !== 'string') return;
    try { out[channel] = JSON.parse(JSON.stringify(raw[channel] === undefined ? null : raw[channel])); } catch (e) { /* not serializable */ }
  });
  return out;
}

/**
 * `deps` carries accessors (not raw values) for everything main.js populates
 * inside app.whenReady() AFTER this is called — pluginMainLoadErrors,
 * pluginsNeedingApproval, activatedMediaSourceProviders, and pluginServicesRef
 * are all `let`s in main.js reassigned once loadMainPlugins() itself resolves,
 * so capturing their current (still-initial) value here instead of a getter
 * would silently freeze every one of these handlers on stale boot-time data.
 * Registers the `plugins:*` IPC handlers for the PLUGINS tab and the generic bridge.
 * @param {object} ipcMain Electron's `ipcMain`.
 * @param {object} deps Accessors for values main.js assigns after plugins load.
 * @param {Function} deps.getPluginMainLoadErrors Returns plugin id to load error.
 * @param {Function} deps.getPluginsNeedingApproval Returns plugins awaiting a capabilities approval.
 * @param {Function} deps.getActivatedMediaSourceProviders Returns providerId to plugin id.
 * @param {Function} deps.getPluginServicesRef Returns the shared plugin service registry.
 */
function registerPluginsIpc(ipcMain, deps) {
  const {
    getPluginMainLoadErrors, getPluginsNeedingApproval, getActivatedMediaSourceProviders, getPluginServicesRef,
  } = deps;

  // plugins:invoke and plugins:activity, the generic bridge (bridge.js).
  bridge.registerBridgeIpc(ipcMain);

  // See this file's own header comment for the discovery/loading model, the
  // declared-capabilities check (buildCheckedCtx above) a plugin's fs/spawn/
  // http/ipcMain access is run through, and the trust-model note (this is a
  // same-process check, not a hard sandbox — see that comment for why).
  // Enabling/disabling here only edits config.plugins.disabled — actually
  // starting/stopping a main-process plugin's activate() side effects
  // (spawned processes, registered ipcMain handlers) requires a restart,
  // which the PLUGINS setup panel says explicitly.
  ipcMain.handle('plugins:list', async () => {
    const pluginMainLoadErrors = getPluginMainLoadErrors();
    const pluginsNeedingApproval = getPluginsNeedingApproval();
    return discoverPlugins().map((p) => (
      p.error ? p : {
        ...p,
        loadError: pluginMainLoadErrors[p.id] || null,
        needsApproval: pluginsNeedingApproval.includes(p.id),
        needsIntegrityApproval: p.integrityStatus === 'unverified' || p.integrityStatus === 'modified',
      }
    ));
  });

  // Generic passthrough to any of a media-source provider's own registered
  // EXTRA service verbs — pickFolder, getFetchProgress, getLocalCachePath,
  // getDisplayName, and any plugin-invented verb (configure/signIn/status/
  // listFolders/...), reached from setup-channels.js's CHOOSE SOURCE flow and
  // a plugin's own settings-panel renderer.js. Gated by callMediaService's
  // own assertKnownProvider check, same defense-in-depth as every other
  // media-source dispatch call — but that alone isn't enough here: the four
  // RESERVED core verbs (list/probe/readRange/checkAvailable) must stay
  // unreachable through this generic door. In particular, readRange is only
  // ever meant to be called by serveFileViaPlugin (main-protocol.js), which
  // wraps it in a chunk-size cap specifically because an uncapped Range
  // crossing the plugin-process RPC boundary risks a multi-gigabyte
  // structured-clone payload — calling it directly through this passthrough
  // would bypass that cap entirely (found in review, never actually
  // exploited, but a real gap: nothing else in the dispatch chain enforces
  // the cap, only this call site's own choice of arguments does).
  const RESERVED_MEDIA_SOURCE_VERBS = new Set(['list', 'probe', 'readRange', 'checkAvailable']);
  ipcMain.handle('mediaSource:callHook', async (event, providerId, verb, args) => {
    if (RESERVED_MEDIA_SOURCE_VERBS.has(verb)) {
      throw new Error(`"${verb}" is a reserved media-source verb and can't be called via mediaSource:callHook — it's only ever invoked internally by core's own dispatch layer.`);
    }
    recordDiagnostic('plugin-capability', 'log', `${providerId} called media-source hook ${verb}`);
    // Sign-in, folder pickers and collection scans wait on a person or a slow
    // provider, well past the 20s default RPC timeout.
    const SLOW_HOOKS = new Set(['signIn', 'configure', 'listFolders', 'pickFolder', 'scanCollection']);
    return callMediaService(getPluginServicesRef(), providerId, verb, args || [], SLOW_HOOKS.has(verb) ? 6 * 60 * 1000 : undefined);
  });

  // A filtered projection of the same discoverPlugins() data plugins:list
  // already exposes — no new discovery mechanism, just narrowed to
  // {providerId, displayName, pluginId} for every mediaSource capability
  // entry belonging to a plugin that's actually activated right now
  // (activatedMediaSourceProviders, populated once at boot — see
  // loadMainPlugins()'s doc comment above). A provider a plugin merely
  // *declares* but that's disabled/errored/awaiting approval doesn't show up
  // here — the CHANNELS tab's CHOOSE SOURCE picker (setup-channels.js) should
  // never offer something it can't actually call.
  ipcMain.handle('plugins:listMediaSourceProviders', async () => {
    const activatedMediaSourceProviders = getActivatedMediaSourceProviders();
    const providers = [];
    discoverPlugins().forEach((p) => {
      if (p.error || !p.capabilities || !p.capabilities.mediaSource) return;
      p.capabilities.mediaSource.forEach((entry) => {
        if (activatedMediaSourceProviders[entry.providerId] !== p.id) return;
        providers.push({ providerId: entry.providerId, displayName: entry.displayName || entry.providerId, pluginId: p.id });
      });
    });
    return providers;
  });

  // Persists the user's approval of exactly this plugin's *current* declared
  // capabilities (setup-plugins.js's approval prompt) — keyed by a signature
  // of the capabilities themselves (capabilitiesSignature, above), not just
  // the plugin id, so a later update that adds a new port/channel/binary
  // re-prompts instead of silently inheriting a stale approval. Takes effect
  // on next launch, same "restart to activate" convention as installing or
  // enabling a plugin already uses.
  // Applied as a host command (config-host.js), so a renderer save already
  // in flight can't revert it; the returned hostUpdate lets the renderer
  // apply the same change to its own copy straight away.
  ipcMain.handle('plugins:approveCapabilities', async (event, id, signature) => {
    // The renderer only names a plugin; what gets approved is computed here from
    // the plugin's own manifest, so a compromised or buggy caller can't approve
    // a capability set the user was never shown.
    const target = typeof id === 'string' ? discoverPlugins().find((p) => !p.error && p.id === id) : null;
    if (!target) return { ok: false, error: 'Unknown plugin.' };
    if (signature !== capabilitiesSignature(target.capabilities)) {
      return { ok: false, error: 'The permissions this plugin declares changed since they were shown — reopen the PLUGINS tab and review them again.' };
    }
    const hostUpdate = await configHost.applyCommands({ type: 'plugin.setApproval', id, signature }, { source: 'plugins' });
    return { ok: true, hostUpdate };
  });

  // The undo-approval counterpart to plugins:approveCapabilities above —
  // drops the stored signature so the plugin reverts to needing a fresh
  // approval (same inactive treatment as never having approved it at all, or
  // as being disabled) until re-approved. Also takes effect on next launch.
  ipcMain.handle('plugins:revokeCapabilities', async (event, id) => {
    const hostUpdate = await configHost.applyCommands({ type: 'plugin.setApproval', id, signature: null }, { source: 'plugins' });
    return { ok: true, hostUpdate };
  });

  ipcMain.handle('plugins:approveIntegrity', async (event, id, hash) => {
    const plugin = discoverPlugins().find((entry) => !entry.error && entry.id === id);
    if (!plugin || plugin.integrityHash !== hash) {
      throw new Error('Plugin files changed again before integrity approval could be saved.');
    }
    recordPluginIntegrity(id, hash);
    return true;
  });

  // Permanently deletes a plugin's own folder (setup-plugins.js's FULLY
  // UNINSTALL action, behind its own themed danger-confirm dialog since this
  // can't be undone) — see uninstallPlugin() above for why a bundled plugin
  // refuses this. Also clears any config.plugins state referencing the
  // now-gone id so a stale disabled/approved entry doesn't linger forever.
  ipcMain.handle('plugins:uninstall', async (event, id) => {
    const result = uninstallPlugin(id);
    invalidatePluginDiscovery();
    if (result.success) {
      result.hostUpdate = await configHost.applyCommands({ type: 'plugin.forget', id }, { source: 'plugins' });
    }
    return result;
  });

  ipcMain.handle('plugins:openFolder', async () => {
    await shell.openPath(getPluginsDir());
    return true;
  });

  // opts: { zipPath, overwrite }. Without zipPath, opens the file picker
  // first (the normal first call from the renderer's INSTALL FROM ZIP…
  // button) — the response always echoes back whichever zipPath was used, so
  // if the result comes back { alreadyExists: true } the renderer can show
  // its own themed confirm dialog and call again with { zipPath, overwrite:
  // true } to actually overwrite, without re-prompting the file picker a
  // second time for the same file. Main-process code has no themed-dialog
  // access of its own, so the confirm step has to happen in the renderer.
  // Zip paths this process's own file picker returned. The renderer may echo
  // one back for the overwrite retry, but it cannot name an arbitrary file on
  // disk for the host to unpack into the plugins folder.
  const pickedZipPaths = new Set();
  ipcMain.handle('plugins:installFromZip', async (event, opts) => {
    opts = opts || {};
    let zipPath = opts.zipPath;
    if (zipPath && !pickedZipPaths.has(zipPath)) {
      return { success: false, error: 'Choose the plugin zip again with the file picker.' };
    }
    if (!zipPath) {
      const result = await showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: 'Plugin (zip)', extensions: ['zip'] }],
      });
      if (result.canceled || result.filePaths.length === 0) return { cancelled: true };
      [zipPath] = result.filePaths;
      pickedZipPaths.add(zipPath);
    }
    const installed = installPluginFromZip(zipPath, { overwrite: opts.overwrite });
    invalidatePluginDiscovery();
    // Done with this pick unless the renderer is about to ask to overwrite it.
    if (!installed.alreadyExists) pickedZipPaths.delete(zipPath);
    if (installed.success && installed.shapeChanged) {
      installed.hostUpdate = await configHost.applyCommands({ type: 'plugin.setApproval', id: installed.id, signature: null }, { source: 'plugins' });
    }
    return { zipPath, ...installed };
  });

  ipcMain.handle('plugins:setEnabled', async (event, id, enabled) => {
    const hostUpdate = await configHost.applyCommands({ type: 'plugin.setEnabled', id, enabled: !!enabled }, { source: 'plugins' });
    return { ok: true, hostUpdate };
  });
}

module.exports = {
  normalizeFallbackIpc, invalidatePluginDiscovery, getPluginsDir, ensurePluginsDir, discoverPlugins, loadMainPlugins, seedBundledPlugins, installPluginFromZip,
  uninstallPlugin, registerFallbackHandlers, recordPluginIntegrity, registerPluginsIpc,
};
