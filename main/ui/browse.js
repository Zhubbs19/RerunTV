// The disk as the RerunTV file picker sees it (docs/design/15 §5.2): the
// places list (drives, home folders, the folders channels use, recent and
// network folders) and one folder's contents, filtered to what the caller is
// picking. Main-process only, answered to the host window alone (never a LAN
// route): a person browsing their own disk, as the Windows dialog would let them.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cacheTable } = require('../util/db');
const { VIDEO_EXTENSIONS, IMAGE_EXTENSIONS, AUDIO_EXTENSIONS } = require('../media/media');

// Recent picks kept, newest first.
const RECENT_MAX = 8;
// Entries returned per page of a folder.
const PAGE_SIZE = 200;
// How long a drive may take to answer before it is left out (a sleeping network drive).
const DRIVE_TIMEOUT_MS = 1500;
// Windows clutter a person never means to pick.
const SYSTEM_NAMES = new Set(['$recycle.bin', 'system volume information', 'desktop.ini', 'thumbs.db', '$windows.~bt', '$windows.~ws', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log.tmp']);
// Characters Windows forbids in a file or folder name (control characters are
// checked separately in makeFolder).
const BAD_NAME = /[<>:"/\\|?*]/;

/**
 * The extensions (lower case, with the dot) a picker kind shows as files.
 * @param {string} kind `video`, `image`, `audio`, or anything else for "use the given list".
 * @param {string[]} [extensions] Extensions from the caller's filter, with or without the dot; `*` for any.
 * @returns {?Set<string>} The extensions, or null for any file.
 */
function extensionSet(kind, extensions) {
  if (kind === 'video') return new Set(VIDEO_EXTENSIONS);
  if (kind === 'image') return new Set(IMAGE_EXTENSIONS);
  if (kind === 'audio') return new Set(AUDIO_EXTENSIONS);
  const list = (extensions || []).map((e) => String(e).toLowerCase().replace(/^\.?/, '.'));
  if (!list.length || list.includes('.*')) return null;
  return new Set(list);
}

/**
 * The kind of file an extension is, for the row icon.
 * @param {string} name The file name.
 * @returns {string} `video`, `image`, `audio` or `file`.
 */
function fileKind(name) {
  const ext = path.extname(name).toLowerCase();
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  return 'file';
}

/**
 * Whether a name is hidden or Windows clutter.
 * @param {string} name The entry name.
 * @returns {boolean} True to leave it out unless hidden files are shown.
 */
function isHiddenName(name) {
  return name.startsWith('.') || SYSTEM_NAMES.has(name.toLowerCase());
}

/**
 * A promise that rejects after a while, to race slow disks against.
 * @param {Promise<*>} promise The work.
 * @param {number} ms The limit.
 * @returns {Promise<*>} The work's result, or a rejection at the limit.
 */
function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })])
    .finally(() => clearTimeout(timer));
}

/**
 * Whether a folder can be read, quickly.
 * @param {string} dir The folder.
 * @returns {Promise<boolean>} True when it answered in time.
 */
