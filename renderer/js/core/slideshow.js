// Photo slideshows as channel content. A folder of photos joins a channel as
// ONE program entry in `ch.files` (or a block's files), not one entry per
// photo:
//
//   { kind: 'slideshow', path: <folder>, photos: [<photo path>, ...],
//     photoSeconds: 8, duration: photos.length * photoSeconds,
//     folder: null, source: 'local' }
//
// so the guide shows one program ("Vacation 2024") rather than hundreds of
// eight-second slivers, and breaks, fit to time slots, UP NEXT and the time
// machine treat it like any other show. Which photo is on screen is a pure
// function of the program offset (slideshowFrameAt), the same property the
// rest of the schedule relies on: tuning in mid-slideshow, scrubbing back an
// hour, or a LAN viewer all land on the same photo with no playback log.
//
// The entry is a loose file (folder: null), so folder rescans and library
// sync leave it alone; its own RESCAN PHOTOS (setup) refreshes the list.
// Pure: no DOM, no state.
import { hashString, mulberry32 } from './util.js';

export const DEFAULT_PHOTO_SECONDS = 8;
export const MIN_PHOTO_SECONDS = 2;
export const MAX_PHOTO_SECONDS = 600;

/**
 * Whether a channel file entry is a photo slideshow rather than a video.
 * @param {?object} file A channel file entry.
 * @returns {boolean} True for a slideshow entry with a photo list.
 */
export function isSlideshowFile(file) {
  return !!(file && file.kind === 'slideshow' && Array.isArray(file.photos));
}

/**
 * Clamps a seconds-per-photo value to the allowed range.
 * @param {*} value The requested seconds.
 * @returns {number} Whole seconds between MIN_PHOTO_SECONDS and MAX_PHOTO_SECONDS, DEFAULT_PHOTO_SECONDS when not a number.
 */
export function clampPhotoSeconds(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_PHOTO_SECONDS;
  return Math.min(MAX_PHOTO_SECONDS, Math.max(MIN_PHOTO_SECONDS, n));
}

/**
 * How long each photo of a slideshow stays on screen.
 * @param {object} file A slideshow entry.
 * @returns {number} Seconds per photo.
 */
export function photoSecondsOf(file) {
  return clampPhotoSeconds(file && file.photoSeconds);
}

/**
 * Builds a slideshow entry for a channel's files.
 * @param {object} opts The slideshow's parts.
 * @param {string} opts.folderPath The photo folder; also the entry's `path` (identity and title).
 * @param {string[]} opts.photos Photo paths in airing order.
 * @param {number} [opts.photoSeconds] Seconds per photo.
 * @returns {object} The entry, with `duration` = photos × seconds.
 */
export function buildSlideshowEntry({ folderPath, photos, photoSeconds }) {
  const seconds = clampPhotoSeconds(photoSeconds);
  const list = (photos || []).filter((p) => typeof p === 'string' && p);
  return {
    path: folderPath,
    kind: 'slideshow',
    photos: list,
    photoSeconds: seconds,
    duration: list.length * seconds,
    folder: null,
    source: 'local',
  };
}

/**
 * A copy of a slideshow entry with new photos and/or a new seconds-per-photo,
 * its duration recomputed. Every other field (title, rating, tags...) is kept.
 * @param {object} file The slideshow entry.
 * @param {object} changes What to change.
 * @param {string[]} [changes.photos] A new photo list.
 * @param {number} [changes.photoSeconds] A new seconds-per-photo.
 * @returns {object} The updated copy.
 */
export function updateSlideshowEntry(file, { photos, photoSeconds } = {}) {
  const list = Array.isArray(photos) ? photos.filter((p) => typeof p === 'string' && p) : file.photos.slice();
  const seconds = photoSeconds != null ? clampPhotoSeconds(photoSeconds) : photoSecondsOf(file);
  return { ...file, photos: list, photoSeconds: seconds, duration: list.length * seconds };
}

/**
 * Which photo a slideshow shows at a point in its program time.
 * @param {object} file A slideshow entry.
 * @param {number} offsetS Seconds into the program: a seek offset (`seekOffsetOf`), program time, not air time.
 * @returns {?object} `{ index, photo, remainingS }` (seconds left on this photo), or null for an empty slideshow.
 */
export function slideshowFrameAt(file, offsetS) {
  if (!isSlideshowFile(file) || !file.photos.length) return null;
  const seconds = photoSecondsOf(file);
  const t = Math.max(0, Number(offsetS) || 0);
  const index = Math.min(file.photos.length - 1, Math.floor(t / seconds));
  return { index, photo: file.photos[index], remainingS: Math.max(0, (index + 1) * seconds - t) };
}

// ---------- Background music ----------
// A slideshow can carry music: `music: { kind: 'folder'|'file', ref, tracks:
// [{ path, duration }], shuffle?, volume? }`. The tracks loop end to end for as
// long as the slideshow airs, measured in the same program time as the photos,
// so which song is playing and how far into it is also a pure function of the
// offset: a tune-in lands mid-song exactly where it would really be.
//
// Shuffle keeps that property: each pass through the playlist is the same
// length, so the pass number is a plain division, and each pass gets its own
// order from a seed of (slideshow, music, pass). `volume` (0-100, default 100)
// scales the music under the box's own volume (playback/power.js applyVolume).

export const DEFAULT_MUSIC_VOLUME = 100;

/**
 * Whether a slideshow has music it can play.
 * @param {?object} file A slideshow entry.
 * @returns {boolean} True when it has at least one track with a length.
 */
