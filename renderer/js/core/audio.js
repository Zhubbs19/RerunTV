// Sound effects: the shared Web Audio context and gain bus, synthesized tones
// and noise bursts, custom-sound overrides per slot, theme-supplied channel and
// power sounds, hold music, EAS and news stingers, and speech readouts.

import { player } from './dom.js';
import { getThemePack } from '../plugin/host.js';
import { S } from './state.js';
import { channelIdentity, effectiveThemeId } from '../display/identity.js';
import { applyAudioOutputToContext } from '../display/audio-output.js';

// Every sound slot a box or channel can override: `[slot id, setup label]`.
export const CUSTOM_SOUND_SLOTS = [
  ['button', 'BUTTON / CONTROL'], ['channelClick', 'CHANNEL BUTTON CLICK'], ['channelTune', 'CHANNEL TUNING'],
  ['guideOpen', 'GUIDE OPEN'], ['guideClose', 'GUIDE CLOSE'], ['volumeUp', 'VOLUME UP'], ['volumeDown', 'VOLUME DOWN'],
  ['powerOn', 'POWER ON'], ['powerOff', 'POWER OFF'], ['card', 'POP-UP / VIEWER CARD'],
  ['notification', 'NOTIFICATION'], ['unlock', 'UNLOCK / SUCCESS'], ['purchase', 'PURCHASE CONFIRMATION'],
  ['daypart', 'DAYPART TRANSITION CHIME'], ['stationId', 'STATION ID JINGLE'],
];

// The last custom `Audio` played per slot, so a repeat restarts it instead of overlapping.
const customAudioBySlot = new Map();
/**
 * Looks up a sound slot's override, the channel's own first and then the box-wide one.
 * @param {string} slot A `CUSTOM_SOUND_SLOTS` id.
 * @param {number} [channelNumber=S.currentNumber] The channel whose identity sounds to check.
 * @returns {string|boolean|undefined} A file path, `false` for silent, or undefined for the built-in sound.
 */
function configuredSound(slot, channelNumber = S.currentNumber) {
  const ch = (S.config.channels || []).find((channel) => channel.number === channelNumber);
  const channelValue = ch && ch.broadcastIdentity && ch.broadcastIdentity.sounds
    ? ch.broadcastIdentity.sounds[slot] : undefined;
  if (channelValue !== undefined) return channelValue;
  return S.config.customSounds ? S.config.customSounds[slot] : undefined;
}

/**
 * Returns true when a custom/silent override handled the event, allowing
 * callers to skip their synthesized/theme fallback. `false` is an explicit
 * silent choice; null/undefined means keep the normal built-in sound.
 * @param {string} slot A `CUSTOM_SOUND_SLOTS` id.
 * @param {number} [channelNumber=S.currentNumber] The channel whose identity sounds to check.
 * @returns {boolean} True when the override handled the sound.
 */
export function playConfiguredSound(slot, channelNumber = S.currentNumber) {
  const configured = configuredSound(slot, channelNumber);
  if (configured === false) return true;
  if (typeof configured !== 'string' || !configured) return false;
  Promise.resolve(window.api.toFileUrl(configured)).then((url) => {
    const previous = customAudioBySlot.get(slot);
    if (previous) { previous.pause(); previous.currentTime = 0; }
    const audio = new Audio(url);
    audio.volume = boxSoundVolume();
    customAudioBySlot.set(slot, audio);
    audio.play().catch(() => {});
  }).catch(() => {});
  return true;
}

/**
 * The volume the box's own sounds play at: the master volume, scaled by the
 * leveler's share (S.levelerUiGain, playback/leveler.js) so tuning static,
 * chimes and speech sit with the leveled programs instead of above them.
 * @returns {number} 0-1, 0 while muted.
 */
function boxSoundVolume() {
  if (player.muted) return 0;
  const master = typeof S.config.volume === 'number' ? S.config.volume : 1;
  return master * (typeof S.levelerUiGain === 'number' ? S.levelerUiGain : 1);
}

/**
 * Returns the shared audio context, creating it and the `S.sfxGain` bus on first use.
 * Also re-syncs S.sfxGain's level with the current mute/volume state on
 * every call, as a side effect — every one-shot SFX calls this right before
 * playing, so that's how a one-shot always reads the right level without a
 * separate mute/volume-change listener of its own. refreshSfxGainLevel()
 * below exists only because a *persistent* node (the tape-hiss loop) can't
 * rely on "the next unrelated SFX happens to trigger a refresh" and needs it
 * proactively instead.
 * @returns {AudioContext} The shared audio context.
 */
