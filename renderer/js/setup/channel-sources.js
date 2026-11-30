// Adding and removing a channel's media sources (folders, individual files, plugin
// providers, photo slideshows and their background music) and the folder
// rescan. The provider list itself lives in media-sources.js; the slideshow
// entry's shape and its pure photo/music lookups live in core/slideshow.js.
// Split out of channels.js.
import {
  buildProviderSelect, ensureMediaSourceProvidersLoaded, getMediaSourceProviders, pickFolderRefForProvider,
  providerLabel,
} from './media-sources.js';
import { applyPlaylistPreservingAir } from '../library/reanchor.js';
import {
  freshChannel, freshFileFacets, mediaRefId, parseMediaRef, tryGetDisplayName, tryGetMetadata,
} from '../core/channels.js';
import { channelFilterEl } from '../core/dom.js';
import {
  commitOwnerFields, probeDurationForEntry, showScanStatus, hideScanStatus, hideScanStatusAfter, safeApi, tryApi,
} from './util.js';
import { S, dispatch, viewNow } from '../core/state.js';
import { getDisplayTitle, shuffleArray } from '../core/util.js';
import {
  buildSlideshowEntry, buildSlideshowMusic, isSlideshowFile, updateSlideshowEntry, withSlideshowMusic, withSlideshowMusicOptions,
} from '../core/slideshow.js';
import { confirmDialog } from './dialogs.js';
import { renderChannelList } from './channels.js';

// ---------- Media sources (CHOOSE SOURCE) ----------
// The provider list, its fetch and the folder picker live in media-sources.js.
ensureMediaSourceProvidersLoaded(() => renderChannelList()); // re-render once so already-drawn rows pick up the real picker instead of just "CHOOSE FOLDER"

/**
 * The per-channel folder/source picker — a plain "CHOOSE FOLDER" button
 * when no media-source provider plugin is active (true for the overwhelming
 * majority of setups, and exactly what every existing screenshot/muscle
 * memory already expects — zero visual change), or a small select offering
 * "Local Folder" plus each active provider once at least one exists.
 * @param {object} ch The channel config the control adds sources to.
 * @returns {HTMLElement} A button, or a provider select when a provider is active.
 */
export function buildChooseSourceControl(ch) {
  if (!getMediaSourceProviders().length) {
    const btn = document.createElement('button');
    btn.className = 'btn folder-btn';
    btn.textContent = ch.folders.length ? '+ ADD FOLDER' : 'CHOOSE FOLDER';
    btn.addEventListener('click', () => addFolderToChannel(ch));
    return btn;
  }

  return buildProviderSelect({
    title: 'CHOOSE SOURCE',
    leadingOptions: [
      { value: '', text: ch.folders.length ? '+ ADD FOLDER…' : 'CHOOSE SOURCE…' },
      { value: 'local', text: 'LOCAL FOLDER' },
    ],
    onPick: (providerId) => {
      if (providerId === 'local') { addFolderToChannel(ch); return; }
      addPluginSourceToChannel(ch, providerId);
    },
  });
}

// Mirrors addFolderToChannel's picker -> scan -> probe -> merge flow below,
// but for a plugin-provided source: the plugin owns what "picking a
// folder" even means for its own namespace (core has no folder-browser UI
// for e.g. a Drive folder). Three-tier fallback, richest first:
//   1. A renderer-registered picker (registerMediaSourcePicker, plugins.js)
//      — the plugin's own renderer.js builds and shows a real modal
//      (breadcrumbs, a clickable list, whatever fits its data), same-window
//      plain function call, no IPC involved.
//   2. A main-process pickFolder service verb (PLUGIN_DEVELOPMENT.md's
//      "Media sources" section) — for a provider that would rather not
//      ship any renderer UI at all.
//   3. A plain text-input prompt (setup-dialogs.js's promptDialog) — always
//      available, so CHOOSE SOURCE never dead-ends even for the simplest
//      possible provider.
// tryGetDisplayName moved to channels.js (see its own comment there) — it's
// pure logic setup-interstitials.js needs too, and living there avoids that
// module and this one importing from each other.

