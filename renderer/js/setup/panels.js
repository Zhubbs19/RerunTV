// Per-channel edit-tab panels: FOLDERS (with each photo slideshow's seconds per
// photo, rescan and background-music line) and channel identity live here; TITLES,
// ADS/commercials and the LOGO/overlay panels live in titles-panel.js,
// ad-panels.js and overlay-panels.js and are re-exported below so importers
// keep using this module. SCHEDULE + CALENDAR live in schedule.js; channel-list/
// bulk-action rendering lives in channels.js.
import { themePackEntries } from '../plugin/host.js';
import {
  addPhotoSlideshowToChannel, clearSlideshowMusic, pickFilesForChannel, pickSlideshowMusic, removeFileFromChannel,
  removeFolderFromChannel, rescanSlideshow, setSlideshowMusicOptions, setSlideshowPhotoSeconds,
} from './channels.js';
import {
  MAX_PHOTO_SECONDS, MIN_PHOTO_SECONDS, clampMusicVolume, clampPhotoSeconds, hasSlideshowMusic, isSlideshowFile,
  photoSecondsOf,
} from '../core/slideshow.js';
import { getDisplayTitle } from '../core/util.js';
import { commitOwnerFields, safeApi } from './util.js';
import { confirmDialog } from './dialogs.js';

export { buildTitlesPanel } from './titles-panel.js';
export { buildChannelAdsPanel, buildCommercialsPanel } from './ad-panels.js';
export { buildLogoBugPanel, buildCreditsSpeedupPanel, buildDynamicOverlaysPanel, buildTickerLayoutPanel } from './overlay-panels.js';

/**
 * Builds a channel's FOLDERS panel: the folders, single files and photo slideshows it airs, with add and remove controls.
 * A slideshow's row also carries its seconds per photo and RESCAN PHOTOS, with its music line beneath.
 * @param {object} ch The channel config (edited in place).
 * @param {HTMLElement} panelEl The panel to draw into (emptied first).
 */