export function getAudioCtx() {
  if (!S.audioCtx) {
    S.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    S.sfxGain = S.audioCtx.createGain();
    S.sfxGain.connect(S.audioCtx.destination);
    applyAudioOutputToContext(S.audioCtx);
  }
  if (S.audioCtx.state === 'suspended') S.audioCtx.resume();
  S.sfxGain.gain.value = boxSoundVolume();
  return S.audioCtx;
}

/**
 * Plays a single enveloped oscillator tone through the effects bus.
 * @param {object} opts Tone options.
 * @param {number} opts.freq Start frequency in Hz.
 * @param {number} opts.duration Length in milliseconds.
 * @param {string} [opts.type='sine'] Oscillator wave type.
 * @param {number} [opts.endFreq] Frequency to sweep to by the end.
 * @param {number} [opts.gain=0.2] Peak gain.
 * @param {number} [opts.delay=0] Seconds from now to start it, so a jingle's notes keep exact time.
 */
export function playTone(opts) {
  const ctx = getAudioCtx();
  const now = ctx.currentTime + Math.max(0, opts.delay || 0);
  const durationSec = opts.duration / 1000;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type || 'sine';
  osc.frequency.setValueAtTime(opts.freq, now);
  if (opts.endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.endFreq), now + durationSec);
  gain.gain.setValueAtTime(opts.gain != null ? opts.gain : 0.2, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
  osc.connect(gain).connect(S.sfxGain);
  osc.start(now);
  osc.stop(now + durationSec);
}

/**
 * Plays a short white-noise burst through the effects bus, with a soft onset.
 * @param {object} opts Burst options.
 * @param {number} opts.duration Length in milliseconds.
 * @param {number} [opts.filterFreq] Band-pass centre frequency in Hz; unfiltered when missing.
 * @param {number} [opts.gain=0.2] Peak gain.
 */
export function playNoiseBurst(opts) {
  const ctx = getAudioCtx();
  const now = ctx.currentTime;
  const durationSec = opts.duration / 1000;
  const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

  const src = ctx.createBufferSource();
  src.buffer = buffer;

  let node = src;
  if (opts.filterFreq) {
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = opts.filterFreq;
    node.connect(filter);
    node = filter;
  }

  const peakGain = opts.gain != null ? opts.gain : 0.2;
  const gain = ctx.createGain();
  // A brief fade-in instead of stepping straight to full volume — an
  // instant onset on raw noise reads as a harsh click/pop.
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + Math.min(0.01, durationSec / 4));
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
  node.connect(gain).connect(S.sfxGain);
  src.start(now);
}

/**
 * Theme-aware channel-change/power SFX — supplied by the active theme
 * pack's `channelChangeSfx`/`powerSfx` fields (registerThemePack,
 * plugins.js). A color-only pack simply omits them, in which case
 * sfxChannelChange()/sfxPowerOff() below fall through to the plain generic
 * sound every theme originally had.
 * @returns {boolean} True when the theme pack played its own sound.
 */
function themeChannelChangeSfx() {
  const pack = getThemePack(effectiveThemeId(S.config, S.currentNumber));
  if (pack && pack.channelChangeSfx) { pack.channelChangeSfx(window.RCBPlugins.ctx); return true; }
  return false;
}
/**
 * Plays the channel-change sound: a custom override, then the channel identity's choice, then the theme's, then the generic burst.
 */
export function sfxChannelChange() {
  if (playConfiguredSound('channelTune')) return;
  const identity = channelIdentity(S.config, S.currentNumber);
  if (identity && identity.tuneSfx === 'silent') return;
  if (identity && identity.tuneSfx === 'soft') { playTone({ freq: 620, duration: 70, type: 'sine', gain: 0.07 }); return; }
  if (identity && identity.tuneSfx === 'analog') { playNoiseBurst({ duration: 180, gain: 0.1, filterFreq: 1100 }); return; }
  if (identity && identity.tuneSfx === 'digital') { playTone({ freq: 520, endFreq: 980, duration: 90, type: 'square', gain: 0.06 }); return; }
  if (themeChannelChangeSfx()) return;
  playNoiseBurst({ duration: 130, gain: 0.07, filterFreq: 1400 });
}
/**
 * Plays the volume step sound.
 * @param {boolean} up True for volume up.
 */
export function sfxVolumeTick(up) {
  if (playConfiguredSound(up ? 'volumeUp' : 'volumeDown')) return;
  playTone({ freq: up ? 900 : 500, duration: 45, type: 'sine', gain: 0.12 });
}
/**
 * Plays the guide open or close sound.
 * @param {boolean} opening True when the guide is opening.
 */
