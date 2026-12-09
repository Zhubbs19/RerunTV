// The library's host-side API (docs/design/07). One object, called the same
// way from the Electron window (IPC `library:call`) and from a paired LAN
// control panel (`POST /api/control/library/<method>`), so there is one set of
// rules rather than two.
//
// Nothing here moves, renames or deletes a media file. Scanning READS — a
// directory listing, a stat, and the first megabyte of files whose stat moved.
// "Moving a root" is text: the person moved the files themselves and is telling
// the library where they went.
//
// Electron-free: storage directory, listers and fingerprinting are injected.
const fs = require('fs');
const path = require('path');
const { createLibraryStore } = require('./store');
const { atomicWriteFileSync } = require('../util/atomic-write');
const { scanRoot, applyScan, describeScan } = require('./scan');
const identity = require('./identity');
const { planMigration, finalizeMigration } = require('./migrate');
const { createLocalMetadataReader } = require('./local-metadata');
const { createBreakDetectService } = require('../media/breakdetect');
const { createFingerprintService, packCodes, runFrameHashes } = require('../media/fingerprint');
const showMemory = require('./show-memory');
const recordings = require('./recordings');
const { runDetect, runProbe } = require('../media/breakdetect');
const { cacheTable } = require('../util/db');
const ocr = require('./ocr');

// One readLocalMetadata call reads at most this many files. The caller sends a
// folder's worth at a time, which is also what the reader's "a title shared
// by several files is a collection name" rule needs to see.
const MAX_METADATA_REFS = 500;
// Most episodes matched against each other in one call (a long series is matched by season).
const MAX_SERIES_MATCH = 400;
// At most this many short pieces of one recording are looked at by their picture (station memory).
const MAX_PICTURE_PIECES = 80;

// A scan walks a whole root before it reads anything, and stops early rather
// than reading an unexpectedly enormous tree. A root is normally one show or
// movie folder; hitting this means somebody pointed a root at a whole drive,
// which should be a deliberate choice (`maxFiles` raises it), not an accident.
const DEFAULT_MAX_SCAN_FILES = 5000;

// Methods a LAN control panel may call. Everything that rewrites the whole
// library, or all of config at once, stays on the host window.
const REMOTE_METHODS = new Set([
  'status', 'getIndex', 'scanRoot', 'applyItemUpdates', 'saveQuery', 'removeQuery', 'savePreset', 'removePreset', 'resolveReview', 'lastScan',
]);

/**
 * Lists a local root's files with the given extensions, depth first, skipping dot entries and `_originals_backup`.
 * @param {string} root The root folder.
 * @param {Set<string>} extensions Lowercase extensions to keep.
 * @param {number} maxFiles Stop after this many files.
 * @returns {object} `{ entries, truncated }`; entries are `{ ref, size, mtimeMs }`, sorted by ref.
 */
function walkLocal(root, extensions, maxFiles) {
  const out = [];
  let truncated = false;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '_originals_backup') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { stack.push(full); continue; }
      if (!entry.isFile() || !extensions.has(path.extname(entry.name).toLowerCase())) continue;
      if (out.length >= maxFiles) { truncated = true; break; }
      try {
        const stat = fs.statSync(full);
        out.push({ ref: full, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch (e) { /* vanished between listing and stat */ }
    }
    if (truncated) break;
  }
  return { entries: out.sort((a, b) => a.ref.localeCompare(b.ref)), truncated };
}

/**
 * Same walk as walkLocal without blocking the main thread: a large library
 * on a slow or network drive can take many seconds to list, and every IPC and
 * LAN request shares that thread. It yields between directories and files.
 * @param {string} root The root folder.
 * @param {Set<string>} extensions Lowercase extensions to keep.
 * @param {number} maxFiles Stop after this many files.
 * @returns {Promise<object>} `{ entries, truncated }`, as `walkLocal` returns.
 */
