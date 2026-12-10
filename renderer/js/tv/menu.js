// A real, D-pad/OK-navigable action menu — replaces the old keyboard-
// shortcut reference (a flat legend of "press X for Y" text, exactly as
// useless on a remote with no letter keys as the hint bar's own text was)
// with actual focusable buttons that DO the thing when activated, calling
// the exact same functions the keyboard shortcuts already call. Opened the
// same way the old reference screen was (the ? key) — works identically
// whether driven by mouse click, Enter/OK via a real keyboard, or a
// synthetic KeyboardEvent from the Android TV wrapper or the phone touch
// controls, since all of those already just dispatch a 'keydown' that
// lands here the same way.
import { guideGrid, shortcutsOverlayEl } from '../core/dom.js';
import { changeFavoriteChannel, tuneToChannel } from '../playback/core.js';
import { AIR_CHECK_MENU_MAX, airCheckLabel, airChecks, recallAirCheck, saveAirCheck } from '../library/airchecks.js';
import { showDetailsForCurrentChannel } from './details.js';
import { closeGuideGrid, cycleGuideView, focusGuideSearch, openGuideGrid, toggleGuideDockMode, toggleGuideShowBreaks } from '../guide/guide.js';
import { GUIDE_VIEW_LABELS } from '../core/guide-filter.js';
import { skipCurrentBreak } from '../playback/breaks.js';
import { toggleRecentChannels } from '../playback/recent-channels.js';
import { cgMenuKey, cgMenuMode, closeCgMenu, openQuickMenu, renderMainMenu } from '../cable-guide/main-menu.js';
import { openSearchPage } from '../cable-guide/search-page.js';
import { openByChannelPage } from '../cable-guide/by-channel.js';
import { openMessagesPage } from '../cable-guide/messages.js';
import { openOnDemand } from '../ondemand/pages.js';
import { openDvr } from '../ondemand/dvr-pages.js';
import { onDemandEnabled } from '../ondemand/player.js';
import { getRendererService, interruptEntries } from '../plugin/host.js';
import {
  currentProgramStart, enterTimeMachine, exitTimeMachine, jumpToBreakEnd, restartCurrentShow, returnToLive, timeMachineAvailable, timeMachineGoTo,
} from '../playback/timemachine.js';
import { formatClock } from '../core/util.js';
import { openTimeCalendar } from '../playback/time-calendar.js';
import { goToTargets, pickerTime, clampPicker, timeMachineOptions } from '../timeline/scrubber.js';
import {
  toggleMute, adjustVolume, toggleCrt, cyclePictureMode, cycleAspectMode,
  cycleSleepTimer, powerOff, toggleHintBar,
} from '../playback/power.js';
import { confirmPcShutdown, pcShutdownEnabled } from '../playback/pc-power.js';
import { getClientId, MONTHS, S, WEEKDAYS, viewNow } from '../core/state.js';
import { getChannelSchedule } from '../core/schedule.js';
import { isPreviewingTvMode, isTvMode, setTvPreview, setUsageModePreference } from './usage-mode.js';
import { commitEntry, cycleSapMode, openSetupOnDesk, pushDigit, recallQuickJump, saveQuickJump, showSetupScreen } from '../app.js';
import { getChannel, subChannelsEnabled } from '../core/channels.js';
import { tvSetupItems } from './setup.js';
import { openLearnMode, openRemoteTest } from '../remote/test.js';
import { backExitsImmediately, setBackExitsImmediately } from './input.js';
import { openOnScreenKeyboard } from '../ui/on-screen-keyboard.js';
import {
  currentProfile, handoffTo, joinSharedSession, leaveSharedSession,
  personalCommand, profiles, startSharedSession, switchProfile,
} from '../personal/state.js';


// Any registerInterrupt entry (plugins.js) contributes its own menu button
// here — generalizes what used to be a couple of hardcoded entries naming
// specific plugins by id, so any interrupt plugin shows up in the TV menu
// automatically without a core code change.
// ---------- TIME MACHINE › (docs/design/11 §3.2) ----------
/**
 * Go to… targets first, then the day/hour picker, then on/off and live. With
 * the time machine switched off in settings it stays the plain toggle it was.
 * @returns {object} The TIME MACHINE menu item: a submenu when enabled, else a plain on/off toggle.
 */
function timeMachineMenuItem() {
  const enabled = !!(S.config.timeMachine && S.config.timeMachine.enabled);
  if (!enabled) return { label: 'TIME MACHINE', run: () => (S.timeMachineOn ? exitTimeMachine() : enterTimeMachine()) };
  return { label: 'TIME MACHINE ›', submenu: timeMachineSubmenu };
}

/**
 * Formats a day as a short weekday, month and date, using the names in `state.js`.
 * @param {number} ms A time on the day (ms).
 * @returns {string} The label.
 */
