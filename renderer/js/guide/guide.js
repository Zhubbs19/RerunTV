// The on-screen program guide: the channel surf card, the guide grid (docked
// and full-page) with its popovers and key handling, program search and
// program reminders. The DOM-free row and cell model is model.js.

import { showSetupScreen } from '../app.js';
import { flashMessage, refreshPictureArea, toggleCrt } from '../playback/power.js';
import { playConfiguredSound, sfxGuideToggle } from '../core/audio.js';
import { buildChannelBadge, channelColor, filteredChannels, formatChannelNumber, getChannel, guideSlots, setIconSrc, sortedChannels } from '../core/channels.js';
import {
  crtContainer, giChannelEl, giDescEl, giNumberEl, giPosterEl, giRatingEl, giTimeEl, giTitleEl, guideBarFillEl, guideBrandClockEl, guideDateRangeEl, guideGrid,
  guideGridlinesEl, guideLogoEl, guideMuteEl, guideNameEl, guideNowEl, guideNowLineEl, guideNumberEl, guideOverlay,
  guideRowsEl, guideSearchEl, guideTimeHeaderEl, guideViewBtnEl, player,
} from '../core/dom.js';
import { GUIDE_VIEW_LABELS, lastWatchedByChannel, nextGuideView } from '../core/guide-filter.js';
import { listViewingHistory } from '../playback/history.js';
import { showDetailsOverlay } from '../tv/details.js';
import { tuneToChannel } from '../playback/core.js';
import { breakEntriesInWindow } from '../core/interstitials.js';
import { isHiddenForProfile } from '../personal/state.js';
import { computeLivePosition, getChannelSchedule } from '../core/schedule.js';
import { guideSlotMs, MONTHS, S, WEEKDAYS, viewNow, commitInPlace, setViewedTime } from '../core/state.js';
import { searchUpcomingPrograms } from './program-search.js';
import { guideGenreStyleForFile } from './genres.js';
import { updateTimeShiftBadge } from '../playback/timemachine.js';
import {
  autoHideAfter, escapeHtml, floorToSlot, formatOffset, formatSlotLabel, getDisplayTitle, guessSeriesName,
} from '../core/util.js';
import { getVirtualBadge, isVirtualChannel, virtualChannelInfo, virtualChannelNumbers } from '../playback/virtual.js';
import {
  cellIndexAt, channelCallLetters, abbreviateChannelName, guideRows, listingNote, listingOf, mergeMicroPrograms, moveSelection, rowScrollTop, runSeriesName, selectedIndex,
} from './model.js';
import { daypartJump, daypartsFor } from '../core/dayparts.js';
import { BREAK_LABELS, breakMarkEl, spanPercent } from '../timeline/render.js';
import { effectiveThemeId } from '../display/identity.js';
import { getThemePack, runCoreHooks } from '../plugin/host.js';
import { guideClock, guideDayLabel, guideRange, menuLabel, programDescription, programHeading } from '../cable-guide/model.js';
import { programDetails } from '../library/program-details.js';
import { syncListingsPicture } from '../cable-guide/listings.js';
import { openProgramInfo } from '../cable-guide/program-info.js';
import { fillFlipBar, flipBarProgram, installFlipBar } from '../cable-guide/flip-bar.js';
import { openSearchPage } from '../cable-guide/search-page.js';
import { iconSvg } from '../cable-guide/icons.js';
import { currentMessageCount } from '../cable-guide/page.js';
import { cloudTabItems, guidePromos, openTvMenu, runCloudTab, runGuidePromo } from '../tv/menu.js';
import { isTvMode } from '../tv/usage-mode.js';
import { Menu } from '../ui/menu.js';
import { focusDefault, registerModal } from '../ui/focus.js';
import { currentProfile, personalCommand } from '../personal/state.js';
import { addDays } from '../core/schedule-query.js';

// Callers only read, filter or spread this. A read must not write to S.config (the old code
// created `config.reminders` here, mutating config without a generation bump), so a missing
// list is a shared empty array and replaceReminders() is the only writer.
const NO_REMINDERS = Object.freeze([]);
/**
 * Returns the reminders list of the active profile, or the box's.
 * Read-only: a missing list comes back as a shared frozen empty array.
 * @returns {Array<object>} Reminder records.
 */
function reminderList() {
  const profile = currentProfile();
  if (profile) return profile.state.reminders;
  return Array.isArray(S.config.reminders) ? S.config.reminders : NO_REMINDERS;
}

/**
 * Replaces the reminders list of the active profile, or the box's.
 * The only writer of the list: a profile write goes through `personalCommand`, a box write
 * through `commitInPlace`.
 * @param {Array<object>} next The new reminders list.
 * @param {object} [opts] Command options (`label`, `skipUndo`).
 */
function replaceReminders(next, opts = {}) {
  const profile = currentProfile();
  if (profile) {
    profile.state.reminders = next;
    personalCommand({ type: 'state.set', key: 'reminders', value: next }).catch((e) => console.warn('[profiles] reminder write failed:', e.message));
  } else {
    S.config.reminders = next;
    commitInPlace({ type: 'settings.set', path: ['reminders'], value: next }, opts);
  }
}

/**
 * The channel's icon (or a colored number badge, matching the logo bug's own
 * fallback) shown next to the name on the "now watching" surf card.
 * @param {?object} ch The channel config, or `null` for no signal.
 */
function updateGuideLogo(ch) {
  guideLogoEl.innerHTML = '';
  guideLogoEl.style.background = '';
  if (!ch) {
    guideLogoEl.classList.add('hidden');
    return;
  }
  if (ch.icon) {
    const img = document.createElement('img');
    img.alt = '';
    setIconSrc(img, ch.icon);
    guideLogoEl.appendChild(img);
  } else {
    guideLogoEl.style.background = channelColor(ch);
    guideLogoEl.textContent = String(ch.number);
  }
  guideLogoEl.classList.remove('hidden');
}

let guideCardNumber = null; // the channel number the surf card shows (the banner hub can browse past the tuned one)

/**
 * Fills the legacy surf card for a plugin channel: its name, its NOW text and its badge.
 * @param {number} number The plugin channel's number.
 */
function fillVirtualGuideCard(number) {
  const info = virtualChannelInfo(number);
  guideNameEl.textContent = info.name;
  guideNowEl.textContent = info.nowText ? `NOW: ${info.nowText}` : '';
  guideBarFillEl.style.width = '100%';
  const badge = getVirtualBadge(number);
  guideLogoEl.innerHTML = '';
  guideLogoEl.style.background = badge.bg;
  guideLogoEl.textContent = badge.label;
  guideLogoEl.classList.remove('hidden');
}

/**
 * Shows the channel surf card for a channel and starts its auto-hide timer.
 * The one banner path for every kind of channel, plugin channels included, so
 * both layouts' cards always follow the channel shown.
 * @param {number} number The channel number shown.
 * @param {?object} ch The channel config, or `null` for a plugin channel or when nothing is on that number.
 */
export function showGuideOverlay(number, ch) {
  guideCardNumber = number;
  guideNumberEl.textContent = formatChannelNumber(number);
  if (!ch && isVirtualChannel(number)) {
    fillVirtualGuideCard(number);
  } else if (!ch) {
    guideNameEl.textContent = S.config.display?.noSignalTitle?.trim() || 'NO SIGNAL';
    guideNowEl.textContent = '';
    guideBarFillEl.style.width = '0%';
    updateGuideLogo(null);
  } else {
    guideNameEl.textContent = ch.name || 'UNTITLED CHANNEL';
    updateGuideNowPlaying(ch);
    updateGuideLogo(ch);
  }
  fillFlipBar(number, ch);
  guideMuteEl.classList.toggle('hidden', !player.muted);
  guideOverlay.classList.remove('hidden');
  startGuideNowTick();
  playConfiguredSound('card', number);
  const cardDuration = S.config.display?.guideCardDuration ?? 3000;
  S.guideHideTimer = autoHideAfter(S.guideHideTimer, cardDuration, () => guideOverlay.classList.add('hidden'));
}

/**
 * Updates the surf card's "NOW" title and progress bar from the live schedule.
 * @param {object} ch The channel config.
 */
export function updateGuideNowPlaying(ch) {
  const pos = computeLivePosition(ch);
  if (!pos) return;
  const file = pos.file;
  guideNowEl.textContent = `NOW: ${getDisplayTitle(file)}`;
  const pct = (pos.offset / file.duration) * 100;
  guideBarFillEl.style.width = `${Math.min(100, Math.max(0, pct))}%`;
}

// The surf card's progress bar ticks once a second, but only while the card is up: the timer is
// started by showGuideOverlay and stops itself the first tick it finds the card hidden (the card
// is hidden from several places, so polling its class is simpler than hooking each).
let guideNowTimer = null;
/**
 * Starts the surf card's once-a-second progress tick if it is not already running.
 */
function startGuideNowTick() {
  if (guideNowTimer) return;
  guideNowTimer = setInterval(() => {
    if (guideOverlay.classList.contains('hidden')) {
      clearInterval(guideNowTimer);
      guideNowTimer = null;
      return;
    }
    // The legacy card's NOW line follows the channel it shows; a plugin
    // channel's NOW text can change with its own state.
    const ch = guideCardNumber != null ? getChannel(guideCardNumber) : null;
    if (ch) updateGuideNowPlaying(ch);
    else if (guideCardNumber != null && isVirtualChannel(guideCardNumber)) fillVirtualGuideCard(guideCardNumber);
    // The Flip Bar follows whatever it is showing (the banner hub browses
    // channels without tuning them).
    const flip = flipBarProgram();
    if (flip) fillFlipBar(flip.number, flip.ch);
  }, 1000);
}

// Guards the deferred close cleanup below against a rapid re-open/re-close
// landing while its setTimeout is still pending — without this, a stale
// close callback firing after a fresh open would yank 'hidden' back onto a
// guide the user just reopened.
let guideAnimToken = 0;
let guidePreviouslyFocused = null;
const programResultsEl = document.getElementById('guide-program-results');
const reminderToastEl = document.getElementById('program-reminder-toast');
const reminderCopyEl = document.getElementById('program-reminder-copy');
const reminderTuneBtn = document.getElementById('program-reminder-tune');
const reminderDismissBtn = document.getElementById('program-reminder-dismiss');
const notifiedReminders = new Set();
let activeReminder = null;
let programSearchTimer = null;

// TV mode: the open results list is a modal, so ▲▼◀▶ move through it, OK
// jumps to / sets a reminder, and Back closes it.
if (programResultsEl) {
  registerModal({
    isOpen: () => isTvMode() && !programResultsEl.classList.contains('hidden') && !guideGrid.classList.contains('hidden'),
    element: () => programResultsEl,
    cancel: () => hideProgramResults(),
  });
}

/**
 * Hides and empties the program-search results list.
 */
function hideProgramResults() {
  programResultsEl?.classList.add('hidden');
  if (programResultsEl) programResultsEl.innerHTML = '';
}

/**
 * The pending reminders, for the cable-guide Messages page.
 * @returns {Array<object>} A copy of the reminders list.
 */
export function listReminders() {
  return reminderList().slice();
}

/**
 * A search result in the full-page guide, opening it if it isn't up.
 * @param {object} result A program search result `{ channel, entry, title }`.
 */
export function showProgramInGuide(result) {
  if (guideGrid.classList.contains('hidden')) openGuideGrid({ full: true });
  jumpToProgramResult(result);
}

/**
 * Clears the filter and moves the guide selection and window to a search result.
 * @param {object} result A program search result `{ channel, entry, title }`.
 */
function jumpToProgramResult(result) {
  S.guideFilterQuery = '';
  guideSearchEl.value = '';
  S.guideSelNumber = result.channel.number;
  S.guideSelTime = result.entry.start + 1;
  S.guideWindowStart = floorToSlot(result.entry.start);
  hideProgramResults();
  renderGuideGrid();
}

/**
 * Clock for reminders: entry.start/end are absolute schedule instants (the schedule is a pure
 * function of time, so a program airs at the same instant whatever offset a viewer is watching
 * at), so they are compared against the REAL clock (Date.now()), not viewNow(): a reminder is an
 * appointment in the world, and scrubbing the time machine must neither fire nor prune it.
 * Adds a reminder for a search result, unless one already exists for that airing.
 * @param {object} result A program search result `{ channel, entry, title }`.
 */
