// Usage mode and "Screen & speakers": target screen, audio output, TV mode
// screen, screen off action, screen edges and the audio leveler. Split out of
// settings.js.
import { S, dispatch } from '../core/state.js';
import { getAudioOutputChoice, isAudioOutputPresent, listAudioOutputs, setAudioOutput } from '../display/audio-output.js';
import { getTvModeScreen, setTvModeScreen, getUsageModePreference, onUsageModeChange, setTvPreview, setUsageModePreference, usageMode, usageModeSource } from '../tv/usage-mode.js';
import { flashScreenEdgeGuide, getCurrentScreen, getScreenEdge, getScreenOffAction, onCurrentScreenChange, setScreenEdge, setScreenOffAction } from '../display/tv-screen.js';
import { applyLeveler, levelerHouseLevel } from '../playback/leveler.js';

// Usage mode is per device (usage-mode.js), not config: a laptop and the
// living-room box sharing one channels.json can be in different modes.
const usageModeSelectEl = document.getElementById('usage-mode-select');
const usageModeStatusEl = document.getElementById('usage-mode-status');
/**
 * Shows this device's usage-mode preference in its select and the resolved mode and its source beside it.
 */
export function renderUsageModeSetting() {
  if (!usageModeSelectEl) return;
  usageModeSelectEl.value = getUsageModePreference();
  if (usageModeStatusEl) usageModeStatusEl.textContent = `NOW: ${usageMode().toUpperCase()} (${usageModeSource().toUpperCase()})`;
}
usageModeSelectEl?.addEventListener('change', () => {
  setUsageModePreference(usageModeSelectEl.value);
  renderUsageModeSetting();
});
onUsageModeChange(() => renderUsageModeSetting());
// Preview TV mode (docs/design/01 §8): session only, straight to live TV.
document.getElementById('tv-preview-btn')?.addEventListener('click', () => {
  setTvPreview(true);
  window.dispatchEvent(new CustomEvent('reruntv:watch-tv'));
});
renderUsageModeSetting();

// ---------- Screen & speakers ----------
// Host window only: a LAN viewer has no OS window to place and plays sound
// wherever its own browser does. Both lists are re-read whenever a select
// gets focus, since screens and speakers come and go (a TV switched off).
const screenTargetSelect = document.getElementById('screen-target-select');
const screenTargetHelp = document.getElementById('screen-target-help');
const audioOutputSelect = document.getElementById('audio-output-select');
const audioOutputHelp = document.getElementById('audio-output-help');
const SCREEN_HELP = 'RerunTV opens on this screen, and goes back to it when it reconnects, like after the TV wakes up.';
const AUDIO_HELP = 'Play through the TV’s speakers without changing the Windows default. Set on this computer only.';
let screenOptions = [];
let audioOptions = [];

/**
 * Builds the upper-case display name for a screen, with its resolution.
 * @param {object} screen A screen entry from `window.api.listScreens()` (`label`, `primary`, `width`, `height`).
 * @returns {string} The name shown in the screen pickers.
 */
function screenName(screen) {
  const name = screen.label || (screen.primary ? 'Main screen' : 'Screen');
  return `${name.toUpperCase()} — ${screen.width}×${screen.height}`;
}

/**
 * Replaces a select's options and selects a value.
 * @param {HTMLSelectElement} select The select to fill.
 * @param {Array<object>} options Options as `{ value, text }`.
 * @param {string} value The option value to select.
 */
function fillSelect(select, options, value) {
  select.replaceChildren(...options.map((option) => {
    const el = document.createElement('option');
    el.value = option.value;
    el.textContent = option.text;
    return el;
  }));
  select.value = value;
}

/**
 * Fills the "open on this screen" picker from the connected screens and the saved preference, and hides the row when there is no host window.
 * @returns {Promise<void>} Resolves once the row is rendered.
 */