/**
 * Adds a plugin-provided folder to a channel: picks it, scans it, probes each file and merges the readable ones in.
 * Unreadable files are skipped and counted; nothing is added when none can be read.
 * @param {object} ch The channel config (mutated in place, then committed as one undo step).
 * @param {string} providerId The media-source provider's id.
 * @returns {Promise<void>}
 */
export async function addPluginSourceToChannel(ch, providerId) {
  const label = providerLabel(providerId);

  const folderRef = await pickFolderRefForProvider(providerId);
  if (!folderRef) return;

  if (ch.folders.some((e) => e.source === providerId && e.ref === folderRef)) {
    showScanStatus('THAT SOURCE IS ALREADY ON THIS CHANNEL', 2000);
    return;
  }

  showScanStatus(`SCANNING ${label.toUpperCase()}…`);

  let refs;
  try {
    refs = await window.api.scanFolder(providerId, folderRef);
  } catch (err) {
    showScanStatus(`COULDN'T REACH ${label.toUpperCase()}: ${(err && err.message) || 'unknown error'}`);
    hideScanStatusAfter(3500);
    return;
  }
  if (!refs || refs.length === 0) {
    showScanStatus(`NO VIDEO FILES FOUND IN THAT ${label.toUpperCase()} FOLDER`);
    hideScanStatusAfter(2500);
    return;
  }

  const entry = { id: mediaRefId(providerId, folderRef), source: providerId, ref: folderRef, label: null };
  const newFiles = [];
  let unreadable = 0;
  for (let i = 0; i < refs.length; i++) {
    showScanStatus(`PROBING VIDEO ${i + 1} / ${refs.length}…`);
    // refs[i] is already the wrapped mediasource:<providerId>: form (main.js's
    // fs:scanFolder handler applies that once, at scan time) — probing
    // needs the raw ref back, same convention every provider call uses.
    const rawRef = parseMediaRef(refs[i]).ref;
    // Independent lookups (duration, title, metadata) for the same file —
    // run in parallel rather than sequentially awaited. Found in review: for
    // a 200-file Drive folder this was doubling scan wall-clock time for no
    // reason, since neither call depends on the other's result.
    // eslint-disable-next-line no-await-in-loop -- files themselves are still scanned one at a time, only the per-file lookups are parallelized
    const [duration, title, metadata] = await Promise.all([
      probeDurationForEntry(providerId, rawRef),
      tryGetDisplayName(providerId, rawRef),
      tryGetMetadata(providerId, rawRef),
    ]);
    // A probe that came back empty means the file isn't readable right now;
    // never store a guessed length for it.
    if (!(duration > 0)) { unreadable++; continue; }
    newFiles.push({
      path: refs[i], duration, folder: entry.id, source: providerId, ...(title ? { title } : {}),
      ...(metadata && metadata.description ? { description: metadata.description } : {}),
      ...(metadata && metadata.facets ? { facets: { ...freshFileFacets(), ...metadata.facets } } : {}),
    });
  }
  if (!newFiles.length) {
    showScanStatus(`COULD NOT READ ANY VIDEO IN THAT ${label.toUpperCase()} FOLDER — NOTHING ADDED`, 5000);
    return;
  }
  ch.folders.push(entry);
  ch.files = ch.files.concat(newFiles);
  if (ch.shuffle) shuffleArray(ch.files);
  if (!ch.anchor) ch.anchor = Date.now();
  if (unreadable) showScanStatus(`ADDED ${newFiles.length} VIDEO${newFiles.length === 1 ? '' : 'S'} — ${unreadable} UNREADABLE FILE${unreadable === 1 ? '' : 'S'} SKIPPED`, 5000);
  else hideScanStatus();
  commitOwnerFields(ch, ['folders', 'files', 'anchor'], { label: `Add folder to CH ${ch.number}` });
  renderChannelList();
}