function dayLabel(ms) {
  const d = new Date(ms);
  return `${WEEKDAYS[d.getDay()].slice(0, 3)} ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/**
 * Builds the TIME MACHINE submenu from `viewNow()`: the Go to… targets, the calendar and day/hour pickers, open or close, and return to live.
 * @returns {object} The menu level, `{ title, items }`.
 */
function timeMachineSubmenu() {
  const now = viewNow();
  const available = S.timeMachineOn || timeMachineAvailable();
  const items = available
    ? goToTargets(now, currentProgramStart(), timeMachineOptions(S.config)).map((target) => ({
      label: target.label,
      run: () => timeMachineGoTo(target.at, target.label),
    }))
    : [];
  if (available) items.push({ label: 'PICK A DATE (CALENDAR)…', run: () => openTimeCalendar() });
  if (available) items.push({ label: 'PICK DAY & HOUR…', submenu: dayHourPicker });
  // A few seconds before the show comes back from the break on now (or the next one).
  if (available) items.push({ label: 'END OF BREAK', run: async () => { if (!S.timeMachineOn) enterTimeMachine(); await jumpToBreakEnd(); } });
  items.push({ label: S.timeMachineOn ? 'CLOSE TIME MACHINE' : 'OPEN TIME MACHINE', run: () => (S.timeMachineOn ? exitTimeMachine() : enterTimeMachine()) });
  items.push({ label: 'RETURN TO LIVE', run: () => returnToLive() });
  return { title: available ? 'TIME MACHINE · GO TO…' : 'TIME MACHINE · NOT ON THIS CHANNEL', items };
}

// A D-pad-only picker: step the day and hour with buttons that keep the menu
// open, then GO. ±7 days from the viewed day (scrubber-model.js).
let picker = { dayOffset: 0, hour: 20 };
/**
 * Builds the day/hour picker level; its step buttons change the module's `picker` state and keep the menu open.
 * @returns {object} The menu level, `{ title, onOpen, items }`.
 */
function dayHourPicker() {
  const now = viewNow();
  const range = timeMachineOptions(S.config).pickerDays;
  const target = pickerTime(now, picker, range);
  const hourText = formatClock(new Date(target));
  const step = (change) => () => { picker = clampPicker({ dayOffset: picker.dayOffset + (change.day || 0), hour: picker.hour + (change.hour || 0) }, range); };
  return {
    title: `GO TO ${dayLabel(target)} · ${hourText}`,
    onOpen: () => { picker = clampPicker({ dayOffset: 0, hour: new Date(now).getHours() }, range); },
    // Two value rows (docs/design/22 §8): ◀ ▶ step them; OK on one steps forward.
    items: [
      { label: `DAY: ${dayLabel(target)}`, name: 'DAY', value: dayLabel(target), keepOpen: true, run: step({ day: 1 }), adjust: (dir) => step({ day: dir })() },
      { label: `HOUR: ${hourText}`, name: 'HOUR', value: hourText, keepOpen: true, run: step({ hour: 1 }), adjust: (dir) => step({ hour: dir })() },
      { label: `GO TO ${dayLabel(target)} ${hourText}`, run: () => timeMachineGoTo(target, `${dayLabel(target)} ${hourText}`) },
    ],
  };
}

/**
 * While the guide is open, its own actions come first (docs/design/11 §2.3):
 * a remote has no D or B key, and search needs a way to reach the keyboard.
 * @returns {Array<object>} Guide menu items, or none while the guide is closed.
 */
function guideActions() {
  if (!guideGrid || guideGrid.classList.contains('hidden')) return [];
  // `guide: true` keeps the guide open when they run (leaveGuideFor).
  return [
    { label: S.guideDocked ? 'FULL PAGE GUIDE' : 'DOCK GUIDE', guide: true, run: () => toggleGuideDockMode() },
    { label: S.guideShowBreaks ? 'HIDE BREAKS' : 'SHOW BREAKS', guide: true, run: () => toggleGuideShowBreaks() },
    { label: 'SEARCH GUIDE', guide: true, run: () => focusGuideSearch() },
    // ALL CHANNELS → FAVORITES → NOT WATCHED LATELY, which had no remote path.
    { label: `VIEW: ${GUIDE_VIEW_LABELS[S.guideView] || GUIDE_VIEW_LABELS.all}`, guide: true, keepOpen: true, run: () => cycleGuideView() },
  ];
}

// ---------- TV mode: a hierarchical menu (docs/design/01 §6.3) ----------
// One column of large choices, a breadcrumb title, Back up a level — instead
// of the desktop grid, which stays exactly as it was. Everything the app can
// do is reachable from here with D-pad + OK + Back alone.
/**
 * Builds a menu item that opens a submenu level.
 * @param {string} label The item's label; ` ›` is added.
 * @param {string} title The submenu's title.
 * @param {() => Array<object>} items Builds the submenu's items each time it opens.
 * @param {number} [columns] The submenu's column count.
 * @param {string} [help] The item's help line.
 * @returns {object} The menu item.
 */
function section(label, title, items, columns, help) {
  return { label: `${label} ›`, help, submenu: () => ({ title, items: items(), columns }) };
}

/**
 * Quick-jump slots 1-4, which only Ctrl/Alt + number reached before. Shared
 * by the TV menu and the desktop menu.
 * @returns {Array<object>} A GO TO and a SAVE item for each slot.
 */
function quickJumpItems() {
  return ['1', '2', '3', '4'].flatMap((slot) => {
    const target = S.quickJumpSlots && S.quickJumpSlots[slot];
    return [
      { label: `GO TO SLOT ${slot}${target != null ? ` · CH ${target}` : ' · EMPTY'}`, disabled: target == null, run: () => recallQuickJump(slot) },
      { label: `SAVE THIS CHANNEL AS SLOT ${slot}`, keepOpen: true, run: () => saveQuickJump(slot) },
    ];
  });
}

/**
 * Builds one item per household profile; switching away from a PIN-protected profile asks for its PIN first.
 * @returns {Array<object>} The menu items.
 */
function profileItems() {
  const active = currentProfile();
  return profiles().map((profile) => ({
    label: `${profile.id === active?.id ? '● ' : ''}${profile.name.toUpperCase()}${profile.restriction !== 'none' ? ` · ${profile.restriction.toUpperCase()}` : ''}`,
    disabled: profile.id === active?.id,
    run: async () => {
      let pin = null;
      if (active && active.restriction !== 'none' && active.hasPin) {
        pin = await openOnScreenKeyboard({ title: `PIN FOR ${active.name.toUpperCase()}`, maxLength: 4 });
        if (pin == null) return;
      }
      try { await switchProfile(profile.id, { pin }); } catch (e) { console.warn('[profiles]', e.message); }
    },
  }));
}

/**
 * Builds the MY SHOWS items for the current profile: ready recordings, which play on the tape deck, and pending requests.
 * @returns {Array<object>} The menu items.
 */
function myShowsItems() {
  const profile = currentProfile();
  if (!profile) return [{ label: 'CHOOSE A PROFILE FIRST', disabled: true }];
  const ready = Object.entries(profile.state.recordings || {}).filter(([, recording]) => recording.status === 'ready');
  const requests = profile.state.recordingRequests || [];
  const items = ready.map(([key, recording]) => ({
    label: `▶ ${String(recording.title || key.split('|').slice(-1)[0] || 'RECORDING').toUpperCase()}`,
    run: () => {
      const deck = getRendererService('tape-deck');
      if (!recording.tapeId || !deck?.play) return;
      tuneToChannel(101);
      setTimeout(() => deck.play(recording.tapeId, profile.state.resumePoints?.[`tape:${recording.tapeId}`]?.positionMs || 0), 250);
    },
  }));
  requests.forEach((request) => items.push({
    label: `${request.type.toUpperCase()} · CH ${request.channel} · ${new Date(request.start).toLocaleDateString()}`,
    disabled: true,
  }));
  return items.length ? items : [{ label: 'NO SHOWS OR RECORDING REQUESTS', disabled: true }];
}

/**
 * Builds the WATCH TOGETHER items: the session and LEAVE when in one, else START and JOIN.
 * @returns {Array<object>} The menu items.
 */
function togetherItems() {
  const session = S.sharedSession;
  if (session) return [
    { label: `${session.leader === getClientId() ? 'LEADING' : 'JOINED'} ${session.id} · CH ${session.channel}`, disabled: true },
    { label: 'LEAVE SESSION', run: () => leaveSharedSession().catch((e) => console.warn('[watch together]', e.message)) },
  ];
  return [
    { label: 'START SESSION', run: () => startSharedSession().catch((e) => console.warn('[watch together]', e.message)) },
    { label: 'JOIN SESSION…', run: async () => {
      const id = await openOnScreenKeyboard({ title: 'WATCH SESSION ID', maxLength: 40 });
      if (id) joinSharedSession(id.toLowerCase()).catch((e) => console.warn('[watch together]', e.message));
    } },
  ];
}

/**
 * Builds one CONTINUE ON… item per other screen that is online.
 * @returns {Array<object>} The menu items.
 */
function handoffItems() {
  const targets = (S.personalClients || []).filter((client) => client.id !== getClientId());
  return targets.length ? targets.map((client) => ({
    label: `${client.label.toUpperCase()} · ${client.id.slice(-4).toUpperCase()}`,
    run: () => handoffTo(client.id).catch((e) => console.warn('[handoff]', e.message)),
  })) : [{ label: 'NO OTHER SCREEN IS ONLINE', disabled: true }];
}

/**
 * Opens IMPORT: the full page in the cable-guide layout, setup's LIBRARY › IMPORT page otherwise. Loaded
 * on demand, so the TV menu doesn't pull the setup screen's modules in.
 */
function openImport() {
  import('../setup/importer.js').then((m) => m.openImportPage()).catch(() => showSetupScreen());
}

/**
 * A value row for the Main Menu (`Name:  ‹ value ›`, docs/design/22 §8): ◀ ▶ step it, OK steps forward.
 * @param {string} name The setting's name.
 * @param {string} value Its current value.
 * @param {(direction: number) => void} step Changes it by one in a direction (1 or -1).
 * @param {string} [help] The help line.
 * @returns {object} The menu item.
 */
function valueRow(name, value, step, help) {
  return { label: `${name}: ${value}`, name, value, help, keepOpen: true, run: () => step(1), adjust: (direction) => step(direction) };
}

/**
 * Steps one of the box's forward-only cycles (picture, aspect) in either direction: backwards is
 * the long way round.
 * @param {Function} cycle The cycle's one-step function.
 * @param {number} length How many values it has.
 * @returns {(direction: number) => void} The stepper.
 */
function cycleStep(cycle, length) {
  return (direction) => { for (let n = direction < 0 ? length - 1 : 1; n > 0; n -= 1) cycle(); };
}

const PICTURE_NAMES = { standard: 'STANDARD', vivid: 'VIVID', cinema: 'CINEMA' };
const ASPECT_NAMES = { contain: 'FIT', stretch: 'STRETCH', fill: 'FILL' };

/**
 * Records the program on now, as the guide's RECORD ONCE would, for the current profile.
 */
async function recordThisShow() {
  const ch = getChannel(S.currentNumber);
  if (!ch || !currentProfile()) return;
  const now = viewNow();
  const entry = getChannelSchedule(ch, now - 6 * 3600000, now + 1000).find((e) => e.start <= now && e.end > now);
  if (!entry) return;
  try {
    await personalCommand({ type: 'recording.request', requestType: 'airing', channel: ch.number, start: entry.start, end: entry.end, breaks: 'as-aired' });
  } catch (e) { console.warn('[record]', e.message); }
}

/**
 * GUIDE ›: the ways to look at the listings.
 * @returns {Array<object>} The menu items.
 */
function guideItems() {
  return [
    { label: 'LISTINGS BY TIME', help: 'Every channel, now and later, a full page.', guide: true, run: () => openGuideGrid({ full: true }) },
    { label: 'LISTINGS BY CHANNEL', help: 'One channel\'s day, a show at a time.', run: () => openByChannelPage() },
    { label: 'SEARCH', help: 'Find a show by spelling part of its title.', run: () => openSearchPage() },
    { label: 'MINI GUIDE', help: 'A few rows of listings over the picture.', guide: true, run: () => openGuideGrid({ docked: true }) },
    // A remote without digit keys still tunes by number, and reaches the quick-jump slots (docs/design/01 §5.3).
    { label: 'TUNE TO NUMBER…', help: 'Tune straight to a channel number.', submenu: numberPad },
    { label: 'QUICK-JUMP SLOTS…', help: 'Save up to four channels and jump straight back to them.', submenu: () => ({ title: 'TV MENU · GUIDE · QUICK-JUMP', items: quickJumpItems() }) },
  ];
}

/**
 * RECORDINGS ›: the DVR and My Shows together, and reminders.
 * @returns {Array<object>} The menu items.
 */
function recordingsItems() {
  return [
    { label: 'MY RECORDINGS', help: 'Your recordings, what is set to record, and setting a recording.', run: () => openDvr() },
    ...myShowsItems(),
    { label: 'REMINDERS', help: 'Reminders and notices.', run: () => openMessagesPage() },
  ];
}

/**
 * WATCH ›: what can be done with what's on now.
 * @returns {Array<object>} The menu items.
 */
function watchItems() {
  return [
    { label: 'INFO', run: () => showDetailsForCurrentChannel() },
    { label: 'START OVER', help: 'Watch this show from its beginning.', run: () => restartCurrentShow() },
    { label: 'SKIP THIS BREAK', help: 'Jump past the commercial break that\'s on now.', run: () => skipCurrentBreak() },
    { label: 'RETURN TO LIVE', run: () => returnToLive() },
    valueRow('AUDIO', String(S.sapMode || 'stereo').toUpperCase(), () => cycleSapMode(), 'Stereo, mono or the second audio program.'),
    // Captions and the plug-ins' own (an alert, a news crawl) come from registerInterrupt.
    ...interruptEntries().filter((e) => e.label).map((e) => ({ label: e.label, run: () => e.run({ manual: true }) })),
    { label: 'MARK AIR CHECK', run: () => saveAirCheck() },
    ...airChecks().slice(0, AIR_CHECK_MENU_MAX).map((mark) => ({
      label: `▶ ${airCheckLabel(mark)}`,
      run: () => recallAirCheck(mark.id),
    })),
    ...(currentProfile() ? [{ label: 'RECORD THIS SHOW', help: 'Record the program on now for this profile.', run: () => recordThisShow() }] : []),
    section('WATCH TOGETHER', 'TV MENU · WATCH TOGETHER', togetherItems),
    section('CONTINUE ON…', 'TV MENU · CONTINUE ON…', handoffItems),
  ];
}

/**
 * PICTURE & SOUND ›: value rows that show what each is set to.
 * @returns {Array<object>} The menu items.
 */
function pictureSoundItems() {
  return [
    valueRow('PICTURE', PICTURE_NAMES[S.config.pictureMode] || 'STANDARD', cycleStep(cyclePictureMode, 3)),
    valueRow('ASPECT', ASPECT_NAMES[S.config.aspectMode] || 'FIT', cycleStep(cycleAspectMode, 3)),
    valueRow('CRT EFFECT', S.config.crtEnabled === false ? 'OFF' : 'ON', () => toggleCrt()),
    valueRow('VOLUME', `${Math.round((S.config.volume ?? 1) * 100)}%`, (dir) => adjustVolume(dir * 0.1)),
    valueRow('MUTE', S.config.muted ? 'ON' : 'OFF', () => toggleMute()),
    valueRow('AUDIO', String(S.sapMode || 'stereo').toUpperCase(), () => cycleSapMode(), 'Stereo, mono or the second audio program.'),
    { label: 'FULLSCREEN', run: () => window.api.toggleFullscreen() },
  ];
}

/**
 * SETTINGS ›: the box's own settings. On the Cloud skin, which has no Main Menu page of its own
 * (its tabs stand in), what's on now comes first as a "Now" group: Watch, Time Machine and Messages
 * (docs/design/22 §8, Q3).
 * @returns {Array<object>} The menu items.
 */
function settingsItems() {
  const now = cloudTabs() ? [
    section('WATCH', 'TV MENU · WATCH', watchItems, undefined, 'What can be done with what\'s on now.'),
    { ...timeMachineMenuItem(), help: 'Go back in time and watch what aired then.' },
    { label: 'MESSAGES', help: 'Reminders and notices.', run: () => openMessagesPage() },
  ] : [];
  return [
    ...now,
    section('PICTURE & SOUND', 'TV MENU · PICTURE & SOUND', pictureSoundItems, undefined, 'Picture, aspect, the CRT effect, volume and audio.'),
    section('REMOTE', 'TV MENU · REMOTE', () => [
      { label: 'REMOTE TEST', run: () => openRemoteTest() },
      { label: 'CUSTOMIZE BUTTONS', run: () => openLearnMode() },
      { label: backExitsImmediately() ? 'BACK ASKS FIRST' : 'BACK EXITS AT ONCE', keepOpen: true, run: () => setBackExitsImmediately(!backExitsImmediately()) },
    ]),
    section(`WHO'S WATCHING: ${currentProfile()?.name || 'EVERYONE'}`, 'TV MENU · WHO’S WATCHING', profileItems),
    valueRow('SLEEP TIMER', S.sleepMinutes ? `${S.sleepMinutes} MIN` : 'OFF', () => cycleSleepTimer(), 'Turns the TV off after a while.'),
    valueRow('HINTS', S.config.display && S.config.display.hintBar === false ? 'OFF' : 'ON', () => toggleHintBar(), 'The bar of key hints along the bottom.'),
    // The cable-guide layout shows this hierarchy on desktop too, where the switch goes the other way.
    isPreviewingTvMode()
      ? { label: 'END TV PREVIEW', run: () => setTvPreview(false) }
      : isTvMode()
        ? { label: 'DESKTOP MODE', run: () => setUsageModePreference('desktop') }
        : { label: 'TV MODE', run: () => setUsageModePreference('tv') },
    ...(window.AndroidRemoteBridge && window.AndroidRemoteBridge.openClientSettings
      ? [{ label: 'TV CLIENT SETTINGS', run: () => window.AndroidRemoteBridge.openClientSettings() }] : []),
    // Setup with a remote (docs/design/01 §6.4, tv-setup.js); the full setup
    // screen is still one choice away for a keyboard and mouse.
    section('SETUP', 'TV MENU · SETUP', () => [
      ...tvSetupItems(section),
      // Bringing in media (docs/design/20 C12): a full page over the TV in the cable-guide layout, setup's
      // LIBRARY › IMPORT otherwise. Host only: it reads folders on this computer.
      ...(window.api && typeof window.api.libraryCall === 'function'
        ? [{ label: 'IMPORT MEDIA', help: 'Point it at a folder: it works out what everything is and suggests channels.', run: () => openImport() }] : []),
      { label: 'OPEN FULL SETUP', run: () => showSetupScreen() },
      // Setup on the desk monitor (docs/design/16): opens it there whatever
      // "Open setup there from" says; the TV keeps playing.
      ...(S.config.deskSetup && S.config.deskSetup.enabled
        ? [{ label: 'SETUP ON THE DESK', run: () => openSetupOnDesk('button') }] : []),
    ], undefined, 'Channels, the guide, breaks and everything else, with the remote.'),
    { label: 'POWER OFF', run: () => powerOff() },
    // Only once SYSTEM › POWER allows it (playback/pc-power.js); it asks first.
    ...(pcShutdownEnabled() ? [{ label: 'SHUT DOWN PC', run: () => confirmPcShutdown() }] : []),
  ];
}