async function renderScreenTarget() {
  const row = screenTargetSelect && screenTargetSelect.closest('.setting-row');
  if (!row) return;
  const info = window.api && window.api.listScreens ? await window.api.listScreens().catch(() => null) : null;
  row.hidden = !info;
  if (!info) return;
  const preferred = info.preferred;
  const current = info.screens.find((screen) => screen.current);
  screenOptions = [{ value: '', text: 'LAST ONE USED', ref: null }];
  info.screens.forEach((screen) => {
    screenOptions.push({ value: screen.id, text: `${screenName(screen)}${screen.current ? ' (HERE NOW)' : ''}`, ref: { id: screen.id, label: screen.label } });
  });
  const preferredConnected = preferred && info.screens.some((screen) => screen.id === preferred.id || (preferred.label && screen.label === preferred.label));
  if (preferred && !preferredConnected) {
    screenOptions.push({ value: preferred.id, text: `${(preferred.label || 'Saved screen').toUpperCase()} (NOT CONNECTED)`, ref: preferred });
  }
  const selected = !preferred ? ''
    : (info.screens.find((screen) => screen.id === preferred.id) || info.screens.find((screen) => preferred.label && screen.label === preferred.label) || preferred).id;
  fillSelect(screenTargetSelect, screenOptions, selected);
  if (info.pendingReturn) {
    screenTargetHelp.textContent = `Waiting for ${info.pendingReturn.label || 'the saved screen'} to reconnect. RerunTV moves there as soon as it does.`;
  } else if (!preferred && current) {
    screenTargetHelp.textContent = `${SCREEN_HELP} Now on ${current.label || 'this screen'}.`;
  } else {
    screenTargetHelp.textContent = SCREEN_HELP;
  }
}

/**
 * Fills the audio output picker from the available devices, keeping a saved but disconnected output listed. Hidden on a LAN viewer.
 * @returns {Promise<void>} Resolves once the row is rendered.
 */
async function renderAudioOutput() {
  const row = audioOutputSelect && audioOutputSelect.closest('.setting-row');
  if (!row) return;
  row.hidden = !!window.__isViewer;
  if (window.__isViewer) return;
  const outputs = await listAudioOutputs();
  const choice = getAudioOutputChoice();
  audioOptions = [{ value: '', text: 'SYSTEM DEFAULT', device: null }];
  outputs.forEach((device) => audioOptions.push({ value: device.deviceId, text: device.label.toUpperCase(), device }));
  let selected = '';
  if (choice) {
    const match = outputs.find((d) => d.deviceId === choice.deviceId) || outputs.find((d) => choice.label && d.label === choice.label);
    if (match) selected = match.deviceId;
    else {
      audioOptions.push({ value: choice.deviceId, text: `${(choice.label || 'Saved output').toUpperCase()} (NOT CONNECTED)`, device: choice });
      selected = choice.deviceId;
    }
  }
  fillSelect(audioOutputSelect, audioOptions, selected);
  audioOutputHelp.textContent = choice && !isAudioOutputPresent()
    ? 'That output isn’t connected, so sound plays through the system default until it’s back.'
    : AUDIO_HELP;
}

const tvModeScreenSelect = document.getElementById('tv-mode-screen-select');
const tvModeScreenHelp = document.getElementById('tv-mode-screen-help');
const TV_SCREEN_HELP = 'Use the remote-friendly TV layout while the window is on this screen, and the desktop layout everywhere else.';
let tvScreenOptions = [];

/**
 * Fills the "TV mode on this screen" picker and explains when the usage-mode preference overrides it.
 * @returns {Promise<void>} Resolves once the row is rendered.
 */
async function renderTvModeScreen() {
  const row = tvModeScreenSelect && tvModeScreenSelect.closest('.setting-row');
  if (!row) return;
  const info = window.api && window.api.listScreens ? await window.api.listScreens().catch(() => null) : null;
  row.hidden = !info;
  if (!info) return;
  const chosen = getTvModeScreen();
  tvScreenOptions = [{ value: '', text: 'OFF', ref: null }];
  info.screens.forEach((screen) => tvScreenOptions.push({ value: screen.id, text: screenName(screen), ref: { id: screen.id, label: screen.label } }));
  let selected = '';
  if (chosen) {
    const match = info.screens.find((screen) => screen.id === chosen.id) || info.screens.find((screen) => chosen.label && screen.label === chosen.label);
    if (match) selected = match.id;
    else {
      tvScreenOptions.push({ value: chosen.id, text: `${(chosen.label || 'Saved screen').toUpperCase()} (NOT CONNECTED)`, ref: chosen });
      selected = chosen.id;
    }
  }
  fillSelect(tvModeScreenSelect, tvScreenOptions, selected);
  const pref = getUsageModePreference();
  tvModeScreenHelp.textContent = chosen && pref !== 'auto'
    ? `Usage mode is set to ${pref.toUpperCase()} in System › This device, which wins over this. Set it to AUTO to use this.`
    : TV_SCREEN_HELP;
}

