// Air checks — "mark this moment so I can come back to it."
//
// A broadcaster's air check was a recording of what actually went out over
// the transmitter. This box doesn't need one: the schedule is a pure
// function of (channel, timestamp), so a channel number and an instant on
// the viewing clock are already a complete description of a moment, and
// coming back to it is just shifting the clock the way the guide's
// jump-to-programme and the time machine's break jumps already do. Nothing
// is recorded, nothing is copied, and a mark costs a few dozen bytes.
//
// The tradeoff that buys: a mark is only as stable as the channel's anchor.
// Re-scanning a folder or re-ordering its playback re-anchors the channel
// (see the playback-order editor's own live-impact warning), and a mark made
// before that will land on whatever is airing at that timestamp afterwards,
// which may be a different programme. That's inherent to having no recording
// rather than a bug, and is why a mark stores the title it was made from —
// so the list can still say what it was meant to be pointing at.
import { getChannel } from '../core/channels.js';
import { flashMessage } from '../playback/power.js';
import { tuneToChannel } from '../playback/core.js';
import { computeLivePosition } from '../core/schedule.js';
import { S, viewNow, commitInPlace, setViewedTime } from '../core/state.js';
import { updateTimeShiftBadge } from '../playback/timemachine.js';
import { formatClock, getDisplayTitle } from '../core/util.js';
import { currentProfile, personalCommand } from '../personal/state.js';
import { explainAt } from '../core/schedule-query.js';
import { sourceOf, spotReason } from '../core/program-log.js';

// Enough to be useful as a shortlist without turning the TV menu into a
// scrolling list; older ones drop off the end as new ones are added.
export const AIR_CHECK_MAX = 24;
// How many of them the TV menu offers directly. The full list, with removal,
// lives on the setup screen — the menu is a remote-friendly shortlist, not a
// management surface.
export const AIR_CHECK_MENU_MAX = 6;

/**
 * Returns the live air-check list of the active profile, or the box's.
 * Creates `S.config.airChecks` when it is missing.
 * @returns {Array<object>} The stored marks, in stored order.
 */
function airCheckArray() {
  const profile = currentProfile();
  if (profile) return profile.state.airChecks;
  if (!Array.isArray(S.config.airChecks)) S.config.airChecks = [];
  return S.config.airChecks;
}

/**
 * Replaces the air-check list of the active profile, or the box's.
 * @param {Array<object>} list The new list of marks.
 * @param {object} [opts] Command options (`label`, `skipUndo`).
 */
function saveAirChecks(list, opts = {}) {
  const profile = currentProfile();
  if (profile) {
    profile.state.airChecks = list;
    personalCommand({ type: 'state.set', key: 'airChecks', value: list }).catch((e) => console.warn('[profiles] air-check write failed:', e.message));
  } else {
    S.config.airChecks = list;
    commitInPlace({ type: 'settings.set', path: ['airChecks'], value: list }, opts);
  }
}

/**
 * Newest first — the one you just made is the one you are most likely to
 * want back.
 * @returns {Array<object>} A sorted copy of the marks.
 */
export function airChecks() {
  return airCheckArray().slice().sort((a, b) => b.at - a.at);
}

/**
 * Formats a mark for a list: time, channel and title.
 * @param {object} mark An air-check mark.
 * @returns {string} The label.
 */
export function airCheckLabel(mark) {
  const when = formatClock(new Date(mark.at));
  return `${when} · CH ${mark.channelNumber}${mark.title ? ` · ${mark.title}` : ''}`;
}

/**
 * What decided the moment, as the PROGRAM LOG says it: the grid slot (or block, or exception) and its
 * format, and in a break the spot and why it is there. Best-effort: a mark is still made without it.
 * @param {object} ch The channel.
 * @param {number} atMs The moment.
 * @returns {{source?: string, spot?: string}} The words, when there are any.
 */