/**
 * Whether the Cloud skin's tab bar stands in for the Main Menu page (docs/design/22 §8).
 * @returns {boolean} True on the Cloud '16 skin.
 */
function cloudTabs() {
  return document.documentElement.dataset.guideLayout === 'cloud';
}

/**
 * Builds the Main Menu (docs/design/22 §8): one page of seven, the same in every skin. Changing
 * channels isn't on it: CH ▲▼, Last, Recent and Favourites are remote buttons and Quick Menu tiles,
 * and digits tune. While the guide is open its own actions come first.
 * @returns {Array<object>} The menu items.
 */
function tvRootItems() {
  return [
    ...guideActions(),
    section('GUIDE', 'TV MENU · GUIDE', guideItems, undefined, 'See what\'s on now and later on every channel.'),
    ...(onDemandEnabled() ? [{ label: 'ON DEMAND', help: 'Rent movies and shows from your library and watch them any time.', run: () => openOnDemand() }] : []),
    section('RECORDINGS', 'TV MENU · RECORDINGS', recordingsItems, undefined, 'Your recordings and shows, what is set to record, and reminders.'),
    // Time Machine second-to-hand, so "yesterday same time" from live TV stays a few presses (docs/design/11 §5).
    { ...timeMachineMenuItem(), help: 'Go back in time and watch what aired then.' },
    section('WATCH', 'TV MENU · WATCH', watchItems, undefined, 'What can be done with what\'s on now.'),
    { label: 'MESSAGES', help: 'Reminders and notices.', run: () => openMessagesPage() },
    section('SETTINGS', 'TV MENU · SETTINGS', settingsItems, undefined, 'Picture and sound, the remote, who\'s watching, sleep and setup.'),
  ];
}