export function sfxGuideToggle(opening) {
  if (playConfiguredSound(opening ? 'guideOpen' : 'guideClose')) return;
  playTone({ freq: opening ? 650 : 480, duration: 55, type: 'sine', gain: 0.1 });
}

// Buttons with a sound of their own: no extra beep on top.
const OWN_SOUND_KEYS = new Set(['chUp', 'chDown', 'volUp', 'volDown', 'mute', 'power']);
// When the last remote beep played (UI gesture timing), so one press reaching
// two input paths (a controller's press and the remote router) beeps once.
let lastBeepAt = -Infinity;
/**
 * The remote button sound (`display.remoteBeep`): a short square-wave beep or a
 * relay click per press, as some cable boxes made. A held button stays quiet
 * after its first press, and a custom BUTTON sound plays in its place.
 * @param {string} remoteKey The RemoteKey pressed.
 * @param {boolean} [repeat=false] True for a held button's repeat.
 */
export function sfxRemoteBeep(remoteKey, repeat = false) {
  const kind = S.config && S.config.display && S.config.display.remoteBeep;
  if (!kind || kind === 'off' || repeat || OWN_SOUND_KEYS.has(remoteKey)) return;
  const now = performance.now();
  if (now - lastBeepAt < 40) return;
  lastBeepAt = now;
  if (playConfiguredSound('button')) return;
  if (kind === 'click') playNoiseBurst({ duration: 14, gain: 0.14, filterFreq: 2600 });
  else playTone({ freq: 1180, duration: 30, type: 'square', gain: 0.045 });
}

/**
 * Dayparting transition chime — a short two-note sting when the schedule
 * crosses into a genuinely different block (see scheduleBlockBoundaryRetune,
 * playback.js, for the "genuinely different" check). Same
 * playConfiguredSound-first-then-synthesized-fallback shape as every other
 * SFX here.
 */
export function playDaypartChime() {
  if (playConfiguredSound('daypart')) return;
  playTone({ freq: 520, duration: 90, type: 'sine', gain: 0.14 });
  setTimeout(() => playTone({ freq: 780, duration: 140, type: 'sine', gain: 0.14 }), 90);
}

/**
 * Plays the theme pack's own power sound, if it has one.
 * @param {boolean} isOn True for power on.
 * @returns {boolean} True when the theme pack played its own sound.
 */
function themePowerSfx(isOn) {
  const pack = getThemePack(effectiveThemeId(S.config, S.currentNumber));
  if (pack && pack.powerSfx) { pack.powerSfx(isOn, window.RCBPlugins.ctx); return true; }
  return false;
}
/**
 * Plays the power-off sound: a custom override, then the theme's, then the generic one.
 */
export function sfxPowerOff() {
  if (playConfiguredSound('powerOff')) return;
  if (themePowerSfx(false)) return;
  playNoiseBurst({ duration: 25, gain: 0.25 });
  playTone({ freq: 880, endFreq: 80, duration: 320, type: 'sine', gain: 0.12 });
}
/**
 * Plays the power-on sound: a custom override, then the theme's, then the generic one.
 */
export function sfxPowerOn() {
  if (playConfiguredSound('powerOn')) return;
  if (themePowerSfx(true)) return;
  playNoiseBurst({ duration: 25, gain: 0.25 });
  playTone({ freq: 120, endFreq: 880, duration: 380, type: 'sine', gain: 0.12 });
}
/**
 * Looping "please stand by" hold music — a persistent node like the
 * analog-90s tape hiss (see getAudioCtx's comment above), started when
 * showNoSignal's 'offair' technical-difficulties variant fires
 * (playback.js) and stopped the moment it clears. Two soft sustained tones
 * (a minor third apart) with a slow shared tremolo, deliberately calmer
 * than playEasTone's harsh sustained alert pair — this is dead-air filler
 * music, not an emergency signal.
 */
export function startHoldMusicLoop() {
  if (S.holdMusicNodes) return; // already looping
  const ctx = getAudioCtx();
  const now = ctx.currentTime;
  const tremolo = ctx.createOscillator();
  tremolo.type = 'sine';
  tremolo.frequency.value = 0.15;
  const tremoloGain = ctx.createGain();
  tremoloGain.gain.value = 0.03;
  const masterGain = ctx.createGain();
  masterGain.gain.value = 0.05;
  tremolo.connect(tremoloGain).connect(masterGain.gain);
  masterGain.connect(S.sfxGain);
  tremolo.start(now);
  const oscillators = [220, 277.18].map((freq) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    osc.connect(masterGain);
    osc.start(now);
    return osc;
  });
  S.holdMusicNodes = { tremolo, masterGain, oscillators };
}