tvModeScreenSelect?.addEventListener('focus', () => renderTvModeScreen());
tvModeScreenSelect?.addEventListener('change', () => {
  const option = tvScreenOptions.find((o) => o.value === tvModeScreenSelect.value);
  setTvModeScreen(option ? option.ref : null);
  renderTvModeScreen();
  renderUsageModeSetting();
});

const screenOffActionSelect = document.getElementById('screen-off-action-select');
const screenEdgeSlider = document.getElementById('screen-edge-slider');
const screenEdgeValue = document.getElementById('screen-edge-value');
const screenEdgeHelp = document.getElementById('screen-edge-help');
const SCREEN_EDGE_HELP = 'If the TV cuts off the clock or banners, pull everything in until the white frame shows on all four sides. Saved for this screen only.';

/**
 * Shows the screen-off action and screen edge controls for the current screen. Hidden without a host window.
 */
function renderScreenPowerAndEdges() {
  const hostWindow = !!(window.api && window.api.listScreens);
  [screenOffActionSelect, screenEdgeSlider].forEach((el) => {
    const row = el && el.closest('.setting-row');
    if (row) row.hidden = !hostWindow;
  });
  if (!hostWindow) return;
  if (screenOffActionSelect) screenOffActionSelect.value = getScreenOffAction();
  if (screenEdgeSlider) {
    const screen = getCurrentScreen();
    const pct = getScreenEdge();
    screenEdgeSlider.value = String(pct);
    screenEdgeValue.textContent = `${pct}%`;
    screenEdgeHelp.textContent = screen && screen.label
      ? `${SCREEN_EDGE_HELP} Now adjusting ${screen.label}.`
      : SCREEN_EDGE_HELP;
  }
}

screenOffActionSelect?.addEventListener('change', () => setScreenOffAction(screenOffActionSelect.value));
screenEdgeSlider?.addEventListener('input', () => {
  setScreenEdge(Number(screenEdgeSlider.value));
  screenEdgeValue.textContent = `${Number(screenEdgeSlider.value)}%`;
  flashScreenEdgeGuide();
});
screenEdgeSlider?.addEventListener('focus', () => flashScreenEdgeGuide());
onCurrentScreenChange(() => renderScreenPowerAndEdges());

const audioLevelerSelect = document.getElementById('audio-leveler-select');
audioLevelerSelect?.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['audioLeveler'], value: audioLevelerSelect.value });
  applyLeveler();
  setTimeout(renderAudioLeveler, 500);
});

const LEVELER_HELP = 'Plays shows, movies and commercials at one steady loudness. SMOOTH also evens out loud scenes inside a show.';

/**
 * Shows the audio leveler choice and a help line with ffmpeg availability, the house level and measuring progress.
 * @returns {Promise<void>} Resolves once the help line is set.
 */
async function renderAudioLeveler() {
  if (!audioLevelerSelect) return;
  audioLevelerSelect.value = S.config.audioLeveler || 'off';
  const help = document.getElementById('audio-leveler-help');
  if (!help) return;
  const status = window.api && window.api.getLoudnessStatus ? await window.api.getLoudnessStatus().catch(() => null) : null;
  const on = S.config.audioLeveler && S.config.audioLeveler !== 'off';
  if (!status) {
    help.textContent = window.__isViewer ? 'Levels the sound on the box itself, not on this device.' : LEVELER_HELP;
  } else if (!status.available) {
    help.textContent = 'Needs ffmpeg to measure files. Install it from Plug-ins › FFmpeg Transcode.';
  } else if (on) {
    const house = levelerHouseLevel();
    const level = `Leveling to ${house.target} LUFS${house.auto ? ', picked from your shows' : ''}.`;
    help.textContent = `${LEVELER_HELP} ${level}${status.queued ? ` ${status.queued} files still to measure.` : ''}`;
  } else {
    help.textContent = LEVELER_HELP;
  }
}