/**
 * Direct tuning without digit keys (docs/design/01 §5.3): a 3-column pad that
 * feeds the same entry buffer the number keys do.
 * @returns {object} The menu level, `{ title, items, columns: 3 }`.
 */
function numberPad() {
  const digit = (d) => ({ label: d, keepOpen: true, columnsItem: true, run: () => pushDigit(d) });
  const items = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit);
  items.push(subChannelsEnabled() ? { label: '·', keepOpen: true, run: () => pushDigit('.') } : { label: ' ', disabled: true, keepOpen: true, run: () => {} });
  items.push(digit('0'));
  items.push({ label: 'TUNE', run: () => commitEntry() });
  return { title: S.entryBuffer ? `TUNE TO ${S.entryBuffer}` : 'TUNE TO NUMBER', items, columns: 3 };
}

/**
 * The cable-guide Quick Menu: one row of tiles over the picture.
 * @returns {Array<object>} The tiles, `{ icon, label, help, run }` (or `toMain`).
 */
function quickTiles() {
  const lock = S.config.pinLock && S.config.pinLock.enabled;
  const list = [
    { icon: 'home', label: 'Main Menu', help: 'Go to the Main Menu', toMain: true },
    { icon: 'guide', label: 'Guide', help: 'See what\'s on now and later', guide: true, run: () => openGuideGrid() },
    { icon: 'clock', label: 'Time Machine', help: 'Go back in time', run: () => (S.timeMachineOn ? exitTimeMachine() : enterTimeMachine()) },
    { icon: 'start', label: 'Start Over', help: 'Watch this show from the start', run: () => restartCurrentShow() },
    { icon: 'recent', label: 'Recent', help: 'The channels you watched last', run: () => toggleRecentChannels() },
    { icon: 'favorite', label: 'Favourites', help: 'Next favourite channel', run: () => changeFavoriteChannel(1) },
    ...(onDemandEnabled() ? [{ icon: 'ondemand', label: 'On Demand', help: 'Order programs On Demand', run: () => openOnDemand() }] : []),
    { icon: 'dvr', label: 'DVR', help: 'View your DVR recordings or schedule', run: () => openDvr() },
    { icon: 'search', label: 'Search', help: 'Find a show by name', run: () => openSearchPage() },
    { icon: 'skip', label: 'Skip Break', help: 'Jump past this commercial break', run: () => skipCurrentBreak() },
    { icon: 'audio', label: 'Audio', help: `Stereo, mono or SAP (now ${String(S.sapMode || 'stereo').toUpperCase()})`, run: () => cycleSapMode() },
    { icon: 'lock', label: 'Parental Lock', help: lock ? 'The lock is on' : 'The lock is off', run: () => openTvMenuAt(['SETTINGS ›', 'SETUP ›', 'PARENTAL LOCK ›']) },
  ];
  return (cloudTabs() ? cloudTabItems() : list).map((tile) => (tile.run ? { ...tile, run: () => { leaveGuideFor(tile); tile.run(); } } : tile));
}

