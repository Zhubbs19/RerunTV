// The program DETAILS card (toggled with I) — a per-file title/description/
// tags readout, either for whatever's live-playing on the current channel or
// (with the guide open) whichever program is currently highlighted there.
// Purely a display of data authored elsewhere (a file's title/description/
// tags — see buildTitlesPanel, setup-panels.js); this module owns no state
// of its own beyond the overlay's show/hide.
import { detailsDescriptionEl, detailsMetaEl, detailsOverlayEl, detailsPosterEl, detailsTagsEl, detailsTitleEl } from '../core/dom.js';
import { getChannel } from '../core/channels.js';
import { computeLivePosition, resolveActiveSource } from '../core/schedule.js';
import { S, viewNow } from '../core/state.js';
import { explainLayers } from '../core/schedule-query.js';
import { getDisplayTitle } from '../core/util.js';
import { describeWhyAiring } from '../core/why-airing.js';
import { episodeLabel, formatAirDate, programDetails } from '../library/program-details.js';
import { currentUiMode } from '../cable-guide/mode.js';
import { CABLE_GUIDE_UI } from '../cable-guide/model.js';
import { hideDetailsPage, showDetailsPage } from '../cable-guide/details-page.js';
import { AD_ACTIONS, adLevelOn, adName, adOnScreen, stepAdLevel } from './ad-airs-actions.js';
import { formatById } from '../core/formats.js';

let detailsPreviouslyFocused = null;

// A poster only ever came from an opt-in metadata match, so for most
// libraries this card had no image on it at all. Falling back to a frame out
// of the file itself needs nothing external — the setup screen's thumbnails
// already pull one the same way (buildMediaThumb, setup-util.js) — the only
// difference here is rendering it to a data URL so it can feed the existing
// <img> rather than swapping the element for a <video>.
//
// A paused <video> seeked to a frame, NOT a canvas snapshot. Media is served
// from app://media while the page itself is app://bundle — different hosts
// on a `standard` scheme, so different origins, and the media handler
// deliberately sends no Access-Control-Allow-Origin (only the bundle and
// plugin routes do). Drawing that video to a canvas therefore taints it and
// toDataURL throws, which is exactly what happened the first time this was
// built. Widening CORS on the media route to get a thumbnail would be a poor
// trade; showing the video element itself costs nothing and is the same
// thing the setup screen's thumbnails already do.
const POSTER_FRAME_TIMEOUT_MS = 6000;
const AUDIO_ONLY_RE = /\.(mp3|m4a|flac|wav|ogg|opus|aac|wma)$/i;
// Files that produced no frame — audio-only, a codec Chromium won't decode,
// a path that has since moved. Remembered so a hopeless file isn't retried
// every time its card opens.
const posterFrameFailures = new Set();
// Only the newest request may reveal the element: opening the card, closing
// it, and opening it on another channel faster than a seek completes would
// otherwise show the first file's frame on the second file's card.
let posterRequestToken = 0;
let posterVideoEl = null;

/**
 * Creates the hidden video element used for a poster frame, once, next to the poster image.
 * @returns {?HTMLVideoElement} The element, or null when the card has no poster slot.
 */
function ensurePosterVideo() {
  if (posterVideoEl || !detailsPosterEl || !detailsPosterEl.parentNode) return posterVideoEl;
  posterVideoEl = document.createElement('video');
  // Same class as the <img> so it inherits the card's poster sizing/framing
  // rather than needing a parallel rule in the stylesheet.
  posterVideoEl.className = detailsPosterEl.className;
  // ...except its shape: a frame out of the file is widescreen (or 4:3), and
  // the poster's 2:3 box cropped it down to a sliver of someone's face.
  posterVideoEl.classList.add('details-poster-frame', 'hidden');
  posterVideoEl.muted = true;
  posterVideoEl.playsInline = true;
  posterVideoEl.preload = 'metadata';
  posterVideoEl.tabIndex = -1;
  posterVideoEl.setAttribute('aria-hidden', 'true');
  detailsPosterEl.parentNode.insertBefore(posterVideoEl, detailsPosterEl.nextSibling);
  return posterVideoEl;
}

/**
 * Hides the poster frame, releases its source and cancels any frame request in flight.
 */
function hidePosterFrame() {
  posterRequestToken += 1;
  if (!posterVideoEl) return;
  posterVideoEl.classList.add('hidden');
  posterVideoEl.removeAttribute('src');
  posterVideoEl.load();
}

/**
 * Shows a frame from a local video file as the card's poster, once it has seeked. Skips non-local, audio and previously failed files.
 * @param {?object} file The file entry.
 */