export function buildFoldersPanel(ch, panelEl) {
  panelEl.innerHTML = '';

  const list = document.createElement('div');
  list.className = 'titles-list';

  (ch.folders || []).forEach((entry) => {
    const row = document.createElement('div');
    row.className = 'folder-row';

    const display = entry.label || entry.ref;
    const path = document.createElement('span');
    path.className = 'folder-row-path';
    path.textContent = entry.source && entry.source !== 'local' ? `[${entry.source}] ${display}` : display;
    path.title = display;
    row.appendChild(path);

    const count = ch.files.filter((f) => f.folder === entry.id).length;
    const countEl = document.createElement('span');
    countEl.className = 'folder-row-count';
    countEl.textContent = `${count} video${count === 1 ? '' : 's'}`;
    row.appendChild(countEl);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn remove-btn';
    removeBtn.textContent = 'REMOVE';
    removeBtn.addEventListener('click', async () => {
      if (!(await confirmDialog(`Remove this folder (${count} video${count === 1 ? '' : 's'}) from the channel?`))) return;
      removeFolderFromChannel(ch, entry);
    });
    row.appendChild(removeBtn);

    list.appendChild(row);
  });

  // Videos added one at a time (ADD FILES, or dropped onto the channel) are not
  // part of any folder, so they get their own rows, each removable by itself.
  const looseFiles = ch.files.filter((f) => !f.folder);
  looseFiles.forEach((file) => {
    const row = document.createElement('div');
    row.className = 'folder-row';
    let musicRow = null;

    const name = document.createElement('span');
    name.className = 'folder-row-path';
    name.textContent = getDisplayTitle(file);
    name.title = file.path;
    row.appendChild(name);

    const countEl = document.createElement('span');
    countEl.className = 'folder-row-count';
    countEl.textContent = 'FILE';
    row.appendChild(countEl);

    if (isSlideshowFile(file)) {
      row.classList.add('slideshow-row');
      countEl.textContent = `SLIDESHOW · ${file.photos.length} PHOTO${file.photos.length === 1 ? '' : 'S'}`;
      // Seconds per photo. The entry is replaced (its duration changes), so
      // later edits must target the current copy, not the one drawn here.
      let current = file;
      const secondsLabel = document.createElement('label');
      secondsLabel.className = 'slideshow-seconds';
      secondsLabel.textContent = 'SEC / PHOTO ';
      const secondsInput = document.createElement('input');
      secondsInput.type = 'number';
      secondsInput.min = String(MIN_PHOTO_SECONDS);
      secondsInput.max = String(MAX_PHOTO_SECONDS);
      secondsInput.value = String(photoSecondsOf(file));
      secondsInput.title = 'How long each photo stays on screen';
      secondsInput.setAttribute('aria-label', `Seconds per photo for ${getDisplayTitle(file)}`);
      secondsInput.addEventListener('change', () => {
        const seconds = clampPhotoSeconds(secondsInput.value);
        secondsInput.value = String(seconds);
        if (seconds === photoSecondsOf(current) || !ch.files.includes(current)) return;
        current = setSlideshowPhotoSeconds(ch, current, seconds);
      });
      secondsLabel.appendChild(secondsInput);
      row.appendChild(secondsLabel);

      const rescanBtn = document.createElement('button');
      rescanBtn.className = 'btn';
      rescanBtn.textContent = 'RESCAN PHOTOS';
      rescanBtn.title = 'Pick up photos added to or removed from this folder';
      rescanBtn.addEventListener('click', async () => {
        if (!ch.files.includes(current)) return;
        const updated = await rescanSlideshow(ch, current);
        if (updated) buildFoldersPanel(ch, panelEl);
      });
      row.appendChild(rescanBtn);
      musicRow = buildSlideshowMusicRow(ch, () => current, (updated) => { current = updated; }, () => buildFoldersPanel(ch, panelEl));
    }

    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn remove-btn';
    removeBtn.textContent = 'REMOVE';
    removeBtn.addEventListener('click', async () => {
      if (!(await confirmDialog(`Remove "${getDisplayTitle(file)}" from the channel? The file itself is not deleted.`))) return;
      // A slideshow's entry is replaced when its photo time changes; remove whichever copy is current.
      const target = ch.files.includes(file) ? file : ch.files.find((f) => !f.folder && f.path === file.path && f.kind === file.kind);
      if (target) removeFileFromChannel(ch, target);
    });
    row.appendChild(removeBtn);

    list.appendChild(row);
    if (musicRow) list.appendChild(musicRow);
  });

  if ((!ch.folders || ch.folders.length === 0) && looseFiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'titles-empty';
    empty.textContent = 'NO FOLDERS OR FILES';
    list.appendChild(empty);
  }

  const addFilesBtn = document.createElement('button');
  addFilesBtn.className = 'btn folder-btn';
  addFilesBtn.textContent = '+ ADD FILES';
  addFilesBtn.title = 'Pick individual videos to add to this channel, instead of a whole folder';
  addFilesBtn.addEventListener('click', () => pickFilesForChannel(ch));

  const addPhotosBtn = document.createElement('button');
  addPhotosBtn.className = 'btn folder-btn';
  addPhotosBtn.textContent = '+ ADD PHOTO SLIDESHOW';
  addPhotosBtn.title = 'Add a folder of photos to this channel; it airs as one slideshow program';
  addPhotosBtn.addEventListener('click', async () => {
    if (await addPhotoSlideshowToChannel(ch)) buildFoldersPanel(ch, panelEl);
  });

  panelEl.appendChild(list);
  panelEl.appendChild(addFilesBtn);
  panelEl.appendChild(addPhotosBtn);
}

/**
 * The background-music line under a slideshow's row: what plays, and buttons
 * to pick a music folder or one song, or remove the music.
 * @param {object} ch The channel config.
 * @param {() => object} getFile Returns the slideshow entry as it now stands.
 * @param {(file: object) => void} setFile Records the entry that replaced it.
 * @param {() => void} redraw Redraws the FOLDERS panel.
 * @returns {HTMLElement} The row.
 */