/**
 * The Cloud skin's top tabs (docs/design/22 §8): Guide, Recordings, On Demand and Search, and Settings
 * behind the gear, which also holds what's on now (Watch, Time Machine, Messages). The Quick Menu
 * shows them over the picture and the guide's header carries them in its top row.
 * @returns {Array<object>} The tabs, `{ icon, label, help, guide?, run }`.
 */
export function cloudTabItems() {
  return [
    { icon: 'guide', label: 'Guide', help: 'See what\'s on now and later', guide: true, run: () => openGuideGrid() },
    { icon: 'dvr', label: 'Recordings', help: 'Your recordings, what is set to record, and reminders', run: () => openTvMenuAt(['RECORDINGS ›']) },
    ...(onDemandEnabled() ? [{ icon: 'ondemand', label: 'On Demand', help: 'Order programs On Demand', run: () => openOnDemand() }] : []),
    { icon: 'search', label: 'Search', help: 'Find a show by name', run: () => openSearchPage() },
    { icon: 'settings', label: 'Settings', help: 'What\'s on now, picture and sound, the remote and setup', run: () => openTvMenuAt(['SETTINGS ›']) },
  ];
}

/**
 * The promotions Classic shows in the strip under its guide, the way the SD-era box advertised one
 * of its own features there: a line of what it does, the feature's name, and where it lives.
 * @returns {Array<object>} `{ icon, lead, name, where, run }`, in the order they take turns.
 */