function applyPosterFrame(file) {
  const path = file && file.path;
  // Only local video: a provider-backed ref would mean a network fetch just
  // to decorate a card, and an audio file has no frame to pull.
  if (!path || (file.source && file.source !== 'local') || AUDIO_ONLY_RE.test(path)) return;
  if (posterFrameFailures.has(path)) return;
  const video = ensurePosterVideo();
  if (!video) return;
  const token = ++posterRequestToken;

  let settled = false;
  const fail = () => {
    if (settled) return;
    settled = true;
    posterFrameFailures.add(path);
    if (token === posterRequestToken) video.classList.add('hidden');
  };
  const reveal = () => {
    if (settled) return;
    settled = true;
    if (token === posterRequestToken) video.classList.remove('hidden');
  };

  const onMeta = () => {
    // A quarter in, same as the setup thumbnails: far enough past a black
    // opening frame or a distributor logo to usually be the programme
    // itself, capped so a three-hour film doesn't seek ten minutes deep.
    video.currentTime = video.duration > 1 ? Math.min(video.duration / 4, 600) : 0;
  };
  video.addEventListener('loadedmetadata', onMeta, { once: true });
  video.addEventListener('seeked', reveal, { once: true });
  video.addEventListener('error', fail, { once: true });
  setTimeout(fail, POSTER_FRAME_TIMEOUT_MS);

  Promise.resolve(window.api.toFileUrl(path)).then((url) => {
    if (token !== posterRequestToken) return;
    video.src = url;
  }).catch(fail);
}

/**
 * A local poster is a path on disk; the card shows it through the app's file
 * URL, resolved asynchronously, so a stale answer for the previous program
 * is dropped by the same token the frame capture uses.
 * @param {string} posterPath The poster image's path on disk.
 */
function showLocalPoster(posterPath) {
  const token = ++posterRequestToken;
  window.api.toFileUrl(posterPath).then((url) => {
    if (token !== posterRequestToken || !url) return;
    detailsPosterEl.src = url;
    detailsPosterEl.classList.remove('hidden');
  }).catch(() => {});
}

/**
 * Fills the DETAILS card for a file: title, series and episode, channel, air time, why it is airing, description, poster, tags and, when enabled, first aired and cast.
 * @param {?object} file The file entry, or null for an empty card.
 * @param {object} ctx Context: `channelNumber`, `channelName`, `airTime` and `why`, all optional.
 */
function populateDetails(file, ctx) {
  detailsTitleEl.textContent = file ? getDisplayTitle(file) : 'NO INFO AVAILABLE';
  const info = programDetails(file);
  const credits = !(S.config.display && S.config.display.programInfoCredits === false);

  const metaParts = [];
  // The series and episode, when a source knows them and the title isn't
  // already the series' own name.
  const episode = episodeLabel(info);
  if (info.seriesName && info.seriesName !== detailsTitleEl.textContent) metaParts.push([info.seriesName, episode].filter(Boolean).join(' · '));
  else if (episode) metaParts.push(episode);
  if (ctx.channelNumber != null) {
    metaParts.push(`CH ${ctx.channelNumber}${ctx.channelName ? ' — ' + ctx.channelName : ''}`);
  }
  if (ctx.airTime) metaParts.push(ctx.airTime);
  if (ctx.why) metaParts.push(ctx.why);
  detailsMetaEl.textContent = metaParts.join('   ·   ');
  // The cable-guide page draws its own (as tiles beside Back), so the card's strip is legacy only.
  renderAdStrip(currentUiMode() === CABLE_GUIDE_UI ? null : (ctx.ad || null));

  detailsDescriptionEl.textContent = (file && file.description && file.description.trim())
    ? file.description.trim()
    : 'No description added yet — add one from this channel\'s EDIT → TITLES tab in setup.';

  // Poster + cast come from an opt-in metadata match (a plugin's own
  // registerTitleRowAction on the TITLES tab — see setup-panels.js) or a
  // poster file beside the media (LIBRARY SYNC › DETAILS FROM YOUR FILES);
  // most files have neither, so both are hidden whenever they're missing
  // rather than showing a broken image or empty row.
  const posterUrl = info.imageUrl;
  if (detailsPosterEl) {
    if (posterUrl) {
      hidePosterFrame(); // cancels any frame seek still in flight
      detailsPosterEl.src = posterUrl;
      detailsPosterEl.classList.remove('hidden');
    } else if (info.posterPath && window.api && typeof window.api.toFileUrl === 'function') {
      hidePosterFrame();
      detailsPosterEl.classList.add('hidden');
      showLocalPoster(info.posterPath);
    } else {
      hidePosterFrame();
      // Hidden first, then filled in if a frame can be pulled out of the
      // file itself — the capture is asynchronous, and a card that popped
      // open holding the previous programme's image while it ran would be
      // worse than one that simply has no image.
      detailsPosterEl.classList.add('hidden');
      applyPosterFrame(file);
    }
  }

  detailsTagsEl.innerHTML = '';
  ((file && file.tags) || []).forEach((t) => {
    const tag = document.createElement('span');
    tag.className = 'details-tag';
    tag.textContent = t.toUpperCase();
    detailsTagsEl.appendChild(tag);
  });

  if (!credits) return;
  if (info.firstAired) {
    const aired = document.createElement('span');
    aired.className = 'details-tag details-aired';
    aired.textContent = `FIRST AIRED ${formatAirDate(info.firstAired.date).toUpperCase()}${info.firstAired.network ? ` · ${info.firstAired.network.toUpperCase()}` : ''}`;
    detailsTagsEl.appendChild(aired);
  }
  if (info.cast.length) {
    const castLabel = document.createElement('span');
    castLabel.className = 'details-tag details-cast';
    castLabel.textContent = `CAST: ${info.cast.join(', ')}`;
    detailsTagsEl.appendChild(castLabel);
  }
}

