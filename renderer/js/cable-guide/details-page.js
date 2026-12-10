// The info card (I on live TV, INFO in the guide's actions) as a program info
// page on the cable-guide layout: the shared header with the picture in its
// corner — title, time and rating, channel — then the description (with any
// matched cast as its last sentence), and a
// Back tile with its meaning underneath, like the guide's program info.
// tv/details.js still fills the legacy card; this draws next to it inside
// #details-overlay while the cable-guide layout is on.
import { S, viewNow } from '../core/state.js';
import { getChannel, formatChannelNumber, sortedChannels } from '../core/channels.js';
import { getChannelSchedule } from '../core/schedule.js';
import { channelCallLetters } from '../guide/model.js';
import { createGuideHeader } from './header.js';
import { iconSvg } from './icons.js';
import { guideRange, guideShortDay, menuLabel, programDescription, programHeading } from './model.js';
import { creditSentences, episodeLabel, programDetails } from '../library/program-details.js';
import { escapeHtml, getDisplayTitle } from '../core/util.js';
import { isHiddenForProfile } from '../personal/state.js';
import { hidePictureBox, showPictureBox } from './picture-box.js';
import { AD_ACTIONS, adLevelOn, adName, stepAdLevel } from '../tv/ad-airs-actions.js';

let page = null;
let header = null;
let resizeWatch = null;

/**
 * The airing this file belongs to on that channel around now, for the range.
 * @param {?object} ch The channel config.
 * @param {?object} file The file entry being described.
 * @returns {string} The airing's time range, or '' when it is not on around now.
 */
function airingRange(ch, file) {
  if (!ch || !file) return '';
  const now = viewNow();
  const HALF_DAY = 12 * 3600000;
  const entries = getChannelSchedule(ch, now - HALF_DAY, now + HALF_DAY);
  const entry = entries.find((e) => e.start <= now && e.end > now && e.file.path === file.path)
    || entries.find((e) => e.end > now && e.file.path === file.path);
  return entry ? guideRange(new Date(entry.start), new Date(entry.end), !!(S.config.display && S.config.display.clock24)) : '';
}

const NEXT_AIRINGS = 4;
const NEXT_HORIZON_MS = 3 * 86400000;

/**
 * The show's next airings on any channel that can air it, after the one on now (docs/design/22 §11):
 * the same series, or the same file for a movie or special.
 * @param {?object} file The file entry being described.
 * @param {?object} here The channel it's on, searched first.
 * @returns {Array<{ch: object, entry: object}>} Up to four airings, soonest first.
 */
function nextAirings(file, here) {
  if (!file) return [];
  const now = viewNow();
  const series = programDetails(file).seriesName;
  const sameShow = (f) => f && (f.path === file.path || (series && programDetails(f).seriesName === series));
  // Only channels that hold the show: expanding every channel's three days would be slow.
  const holds = (ch) => [...(ch.files || []), ...(ch.blocks || []).flatMap((b) => b.files || [])].some(sameShow);
  const channels = sortedChannels().filter((ch) => !ch.hidden && !isHiddenForProfile(ch.number) && (ch === here || holds(ch)));
  const found = [];
  channels.forEach((ch) => {
    getChannelSchedule(ch, now, now + NEXT_HORIZON_MS).forEach((entry) => {
      if (entry.start > now && sameShow(entry.file)) found.push({ ch, entry });
    });
  });
  return found.sort((a, b) => a.entry.start - b.entry.start).slice(0, NEXT_AIRINGS);
}

/**
 * Draws or refreshes the program info page inside the details overlay.
 * @param {HTMLElement} overlay The `#details-overlay` element.
 * @param {object} opts What to describe.
 * @param {string} opts.title Fallback title when the file has none.
 * @param {?object} opts.file The file entry being described.
 * @param {object} opts.ctx Card context (`channelNumber`, `channelName`, `airTime`, `why`).
 * @param {Function} opts.onBack Called when the Back tile is pressed.
 */