/**
 * Renders every row of the Screen & speakers panel, and hides the panel when none of its rows apply.
 */
export function renderScreenSpeakersSettings() {
  renderScreenPowerAndEdges();
  renderAudioLeveler();
  Promise.all([renderScreenTarget(), renderTvModeScreen(), renderAudioOutput(), renderDeskSetupRows()]).then(() => {
    ['screen-speakers-panel', 'desk-setup-panel'].forEach((id) => {
      const panel = document.getElementById(id);
      if (panel) panel.hidden = [...panel.querySelectorAll('.setting-row')].every((row) => row.hidden);
    });
  });
}

// ---------- Setup on the desk monitor (docs/design/16) ----------
const deskScreenSelect = document.getElementById('desk-setup-screen');
const deskEnabledHelp = document.getElementById('desk-setup-enabled-help');
const DESK_HELP = 'Open setup in its own window on the computer’s screen while the TV keeps playing. Needs a second screen.';

/**
 * Fills the Desk monitor list from the connected screens, and says on the
 * switch's row when there is only one screen (the setting then does nothing).
 * Hidden on a LAN viewer or control client, which can't open windows here.
 * @returns {Promise<void>} Resolves once the rows are rendered.
 */
async function renderDeskSetupRows() {
  const rows = ['desk-setup-enabled', 'desk-setup-screen', 'desk-setup-open-from', 'desk-setup-at-launch', 'desk-setup-on-close']
    .map((id) => document.querySelector(`[data-setting="${id}"]`)).filter(Boolean);
  const host = !!(window.api && window.api.deskSetupStatus) && !window.__isViewer;
  rows.forEach((row) => { if (!host) row.hidden = true; });
  if (!host || !deskScreenSelect) return;
  const [info, status] = await Promise.all([
    window.api.listScreens ? window.api.listScreens().catch(() => null) : null,
    window.api.deskSetupStatus().catch(() => null),
  ]);
  const saved = String((S.config.deskSetup && S.config.deskSetup.screen) || 'auto');
  const options = [{ value: 'auto', text: 'AUTOMATIC' }];
  ((info && info.screens) || []).forEach((screen) => options.push({ value: String(screen.id), text: screenName(screen) }));
  if (saved !== 'auto' && !options.some((o) => o.value === saved)) options.push({ value: saved, text: 'SAVED SCREEN (NOT CONNECTED)' });
  fillSelect(deskScreenSelect, options, saved);
  if (deskEnabledHelp) {
    deskEnabledHelp.textContent = status && status.screens < 2
      ? 'Only one screen is connected, so setup opens on it as usual. Connect the TV as a second screen to use this.'
      : DESK_HELP;
  }
}

deskScreenSelect?.addEventListener('focus', () => renderDeskSetupRows());
deskScreenSelect?.addEventListener('change', () => {
  dispatch({ type: 'settings.set', path: ['deskSetup', 'screen'], value: deskScreenSelect.value || 'auto' });
});

screenTargetSelect?.addEventListener('focus', () => renderScreenTarget());
screenTargetSelect?.addEventListener('change', async () => {
  const option = screenOptions.find((o) => o.value === screenTargetSelect.value);
  if (window.api && window.api.setPreferredScreen) await window.api.setPreferredScreen(option ? option.ref : null);
  renderScreenTarget();
});
audioOutputSelect?.addEventListener('focus', () => renderAudioOutput());
audioOutputSelect?.addEventListener('change', async () => {
  const option = audioOptions.find((o) => o.value === audioOutputSelect.value);
  await setAudioOutput(option ? option.device : null);
  renderAudioOutput();
});