export function addProgramReminder(result) {
  const reminders = reminderList();
  const duplicate = reminders.some((reminder) => reminder.channelNumber === result.channel.number && reminder.start === result.entry.start && reminder.path === result.entry.file.path);
  if (duplicate) return;
  const next = [...reminders, {
    id: `reminder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    channelNumber: result.channel.number, channelName: result.channel.name || '',
    title: result.title, path: result.entry.file.path,
    start: result.entry.start, end: result.entry.end,
  }];
  replaceReminders(next, { label: 'Add reminder' });
}

/**
 * Runs a program search and draws the results list beside the search box.
 * Hidden channels are left out; fewer than 2 characters hides the list.
 * @param {string} query The search text.
 */
function renderProgramResults(query) {
  if (!programResultsEl || query.trim().length < 2) { hideProgramResults(); return; }
  // Excludes ch.hidden directly rather than reusing filteredChannels() (that
  // would also apply S.guideFilterQuery, an unrelated filter, to this
  // separate program-title search) — a hidden channel shouldn't be
  // discoverable/tunable-to from search results either.
  const results = searchUpcomingPrograms(sortedChannels().filter((c) => !c.hidden && !isHiddenForProfile(c.number)), query, viewNow());
  programResultsEl.innerHTML = '';
  programResultsEl.classList.remove('hidden');
  const heading = document.createElement('div');
  heading.className = 'guide-program-results-heading';
  heading.textContent = results.length ? `${results.length} UPCOMING MATCH${results.length === 1 ? '' : 'ES'} · NEXT 7 DAYS` : 'NO UPCOMING PROGRAM MATCHES · NEXT 7 DAYS';
  programResultsEl.appendChild(heading);
  results.slice(0, 30).forEach((result) => {
    const row = document.createElement('div');
    row.className = 'guide-program-result';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'guide-program-result-copy';
    // Say why a show whose title doesn't contain the query is listed.
    const why = result.match === 'description' ? ' · IN DESCRIPTION' : (result.match === 'tags' ? ' · TAG' : '');
    copy.innerHTML = `<strong>${escapeHtml(result.title)}</strong><span>CH ${formatChannelNumber(result.channel.number)} · ${escapeHtml(result.channel.name || 'UNNAMED')} · ${new Date(result.entry.start).toLocaleString()}${why}</span>`;
    copy.addEventListener('click', () => jumpToProgramResult(result));
    const remind = document.createElement('button');
    remind.type = 'button';
    remind.className = 'btn';
    const exists = reminderList().some((entry) => entry.channelNumber === result.channel.number && entry.start === result.entry.start && entry.path === result.entry.file.path);
    remind.textContent = exists ? 'REMINDER SET' : 'REMIND ME';
    remind.disabled = exists;
    remind.addEventListener('click', () => { addProgramReminder(result); remind.textContent = 'REMINDER SET'; remind.disabled = true; });
    row.append(copy, remind);
    programResultsEl.appendChild(row);
  });
}

guideSearchEl.addEventListener('input', () => {
  clearTimeout(programSearchTimer);
  programSearchTimer = setTimeout(() => renderProgramResults(guideSearchEl.value), 160);
});

/**
 * Removes a reminder by id.
 * @param {string} id The reminder id.
 */
export function removeReminder(id) {
  const next = reminderList().filter((reminder) => reminder.id !== id);
  notifiedReminders.delete(id);
  replaceReminders(next, { label: 'Remove reminder' });
}

// In TV mode the toast is a modal the remote can answer, and it times out so an
// unanswered one can't hold the remote (or later reminders) forever.
const TV_REMINDER_TOAST_MS = 15000;
let reminderToastTimer = null;
if (reminderToastEl) {
  // index.html marks it role="status" + aria-live="assertive", which contradict each other
  // (status is polite). A reminder is meant to interrupt, so say so with the matching role.
  reminderToastEl.setAttribute('role', 'alert');
  reminderToastEl.setAttribute('aria-live', 'assertive');
  registerModal({
    isOpen: () => isTvMode() && !reminderToastEl.classList.contains('hidden'),
    element: () => reminderToastEl,
    cancel: () => dismissActiveReminder(),
  });
}

/**
 * Closes the reminder toast and removes the reminder it showed.
 */
function dismissActiveReminder() {
  clearTimeout(reminderToastTimer);
  reminderToastTimer = null;
  if (activeReminder) removeReminder(activeReminder.id);
  activeReminder = null;
  reminderToastEl?.classList.add('hidden');
}

/**
 * Prunes ended reminders and shows the toast for the next one due.
 * Runs on a 15 s real-clock interval; may auto-tune and send a system notification.
 */
function checkProgramReminders() {
  // A reminder is a real-clock appointment: scrubbing the time machine forward
  // must not prune it (background-tick exception to viewNow()).
  const now = Date.now();
  let changed = false;
  const next = reminderList().filter((reminder) => {
    if (now > reminder.end + 5 * 60000) { changed = true; return false; }
    return true;
  });
  if (changed) replaceReminders(next, { skipUndo: true });
  // A toast nobody answered (e.g. the screen was off) must not block every later reminder.
  if (activeReminder && now > activeReminder.end + 60000) dismissActiveReminder();
  if (activeReminder) return;
  const leadMs = (S.config.reminderLeadMinutes || 1) * 60000;
  // A reminder for a channel that has since been removed never fires (it would
  // tune to nothing); it ages out above. Kept rather than pruned so undoing the
  // removal brings it back.
  const due = reminderList().find((reminder) => !notifiedReminders.has(reminder.id) && now >= reminder.start - leadMs && now <= reminder.end
    && getChannel(reminder.channelNumber));
  if (!due) return;
  activeReminder = due;
  notifiedReminders.add(due.id);
  const where = `CH ${due.channelNumber}${due.channelName ? ` · ${due.channelName}` : ''}`;
  reminderCopyEl.textContent = `${due.title} starts ${formatSlotLabel(due.start)} on ${where}.`;
  // Auto-tune makes TUNE NOW meaningless — hide it rather than leave a
  // button that re-tunes to the channel already on screen.
  const autoTune = !!S.config.reminderAutoTune;
  if (reminderTuneBtn) reminderTuneBtn.classList.toggle('hidden', autoTune);
  reminderToastEl.classList.remove('hidden');
  if (isTvMode()) {
    focusDefault(reminderToastEl);
    clearTimeout(reminderToastTimer);
    reminderToastTimer = setTimeout(dismissActiveReminder, TV_REMINDER_TOAST_MS);
  }
  if (autoTune) tuneToChannel(due.channelNumber);
  // The toast is the primary delivery; this is the fallback for the case the
  // app is explicitly designed for — still broadcasting behind whatever the
  // user is actually working in, where nothing on the TV screen is visible.
  // Main refuses it outright if the window turns out to be focused after
  // all, so a stale document.hasFocus() here can't produce a duplicate.
  if (S.config.reminderNotify !== false && !document.hasFocus() && window.api?.showSystemNotification) {
    Promise.resolve(window.api.showSystemNotification({
      title: autoTune ? 'NOW TUNED' : 'PROGRAM REMINDER',
      body: `${due.title} — ${formatSlotLabel(due.start)} on ${where}`,
    })).catch(() => {});
  }
}

reminderTuneBtn?.addEventListener('click', () => {
  if (!activeReminder) return;
  tuneToChannel(activeReminder.channelNumber);
  dismissActiveReminder();
});
reminderDismissBtn?.addEventListener('click', dismissActiveReminder);
setInterval(checkProgramReminders, 15000);

// The Flip Bar's Info and Guide buttons.
installFlipBar({
  onInfo: ({ ch, entry }) => showDetailsOverlay(entry.file, {
    channelNumber: ch.number,
    channelName: ch.name,
    airTime: `${formatSlotLabel(entry.start)} – ${formatSlotLabel(entry.end)}`,
  }),
  onGuide: () => {
    guideOverlay.classList.add('hidden');
    openGuideGrid();
  },
});

/**
 * Tells whether the guide's open/close animation should run: never, since the legacy layout that
 * slid its guide in was retired (docs/design/22 §5.5); the cable-guide pages cut in, as the boxes did.
 * @returns {boolean} False.
 */
function guideAnimEnabled() {
  return false;
}

/**
 * Full-page guide mode (see guide.css's .guide-full rules) shrinks the live
 * #player into a top-right preview box by default — an anachronistic look
 * for a theme predating picture-in-picture. Once the user explicitly sets
 * DISPLAY > GUIDE LIVE PREVIEW themselves, that choice always wins over
 * whatever the active theme pack prefers (same "explicit user choice beats
 * theme default" pattern as getPluginChannelDisplaySettings's INHERIT
 * semantics, plugins.js) — hasOwnProperty, not a truthiness check, is what
 * lets an explicit `false` be distinguished from "never set".
 * @returns {boolean} True when the full-page guide shows the live picture preview.
 */
function guideLivePreviewEnabled() {
  const display = S.config.display || {};
  if (Object.prototype.hasOwnProperty.call(display, 'guideLivePreview')) return !!display.guideLivePreview;
  const pack = getThemePack(effectiveThemeId(S.config, S.currentNumber, S.isSetupOpen));
  return !(pack && pack.guidePreviewDefault === false);
}

/**
 * Updates the guide's channel-view button label and active state.
 */
export function syncGuideViewButton() {
  if (guideViewBtnEl) {
    const viewLabel = GUIDE_VIEW_LABELS[S.guideView] || GUIDE_VIEW_LABELS.all;
    guideViewBtnEl.textContent = menuLabel(viewLabel);
    guideViewBtnEl.classList.toggle('active', S.guideView !== 'all');
  }
}

/**
 * The guide's channel-view button: ALL -> FAVORITES -> NOT WATCHED LATELY.
 * "Not watched" reads the viewing log once per switch into it.
 * @returns {Promise<void>}
 */
export async function cycleGuideView() {
  let rows = null;
  // A view with no channels in it is skipped, so the grid is never left empty.
  for (let i = 0; i < 3; i += 1) {
    S.guideView = nextGuideView(S.guideView);
    if (S.guideView === 'unseen') {
      if (!rows) {
        try { rows = await listViewingHistory(5000); } catch { rows = []; /* an empty log lists every channel */ }
      }
      S.guideLastWatched = lastWatchedByChannel(rows);
    }
    if (S.guideView === 'all' || filteredChannels().length) break;
  }
  S.guideSelNumber = null; // first matching row
  syncGuideViewButton();
  renderGuideGrid();
}

if (guideViewBtnEl) guideViewBtnEl.addEventListener('click', () => { cycleGuideView(); });

/**
 * Opens the guide grid at the current time and channel, as the mini guide or the
 * full page per `display.guideOpensAs` (guideOpensFull).
 * Does nothing when there are no channels; the grid itself renders a task later.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.full=false] Open the full page whatever the setting says (a search result).
 * @param {boolean} [opts.docked=false] Open the mini guide whatever the setting says (Main Menu › Guide › Mini Guide).
 */
export function openGuideGrid({ full = false, docked = false } = {}) {
  if (sortedChannels().length === 0) return;
  if (guideGrid.classList.contains('hidden')) {
    guidePreviouslyFocused = document.activeElement;
    // GUIDE opens as (Look › Guide): the full page on a TV, where it is
    // the screen for browsing from the couch, the mini guide on a desk.
    // FULL PAGE GUIDE / DOCK GUIDE still switch it while it is open.
    S.guideDocked = docked || (!full && !guideOpensFull());
  }
  sfxGuideToggle(true);
  clearTimeout(S.guideHideTimer);
  S.guideHideTimer = null;
  guideOverlay.classList.add('hidden');
  S.guideFilterQuery = '';
  S.guideView = 'all';
  syncGuideViewButton();
  guideSearchEl.value = '';
  const now = viewNow();
  S.guideWindowStart = floorToSlot(now);
  S.guideSelTime = now;
  // selectedIndex() falls back to the first row if the current channel
  // isn't listed (hidden, or a special that isn't enabled any more).
  S.guideSelNumber = S.currentNumber;
  guideAnimToken += 1;
  crtContainer.classList.add('guide-active');
  const animated = guideAnimEnabled();
  crtContainer.classList.toggle('guide-anim-enabled', animated);
  guideGrid.classList.remove('hidden', 'guide-grid-visible');
  if (animated) {
    const ms = (S.config.display && S.config.display.guideOpenCloseAnimMs) || 180;
    guideGrid.style.setProperty('--guide-anim-ms', `${ms}ms`);
    // Deferred by a double requestAnimationFrame rather than added in the
    // same tick — required whenever an animated overlay sits over #player,
    // so the browser actually commits the opacity:0/translated starting
    // state as its own frame before the transition to guide-grid-visible
    // begins, instead of the two states landing in the same paint.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        guideGrid.classList.add('guide-grid-visible');
      });
    });
  }
  applyGuideDockMode();
  // renderGuideGrid() rebuilds the full channel/schedule grid — with a
  // large channel list this is expensive enough to block the main thread
  // for a while, so it's still deferred at least one task out so the video
  // gets to paint a frame first either way. That's *not* enough on its own
  // when the open/close animation is on, though: measured via the
  // project's rAF frame-timing sampling technique (~40+ deltas via CDP
  // during real playback), overlapping this rebuild with the entrance
  // transition produced real dropped frames (spikes up to ~90ms) even
  // though the transition itself only ever touches opacity/transform —
  // animating .guide-grid's own opacity while its children are
  // simultaneously being torn down and rebuilt forces Chromium back onto
  // the main thread to recompute the transitioning subtree on every
  // mutation, defeating the "compositor-only" property choice. So when
  // animated, the rebuild instead waits until the entrance transition has
  // actually finished (an empty panel fades in, then populates) rather
  // than overlapping the two — re-measured flat at ~7ms either way after
  // this change. Off (the default), this is unchanged from before: an
  // immediate setTimeout(0).
  if (animated) {
    const ms = (S.config.display && S.config.display.guideOpenCloseAnimMs) || 180;
    setTimeout(renderGuideGrid, ms + 40);
  } else {
    setTimeout(renderGuideGrid, 0);
  }
  clearInterval(S.guideTickTimer);
  S.guideTickTimer = setInterval(renderGuideGrid, 30000);
  // Focus the guide surface so opening the guide starts in grid-navigation
  // mode. Search is an explicit secondary action: `/` (or normal Tab
  // navigation) moves into its input. Focusing guideSearchEl here made the
  // same G keypress that opened the guide immediately look like search mode.
  requestAnimationFrame(() => guideGrid.focus({ preventScroll: true }));
}

/**
 * Closes the guide grid, restoring focus and the picture area.
 */
export function closeGuideGrid() {
  closeGuidePopover();
  if (guideGrid.classList.contains('hidden')) return;
  guideBarFocus = null;
  syncGuideBarFocus();
  sfxGuideToggle(false);
  clearInterval(S.guideTickTimer);
  hideProgramResults();
  S.guideTickTimer = null;
  guideAnimToken += 1;
  const token = guideAnimToken;
  const finish = () => {
    guideGrid.classList.add('hidden');
    crtContainer.classList.remove('guide-active', 'guide-docked', 'guide-full', 'guide-anim-enabled');
    publishPictureArea(); // the picture gets the whole screen back
    syncListingsPicture(guideGrid, crtContainer);
    if (guidePreviouslyFocused && guidePreviouslyFocused.isConnected && guidePreviouslyFocused.getClientRects().length && guidePreviouslyFocused.focus) {
      guidePreviouslyFocused.focus({ preventScroll: true });
    } else if (document.activeElement && document.activeElement.blur) {
      document.activeElement.blur();
    }
    guidePreviouslyFocused = null;
  };
  if (crtContainer.classList.contains('guide-anim-enabled') && guideAnimEnabled()) {
    const ms = (S.config.display && S.config.display.guideOpenCloseAnimMs) || 180;
    guideGrid.classList.remove('guide-grid-visible');
    setTimeout(() => { if (token === guideAnimToken) finish(); }, ms + 40);
  } else {
    finish();
  }
}

/**
 * Whether GUIDE opens the full page rather than the mini guide (`display.guideOpensAs`).
 * @returns {boolean} True for the full page.
 */
function guideOpensFull() {
  const pick = S.config.display && S.config.display.guideOpensAs;
  if (pick === 'full') return true;
  if (pick === 'mini') return false;
  return isTvMode();
}

/**
 * Docked (default): the grid hugs the bottom of the screen and the live
 * picture keeps playing full-size above it. Full: the grid covers the whole
 * screen and the picture shrinks into a preview box — see guide.css.
 */
export function applyGuideDockMode() {
  const dockedClass = S.guideDocked ? 'docked' : 'full';
  const undockedClass = S.guideDocked ? 'full' : 'docked';
  guideGrid.classList.remove(undockedClass);
  guideGrid.classList.add(dockedClass);
  crtContainer.classList.remove(`guide-${undockedClass}`);
  crtContainer.classList.add(`guide-${dockedClass}`);
  crtContainer.classList.toggle('guide-preview-hidden', !guideLivePreviewEnabled());
  fitDockedGuideHeight();
  // fitDockedGuideHeight returns early when the guide is full-page, so the
  // picture area has to be released here rather than only from inside it.
  publishPictureArea();
  syncListingsPicture(guideGrid, crtContainer);
}

/**
 * Switches the guide between docked and full-page.
 */
export function toggleGuideDockMode() {
  S.guideDocked = !S.guideDocked;
  applyGuideDockMode();
  positionNowLine(S.guideWindowStart + guideSlotMs() * guideSlots());
}

/**
 * TV menu › SEARCH while the guide is open (doc 11 §2.3): the same filter
 * box / opens. On Google TV focusing it brings up the on-screen keyboard.
 * @returns {Promise<void>}
 */
export async function focusGuideSearch() {
  closeGuidePopover();
  // Search has its own page (keyboard + results).
  closeGuideGrid();
  openSearchPage();
}

/**
 * Toggles the break-pod band on the guide rows.
 */
export function toggleGuideShowBreaks() {
  S.guideShowBreaks = !S.guideShowBreaks;
  renderGuideGrid();
}

// How many real-channel rows to render per pass once the initial
// visible-rows batch is done — small enough that each pass stays cheap.
// Break copy now lives with the other shared timeline marks
// (timeline-render.js); kept under this name for ON AIR and plugins.
export const GUIDE_BREAK_LABELS = BREAK_LABELS;

const GUIDE_ROW_CHUNK_SIZE = 12;

// Below this many channels, rendering the whole list synchronously is cheap
// enough that lazy-filling would only add a new visible artifact (rows
// popping in over several frames while the panel is still sliding open)
// with no actual perf benefit — the original freeze only showed up around
// 70+ channels. A typical real channel list (a dozen or so) should still
// render in one shot, exactly like before this fix, so the slide-open
// animation's row count is stable the whole time it's playing.
const GUIDE_LAZY_FILL_THRESHOLD = 30;

/**
 * .guide-entry is a flex container, and text-overflow only applies to a block
 * container's own inline content — so a title too wide for its slot was hard-
 * clipped mid-word ("Bosko the Doughbo") instead of ellipsized. Putting the
 * text in its own block child gives the ellipsis something to act on, and
 * block.textContent still reads back the same string for anything that wants it.
 * @param {HTMLElement} block The guide cell element.
 * @param {string} text The label text, also used as its tooltip.
 */
function setEntryLabel(block, text) {
  const label = document.createElement('span');
  label.className = 'guide-entry-label';
  label.textContent = text;
  block.appendChild(label);
  block.title = text;
}

/**
 * DISPLAY > Guide > Channel names: the full name (wrapping to two lines) or
 * abbreviated call letters, like a period box's channel rail.
 * @returns {boolean} True when the rail shows call letters.
 */
function abbreviatedNames() {
  return !!(S.config.display && S.config.display.guideChannelNames === 'short');
}

/**
 * Returns the name shown in a channel's rail cell.
 * @param {object} ch The channel config.
 * @returns {string} Call letters or the full name, per layout and setting.
 */
function railName(ch) {
  // The cable-guide rail is number + call letters, like the boxes it copies.
  return channelCallLetters(ch) || ch.name || 'UNTITLED';
}

const CABLE_GUIDE_SEARCH_HINT = '/ Search channels and programs';

/**
 * @returns {boolean} True unless merging short programs is turned off.
 */
function mergeShortsEnabled() {
  return !(S.config.display && S.config.display.guideMergeShorts === false);
}

// Width below which guide.css hides a cell's label (@container max-width:
// 52px), as a duration in the current window — so a run of entries merges
// exactly when their cells would otherwise have been label-less slivers.
// The cable-guide layout merges sooner: anything too narrow for about eight
// letters of a title ("Rabbi…", "W… W…") reads as clutter there, so its
// minimum is in grid units of the rows' own type size.
const LABEL_MIN_PX = 52;
const CABLE_GUIDE_LABEL_MIN_EM = 7.5;
/**
 * Returns the cell width below which a label is hidden.
 * @returns {number} Pixels.
 */
function labelMinPx() {
  const unit = parseFloat(getComputedStyle(guideRowsEl).fontSize) || 0;
  return Math.max(LABEL_MIN_PX, unit * CABLE_GUIDE_LABEL_MIN_EM);
}
/**
 * Returns the shortest program that keeps its own cell in the current window.
 * @returns {number} Milliseconds, rounded to 10 s; 0 when merging is off.
 */
function microProgramMs() {
  if (!mergeShortsEnabled()) return 0;
  const windowMs = guideSlotMs() * guideSlots();
  // The header's first column is the channel rail; before the first render
  // fills it in, a rendered rail cell (or the rail's ceiling) stands in.
  const railEl = guideTimeHeaderEl.firstElementChild || guideRowsEl.querySelector('.guide-row-chan');
  const width = guideTimeHeaderEl.clientWidth || guideRowsEl.clientWidth;
  const railPx = railEl ? railEl.offsetWidth : Math.min(170, width * 0.22);
  const trackPx = width - railPx;
  const ms = trackPx > 0 ? (windowMs * labelMinPx()) / trackPx : windowMs * 0.03;
  // Rounded so a few pixels of resize don't change the render signature.
  return Math.round(ms / 10000) * 10000;
}

/**
 * A channel's cells for a range: programs, with runs of shorts merged.
 * @param {object} ch The channel config.
 * @param {number} from Range start, epoch ms.
 * @param {number} to Range end, epoch ms.
 * @param {number} [minMs] The micro-program threshold; defaults to `microProgramMs()`.
 * @returns {Array<object>} Program and run cells.
 */
function guideCells(ch, from, to, minMs = microProgramMs()) {
  return mergeMicroPrograms(getChannelSchedule(ch, from, to), minMs);
}

/**
 * A run of one series' episodes is named for the series; a mix is shorts.
 * @param {object} cell A run cell.
 * @returns {string} The cell label with its entry count.
 */
function runLabel(cell) {
  const n = cell.items.length;
  const series = runSeriesName(cell.items, guessSeriesName);
  return series ? `${series} (${n})` : `Shorts & Bumpers (${n})`;
}

// ---------- Popovers: shorts & bumpers list, program actions ----------
// One small list over the grid at a time, beside the selected cell: a kit Menu
// the guide drives itself (docs/design/04 §3). ▲▼ move, OK runs the
// highlighted item, Back (or any other key) closes. Keys reach it through
// handleGuideGridKey, so keyboard and TV remote (key:Arrow*/Enter/Escape
// routes) work the same.
const GUIDE_MENU_CLASSES = { root: 'guide-run-list', item: 'guide-run-item', heading: 'guide-run-heading', rule: 'guide-run-rule' };
let popover = null; // the open Menu

/**
 * Closes the open guide popover, if any.
 */
function closeGuidePopover() {
  if (!popover) return;
  const menu = popover;
  popover = null;
  menu.close();
}

/**
 * @returns {boolean} True while a guide popover is open.
 */
export function guidePopoverOpen() {
  return !!popover;
}

/**
 * items: [{ label, time?, className?, run }]
 * Opens a kit menu beside a guide cell, replacing any open popover.
 * @param {object} opts Popover options.
 * @param {string} opts.heading The menu heading.
 * @param {string} [opts.ariaLabel] The accessible label; defaults to the heading.
 * @param {Array<object>} opts.items Menu items.
 * @param {?HTMLElement} opts.anchorEl The element to place it beside.
 * @param {number} [opts.initialIdx=0] The item highlighted first.
 * @param {string} [opts.className=''] An extra class for the menu.
 */
function openGuidePopover({ heading, ariaLabel, items, anchorEl, initialIdx = 0, className = '' }) {
  closeGuidePopover();
  if (!items.length) return;
  const menu = Menu({
    heading,
    label: ariaLabel || heading,
    groups: [items],
    focus: false,
    classes: GUIDE_MENU_CLASSES,
    className,
    onClose: () => { if (popover === menu) popover = null; },
  });
  popover = menu;
  // Beside the cell: above it when there's room, else below; kept inside the grid.
  menu.open({ anchor: anchorEl, container: guideGrid, prefer: 'above', initialIndex: Math.max(0, Math.min(items.length - 1, initialIdx)) });
}

/**
 * Routes a key to the open popover; keys other than up, down and OK close it.
 * @param {KeyboardEvent} e The key event.
 */
function handleGuidePopoverKey(e) {
  if (popover.handleKey) { popover.handleKey(e); return; }
  const action = { ArrowUp: 'up', ArrowDown: 'down', Enter: 'ok' }[e.key] || 'close';
  popover.key(action);
}

/**
 * @returns {?HTMLElement} The highlighted cell on the selected row.
 */
function selectedCellEl() {
  return guideRowsEl.querySelector('.guide-row.active-row .guide-entry.sel');
}

/**
 * Keeps the assistive-tech view of the highlighted cell in step with the visual one. Focus never
 * leaves #guide-grid, so the selection is announced via aria-activedescendant on it; cells carry
 * aria-selected from the moment they are built, this only repairs the ones left stale by the
 * fast-path tick and points the descendant at the current one.
 */
function syncGuideAria() {
  guideRowsEl.setAttribute('role', 'grid');
  if (!guideRowsEl.hasAttribute('aria-label')) guideRowsEl.setAttribute('aria-label', 'Channel guide');
  const sel = selectedCellEl();
  guideRowsEl.querySelectorAll('.guide-entry[aria-selected="true"]').forEach((el) => {
    if (el !== sel) el.setAttribute('aria-selected', 'false');
  });
  if (sel && sel.id) {
    sel.setAttribute('aria-selected', 'true');
    guideGrid.setAttribute('aria-activedescendant', sel.id);
  } else {
    guideGrid.removeAttribute('aria-activedescendant');
  }
}

/**
 * OK/click on a merged cell: its entries, OK tunes one (from its start with
 * the time machine on).
 * @param {object} ch The channel config.
 * @param {object} cell The run cell.
 * @param {?HTMLElement} anchorEl The element to place the list beside.
 */
function openRunList(ch, cell, anchorEl) {
  const now = viewNow();
  const at = cellIndexAt(cell.items, Math.max(now, cell.start));
  openGuidePopover({
    heading: `${runLabel(cell)} · ${formatSlotLabel(cell.start)} – ${formatSlotLabel(cell.end)}`,
    ariaLabel: `${runLabel(cell)} on CH ${formatChannelNumber(ch.number)}`,
    anchorEl,
    initialIdx: at === -1 ? 0 : at,
    items: cell.items.map((entry) => ({
      time: formatSlotLabel(entry.start),
      label: getDisplayTitle(entry.file),
      className: entry.end <= now ? 'past' : '',
      run: () => {
        S.guideSelNumber = ch.number;
        S.guideSelTime = entry.start + 1;
        jumpToGuideEntry(ch, entry);
        closeGuideGrid();
      },
    })),
  });
}

/**
 * Reminders already set (blue on a remote that has colour keys, doc 01 §6.2):
 * pick one to jump the guide to that programme.
 */
export function openGuideReminders() {
  const reminders = reminderList().slice().sort((a, b) => a.start - b.start);
  const items = reminders.map((reminder) => ({
    time: formatSlotLabel(reminder.start),
    label: `CH ${formatChannelNumber(reminder.channelNumber)} · ${reminder.title}`,
    className: reminder.end <= viewNow() ? 'past' : '',
    run: () => {
      S.guideSelNumber = reminder.channelNumber;
      S.guideSelTime = reminder.start + 1;
      S.guideWindowStart = floorToSlot(reminder.start);
      renderGuideGrid();
    },
  }));
  openGuidePopover({
    heading: items.length ? `REMINDERS (${items.length})` : 'NO REMINDERS SET',
    items: items.length ? items : [{ label: 'CLOSE', run: () => {} }],
    anchorEl: guideRowsEl.querySelector('.guide-row.active-row'),
    className: 'guide-actions',
  });
}

/**
 * ±24 h (colour keys when a remote has them, otherwise the actions menu).
 * Without the time machine the guide can't go back past the current slot,
 * same rule as ◀ (moveGuideSelectionTime).
 * @param {number} direction -1 for a day back, 1 for a day forward.
 */
export function shiftGuideDay(direction) {
  // Calendar-day steps (addDays), not +/-86400000: a DST day is 23 or 25 hours, and ms arithmetic
  // left the window an hour off its slot grid for the rest of the session.
  const windowMs = guideSlotMs() * guideSlots();
  const canRewind = !!(S.config.timeMachine && S.config.timeMachine.enabled);
  const floor = floorToSlot(viewNow());
  let start = addDays(S.guideWindowStart, direction);
  if (!canRewind && start < floor) start = floor;
  if (start === S.guideWindowStart) return;
  S.guideWindowStart = start;
  S.guideSelTime = Math.min(Math.max(addDays(S.guideSelTime, direction), start), start + windowMs - 1);
  closeGuidePopover();
  renderGuideGrid();
}

/**
 * Moves the guide to the next (or previous) daypart's start (docs/design/20 C10): ] and [ on a keyboard,
 * NEXT / BACK in the program menu. Without the time machine it won't go before now.
 * @param {number} direction 1 for the next daypart, -1 for the previous.
 * @returns {boolean} Whether the guide moved.
 */
export function jumpGuideDaypart(direction) {
  const row = selectedRow();
  const parts = daypartsFor(S.config, row && row.kind === 'channel' ? row.ch : null);
  const jump = daypartJump(parts, S.guideSelTime, direction);
  if (!jump) return false;
  const canRewind = !!(S.config.timeMachine && S.config.timeMachine.enabled);
  const floor = floorToSlot(viewNow());
  const start = canRewind ? floorToSlot(jump.atMs) : Math.max(floor, floorToSlot(jump.atMs));
  if (start === S.guideWindowStart && direction < 0 && !canRewind) return false;
  S.guideWindowStart = start;
  S.guideSelTime = Math.max(jump.atMs, start) + 1;
  closeGuidePopover();
  renderGuideGrid();
  flashMessage(String(jump.row.label).toUpperCase());
  return true;
}

/**
 * Long-press OK in the guide (doc 01 §5.3, doc 11 §2.3): what you can do with
 * the highlighted program. Plugins add items through the
 * 'guide-program-actions' core hook ({ channel, entry, actions }) — the tape
 * deck's RECORD is one.
 */
export function openGuideProgramActions() {
  const row = selectedRow();
  if (!row) return;
  const items = [];
  const tvMenu = { label: 'TV MENU', run: () => openTvMenu() };
  const timeMachineOn = !!(S.config.timeMachine && S.config.timeMachine.enabled);
  let programFile = null;
  if (row.kind === 'special') {
    items.push({ label: 'TUNE', run: () => { tuneToChannel(row.number); closeGuideGrid(); } });
  } else {
    const { ch } = row;
    const cells = guideCells(ch, S.guideWindowStart, S.guideWindowStart + guideSlotMs() * (guideSlots() + 6));
    const cell = cells[cellIndexAt(cells, S.guideSelTime)];
    if (cell && cell.kind === 'run') {
      items.push({ label: 'OPEN LIST', run: () => openRunList(ch, cell, selectedCellEl()) });
    } else if (cell) {
      const { entry } = cell;
      programFile = entry.file;
      const title = getDisplayTitle(entry.file);
      // First, so "start of this show" from live TV is ◀, hold OK, OK.
      if (timeMachineOn) {
        items.push({
          label: 'WATCH FROM START',
          run: () => {
            S.guideSelTime = entry.start + 1;
            jumpToGuideEntry(ch, entry);
            closeGuideGrid();
          },
        });
      }
      // Cable-guide program info already is the info page.
      if (currentProfile()) {
        items.push({
          label: 'RECORD ONCE',
          run: () => personalCommand({ type: 'recording.request', requestType: 'airing', channel: ch.number, start: entry.start, end: entry.end, breaks: 'as-aired' }),
        });
        const seriesId = (entry.file.series && (entry.file.series.id || entry.file.series.name)) || entry.file.item;
        if (seriesId) items.push({
          label: 'RECORD SERIES',
          run: () => personalCommand({ type: 'recording.request', requestType: 'series', channel: ch.number, start: entry.start, end: entry.end, seriesId, breaks: 'as-aired' }),
        });
      }
      const actions = [];
      runCoreHooks('guide-program-actions', { channel: ch, entry, actions });
      actions.filter((a) => a && a.label && typeof a.run === 'function').forEach((a) => {
        items.push({ label: String(a.label).toUpperCase(), icon: a.icon, run: () => a.run() });
      });
      if (entry.start > viewNow()) {
        const exists = reminderList().some((r) => r.channelNumber === ch.number && r.start === entry.start && r.path === entry.file.path);
        items.push({
          label: exists ? 'REMINDER SET' : 'REMIND ME',
          className: exists ? 'past' : '',
          run: () => { if (!exists) addProgramReminder({ channel: ch, entry, title }); },
        });
      }
    }
  }
  items.push({ label: 'GUIDE −24 HOURS', run: () => shiftGuideDay(-1) });
  items.push({ label: 'GUIDE +24 HOURS', run: () => shiftGuideDay(1) });
  // Daypart jumps (docs/design/20 C10): to the next daypart's start (PRIME TIME), or back one.
  const jumpRow = selectedRow();
  const parts = daypartsFor(S.config, jumpRow && jumpRow.kind === 'channel' ? jumpRow.ch : null);
  const ahead = daypartJump(parts, S.guideSelTime, 1);
  const back = daypartJump(parts, S.guideSelTime, -1);
  if (ahead) items.push({ label: `NEXT: ${String(ahead.row.label).toUpperCase()}`, run: () => jumpGuideDaypart(1) });
  if (back && (back.atMs >= floorToSlot(viewNow()) || (S.config.timeMachine && S.config.timeMachine.enabled))) {
    items.push({ label: `BACK: ${String(back.row.label).toUpperCase()}`, run: () => jumpGuideDaypart(-1) });
  }
  items.push(tvMenu);
  // Program info's action tiles.
  closeGuidePopover();
  const info = openProgramInfo({
    grid: guideGrid,
    items,
    description: programDescription(programFile && programFile.description, programFile, { credits: !(S.config.display && S.config.display.programInfoCredits === false) }),
    onClose: () => { if (popover === info) popover = null; },
  });
  popover = info;
}

/**
 * Builds one channel's guide row for the current window.
 * Records the selected cell on `selRef.info` when it is on this row.
 * @param {object} ch The channel config.
 * @param {number} windowEnd End of the guide window, epoch ms.
 * @param {object} selRef Receives `{ ch, entry, cell }` for the selected cell.
 * @param {number} [minMs] The micro-program threshold; defaults to `microProgramMs()`.
 * @returns {HTMLElement} The row element.
 */
function buildChannelRow(ch, windowEnd, selRef, minMs = microProgramMs()) {
  const cells = guideCells(ch, S.guideWindowStart, windowEnd, minMs);
  const row = document.createElement('div');
  row.className = 'guide-row' + (ch.number === S.guideSelNumber ? ' active-row' : '');
  row.setAttribute('role', 'row');

  const chanCell = document.createElement('div');
  chanCell.className = 'guide-row-chan';
  chanCell.setAttribute('role', 'rowheader');
  chanCell.dataset.slot = 'guide-rail';
  chanCell.dataset.active = String(ch.number === S.guideSelNumber);
  // Addressable by channel number so anything that wants to decorate a row
  // later can find it again without re-rendering the grid — the 30s tick
  // deliberately doesn't rebuild rows (see the render-signature fast path
  // below), so a marker that only appeared at build time would lag behind
  // whatever it is reporting.
  chanCell.dataset.channelNumber = String(ch.number);
  const chanText = document.createElement('div');
  chanText.className = 'grc-text';
  chanText.innerHTML = `<span class="grc-num" data-slot="guide-rail-number"><span class="grc-prefix">CH </span>${formatChannelNumber(ch.number)}</span><span class="grc-name" data-slot="guide-rail-name">${escapeHtml(railName(ch))}</span>`;
  if (abbreviatedNames()) chanText.title = ch.name || '';
  chanCell.appendChild(buildChannelBadge(ch, { small: true, editable: false }));
  chanCell.appendChild(chanText);
  // Generic decoration point: core knows nothing about who listens or what
  // they add, only that a row for this channel now exists.
  runCoreHooks('guide-channel-cell', { channel: ch, cell: chanCell });

  const track = document.createElement('div');
  track.className = 'guide-row-track';
  track.dataset.slot = 'guide-track';

  cells.forEach((cell) => {
    const pos = spanPercent(cell.start, cell.end, S.guideWindowStart, windowEnd, { minWidthPct: 2 });
    if (!pos) return;
    const isSel = ch.number === S.guideSelNumber && S.guideSelTime >= cell.start && S.guideSelTime < cell.end;
    if (isSel) selRef.info = { ch, entry: cell.entry || null, cell };

    const block = document.createElement('div');
    block.dataset.slot = 'guide-cell';
    // Focus stays on the grid; the highlighted cell is exposed through aria-activedescendant (syncGuideAria).
    block.id = `guide-cell-${ch.number}-${Math.round(cell.start)}`;
    block.setAttribute('role', 'gridcell');
    block.setAttribute('aria-selected', String(isSel));
    block.className = 'guide-entry' + (cell.kind === 'run' ? ' guide-entry-run' : '') + (isSel ? ' sel' : '') +
      (cell.end <= viewNow() ? ' past' : '') +
      // Started before the window: the cable-guide layout marks it with "<".
      (cell.start < S.guideWindowStart ? ' cont' : '');
    block.style.left = pos.left + '%';
    block.style.width = pos.width + '%';
    // Read back by refreshPastClasses() below on the fast-path re-render —
    // lets the "past" dimming keep advancing on the 30s tick without
    // needing to rebuild this block (or recompute the schedule) at all.
    block.dataset.end = String(cell.end);

    if (cell.kind === 'run') {
      setEntryLabel(block, runLabel(cell));
      block.title = cell.items.slice(0, 8).map((entry) => `${formatSlotLabel(entry.start)} ${getDisplayTitle(entry.file)}`).join('\n')
        + (cell.items.length > 8 ? `\n+${cell.items.length - 8} more` : '');
      block.addEventListener('click', () => {
        S.guideSelNumber = ch.number;
        S.guideSelTime = cell.start + 1;
        renderGuideGrid();
        openRunList(ch, cell, selectedCellEl() || block);
      });
      track.appendChild(block);
      return;
    }

    const { entry } = cell;
    const genreStyle = guideGenreStyleForFile(entry.file, S.config, document.documentElement.dataset.theme, { defaultEnabled: true, guess: true, channel: ch });
    if (genreStyle) {
      block.classList.add('guide-entry-genre');
      block.dataset.genre = genreStyle.key;
      block.style.setProperty('--guide-genre-bg', genreStyle.background);
      block.style.setProperty('--guide-genre-fg', genreStyle.foreground);
    }
    // Opt-in only — an entry.block with no theme.accent (the overwhelming
    // default) leaves .guide-entry's own CSS untouched, same look as before
    // block theming existed. See applyBlockTheme (power.js) for the
    // corresponding live-playback treatment.
    if (entry.block && entry.block.theme && entry.block.theme.accent) {
      block.style.borderLeftColor = entry.block.theme.accent;
      block.classList.add('guide-entry-themed');
    }
    // On a grid the cell is the slot's program, marked NEW on its first time round (docs/design/20 C10).
    const listing = listingOf(entry, getDisplayTitle);
    setEntryLabel(block, listing.title);
    if (listing.isNew) {
      block.appendChild(Object.assign(document.createElement('span'), { className: 'guide-entry-new', textContent: listing.kind === 'slot' || !listing.kind ? 'NEW' : 'SPECIAL' }));
      block.title = `${listing.title} · ${listing.kind === 'slot' || !listing.kind ? 'NEW' : 'SPECIAL'}`;
    }
    block.addEventListener('click', () => {
      S.guideSelNumber = ch.number;
      S.guideSelTime = entry.start + 1;
      jumpToGuideEntry(ch, entry);
      closeGuideGrid();
    });
    // Right-click: this program's actions, the desktop's way to the menu a
    // remote reaches by holding OK.
    block.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      S.guideSelNumber = ch.number;
      S.guideSelTime = entry.start + 1;
      renderGuideGrid();
      openGuideProgramActions();
    });
    track.appendChild(block);
  });

  // Break pods (B / TV menu toggle) as a thin band along the bottom of the
  // track, the same marks SCHEDULE > ON AIR draws (timeline-render.js) —
  // breaks overlay content time rather than carving out their own slot
  // (interstitials.js), so a band under the program reads right where the old
  // full-height hatched blocks covered the program they interrupt.
  if (S.guideShowBreaks) {
    track.classList.add('has-breaks');
    breakEntriesInWindow(ch, S.guideWindowStart, windowEnd).forEach((brk) => {
      const pos = spanPercent(brk.start, brk.end, S.guideWindowStart, windowEnd, { minWidthPct: 0.4 });
      if (!pos) return;
      const mark = breakMarkEl(brk, { className: 'guide-break' });
      mark.title = `${formatSlotLabel(brk.start)} ${GUIDE_BREAK_LABELS[brk.breakType] || 'PAID PROGRAMMING'}`;
      mark.style.left = pos.left + '%';
      mark.style.width = pos.width + '%';
      mark.addEventListener('click', (event) => {
        event.stopPropagation();
        S.guideSelNumber = ch.number;
        S.guideSelTime = brk.start + 1;
        jumpToGuideEntry(ch, brk);
        closeGuideGrid();
      });
      track.appendChild(mark);
    });
  }

  row.appendChild(chanCell);
  row.appendChild(track);
  return row;
}

/**
 * A special (plugin/virtual) channel: one full-width cell with the plugin's
 * own "what's on" line, since it has no schedule to lay out. A normal row
 * otherwise — selectable, tuned with Enter/OK (docs/design/11 §2.1).
 * @param {object} row A special guide row `{ number, info }`.
 * @returns {HTMLElement} The row element.
 */
function buildSpecialRow(row) {
  const { number, info } = row;
  const rowEl = document.createElement('div');
  rowEl.className = 'guide-row guide-row-special' + (number === S.guideSelNumber ? ' active-row' : '');
  rowEl.setAttribute('role', 'row');

  const chanCell = document.createElement('div');
  chanCell.className = 'guide-row-chan';
  chanCell.setAttribute('role', 'rowheader');
  chanCell.dataset.slot = 'guide-rail';
  chanCell.dataset.active = String(number === S.guideSelNumber);
  chanCell.dataset.channelNumber = String(number);
  chanCell.appendChild(buildChannelBadge({ number, name: info.name, icon: null }, { small: true, editable: false }));
  const chanText = document.createElement('div');
  chanText.className = 'grc-text';
  chanText.innerHTML = `<span class="grc-num" data-slot="guide-rail-number"><span class="grc-prefix">CH </span>${formatChannelNumber(number)}</span><span class="grc-name" data-slot="guide-rail-name">${escapeHtml(abbreviatedNames() ? (abbreviateChannelName(info.name) || info.name) : info.name)}</span>`;
  chanCell.appendChild(chanText);
  runCoreHooks('guide-channel-cell', { channel: { number, name: info.name }, cell: chanCell });

  const track = document.createElement('div');
  track.className = 'guide-row-track';
  track.dataset.slot = 'guide-track';
  const block = document.createElement('div');
  block.dataset.slot = 'guide-cell';
  block.id = `guide-cell-${number}-special`;
  block.setAttribute('role', 'gridcell');
  block.setAttribute('aria-selected', String(number === S.guideSelNumber));
  block.className = 'guide-entry guide-entry-special' + (number === S.guideSelNumber ? ' sel' : '');
  block.style.left = '0%';
  block.style.width = '100%';
  // Re-read on the fast-path tick (refreshSpecialCells) — a plugin's nowText
  // can change with its own state while the grid itself stays put.
  block.dataset.specialNumber = String(number);
  setEntryLabel(block, info.nowText || info.name);
  block.addEventListener('click', () => {
    S.guideSelNumber = number;
    tuneToChannel(number);
    closeGuideGrid();
  });
  track.appendChild(block);

  rowEl.appendChild(chanCell);
  rowEl.appendChild(track);
  return rowEl;
}

/**
 * Appends rows `[startIdx, endIdx)` to the rows container.
 * @param {Array<object>} rows Guide rows.
 * @param {number} windowEnd End of the guide window, epoch ms.
 * @param {number} startIdx First row index.
 * @param {number} endIdx Index after the last row.
 * @param {object} selRef Receives the selected cell's info.
 * @param {number} minMs The micro-program threshold.
 */
function renderRowRange(rows, windowEnd, startIdx, endIdx, selRef, minMs) {
  for (let rowIdx = startIdx; rowIdx < endIdx; rowIdx++) {
    const row = rows[rowIdx];
    guideRowsEl.appendChild(row.kind === 'special' ? buildSpecialRow(row) : buildChannelRow(row.ch, windowEnd, selRef, minMs));
  }
}

/**
 * @returns {boolean} True when special channels are listed above the lineup.
 */
function specialsAtTop() {
  return !!(S.config.display && S.config.display.guideSpecialsAtTop);
}

/**
 * Every row the grid shows right now, specials included, in display order.
 * @returns {Array<object>} Guide rows.
 */
export function currentGuideRows() {
  const specials = virtualChannelNumbers().map((number) => virtualChannelInfo(number));
  return guideRows(filteredChannels(), specials, { specialsAtTop: specialsAtTop(), query: S.guideFilterQuery });
}

/**
 * Returns the selected guide row.
 * @param {Array<object>} [rows] Guide rows; defaults to the current ones.
 * @returns {?object} The selected row, or `null` when there are none.
 */
function selectedRow(rows = currentGuideRows()) {
  const idx = selectedIndex(rows, S.guideSelNumber);
  return idx === -1 ? null : rows[idx];
}

/**
 * Renders channels [nextIdx, list.length) a chunk at a time via setTimeout(0)
 * passes instead of all at once — each channel's getChannelSchedule() call
 * is real work (recomputes that channel's schedule for the visible window),
 * and with 70+ channels doing it all synchronously on open is what caused
 * the guide-open freeze. renderGen guards against a
 * stale chunked pass (from a render that's since been superseded by a newer
 * renderGuideGrid() call — filter change, tick refresh, dock toggle)
 * continuing to append rows into a grid that's moved on.
 * @param {Array<object>} rows Guide rows.
 * @param {number} windowEnd End of the guide window, epoch ms.
 * @param {number} nextIdx First row still to render.
 * @param {object} selRef Receives the selected cell's info.
 * @param {number} renderGen The render generation this pass belongs to.
 * @param {number} minMs The micro-program threshold.
 */
function scheduleRemainingRows(rows, windowEnd, nextIdx, selRef, renderGen, minMs) {
  if (renderGen !== S.guideRenderGen) return;
  const endIdx = Math.min(rows.length, nextIdx + GUIDE_ROW_CHUNK_SIZE);
  renderRowRange(rows, windowEnd, nextIdx, endIdx, selRef, minMs);
  if (endIdx < rows.length) {
    setTimeout(() => scheduleRemainingRows(rows, windowEnd, endIdx, selRef, renderGen, minMs), 0);
  } else {
    // Rows added after the initial positionNowLine() call grow the rows
    // container's scroll height — re-run it so the now-line stretches
    // down through every channel, not just the ones rendered synchronously.
    positionNowLine(windowEnd);
  }
}

// Signature of everything that affects what the grid's DOM should contain.
// Real time isn't part of it — for a fixed (config, window, filter, slot
// count, selection) combo the set of schedule blocks is deterministic, so
// time passing on its own never needs a rebuild, only a moved live-line and
// updated past-dimming (see refreshPastClasses/positionNowLine below).
let lastGuideRenderSig = null;

/**
 * The row numbers are part of it: a plugin channel appearing or the specials
 * switching sides changes which rows exist without touching configGeneration.
 * @param {Array<object>} rows Guide rows.
 * @param {number} windowEnd End of the guide window, epoch ms.
 * @param {number} minMs The micro-program threshold.
 * @returns {string} The signature.
 */
function guideRenderSignature(rows, windowEnd, minMs) {
  return [
    S.configGeneration, S.guideWindowStart, windowEnd, S.guideFilterQuery, S.guideView,
    S.guideDocked, S.guideShowBreaks, guideSlots(), rows.map((r) => r.number).join(','), S.guideSelNumber, S.guideSelTime,
    minMs, document.documentElement.dataset.theme,
  ].join('|');
}

/**
 * Refreshes the "what's on" text of special-channel cells without a rebuild.
 * @param {Array<object>} rows Guide rows.
 */
function refreshSpecialCells(rows) {
  guideRowsEl.querySelectorAll('.guide-entry[data-special-number]').forEach((el) => {
    const row = rows.find((r) => r.kind === 'special' && String(r.number) === el.dataset.specialNumber);
    const label = el.querySelector('.guide-entry-label');
    if (!row || !label) return;
    const text = row.info.nowText || row.info.name;
    if (label.textContent !== text) { label.textContent = text; el.title = text; }
  });
}

/**
 * Docked height (docs/design/11 §2.2): the strip holds its chrome (info line,
 * time header, hints) plus --guide-docked-rows whole rows. .guide-grid is a
 * CSS size container, so it can't size itself to content — this measures the
 * chrome and hands guide.css a height (--guide-docked-h), which CSS still
 * keeps between 46% and 75% of the screen. The chrome doesn't depend on the
 * strip's height, so one pass settles.
 */
function fitDockedGuideHeight() {
  if (!S.guideDocked || guideGrid.classList.contains('hidden')) return;
  const rowEls = Array.from(guideRowsEl.children).filter((el) => el.classList.contains('guide-row'));
  const gridStyle = getComputedStyle(guideGrid);
  const rowsStyle = getComputedStyle(guideRowsEl);
  const rows = parseFloat(gridStyle.getPropertyValue('--guide-docked-rows')) || 5;
  const minRow = parseFloat(gridStyle.getPropertyValue('--guide-row-height')) || 52;
  // The tallest rendered row, so a wrapped name or title doesn't cost a row.
  const rowH = rowEls.slice(0, 40).reduce((max, el) => Math.max(max, el.offsetHeight), minRow);
  const gap = parseFloat(rowsStyle.rowGap) || 0;
  const chrome = guideGrid.offsetHeight - guideRowsEl.clientHeight;
  // Gaps only between rows: a trailing one would show a sliver of the next row.
  const target = Math.ceil(chrome + rows * rowH + (rows - 1) * gap + (parseFloat(rowsStyle.paddingTop) || 0) + 1);
  const current = parseFloat(guideGrid.style.getPropertyValue('--guide-docked-h')) || 0;
  if (Math.abs(current - target) > 1) guideGrid.style.setProperty('--guide-docked-h', `${target}px`);
  publishPictureArea();
}

/**
 * docs/design/11 §2.2: in TV mode the docked strip takes the bottom of the
 * screen and the picture shrinks into what is left, rather than playing
 * full-size behind it. Desktop keeps the picture full-size, which is the look
 * that mode has always had.
 *
 * The height published here is the strip's RESOLVED height — offsetHeight,
 * after guide.css has clamped --guide-docked-h between its floor and ceiling —
 * not the target fitDockedGuideHeight asked for, so the picture never overlaps
 * a strip that came out taller or shorter than requested.
 */
function publishPictureArea() {
  // The cable-guide Mini Guide sits over the full picture instead.
  const docked = false;
  if (!docked) {
    if (crtContainer.style.getPropertyValue('--guide-picture-h')) {
      crtContainer.style.removeProperty('--guide-picture-h');
      refreshPictureArea();
    }
    return;
  }
  const available = Math.max(0, crtContainer.clientHeight - guideGrid.offsetHeight);
  const previous = parseFloat(crtContainer.style.getPropertyValue('--guide-picture-h')) || 0;
  if (Math.abs(previous - available) <= 1) return;
  crtContainer.style.setProperty('--guide-picture-h', `${available}px`);
  // The bezel sizes #player with inline geometry, so CSS alone cannot move it.
  refreshPictureArea();
}

// The strip's height changes for reasons this module does not drive: a theme
// with taller chrome, a web font finishing loading, the rows box rewrapping at
// a new width. Observing it keeps the picture tracking the strip without every
// one of those paths having to remember to republish. Belt and braces rather
// than a fix for a known bug — the call sites below cover everything currently
// exercised — but publishPictureArea is cheap and a stale picture area is
// visible as the picture overlapping the guide.
//
// No feedback loop: this only ever resizes #player, which is not observed.
if (typeof ResizeObserver !== 'undefined') {
  const pictureAreaObserver = new ResizeObserver(() => {
    publishPictureArea();
    syncListingsPicture(guideGrid, crtContainer);
  });
  pictureAreaObserver.observe(guideGrid);
  pictureAreaObserver.observe(crtContainer);
}

let guideResizeFrame = 0;
window.addEventListener('resize', () => {
  if (guideGrid.classList.contains('hidden')) return;
  cancelAnimationFrame(guideResizeFrame);
  guideResizeFrame = requestAnimationFrame(() => {
    closeGuidePopover();
    renderGuideGrid(); // fast path unless the shorts threshold moved
    fitDockedGuideHeight();
    const idx = selectedIndex(currentGuideRows(), S.guideSelNumber);
    if (idx >= 0) scrollSelectedRowIntoView(idx);
    positionNowLine(S.guideWindowStart + guideSlotMs() * guideSlots());
  });
});

/**
 * Scroll the rows container so the selected row is whole on screen, with a
 * row of margin docked and centred on the full page (guide-model.js).
 * @param {number} selIdx The selected row index.
 */
function scrollSelectedRowIntoView(selIdx) {
  const rowEls = Array.from(guideRowsEl.children).filter((el) => el.classList.contains('guide-row'));
  if (!rowEls[selIdx]) return;
  const top = rowScrollTop({
    rows: rowEls.map((el) => ({ top: el.offsetTop, height: el.offsetHeight })),
    selIdx,
    viewportH: guideRowsEl.clientHeight,
    scrollTop: guideRowsEl.scrollTop,
    contentH: guideRowsEl.scrollHeight,
    // The cable-guide Mini Guide keeps the selection in its middle row.
    mode: 'full',
  });
  if (top !== guideRowsEl.scrollTop) guideRowsEl.scrollTop = top;
}

/**
 * Companion to the block.dataset.end stamped in buildChannelRow — moves the
 * "already aired" dimming forward on the fast-path re-render without
 * touching anything else in the (unchanged) grid.
 */
function refreshPastClasses() {
  const now = viewNow();
  guideRowsEl.querySelectorAll('.guide-entry[data-end]').forEach((el) => {
    el.classList.toggle('past', Number(el.dataset.end) <= now);
  });
}

// Remote focus on a bar outside the grid: Cloud's tab row ({ kind: 'tabs', index }) or Classic's
// promotion strip ({ kind: 'promo' }); null while the grid has it.
let guideBarFocus = null;
// A click in the grid gives it the focus back.
guideRowsEl?.addEventListener('pointerdown', () => { if (guideBarFocus) { guideBarFocus = null; syncGuideBarFocus(); } });

/**
 * Paints the bar focus: the focused tab or the strip takes the focus fill, and the grid's selected
 * cell drops its own so only one thing reads as focused.
 */
function syncGuideBarFocus() {
  const tabs = guideGrid.querySelectorAll('.cg-guide-tab');
  if (guideBarFocus && guideBarFocus.kind === 'tabs' && !tabs.length) guideBarFocus = null;
  const promo = guideGrid.querySelector(':scope > .cg-guide-promo .cg-promo-panel');
  if (guideBarFocus && guideBarFocus.kind === 'promo' && !promo) guideBarFocus = null;
  tabs.forEach((tab, i) => tab.classList.toggle('focus', !!guideBarFocus && guideBarFocus.kind === 'tabs' && guideBarFocus.index === i));
  promo?.classList.toggle('focus', !!guideBarFocus && guideBarFocus.kind === 'promo');
  guideGrid.classList.toggle('cg-bar-focus', !!guideBarFocus);
}

/**
 * Moves the remote's focus onto a bar from the grid's edge: up from the first row to Cloud's tabs
 * (its Guide tab), down from the last row to Classic's promotion strip. Elsewhere, and in the Mini
 * Guide, the arrow keeps its usual job.
 * @param {number} direction -1 for up, 1 for down.
 * @returns {boolean} True when focus moved onto a bar.
 */
function enterGuideBar(direction) {
  if (guideGrid.classList.contains('docked')) return false;
  const rows = currentGuideRows();
  if (!rows.length) return false;
  const idx = selectedIndex(rows, S.guideSelNumber);
  const layout = document.documentElement.dataset.guideLayout;
  if (direction < 0 && idx === 0 && layout === 'cloud') {
    const tabs = [...guideGrid.querySelectorAll('.cg-guide-tab')];
    if (!tabs.length) return false;
    guideBarFocus = { kind: 'tabs', index: Math.max(0, tabs.findIndex((t) => t.classList.contains('current'))) };
  } else if (direction > 0 && idx === rows.length - 1 && layout === 'classic') {
    const promo = guideGrid.querySelector(':scope > .cg-guide-promo .cg-promo-panel');
    if (!promo || !promo.offsetParent) return false;
    guideBarFocus = { kind: 'promo' };
  } else {
    return false;
  }
  syncGuideBarFocus();
  return true;
}

/**
 * Keys while a bar has the remote's focus. Tabs: ◀▶ walk them, OK opens one, ▼ or Back returns to
 * the grid. Strip: OK opens the feature, ▲ returns to the last row, ▼ wraps to the first, Back
 * returns to the grid. Any other key gives the grid its focus back and keeps its usual job.
 * @param {KeyboardEvent} e The key event.
 * @returns {boolean} True when the key was used here.
 */
function handleGuideBarKey(e) {
  const focus = guideBarFocus;
  const back = () => { guideBarFocus = null; syncGuideBarFocus(); };
  if (focus.kind === 'tabs') {
    const count = guideGrid.querySelectorAll('.cg-guide-tab').length;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      focus.index = Math.min(count - 1, Math.max(0, focus.index + (e.key === 'ArrowLeft' ? -1 : 1)));
      syncGuideBarFocus();
      return true;
    }
    if (e.key === 'Enter') { const i = focus.index; back(); runCloudTab(i); return true; }
    if (e.key === 'ArrowDown' || e.key === 'Escape') { back(); return true; }
    if (e.key === 'ArrowUp') return true;
  } else {
    if (e.key === 'Enter') {
      const panel = guideGrid.querySelector(':scope > .cg-guide-promo .cg-promo-panel');
      back();
      if (panel) runGuidePromo(Number(panel.dataset.index));
      return true;
    }
    if (e.key === 'ArrowUp' || e.key === 'Escape') { back(); return true; }
    if (e.key === 'ArrowDown') { back(); moveGuideSelectionRow(1); return true; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return true;
  }
  back();
  return false;
}

/**
 * The Cloud skin's tab row in the guide's header (its top bar carried the tabs, the current one
 * outlined): built once per open from the same tabs the Quick Menu shows, and dropped in the other
 * skins. A click runs the tab; the remote reaches them with ▲ from the first row (enterGuideBar).
 */
function renderCloudGuideTabs() {
  const brand = guideGrid.querySelector('.guide-brand');
  if (!brand) return;
  let row = brand.querySelector('.cg-guide-tabs');
  if (document.documentElement.dataset.guideLayout !== 'cloud') { row?.remove(); syncGuideBarFocus(); return; }
  const tabs = cloudTabItems();
  const sig = tabs.map((t) => t.label).join('|');
  if (row && row.dataset.sig === sig) { syncGuideBarFocus(); return; }
  if (!row) {
    row = document.createElement('div');
    row.className = 'cg-guide-tabs';
    row.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (btn) runCloudTab(Number(btn.dataset.tab));
    });
    brand.appendChild(row);
  }
  row.dataset.sig = sig;
  row.innerHTML = tabs.map((t, i) => `<button type="button" tabindex="-1" class="cg-guide-tab${t.guide ? ' current' : ''}" data-tab="${i}">${escapeHtml(t.label)}</button>`).join('');
  syncGuideBarFocus();
}

// How long each of Classic's guide promotions stays up before the next takes its turn.
const PROMO_TURN_MS = 5 * 60 * 1000;

/**
 * Classic's promotion strip under the full guide (the SD-era box kept one there): a white panel with
 * a red icon block, two lines and a red pill naming where the feature lives. One promotion per
 * five minutes of the clock, so reopening the guide doesn't flip it; a click, or OK once ▼ from the
 * last row has focused it (enterGuideBar), opens the feature.
 * Dropped in the other skins.
 */
function renderGuidePromo() {
  let strip = guideGrid.querySelector(':scope > .cg-guide-promo');
  if (document.documentElement.dataset.guideLayout !== 'classic') { strip?.remove(); syncGuideBarFocus(); return; }
  const promos = guidePromos();
  const index = Math.floor(Date.now() / PROMO_TURN_MS) % promos.length; // real-time: a UI rotation, not schedule state
  const promo = promos[index];
  if (strip && strip.dataset.promo === promo.name) { syncGuideBarFocus(); return; }
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'cg-guide-promo';
    strip.addEventListener('click', (e) => {
      const panel = e.target.closest('.cg-promo-panel');
      if (panel) runGuidePromo(Number(panel.dataset.index));
    });
    guideGrid.appendChild(strip);
  }
  strip.dataset.promo = promo.name;
  strip.innerHTML = `<button type="button" tabindex="-1" class="cg-promo-panel" data-index="${index}">`
    + `<span class="cg-promo-icon">${iconSvg(promo.icon)}</span>`
    + `<span class="cg-promo-text">${escapeHtml(promo.lead)}<br>with <em>${escapeHtml(promo.name)}</em></span>`
    + `<span class="cg-promo-pill">${escapeHtml(promo.where)} ›</span></button>`;
  syncGuideBarFocus();
}

/**
 * Renders the guide grid for the current window, filter and selection.
 * Takes a fast path that only moves the live line and dimming when the render signature
 * is unchanged; large lineups fill in a chunk at a time.
 */
export function renderGuideGrid() {
  if (sortedChannels().length === 0) { closeGuideGrid(); return; }
  // The top bar's clock is 12-hour with am/pm, like every page header's (header.js).
  guideBrandClockEl.textContent = guideClock(new Date(viewNow()));
  document.getElementById('guide-brand-messages')?.classList.toggle('hidden', !(currentMessageCount() > 0));
  renderCloudGuideTabs();
  renderGuidePromo();
  // Rail logos are opt-in on the cable-guide layout (cable-guide.css).
  guideGrid.classList.toggle('cg-rail-logos', !!(S.config.display && S.config.display.guideRailLogos));
  const rows = currentGuideRows();
  if (rows.length === 0) {
    guideTimeHeaderEl.innerHTML = '';
    guideRowsEl.innerHTML = '';
    guideRowsEl.appendChild(guideGridlinesEl);
    guideRowsEl.appendChild(guideNowLineEl);
    guideNowLineEl.classList.add('hidden');
    giNumberEl.textContent = '--';
    giChannelEl.textContent = 'NO CHANNEL MATCHES';
    giTitleEl.textContent = programResultsEl && !programResultsEl.classList.contains('hidden')
      ? 'Matching upcoming programs are listed beside the search box.' : '—';
    giTimeEl.textContent = '';
    lastGuideRenderSig = null;
    return;
  }
  const selIdx = selectedIndex(rows, S.guideSelNumber);
  S.guideSelNumber = rows[selIdx].number;
  const windowEnd = S.guideWindowStart + guideSlotMs() * guideSlots();

  // Measured once per render: the shorts threshold is a pixel width (see
  // microProgramMs), and reading layout per row while appending rows would
  // force a layout for every one.
  const minMs = microProgramMs();
  const sig = guideRenderSignature(rows, windowEnd, minMs);
  if (sig === lastGuideRenderSig && guideRowsEl.children.length > 0) {
    // The corner clock (Mini Guide, Cloud's full guide) is in the header this
    // fast path doesn't rebuild.
    const nowEl = guideTimeHeaderEl.querySelector('.guide-th-now');
    if (nowEl) nowEl.textContent = guideClock(new Date(viewNow()), !!(S.config.display && S.config.display.clock24), true);
    positionNowLine(windowEnd);
    refreshPastClasses();
    refreshSpecialCells(rows);
    syncGuideAria();
    return;
  }
  lastGuideRenderSig = sig;
  const renderGen = ++S.guideRenderGen;

  // Same column token the rows use (guide.css), so a theme or a narrow window
  // that resizes the channel rail doesn't slide every time label off its slot.
  guideTimeHeaderEl.style.gridTemplateColumns = `var(--guide-chan-col, 170px) repeat(${guideSlots()}, 1fr)`;
  // The day label shows on the cable-guide layout only (guide.css hides it).
  // Off today it carries the date too, and the docked Mini Guide swaps its
  // corner clock for it (cable-guide.css), so paging days always shows which.
  const dayLabel = guideDayLabel(S.guideWindowStart, viewNow());
  const offToday = dayLabel !== 'Today';
  // Today reads as the weekday, the way the boxes printed it: in full on HD,
  // three letters on Classic.
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(S.guideWindowStart).getDay()];
  const todayText = document.documentElement.dataset.guideLayout === 'classic' ? weekday.slice(0, 3) : weekday;
  const dayText = offToday ? `${dayLabel.slice(0, 3)} ${new Date(S.guideWindowStart).getMonth() + 1}/${new Date(S.guideWindowStart).getDate()}` : todayText;
  guideTimeHeaderEl.innerHTML = `<div${offToday ? ' class="guide-th-otherday"' : ''}><span class="guide-th-day">${dayText}</span>`
    + `<span class="guide-th-now">${guideClock(new Date(viewNow()), !!(S.config.display && S.config.display.clock24), true)}</span></div>` + Array.from(
    { length: guideSlots() },
    (_, i) => {
      const slot = S.guideWindowStart + i * guideSlotMs();
      // A slot that starts a new day names it, so scrolling past midnight shows.
      const midnight = i > 0 && new Date(slot).getHours() === 0 && new Date(slot).getMinutes() === 0;
      const wd = WEEKDAYS[new Date(slot).getDay()];
      const prefix = midnight ? `<span class="guide-th-newday">${wd.charAt(0)}${wd.slice(1, 3).toLowerCase()}</span>` : '';
      return `<div class="guide-th-slot">${prefix}${formatSlotLabel(slot)}</div>`;
    }
  ).join('');

  // Gridline spacing tracks the configurable slot count.
  guideRowsEl.style.setProperty('--guide-slot-w', `${100 / guideSlots()}%`);

  const winDate = new Date(S.guideWindowStart);
  // The cable-guide layout writes its top line in title case, with a hint
  // short enough for Classic's wider face.
  const day = `${WEEKDAYS[winDate.getDay()].slice(0, 3)} ${MONTHS[winDate.getMonth()]}`;
  guideDateRangeEl.textContent =
    `${menuLabel(day)} ${winDate.getDate()}  ` +
    `${formatSlotLabel(S.guideWindowStart)} – ${formatSlotLabel(windowEnd)}`;
  guideSearchEl.placeholder = CABLE_GUIDE_SEARCH_HINT;

  const previousScrollTop = guideRowsEl.scrollTop;
  guideRowsEl.innerHTML = '';
  guideRowsEl.appendChild(guideGridlinesEl);
  guideRowsEl.appendChild(guideNowLineEl);

  const selRef = { info: null };

  // Visible-first, but only for lists actually big enough to need it (see
  // GUIDE_LAZY_FILL_THRESHOLD) — render enough rows to cover the current
  // viewport synchronously, padded out past the selected row (plus its
  // margin row) so it's guaranteed available for the scroll and info-panel
  // update right below. The rest of a large lineup (70+) is filled in
  // afterward via scheduleRemainingRows so a single open doesn't block the
  // main thread computing every channel's schedule at once. Special rows are
  // cheap (no schedule), but count toward the batch like any other row.
  const initialCount = rows.length <= GUIDE_LAZY_FILL_THRESHOLD
    ? rows.length
    : Math.min(rows.length, Math.max(selIdx + 2, S.guideDocked ? 7 : 24));
  renderRowRange(rows, windowEnd, 0, initialCount, selRef, minMs);

  // Rebuilding the rows resets the scroll position; start from where it was
  // so a one-row move only scrolls as far as it has to.
  fitDockedGuideHeight();
  guideRowsEl.scrollTop = previousScrollTop;
  scrollSelectedRowIntoView(selIdx);

  positionNowLine(windowEnd);
  updateGuideInfoPanel(rows[selIdx], selRef.info);
  syncGuideAria();

  if (initialCount < rows.length) {
    setTimeout(() => scheduleRemainingRows(rows, windowEnd, initialCount, selRef, renderGen, minMs), 0);
  }
}

/**
 * With the time machine on, picking a program in the guide shifts the
 * viewing clock so that program starts from its beginning — the whole
 * point of the mode. Without it, this is a plain tune-in as before.
 * @param {object} ch The channel config.
 * @param {?object} entry The schedule entry picked, or nothing for a plain tune.
 */
export function jumpToGuideEntry(ch, entry) {
  if (S.config.timeMachine && S.config.timeMachine.enabled && entry) {
    setViewedTime(entry.start);
    updateTimeShiftBadge();
  }
  tuneToChannel(ch.number);
  // Picking a program that isn't on now moves the view off live. Say so even
  // with the TIME SHIFT badge turned off, or only the clock would show it.
  const offset = S.timeOffsetMs;
  if (Math.abs(offset) >= 60000) {
    flashMessage(`${offset > 0 ? 'AHEAD OF LIVE' : 'BEHIND LIVE'} ${formatOffset(offset)}${isTvMode() ? '' : ' · L FOR LIVE'}`, 'guideJumpFlash', 4000);
  }
}

/**
 * Positions the guide's live line, hiding it when now is outside the window.
 * @param {number} windowEnd End of the guide window, epoch ms.
 */
export function positionNowLine(windowEnd) {
  const trackEl = guideRowsEl.querySelector('.guide-row-track');
  const now = viewNow();
  if (!trackEl || now < S.guideWindowStart || now > windowEnd) {
    guideNowLineEl.classList.add('hidden');
    return;
  }
  const pct = (now - S.guideWindowStart) / (windowEnd - S.guideWindowStart);
  guideNowLineEl.style.left = `${trackEl.offsetLeft + pct * trackEl.offsetWidth}px`;
  // top/bottom: 0 alone sizes against guide-rows' own (visible) box height,
  // not its scrollable content — with 70+ channels that leaves the line
  // stopping partway down the list. Pin an explicit height to the full
  // scrollable content so it runs the whole length of the guide.
  guideNowLineEl.style.height = `${guideRowsEl.scrollHeight}px`;
  guideNowLineEl.classList.remove('hidden');
}

// Bumped on every poster request, so a slow local poster lookup can't land on a later program.
let guidePosterToken = 0;

/**
 * Shows the selected program's poster in the guide header (only the Cloud skin draws it,
 * docs/design/22 §4): its matched online poster, else a poster file beside the media; hidden
 * when it has neither.
 * @param {?object} file The selected program's playlist file, or null.
 */
function showGuidePoster(file) {
  if (!giPosterEl) return;
  const token = ++guidePosterToken;
  const info = file ? programDetails(file) : null;
  const hide = () => { giPosterEl.classList.add('hidden'); giPosterEl.removeAttribute('src'); };
  if (info && info.imageUrl) {
    giPosterEl.src = info.imageUrl;
    giPosterEl.classList.remove('hidden');
  } else if (info && info.posterPath && window.api && typeof window.api.toFileUrl === 'function') {
    Promise.resolve(window.api.toFileUrl(info.posterPath)).then((url) => {
      if (token !== guidePosterToken) return;
      if (url) { giPosterEl.src = url; giPosterEl.classList.remove('hidden'); } else hide();
    }).catch(() => { if (token === guidePosterToken) hide(); });
  } else hide();
}

/**
 * row: a guideRows() entry (guide-model.js).
 * Fills the guide's info panel for the selected row.
 * @param {?object} row The selected guide row.
 * @param {?object} selectedInfo The selected cell's `{ ch, entry, cell }`, if any.
 */
export function updateGuideInfoPanel(row, selectedInfo) {
  if (!row) return;
  const ch = row.kind === 'special' ? { number: row.number, name: row.info.name } : row.ch;
  giNumberEl.textContent = formatChannelNumber(ch.number);
  // The cable-guide header names a channel by its call letters, like the rail.
  giChannelEl.textContent = channelCallLetters(ch) || ch.name || 'UNTITLED CHANNEL';
  if (row.kind === 'special') {
    giTitleEl.textContent = row.info.nowText || row.info.name;
    giTimeEl.textContent = '';
  } else if (selectedInfo && selectedInfo.cell && selectedInfo.cell.kind === 'run') {
    giTitleEl.textContent = runLabel(selectedInfo.cell);
    giTimeEl.textContent = `${formatSlotLabel(selectedInfo.cell.start)} – ${formatSlotLabel(selectedInfo.cell.end)}`;
  } else if (selectedInfo && selectedInfo.entry) {
    // The cable-guide header names the series; the episode is quoted in
    // the description below it, as the real boxes did.
    const listing = listingOf(selectedInfo.entry, getDisplayTitle);
    giTitleEl.textContent = listing.kind
      ? listing.title
      : programHeading(selectedInfo.entry.file, getDisplayTitle(selectedInfo.entry.file));
    giTimeEl.textContent = guideRange(new Date(selectedInfo.entry.start), new Date(selectedInfo.entry.end), !!(S.config.display && S.config.display.clock24));
  } else {
    giTitleEl.textContent = '—';
    giTimeEl.textContent = '';
  }
  // Rating badge and description: only the cable-guide layout shows them.
  const file = row.kind === 'channel' && selectedInfo && selectedInfo.entry ? selectedInfo.entry.file : null;
  const rating = file ? (file.rating === 'NONE' ? null : (file.rating || ch.rating)) : null;
  giRatingEl.textContent = rating || '';
  giRatingEl.classList.toggle('empty', !rating);
  const note = file ? listingNote(listingOf(selectedInfo.entry, getDisplayTitle)) : '';
  const described = file ? programDescription(file.description, file, { credits: false }) : '';
  giDescEl.textContent = [note, described].filter(Boolean).join(' ');
  showGuidePoster(file);
  // Restart the crossfade on every update: remove the class, force a
  // reflow read, then re-add it — plain re-adding an already-present class
  // is a no-op and wouldn't replay the animation.
  giTitleEl.classList.remove('gi-update');
  giTimeEl.classList.remove('gi-update');
  void giTitleEl.offsetWidth;
  giTitleEl.classList.add('gi-update');
  giTimeEl.classList.add('gi-update');
}

/**
 * Moves the guide selection up or down a row, wrapping at the ends.
 * @param {number} direction Rows to move; negative moves up.
 */
export function moveGuideSelectionRow(direction) {
  const rows = currentGuideRows();
  if (rows.length === 0) return;
  S.guideSelNumber = moveSelection(rows, S.guideSelNumber, direction);
  renderGuideGrid();
}

/**
 * A screenful at a time (CH± on a remote). Stops at the ends rather than
 * wrapping, the way a remote's CH key pages a list.
 * @param {number} direction -1 for up, 1 for down.
 * @param {number} step Rows per page.
 */
export function pageGuideSelection(direction, step) {
  const rows = currentGuideRows();
  if (rows.length === 0) return;
  S.guideSelNumber = moveSelection(rows, S.guideSelNumber, direction * Math.max(1, step), { wrap: false });
  renderGuideGrid();
}

/**
 * Move selection to the previous/next show on the current row. Won't move
 * earlier than the show airing right now — a live guide can't rewind.
 * @param {number} direction -1 for the previous show, 1 for the next.
 */
export function moveGuideSelectionTime(direction) {
  const row = selectedRow();
  // A special row is one full-width cell: there's no other program to move to.
  if (!row || row.kind !== 'channel') return;
  const { ch } = row;
  const now = viewNow();
  // The time machine turns the guide into a two-way browser; without it
  // the guide stays live-only and can't scroll into the past.
  const canRewind = !!(S.config.timeMachine && S.config.timeMachine.enabled);
  // Read around the window, not from now: walking from now hit
  // getChannelSchedule's segment cap a few days out (each block change is a
  // segment), the selection fell off the end and ▶ stopped moving.
  const nearStart = Math.min(S.guideWindowStart, S.guideSelTime) - guideSlotMs() * 8;
  const rangeStart = canRewind ? nearStart : Math.max(floorToSlot(now), nearStart);
  const rangeEnd = S.guideWindowStart + guideSlotMs() * (guideSlots() + 6);
  // Cells, not raw entries: a merged run of shorts is one step.
  const schedule = guideCells(ch, rangeStart, rangeEnd);
  if (schedule.length === 0) return;

  let idx = schedule.findIndex((en) => S.guideSelTime >= en.start && S.guideSelTime < en.end);
  if (idx === -1) idx = 0;
  const nowIdx = canRewind ? 0 : Math.max(schedule.findIndex((en) => now >= en.start && now < en.end), 0);
  const newIdx = idx + direction;
  if (newIdx < nowIdx || newIdx >= schedule.length) return;

  const target = schedule[newIdx];
  S.guideSelTime = target.start + 1;

  const windowEnd = S.guideWindowStart + guideSlotMs() * guideSlots();
  if (target.start < S.guideWindowStart) {
    S.guideWindowStart = canRewind
      ? floorToSlot(target.start)
      : Math.max(floorToSlot(now), floorToSlot(target.start));
  } else if (target.end > windowEnd) {
    S.guideWindowStart = floorToSlot(target.start);
  }
  renderGuideGrid();
}

/**
 * Handles a key while the guide grid is open.
 * Covers the program-search results, the filter box, popovers and grid navigation.
 * @param {KeyboardEvent} e The key event.
 */
export function handleGuideGridKey(e) {
  // Focus inside the program-search results: Enter/Space activate the focused
  // button natively, Tab walks the buttons; only Escape is ours (close them).
  // A key from the phone remote or a game controller is dispatched on the
  // window itself, which is not a Node and would make contains() throw.
  if (programResultsEl && e.target instanceof Node && e.target !== document && programResultsEl.contains(e.target)) {
    if (e.key === 'Escape') {
      hideProgramResults();
      guideSearchEl.focus();
      e.preventDefault();
      return;
    }
    // Arrow keys walk the results: up/down between rows, left/right between a
    // row's title and its REMIND ME button.
    const arrow = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] }[e.key];
    if (arrow) {
      const rows = Array.from(programResultsEl.querySelectorAll('.guide-program-result'));
      const rowIndex = rows.findIndex((row) => row.contains(e.target));
      if (rowIndex >= 0) {
        const buttons = Array.from(rows[rowIndex].querySelectorAll('button'));
        const col = Math.max(0, buttons.indexOf(e.target));
        if (arrow[0]) {
          const next = rows[rowIndex + arrow[0]];
          if (next) { const nb = next.querySelectorAll('button'); nb[Math.min(col, nb.length - 1)].focus(); }
          else if (arrow[0] < 0) guideSearchEl.focus();
        } else {
          const target = buttons[col + arrow[1]];
          if (target && !target.disabled) target.focus();
        }
        e.preventDefault();
      }
    }
    return;
  }
  // While the filter box has focus, only intercept Escape — everything
  // else (letters, digits, arrows for cursor movement) is normal typing.
  if (document.activeElement === guideSearchEl) {
    if (e.key === 'ArrowDown' && programResultsEl && !programResultsEl.classList.contains('hidden')) {
      const first = programResultsEl.querySelector('.guide-program-result button');
      if (first) { first.focus(); e.preventDefault(); return; }
    }
    if (e.key === 'Tab') {
      // Tab moves on to the program-search results when there are any.
      if (!programResultsEl || programResultsEl.classList.contains('hidden') || !programResultsEl.querySelector('button:not([disabled])')) {
        e.preventDefault();
        guideSearchEl.focus();
      }
    } else if (e.key === 'Escape') {
      clearTimeout(programSearchTimer);
      hideProgramResults();
      if (guideSearchEl.value) {
        guideSearchEl.value = '';
        S.guideFilterQuery = '';
        guideSearchEl.blur();
        renderGuideGrid();
      } else {
        guideSearchEl.blur();
        closeGuideGrid();
      }
      e.preventDefault();
    } else if (e.key === 'Enter') {
      guideSearchEl.blur();
      e.preventDefault();
    }
    return;
  }

  // A popover (shorts list, program actions) is modal while open.
  if (popover) {
    handleGuidePopoverKey(e);
    e.preventDefault();
    return;
  }

  if (guideBarFocus && handleGuideBarKey(e)) {
    e.preventDefault();
    return;
  }

  if (e.key === '/') {
    focusGuideSearch();
    e.preventDefault();
    return;
  }

  switch (e.key) {
    case 'ArrowUp': if (!enterGuideBar(-1)) moveGuideSelectionRow(-1); break;
    case 'ArrowDown': if (!enterGuideBar(1)) moveGuideSelectionRow(1); break;
    case 'ArrowLeft': moveGuideSelectionTime(-1); break;
    case 'ArrowRight': moveGuideSelectionTime(1); break;
    case 'Enter': {
      const row = selectedRow();
      const selCh = row && row.kind === 'channel' ? row.ch : null;
      if (row && row.kind === 'special') {
        tuneToChannel(row.number);
      } else if (selCh) {
        const cells = guideCells(selCh, S.guideWindowStart, S.guideWindowStart + guideSlotMs() * (guideSlots() + 6));
        const selCell = cells[cellIndexAt(cells, S.guideSelTime)];
        if (selCell && selCell.kind === 'run') {
          openRunList(selCh, selCell, selectedCellEl());
          break;
        }
        jumpToGuideEntry(selCh, selCell ? selCell.entry : undefined);
      }
      closeGuideGrid();
      break;
    }
    case 'Escape':
    case 'g':
    case 'G':
      closeGuideGrid();
      break;
    case 'd':
    case 'D':
      toggleGuideDockMode();
      break;
    case 'b':
    case 'B':
      toggleGuideShowBreaks();
      break;
    case 'i':
    case 'I':
      // Cable-guide program info already carries the details.
      openGuideProgramActions();
      break;
    case 'a':
    case 'A':
      // This program's actions from a keyboard (a remote holds OK).
      openGuideProgramActions();
      break;
    case 's':
    case 'S':
      closeGuideGrid();
      showSetupScreen();
      break;
    case ']':
      jumpGuideDaypart(1);
      break;
    case '[':
      jumpGuideDaypart(-1);
      break;
    case 'c':
    case 'C':
      // Same shortcut as on the TV screen — CRT effects toggle should
      // work regardless of whether the guide is open, so you don't have
      // to close the guide just to flip the effect on or off.
      toggleCrt();
      break;
    default:
      return;
  }
  e.preventDefault();
}