/**
 * Adds a folder to a channel's playlist, alongside whatever's already there
 * — CHOOSE/CHANGE FOLDER used to replace ch.files outright, but multi-folder
 * channels need the scan to merge in rather than clobber. Always local —
 * see addPluginSourceToChannel above for the plugin-provided-source
 * counterpart CHOOSE SOURCE offers once at least one provider is active.
 * `folderPath` skips the folder picker (a folder dropped onto the channel).
 * A folder with no videos but photos is offered as a photo slideshow instead.
 * @param {object} ch The channel config (mutated in place, then committed as one undo step).
 * @param {?string} [folderPath=null] A folder to add without showing the picker.
 * @returns {Promise<void>}
 */
export async function addFolderToChannel(ch, folderPath = null) {
  const folder = folderPath || await safeApi('Opening the file picker', () => window.api.selectFolder());
  if (!folder) return;
  if (ch.folders.some((e) => e.source === 'local' && e.ref === folder)) {
    showScanStatus('THAT FOLDER IS ALREADY ON THIS CHANNEL', 2000);
    return;
  }

  showScanStatus('SCANNING FOLDER…');

  let paths;
  try {
    paths = await window.api.scanFolder('local', folder);
  } catch (err) {
    showScanStatus(`COULD NOT SCAN THAT FOLDER — ${String((err && err.message) || err).slice(0, 100).toUpperCase()}`);
    hideScanStatusAfter(4000);
    return;
  }
  if (!Array.isArray(paths) || paths.length === 0) {
    // A folder of photos rather than videos: offer it as a slideshow.
    const photos = Array.isArray(paths) ? await scanPhotoFolder(folder) : null;
    if (photos && photos.length) {
      hideScanStatus();
      const ok = await confirmDialog({
        message: `That folder has no videos, but it has ${photos.length} photo${photos.length === 1 ? '' : 's'}. Add them to CH ${ch.number} as a photo slideshow?`,
        danger: false,
        confirmText: 'ADD SLIDESHOW',
      });
      if (ok) addSlideshowEntry(ch, folder, photos);
      return;
    }
    showScanStatus('NO VIDEO FILES FOUND IN THAT FOLDER');
    hideScanStatusAfter(2500);
    return;
  }

  const entry = { id: mediaRefId('local', folder), source: 'local', ref: folder, label: null };
  const newFiles = [];
  let unreadable = 0;
  for (let i = 0; i < paths.length; i++) {
    showScanStatus(`PROBING VIDEO ${i + 1} / ${paths.length}…`);
    // eslint-disable-next-line no-await-in-loop
    const duration = await probeDurationForEntry('local', paths[i]);
    if (!(duration > 0)) { unreadable++; continue; }
    newFiles.push({ path: paths[i], duration, folder: entry.id, source: 'local' });
  }
  if (!newFiles.length) {
    showScanStatus('COULD NOT READ ANY VIDEO IN THAT FOLDER — NOTHING ADDED', 5000);
    return;
  }
  ch.folders.push(entry);
  ch.files = ch.files.concat(newFiles);
  if (ch.shuffle) shuffleArray(ch.files);
  // Anchor is set once, the first time a channel gets any content — later
  // folder additions extend the loop from that same reference point rather
  // than restarting the "always live" clock.
  if (!ch.anchor) ch.anchor = Date.now();
  if (unreadable) showScanStatus(`ADDED ${newFiles.length} VIDEO${newFiles.length === 1 ? '' : 'S'} — ${unreadable} UNREADABLE FILE${unreadable === 1 ? '' : 'S'} SKIPPED`, 5000);
  else hideScanStatus();
  commitOwnerFields(ch, ['folders', 'files', 'anchor'], { label: `Add folder to CH ${ch.number}` });
  renderChannelList();
}

/**
 * Adds individual video files (not a whole folder) to a channel — the way to
 * pull a few films out of a big shared folder. They are kept with `folder: null`
 * (see addFilesToChannel), so a folder rescan never touches them. Appended and
 * re-anchored so what is airing now keeps airing. Returns how many were new.
 * @param {object} ch The channel config.
 * @param {string[]} paths Local file paths to add.
 * @returns {Promise<number>} How many files were added.
 */