/**
 * Fades out and stops the hold music loop, if it is running.
 */
export function stopHoldMusicLoop() {
  if (!S.holdMusicNodes) return;
  const { tremolo, masterGain, oscillators } = S.holdMusicNodes;
  const ctx = getAudioCtx();
  const now = ctx.currentTime;
  masterGain.gain.setTargetAtTime(0, now, 0.05);
  setTimeout(() => {
    tremolo.stop();
    oscillators.forEach((osc) => osc.stop());
  }, 150);
  S.holdMusicNodes = null;
}

/**
 * The sign-off test tone (docs/design/19 §9): a steady sine at the channel's pitch and level, under the
 * box's volume, until stopSignOffTone. The gain is capped at −12 dBFS so a loud setting can't hurt anyone.
 * @param {object} opts The tone.
 * @param {number} opts.pitch Hz (100–4000).
 * @param {number} opts.gain Linear gain (−24 dBFS is 0.063).
 */
export function startSignOffTone({ pitch, gain }) {
  stopSignOffTone();
  const ctx = getAudioCtx();
  const out = ctx.createGain();
  const volume = Math.max(0, Math.min(1, boxSoundVolume()));
  const level = S.config.muted ? 0 : Math.min(0.251, Math.max(0, Number(gain) || 0.063)) * volume;
  out.gain.setValueAtTime(0.0001, ctx.currentTime);
  out.gain.linearRampToValueAtTime(level, ctx.currentTime + 0.05);
  out.connect(S.sfxGain);
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = Math.min(4000, Math.max(100, Number(pitch) || 1000));
  osc.connect(out);
  osc.start();
  S.signOffTone = { osc, out };
}

/**
 * Stops the sign-off test tone, if it is playing.
 */
export function stopSignOffTone() {
  if (!S.signOffTone) return;
  const { osc, out } = S.signOffTone;
  S.signOffTone = null;
  try {
    out.gain.setTargetAtTime(0, getAudioCtx().currentTime, 0.02);
    setTimeout(() => { try { osc.stop(); } catch (e) { /* already stopped */ } }, 120);
  } catch (e) { /* the context went away */ }
}

/**
 * Plays the EAS attention signal: the two-tone 853 and 960 Hz pair.
 * Keeps the oscillators in `S.easOscillators` so the alert can stop them early.
 * @param {number} durationMs Length in milliseconds.
 */
export function playEasTone(durationMs) {
  const ctx = getAudioCtx();
  const now = ctx.currentTime;
  const durationSec = durationMs / 1000;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(0.15, now + 0.05);
  gain.gain.setValueAtTime(0.15, now + durationSec - 0.1);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
  gain.connect(S.sfxGain);

  S.easOscillators = [853, 960].map((freq) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + durationSec);
    return osc;
  });
}

/**
 * Plays a news-break stinger: a sci-fi sweep for 'alien-report', otherwise a brass fanfare with teletype clicks.
 * @param {string} style The stinger style.
 */
export function playNewsStinger(style) {
  const ctx = getAudioCtx();
  const now = ctx.currentTime;

  if (style === 'alien-report') {
    // Sci-Fi frequency sweep with alien chirps
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(300, now);
    osc.frequency.exponentialRampToValueAtTime(1600, now + 0.3);
    osc.frequency.exponentialRampToValueAtTime(400, now + 0.6);
    osc.frequency.exponentialRampToValueAtTime(1200, now + 0.9);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.15, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.0);
    osc.connect(gain).connect(S.sfxGain);
    osc.start(now);
    osc.stop(now + 1.0);
    return;
  }

  // Classic retro news fanfare: 4-note brassy triad + teletype clacks
  const notes = [
    { freq: 196.00, time: 0, duration: 0.14 },    // G3
    { freq: 261.63, time: 0.15, duration: 0.14 }, // C4
    { freq: 329.63, time: 0.30, duration: 0.14 }, // E4
    { freq: 392.00, time: 0.45, duration: 0.60 }, // G4
  ];

  notes.forEach((n) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(n.freq, now + n.time);

    // Add a slight octave overlay for brassy newsroom sound
    const osc2 = ctx.createOscillator();
    osc2.type = 'sawtooth';
    osc2.frequency.setValueAtTime(n.freq * 2, now + n.time);

    const gain2 = ctx.createGain();

    gain.gain.setValueAtTime(0.0001, now + n.time);
    gain.gain.linearRampToValueAtTime(0.18, now + n.time + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + n.time + n.duration);

    gain2.gain.setValueAtTime(0.0001, now + n.time);
    gain2.gain.linearRampToValueAtTime(0.06, now + n.time + 0.02);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + n.time + n.duration);

    osc.connect(gain).connect(S.sfxGain);
    osc2.connect(gain2).connect(S.sfxGain);
    osc.start(now + n.time);
    osc.stop(now + n.time + n.duration);
    osc2.start(now + n.time);
    osc2.stop(now + n.time + n.duration);
  });

  // Teletype newsroom ticker clicks
  for (let i = 0; i < 8; i++) {
    setTimeout(() => {
      playNoiseBurst({ duration: 20, gain: 0.08, filterFreq: 2200 });
    }, 650 + i * 85);
  }
}