function buildSlideshowMusicRow(ch, getFile, setFile, redraw) {
  const file = getFile();
  const row = document.createElement('div');
  row.className = 'folder-row slideshow-music-row';

  const label = document.createElement('span');
  label.className = 'folder-row-path';
  if (hasSlideshowMusic(file)) {
    const { music } = file;
    const count = music.tracks.length;
    const name = String(music.ref || '').split(/[\\/]/).filter(Boolean).pop() || '';
    label.textContent = `♪ MUSIC: ${name}${music.kind === 'folder' ? ` (${count} song${count === 1 ? '' : 's'}, looped)` : ' (looped)'}`;
    label.title = music.ref || '';
  } else {
    label.textContent = '♪ NO BACKGROUND MUSIC';
  }
  row.appendChild(label);

  const pick = (kind) => async () => {
    if (!ch.files.includes(getFile())) return;
    const updated = await pickSlideshowMusic(ch, getFile(), kind);
    if (updated) { setFile(updated); redraw(); }
  };
  const folderBtn = document.createElement('button');
  folderBtn.className = 'btn';
  folderBtn.textContent = 'MUSIC FOLDER…';
  folderBtn.title = 'Play every song in a folder, in order, looped, under this slideshow';
  folderBtn.addEventListener('click', pick('folder'));
  row.appendChild(folderBtn);

  const songBtn = document.createElement('button');
  songBtn.className = 'btn';
  songBtn.textContent = 'ONE SONG…';
  songBtn.title = 'Loop one song under this slideshow';
  songBtn.addEventListener('click', pick('file'));
  row.appendChild(songBtn);

  if (hasSlideshowMusic(file)) {
    // Shuffle: a fresh order on every pass through the songs (needs three or more).
    const shuffleLabel = document.createElement('label');
    shuffleLabel.className = 'slideshow-seconds';
    const shuffleBox = document.createElement('input');
    shuffleBox.type = 'checkbox';
    shuffleBox.checked = !!file.music.shuffle;
    shuffleBox.disabled = file.music.tracks.length < 3;
    shuffleLabel.title = shuffleBox.disabled ? 'Shuffle needs three songs or more' : 'Play the songs in a new order on every pass';
    shuffleBox.addEventListener('change', () => {
      if (!ch.files.includes(getFile())) return;
      setFile(setSlideshowMusicOptions(ch, getFile(), { shuffle: shuffleBox.checked }));
    });
    shuffleLabel.append(shuffleBox, document.createTextNode('SHUFFLE'));
    row.appendChild(shuffleLabel);

    // Music volume, under the box's own volume. The readout follows the drag;
    // the change is saved (one undo step) when the slider is let go.
    const volumeLabel = document.createElement('label');
    volumeLabel.className = 'slideshow-seconds slideshow-music-volume';
    volumeLabel.title = 'How loud the music plays, relative to the box volume';
    const volumeText = document.createElement('span');
    const volumeInput = document.createElement('input');
    volumeInput.type = 'range';
    volumeInput.min = '0';
    volumeInput.max = '100';
    volumeInput.step = '5';
    volumeInput.value = String(clampMusicVolume(file.music.volume));
    volumeInput.setAttribute('aria-label', 'Music volume');
    const showVolume = () => { volumeText.textContent = `VOLUME ${volumeInput.value}%`; };
    showVolume();
    volumeInput.addEventListener('input', showVolume);
    volumeInput.addEventListener('change', () => {
      if (!ch.files.includes(getFile())) return;
      setFile(setSlideshowMusicOptions(ch, getFile(), { volume: Number(volumeInput.value) }));
    });
    volumeLabel.append(volumeText, volumeInput);
    row.appendChild(volumeLabel);

    const clearBtn = document.createElement('button');
    clearBtn.className = 'btn remove-btn';
    clearBtn.textContent = 'NO MUSIC';
    clearBtn.title = 'Play this slideshow silently';
    clearBtn.addEventListener('click', () => {
      if (!ch.files.includes(getFile())) return;
      setFile(clearSlideshowMusic(ch, getFile()));
      redraw();
    });
    row.appendChild(clearBtn);
  }
  return row;
}

/**
 * Builds a channel's identity panel: per-channel overrides of the box's broadcast identity settings.
 * @param {object} ch The channel config (edited in place).
 * @param {HTMLElement} panelEl The panel to draw into (emptied first).
 */