export async function addVideoFilesToChannel(ch, paths) {
  const known = new Set(ch.files.map((f) => f.path));
  const fresh = Array.from(new Set(paths.filter(Boolean))).filter((p) => !known.has(p));
  if (!fresh.length) {
    showScanStatus('ALREADY ON THIS CHANNEL', 2000);
    return 0;
  }
  const entries = [];
  let unreadable = 0;
  for (let i = 0; i < fresh.length; i++) {
    showScanStatus(`PROBING VIDEO ${i + 1} / ${fresh.length}…`);
    // eslint-disable-next-line no-await-in-loop
    const duration = await probeDurationForEntry('local', fresh[i]);
    if (!(duration > 0)) { unreadable++; continue; }
    entries.push({ path: fresh[i], duration, folder: null, source: 'local' });
  }
  if (!entries.length) {
    showScanStatus('COULD NOT READ THOSE VIDEOS — NOTHING ADDED', 5000);
    return 0;
  }
  applyPlaylistPreservingAir(ch, [...ch.files, ...entries], viewNow());
  if (!ch.anchor) ch.anchor = Date.now();
  const label = `Add ${entries.length} file${entries.length === 1 ? '' : 's'} to CH ${ch.number}`;
  commitOwnerFields(ch, ['files', 'anchor'], { label });
  showScanStatus(`ADDED ${entries.length} VIDEO${entries.length === 1 ? '' : 'S'} TO CH ${ch.number}${unreadable ? ` — ${unreadable} UNREADABLE SKIPPED` : ''}`, unreadable ? 5000 : 2500);
  renderChannelList();
  return entries.length;
}

/**
 * ADD FILES…: a multi-select picker, then addVideoFilesToChannel. A LAN
 * control session's picker returns one path (or null); both shapes work.
 * @param {object} ch The channel config.
 * @returns {Promise<number>} How many files were added (0 when the picker was cancelled).
 */
export async function pickFilesForChannel(ch) {
  const picked = await safeApi('Opening the file picker', () => window.api.selectVideo({ multiple: true }));
  const paths = Array.isArray(picked) ? picked : (picked ? [picked] : []);
  if (!paths.length) return 0;
  return addVideoFilesToChannel(ch, paths);
}

/**
 * Removes one individually-added file. Appended-order and air position are
 * preserved the same way as an add.
 * @param {object} ch The channel config.
 * @param {object} file The file entry to remove (matched by identity).
 */
export function removeFileFromChannel(ch, file) {
  applyPlaylistPreservingAir(ch, ch.files.filter((f) => f !== file), viewNow());
  commitOwnerFields(ch, ['files', 'anchor'], { label: `Remove file from CH ${ch.number}` });
  renderChannelList();
}

/**
 * A folder dropped on the lineup (setup-dragdrop.js) becomes a new channel
 * named after it, with its videos, as one undo step. A folder with no videos
 * but photos becomes a photo channel airing one slideshow, commercials off.
 * @param {string} folderPath Local folder path.
 * @returns {Promise<?number>} The new channel's number, or null when nothing could be added.
 */