export function guidePromos() {
  return [
    { icon: 'lock', lead: 'Take charge of your TV viewing', name: 'Parental Lock', where: 'Settings', run: () => openTvMenuAt(['SETTINGS ›', 'SETUP ›', 'PARENTAL LOCK ›']) },
    { icon: 'clock', lead: 'Watch what aired at any time', name: 'Time Machine', where: 'Main Menu', run: () => { const tm = timeMachineMenuItem(); if (tm.submenu) openTvMenuAt([tm.label]); else tm.run(); } },
    { icon: 'search', lead: 'Find any show by its title', name: 'Search', where: 'Main Menu', run: () => openSearchPage() },
    ...(onDemandEnabled() ? [{ icon: 'ondemand', lead: 'Movies and shows whenever you like', name: 'On Demand', where: 'Main Menu', run: () => openOnDemand() }] : []),
  ];
}

/**
 * Runs a promotion picked from Classic's guide strip: the guide closes first.
 * @param {number} index The promotion's place in {@link guidePromos}.
 */
export function runGuidePromo(index) {
  const promo = guidePromos()[index];
  if (!promo) return;
  leaveGuideFor(promo);
  promo.run();
}

/**
 * Runs a Cloud tab picked from the guide's header: the guide closes first unless it is the Guide tab.
 * @param {number} index The tab's place in {@link cloudTabItems}.
 */