async function reachable(dir) {
  try {
    await withTimeout(fs.promises.access(dir, fs.constants.R_OK), DRIVE_TIMEOUT_MS);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * The parts of a path as breadcrumb steps, root first.
 * @param {string} dir An absolute folder path.
 * @returns {Array<{label: string, path: string}>} The steps.
 */
function crumbsOf(dir) {
  const steps = [];
  let at = path.resolve(dir);
  for (let i = 0; i < 64; i += 1) {
    const parent = path.dirname(at);
    const label = parent === at ? at.replace(/[\\/]+$/, '') || at : path.basename(at);
    steps.unshift({ label, path: at });
    if (parent === at) break;
    at = parent;
  }
  return steps;
}

/**
 * The browse service, bound to the userData folder (for rerun.db) and the live config.
 * @param {object} deps Dependencies.
 * @param {string} deps.userDataDir The folder holding rerun.db.
 * @param {() => object} deps.getConfig Returns the current config.
 * @param {string} [deps.platform=process.platform] The OS, for tests.
 * @param {string} [deps.home=os.homedir()] The home folder, for tests.
 * @returns {object} `{ places, list, makeFolder, remember, lastFolder, clearRecent }`.
 */
function createBrowseService({ userDataDir, getConfig, platform = process.platform, home = os.homedir() }) {
  const store = cacheTable(userDataDir, 'picker');
  // cacheTable rows come back as { at, value }.
  const read = (key) => { const row = store.get(key); return row && Array.isArray(row.value) ? row.value : []; };

  /**
   * The places column: drives, home folders, channel folders, recent and network folders, each only when it can be reached.
   * @returns {Promise<Array<{group: string, label: string, path: string}>>} The places, in display order.
   */
  async function places() {
    const out = [];
    const add = async (group, label, dir) => {
      if (!dir || out.some((p) => p.path.toLowerCase() === dir.toLowerCase())) return;
      out.push({ group, label, path: dir, pending: reachable(dir) });
    };
    if (platform === 'win32') {
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') await add('drives', `${letter}:`, `${letter}:\\`);
    } else {
      await add('drives', '/', '/');
      for (const base of ['/media', '/mnt', '/run/media']) {
        try {
          for (const name of await fs.promises.readdir(base)) await add('drives', name, path.join(base, name));
        } catch (e) { /* not there */ }
      }
    }
    await add('home', 'Home', home);
    for (const [label, name] of [['Videos', 'Videos'], ['Music', 'Music'], ['Pictures', 'Pictures'], ['Downloads', 'Downloads'], ['Desktop', 'Desktop']]) {
      await add('home', label, path.join(home, name));
    }
    const config = getConfig() || {};
    for (const ch of config.channels || []) {
      for (const folder of ch.folders || []) {
        // Folders are { source, ref }; only local ones are places on this disk.
        const dir = typeof folder === 'string' ? folder : (folder && (folder.source || 'local') === 'local' ? folder.ref : null);
        if (typeof dir === 'string' && path.isAbsolute(dir)) await add('channels', `CH ${ch.number} · ${path.basename(dir) || dir}`, dir);
      }
    }
    for (const dir of read('recent')) await add('recent', path.basename(dir) || dir, dir);
    for (const dir of read('network')) await add('network', dir, dir);
    const ok = await Promise.all(out.map((p) => p.pending));
    return out.filter((p, i) => ok[i]).map(({ group, label, path: dir }) => ({ group, label, path: dir }));
  }

  /**
   * One folder: its subfolders and the files the caller is picking, sorted and paged.
   * @param {string} dir The folder.
   * @param {object} [opts] Options.
   * @param {string} [opts.kind] The kind of file being picked (`video`, `image`, `audio`), or blank to use `extensions`.
   * @param {string[]} [opts.extensions] File extensions to show.
   * @param {boolean} [opts.showHidden=false] Include hidden and system entries.
   * @param {string} [opts.sort='name'] `name`, `date` or `size`.
   * @param {number} [opts.offset=0] First entry of the page.
   * @returns {Promise<object>} `{ dir, parent, crumbs, entries, total, offset, matching, error }`.
   */
  async function list(dir, { kind = '', extensions = [], showHidden = false, sort = 'name', offset = 0 } = {}) {
    const resolved = path.resolve(String(dir || home));
    const base = { dir: resolved, parent: path.dirname(resolved) === resolved ? null : path.dirname(resolved), crumbs: crumbsOf(resolved), entries: [], total: 0, offset: 0, matching: 0, error: null };
    let dirents;
    try {
      dirents = await fs.promises.readdir(resolved, { withFileTypes: true });
    } catch (e) {
      const reason = e.code === 'ENOENT' ? 'This folder is not there any more.' : e.code === 'EACCES' || e.code === 'EPERM' ? 'RerunTV is not allowed to open this folder.' : `This folder can't be opened (${e.code || e.message}).`;
      return { ...base, error: reason };
    }
    const wanted = extensionSet(kind, extensions);
    const entries = [];
    const chosen = dirents.filter((d) => showHidden || !isHiddenName(d.name));
    // stat in batches: a folder of thousands of files shouldn't open thousands of handles at once.
    for (let i = 0; i < chosen.length; i += 64) {
      const batch = await Promise.all(chosen.slice(i, i + 64).map(async (d) => {
        const full = path.join(resolved, d.name);
        let st;
        try { st = await fs.promises.stat(full); } catch (e) { return null; }
        const folder = st.isDirectory();
        if (!folder && !st.isFile()) return null;
        const matches = folder || !wanted || wanted.has(path.extname(d.name).toLowerCase());
        return { name: d.name, path: full, folder, kind: folder ? 'folder' : fileKind(d.name), size: folder ? 0 : st.size, modified: st.mtimeMs, matches };
      }));
      batch.forEach((e) => { if (e) entries.push(e); });
    }
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const order = sort === 'date' ? (a, b) => (b.modified - a.modified) || byName(a, b)
      : sort === 'size' ? (a, b) => (b.size - a.size) || byName(a, b)
        : byName;
    // Folders first, then the files being picked, then other files (shown but not pickable).
    const rank = (e) => (e.folder ? 0 : e.matches ? 1 : 2);
    entries.sort((a, b) => (rank(a) - rank(b)) || order(a, b));
    const start = Math.max(0, Math.min(Number(offset) || 0, entries.length));
    return {
      ...base,
      entries: entries.slice(start, start + PAGE_SIZE),
      total: entries.length,
      offset: start,
      matching: entries.filter((e) => !e.folder && e.matches).length,
    };
  }

  /**
   * Makes a new folder inside a folder.
   * @param {string} dir The parent folder.
   * @param {string} name The new folder's name.
   * @returns {Promise<{path?: string, error?: string}>} The new folder's path, or why it couldn't be made.
   */
  async function makeFolder(dir, name) {
    const clean = String(name || '').trim();
    if (!clean || clean === '.' || clean === '..' || BAD_NAME.test(clean) || [...clean].some((c) => c.charCodeAt(0) < 32) || /[. ]$/.test(clean)) return { error: 'That name can\'t be used for a folder.' };
    const full = path.join(path.resolve(String(dir)), clean);
    try {
      await fs.promises.mkdir(full);
      return { path: full };
    } catch (e) {
      return { error: e.code === 'EEXIST' ? 'There is already something with that name here.' : `The folder couldn't be made (${e.code || e.message}).` };
    }
  }

  /**
   * Remembers a pick: its folder goes to the top of the recent list, the last folder for its kind, and a network share's root into the network list.
   * @param {string} picked A picked file or folder.
   * @param {object} [opts] Options.
   * @param {boolean} [opts.folder=false] The pick is itself a folder.
   * @param {string} [opts.kind=''] The kind of pick, for "opens at the last folder".
   */
  function remember(picked, { folder = false, kind = '' } = {}) {
    if (!picked || typeof picked !== 'string') return;
    const dir = folder ? picked : path.dirname(picked);
    const recent = [dir, ...read('recent').filter((d) => d.toLowerCase() !== dir.toLowerCase())].slice(0, RECENT_MAX);
    store.set('recent', recent);
    if (kind) store.set(`last:${kind}`, [dir]);
    const unc = /^\\\\[^\\]+\\[^\\]+/.exec(dir);
    if (unc && !read('network').some((d) => d.toLowerCase() === unc[0].toLowerCase())) store.set('network', [...read('network'), unc[0]]);
  }

  /**
   * The last folder a kind of pick used.
   * @param {string} kind The pick kind.
   * @returns {?string} The folder, or null.
   */
  function lastFolder(kind) {
    return read(`last:${kind}`)[0] || null;
  }

  /**
   * Forgets the recent and network folders.
   */
  function clearRecent() {
    store.set('recent', []);
    store.set('network', []);
  }

  return { places, list, makeFolder, remember, lastFolder, clearRecent };
}

module.exports = { createBrowseService, extensionSet, fileKind, isHiddenName, crumbsOf, PAGE_SIZE, RECENT_MAX };