export async function createChannelFromFolder(folderPath) {
  showScanStatus('SCANNING DROPPED FOLDER…');
  let paths;
  try {
    paths = await window.api.scanFolder('local', folderPath);
  } catch (err) {
    showScanStatus(`COULD NOT SCAN THAT FOLDER — ${String((err && err.message) || err).slice(0, 100).toUpperCase()}`);
    hideScanStatusAfter(4000);
    return null;
  }
  if (!Array.isArray(paths) || !paths.length) {
    // A dropped folder of photos becomes a photo slideshow channel.
    const photos = Array.isArray(paths) ? await scanPhotoFolder(folderPath) : null;
    if (photos && photos.length) return createSlideshowChannel(folderPath, photos);
    showScanStatus('NO VIDEO FILES FOUND IN THAT FOLDER');
    hideScanStatusAfter(2500);
    return null;
  }
  const entry = { id: mediaRefId('local', folderPath), source: 'local', ref: folderPath, label: null };
  const files = [];
  let unreadable = 0;
  for (let i = 0; i < paths.length; i++) {
    showScanStatus(`PROBING VIDEO ${i + 1} / ${paths.length}…`);
    // eslint-disable-next-line no-await-in-loop
    const duration = await probeDurationForEntry('local', paths[i]);
    if (!(duration > 0)) { unreadable++; continue; }
    files.push({ path: paths[i], duration, folder: entry.id, source: 'local' });
  }
  if (!files.length) {
    showScanStatus('COULD NOT READ ANY VIDEO IN THAT FOLDER — NO CHANNEL CREATED', 5000);
    return null;
  }
  const channel = freshChannel();
  channel.name = folderPath.split(/[\\/]/).filter(Boolean).pop() || '';
  channel.folders = [entry];
  channel.files = files;
  channel.anchor = Date.now(); // channel anchor: real time, when the folder was scanned
  if (unreadable) showScanStatus(`CHANNEL CREATED — ${unreadable} UNREADABLE FILE${unreadable === 1 ? '' : 'S'} SKIPPED`, 5000);
  else hideScanStatus();
  dispatch({ type: 'channel.insert', channel }, { label: `Add channel from folder ${channel.name}` });
  S.bulkSelectedChannels.clear();
  S.setupSelectedChannel = channel.number;
  S.setupFilterQuery = '';
  channelFilterEl.value = '';
  renderChannelList();
  return channel.number;
}

/**
 * Re-scans every folder already assigned to every channel, picking up files
 * added to disk (or, for a plugin source, added at the source) since the
 * last scan. Additive only — a file that vanished stays in the channel list
 * (and keeps any custom title) rather than being silently dropped, matching
 * the "no silent destructive action" rule the confirm-on-remove dialogs
 * follow. A non-'local' entry whose provider is currently unreachable/
 * disabled (a stale reference in a hand-edited config, or a plugin toggled
 * off) is skipped with its own error caught per-entry, not per-channel —
 * one broken source shouldn't abort rescanning every other channel's
 * folders in the same pass.
 * @returns {Promise<void>}
 */
export async function rescanAllFolders() {
  const targets = S.config.channels.filter((c) => c.folders && c.folders.length > 0);
  if (targets.length === 0) return;

  showScanStatus('RESCANNING…');
  let added = 0;
  let unreachable = 0;
  for (const ch of targets) {
    const fresh = [];
    for (const entry of ch.folders) {
      const label = ch.name && ch.name.trim() ? ch.name.trim() : `CH ${ch.number}`;
      showScanStatus(`RESCANNING ${label}: ${entry.label || entry.ref}…`);
      let paths;
      try {
        paths = await window.api.scanFolder(entry.source, entry.ref);
      } catch (err) {
        unreachable++;
        continue; // eslint-disable-line no-continue
      }
      const known = new Set(ch.files.filter((f) => f.folder === entry.id).concat(fresh).map((f) => f.path));
      const newPaths = paths.filter((p) => !known.has(p));
      for (let i = 0; i < newPaths.length; i++) {
        showScanStatus(`${label}: PROBING NEW VIDEO ${i + 1} / ${newPaths.length}…`);
        // newPaths[i] is already the wrapped form (main.js's fs:scanFolder
        // handler applies that once, at scan time) — probing needs the raw,
        // provider-native ref back, same as any provider's own probe(ref).
        const rawRef = entry.source === 'local' ? newPaths[i] : parseMediaRef(newPaths[i]).ref;
        // Parallel, not sequential — see addPluginSourceToChannel's own
        // comment on the same pattern above.
        // eslint-disable-next-line no-await-in-loop
        const [duration, title, metadata] = await Promise.all([
          probeDurationForEntry(entry.source, rawRef),
          entry.source === 'local' ? Promise.resolve(null) : tryGetDisplayName(entry.source, rawRef),
          entry.source === 'local' ? Promise.resolve(null) : tryGetMetadata(entry.source, rawRef),
        ]);
        if (!(duration > 0)) continue; // unreadable now: leave it out, a later rescan retries
        fresh.push({
          path: newPaths[i], duration, folder: entry.id, source: entry.source, ...(title ? { title } : {}),
          ...(metadata && metadata.description ? { description: metadata.description } : {}),
          ...(metadata && metadata.facets ? { facets: { ...freshFileFacets(), ...metadata.facets } } : {}),
        });
        added++;
      }
    }
    if (fresh.length) {
      // Appended (not reshuffled) and re-anchored, so what is airing now keeps airing,
      // and committed so it saves, undoes and invalidates schedule caches.
      applyPlaylistPreservingAir(ch, [...ch.files, ...fresh], viewNow());
      commitOwnerFields(ch, ['files', 'anchor'], { label: `Rescan ${ch.name || `CH ${ch.number}`}` });
    }
  }
  const addedText = added > 0 ? `${added} NEW VIDEO${added === 1 ? '' : 'S'} ADDED` : 'NO NEW VIDEOS FOUND';
  const unreachableText = unreachable > 0 ? ` — ${unreachable} FOLDER${unreachable === 1 ? '' : 'S'} UNREACHABLE, LEFT UNCHANGED` : '';
  showScanStatus(`RESCAN COMPLETE — ${addedText}${unreachableText}`, unreachable > 0 ? 5000 : 3000);
  renderChannelList();
}