export function runCloudTab(index) {
  const tab = cloudTabItems()[index];
  if (!tab) return;
  leaveGuideFor(tab);
  tab.run();
}

/**
 * Closes the guide before a picked menu item runs, on the cable-guide layout. The cable-guide menu
 * hides the guide while it's up (cable-guide.css), and its pages open inside the screen, under
 * #guide-grid. Picking something that isn't one of the guide's own actions leaves the guide first,
 * as the boxes do, so the page or picture it leads to is what shows.
 * @param {object} item The menu item or tile picked (`guide` marks the guide's own actions).
 */
function leaveGuideFor(item) {
  if (!item.guide && !guideGrid.classList.contains('hidden')) closeGuideGrid();
}

// Items are built fresh every time the menu opens (not once at module load)
// since interruptEntries() only reflects whatever's registered by then —
// plugin renderer.js modules import+register asynchronously (loadPlugins(),
// app.js) after this module's own top-level code has already run.
let menuPreviouslyFocused = null;
// Open submenus, innermost last; each is the function that builds it (so a
// picker step re-reads its labels). Back pops one level (handleTvMenuKey).
let menuStack = [];
let viewItems = [];

/**
 * What OK on an item does, in either layout's menu.
 * @param {?object} a The menu item.
 * @param {number} i Its index, for refocusing after a rebuild.
 */