/**
 * During a commercial: the ad on screen, how often it airs on this channel, and AIR MORE / AIR LESS /
 * NEVER HERE (tv/ad-airs-actions.js). Removed when no ad is on screen.
 * @param {?{ch: object, entry: object}} ad The ad on screen and its channel, or null.
 */
function renderAdStrip(ad) {
  let strip = document.getElementById('details-ad');
  if (!ad) { if (strip) strip.remove(); return; }
  if (!strip) {
    strip = document.createElement('div');
    strip.id = 'details-ad';
    strip.className = 'details-ad';
    detailsMetaEl.after(strip);
  }
  const text = document.createElement('div');
  text.className = 'details-ad-text';
  const draw = () => { text.textContent = `ON NOW: ${adName(ad.entry).toUpperCase()}   ·   AIRS ${adLevelOn(ad.ch, ad.entry).label.toUpperCase()} ON THIS CHANNEL`; };
  draw();
  const buttons = AD_ACTIONS.map(([how, label]) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn details-ad-btn', textContent: label });
    b.dataset.adAction = how;
    b.addEventListener('click', (e) => { e.stopPropagation(); stepAdLevel(ad.ch, ad.entry, how); draw(); });
    return b;
  });
  const row = document.createElement('div');
  row.className = 'details-ad-actions';
  row.append(...buttons);
  strip.replaceChildren(text, row);
}

/**
 * Opens the DETAILS card for a file, as a program info page in the cable-guide layout, and focuses it.
 * @param {?object} file The file entry.
 * @param {object} [ctx] Context: `channelNumber`, `channelName`, `airTime` and `why`, all optional.
 */
export function showDetailsOverlay(file, ctx) {
  if (detailsOverlayEl.classList.contains('hidden')) detailsPreviouslyFocused = document.activeElement;
  populateDetails(file, ctx || {});
  // The cable-guide layout shows this as a program info page.
  if (currentUiMode() === CABLE_GUIDE_UI) {
    showDetailsPage(detailsOverlayEl, { title: detailsTitleEl.textContent, file, ctx: ctx || {}, onBack: hideDetailsOverlay });
  }
  detailsOverlayEl.classList.remove('hidden');
  requestAnimationFrame(() => detailsOverlayEl.focus({ preventScroll: true }));
}

/**
 * Closes the DETAILS card and gives focus back to where it was.
 */
export function hideDetailsOverlay() {
  detailsOverlayEl.classList.add('hidden');
  hideDetailsPage(detailsOverlayEl);
  if (detailsPreviouslyFocused && detailsPreviouslyFocused.isConnected && detailsPreviouslyFocused.getClientRects().length && detailsPreviouslyFocused.focus) {
    detailsPreviouslyFocused.focus({ preventScroll: true });
  } else if (document.activeElement && document.activeElement.blur) {
    document.activeElement.blur();
  }
  detailsPreviouslyFocused = null;
}

/**
 * Live-playback entry point (the I key outside the guide) — shows details
 * for whatever's actually airing on the current channel right now. A silent
 * no-op on a virtual channel or an empty one, where there's no real file to
 * describe, rather than popping up an empty/misleading card.
 */
export function showDetailsForCurrentChannel() {
  if (!S.config.details || S.config.details.enabled === false) return;
  const ch = getChannel(S.currentNumber);
  if (!ch) return;
  const pos = computeLivePosition(ch);
  if (!pos || !pos.file) return;
  let why = '';
  try { why = describeWhyAiring(explainLayers(ch, viewNow())); } catch { /* the card still shows without it */ }
  // A fitted slot's format (docs/design/20 C3), as a station's log would say it.
  try {
    const src = resolveActiveSource(ch, viewNow());
    const format = src && src.fit && src.fit.format ? formatById(src.fit.format, S.config) : null;
    if (format) why = [why, `Formatted as ${format.label}`].filter(Boolean).join(' · ');
  } catch { /* the card still shows without it */ }
  const adEntry = adOnScreen(ch);
  showDetailsOverlay(pos.file, { channelNumber: ch.number, channelName: ch.name, why, ad: adEntry ? { ch, entry: adEntry } : null });
}