export function hasSlideshowMusic(file) {
  return !!(isSlideshowFile(file) && file.music && Array.isArray(file.music.tracks)
    && file.music.tracks.some((t) => t && t.path && t.duration > 0));
}

/**
 * Builds a slideshow's music setting from probed tracks.
 * @param {object} opts The music's parts.
 * @param {string} opts.kind 'folder' or 'file': what the user picked.
 * @param {string} opts.ref The picked folder or file.
 * @param {Array<object>} opts.tracks `{ path, duration }` per track, in play order; tracks without a length are dropped.
 * @returns {object} The `music` value for a slideshow entry.
 */
export function buildSlideshowMusic({ kind, ref, tracks }) {
  return {
    kind: kind === 'file' ? 'file' : 'folder',
    ref,
    tracks: (tracks || []).filter((t) => t && typeof t.path === 'string' && t.duration > 0)
      .map((t) => ({ path: t.path, duration: Number(t.duration) })),
  };
}

/**
 * Clamps a music volume to 0-100.
 * @param {*} value The requested volume.
 * @returns {number} A whole number 0-100, DEFAULT_MUSIC_VOLUME when not a number.
 */
export function clampMusicVolume(value) {
  const n = Math.round(Number(value));
  if (value == null || value === '' || !Number.isFinite(n)) return DEFAULT_MUSIC_VOLUME;
  return Math.min(100, Math.max(0, n));
}

/**
 * How loud a slideshow's music plays, as a gain under the box's volume.
 * @param {?object} file A slideshow entry.
 * @returns {number} 0-1; 1 when no volume is set.
 */
export function slideshowMusicGain(file) {
  const music = file && file.music;
  return clampMusicVolume(music && music.volume) / 100;
}

/**
 * A copy of a slideshow entry with its music's shuffle and/or volume changed. Songs are kept.
 * @param {object} file A slideshow entry with music.
 * @param {object} changes What to change.
 * @param {boolean} [changes.shuffle] Shuffle the songs, a new order on every pass.
 * @param {number} [changes.volume] Music volume, 0-100.
 * @returns {object} The updated copy (unchanged copy when it has no music).
 */
export function withSlideshowMusicOptions(file, { shuffle, volume } = {}) {
  if (!file || !file.music) return { ...file };
  const music = { ...file.music };
  if (shuffle != null) {
    if (shuffle) music.shuffle = true;
    else delete music.shuffle;
  }
  if (volume != null) {
    const v = clampMusicVolume(volume);
    if (v === DEFAULT_MUSIC_VOLUME) delete music.volume;
    else music.volume = v;
  }
  return { ...file, music };
}

/**
 * The song order for one pass through a slideshow's music: as listed, or with
 * shuffle on, a seeded order of its own for each pass. A pass never starts with
 * the song the previous pass ended on. Shuffling needs three songs or more (two
 * would only ever alternate).
 * @param {object} file A slideshow entry with music.
 * @param {Array<object>} tracks Its playable tracks, in listed order.
 * @param {number} pass Which pass through the playlist (0 from the slideshow's start).
 * @returns {Array<object>} The tracks in play order.
 */
function musicOrderForPass(file, tracks, pass) {
  if (!file.music.shuffle || tracks.length < 3) return tracks;
  const shuffled = (n) => {
    const order = tracks.slice();
    const rand = mulberry32(hashString(`${file.path}|${file.music.ref || ''}|${n}`));
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
  };
  const order = shuffled(pass);
  // Only the first two places move, so the previous pass's last song (with three
  // or more songs, never one of those two) is its unadjusted shuffle's last.
  if (pass > 0) {
    const prev = shuffled(pass - 1);
    if (order[0].path === prev[prev.length - 1].path) [order[0], order[1]] = [order[1], order[0]];
  }
  return order;
}

/**
 * A copy of a slideshow entry with its music set or removed. Music never changes the program's length.
 * @param {object} file The slideshow entry.
 * @param {?object} music The new music (buildSlideshowMusic), or null for none.
 * @returns {object} The updated copy.
 */
export function withSlideshowMusic(file, music) {
  const next = { ...file };
  if (music && music.tracks && music.tracks.length) next.music = music;
  else delete next.music;
  return next;
}

/**
 * Which track a slideshow's music is on at a point in its program time, and how far into it.
 * @param {object} file A slideshow entry.
 * @param {number} offsetS Seconds into the program: a seek offset (`seekOffsetOf`), program time.
 * @returns {?object} `{ index, track, offsetS, remainingS }` (seconds into and left on the track), or null with no music.
 */
export function slideshowMusicAt(file, offsetS) {
  if (!hasSlideshowMusic(file)) return null;
  const listed = file.music.tracks.filter((t) => t && t.path && t.duration > 0);
  const total = listed.reduce((sum, t) => sum + t.duration, 0);
  const raw = Math.max(0, Number(offsetS) || 0);
  const pass = Math.floor(raw / total);
  const t = raw - pass * total;
  const tracks = musicOrderForPass(file, listed, pass);
  let acc = 0;
  for (let index = 0; index < tracks.length; index++) {
    const track = tracks[index];
    if (t < acc + track.duration) return { index, track, offsetS: t - acc, remainingS: acc + track.duration - t };
    acc += track.duration;
  }
  const last = tracks.length - 1;
  return { index: last, track: tracks[last], offsetS: tracks[last].duration, remainingS: 0 };
}
