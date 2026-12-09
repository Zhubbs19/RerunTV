// The Flip Bar: the channel banner on the cable-guide layout. It lives inside
// the legacy #guide-overlay (the banner element every banner path already
// shows, hides and times), so the banner hub's browse/actions logic and the
// card timer are shared; this only fills the cable-guide half.
//
// Top line: title (highlight colour), number + call letters, clock. Below:
// Info / Guide (and On Demand, for a library title) buttons on the left, the time range with a rating badge and
// the description on the right.
import { listingNote, listingOf } from '../guide/model.js';
import { S, viewNow } from '../core/state.js';
import { getDisplayTitle } from '../core/util.js';
import { getChannelSchedule } from '../core/schedule.js';
import { formatChannelNumber } from '../core/channels.js';
import { channelCallLetters } from '../guide/model.js';
import { virtualChannelInfo, isVirtualChannel } from '../playback/virtual.js';
import { guideClock, guideRange } from './model.js';
import { setChannelLogo } from './header.js';
import { onDemandEnabled } from '../ondemand/player.js';

/**
 * Looks up an element by id.
 * @param {string} id The element id.
 * @returns {?HTMLElement} The element, or null.
 */
const el = (id) => document.getElementById(id);
const parts = {
  title: el('flip-title'), chan: el('flip-chan'), logo: el('flip-logo'), clock: el('flip-clock'),
  range: el('flip-range'), rating: el('flip-rating'), desc: el('flip-desc'),
  info: el('flip-info'), guide: el('flip-guide'), onDemand: el('flip-ondemand'),
};

let shown = null; // { number, ch, entry } on the bar right now

/**
 * Returns what the bar is showing right now.
 * @returns {?object} `{ number, ch, entry }`, or null before the bar has been filled.
 */
export function flipBarProgram() {
  return shown;
}

/**
 * Wires the two buttons once; the actions come from guide.js so this module
 * never imports the guide back.
 * @param {object} actions The button actions.
 * @param {Function} actions.onInfo Called with the shown `{ number, ch, entry }` when INFO is pressed.
 * @param {Function} actions.onGuide Called when GUIDE is pressed.
 */
export function installFlipBar({ onInfo, onGuide }) {
  if (!parts.info || parts.info.dataset.wired) return;
  parts.info.dataset.wired = 'true';
  parts.info.addEventListener('click', () => { if (shown && shown.entry) onInfo(shown); });
  parts.guide.addEventListener('click', () => onGuide());
  // The HD banner's On Demand button: the airing program's own title in On
  // Demand (docs/design/17). Loaded on first press, so the banner never
  // imports the On Demand screens up front.
  if (parts.onDemand) {
    parts.onDemand.addEventListener('click', async () => {
      const item = shown && shown.entry && shown.entry.file.item;
      if (!item) return;
      document.getElementById('guide-overlay')?.classList.add('hidden');
      const { openOnDemand } = await import('../ondemand/pages.js');
      openOnDemand({ infoFor: item });
    });
  }
}

/**
 * Fills the bar for a channel: what is on now, its time range, rating and description.
 * @param {number} number The channel number.
 * @param {?object} ch The channel config, or null for a virtual or empty channel.
 */
export function fillFlipBar(number, ch) {
  if (!parts.title) return;
  const clock24 = !!(S.config.display && S.config.display.clock24);
  const now = viewNow();
  parts.clock.textContent = guideClock(new Date(now), clock24);
  parts.chan.textContent = `${formatChannelNumber(number)} ${ch ? (channelCallLetters(ch) || ch.name || '') : ''}`.trim();
  if (parts.logo) setChannelLogo(parts.logo, ch, now);

  let entry = null;
  if (!ch && isVirtualChannel(number)) {
    const info = virtualChannelInfo(number);
    parts.title.textContent = info.name || '';
    parts.desc.textContent = info.nowText || '';
  } else if (!ch) {
    parts.title.textContent = (S.config.display && S.config.display.noSignalTitle && S.config.display.noSignalTitle.trim()) || 'No signal';
    parts.desc.textContent = '';
  } else {
    // A wide window: entries are clipped to the one asked for, and the bar
    // shows the whole program's start and end.
    const HALF_DAY = 12 * 3600000;
    entry = getChannelSchedule(ch, now - HALF_DAY, now + HALF_DAY).find((e) => e.start <= now && e.end > now) || null;
    const listing = entry ? listingOf(entry, getDisplayTitle) : null;
    parts.title.textContent = entry ? listing.title : (ch.name || '');
    const description = entry && typeof entry.file.description === 'string' ? entry.file.description.trim() : '';
    // On a grid the episode, NEW and what a special preempted go with the description (docs/design/20 C10).
    const lead = listing && listing.kind ? [listing.episode ? `"${listing.episode}"` : '', listing.isNew && listing.kind === 'slot' ? 'New.' : '', listingNote(listing)].filter(Boolean).join(' ') : '';
    parts.desc.textContent = [lead, description].filter(Boolean).join(' ');
  }
  parts.range.textContent = entry ? guideRange(new Date(entry.start), new Date(entry.end), clock24) : '';
  const rating = entry ? (entry.file.rating === 'NONE' ? null : (entry.file.rating || ch.rating)) : null;
  parts.rating.textContent = rating || '';
  parts.rating.classList.toggle('hidden', !rating);
  parts.info.disabled = !entry;
  // On Demand is offered when what is airing is a library title.
  if (parts.onDemand) parts.onDemand.classList.toggle('hidden', !(entry && entry.file.item && onDemandEnabled()));
  shown = { number, ch, entry };
}