export function showDetailsPage(overlay, { title, file, ctx, onBack }) {
  if (!page) {
    page = document.createElement('div');
    page.className = 'cg-surface cg-details';
    // The description, then the cast, then the show's next airings, then the tiles (docs/design/22 §11).
    page.innerHTML = `<div class="cg-frame">
      <div class="cg-details-body">
        <div class="cg-details-desc"></div>
        <div class="cg-details-cast"></div>
        <div class="cg-details-next"></div>
      </div>
      <div class="cg-details-extra"></div>
      <div class="cg-tiles"><button type="button" class="cg-tile focus" aria-label="Back">${iconSvg('back')}</button></div>
      <div class="cg-tile-meaning">Go back</div>
    </div>`;
    header = createGuideHeader();
    page.querySelector('.cg-frame').prepend(header.el);
    overlay.appendChild(page);
  }
  page.querySelector('.cg-tile[aria-label="Back"]').onclick = (e) => { e.stopPropagation(); onBack(); };
  // During a commercial: AIR MORE / AIR LESS / NEVER HERE for the ad on screen (tv/ad-airs-actions.js).
  const tiles = page.querySelector('.cg-tiles');
  tiles.querySelectorAll('.cg-ad-tile').forEach((t) => t.remove());
  const adLine = () => (ctx.ad ? `Ad: ${adName(ctx.ad.entry)} · airs ${adLevelOn(ctx.ad.ch, ctx.ad.entry).label.toLowerCase()} on this channel` : '');
  if (ctx.ad) {
    AD_ACTIONS.forEach(([how, label]) => {
      const t = Object.assign(document.createElement('button'), { type: 'button', className: 'cg-tile cg-ad-tile', textContent: label });
      t.dataset.adAction = how;
      t.onclick = (e) => {
        e.stopPropagation();
        stepAdLevel(ctx.ad.ch, ctx.ad.entry, how);
        page.querySelector('.cg-details-extra').textContent = [adLine(), ctx.why && menuLabel(ctx.why)].filter(Boolean).join('  ·  ');
      };
      tiles.insertBefore(t, tiles.lastElementChild);
    });
  }
  const ch = ctx.channelNumber != null ? getChannel(ctx.channelNumber) : null;
  const rating = file ? (file.rating === 'NONE' ? '' : (file.rating || (ch && ch.rating) || '')) : '';
  const time = airingRange(ch, file) || ctx.airTime || '';
  const channel = ctx.channelNumber != null
    ? `${formatChannelNumber(ctx.channelNumber)} ${(ch && channelCallLetters(ch)) || ctx.channelName || ''}`.trim()
    : '';
  header.setProgram({ title: programHeading(file, title), time, channel, rating, ch });
  const credits = !(S.config.display && S.config.display.programInfoCredits === false);
  const description = programDescription(file && typeof file.description === 'string' ? file.description : '', file, { credits: false });
  const desc = page.querySelector('.cg-details-desc');
  desc.textContent = description || 'No description available.';
  desc.classList.toggle('cg-info-desc-empty', !description);
  // The cast and first airing on a line of their own, under the description.
  page.querySelector('.cg-details-cast').textContent = credits && file ? creditSentences(programDetails(file)) : '';
  const clock24 = !!(S.config.display && S.config.display.clock24);
  const next = nextAirings(file, ch);
  page.querySelector('.cg-details-next').innerHTML = next.length
    ? `<div class="cg-details-next-head">Next Airings</div>${next.map(({ ch: c, entry }) => {
      const details = programDetails(entry.file);
      const episode = [episodeLabel(details), details.episodeTitle || (entry.file.path === (file && file.path) ? '' : getDisplayTitle(entry.file))].filter(Boolean).join(' ');
      return `<div class="cg-details-next-row"><span class="cg-details-next-when">${escapeHtml(guideShortDay(entry.start, viewNow()))} ${escapeHtml(guideRange(new Date(entry.start), new Date(entry.end), clock24))}</span>`
        + `<span class="cg-details-next-chan">${escapeHtml(`${formatChannelNumber(c.number)} ${channelCallLetters(c) || c.name || ''}`.trim())}</span>`
        + `<span class="cg-details-next-ep">${escapeHtml(episode)}</span></div>`;
    }).join('')}`
    : '';
  // "Why it's on" is written in caps for the legacy card.
  // Tags are ids people type (movie_channel); show them as words.
  const tags = ((file && file.tags) || []).map((tag) => String(tag).replace(/_+/g, ' ').trim()).filter(Boolean).join(', ');
  const extra = [adLine(), ctx.why && menuLabel(ctx.why), tags].filter(Boolean).join('  ·  ');
  page.querySelector('.cg-details-extra').textContent = extra;
  overlay.classList.add('cg-details-open');
  const crt = overlay.closest('.crt');
  showPictureBox(crt);
  fitDescription();
  if (!resizeWatch && typeof ResizeObserver !== 'undefined' && crt) {
    resizeWatch = new ResizeObserver(() => { if (page) { showPictureBox(crt); fitDescription(); } });
    resizeWatch.observe(crt);
  }
}

/**
 * Clamps the description to the whole lines that fit between the header and the line under it, so
 * a long description at a big guide size ends in an ellipsis instead of running under the Back tile.
 */
function fitDescription() {
  const desc = page && page.querySelector('.cg-details-desc');
  if (!desc) return;
  // Measure the room between the CSS top and bottom, then shrink the box to
  // exactly the lines shown, so no part of the next line peeks out below.
  desc.style.webkitLineClamp = 'none';
  desc.style.height = '';
  desc.style.bottom = '';
  const lineHeight = parseFloat(getComputedStyle(desc).lineHeight);
  if (!(lineHeight > 0)) return;
  const lines = Math.max(1, Math.floor((desc.clientHeight + 1) / lineHeight));
  desc.style.webkitLineClamp = String(lines);
  desc.style.bottom = 'auto';
  desc.style.height = `${lines * lineHeight}px`;
}

/**
 * Removes the program info page and releases its header, watcher and picture box.
 * @param {HTMLElement} overlay The `#details-overlay` element.
 */
export function hideDetailsPage(overlay) {
  if (resizeWatch) { resizeWatch.disconnect(); resizeWatch = null; }
  if (header) { header.destroy(); header = null; }
  if (page) { page.remove(); page = null; }
  overlay.classList.remove('cg-details-open');
  hidePictureBox();
}