export function airCheckWhy(ch, atMs) {
  try {
    const info = explainAt(ch, atMs);
    const src = sourceOf(info.source && info.source.block);
    const out = {};
    if (src.kind !== 'loop') out.source = `${src.kind}${src.name ? ` “${src.name}”` : ''}${src.format ? `, format ${src.format}` : ''}`;
    const brk = info.break;
    if (brk && brk.entry) {
      const name = brk.entry.name || brk.entry.title || (brk.entry.file ? getDisplayTitle(brk.entry.file) : brk.type);
      const why = spotReason(brk, ch, info.source && info.source.block && !info.source.block.grid ? info.source.block : null);
      out.spot = `${name}${why ? ` (${why})` : ''}`;
    }
    return out;
  } catch (e) {
    return {};
  }
}

/**
 * The longer description of a mark for the setup list: where it came from and the spot on.
 * @param {object} mark An air-check mark.
 * @returns {string} The words, or ''.
 */
export function airCheckDetail(mark) {
  return [mark.source, mark.spot ? `in a break: ${mark.spot}` : ''].filter(Boolean).join(' · ');
}

/**
 * Marks the current moment on the tuned channel and flashes a confirmation.
 * Uses the viewing clock, and keeps at most `AIR_CHECK_MAX` marks.
 * @returns {?object} The new mark, or `null` when nothing is tuned.
 */
export function saveAirCheck() {
  const ch = getChannel(S.currentNumber);
  if (!ch) {
    flashMessage('AIR CHECK — NOTHING TUNED', 'airCheckFlashTimer');
    return null;
  }
  const at = viewNow();
  const pos = computeLivePosition(ch);
  const mark = {
    id: `aircheck-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    channelNumber: ch.number,
    channelName: ch.name || '',
    title: pos && pos.file ? getDisplayTitle(pos.file) : '',
    // Where it came from and, in a break, why that spot was on: the PROGRAM LOG's words (docs/design/20 D).
    ...airCheckWhy(ch, viewNow()),
    // The viewing clock, not the wall clock: marking something while
    // time-shifted has to come back to that same point in the schedule, not
    // to whenever the key happened to be pressed.
    at,
  };
  const list = airCheckArray();
  list.push(mark);
  // Trim oldest-first regardless of insertion order, so the cap holds even
  // for a mark made in the past while time-shifted.
  list.sort((a, b) => a.at - b.at);
  while (list.length > AIR_CHECK_MAX) list.shift();
  // skipUndo: marking a moment happens while watching, not while editing.
  // Without it, an evening of surfing would bury real setup edits under a
  // pile of "air check added" steps — the same reasoning that keeps
  // lastChannel out of the undo stack (saveConfigDebounced, state.js).
  saveAirChecks(list, { skipUndo: true });
  flashMessage(`AIR CHECK SAVED — ${airCheckLabel(mark)}`, 'airCheckFlashTimer');
  return mark;
}

/**
 * Removes an air-check mark.
 * @param {string} id The mark id.
 */
export function removeAirCheck(id) {
  saveAirChecks(airCheckArray().filter((mark) => mark.id !== id), { label: 'Remove air check' });
}

/**
 * Removes every air-check mark.
 */
export function clearAirChecks() {
  saveAirChecks([], { label: 'Clear air checks' });
}

/**
 * Shifts the viewing clock so that `viewNow()` reads the marked instant,
 * then tunes — the same two steps jumpToGuideEntry (guide.js) takes, for the
 * same reason: everything downstream reads viewNow(), so moving the offset
 * moves playback, the guide, dayparting, and the on-screen clocks together.
 *
 * Works whether or not the time machine is switched on. The mode gates
 * shuttling and the guide's own jump-to-programme, but recalling a mark is
 * an explicit, single destination the user picked by name, not open-ended
 * scrubbing, so gating it behind a setting would only make the feature
 * silently do nothing.
 * @param {string} id The mark id.
 * @returns {boolean} False when there is no mark with that id.
 */
export function recallAirCheck(id) {
  const mark = airCheckArray().find((entry) => entry.id === id);
  if (!mark) return false;
  setViewedTime(mark.at);
  updateTimeShiftBadge();
  tuneToChannel(mark.channelNumber);
  flashMessage(`AIR CHECK — ${airCheckLabel(mark)}`, 'airCheckFlashTimer');
  return true;
}