/**
 * Removes a folder from a channel along with every file that came from it, as one undo step.
 * @param {object} ch The channel config (mutated in place).
 * @param {object} folderEntry The `ch.folders` entry to remove (matched by `id`).
 */
export function removeFolderFromChannel(ch, folderEntry) {
  ch.folders = ch.folders.filter((e) => e.id !== folderEntry.id);
  ch.files = ch.files.filter((f) => f.folder !== folderEntry.id);
  commitOwnerFields(ch, ['folders', 'files'], { label: `Remove folder from CH ${ch.number}` });
  renderChannelList();
}

// ---------- Photo slideshows ----------
// A folder of photos joins a channel as one slideshow program
// (core/slideshow.js): one guide entry, one airing, the photos inside it.

/**
 * Lists the photos in a local folder, showing scan progress.
 * @param {string} folder Local folder path.
 * @returns {Promise<?string[]>} Photo paths, or null when the scan failed (an error is shown).
 */
async function scanPhotoFolder(folder) {
  showScanStatus('LOOKING FOR PHOTOS…');
  const r = await tryApi(() => window.api.scanFolder('local', folder, { kind: 'photo' }));
  if (r.ok) return Array.isArray(r.value) ? r.value : [];
  showScanStatus(`COULD NOT SCAN THAT FOLDER — ${String((r.error && r.error.message) || r.error).slice(0, 100).toUpperCase()}`);
  hideScanStatusAfter(4000);
  return null;
}

/**
 * Appends a slideshow of the given photos to a channel, keeping what is on the air now on the air.
 * @param {object} ch The channel config (changed in place, committed as one undo step).
 * @param {string} folder The photo folder.
 * @param {string[]} photos Photo paths.
 * @returns {object} The new slideshow entry.
 */
function addSlideshowEntry(ch, folder, photos) {
  const entry = buildSlideshowEntry({ folderPath: folder, photos });
  applyPlaylistPreservingAir(ch, [...ch.files, entry], viewNow());
  if (!ch.anchor) ch.anchor = Date.now();
  commitOwnerFields(ch, ['files', 'anchor'], { label: `Add photo slideshow to CH ${ch.number}` });
  showScanStatus(`ADDED A SLIDESHOW OF ${photos.length} PHOTO${photos.length === 1 ? '' : 'S'} TO CH ${ch.number}`, 3000);
  renderChannelList();
  return entry;
}

/**
 * Makes a new channel airing one photo slideshow, as one undo step.
 * @param {string} folderPath The photo folder; the channel is named after it.
 * @param {string[]} photos Photo paths.
 * @returns {number} The new channel's number.
 */