/**
 * Web Speech API runs through the OS's own TTS pipeline, not Web Audio, so
 * it can't be routed through sfxGain — volume/mute are only applied as a
 * snapshot at speak() time, not live. Acceptable for an ~15s alert readout.
 * @param {string} text The text to read.
 * @param {Function} onDone Called when speech ends, fails, or is unavailable.
 * @returns {?SpeechSynthesisUtterance} The utterance, or null without speech support.
 */
export function speakEasMessage(text, onDone) {
  if (!window.speechSynthesis) { onDone(); return null; }
  window.speechSynthesis.cancel(); // clear anything stuck in the queue
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 0.95;
  utter.pitch = 0.85;
  utter.volume = player.muted ? 0 : (typeof S.config.volume === 'number' ? S.config.volume : 1);
  utter.onend = onDone;
  utter.onerror = onDone;
  window.speechSynthesis.speak(utter);
  return utter;
}

/**
 * Stops any EAS speech in progress.
 */
export function cancelEasSpeech() {
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}

/**
 * Reads a news message aloud at the current volume.
 * @param {string} text The text to read.
 * @param {?Function} onDone Called when speech ends, fails, or is unavailable.
 * @returns {?SpeechSynthesisUtterance} The utterance, or null without speech support.
 */
export function speakNewsMessage(text, onDone) {
  if (!window.speechSynthesis) { if (onDone) onDone(); return null; }
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 1.05;
  utter.pitch = 0.95;
  utter.volume = boxSoundVolume();
  utter.onend = onDone || (() => {});
  utter.onerror = onDone || (() => {});
  window.speechSynthesis.speak(utter);
  return utter;
}

/**
 * Stops any news speech in progress.
 */
export function cancelNewsSpeech() {
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}

/**
 * Plays the purchase confirmation sound, or its custom override.
 */
export function playPurchaseConfirmSound() {
  if (playConfiguredSound('purchase')) return;
  // Cash register cha-ching + success chime
  playNoiseBurst({ duration: 40, gain: 0.15, filterFreq: 3000 });
  setTimeout(() => playTone({ freq: 1200, duration: 80, type: 'triangle', gain: 0.15 }), 50);
  setTimeout(() => playTone({ freq: 1600, duration: 300, type: 'sine', gain: 0.18 }), 120);
}

/**
 * Plays the PIN unlock sound, or its custom override.
 */
export function playPinUnlockSound() {
  if (playConfiguredSound('unlock')) return;
  playTone({ freq: 880, duration: 100, type: 'sine', gain: 0.15 });
  setTimeout(() => playTone({ freq: 1760, duration: 250, type: 'sine', gain: 0.18 }), 100);
}


/**
 * Plays the mechanical channel-button click, unless vintage audio has clicks switched off.
 */
export function playChannelClickSound() {
  if (playConfiguredSound('channelClick')) return;
  if (S.config && S.config.vintageAudio && S.config.vintageAudio.clicks === false) return;
  playNoiseBurst({ duration: 35, gain: 0.25, filterFreq: 1200 });
  playTone({ freq: 880, endFreq: 440, duration: 40, type: 'square', gain: 0.15 });
}

if (document.addEventListener) {
  document.addEventListener('click', (event) => {
    if (event.target.closest('button, [role="button"]')) playConfiguredSound('button');
  });
}

/**
 * Re-syncs S.sfxGain's live level with the current mute/volume state.
 * getAudioCtx() already does this as a side effect on every call (needed so
 * one-shot SFX read the right level at the instant they fire), but a
 * persistent node like the analog-90s tape hiss below needs it refreshed
 * proactively the moment mute/volume changes, not just whenever the next
 * unrelated SFX happens to trigger a refresh.
 */
export function refreshSfxGainLevel() {
  if (S.audioCtx) getAudioCtx();
}