function activateItem(a, i) {
  if (!a || a.disabled) return;
  if (a.submenu) {
    menuStack.push(a.submenu);
    const sub = a.submenu();
    if (sub.onOpen) sub.onOpen();
    rebuildMenu(0);
    return;
  }
  if (a.keepOpen) {
    const result = a.run();
    rebuildMenu(i);
    // An item that asks for something first (the on-screen keyboard)
    // relabels once it's answered.
    if (result && typeof result.then === 'function') {
      result.then(() => { if (!shortcutsOverlayEl.classList.contains('hidden')) rebuildMenu(i); });
    }
    return;
  }
  closeTvMenu();
  leaveGuideFor(a);
  a.run();
}

/**
 * Goes up one submenu level, or closes the menu at the top.
 */
function backOneLevel() {
  if (menuStack.length) { menuStack.pop(); rebuildMenu(0); } else closeTvMenu();
}

/**
 * The cable-guide Main Menu uses the TV hierarchy on desktop too, so every
 * section (profiles, my shows, watch together…) is reachable from both.
 * @param {object} view The menu level, `{ title, items }`.
 * @param {number} focusIndex The item to focus.
 */
function renderCableGuideMenu(view, focusIndex) {
  renderMainMenu(shortcutsOverlayEl, view, focusIndex, {
    activate: (i) => activateItem(viewItems[i], i),
    adjust: (i, direction) => {
      const item = viewItems[i];
      if (item && typeof item.adjust === 'function') { item.adjust(direction); rebuildMenu(i); }
    },
    back: backOneLevel,
    close: () => closeTvMenu(),
  });
}

/**
 * Opens the menu straight at a path of section labels (the Quick Menu's lock).
 * @param {string[]} path Item labels to follow from the root, e.g. `['SETTINGS ›', 'SETUP ›', 'PARENTAL LOCK ›']`.
 */
function openTvMenuAt(path) {
  openTvMenu();
  if (cgMenuMode() === 'quick') openTvMenu();
  let items = tvRootItems();
  for (const label of path) {
    const item = items.find((it) => it.label === label);
    if (!item || !item.submenu) break;
    menuStack.push(item.submenu);
    items = item.submenu().items;
  }
  rebuildMenu(0);
}

/**
 * Rebuilds the Main Menu for the current level (docs/design/22 §8).
 * @param {number} [focusIndex=0] The item to focus.
 */
function rebuildMenu(focusIndex = 0) {
  const level = menuStack[menuStack.length - 1];
  const view = level ? level() : { title: 'TV MENU', items: tvRootItems() };
  viewItems = view.items;
  renderCableGuideMenu(view, focusIndex);
}

/**
 * Opens the TV menu: the first press shows the Quick Menu, a second one the Main Menu.
 */
export function openTvMenu() {
  const wasHidden = shortcutsOverlayEl.classList.contains('hidden');
  if (wasHidden) menuPreviouslyFocused = document.activeElement;
  menuStack = [];
  if (wasHidden || cgMenuMode() !== 'quick') {
    shortcutsOverlayEl.classList.remove('hidden');
    openQuickMenu(shortcutsOverlayEl, quickTiles(), {
      toMain: () => rebuildMenu(0),
      close: () => closeTvMenu(),
    });
    shortcutsOverlayEl.focus({ preventScroll: true });
  } else {
    rebuildMenu(0);
  }
}

/**
 * Closes the TV menu at any level and gives focus back to where it was.
 */
export function closeTvMenu() {
  menuStack = [];
  closeCgMenu();
  shortcutsOverlayEl.classList.add('hidden');
  if (menuPreviouslyFocused && menuPreviouslyFocused.isConnected && menuPreviouslyFocused.getClientRects().length && menuPreviouslyFocused.focus) {
    menuPreviouslyFocused.focus({ preventScroll: true });
  } else if (document.activeElement && document.activeElement.blur) {
    document.activeElement.blur();
  }
  menuPreviouslyFocused = null;
}

/**
 * Keys while the menu is up: the Quick Menu and Main Menu take their own (main-menu.js cgMenuKey);
 * Escape goes up a level, and ? or Escape at the top closes it.
 * @param {KeyboardEvent} e The keydown event.
 */
export function handleTvMenuKey(e) {
  // preventDefault: an Enter that opens a page (Search) would otherwise go
  // on to press whatever that page focuses first (its "A" key).
  if (cgMenuMode() && cgMenuKey(e)) { e.preventDefault(); return; }
  if (e.key === 'Escape' && menuStack.length) {
    menuStack.pop();
    rebuildMenu(0);
    return;
  }
  if (e.key === '?' || e.key === 'Escape') closeTvMenu();
}