function createSlideshowChannel(folderPath, photos) {
  const channel = freshChannel();
  channel.name = folderPath.split(/[\\/]/).filter(Boolean).pop() || '';
  channel.files = [buildSlideshowEntry({ folderPath, photos })];
  channel.anchor = Date.now(); // channel anchor: real time, when the folder was scanned
  // A photo channel is a slideshow first; ads stay off until the user asks for them.
  channel.adsEnabled = false;
  dispatch({ type: 'channel.insert', channel }, { label: `Add photo channel ${channel.name}` });
  showScanStatus(`PHOTO CHANNEL CREATED — ${photos.length} PHOTO${photos.length === 1 ? '' : 'S'}`, 3000);
  S.bulkSelectedChannels.clear();
  S.setupSelectedChannel = channel.number;
  S.setupFilterQuery = '';
  channelFilterEl.value = '';
  renderChannelList();
  return channel.number;
}

/**
 * ADD PHOTO SLIDESHOW: picks a folder and adds its photos to the channel as one slideshow program.
 * @param {object} ch The channel config.
 * @param {?string} [folderPath=null] A folder to use without showing the picker.
 * @returns {Promise<?object>} The new slideshow entry, or null when nothing was added.
 */
export async function addPhotoSlideshowToChannel(ch, folderPath = null) {
  const folder = folderPath || await safeApi('Opening the folder picker', () => window.api.selectFolder());
  if (!folder) return null;
  if (ch.files.some((f) => isSlideshowFile(f) && f.path === folder)) {
    showScanStatus('THAT PHOTO FOLDER IS ALREADY ON THIS CHANNEL', 2000);
    return null;
  }
  const photos = await scanPhotoFolder(folder);
  if (!photos) return null;
  if (!photos.length) {
    showScanStatus('NO PHOTOS FOUND IN THAT FOLDER (JPG, PNG, GIF, WEBP, BMP)');
    hideScanStatusAfter(3000);
    return null;
  }
  return addSlideshowEntry(ch, folder, photos);
}

/**
 * Replaces one slideshow entry in a channel's playlist, keeping what is on the air now on the air.
 * @param {object} ch The channel config.
 * @param {object} file The slideshow entry to replace (matched by identity).
 * @param {object} updated The replacement entry.
 * @param {object} opts Commit options (`label`, `coalesce`).
 */
function replaceSlideshow(ch, file, updated, opts) {
  applyPlaylistPreservingAir(ch, ch.files.map((f) => (f === file ? updated : f)), viewNow());
  commitOwnerFields(ch, ['files', 'anchor'], opts);
}

/**
 * RESCAN PHOTOS: re-reads a slideshow's folder, picking up added and removed photos.
 * @param {object} ch The channel config.
 * @param {object} file The slideshow entry.
 * @returns {Promise<?object>} The updated entry, or null when nothing changed.
 */
export async function rescanSlideshow(ch, file) {
  const photos = await scanPhotoFolder(file.path);
  if (!photos) return null;
  if (!photos.length) {
    showScanStatus('NO PHOTOS FOUND IN THAT FOLDER — SLIDESHOW LEFT UNCHANGED', 3500);
    return null;
  }
  const before = new Set(file.photos);
  const added = photos.filter((p) => !before.has(p)).length;
  const removed = file.photos.length - (photos.length - added);
  if (!added && !removed) {
    showScanStatus('NO NEW PHOTOS FOUND', 2500);
    return null;
  }
  const updated = updateSlideshowEntry(file, { photos });
  replaceSlideshow(ch, file, updated, { label: `Rescan photos of ${getDisplayTitle(file)}` });
  showScanStatus(`SLIDESHOW UPDATED — ${added} ADDED, ${removed} REMOVED`, 3000);
  renderChannelList();
  return updated;
}

/**
 * Changes how long each photo of a slideshow stays on screen.
 * @param {object} ch The channel config.
 * @param {object} file The slideshow entry.
 * @param {number} seconds Seconds per photo (clamped).
 * @returns {object} The updated entry.
 */