async function walkLocalAsync(root, extensions, maxFiles) {
  const out = [];
  let truncated = false;
  const stack = [root];
  while (stack.length && !truncated) {
    const dir = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '_originals_backup') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { stack.push(full); continue; }
      if (!entry.isFile() || !extensions.has(path.extname(entry.name).toLowerCase())) continue;
      if (out.length >= maxFiles) { truncated = true; break; }
      try {
        const stat = await fs.promises.stat(full);
        out.push({ ref: full, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch (e) { /* vanished between listing and stat */ }
    }
  }
  return { entries: out.sort((a, b) => a.ref.localeCompare(b.ref)), truncated };
}

/**
 * Creates the library service: the store plus the scan, migration, query, preset, review and local-metadata methods, behind one `call(method, payload, { remote })` entry point.
 * @param {object} opts Options.
 * @param {string} opts.dir The library folder (scan log, metadata caches).
 * @param {string} [opts.dbDir=opts.dir] Folder holding rerun.db.
 * @param {Set<string>} opts.videoExtensions Lowercase video extensions a scan keeps.
 * @param {?Function} [opts.listProvider=null] Lists a provider root's files.
 * @param {Function} [opts.getFfmpegPath] Returns the ffmpeg path, or null.
 * @param {Function} [opts.now] Clock in ms.
 * @param {number} [opts.maxScanFiles=DEFAULT_MAX_SCAN_FILES] Default file cap per scan.
 * @param {?object} [opts.metadataReader=null] Local metadata reader override (tests).
 * @param {?object} [opts.breakDetector=null] Break detection service override (tests).
 * @param {?object} [opts.fingerprinter=null] Fingerprint service override (tests).
 * @param {?Function} [opts.fork=null] Electron's `utilityProcess.fork`, for matching a series in its own process.
 * @param {?Function} [opts.frameHasher=null] Frame hashes of a stretch of a file (tests); default runFrameHashes.
 * @param {?object} [opts.recordingReader=null] `{ pass(ref), header(ref) }` for recordings (tests); default
 *   breakdetect's black-and-silence pass and header read.
 * @returns {object} `{ call, api, store, REMOTE_METHODS }`.
 */
function createLibraryService({
  dir,
  dbDir = dir,            // where rerun.db lives (userData in the app)
  videoExtensions,
  listProvider = null,     // async (root) -> [{ ref, etag?, size? }]
  getFfmpegPath = () => null,
  now = () => Date.now(),
  maxScanFiles = DEFAULT_MAX_SCAN_FILES,
  metadataReader = null,
  breakDetector = null,
  fingerprinter = null,
  fork = null,
  frameHasher = null,
  recordingReader = null,
}) {
  const store = createLibraryStore({ dir, dbDir, now });
  const localMetadata = metadataReader || createLocalMetadataReader({ dir, getFfmpegPath, now });
  const breakDetect = breakDetector || createBreakDetectService({ dir, getFfmpegPath, now });
  // Audio fingerprints for matching a series' episodes (docs/design/20 C11), cached in rerun.db.
  const prints = fingerprinter || createFingerprintService({ cache: cacheTable(dbDir, 'fingerprint', { maxEntries: 20000 }), getFfmpegPath, fork });
  // Frame hashes for show memory's picture signature (main/media/fingerprint.js runFrameHashes).
  // A recording's black-and-silence pass and its header (picture width), cached by path, size and time.
  const readRecording = recordingReader || {
    pass: (ref) => { const ff = getFfmpegPath(); return ff ? runDetect(ff, ref) : Promise.resolve(null); },
    header: (ref) => { const ff = getFfmpegPath(); return ff ? runProbe(ff, ref) : Promise.resolve(null); },
  };
  const recordingCache = recordingReader ? null : cacheTable(dbDir, 'recording-pass', { maxEntries: 2000 });
  const hashFrames = frameHasher || ((ref, startS, durS, fps = 1) => {
    const ffmpegPath = getFfmpegPath();
    return ffmpegPath ? runFrameHashes(ffmpegPath, ref, startS, durS, fps) : Promise.resolve(null);
  });
  const scanLogPath = path.join(dir, 'last-scan.json');
  const isLocalVideo = (ref) => typeof ref === 'string' && path.isAbsolute(ref) && !ref.startsWith('mediasource:')
    && videoExtensions.has(path.extname(ref).toLowerCase());
  let lastScanReports = {};
  try { lastScanReports = JSON.parse(fs.readFileSync(scanLogPath, 'utf-8')); } catch (e) { lastScanReports = {}; }
  let scanning = null;

  function persistScanLog() {
    fs.mkdirSync(dir, { recursive: true });
    atomicWriteFileSync(scanLogPath, JSON.stringify(lastScanReports, null, 2), { encoding: 'utf-8' });
  }

  const api = {
    status() {
      const stats = store.stats();
      return {
        built: stats.items > 0,
        stats,
        roots: store.load().roots,
        orphaned: store.orphanedItems().length,
        loadError: store.lastLoadError(),
        // 'sqlite', or 'json' if this session fell back to library/index.json.
        storage: store.backend(),
        scanning: scanning ? { root: scanning.rootId, done: scanning.done, total: scanning.total } : null,
        generation: store.generation(),
      };
    },

    getIndex() {
      return store.load();
    },

    lastScan({ rootId } = {}) {
      return rootId ? lastScanReports[rootId] || null : lastScanReports;
    },

    // Plans the migration from the host's own config. The caller verifies each
    // channel with diffSchedules before committing; see migrate.js.
    planMigration({ config }) {
      if (!config || !Array.isArray(config.channels)) throw new Error('A config with channels is required.');
      return planMigration(config, { now });
    },

    // Keeps only the channels the caller verified as identical (migrate.js).
    // Here rather than in the renderer because migrate.js is CommonJS; it is
    // pure, so this writes nothing.
    finalizeMigration({ original, plan, verdicts }) {
      if (!original || !Array.isArray(original.channels)) throw new Error('The config the plan was made from is required.');
      if (!plan || !plan.config || !plan.index) throw new Error('A migration plan is required.');
      return finalizeMigration(original, plan, verdicts || {});
    },

    // Saves a finalized migration's index. Refuses to overwrite a library that
    // already has items unless told to — a second build must not silently drop
    // tags and review decisions made since the first.
    commitMigration({ index, replace = false }) {
      if (!index || typeof index !== 'object') throw new Error('An index is required.');
      if (store.stats().items > 0 && !replace) throw new Error('The library is already built. Rebuilding it would discard tags and review decisions.');
      const current = store.load();
      current.roots = index.roots || [];
      Object.keys(current.items).forEach((id) => { delete current.items[id]; });
      Object.values(index.items || {}).forEach((item) => {
        Object.defineProperty(current.items, item.id, { value: item, enumerable: true, configurable: true, writable: true });
      });
      store.save();
      return store.stats();
    },

    async scanRoot({ rootId, maxFiles = maxScanFiles }) {
      const root = store.getRoot(rootId);
      if (!root) throw new Error('That root is not in the library.');
      if (scanning) throw new Error('A scan is already running.');
      scanning = { rootId, done: 0, total: 0 };
      try {
        let list;
        let fingerprint;
        let truncated = false;
        if (root.kind === 'provider') {
          if (!listProvider) throw new Error('This provider cannot be listed from here yet.');
          const listed = await listProvider(root);
          list = async () => listed.map((entry) => ({ ref: entry.ref, size: entry.size ?? null, mtimeMs: null }));
          const byRef = new Map(listed.map((entry) => [entry.ref, entry]));
          fingerprint = async (ref) => identity.fingerprintProvider({ id: root.source, etag: (byRef.get(ref) || {}).etag, size: (byRef.get(ref) || {}).size });
        } else {
          if (!fs.existsSync(root.ref)) throw new Error(`${root.ref} is not reachable. Is the drive connected?`);
          const walked = await walkLocalAsync(root.ref, videoExtensions, maxFiles);
          truncated = walked.truncated;
          if (truncated) {
            // Refuse rather than scan part of it: a partial scan cannot tell
            // "not read yet" from "gone", and reading an entire drive's worth of
            // first megabytes should be a choice somebody made on purpose.
            throw new Error(`${root.ref} has more than ${maxFiles} media files. Scan a smaller folder, or raise the limit deliberately.`);
          }
          list = async () => walked.entries;
          fingerprint = identity.fingerprintLocal;
        }
        const report = await scanRoot({
          store,
          root,
          list,
          fingerprint,
          onProgress: (p) => { scanning.done = p.done; scanning.total = p.total; },
        });
        const applied = applyScan(store, report, { now });
        // Adopted and refreshed fingerprints are stored by applyScan; a
        // `same` reached through adoption carries its fingerprint too.
        store.save();
        const summary = {
          rootId,
          ref: root.ref,
          at: now(),
          text: describeScan(report),
          applied,
          review: {
            ambiguous: report.ambiguous,
            replaced: report.replaced,
          },
          missing: report.missing,
          errors: report.errors,
          // Items added without a duration — durations are probed by a client
          // that can decode (the renderer), then sent back through
          // applyItemUpdates.
          needsDuration: report.added.filter((entry) => !(entry.duration > 0)).map((entry) => entry.item),
          // Every item this scan added, for the importer's folder watch (docs/design/20 C12).
          addedItems: report.added.map((entry) => entry.item).filter(Boolean),
        };
        lastScanReports[rootId] = summary;
        persistScanLog();
        return summary;
      } finally {
        scanning = null;
      }
    },

    // Writes item fields: accepted tagging suggestions, probed durations,
    // hand edits, and `local` — what the file's .nfo files and tags said
    // (readLocalMetadata), kept as evidence for REVIEW, and `tmdb`/`tvmaze`/
    // `poster`, details shared from a playlist entry. Only known fields: ids, refs and
    // fingerprints are identity and are never set this way. A field named in
    // an update's `onlyIfEmpty` is written only where the item has none.
    applyItemUpdates({ updates }) {
      const allowed = new Set(['title', 'tags', 'facets', 'kind', 'series', 'rating', 'description', 'duration', 'provenance', 'local', 'tmdb', 'tvmaze', 'poster', 'breakMarks', 'creditsFound']);
      const empty = (value) => value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
      let changed = 0;
      (updates || []).forEach(({ id, fields, onlyIfEmpty = [] }) => {
        const item = store.getItem(id);
        if (!item || !fields) return;
        const clean = {};
        Object.keys(fields).forEach((key) => {
          if (!allowed.has(key)) return;
          if (Array.isArray(onlyIfEmpty) && onlyIfEmpty.includes(key) && !empty(item[key])) return;
          clean[key] = fields[key];
        });
        if (!Object.keys(clean).length) return;
        store.updateItem(id, clean);
        changed += 1;
      });
      if (changed) store.save();
      return { changed };
    },

    saveQuery({ id = null, name, where, order = 'series' }) {
      if (!name || !String(name).trim()) throw new Error('A saved query needs a name.');
      if (!where || typeof where !== 'object' || Array.isArray(where) || !Object.keys(where).length) {
        throw new Error('A saved query needs at least one condition.');
      }
      const saved = store.upsertQuery(id, { name: String(name).trim(), where, order, updatedAt: now() });
      store.save();
      return saved;
    },

    removeQuery({ id }) {
      const removed = store.removeQuery(id);
      if (removed) store.save();
      return { removed };
    },

    // A channel preset (docs/design/08), saved whole. The structural checks
    // here are the ones the host can make without the renderer's validator:
    // enough to keep a malformed save from poisoning the index for every
    // later reader.
    savePreset({ preset }) {
      if (!preset || typeof preset !== 'object' || Array.isArray(preset)) throw new Error('A preset is required.');
      if (preset.templateVersion !== 1) throw new Error('This preset version is not supported.');
      if (!preset.id || !String(preset.id).trim()) throw new Error('A preset needs an id.');
      if (!preset.name || !String(preset.name).trim()) throw new Error('A preset needs a name.');
      if (!preset.slots || typeof preset.slots !== 'object' || !Object.keys(preset.slots).length) throw new Error('A preset needs at least one slot.');
      if (!preset.channel || typeof preset.channel !== 'object') throw new Error('A preset needs channel settings.');
      if (JSON.stringify(preset).length > 256 * 1024) throw new Error('That preset is too large to save.');
      const saved = store.upsertPreset({ ...preset, name: String(preset.name).trim(), updatedAt: now() });
      store.save();
      return saved;
    },

    removePreset({ id }) {
      const removed = store.removePreset(id);
      if (removed) store.save();
      return { removed };
    },

    // A person's decision about a review entry from the last scan.
    //   ambiguous: { kind: 'ambiguous', ref, itemId }  — this file IS that item
    //   replaced:  { kind: 'replaced', itemId, keep }   — keep the old metadata
    //              for the new content, or catalogue the new content separately
    // Returns the items whose duration is now unknown or stale, for the caller
    // to probe exactly as it does after a scan.
    resolveReview({ rootId, kind, ref, itemId, keep = false, fingerprint = null }) {
      const report = lastScanReports[rootId];
      if (!report) throw new Error('There is no scan to review for that root.');
      const needsDuration = [];
      if (kind === 'ambiguous') {
        const entry = report.review.ambiguous.find((e) => e.ref === ref);
        if (!entry || !entry.items.includes(itemId)) throw new Error('That choice is not one the scan offered.');
        store.updateItem(itemId, { ref, movedAt: now() });
        report.review.ambiguous = report.review.ambiguous.filter((e) => e !== entry);
      } else if (kind === 'replaced') {
        const entry = report.review.replaced.find((e) => e.item === itemId);
        if (!entry) throw new Error('That item is not waiting for review.');
        if (keep) {
          // Same metadata, different bytes: a re-encode can change the length.
          store.updateItem(itemId, { fingerprint: entry.fingerprint || fingerprint });
          needsDuration.push(itemId);
        } else {
          // The old item keeps its metadata but no longer claims this file
          // (`detached`, so scans stop matching it); the new content is
          // catalogued fresh with nothing inherited.
          store.updateItem(itemId, { detached: true, detachedAt: now() });
          const fresh = store.addItem({ ref: entry.ref, root: rootId, fingerprint: entry.fingerprint, duration: null, provenance: {} });
          needsDuration.push(fresh.id);
        }
        report.review.replaced = report.review.replaced.filter((e) => e !== entry);
      } else {
        throw new Error(`Unknown review kind "${kind}".`);
      }
      store.save();
      persistScanLog();
      return { remaining: report.review.ambiguous.length + report.review.replaced.length, needsDuration };
    },

    // A folder becomes a library location (the importer's step 1, docs/design/20 C12). An existing
    // location with the same path is returned as it is. Host-only: it names a path on this computer.
    addRoot({ ref, label = null, watch = null }) {
      if (typeof ref !== 'string' || !path.isAbsolute(ref) || ref.startsWith('mediasource:')) throw new Error('A folder on this computer is required.');
      let st;
      try { st = fs.statSync(ref); } catch (e) { st = null; }
      if (!st || !st.isDirectory()) throw new Error(`${ref} is not a folder that can be read.`);
      const root = store.addRoot({ ref, kind: 'local', label: label ? String(label).slice(0, 120) : null, watch: watch == null ? null : !!watch });
      store.save();
      return root;
    },

    // Forgets a location. Items stay (store.removeRoot's own doc: a root is
    // often removed because a drive is unplugged, and dropping every item
    // would throw away tags and review decisions over that) — the caller
    // decides separately whether to also removeItem() each now-orphaned one.
    removeRoot({ id }) {
      if (!id) throw new Error('A location id is required.');
      const removed = store.removeRoot(id);
      if (removed) store.save();
      return { removed, orphaned: store.orphanedItems().length };
    },

    // Forgets one catalogue item and its tags/review history. Never touches
    // any channel's materialized `files` (C6) — a channel that already
    // played this item keeps its own path/duration entry exactly as it was;
    // only a later rematerialize (a previewed, undoable command) would stop
    // offering it as a candidate.
    removeItem({ id }) {
      if (!id) throw new Error('An item id is required.');
      const removed = store.removeItem(id);
      if (removed) store.save();
      return { removed };
    },

    // What .nfo sidecars and container tags say about local media files
    // (local-metadata.js). Reads only: suggestions come back with the file
    // each field came from, and the caller fills empty fields. Local paths
    // with a media extension only; a provider ref has no sidecars to read.
    // Host-only, like everything that reads arbitrary paths.
    async readLocalMetadata({ refs, nfo = true, tags = true }) {
      if (!Array.isArray(refs)) throw new Error('A list of files is required.');
      if (refs.length > MAX_METADATA_REFS) throw new Error(`Read at most ${MAX_METADATA_REFS} files at a time.`);
      const readable = refs.filter((ref) => typeof ref === 'string' && path.isAbsolute(ref) && !ref.startsWith('mediasource:')
        && videoExtensions.has(path.extname(ref).toLowerCase()));
      const { results, tagsAvailable } = await localMetadata.read(readable, { nfo: !!nfo, tags: !!tags });
      return { results, tagsAvailable, skipped: refs.length - readable.length };
    },

    // The fades to black in one local media file (main/media/breakdetect.js):
    // { marks: [{ at, strength }], duration } or { marks: null } when ffmpeg is
    // missing or the file can't be read. One file per call, because a pass
    // decodes the whole file (20-50 s for an episode); the caller loops and
    // shows progress. Host-only, like every call that reads arbitrary paths.
    async detectBreakMarks({ ref, textCredits = false }) {
      if (!isLocalVideo(ref)) throw new Error('A local video file is required.');
      if (!breakDetect.available()) return { marks: null, available: false };
      const result = await breakDetect.detect(ref, { textCredits: !!textCredits });
      return result ? { ...result, available: true } : { marks: null, available: true };
    },

    // An audio fingerprint of one local media file, for matching a series (main/media/fingerprint.js):
    // decoded once and cached; { duration, cached, none } or { available: false } without ffmpeg.
    async fingerprintFile({ ref }) {
      if (!isLocalVideo(ref)) throw new Error('A local video file is required.');
      if (!prints.available()) return { available: false };
      const result = await prints.fingerprint(ref);
      return { available: true, ...(result || { none: true }) };
    },

    // Matches the episodes of one series (in episode order, fingerprinted first) against each other:
    // { results: { [ref]: { marks, partners } }, missing }. Host-only, like the reads above.
    async matchSeries({ entries }) {
      if (!Array.isArray(entries) || entries.length > MAX_SERIES_MATCH) throw new Error(`Match at most ${MAX_SERIES_MATCH} episodes at a time.`);
      const list = entries.filter((e) => e && isLocalVideo(e.ref))
        .map((e) => ({ ref: e.ref, contentEndS: Number(e.contentEndS) > 0 ? Number(e.contentEndS) : null }));
      return prints.matchSeries(list);
    },

    // ---------- Show memory (docs/design/20 C12.1, main/library/show-memory.js) ----------

    // What each remembered show knows, without its signatures.
    listShows() {
      return Object.values(store.load().shows || {}).map(showMemory.summarize).sort((a, b) => a.name.localeCompare(b.name));
    },

    // Learns (or grows) each show from its confirmed episodes: fingerprints them (cached), compares them
    // for the title sequence and credits, and keeps the signatures, each episode's print and the usual
    // marks. Host-only: it reads files.
    async learnShows({ shows }) {
      if (!Array.isArray(shows)) throw new Error('A list of shows is required.');
      if (!prints.available()) return { available: false, learned: [] };
      const learned = [];
      for (const show of shows.slice(0, 50)) {
        const name = String(show && show.name || '').trim();
        const entries = (show && Array.isArray(show.entries) ? show.entries : []).filter((e) => e && isLocalVideo(e.ref)).slice(0, MAX_SERIES_MATCH);
        if (!name || !entries.length) continue;
        // eslint-disable-next-line no-await-in-loop -- one decode at a time
        for (const e of entries) await prints.fingerprint(e.ref);
        // eslint-disable-next-line no-await-in-loop -- one series at a time
        const matched = entries.length >= 2 ? await prints.matchSeries(entries.map((e) => ({ ref: e.ref }))) : { results: {} };
        const episodes = [];
        for (const e of entries) {
          // eslint-disable-next-line no-await-in-loop -- read from the cache, in order
          const fp = await prints.codesOf(e.ref);
          if (!fp) continue;
          const hit = matched.results[e.ref];
          episodes.push({ ref: e.ref, codes: fp.codes, duration: fp.duration, marks: hit ? hit.marks : null, season: e.season, episode: e.episode, title: e.title, stories: Array.isArray(e.stories) ? e.stories : null });
        }
        if (!episodes.length) continue;
        const id = showMemory.profileIdOf(name);
        const previous = (store.load().shows || {})[id] || null;
        let profile = showMemory.buildProfile({ name, episodes, previous, now: now() });
        // The title sequence's picture, from the episode whose intro was found most surely.
        if (!profile.picture) {
          const best = episodes.filter((ep) => ep.marks && ep.marks.intro).sort((a, b) => (b.marks.intro.confidence || 0) - (a.marks.intro.confidence || 0))[0];
          if (best) {
            // eslint-disable-next-line no-await-in-loop -- one read at a time
            const frames = await hashFrames(best.ref, best.marks.intro.startS, Math.min(90, best.marks.intro.endS - best.marks.intro.startS));
            if (frames && frames.length) profile = { ...profile, picture: { intro: frames } };
          }
        }
        // Each story's title card, as pictures, so a copy with other sound is still known by its card.
        const cardsByFile = new Map();
        for (const ep of episodes) {
          const windows = showMemory.cardWindows(ep.marks);
          if (!windows.length) continue;
          const cards = [];
          for (const w of windows) {
            // eslint-disable-next-line no-await-in-loop -- one read at a time
            cards[w.story] = await hashFrames(ep.ref, w.startS, w.durS, showMemory.CARD_FPS);
          }
          cardsByFile.set(path.basename(ep.ref), cards);
        }
        profile = showMemory.withCards(profile, cardsByFile);
        store.upsertShow(profile);
        learned.push(showMemory.summarize(profile));
      }
      if (learned.length) store.save();
      return { available: true, learned };
    },

    // Recognises files against the remembered shows (fingerprinting each one, cached): which show, and
    // which episode when its sound matches a known one. Host-only: it reads files.
    async recognizeFiles({ refs }) {
      if (!Array.isArray(refs)) throw new Error('A list of files is required.');
      const profiles = Object.values(store.load().shows || {});
      if (!profiles.length) return { results: {}, profiles: 0 };
      if (!prints.available()) return { results: {}, profiles: profiles.length, available: false };
      const results = {};
      for (const ref of refs.filter(isLocalVideo).slice(0, MAX_METADATA_REFS)) {
        // eslint-disable-next-line no-await-in-loop -- one decode at a time
        await prints.fingerprint(ref);
        // eslint-disable-next-line no-await-in-loop -- read from the cache, in order
        const fp = await prints.codesOf(ref);
        let hit = showMemory.recognize(profiles, { ref, codes: fp ? fp.codes : null, duration: fp ? fp.duration : 0 });
        // Nothing by sound (or only its folder): look for a title sequence in its first ten minutes' picture.
        if ((!hit || hit.how === 'folder') && profiles.some((p) => p.picture && p.picture.intro && p.picture.intro.length)) {
          // eslint-disable-next-line no-await-in-loop -- one read at a time
          // Two a second, so each of the signature's frames has one close to it in time.
          const frames = await hashFrames(ref, 0, 600, 2);
          if (frames && frames.length) hit = showMemory.recognize(profiles, { ref, codes: fp ? fp.codes : null, duration: fp ? fp.duration : 0, frames }) || hit;
        }
        // The show is known but not the episode (a copy with other sound, a new rip): a known story's title
        // card in the picture names it.
        if (hit && hit.how !== 'episode') {
          const profile = profiles.find((p) => p.id === hit.profileId);
          if (profile && (profile.episodes || []).some((ep) => ep.cards && ep.cards.length)) {
            for (const w of showMemory.cardSearchWindows(profile, hit.storyAtS)) {
              // eslint-disable-next-line no-await-in-loop -- one read at a time
              const frames = await hashFrames(ref, w.startS, w.durS, showMemory.CARD_FPS);
              const card = showMemory.matchCard(profile, frames, w.story);
              if (!card) continue;
              if (w.story === 0) hit = { ...hit, how: 'card', confidence: Math.max(hit.confidence, 0.9), season: card.season, episode: card.episode, title: card.title };
              else hit = { ...hit, story2: { season: card.season, episode: card.episode, title: card.title } };
            }
          }
        }
        results[ref] = hit;
        // eslint-disable-next-line no-await-in-loop -- let other calls through between files
        await new Promise((r) => setImmediate(r));
      }
      return { results, profiles: profiles.length };
    },

    // Where each file's second story starts, for a series whose files hold two (C12.1): fingerprints
    // them (cached) and compares them; { results: { [ref]: { atS, confidence } | null } }. Host-only.
    async findStories({ refs }) {
      if (!Array.isArray(refs)) throw new Error('A list of files is required.');
      if (!prints.available()) return { available: false, results: {} };
      const list = refs.filter(isLocalVideo).slice(0, MAX_SERIES_MATCH);
      // eslint-disable-next-line no-await-in-loop -- one decode at a time
      for (const ref of list) await prints.fingerprint(ref);
      const matched = list.length >= 2 ? await prints.matchSeries(list.map((ref) => ({ ref }))) : { results: {} };
      const results = {};
      list.forEach((ref) => {
        const story = matched.results[ref] && matched.results[ref].marks && matched.results[ref].marks.story2;
        results[ref] = story ? { atS: story.atS, confidence: story.confidence } : null;
      });
      return { available: true, results };
    },

    // Everything one show remembers, for its page (no signatures).
    getShow({ id }) {
      const profile = (store.load().shows || {})[id];
      if (!profile) throw new Error('That show is not remembered.');
      return showMemory.details(profile);
    },

    // The names somebody mapped to a show ("call it this"), for the importer.
    showRenames() {
      return showMemory.renamesOf(Object.values(store.load().shows || {}));
    },

    // Keeps a correction on a show (C12.1): { kind: 'not', ref } refuses a file (by its sound, so a
    // renamed copy is refused too), { kind: 'name', from } maps a name to the show. Host-only.
    async correctShow({ id = null, name = null, kind, ref = null, from = null }) {
      let profile = (store.load().shows || {})[id || showMemory.profileIdOf(name)];
      if (!profile) throw new Error('That show is not remembered.');
      if (kind === 'name') {
        if (!from || typeof from !== 'string') throw new Error('A name is required.');
        profile = showMemory.addCorrection(profile, { kind: 'name', from }, now());
      } else if (kind === 'not') {
        if (!isLocalVideo(ref)) throw new Error('A local video file is required.');
        await prints.fingerprint(ref);
        const fp = await prints.codesOf(ref);
        let print = null;
        if (fp) {
          const at = Math.round(fp.duration * 0.4 * 10);
          const slice = fp.codes.slice(at, at + 300);
          if (slice.length) print = packCodes(slice);
        }
        profile = showMemory.addCorrection(profile, { kind: 'not', file: path.basename(ref), durationS: fp ? fp.duration : 0, print }, now());
      } else {
        throw new Error('Unknown correction.');
      }
      store.upsertShow(profile);
      store.save();
      return showMemory.summarize(profile);
    },

    // What comparing a few episodes of a show finds, to start teaching it: the marks of each file.
    // Host-only: it reads files.
    async sampleShow({ refs }) {
      if (!Array.isArray(refs)) throw new Error('A list of files is required.');
      if (!prints.available()) return { available: false, results: {} };
      const list = refs.filter(isLocalVideo).slice(0, 8);
      // eslint-disable-next-line no-await-in-loop -- one decode at a time
      for (const ref of list) await prints.fingerprint(ref);
      const matched = list.length >= 2 ? await prints.matchSeries(list.map((ref) => ({ ref }))) : { results: {} };
      const results = {};
      for (const ref of list) {
        // eslint-disable-next-line no-await-in-loop -- read from the cache, in order
        const fp = await prints.codesOf(ref);
        const hit = matched.results[ref];
        results[ref] = { duration: fp ? fp.duration : 0, marks: hit ? hit.marks : {} };
      }
      return { available: true, results };
    },

    // Teaches a show from one episode somebody checked (C12.1): learns the show from its episodes if it
    // isn't remembered, takes the signatures from the confirmed stretches of `ref`, then lists the
    // other files that don't match the pattern, with the reason. Host-only: it reads files.
    async teachShow({ name, ref, marks, entries = [] }) {
      const showName = String(name || '').trim();
      if (!showName || !isLocalVideo(ref)) throw new Error('A show name and one of its files are required.');
      if (!prints.available()) return { available: false };
      const id = showMemory.profileIdOf(showName);
      // Learned from the confirmed file alone first; the others join only if they match it (below).
      if (!(store.load().shows || {})[id]) await api.learnShows({ shows: [{ name: showName, entries: [{ ref }] }] });
      const profile = (store.load().shows || {})[id] || showMemory.buildProfile({ name: showName, episodes: [], now: now() });
      await prints.fingerprint(ref);
      const fp = await prints.codesOf(ref);
      if (!fp) throw new Error('That file has no sound to learn from.');
      const m = marks || {};
      const frames = m.intro && m.intro.endS > m.intro.startS ? await hashFrames(ref, m.intro.startS, Math.min(90, m.intro.endS - m.intro.startS)) : null;
      const taught = showMemory.teach(profile, { ref, codes: fp.codes, duration: fp.duration, marks: m, frames }, now());
      store.upsertShow(taught);
      store.save();
      // The rest of the show's files, against what was confirmed: the ones that don't match, and why.
      const mismatches = [];
      const matching = [];
      for (const e of entries.filter((x) => x && x.ref && x.ref !== ref && isLocalVideo(x.ref)).slice(0, MAX_SERIES_MATCH)) {
        // eslint-disable-next-line no-await-in-loop -- one decode at a time
        await prints.fingerprint(e.ref);
        // eslint-disable-next-line no-await-in-loop -- read from the cache, in order
        const other = await prints.codesOf(e.ref);
        const hit = showMemory.recognize([taught], { ref: e.ref, codes: other ? other.codes : null, duration: other ? other.duration : 0 });
        let reason = null;
        if (!other) reason = 'no sound could be read';
        else if (!hit || hit.how === 'folder') reason = 'no title sequence or credits music found';
        else if (taught.shape && taught.shape.storiesPerFile === 2 && !(hit.storyAtS > 0)) reason = 'no second story found';
        else if (taught.shape && taught.shape.typicalLengthS && Math.abs(other.duration - taught.shape.typicalLengthS) > taught.shape.typicalLengthS * 0.35) {
          reason = `length ${Math.round(other.duration / 60)} min, expected about ${Math.round(taught.shape.typicalLengthS / 60)}`;
        }
        if (reason) mismatches.push({ ref: e.ref, reason });
        else matching.push({ ref: e.ref, season: e.season, episode: e.episode, title: e.title });
      }
      // The files that fit join the show's known episodes; what was taught stays as taught.
      if (matching.length) await api.learnShows({ shows: [{ name: showName, entries: [{ ref }, ...matching] }] });
      const final = (store.load().shows || {})[id] || taught;
      return { available: true, show: showMemory.summarize(final), mismatches };
    },

    // ---------- Recordings and ad memory (docs/design/20 C13, main/library/recordings.js) ----------

    // A recording's pieces, each recognised as far as it can be: ads and bumpers by ad memory (`ad`, with
    // `how` same/version and `better` when this copy is sharper), program pieces by show memory (`show`),
    // and the acts of one episode grouped (`episode`, `act`). A short piece no sound matched is looked at by
    // its picture against the bumpers station memory keeps pictures of (`how: 'picture'`); an ad-length one
    // that plays a remembered show's music or sound is a promo for it (`promoFor`). Host-only: it reads the
    // whole file once.
    async findPieces({ ref }) {
      if (!isLocalVideo(ref)) throw new Error('A local video file is required.');
      if (!prints.available()) return { available: false };
      const st = fs.statSync(ref);
      const key = `${ref}|${st.size}|${st.mtimeMs}`;
      let pass;
      let width;
      const hit = recordingCache && recordingCache.get(ref);
      if (hit && hit.value && hit.value.key === key) ({ pass, width } = hit.value);
      else {
        pass = await readRecording.pass(ref);
        if (!pass) return { available: true, pieces: [], recording: false };
        width = recordings.widthFromHeader(await readRecording.header(ref));
        if (recordingCache) recordingCache.set(ref, { key, pass, width });
      }
      let pieces = recordings.piecesFromPass(pass);
      await prints.fingerprint(ref);
      const fp = await prints.codesOf(ref);
      const ads = Object.values(store.load().ads || {});
      const profiles = Object.values(store.load().shows || {});
      if (fp) {
        pieces = pieces.map((p) => {
          const codes = fp.codes.slice(Math.round(p.startS * 10), Math.round(p.endS * 10));
          if (p.kind !== 'program') {
            const known = recordings.matchAd(codes, p.lengthS, ads);
            // A promo for a remembered show: as the known ad says, or by the show's sound in it.
            const promo = (known && known.ad.promotes) || (p.kind === 'commercial' && profiles.length ? showMemory.promoFor(profiles, codes) : null);
            const out = promo ? { ...p, promoFor: { profileId: promo.profileId || null, name: promo.name, how: promo.how || 'remembered' } } : p;
            if (!known) return out;
            return {
              ...out,
              ad: {
                id: known.ad.id, name: known.ad.name, how: known.how, share: known.share, kind: known.ad.kind || 'commercial', station: known.ad.station || null,
                better: known.how === 'same' && recordings.isBetterCopy(known.ad, width),
              },
            };
          }
          const show = profiles.length ? showMemory.recognize(profiles, { ref, codes, duration: p.lengthS }) : null;
          return show && show.how !== 'folder' ? { ...p, show } : p;
        });
      }
      // Station memory by picture: a short piece no sound matched, against the bumpers and IDs kept with
      // their frames (two a second, so each kept frame has one close to it in time).
      const pictured = ads.filter((a) => Array.isArray(a.pictures) && a.pictures.length);
      if (pictured.length) {
        let looked = 0;
        for (let i = 0; i < pieces.length && looked < MAX_PICTURE_PIECES; i += 1) {
          const p = pieces[i];
          if (p.kind === 'program' || p.ad || p.lengthS > recordings.PICTURE_MAX_S) continue;
          looked += 1;
          // eslint-disable-next-line no-await-in-loop -- one ffmpeg run at a time
          const frames = await hashFrames(ref, p.startS, p.lengthS, 2);
          const seen = recordings.matchPicture(frames, pictured);
          if (seen) {
            pieces[i] = {
              ...p,
              ad: { id: seen.ad.id, name: seen.ad.name, how: 'picture', share: seen.share, kind: seen.ad.kind || 'bumper', station: seen.ad.station || null, better: false },
            };
          }
        }
      }
      const typical = profiles.map((pr) => pr.shape && pr.shape.typicalLengthS).find((x) => x > 0);
      pieces = recordings.spreadShows(recordings.groupEpisodes(pieces, { episodeS: typical || 1500 }));
      return { available: true, duration: pass.duration, width, pieces, recording: recordings.looksLikeRecording(pieces), station: recordings.stationOf(pieces) };
    },

    // Remembers confirmed commercials, bumpers and IDs from recordings (ad memory, and station memory for
    // bumpers): `items` are `{ ref, startS, endS, name?, kind?, station?, promotes?, pictureOf? }`. An ad
    // already remembered gains this copy (and the station, the show it promotes and its picture, if it had
    // none); a version (a 15 s cut of a 30 s ad, or a bumper known by its picture with other sound,
    // `pictureOf`) is linked to it. A bumper keeps a few frame hashes of its picture (station memory).
    async learnAds({ items }) {
      if (!Array.isArray(items)) throw new Error('A list of ads is required.');
      // One result per item, in order (null for one that couldn't be read), so the caller can link each
      // pool entry to its memory.
      const learned = [];
      const widths = new Map();
      for (const item of items.slice(0, 2000)) {
        if (!item || !isLocalVideo(item.ref)) { learned.push(null); continue; }
        // eslint-disable-next-line no-await-in-loop -- one decode at a time
        await prints.fingerprint(item.ref);
        // eslint-disable-next-line no-await-in-loop -- read from the cache, in order
        const fp = await prints.codesOf(item.ref);
        if (!fp) { learned.push(null); continue; }
        if (!widths.has(item.ref)) {
          // eslint-disable-next-line no-await-in-loop -- once per recording
          widths.set(item.ref, recordings.widthFromHeader(await readRecording.header(item.ref)));
        }
        const startS = Number(item.startS) || 0;
        const endS = Number(item.endS) > startS ? Number(item.endS) : fp.duration;
        const codes = fp.codes.slice(Math.round(startS * 10), Math.round(endS * 10));
        const ads = Object.values(store.load().ads || {});
        const known = recordings.matchAd(codes, endS - startS, ads);
        // A bumper's picture, for recognising its station by sight (a few frames a second over it).
        const needsPicture = item.kind === 'bumper' && !(known && known.how === 'same' && Array.isArray(known.ad.pictures) && known.ad.pictures.length);
        // eslint-disable-next-line no-await-in-loop -- one ffmpeg run at a time
        const pictures = needsPicture ? recordings.pictureOf(await hashFrames(item.ref, startS, Math.min(endS - startS, recordings.PICTURE_MAX_S), 2)) : null;
        if (known && known.how === 'same') {
          const copies = [...(known.ad.copies || []), { file: item.ref, startS, width: widths.get(item.ref) || null, at: now() }].slice(-20);
          store.upsertAd({
            ...known.ad, copies, name: known.ad.name || item.name || null, station: known.ad.station || recordings.stationName(item.station),
            promotes: known.ad.promotes || recordings.promotedShow(item.promotes), pictures: known.ad.pictures || pictures,
          });
          learned.push({ id: known.ad.id, how: 'same' });
          continue;
        }
        const id = `ad-${now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const record = recordings.adRecord({
          id, codes, lengthS: endS - startS, name: item.name, file: item.ref, startS, width: widths.get(item.ref), kind: item.kind, station: item.station,
          pictures, promotes: item.promotes, now: now(),
        });
        if (known && known.how === 'version') record.versionOf = known.ad.versionOf || known.ad.id;
        else if (item.pictureOf && (store.load().ads || {})[item.pictureOf]) {
          const twin = store.load().ads[item.pictureOf];
          record.versionOf = twin.versionOf || twin.id;
          if (!record.station) record.station = twin.station || null;
        }
        store.upsertAd(record);
        learned.push({ id, how: known ? 'version' : 'new' });
      }
      if (learned.some(Boolean)) store.save();
      return { learned };
    },

    // What ad memory holds, without fingerprints.
    listAds() {
      return Object.values(store.load().ads || {}).map((ad) => ({
        id: ad.id, name: ad.name, lengthS: ad.lengthS, kind: ad.kind || 'commercial', station: ad.station || null,
        copies: (ad.copies || []).length, versionOf: ad.versionOf || null, firstSeenAt: ad.firstSeenAt,
        picture: Array.isArray(ad.pictures) && ad.pictures.length > 0, promotes: ad.promotes || null,
      }));
    },

    // Station memory's real format (C13.3): a recording's measured slots kept under its station, by daypart
    // and decade (`patterns` from core/formats.js breakPatterns). A tape measured before replaces its own.
    learnStation({ name, file, daypart = 'any', decade = null, patterns }) {
      const id = recordings.stationIdOf(name);
      if (!id) throw new Error('A station name is required.');
      if (!Array.isArray(patterns)) throw new Error('A list of measured slots is required.');
      const row = recordings.addStationPatterns((store.load().stations || {})[id] || null, { name, file, daypart, decade, patterns, now: now() });
      store.upsertStation(row);
      store.save();
      return recordings.summarizeStation(row);
    },

    // The measured slots a station's format for a daypart and decade is made from.
    stationSamples({ name, daypart = 'any', decade = null }) {
      const id = recordings.stationIdOf(name);
      const row = id ? (store.load().stations || {})[id] : null;
      return { known: !!row, name: row ? row.name : recordings.stationName(name), samples: recordings.stationSamples(row, { daypart, decade }) };
    },

    // What station memory holds: each station and what was measured from it.
    listStations() {
      return Object.values(store.load().stations || {}).map(recordings.summarizeStation);
    },

    // Forgets a station's measured slots (its bumpers stay in ad memory).
    forgetStation({ id }) {
      const removed = store.removeStation(id);
      if (removed) store.save();
      return { removed };
    },

    // Forgets one remembered ad.
    forgetAd({ id }) {
      const removed = store.removeAd(id);
      if (removed) store.save();
      return { removed };
    },

    // Forgets a whole show, or one part of what it remembers.
    forgetShow({ id, part = null }) {
      const profile = (store.load().shows || {})[id];
      if (!profile) return { removed: false };
      if (part) store.upsertShow(showMemory.forgetPart(profile, part));
      else store.removeShow(id);
      store.save();
      return { removed: true };
    },

    // A show as an .rtvshow file's content (signatures, marks and names; never media or folders).
    exportShow({ id }) {
      const profile = (store.load().shows || {})[id];
      if (!profile) throw new Error('That show is not remembered.');
      return showMemory.exportProfile(profile);
    },

    // Keeps a show profile from an .rtvshow file; a show already remembered is replaced.
    importShow({ data }) {
      const profile = showMemory.normalizeImportedProfile(data);
      store.upsertShow(profile);
      store.save();
      return showMemory.summarize(profile);
    },

    // ---------- Organise files (docs/design/20 C12, `import-rename-files`) ----------

    // Renames files into Show/Season folders, as the importer listed them (library/importer.js
    // planRenames): each one only when the item still points at it and nothing is at the new name. A
    // file's sidecars (.nfo, subtitles) with the same name go with it. The catalogue follows, and the batch
    // is logged so UNDO RENAMES can put everything back. Host-only: it moves files on this computer.
    renameFiles({ moves, label = null }) {
      if (!Array.isArray(moves) || !moves.length) throw new Error('A list of renames is required.');
      const done = [];
      const failed = [];
      for (const move of moves.slice(0, 5000)) {
        const item = move && store.getItem(move.id);
        const from = move && move.from;
        const to = move && move.to;
        const why = !item ? 'not in the catalogue'
          : item.ref !== from ? 'the catalogue has it elsewhere'
            : !isLocalVideo(from) || !isLocalVideo(to) ? 'not a local video'
              : path.extname(from).toLowerCase() !== path.extname(to).toLowerCase() ? 'its type would change'
                : fs.existsSync(to) ? 'a file already has that name' : null;
        if (why) { failed.push({ from, to, error: why }); continue; }
        try {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.renameSync(from, to);
        } catch (e) {
          failed.push({ from, to, error: e.code === 'EXDEV' ? 'it would move to another drive' : e.message });
          continue;
        }
        const sidecars = organiseSidecars(from, to);
        store.updateItem(item.id, { ref: to });
        done.push({ id: item.id, from, to, sidecars });
      }
      let batch = null;
      if (done.length) {
        batch = store.upsertRenameBatch({ id: `renames-${now()}`, at: now(), label: label ? String(label).slice(0, 120) : null, moves: done, undone: false });
        store.save();
      }
      return { done, failed, batchId: batch ? batch.id : null };
    },

    // Puts a batch of renames back, last first; the catalogue follows. Host-only.
    undoRenames({ batchId }) {
      const batch = (store.load().renames || {})[batchId];
      if (!batch) throw new Error('That batch of renames isn’t in the log.');
      if (batch.undone) return { done: [], failed: [] };
      const done = [];
      const failed = [];
      batch.moves.slice().reverse().forEach((m) => {
        if (!fs.existsSync(m.to) || fs.existsSync(m.from)) { failed.push({ from: m.to, to: m.from, error: fs.existsSync(m.from) ? 'a file is back at the old name' : 'the file isn’t where it was moved' }); return; }
        try {
          fs.mkdirSync(path.dirname(m.from), { recursive: true });
          fs.renameSync(m.to, m.from);
          (m.sidecars || []).forEach((sc) => { try { if (fs.existsSync(sc.to) && !fs.existsSync(sc.from)) fs.renameSync(sc.to, sc.from); } catch (e) { /* the video is what matters */ } });
        } catch (e) {
          failed.push({ from: m.to, to: m.from, error: e.message });
          return;
        }
        const item = store.getItem(m.id);
        if (item && item.ref === m.to) store.updateItem(m.id, { ref: m.from });
        done.push({ id: m.id, from: m.to, to: m.from });
      });
      store.upsertRenameBatch({ ...batch, undone: !failed.length, undoneAt: now() });
      store.save();
      return { done, failed };
    },

    // The rename log, newest first (no paths beyond the counts and a few examples).
    listRenames() {
      return Object.values(store.load().renames || {}).sort((a, b) => b.at - a.at).slice(0, 50).map((b) => ({
        id: b.id, at: b.at, label: b.label || null, count: (b.moves || []).length, undone: !!b.undone,
        examples: (b.moves || []).slice(0, 3).map((m) => ({ from: path.basename(m.from), to: path.basename(m.to) })),
      }));
    },

    // ---------- Reading title cards (C12.1 OCR, `import-ocr`) ----------

    // Whether Windows' own OCR can be used on this computer.
    ocrStatus() {
      return { windows: ocr.windowsOcrAvailable(), ffmpeg: !!getFfmpegPath() };
    },

    // The text on a file's title cards: where a known show's cards sit (or the first story's usual place
    // when the show isn't known), read with Windows' OCR. With `engine: 'frames'` the frames are returned
    // instead (as PNG paths, for a plugin to read; release them with releaseCardFrames). Host-only.
    async readCards({ ref, profileId = null, storyAtS = null, engine = 'windows' }) {
      if (!isLocalVideo(ref)) throw new Error('A local video file is required.');
      const ffmpegPath = getFfmpegPath();
      if (!ffmpegPath) return { available: false, stories: [] };
      if (engine === 'windows' && !ocr.windowsOcrAvailable()) return { available: false, stories: [] };
      const profile = profileId ? (store.load().shows || {})[profileId] : null;
      let windows = profile ? showMemory.cardSearchWindows(profile, storyAtS) : [];
      if (!windows.some((w) => w.story === 0)) windows = [{ story: 0, startS: 20, durS: 60 }, ...windows];
      if (storyAtS > 0 && !windows.some((w) => w.story === 1)) windows.push({ story: 1, startS: storyAtS, durS: 25 });
      const stories = [];
      for (const w of windows) {
        // eslint-disable-next-line no-await-in-loop -- one read at a time
        const grabbed = await ocr.grabFrames(ffmpegPath, ref, w.startS, w.durS, 5);
        if (engine === 'frames') { stories.push({ story: w.story, frames: grabbed.frames, dir: grabbed.dir }); continue; }
        const reads = [];
        for (const frame of grabbed.frames) {
          // eslint-disable-next-line no-await-in-loop -- one OCR run at a time
          const lines = await ocr.windowsOcr(frame);
          if (lines === null) { ocr.removeFrames(grabbed.dir); return { available: false, stories: [] }; }
          reads.push(lines);
        }
        ocr.removeFrames(grabbed.dir);
        stories.push({ story: w.story, reads });
      }
      return { available: true, stories };
    },

    // Removes frames readCards handed out for a plugin to read.
    releaseCardFrames({ dir }) {
      ocr.removeFrames(dir);
      return { released: true };
    },

    // Applies a root move the renderer planned and previewed (root-move.js).
    moveRoot({ index }) {
      if (!index || !Array.isArray(index.roots)) throw new Error('A planned index is required.');
      const current = store.load();
      current.roots = index.roots;
      Object.values(index.items || {}).forEach((item) => {
        if (current.items[item.id]) store.updateItem(item.id, { ref: item.ref, fingerprint: item.fingerprint });
      });
      store.save();
      return store.stats();
    },
  };

  // A video's sidecars (same name, another extension: .nfo, .srt, -thumb.jpg) moved beside its new name.
  function organiseSidecars(from, to) {
    const moved = [];
    const dir = path.dirname(from);
    const stem = path.basename(from, path.extname(from));
    const newStem = path.basename(to, path.extname(to));
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { names = []; }
    names.filter((n) => n !== path.basename(from) && n.startsWith(stem) && /^(\.[a-z]{2,3})?(\.(nfo|srt|ass|ssa|vtt|sub|idx|jpg|png))$|^-thumb\.(jpg|png)$/i.test(n.slice(stem.length)))
      .forEach((n) => {
        const src = path.join(dir, n);
        const dest = path.join(path.dirname(to), newStem + n.slice(stem.length));
        try { if (!fs.existsSync(dest)) { fs.renameSync(src, dest); moved.push({ from: src, to: dest }); } } catch (e) { /* the video is what matters */ }
      });
    return moved;
  }

  // The single entry point both transports use. `remote` is set by the LAN
  // route itself, never by the caller.
  async function call(method, payload = {}, { remote = false } = {}) {
    if (!Object.prototype.hasOwnProperty.call(api, method)) throw new Error(`Unknown library method "${method}".`);
    if (remote && !REMOTE_METHODS.has(method)) throw new Error('That library action can only be done on the host.');
    return api[method](payload || {});
  }

  return { call, api, store, REMOTE_METHODS };
}

/**
 * One IPC channel for the whole API. Errors travel back as { error } rather
 * than as rejections, because Electron flattens a thrown Error to its message
 * with an "Error invoking remote method" prefix the setup screen would show.
 * @param {Electron.IpcMain} ipcMain Electron's IPC main object.
 * @param {object} deps Dependencies.
 * @param {Function} deps.getService Returns the library service.
 */
function registerLibraryIpc(ipcMain, { getService }) {
  ipcMain.handle('library:call', async (event, method, payload) => {
    try {
      return { ok: true, result: await getService().call(method, payload) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
}

module.exports = { createLibraryService, registerLibraryIpc, walkLocal, walkLocalAsync, DEFAULT_MAX_SCAN_FILES, REMOTE_METHODS };