export function buildChannelIdentityPanel(ch, panelEl) {
  panelEl.innerHTML = '';
  const identity = ch.broadcastIdentity ? { ...ch.broadcastIdentity } : {};
  const persistIdentity = () => {
    if (Object.keys(identity).length) ch.broadcastIdentity = identity;
    else delete ch.broadcastIdentity;
    commitOwnerFields(ch, ['broadcastIdentity'], { coalesce: `ch:${ch.number}:identity` });
  };
  const intro = document.createElement('div');
  intro.className = 'titles-empty';
  intro.textContent = 'Optional channel identity overrides. Leave a field on Inherit to follow the box theme and box-wide signal copy.';

  function selectField(label, key, options) {
    const wrap = document.createElement('label');
    wrap.className = 'channel-identity-field';
    wrap.append(document.createTextNode(label));
    const select = document.createElement('select');
    select.className = 'block-hour-select';
    options.forEach(([value, text]) => {
      const option = document.createElement('option'); option.value = value; option.textContent = text; select.appendChild(option);
    });
    select.value = identity[key] || '';
    select.addEventListener('change', () => {
      if (select.value) identity[key] = select.value; else delete identity[key];
      persistIdentity();
    });
    wrap.appendChild(select);
    return wrap;
  }

  function textOverrideField(label, key, maxLength, placeholder) {
    const wrap = document.createElement('label');
    wrap.className = 'channel-identity-field channel-identity-field-wide';
    wrap.append(document.createTextNode(label));
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'title-row-input';
    input.maxLength = maxLength;
    input.placeholder = placeholder;
    input.value = typeof identity[key] === 'string' ? identity[key] : '';
    input.addEventListener('input', () => {
      const value = input.value.slice(0, maxLength);
      if (value) identity[key] = value; else delete identity[key];
      persistIdentity();
    });
    wrap.appendChild(input);
    return wrap;
  }

  const grid = document.createElement('div');
  grid.className = 'channel-identity-grid';
  grid.append(
    selectField('THEME / ERA', 'theme', [['', 'INHERIT BOX THEME'], ...themePackEntries().map((entry) => [entry.id, entry.label])]),
    selectField('TUNE SOUND', 'tuneSfx', [['', 'INHERIT THEME'], ['soft', 'SOFT CHIME'], ['analog', 'ANALOG STATIC'], ['digital', 'DIGITAL CHIRP'], ['silent', 'SILENT']]),
    selectField('TUNING STATIC', 'staticStyle', [['', 'INHERIT THEME'], ['noise', 'CLASSIC NOISE'], ['quiet', 'QUIET BLIP'], ['roll', 'VERTICAL ROLL'], ['tear', 'TEARING SIGNAL'], ['acquire', 'DIGITAL ACQUIRE']]),
    textOverrideField('NO SIGNAL HEADING', 'noSignalTitle', 48, 'INHERIT BOX HEADING'),
    textOverrideField('NO SIGNAL DETAIL', 'noSignalMessage', 120, 'INHERIT BOX DETAIL — {channel} inserts number'),
  );
  function soundOverrideField(labelText, slot) {
    const label = document.createElement('div');
    label.className = 'channel-identity-field';
    label.append(document.createTextNode(labelText));
    const status = document.createElement('span');
    status.className = 'custom-sound-status';
    const refresh = async () => {
      const value = identity.sounds && identity.sounds[slot];
      status.textContent = value === false ? 'SILENT' : (typeof value === 'string' ? await window.api.basename(value) : 'INHERIT BOX');
    };
    const actions = document.createElement('span');
    actions.className = 'channel-identity-color';
    const choose = document.createElement('button');
    choose.type = 'button'; choose.className = 'btn'; choose.textContent = 'CHOOSE…';
    choose.disabled = !window.api.selectAudio;
    choose.addEventListener('click', async () => {
      const path = await safeApi('Opening the file picker', () => window.api.selectAudio());
      if (!path) return;
      identity.sounds = { ...(identity.sounds || {}), [slot]: path };
      persistIdentity(); refresh();
    });
    const inherit = document.createElement('button');
    inherit.type = 'button'; inherit.className = 'btn'; inherit.textContent = 'INHERIT';
    inherit.addEventListener('click', () => {
      if (identity.sounds) delete identity.sounds[slot];
      if (identity.sounds && !Object.keys(identity.sounds).length) delete identity.sounds;
      persistIdentity(); refresh();
    });
    const silent = document.createElement('button');
    silent.type = 'button'; silent.className = 'btn'; silent.textContent = 'SILENT';
    silent.addEventListener('click', () => {
      identity.sounds = { ...(identity.sounds || {}), [slot]: false };
      persistIdentity(); refresh();
    });
    actions.append(choose, inherit, silent);
    label.append(status, actions);
    refresh();
    return label;
  }
  grid.append(
    soundOverrideField('CUSTOM TUNE SOUND', 'channelTune'),
    soundOverrideField('CUSTOM CARD SOUND', 'card'),
  );
  [['PRIMARY ACCENT', 'accent'], ['SECONDARY ACCENT', 'accent2'], ['STATIC TINT', 'staticTint']].forEach(([labelText, key]) => {
    const label = document.createElement('label');
    label.className = 'channel-identity-field';
    label.append(document.createTextNode(labelText));
    const input = document.createElement('input');
    input.type = 'color'; input.value = identity[key] || (key === 'accent2' ? '#56d9ff' : '#f4cf3f');
    const enabled = document.createElement('input');
    enabled.type = 'checkbox'; enabled.checked = !!identity[key]; enabled.title = `Override ${labelText.toLowerCase()}`;
    const row = document.createElement('span'); row.className = 'channel-identity-color'; row.append(enabled, input);
    const commit = () => { if (enabled.checked) identity[key] = input.value; else delete identity[key]; persistIdentity(); };
    enabled.addEventListener('change', commit); input.addEventListener('input', () => { enabled.checked = true; commit(); });
    label.appendChild(row); grid.appendChild(label);
  });
  // The artist / song card a music-video channel shows as each video starts
  // and ends (playback/track-card.js). Per channel, off by default; the Music
  // Television preset turns it on when it builds a channel.
  const trackWrap = document.createElement('label');
  trackWrap.className = 'channel-identity-field channel-identity-field-wide';
  trackWrap.append(document.createTextNode('ARTIST / SONG CARD'));
  const trackRow = document.createElement('span');
  trackRow.className = 'channel-identity-color';
  const trackEnabled = document.createElement('input');
  trackEnabled.type = 'checkbox';
  trackEnabled.checked = !!(ch.trackCard && ch.trackCard.enabled);
  trackEnabled.title = 'Show the artist and song as each video starts and ends';
  const trackSeconds = document.createElement('select');
  trackSeconds.className = 'block-hour-select';
  [4, 6, 8, 10, 12, 15].forEach((seconds) => {
    const option = document.createElement('option'); option.value = String(seconds); option.textContent = `${seconds} S ON SCREEN`; trackSeconds.appendChild(option);
  });
  trackSeconds.value = String((ch.trackCard && ch.trackCard.seconds) || 8);
  trackSeconds.disabled = !trackEnabled.checked;
  const commitTrack = () => {
    ch.trackCard = trackEnabled.checked ? { enabled: true, atStart: true, atEnd: true, seconds: Number(trackSeconds.value) || 8 } : null;
    trackSeconds.disabled = !trackEnabled.checked;
    commitOwnerFields(ch, ['trackCard'], { coalesce: `ch:${ch.number}:trackCard` });
  };
  trackEnabled.addEventListener('change', commitTrack);
  trackSeconds.addEventListener('change', commitTrack);
  trackRow.append(trackEnabled, trackSeconds);
  trackWrap.appendChild(trackRow);
  grid.appendChild(trackWrap);

  const clear = document.createElement('button');
  clear.className = 'btn'; clear.textContent = 'CLEAR ALL IDENTITY OVERRIDES';
  clear.addEventListener('click', async () => { if (!(await confirmDialog({ title: 'CLEAR IDENTITY OVERRIDES?', message: `Remove every identity override on CH ${ch.number} and go back to the box defaults? You can undo this.`, confirmText: 'CLEAR', danger: true }))) return; delete ch.broadcastIdentity; buildChannelIdentityPanel(ch, panelEl); commitOwnerFields(ch, ['broadcastIdentity'], { label: `Clear CH ${ch.number} identity` }); });
  panelEl.append(intro, grid, clear);
}