export function setSlideshowPhotoSeconds(ch, file, seconds) {
  const updated = updateSlideshowEntry(file, { photoSeconds: seconds });
  replaceSlideshow(ch, file, updated, { label: `Photo time for ${getDisplayTitle(file)}`, coalesce: `slideshow-seconds:${ch.number}:${file.path}` });
  return updated;
}

/**
 * Picks background music for a slideshow: a folder (every song in it, looped
 * in name order) or a single song. Each track's length is probed once, so the
 * schedule can say which song is playing at any moment.
 * @param {object} ch The channel config.
 * @param {object} file The slideshow entry.
 * @param {string} kind 'folder' or 'file'.
 * @returns {Promise<?object>} The updated entry, or null when nothing changed.
 */
export async function pickSlideshowMusic(ch, file, kind) {
  const ref = kind === 'file'
    ? await safeApi('Opening the file picker', () => window.api.selectAudio())
    : await safeApi('Opening the folder picker', () => window.api.selectFolder());
  if (!ref) return null;
  let paths = [ref];
  if (kind !== 'file') {
    showScanStatus('LOOKING FOR MUSIC…');
    const r = await tryApi(() => window.api.scanFolder('local', ref, { kind: 'audio' }));
    if (!r.ok) {
      showScanStatus(`COULD NOT SCAN THAT FOLDER — ${String((r.error && r.error.message) || r.error).slice(0, 100).toUpperCase()}`);
      hideScanStatusAfter(4000);
      return null;
    }
    paths = Array.isArray(r.value) ? r.value : [];
    if (!paths.length) {
      showScanStatus('NO MUSIC FOUND IN THAT FOLDER (MP3, WAV, OGG, M4A, AAC, FLAC)');
      hideScanStatusAfter(3500);
      return null;
    }
  }
  const tracks = [];
  for (let i = 0; i < paths.length; i++) {
    showScanStatus(`READING SONG ${i + 1} / ${paths.length}…`);
    // eslint-disable-next-line no-await-in-loop
    const duration = await probeDurationForEntry('local', paths[i]);
    if (duration > 0) tracks.push({ path: paths[i], duration });
  }
  if (!tracks.length) {
    showScanStatus(kind === 'file' ? 'COULD NOT READ THAT SONG — NO MUSIC SET' : 'COULD NOT READ ANY SONG IN THAT FOLDER — NO MUSIC SET', 5000);
    return null;
  }
  const current = ch.files.includes(file) ? file : ch.files.find((f) => isSlideshowFile(f) && f.path === file.path);
  if (!current) { hideScanStatus(); return null; }
  const updated = withSlideshowMusic(current, buildSlideshowMusic({ kind, ref, tracks }));
  replaceSlideshow(ch, current, updated, { label: `Music for ${getDisplayTitle(current)}` });
  const skipped = paths.length - tracks.length;
  showScanStatus(`MUSIC SET — ${tracks.length} SONG${tracks.length === 1 ? '' : 'S'}${skipped ? `, ${skipped} UNREADABLE SKIPPED` : ''}`, skipped ? 5000 : 2500);
  return updated;
}

/**
 * Removes a slideshow's background music.
 * @param {object} ch The channel config.
 * @param {object} file The slideshow entry.
 * @returns {object} The updated entry.
 */
export function clearSlideshowMusic(ch, file) {
  const updated = withSlideshowMusic(file, null);
  replaceSlideshow(ch, file, updated, { label: `Remove music from ${getDisplayTitle(file)}` });
  return updated;
}

/**
 * Changes a slideshow's music shuffle and/or volume. The songs are kept.
 * @param {object} ch The channel config.
 * @param {object} file The slideshow entry.
 * @param {object} changes `{ shuffle?, volume? }` (volume 0-100).
 * @returns {object} The updated entry.
 */
export function setSlideshowMusicOptions(ch, file, changes) {
  const updated = withSlideshowMusicOptions(file, changes);
  const what = changes.volume != null ? 'Music volume' : 'Music shuffle';
  replaceSlideshow(ch, file, updated, { label: `${what} for ${getDisplayTitle(file)}`, coalesce: `slideshow-music:${ch.number}:${file.path}:${what}` });
  return updated;
}
