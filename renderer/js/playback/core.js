// Tune/source resolution — the entry points that decide WHAT plays on a
// channel right now and get the player actually showing it: resolving the
// live schedule position for a channel (computeLiveContentPosition),
// starting real content playback and its unplayable-file recovery ladder
// (playChannelLive), the full tune sequence a channel change runs through
// (tuneToChannel), channel-surfing/favorites/last-channel entry points
// (changeChannel/changeFavoriteChannel/jumpToLastChannel), and the two
// re-tune timers that fire tuneToChannel/playChannelLive again when a
// channel's own broadcast-hours or block-boundary schedule crosses a line
// while it's already tuned in (scheduleBroadcastHoursRetune/
// scheduleBlockBoundaryRetune). Split out of the former monolithic
// playback.js alongside playback-breaks.js (the ad-break state machine) and
// playback-broadcast-fx.js (static/no-signal rendering, credits speedup, and
// every on-screen bug overlay) — see those files' own header comments.
import {
  playChannelClickSound, playDaypartChime, stopSignOffTone,
} from '../core/audio.js';
import {
  getChannel, sortedChannels,
} from '../core/channels.js';
import { hideDynamicOverlay, triggerDynamicOverlays } from './dynamic-overlays.js';
import { hideTrackCard, scheduleTrackCard } from './track-card.js';
import {
  capabilityBadgeEl, contentAdvisoryCardEl, crtToggleFlash, dynamicBumperTextEl, episodeStatusBugEl, formatDisclaimerCardEl,
  fitSlotCardEl, guideOverlay, localAvailCardEl, movieRatingCardEl, player, ratingBugEl, testPatternCanvasEl, triviaCardEl,
} from '../core/dom.js';
import { applyDisplayMode, cacheVideoSize, resolveContentDisplayMode, resolveEffectiveDisplayMode } from '../display/mode.js';
import { showGuideOverlay } from '../guide/guide.js';
import { tuneTimingEnabled } from '../core/perf.js';
import { applyBlockTheme, applyChannelIdentity, applyTuneVolume, applyTvBezel, applyVhsQuality, applyVolume, pushRemoteState } from './power.js';
import { noteRecentChannel } from './recent-channels.js';
import { cancelAllInterrupts, runCoreHooks, scheduleAllInterrupts, tuneGateEntries } from '../plugin/host.js';
import {
  computeSourcePosition, episodeStatusAt, isWithinBroadcastHours, nextBroadcastHoursBoundary, nextSourceBoundary,
  resolveActiveSource,
} from '../core/schedule.js';
import { settingFor } from '../core/settings-registry.js';
import { S, viewNow, commitInPlace, onSchedulingConfigChange, canPlay, breakHasPlayer } from '../core/state.js';
import { isFavorite, isHiddenForProfile, syncSharedTune } from '../personal/state.js';
import { exitTimeMachine, stopShuttle, updateTimeShiftBadge, updateVcrOsd } from './timemachine.js';
import { getDisplayTitle, isEnabledByDefault, settingNumber } from '../core/util.js';
import { getVirtualBadge, hideVirtualChannels, isVirtualChannel, showVirtualChannel, virtualChannelNumbers } from './virtual.js';
import { waitForMediaSourceReady as waitForProviderMediaSource } from './recovery.js';
import { historyEnabled, recordViewing } from './history.js';
import { decideDriftAction } from './drift-model.js';
import {
  cancelUpNextBar, checkBreakState, fadeInPlayer, resetActiveBreakState, scheduleContentAdvisoryCues,
  scheduleNextBreak, scheduleUpNextBar,
} from './breaks.js';
import {
  applyLogoBugPlacement, channelNoSignalCopy, finishCreditsSpeedupIfActive, flashCapabilityBadge,
  flashContentAdvisory, flashEpisodeStatusBug,
  flashFormatDisclaimer, flashRatingBug, genericNoSignalCopy, hideNoSignal, markStaticReady, resetCreditsSpeedup,
  scheduleCreditsSpeedup, scheduleFitCredits, showBlockedCard, showMovieRatingCard, showNoSignal, showSignOffCard, showStaticBurst,
  refreshCarriedLogo, updateLogoBug, updateMediaSession,
} from './broadcast-fx.js';
import { fitConfigFor, fitDisclaimerFor, playbackRateOf, seekOffsetOf } from '../core/fit.js';
import { resolveBreakAt } from '../core/interstitials.js';
import { isSlideshowFile, slideshowFrameAt, slideshowMusicAt, slideshowMusicGain } from '../core/slideshow.js';
import { clearSlideshow, preloadPhoto, showSlideshowPhoto, slideshowPhotoShowing } from './slideshow.js';
import { hideStationId } from './station-ident.js';

// SYSTEM › POWER & PLAYBACK › "When a file won't play": 'fix' (re-encode once,
// the original kept in _originals_backup), 'standby' (a technical-difficulties
// card until the next program) or 'error'. A channel's ADVANCED page can set
// its own (ch.onUnplayable).
const UNPLAYABLE_POLICIES = ['fix', 'standby', 'error'];
/**
 * What happens when a file won't play on a channel: its own choice (ch.onUnplayable), else the
 * box's (playback.onUnplayable), else 'fix'.
 * @param {?object} ch The channel config.
 * @returns {string} 'fix', 'standby' or 'error'.
 */
export function unplayablePolicyFor(ch) {
  if (ch && UNPLAYABLE_POLICIES.includes(ch.onUnplayable)) return ch.onUnplayable;
  const box = S.config.playback && S.config.playback.onUnplayable;
  return UNPLAYABLE_POLICIES.includes(box) ? box : 'fix';
}

/**
 * How many times a file that won't play is retried before the policy applies
 * (playback.retries, 0-3, default 1).
 * @returns {number} The retry count.
 */
function unplayableRetries() {
  const n = Number(S.config.playback && S.config.playback.retries);
  return Number.isFinite(n) && n >= 0 ? Math.min(3, Math.round(n)) : 1;
}

/**
 * Jumps over what a fitted plan cut (core/fit.js `plan.cuts`: a recap, part of the title sequence,
 * trailing cards): a timer at the next place two program segments don't follow on in the file, which
 * seeks to where the schedule says the program is and arms the next one. Nothing for a plan without cuts.
 * @param {object} ch The channel airing.
 * @param {object} pos The live position of the fitted file.
 */
function scheduleFitCuts(ch, pos) {
  clearTimeout(S.fitCutTimer);
  const plan = pos && pos.file && pos.file.fit;
  if (!plan || !plan.cuts || !plan.cuts.length) return;
  const segs = plan.segments;
  const jump = segs.find((seg, i) => i > 0 && seg.kind !== 'break' && segs[i - 1].kind !== 'break' && seg.airStart > pos.offset + 0.05
    && Math.abs(segs[i - 1].contentStart + (segs[i - 1].airEnd - segs[i - 1].airStart) * segs[i - 1].rate - seg.contentStart) > 0.5);
  if (!jump) return;
  const path = pos.file.path;
  S.fitCutTimer = setTimeout(() => {
    if (S.currentNumber !== ch.number || !S.isPoweredOn || breakHasPlayer() || S.scrubPending || S.shuttleDir) return;
    const fresh = computeLiveContentPosition(ch);
    if (!fresh || !fresh.file || fresh.file.path !== path) return;
    player.currentTime = seekOffsetOf(fresh);
    player.playbackRate = playbackRateOf(fresh);
    scheduleFitCuts(ch, fresh);
  }, Math.max(0, (jump.airStart - pos.offset) * 1000 + 20));
}

/**
 * Resolves where live content on a channel should be right now, resetting the break lag on a source change.
 *
 * Same shape as computeLivePosition, but content playback lags real time by
 * however many ms it's been paused through breaks on this source so far
 * (S.contentLostMs) — this is what makes a show resume where it left off
 * after a commercial instead of skipping ahead by the break's length. Only
 * used for the actual live tune-in position; break *timing* itself
 * (resolveBreakAt/nextBreakBoundary) deliberately keeps using real wall
 * time, so ad cadence doesn't drift.
 * @param {object} ch The channel config.
 * @returns {?object} The schedule position (`computeSourcePosition` result) at `viewNow()`.
 */
function computeLiveContentPosition(ch) {
  const source = resolveActiveSource(ch, viewNow());
  const key = `${ch.number}:${source.key}`;
  if (S.contentLostKey !== key) { S.contentLostKey = key; S.contentLostMs = 0; }
  return computeSourcePosition(source, viewNow());
}

// ---------- Schedule-drift watchdog ----------
// Content is seeked to its computed live offset when a file starts, and the
// break/boundary timers re-derive a fresh position at every content edge.
// Nothing re-checked in between, so anything that stopped the video's clock
// without stopping the wall clock — the machine suspending, a long decode
// stall, a slow Range request from a mediaSource provider — left the picture
// running behind its own schedule until the next boundary, while the guide,
// the up-next banner, and the LAN viewer all went on describing the moment
// that should have been on screen. That's the one thing this app is not
// allowed to get wrong, so it gets a cheap periodic re-check.
//
// The correction is deliberately narrow. It only acts while this channel's
// own real content is what's loaded and playing, it seeks rather than
// re-tuning (no static burst, no re-resolve, no reset of anything else),
// and it stands down for every state where a mismatch is intentional rather
// than accidental: a break (the player is holding a bumper, not content),
// credits speedup (playbackRate is elevated on purpose), and the time
// machine's shuttle (the position is being scrubbed by hand). viewNow() is
// the clock throughout, so a time-shifted session is corrected against its
// own shifted schedule rather than dragged back to real time.
const DRIFT_CHECK_MS = 20000;
const DRIFT_TOLERANCE_S = 3;
// A file that keeps stalling underneath us gets one nudge per cooldown
// rather than a seek every tick — on a slow remote source, seeking into a
// stall makes it worse, not better.
const DRIFT_SEEK_COOLDOWN_MS = 30000;
// Never correct into the last few seconds of a file: the schedule is about
// to cross a boundary anyway, and handleContentEnded/checkBreakState resolve
// that transition properly on their own. Seeking on top of them would race
// that handoff for no benefit.
const DRIFT_TAIL_GUARD_S = 5;

// ---------- Load-latency catch-up (playChannelLive's catchUpToSchedule) ----------
// The watchdog above is the slow, periodic safety net for a picture that
// falls behind mid-file. These cover the much smaller, entirely predictable
// gap every single file load opens up between "seek to where the schedule
// says" and "a frame from there is actually on screen" — see the long
// comment at catchUpToSchedule for what that cost measured out to.
//
// Below CATCH_UP_MIN_S, correcting costs more than it fixes: a second seek
// for a gap of a few frames is not worth the extra latency it introduces.
const CATCH_UP_MIN_S = 0.2;
// How far past the target the corrective seek aims, to cover its own cost.
// Seeded at a plausible sub-second-hop figure and then learned from what
// each correction actually takes, so it converges on whatever this machine
// and this media really do rather than on a number picked here. Capped so a
// single pathological seek can't teach it to jump wildly ahead.
const CORRECTION_LEAD_MAX_MS = 600;
// How much of each correction's leftover gap gets folded back into the
// estimate. Under 1 so a single unusually slow seek nudges rather than
// redefines it.
const CORRECTION_LEAD_DAMPING = 0.6;
// The learned lead (ms) the next corrective seek aims past its target.
let correctionLeadMs = 120;
// A corrective seek that never produces a frame must not hold the reveal.
const CATCH_UP_FRAME_TIMEOUT_MS = 2000;

// Consecutive ticks the player has claimed to be playing without any data (see decideDriftAction).
let driftStallTicks = 0;

/**
 * One drift-watchdog tick: compares the player with the schedule at `viewNow()` and resumes,
 * nudges or re-seeks it as `decideDriftAction` says. Does nothing during breaks, shuttles,
 * scrubs, alerts or within the seek cooldown.
 */
export function checkScheduleDrift() {
  if (!canPlay()) { driftStallTicks = 0; return; }
  if (breakHasPlayer() || S.creditsSpeedupActive) { driftStallTicks = 0; return; }
  // A shuttle, a parked scrub (the viewed clock is frozen) and an emergency alert all pause or
  // move the picture on purpose.
  if (S.shuttleDir !== 0 || S.scrubPending || S.frozenViewMs != null || S.easActive) { driftStallTicks = 0; return; }
  if (!S.liveContentPath || S.liveContentChannel !== S.currentNumber) { driftStallTicks = 0; return; }
  if (!player.currentSrc && !player.getAttribute('src')) return;
  // Real time, not viewNow(): this is a rate limit on how often we're willing
  // to disturb the player, which is a wall-clock concern and has nothing to
  // do with what the schedule thinks the time is.
  if (Date.now() - S.lastDriftSeekMs < DRIFT_SEEK_COOLDOWN_MS) return;

  const ch = getChannel(S.currentNumber);
  if (!ch) return;
  const now = viewNow();
  const source = resolveActiveSource(ch, now);
  if (!source) return;
  // Read-only on purpose — computeLiveContentPosition above would reset the
  // accumulated break lag as a side effect of a source change, and that
  // bookkeeping belongs to the playback path, not to an observer. A source
  // that has moved on under us is a boundary crossing, not drift, so bail
  // and let the normal machinery resolve it.
  if (S.contentLostKey !== `${ch.number}:${source.key}`) return;
  const pos = computeSourcePosition(source, now);
  if (!pos || !pos.file || pos.file.path !== S.liveContentPath) return;
  // A photo slideshow has no video clock to drift; it keeps its own time.
  if (isSlideshowFile(pos.file)) return;
  // A fitted slot holds the program paused through its own breaks.
  if (pos.fitAt && pos.fitAt.kind === 'break') return;
  const expected = seekOffsetOf(pos);
  const action = decideDriftAction({
    paused: player.paused, seeking: player.seeking, ended: player.ended, readyState: player.readyState,
    currentTime: player.currentTime, duration: player.duration, expected, stallTicks: driftStallTicks,
  });
  // Stall bookkeeping: counts ticks that look like "playing but starved".
  driftStallTicks = (!player.paused && !player.seeking && player.readyState < 3) ? driftStallTicks + 1 : 0;
  if (action === 'none') return;

  S.lastDriftSeekMs = Date.now();
  if (action === 'resume') {
    // Paused (an interrupted load, a rejected play(), the OS pausing the element) while the
    // schedule says this should be airing. Resume where the clock says, not where it stopped.
    console.log(`[drift] CH${ch.number} was paused mid-program; resuming`);
    const behind = expected - player.currentTime;
    if (Math.abs(behind) >= DRIFT_TOLERANCE_S) player.currentTime = expected;
    player.play().catch((err) => {
      console.warn(`[drift] CH${ch.number} resume rejected:`, err && err.name ? err.name : err);
      setTimeout(() => {
        if (canPlay() && player.paused && !breakHasPlayer() && S.currentNumber === ch.number) player.play().catch(() => {});
      }, 500);
    });
    return;
  }
  if (action === 'nudge') {
    console.log(`[drift] CH${ch.number} starved of data; re-seeking to the schedule position`);
    driftStallTicks = 0;
    player.currentTime = expected;
    return;
  }
  const delta = expected - player.currentTime;
  console.log(`[drift] CH${ch.number} resynced ${delta > 0 ? '+' : ''}${delta.toFixed(1)}s to match the schedule`);
  player.currentTime = expected;
}

// A host edit or resync can change channels/flows/presets under the running
// timers; re-derive them against the config as it now stands.
onSchedulingConfigChange(() => {
  if (!canPlay() || S.currentNumber == null) return;
  if (S.shuttleDir !== 0 || S.scrubPending) return;
  const ch = getChannel(S.currentNumber);
  if (!ch || isVirtualChannel(ch.number)) return;
  scheduleNextBreak(ch);
  scheduleBlockBoundaryRetune(ch);
});

/**
 * Starts (or restarts) the periodic drift check; each tick is skipped while `playbackResync` is off.
 */
export function startScheduleDriftWatchdog() {
  clearInterval(S.driftCheckTimer);
  S.driftCheckTimer = setInterval(() => {
    if (!isEnabledByDefault(S.config.playbackResync)) return;
    try { checkScheduleDrift(); } catch (e) { console.error('[drift] check failed:', e); }
  }, DRIFT_CHECK_MS);
}

/**
 * Stops and blanks the player element: pause, drop the src, force a real
 * reload (removeAttribute alone doesn't make Chromium actually drop its
 * last painted frame — found live via the "COMING SOON shows the previous
 * channel's frozen frame" bug), and reset loop. Extracted here after the
 * same four lines with an identical inline comment turned up copy-pasted
 * across five call sites (found in review) — every "nothing to show right
 * now" branch in tuneToChannel plus waitForMediaSourceReady.
 */
function clearPlayerToBlank() {
  player.pause();
  player.removeAttribute('src');
  player.load();
  player.loop = false;
}

/**
 * Waits for a plugin-sourced file's provider to finish fetching it, showing a progress card.
 *
 * Optional, provider-defined verb (mediaSource:<id>:getFetchProgress, called
 * via the same generic callMediaSourceHook passthrough CHOOSE SOURCE's
 * pickFolder/a plugin's own settings panel already use) — lets a provider
 * whose readRange can genuinely take a long time (e.g. a provider that
 * lazily caches to local disk before it can serve anything) report a real
 * progress fraction instead of the tune just sitting there with no visible
 * feedback while readRange blocks underneath. Returns
 * { ok:false } for a provider that doesn't implement this, or on any error
 * calling it — the caller decides what that means (see waitForMediaSourceReady:
 * "not implemented" on the very first call means proceed straight to
 * playback, same as always; a transient failure mid-poll must NOT be read
 * the same way, or one flaky RPC call turns a file that's still genuinely
 * downloading into a premature, wrong failure).
 * Called from handleUnplayable below, as a plugin-sourced file's own
 * recovery path once a genuine live playback attempt has already failed to
 * decode a frame — not an eager pre-check (a live attempt is always tried
 * first for every file, local or plugin-sourced, same as any other
 * channel). Polls the provider's fetch progress (if it reports any) and
 * shows a visible "please wait" card — same cyan, same visual language as
 * the local TRANSCODING… card — instead of leaving the screen on static/a
 * stale frame with zero explanation for however long caching takes. Clears
 * the player first (pause/removeAttribute/load) for the same reason the
 * COMING SOON and sign-off/blocked cards do: without it, whatever the
 * previous channel was showing sits frozen underneath this card's
 * transparent background. Returns false if the tune was abandoned (channel
 * changed / powered off) while waiting, so the caller knows not to proceed
 * with this now-stale playback attempt.
 * @param {object} ch The channel config being tuned.
 * @param {object} file The plugin-sourced channel file entry.
 * @returns {Promise<boolean>} True when ready, false if the tune was abandoned.
 */
async function waitForMediaSourceReady(ch, file) {
  return waitForProviderMediaSource(ch, file, {
    clearPlayer: clearPlayerToBlank,
    isActive: () => S.currentNumber === ch.number && canPlay(),
    markVisualReady: markStaticReady,
    showStatus: showNoSignal,
    clearStatus: () => hideNoSignal(),
  });
}

/**
 * Starts real content on a tuned channel at its live schedule position, with the
 * unplayable-file recovery ladder (provider caching, one plain retry, transcode).
 * Returns early if the channel is no longer tuned or a newer tune has started.
 * @param {object} ch The channel config (must already be `S.currentNumber`).
 * @param {object} [opts] Playback options.
 * @param {boolean} [opts.fadeInOnReady] Fade the picture in once it is ready.
 * @param {boolean} [opts.reuseLoaded] Keep an already-loaded matching source and only seek (time machine commit).
 * @param {boolean} [opts.cacheRetried] Internal: the provider-cache retry already ran.
 * @param {boolean} [opts.playRetried] Internal: the plain retry already ran.
 * @returns {Promise<void>}
 */
export async function playChannelLive(ch, opts) {
  opts = opts || {};
  // Every legitimate caller has already tuned to ch (tuneToChannel sets
  // S.currentNumber first) and is powered on; a stale caller (a break's fade
  // await, a retry after tune-away/power-off) must not start content.
  if (S.currentNumber !== ch.number || !canPlay()) return;
  // Generation captured now; anything that awaits below re-checks it, so a tune-away (even
  // A -> B -> A), power-off or Setup opening mid-await retires this attempt.
  const seq = S.playbackSeq;
  const isStale = () => seq !== S.playbackSeq || S.currentNumber !== ch.number || !canPlay();
  window.__tuneT0 = performance.now();
  if (tuneTimingEnabled()) console.log(`[tune] CH${ch.number} start`);
  applyBlockTheme(resolveActiveSource(ch, viewNow()).block);
  refreshCarriedLogo(ch);
  applyVhsQuality(ch);
  const pos = computeLiveContentPosition(ch);
  // pos.offset is captured here, before async IPC. Re-read it fresh inside
  // onMeta so the seek lands at the correct position after the round-trip.
  const posFile = pos && pos.file;
  if (!pos || !pos.file) {
    markStaticReady(); // nothing's coming — don't let held static dim out the NO SIGNAL card
    const copy = channelNoSignalCopy(ch, 'NO MEDIA FOUND', 'CH {channel} — NO PLAYABLE FILES IN FOLDER');
    showNoSignal(copy.title, copy.message, 'nosignal');
    return;
  }
  const file = pos.file;
  // A fitted slot's break (core/fit.js) is the break machine's to show. One
  // too short to fill (a few frames of rounding) holds the picture instead,
  // and comes back here when it is over.
  if (pos.fitAt && pos.fitAt.kind === 'break') {
    clearTimeout(S.fitRateTimer);
    if (resolveBreakAt(ch, viewNow())) { checkBreakState(ch); return; }
    S.fitRateTimer = setTimeout(() => {
      if (!isStale() && !breakHasPlayer()) playChannelLive(ch, opts);
    }, Math.max(50, (pos.fitAt.segAirEnd - pos.offset) * 1000 + 20));
    return;
  }

  // A photo slideshow (core/slideshow.js) is stills on the player's poster,
  // advanced by its own timer rather than loaded as video.
  if (isSlideshowFile(file)) {
    playSlideshowLive(ch, pos, opts, isStale);
    return;
  }

  // Re-applied for real once metadata is confirmed (onMeta below) — this
  // early call exists only to avoid sitting at a STALE previous-channel
  // frame size while this tune's own video is still loading. Unlike a plain
  // guess (which used to live here and caused a visible "jumps to wrong
  // crop, then snaps to right" flash on every tune — found live), this is
  // now safe to call early: AUTO mode's own videoSizeCache (state.js,
  // display-mode.js) means a file that's aired before this session gets its
  // REAL, confirmed size immediately, not a guess. Only a genuinely
  // never-before-seen file can still guess wrong here (falling through to
  // the era/default cascade) — a one-time cost per file, not per tune.
  applyDisplayMode();

  let resolved, url;
  try {
    resolved = await window.api.resolvePlayablePath(file.source || 'local', file.path);
    if (tuneTimingEnabled()) console.log(`[tune] CH${ch.number} resolvePlayablePath +${(performance.now() - window.__tuneT0).toFixed(0)}ms`);
    url = await window.api.toFileUrl(resolved.path);
    if (tuneTimingEnabled()) console.log(`[tune] CH${ch.number} toFileUrl +${(performance.now() - window.__tuneT0).toFixed(0)}ms`);
  } catch (err) {
    markStaticReady();
    showNoSignal('FILE ERROR', `CH ${ch.number} — FAILED TO RESOLVE MEDIA FILE`, 'error');
    return;
  }

  if (isStale()) { markStaticReady(); return; }

  if (S.endedHandler) player.removeEventListener('ended', S.endedHandler);
  if (S.errorHandler) player.removeEventListener('error', S.errorHandler);

  // Some bad-codec files (e.g. MPEG-4 Part 2 muxed as .mp4) never raise an
  // `error` event at all — Chromium demuxes the container and reads
  // metadata/duration fine, then just silently produces no decoded video
  // frames. So "no error" doesn't mean "playing"; confirm a frame actually
  // decodes. `handled` guards against the error event and the frame
  // watchdog both firing for the same failure.
  let handled = false;

  async function handleUnplayable() {
    if (handled || isStale()) return;
    handled = true;

    // Live playback (the default, first attempt for every file — local or
    // plugin-sourced alike) failed for a plugin-sourced file that hasn't
    // been through caching yet — resolved.transcodable === false is
    // exactly what resolvePlayablePath (main.js) returns for a still-live
    // ref its provider hasn't fully cached to local disk. Try caching as
    // this source's own "fix" (waitForMediaSourceReady shows its own
    // progress card and waits), then retry playback fresh once ready —
    // same idea as a local codec issue triggering auto-transcode below,
    // just a different kind of fix for a different kind of problem.
    // Guarded by opts.cacheRetried so a file that's STILL unplayable even
    // once genuinely cached (a real codec issue on top of everything else,
    // or a provider whose caching itself never succeeds) falls through to
    // the normal transcode-or-give-up logic exactly once, not forever.
    if (!opts.cacheRetried && file.source && file.source !== 'local' && resolved.transcodable === false) {
      const ready = await waitForMediaSourceReady(ch, file);
      if (!ready || isStale()) return; // tuned away while waiting
      playChannelLive(ch, { ...opts, cacheRetried: true });
      return;
    }

    // Every branch below either shows a NO SIGNAL-style card or a
    // multi-second TRANSCODING… status — none of them are "content is about
    // to appear," so release the static hold immediately rather than
    // dimming over that card until STATIC_MAX_HOLD_MS expires.
    markStaticReady();
    const base = await window.api.basename(file.path);

    // Tracks consecutive failures for this channel across attempts so a
    // single bad file (transient) reads differently from a channel where
    // every file is broken (a real "off the air" state) — resets to 0 the
    // moment any attempt actually decodes a frame (see onMeta below).
    const streak = (S.channelFailStreak[ch.number] || 0) + 1;
    S.channelFailStreak[ch.number] = streak;
    const isPermanent = streak >= 3;

    if (resolved.alreadyFixed) {
      if (isPermanent) {
        showNoSignal('OFF THE AIR', `CH ${ch.number} — TECHNICAL DIFFICULTIES. RUN FIX PLAYBACK IN SETUP.`, 'offair');
      } else {
        showNoSignal('PLAYBACK ERROR', `CH ${ch.number} — ${base.toUpperCase()}`, 'error');
      }
      return;
    }

    // Reached either for opts.cacheRetried (already tried the cache-fallback
    // above once, still no local copy to work with) or a plugin source with
    // no caching support at all (getLocalCachePath unimplemented) — a
    // genuinely last-resort case, not the common path for a working
    // media-source plugin. resolvePlayablePath (main.js) marks this
    // explicitly rather than leaving it to fail inside transcodeVideo — no
    // local file for the transcode rename-swap dance to operate on.
    if (resolved.transcodable === false) {
      // Name the source and the usual cause rather than showing its opaque
      // file reference: a media-source plug-in that isn't approved, isn't
      // signed in, or can't reach its server fails exactly like this.
      const provider = /^mediasource:([^:]+):/i.exec(String(base))?.[1];
      showNoSignal('PLAYBACK ERROR', provider
        ? `CH ${ch.number} — CAN'T REACH THE "${provider.toUpperCase()}" MEDIA SOURCE. CHECK ITS PLUG-IN IS APPROVED AND SIGNED IN (SETUP › PLUG-INS).`
        : `CH ${ch.number} — ${base.toUpperCase()}: FILE FROM A PLUGIN MEDIA SOURCE CAN'T BE AUTO-FIXED`, 'error');
      return;
    }

    // A single failed decode attempt can be a transient stall — a slow disk
    // or network/NAS drive, especially on a mid-file seek (this app's whole
    // point is tuning in partway through a show) — rather than a genuine
    // codec problem. Retry the tune fresh exactly once (same idea as
    // opts.cacheRetried above, just for local files) before reaching for a
    // real, expensive, multi-second ffmpeg transcode. Found live: normal,
    // perfectly playable files on a slow drive were getting transcoded on
    // nearly every tune-in because the very first stall was treated as
    // conclusive. resolved.alreadyFixed skips this — a file whose transcode
    // swap already happened isn't going to start working via a bare retry.
    // SYSTEM › POWER & PLAYBACK › "Try a stalled file again" (0-3, default 1).
    const tries = opts.playRetries || 0;
    if (tries < unplayableRetries() && !resolved.alreadyFixed) {
      playChannelLive(ch, { ...opts, playRetries: tries + 1 });
      return;
    }

    // "When a file won't play" (box-wide, or the channel's ADVANCED page):
    // fix it (below), stand by until the next program, or show the error.
    const policy = unplayablePolicyFor(ch);
    if (policy === 'error') {
      if (isPermanent) showNoSignal('OFF THE AIR', `CH ${ch.number} — TECHNICAL DIFFICULTIES. RUN FIX PLAYBACK IN SETUP.`, 'offair');
      else showNoSignal('PLAYBACK ERROR', `CH ${ch.number} — ${base.toUpperCase()}`, 'error');
      return;
    }
    if (policy === 'standby') {
      showNoSignal('PLEASE STAND BY', `CH ${ch.number} — TECHNICAL DIFFICULTIES. BACK WITH THE NEXT PROGRAM.`, 'offair');
      // The schedule carries on underneath: come back when this file's airing ends.
      const fresh = computeLiveContentPosition(ch);
      const leftMs = fresh && fresh.file && fresh.file.path === file.path ? (fresh.file.duration - fresh.offset) * 1000 : 0;
      clearTimeout(S.unplayableStandbyTimer);
      S.unplayableStandbyTimer = setTimeout(() => {
        if (!isStale()) playChannelLive(ch, { ...opts, playRetries: 0 });
      }, Math.max(1000, leftMs + 100));
      return;
    }

    showNoSignal('TRANSCODING…', `CH ${ch.number} — ${base.toUpperCase()} (ONE-TIME FIX, PLEASE WAIT)`, 'transcoding');

    // player.src still points at this exact file — Chromium's media pipeline
    // holds it open even after failing to produce a decodable frame (it did
    // successfully open the container to read metadata). Windows refuses to
    // rename a file with an open handle (unlike POSIX), so main.js's rename
    // of srcPath -> backupPath would intermittently throw here if left
    // pointed at it, leaving a wasted *.transcoded.mp4 sitting on disk with
    // the original never actually fixed. Release the handle first.
    player.removeAttribute('src');
    player.load();

    // window.api.transcode's IPC call can itself reject (a main-process
    // throw outside the handler's own try/catch, e.g. recoverPendingSwap
    // hitting an edge case) — without this, that would leave the
    // TRANSCODING… card on screen forever instead of surfacing an error.
    // resolved.path (not file.path) is what's actually open in the player —
    // for a media-source plugin file resolvePlayablePath (main.js)
    // redirected to a fully cached local copy, that's the real local cache
    // path, not the channel config's original (still-plugin-sourced)
    // reference. The transcodable === false early-return above guarantees
    // resolved.transcodable is true by this point, so this is always a
    // genuine local file — 'local' unconditionally, not file.source.
    let result;
    try {
      result = await window.api.transcode('local', resolved.path);
    } catch (err) {
      result = { error: (err && err.message) || 'transcode call failed' };
    }
    if (isStale()) return; // user tuned away (or opened Setup / powered off) meanwhile

    if (result.error) {
      if (isPermanent) {
        showNoSignal('OFF THE AIR', `CH ${ch.number} — TECHNICAL DIFFICULTIES. RUN FIX PLAYBACK IN SETUP.`, 'offair');
      } else {
        showNoSignal('PLAYBACK ERROR', `CH ${ch.number} — ${base.toUpperCase()}: ${result.error.slice(0, 140)}`, 'error');
      }
      return;
    }

    hideNoSignal();
    // Propagate the original opts (fadeInOnReady in particular) — found in
    // review: this retry used to call playChannelLive(ch) bare, silently
    // dropping whatever gate the ORIGINAL tune was called with. A tune that
    // started via a break transition (endBreak's fadeInOnReady: true) and
    // then needed a transcode fix would resume without its fade-in, a
    // real (if narrow) visible-transition regression.
    playChannelLive(ch, opts);
  }

  function watchForDecodedFrame() {
    if (handled || typeof player.requestVideoFrameCallback !== 'function') {
      // No frame-callback support — fall back to revealing right away
      // rather than leaving the screen faded indefinitely.
      if (opts.fadeInOnReady) fadeInPlayer();
      markStaticReady();
      return;
    }

    // Started right after `player.currentTime = seekOffset` (onMeta below),
    // so on a large mid-file seek — the common case here, since tuning in is
    // always "resume wherever this would really be right now" — the seek
    // itself can eat multiple seconds on a slow disk or network/NAS drive
    // before decoding even begins. That used to count directly against the
    // decode-detection window below, so a file with a completely fine codec
    // read as "unplayable" purely because the seek was slow, and got sent
    // through a real ffmpeg transcode for no reason (found live). Wait out
    // the seek itself first — on its own, generous timer, since a slow seek
    // isn't a codec problem no transcode would fix anyway — then only start
    // the actual short decode watchdog once the player has settled at the
    // target position.
    let seekSettled = false;
    // A media-source-plugin file (file.source !== 'local', e.g. Google
    // Drive) is streamed live via a real network round-trip per Range
    // request (readRange), not a local disk read — and the very first
    // decode often needs two sequential ones (moov atom, then the mdat
    // bytes it points at, especially for a non-"faststart" file where moov
    // sits at the end) before Chromium can produce anything. 4s was tuned
    // for a local disk seek and routinely lost that race for a remote
    // source, so live streaming looked "unplayable" on nearly every tune
    // and fell straight through to the full-download cache fallback
    // (waitForMediaSourceReady above) even though nothing was actually
    // wrong — found live: "google drive always having to retrieve from
    // cache" when live streaming should have worked. Local files keep the
    // original tight budget; only remote sources get the longer one.
    const decodeTimeoutMs = (file.source && file.source !== 'local') ? 12000 : 4000;
    // First real decoded frame of the resumed content — the actual "ready"
    // signal fadeInOnReady callers (endBreak) want, instead of revealing as
    // soon as src is set while the video is still seeking. Also the tuning
    // static's own "ready" signal: this is the earliest point a channel
    // change actually has something to show. Guarded because the catch-up
    // below can defer it to a second frame, and the decode watchdog can
    // race it on the way to giving up.
    let revealed = false;
    function revealContent() {
      if (revealed) return;
      revealed = true;
      if (opts.fadeInOnReady) fadeInPlayer();
      markStaticReady();
    }

    // ---------- Load-latency catch-up ----------
    // Setting player.currentTime and getting a decoded frame back are not
    // the same instant. Tuning in is always a mid-file seek ("resume
    // wherever this would really be right now"), which costs real time that
    // the schedule goes on counting through — so the picture settles behind
    // its own scheduled position and simply stays there, since nothing
    // re-checked after the seek and checkScheduleDrift's 3s tolerance never
    // sees a gap this small. Measured live on CH 7: a rock-steady 0.724s
    // behind for the whole file. Every break then cut in ~0.7s before the
    // picture reached the point the schedule meant, and the last second of
    // every file never aired — the "breaks are slightly out of sync" report.
    //
    // Correcting here, on the first decoded frame, means it happens while
    // the screen is still held on tuning static or faded to black, so the
    // jump is never visible; the reveal waits for the frame after it. The
    // corrective seek costs its own latency too — much smaller, since it is
    // a sub-second hop rather than a jump across the file — so it aims that
    // far PAST the target instead of at it, and learns the real figure from
    // what each correction actually costs.
    let corrected = false;
    function catchUpToSchedule() {
      if (corrected) return false;
      corrected = true;
      if (isStale()) return false;
      // A bumper owns the player during a break; this is content's own catch-up.
      if (breakHasPlayer()) return false;
      if (!Number.isFinite(player.duration) || player.duration <= 0) return false;
      const fresh = computeLiveContentPosition(ch);
      // A boundary crossed while this file was loading — the normal
      // content-ended machinery is about to move on, so leave it alone.
      if (!fresh || !fresh.file || fresh.file.path !== posFile.path) return false;
      if (fresh.fitAt && fresh.fitAt.kind === 'break') return false;
      const delta = seekOffsetOf(fresh) - player.currentTime;
      if (Math.abs(delta) < CATCH_UP_MIN_S) return false;
      const target = seekOffsetOf(fresh) + (correctionLeadMs / 1000) * playbackRateOf(fresh);
      // Same reasoning as the drift watchdog's own tail guard: this close to
      // the end, the boundary resolves the transition properly on its own.
      if (target >= player.duration - DRIFT_TAIL_GUARD_S) return false;
      player.currentTime = target;
      const cbId2 = player.requestVideoFrameCallback(() => {
        // Closed loop on the thing that actually matters: whatever gap is
        // STILL there once the corrected frame is on screen is exactly how
        // much further ahead the next correction should have aimed. Feeding
        // the residual back (damped, so a one-off slow seek doesn't yank the
        // estimate around) drives it to zero within a few file loads,
        // whatever the seek really costs on this machine — measuring the
        // seek's own duration instead only ever converges on the cost, which
        // is not the same number.
        const after = computeLiveContentPosition(ch);
        const residualS = (after && after.file && after.file.path === posFile.path)
          ? seekOffsetOf(after) - player.currentTime
          : 0;
        correctionLeadMs = Math.max(0, Math.min(CORRECTION_LEAD_MAX_MS,
          Math.round(correctionLeadMs + residualS * 1000 * CORRECTION_LEAD_DAMPING)));
        if (tuneTimingEnabled()) {
          console.log(`[tune] CH${ch.number} caught up ${delta > 0 ? '+' : ''}${delta.toFixed(3)}s, `
            + `${residualS.toFixed(3)}s left (lead now ${correctionLeadMs}ms)`);
        }
        revealContent();
      });
      // A correction that never produces a frame must not leave the screen
      // held on static forever.
      setTimeout(() => {
        if (revealed) return;
        try { player.cancelVideoFrameCallback(cbId2); } catch (e) { /* already fired */ }
        revealContent();
      }, CATCH_UP_FRAME_TIMEOUT_MS);
      return true;
    }

    function startFrameWatch() {
      if (seekSettled || handled) return;
      seekSettled = true;
      player.removeEventListener('seeked', onSeeked);
      let gotFrame = false;
      const cbId = player.requestVideoFrameCallback(() => {
        gotFrame = true;
        if (tuneTimingEnabled()) console.log(`[tune] CH${ch.number} first decoded frame +${(performance.now() - window.__tuneT0).toFixed(0)}ms`);
        if (catchUpToSchedule()) return; // it owns the reveal now
        revealContent();
      });
      setTimeout(() => {
        if (!gotFrame) {
          try { player.cancelVideoFrameCallback(cbId); } catch (e) {}
          revealContent(); // don't leave the screen stuck faded on failure
          handleUnplayable();
        }
      }, decodeTimeoutMs);
    }
    function onSeeked() { startFrameWatch(); }

    if (player.seeking) {
      player.addEventListener('seeked', onSeeked);
      // If the seek somehow never resolves, still fall through to the normal
      // decode watch rather than waiting forever — a genuinely wedged player
      // needs to reach handleUnplayable eventually too.
      setTimeout(() => { player.removeEventListener('seeked', onSeeked); startFrameWatch(); }, 10000);
    } else {
      startFrameWatch();
    }
  }

  player.loop = false; // clears any loop left set by a virtual channel's background audio
  // The time machine's scrub preview has already loaded this exact file; committing to it
  // only needs a seek and play. Setting src again would reload it and hitch the picture.
  const reuseLoaded = !!opts.reuseLoaded && !player.error && player.readyState >= 1
    && (player.currentSrc === url || player.src === url);
  // A slideshow photo left on the poster would show through while this loads.
  clearSlideshow();
  if (!reuseLoaded) player.src = url;
  // Claim the player for this channel's real content, for the drift
  // watchdog's benefit (checkScheduleDrift below). Set here rather than in
  // onMeta so a file that never finishes loading can't leave a previous
  // file's claim standing and get "corrected" against the wrong schedule
  // entry; every path that puts something else on the player (a bumper, a
  // virtual channel, a no-signal card) either runs through tuneToChannel's
  // reset or is a break (breakHasPlayer), both of which the watchdog checks.
  S.liveContentPath = file.path;
  S.liveContentChannel = ch.number;
  updateMediaSession(ch, file);
  if (historyEnabled()) recordViewing(ch, file, viewNow() - (S.contentLostMs || 0) - pos.offset * 1000);
  // Real content only (not the bumper/dynamic-background player.src= sites
  // below) — lets a captions plugin know a new file is about to play without
  // core knowing captions exist at all (registerCoreHook, plugins.js).
  runCoreHooks('content-playing', { file, ch });
  triggerDynamicOverlays(ch, 'contentStart');
  scheduleTrackCard(ch, file, seekOffsetOf(pos));
  if (tuneTimingEnabled()) console.log(`[tune] CH${ch.number} src set +${(performance.now() - window.__tuneT0).toFixed(0)}ms`);
  if (S.metaHandler) player.removeEventListener('loadedmetadata', S.metaHandler);
  let metaTimer = null;
  // play() can reject (autoplay policy, an interrupted load). Swallowing that left a paused
  // picture that only the drift watchdog could notice; retry once shortly after, and log it.
  const playWithRetry = () => {
    player.play().catch((err) => {
      console.warn(`[play] CH${ch.number} play() rejected:`, err && err.name ? err.name : err);
      setTimeout(() => {
        if (isStale() || breakHasPlayer() || !player.paused) return;
        player.play().catch((err2) => console.warn(`[play] CH${ch.number} retry rejected:`, err2 && err2.name ? err2.name : err2));
      }, 400);
    });
  };
  const onMeta = () => {
    clearTimeout(metaTimer);
    if (tuneTimingEnabled()) console.log(`[tune] CH${ch.number} loadedmetadata +${(performance.now() - window.__tuneT0).toFixed(0)}ms`);
    if (isStale()) return;
    // Recompute the seek position at the exact instant metadata is ready —
    // the IPC round-trips above (resolvePlayablePath + toFileUrl) can take
    // 50-200 ms, so closing over the pre-IPC pos.offset would place the
    // content 50-200 ms behind where it should be every time a file loads.
    // Only resync if we're still in the same file; if a boundary crossed
    // during the IPC wait, contentJustEnded will advance to the next file.
    const freshPos = computeLiveContentPosition(ch);
    const livePos = (freshPos && freshPos.file && freshPos.file.path === posFile.path) ? freshPos : pos;
    const seekOffset = seekOffsetOf(livePos);
    // The probed duration can overshoot the real file: seeking at/after its
    // true end just fires 'ended' on the same file again. Credit the leftover
    // schedule time (a negative lost-time, as credits speedup does) so the
    // re-resolve lands on the next file instead of looping here.
    if (Number.isFinite(player.duration) && player.duration > 0 && seekOffset >= player.duration - 0.25
      && freshPos && freshPos.file && freshPos.file.path === posFile.path) {
      player.removeEventListener('loadedmetadata', onMeta);
      if (S.metaHandler === onMeta) S.metaHandler = null;
      if (freshPos.file.fit) {
        // A fitted slot's times are fixed: hold the last frame until the
        // plan's next segment (a break or the next program) is due.
        player.currentTime = Math.max(0, player.duration - 0.1);
        clearTimeout(S.fitRateTimer);
        S.fitRateTimer = setTimeout(() => {
          if (!isStale() && !breakHasPlayer()) checkBreakState(ch, { contentJustEnded: true });
        }, Math.max(50, (freshPos.fitAt.segAirEnd - freshPos.offset) * 1000 + 60));
        hideNoSignal();
        markStaticReady();
        return;
      }
      S.contentLostMs -= Math.max(0, (freshPos.file.duration - seekOffset) * 1000) + 50;
      checkBreakState(ch, { contentJustEnded: true });
      return;
    }
    player.currentTime = seekOffset;
    // A fitted program can run a few percent fast (core/fit.js); everything
    // else plays at normal speed (a new src already resets the rate to 1).
    player.playbackRate = playbackRateOf(livePos);
    playWithRetry();
    player.removeEventListener('loadedmetadata', onMeta);
    if (S.metaHandler === onMeta) S.metaHandler = null;
    // Safety net: guarantees a break's fade-to-black never gets stuck if the
    // user tunes away (or anything else lands here) mid-transition. Skipped
    // when fadeInOnReady is requested — that caller wants the reveal gated
    // on watchForDecodedFrame's real "a frame actually decoded" signal
    // instead, and tuneToChannel already clears this class synchronously up
    // front for every other tune-away case, so nothing else depends on it
    // firing here.
    if (!opts.fadeInOnReady) player.classList.remove('screen-fade-out');
    hideNoSignal();
    S.channelFailStreak[ch.number] = 0;
    // A per-file rating (setup-panels.js's TITLES tab) overrides the
    // channel-wide one for mixed-content channels (e.g. a movie channel
    // airing both PG and PG-13 titles) - 'NONE' is an explicit "no bug for
    // this file" distinct from unset (which falls back to ch.rating).
    const effectiveRating = file.rating === 'NONE' ? null : (file.rating || ch.rating);
    // Real rating bugs/cards only reappear for roughly the first 15 minutes
    // of a program (start + the first few commercial breaks) — a 2-hour
    // movie's later breaks don't re-pop it. onMeta runs on every break
    // resume (endBreak -> playChannelLive), so without this cap the bug
    // would flash on every single return from break for the whole runtime.
    const isEarlyInProgram = seekOffset < 900;
    // The optional on-screen helpers below must never stop the load-critical
    // tail of onMeta (watchForDecodedFrame, up-next, credits speedup) from running.
    try {
    if (effectiveRating && isEarlyInProgram && !ch.hideRatingBug) {
      // Movies got a distinct full-screen "rated X for..." card before the
      // film started on broadcast TV, rather than the small TV Parental
      // Guidelines corner bug regular programs use.
      if (file.facets && file.facets.contentType === 'movie') {
        if (!triggerDynamicOverlays(ch, 'movieRatingCard')) showMovieRatingCard(ch, effectiveRating);
      } else if (!triggerDynamicOverlays(ch, 'contentRating')) {
        flashRatingBug(ch, effectiveRating);
      }
    }
    // "NEW EPISODE"/rerun bug — pos.loopCount (computeSourcePosition,
    // schedule.js) is 0 the first time this content pool has played through
    // since its source's anchor, 1+ once it has looped — a pure derivation
    // from anchor+duration, not a stored play-count log (see that comment
    // for why one isn't kept). Skipped for movies/promos/bumpers, which
    // aren't "episodic" content real syndication bugs apply to.
    const contentType = file.facets && file.facets.contentType;
    if (isEarlyInProgram && !ch.hideEpisodeStatus && typeof pos.loopCount === 'number'
      && contentType !== 'movie' && contentType !== 'promo' && contentType !== 'bumper') {
      const episodeStatus = episodeStatusAt(pos, viewNow(), settingFor('season-start', { ch, config: S.config }));
      if (!triggerDynamicOverlays(ch, 'episodeStatus')) flashEpisodeStatusBug(ch, episodeStatus);
    }
    // Content advisory — distinct from the rating value, a free-text
    // disclaimer set per file (setup-panels.js's TITLES tab), never
    // auto-generated from anything else.
    if (isEarlyInProgram && file.advisory && !ch.hideContentAdvisory) {
      if (!triggerDynamicOverlays(ch, 'contentAdvisory')) flashContentAdvisory(ch, file.advisory);
    }
    // Mid-program scene-specific cues (file.advisoryCues) — same card as
    // the start-of-program advisory above, just fired at specific offsets
    // instead of once at start. Scheduled fresh on every onMeta (a new
    // file, or a break-resume of the same one), each cue's own setTimeout
    // guards against having fired after a tune-away, same pattern
    // scheduleUpNextBar/scheduleCreditsSpeedup already use instead of
    // needing an explicit cancel wired into every tune-away call site.
    scheduleContentAdvisoryCues(ch, file, seekOffset);
    // CC/SAP/STEREO capability badge — manually curator-tagged per file
    // (file.hasCC/hasSAP/hasStereo, TITLES tab), same "isEarlyInProgram"
    // gate as every other corner bug above.
    if (isEarlyInProgram && !ch.hideCapabilityBadge) {
      // Tri-state file override (null = inherit ch.defaultHasX) — same
      // fallback shape as effectiveRating above, just three fields instead
      // of one value.
      const effectiveHasCC = file.hasCC != null ? file.hasCC : !!ch.defaultHasCC;
      const effectiveHasSAP = file.hasSAP != null ? file.hasSAP : !!ch.defaultHasSAP;
      const effectiveHasStereo = file.hasStereo != null ? file.hasStereo : !!ch.defaultHasStereo;
      const capabilityLabels = [
        effectiveHasCC && 'CC', effectiveHasSAP && 'SAP', effectiveHasStereo && 'STEREO',
      ].filter(Boolean);
      if (capabilityLabels.length) {
        if (!triggerDynamicOverlays(ch, 'capabilityBadge')) flashCapabilityBadge(ch, capabilityLabels);
      }
    }
    } catch (err) { console.error('[onMeta] overlay helper failed:', err); }
    // AUTO aspect/resolution's real-video-size signal (display-mode.js) is
    // only trustworthy from here on — player.videoWidth/videoHeight are
    // real now, and confirmed to actually belong to this channel (not a
    // lingering previous one — see S.currentPlayerChannelNumber's own
    // comment, state.js). MUST run before applyTvBezel below, not after —
    // applyTvBezel measures the CURRENT #display-frame/.crt size to compute
    // #player's crop/fit rect, so if AUTO resolution shrinks the frame
    // (SD-shaped content — resolutionFromVideoSize, display-mode.js) after
    // that measurement instead of before it, #player keeps a rect sized
    // for the old, larger frame while its ancestor has already shrunk —
    // #player ends up bigger than its own container, spilling out and
    // reading as a cropped/cut-off picture. Real bug, found live on
    // several SD-content channels.
    S.currentPlayerChannelNumber = ch.number;
    cacheVideoSize((freshPos && freshPos.file && freshPos.file.path) || posFile.path, player.videoWidth, player.videoHeight);
    applyDisplayMode();
    // "Formatted to fit your screen" disclaimer — real syndicated reruns
    // flash this once when a file's native aspect doesn't match the box's
    // currently-applied one (e.g. a 4:3 pan-and-scan print airing on a
    // 16:9-configured channel, or vice versa). Both sides are pure
    // functions already computed for AUTO display mode (display-mode.js);
    // only trustworthy here, same as the AUTO-resolution comment above,
    // since player.videoWidth/videoHeight are now real and confirmed to
    // belong to this channel.
    // The fitted card has its own switch (FIT TO TIME SLOTS › Show the
    // formatted-for-television card); hideFormatDisclaimer is the aspect card's.
    const fitDisclaimer = isEarlyInProgram && fitDisclaimerFor(fitConfigFor(ch, resolveActiveSource(ch, viewNow()).block), file);
    if (fitDisclaimer) {
      if (!triggerDynamicOverlays(ch, 'formatDisclaimer')) flashFormatDisclaimer(ch, fitDisclaimer);
    } else if (isEarlyInProgram && !ch.hideFormatDisclaimer) try {
      const contentAspect = resolveContentDisplayMode().aspect;
      const effectiveAspect = resolveEffectiveDisplayMode().aspect;
      if (contentAspect !== effectiveAspect) {
        const disclaimer = contentAspect === '4:3'
          ? 'THIS PROGRAM HAS BEEN FORMATTED TO FIT YOUR SCREEN'
          : 'THIS PROGRAM IS PRESENTED IN WIDESCREEN';
        if (!triggerDynamicOverlays(ch, 'formatDisclaimer')) flashFormatDisclaimer(ch, disclaimer);
      }
    } catch (err) { console.error('[onMeta] format disclaimer failed:', err); }
    // Re-apply now that player.videoWidth is real (it read 0 at the earlier
    // updateLogoBug call, before src was even set) — lets a resolution-
    // specific logoBugProfiles breakpoint take effect within this same tune
    // instead of only from the next channel change. Placement only (not the
    // full updateLogoBug) — icon/number content doesn't depend on
    // resolution, only x/y/size does.
    applyLogoBugPlacement(ch);
    // Same "resolution only known once metadata loads" reasoning as the
    // logo bug re-apply just above applies to applyTvBezel itself — this is
    // the active theme pack's border/bezel, plus this channel's own
    // aspect-ratio/crop override (ch.aspectRatio), if it has one. Must run
    // AFTER applyDisplayMode() above — see that call's own comment.
    applyTvBezel(player.videoWidth, player.videoHeight, ch);
    watchForDecodedFrame();
    // Schedule "UP NEXT" bar based on fresh position (post-IPC), not the
    // stale pre-IPC pos — remainingMs depends on current offset accuracy.
    scheduleUpNextBar(ch, freshPos || pos);
    if (livePos.file.fit) scheduleFitCredits(ch, livePos);
    else scheduleCreditsSpeedup(ch, livePos);
    scheduleFitCuts(ch, livePos);
  };
  S.metaHandler = onMeta;
  player.addEventListener('loadedmetadata', onMeta);
  // No new load means no loadedmetadata event, so run the same handler now.
  if (reuseLoaded) onMeta();
  // Metadata that never arrives (and no 'error' event either) used to leave
  // the screen on static forever; fall into the normal unplayable treatment.
  metaTimer = setTimeout(() => {
    if (S.metaHandler !== onMeta || isStale()) return;
    if (player.readyState > 0) return;
    player.removeEventListener('loadedmetadata', onMeta);
    S.metaHandler = null;
    handleUnplayable();
  }, (file.source && file.source !== 'local') ? 30000 : 15000);

  S.errorHandler = handleUnplayable;
  player.addEventListener('error', S.errorHandler);

  // Re-resolve: S.config can be replaced wholesale (host resync/undo), leaving ch stale.
  S.endedHandler = () => handleContentEnded(getChannel(ch.number) || ch);
  player.addEventListener('ended', S.endedHandler);
}

/**
 * Starts (or resumes) a photo slideshow program: drops any video from the
 * player, does the per-program bookkeeping a video's load does, then shows the
 * photo the schedule says is up (showSlideshowFrame).
 * @param {object} ch The channel config.
 * @param {object} pos The live position, its file a slideshow entry.
 * @param {object} opts playChannelLive's options (`fadeInOnReady` is honoured).
 * @param {Function} isStale Returns true once this tune attempt is superseded.
 */
function playSlideshowLive(ch, pos, opts, isStale) {
  const file = pos.file;
  clearTimeout(S.slideshowTimer);
  // No video handler of a previous file may fire under the photos.
  if (S.endedHandler) { player.removeEventListener('ended', S.endedHandler); S.endedHandler = null; }
  if (S.errorHandler) { player.removeEventListener('error', S.errorHandler); S.errorHandler = null; }
  if (S.metaHandler) { player.removeEventListener('loadedmetadata', S.metaHandler); S.metaHandler = null; }
  player.loop = false;
  applyDisplayMode();
  applyTvBezel(0, 0, ch); // a still has no video size; frame it like unknown-size content
  S.liveContentPath = file.path;
  S.liveContentChannel = ch.number;
  S.channelFailStreak[ch.number] = 0;
  updateMediaSession(ch, file);
  if (historyEnabled()) recordViewing(ch, file, viewNow() - (S.contentLostMs || 0) - pos.offset * 1000);
  runCoreHooks('content-playing', { file, ch });
  triggerDynamicOverlays(ch, 'contentStart');
  scheduleUpNextBar(ch, pos);
  syncSlideshowMusic(ch, pos, isStale);
  showSlideshowFrame(ch, isStale, opts);
}

// Music this far off where the schedule says gets re-seeked (checked on every photo change).
const SLIDESHOW_MUSIC_DRIFT_S = 1.5;

/**
 * Puts a slideshow's background music where the schedule says it is: the right
 * track, the right second, playing. Loads a track only when it changes; on the
 * same track it just corrects drift. Without music, the player is left empty.
 * Each track's end re-derives the next one from the schedule, the same way a
 * video's 'ended' hands off to the next program.
 * @param {object} ch The channel config.
 * @param {object} pos The live position, its file a slideshow entry.
 * @param {Function} isStale Returns true once this tune attempt is superseded.
 * @returns {Promise<void>}
 */
async function syncSlideshowMusic(ch, pos, isStale) {
  const file = pos.file;
  const at = slideshowMusicAt(file, seekOffsetOf(pos));
  clearTimeout(S.slideshowMusicTimer);
  if (!at) {
    S.slideshowMusicPath = null;
    if (player.getAttribute('src')) clearPlayerToBlank();
    return;
  }
  const rate = playbackRateOf(pos) || 1;
  // The slideshow's own music volume; applyVolume folds it in while this music is on the player.
  const gain = slideshowMusicGain(file);
  const applyMusicGain = () => {
    if (S.slideshowMusicGain === gain) return;
    S.slideshowMusicGain = gain;
    applyVolume();
  };
  if (S.slideshowMusicPath === at.track.path && player.getAttribute('src')) {
    applyMusicGain();
    if (player.ended) {
      // The file ran out before the schedule's track end: stay quiet until the next track is due.
      S.slideshowMusicTimer = setTimeout(() => resyncSlideshowMusic(ch, isStale), Math.max(50, (at.remainingS / rate) * 1000 + 50));
      return;
    }
    if (!player.seeking && player.readyState >= 1 && Math.abs(player.currentTime - at.offsetS) > SLIDESHOW_MUSIC_DRIFT_S) {
      player.currentTime = at.offsetS;
    }
    player.playbackRate = rate;
    if (player.paused) player.play().catch(() => {});
    return;
  }
  let url;
  try { url = await window.api.toFileUrl(at.track.path); } catch (e) { url = null; }
  if (isStale() || breakHasPlayer() || S.liveContentPath !== file.path) return;
  if (S.endedHandler) { player.removeEventListener('ended', S.endedHandler); S.endedHandler = null; }
  if (S.errorHandler) { player.removeEventListener('error', S.errorHandler); S.errorHandler = null; }
  if (S.metaHandler) { player.removeEventListener('loadedmetadata', S.metaHandler); S.metaHandler = null; }
  if (!url) {
    S.slideshowMusicPath = null;
    if (player.getAttribute('src')) clearPlayerToBlank();
    return;
  }
  S.slideshowMusicPath = at.track.path;
  S.slideshowMusicGain = null;
  applyMusicGain();
  player.loop = false;
  player.src = url;
  const onMeta = () => {
    player.removeEventListener('loadedmetadata', onMeta);
    if (S.metaHandler === onMeta) S.metaHandler = null;
    if (isStale() || breakHasPlayer()) return;
    // Re-read the position: the load took real time the schedule kept counting.
    const fresh = computeLiveContentPosition(ch);
    const now = fresh && isSlideshowFile(fresh.file) ? slideshowMusicAt(fresh.file, seekOffsetOf(fresh)) : null;
    player.currentTime = now && now.track.path === at.track.path ? now.offsetS : at.offsetS;
    player.playbackRate = rate;
    player.play().catch((err) => console.warn(`[slideshow] CH${ch.number} music play() rejected:`, err && err.name ? err.name : err));
  };
  S.metaHandler = onMeta;
  player.addEventListener('loadedmetadata', onMeta);
  S.endedHandler = () => resyncSlideshowMusic(ch, isStale);
  player.addEventListener('ended', S.endedHandler);
  // An unplayable song is left silent until the next track is due; the photos carry on.
  S.errorHandler = () => {
    console.warn(`[slideshow] CH${ch.number} could not play ${at.track.path}`);
    S.slideshowMusicTimer = setTimeout(() => resyncSlideshowMusic(ch, isStale), Math.max(1000, (at.remainingS / rate) * 1000 + 50));
  };
  player.addEventListener('error', S.errorHandler);
}

/**
 * Re-derives a slideshow's music from the schedule after a track ends or fails, if the slideshow is still on.
 * @param {object} ch The channel config.
 * @param {Function} isStale Returns true once this tune attempt is superseded.
 */
function resyncSlideshowMusic(ch, isStale) {
  if (isStale() || breakHasPlayer()) return;
  const live = getChannel(ch.number) || ch;
  const pos = computeLiveContentPosition(live);
  if (!pos || !isSlideshowFile(pos.file) || pos.file.path !== S.liveContentPath) return;
  if (pos.fitAt && pos.fitAt.kind === 'break') return;
  const at = slideshowMusicAt(pos.file, seekOffsetOf(pos));
  if (at && player.ended && at.track.path === S.slideshowMusicPath) {
    // The only track, looping back to its top: no reload needed.
    if (at.offsetS < 1) {
      player.currentTime = at.offsetS;
      player.play().catch(() => {});
      return;
    }
    // Ended a hair before the schedule's track end: pick up the next track when it is due.
    if (at.remainingS < 1) {
      clearTimeout(S.slideshowMusicTimer);
      S.slideshowMusicTimer = setTimeout(() => resyncSlideshowMusic(ch, isStale), at.remainingS * 1000 + 50);
      return;
    }
  }
  syncSlideshowMusic(live, pos, isStale);
}

/**
 * Shows the slideshow photo due at viewNow() and sets the timer for the next
 * one. Which photo is a pure function of the schedule position, so a tune-in,
 * a break resume or a time-machine jump lands on the same photo. When the
 * slideshow is over (or a planned break is due) it hands off exactly as a
 * video's own 'ended' event would.
 * @param {object} ch The channel config.
 * @param {Function} isStale Returns true once this tune attempt is superseded.
 * @param {object} [opts] `fadeInOnReady`: fade the picture in rather than cut.
 * @returns {Promise<void>}
 */
async function showSlideshowFrame(ch, isStale, opts = {}) {
  if (isStale() || breakHasPlayer()) return;
  const pos = computeLiveContentPosition(ch);
  const file = pos && pos.file;
  if (!isSlideshowFile(file) || file.path !== S.liveContentPath || (pos.fitAt && pos.fitAt.kind === 'break')) {
    checkBreakState(ch, { contentJustEnded: true });
    return;
  }
  const frame = slideshowFrameAt(file, seekOffsetOf(pos));
  if (!frame) {
    markStaticReady();
    showNoSignal('NO PHOTOS', `CH ${ch.number} — ${getDisplayTitle(file).toUpperCase()} HAS NO PHOTOS. RESCAN IT IN SETUP.`, 'nosignal');
    return;
  }
  let url;
  try { url = await window.api.toFileUrl(frame.photo); } catch (e) { url = null; }
  const decoded = !!url && await preloadPhoto(url);
  if (isStale() || breakHasPlayer()) return;
  // A missing or unreadable photo is skipped: the previous one stays up for its turn.
  if (decoded) showSlideshowPhoto(url);
  else console.warn(`[slideshow] CH${ch.number} could not show ${frame.photo}`);
  if (decoded || slideshowPhotoShowing()) hideNoSignal();
  markStaticReady();
  if (opts.fadeInOnReady) fadeInPlayer();
  else player.classList.remove('screen-fade-out');
  // Keep the music on the schedule's position (loads the next track if one is due).
  syncSlideshowMusic(ch, pos, isStale);
  // Time left on this photo, in air time (a fitted program can run at a rate),
  // never past the end of the slideshow's own airing.
  const rate = playbackRateOf(pos) || 1;
  const fileLeftMs = Math.max(0, (file.duration - pos.offset) * 1000);
  const waitMs = Math.min((frame.remainingS / rate) * 1000, fileLeftMs);
  clearTimeout(S.slideshowTimer);
  // Re-resolved on each tick: S.config can be replaced wholesale (host resync/undo), leaving ch stale.
  S.slideshowTimer = setTimeout(() => { showSlideshowFrame(getChannel(ch.number) || ch, isStale); }, Math.max(50, waitMs + 30));
}

/**
 * Handles a file's own 'ended' event by finishing any credits squeeze and re-checking break state.
 *
 * A show just ended — re-check break state (a pre/post/both-timed break, or
 * any other type whose window happens to start right here) before falling
 * through to the next piece of content. Routed through the same
 * checkBreakState() the boundary timer uses so both triggers agree.
 * @param {object} ch The channel config whose content ended.
 */
function handleContentEnded(ch) {
  if (!S.isPoweredOn) return;
  // Before anything else - if credits speedup was running for the file that
  // just ended, it finished for real (this IS the file's own 'ended' event,
  // just fired earlier than the pure schedule expected) - credit the time
  // saved back so computeLiveContentPosition's schedule position catches up
  // to what actually aired, then clear the squeeze visual/audio state.
  finishCreditsSpeedupIfActive();
  checkBreakState(ch, { contentJustEnded: true });
}

/**
 * Runs the full tune sequence for a channel number: tune gates, resetting the previous
 * channel's timers and overlays, plugin channels, broadcast hours, then break state or
 * content and the channel banner. Does nothing while Setup is open.
 * @param {number} number The channel number to tune.
 * @param {object} [opts] Tune options.
 * @param {boolean} [opts.silent] Skip the channel-change static burst (used for re-tunes).
 * @param {string[]} [opts.bypassGateIds] Tune gate ids to skip, such as 'pin-lock' after a correct PIN.
 * @param {boolean} [opts.sharedSync] The tune came from a shared session, so it is not re-broadcast.
 * @returns {Promise<void>}
 */
export async function tuneToChannel(number, opts) {
  opts = opts || {};
  window.tuneToChannel = tuneToChannel;
  // Setup covers the TV: tuning now would start audio/video behind it. Callers that mean to
  // preview (AIR CHECK, ON AIR, overlay editors) call showTvScreen() first.
  if (S.isSetupOpen) return;
  S.playbackSeq++;
  // playChannelLive normally sets this itself, but a break preempting
  // content below means this tune may never reach it — set it here too so
  // the tuneTimingEnabled() diagnostics below always measure from this
  // tune's own start, not a stale value left over from the previous one.
  window.__tuneT0 = performance.now();
  const bypassGateIds = opts.bypassGateIds || [];
  for (const gate of tuneGateEntries()) {
    if (bypassGateIds.includes(gate.id)) continue;
    if (gate.isBlocked(number)) {
      gate.onBlocked(number);
      return;
    }
  }
  playChannelClickSound();
  // A hidden channel (setup-channels.js's HIDE FROM TUNING toggle) is
  // treated as if `number` were never configured at all — same NO SIGNAL
  // fallback every branch below already takes for an unknown number, not a
  // separate blocked/gated state. This is the one place that needs to know
  // about ch.hidden for direct/explicit tunes (a typed number, a quick-tap
  // button, a deep link) — filteredChannels()/changeChannel/
  // changeFavoriteChannel (channels.js, playback.js) already keep hidden
  // channels out of the guide and channel-surfing, so this is only ever
  // reached by something bypassing those.
  const rawCh = getChannel(number);
  const ch = (rawCh && (rawCh.hidden || isHiddenForProfile(rawCh.number))) ? null : rawCh;
  const prevNumber = S.currentNumber;
  if (prevNumber != null && prevNumber !== number) S.previousNumber = prevNumber;
  S.currentNumber = number;
  noteRecentChannel(number);
  applyTuneVolume(number);
  if (!opts.sharedSync) syncSharedTune(number);
  window.applyTheme?.();
  applyChannelIdentity(ch);
  // Universal remote's "NOW WATCHING" readout (and full status snapshot,
  // see pushRemoteState) — one call here covers every path below (virtual
  // channel, no signal, coming soon, sign-off, normal playback) instead of
  // scattering a push at each branch's return.
  pushRemoteState();
  clearTimeout(S.breakTimer);
  clearTimeout(S.blockBoundaryTimer);
  clearTimeout(S.broadcastHoursTimer);
  cancelUpNextBar();
  resetCreditsSpeedup();
  cancelAllInterrupts();
  resetActiveBreakState();
  S.awaitingBumperEnd = false;
  S.breakOverrunSince = null;
  triviaCardEl.classList.add('hidden');
  // The local-avail / sponsor card is a break card too; a tune or time-machine exit mid-break must not leave it on screen.
  if (localAvailCardEl) localAvailCardEl.classList.add('hidden');
  if (fitSlotCardEl) fitSlotCardEl.classList.add('hidden');
  clearTimeout(S.fitRateTimer);
  clearTimeout(S.fitCutTimer);
  hideStationId();
  crtToggleFlash.classList.remove('show');
  // Every start-of-program corner card flashes for 16 s on a timer; tuning away must drop them too, or the
  // old channel's NEW EPISODE/REPEAT bug (etc.) sits on top of whatever is tuned next.
  [ratingBugEl, episodeStatusBugEl, capabilityBadgeEl, formatDisclaimerCardEl, contentAdvisoryCardEl, movieRatingCardEl]
    .forEach((el) => el && el.classList.remove('show'));
  dynamicBumperTextEl.classList.add('hidden');
  hideDynamicOverlay();
  hideTrackCard();
  testPatternCanvasEl.classList.add('hidden');
  stopSignOffTone();
  hideNoSignal();
  guideOverlay.classList.add('hidden');
  if (S.endedHandler) { player.removeEventListener('ended', S.endedHandler); S.endedHandler = null; }
  if (S.errorHandler) { player.removeEventListener('error', S.errorHandler); S.errorHandler = null; }
  if (S.metaHandler) { player.removeEventListener('loadedmetadata', S.metaHandler); S.metaHandler = null; }
  player.pause();
  player.loop = false;
  clearSlideshow();
  // Reset here so a themed block's colors never bleed into a channel that
  // doesn't reach playChannelLive this tune (virtual channel, no signal,
  // coming soon, sign-off) — playChannelLive re-applies the right theme
  // for any tune that does play content.
  applyBlockTheme(null);
  applyVhsQuality(null);
  // AUTO aspect/resolution's real-video-size signal (display-mode.js) must
  // never trust a lingering PREVIOUS channel's videoWidth/videoHeight as if
  // they belonged to this new tune — reset here, confirmed again (set to
  // this tune's own ch.number) only once ITS OWN loadedmetadata actually
  // fires, same reset-then-reapply discipline as the calls just above.
  S.currentPlayerChannelNumber = null;
  // Same reset-then-reclaim discipline for the drift watchdog's content
  // claim: every branch below that doesn't reach playChannelLive (virtual
  // channel, no signal, coming soon, sign-off, blocked) must leave no stale
  // claim behind for the watchdog to act on.
  S.liveContentPath = null;
  S.liveContentChannel = null;
  // Display mode is channel-scoped too, including virtual plugin channels.
  // Apply it before any branch below can return: plugin channels never enter
  // playChannelLive(), which is where regular channels used to pick up their
  // aspect/resolution override, so they otherwise retained the previous
  // channel's frame indefinitely. The later playChannelLive() call remains
  // useful for regular channels because metadata can refine AUTO detection.
  applyDisplayMode();
  // Display mode changes #display-frame geometry, so reset the bezel only
  // after the new channel-scoped frame has been applied.
  applyTvBezel(0, 0); // 0,0 reads as "unknown" (see applyTvBezel) — resets #player/bezel to default
  applyVolume();
  player.classList.remove('screen-fade-out');
  // Surfing keeps the time offset (so you can see what else was on at
  // that moment) but always drops out of shuttle back into play.
  stopShuttle();
  S.shuttlePreviewPath = null;
  hideVirtualChannels();

  const se = S.config.staticEffect;
  if (!opts.silent && isEnabledByDefault(se)) {
    const durationMs = se && se.durationMs != null ? se.durationMs : 150;
    if (durationMs > 0) {
      const activeBlock = ch && !isVirtualChannel(number) ? resolveActiveSource(ch, viewNow()).block : null;
      // Color comes from whichever plugin registered this channel number
      // (getVirtualBadge, virtual.js), not a hardcoded per-channel map here —
      // core has no business knowing which specific plugins exist or what
      // color each one picked for itself.
      const tint = (activeBlock && activeBlock.theme && activeBlock.theme.staticTint)
        || (ch && ch.broadcastIdentity && ch.broadcastIdentity.staticTint)
        || (isVirtualChannel(number) ? getVirtualBadge(number).bg : undefined);
      showStaticBurst(durationMs, tint);
    }
  }

  if (isVirtualChannel(number)) {
    markStaticReady(); // virtual channels have their own playback path, not gated by playChannelLive's frame watchdog
    S.config.lastChannel = number;
    commitInPlace({ type: 'settings.set', path: ['lastChannel'], value: number }, { skipUndo: true });
    updateLogoBug(null);
    window.applyTickerState?.();
    // The virtual channels have no schedule to shuttle through.
    if (S.timeMachineOn) exitTimeMachine();
    showVirtualChannel(number);
    showGuideOverlay(number, null);
    return;
  }

  if (!ch) {
    markStaticReady();
    clearPlayerToBlank();
    updateLogoBug(null);
    window.applyTickerState?.();
    const tp = S.config.testPattern;
    if (isEnabledByDefault(tp)) {
      runCoreHooks('draw-test-pattern');
      testPatternCanvasEl.classList.remove('hidden');
    }
    const copy = genericNoSignalCopy(number);
    showNoSignal(copy.title, copy.message);
    showGuideOverlay(number, null);
    return;
  }

  S.config.lastChannel = number;
  commitInPlace({ type: 'settings.set', path: ['lastChannel'], value: number }, { skipUndo: true });

  updateLogoBug(ch);
  // ch.tickerContent (per-channel override, null = inherit) — re-evaluate on
  // every tune, same as updateLogoBug just above, so a channel-specific
  // crawl message/speed/on-off state takes effect immediately.
  window.applyTickerState?.();

  // A channel deliberately marked not-subscribed — checked before every
  // other content/schedule branch below since it overrides them entirely,
  // same as the broadcastHours gate just after it. Simpler sibling to the
  // scrambled PPV gag: no video treatment, just a static "please call your
  // cable company" card, for a channel the user wants blocked outright.
  if (ch.notSubscribed) {
    markStaticReady();
    clearPlayerToBlank();
    showBlockedCard(ch);
    showGuideOverlay(number, ch);
    return;
  }

  // A whole-channel, block-independent "off the air" window (see
  // isWithinBroadcastHours, schedule.js) — checked before the coming-soon/
  // content checks below since it overrides them entirely: a channel with a
  // full schedule still shows nothing outside its broadcast day.
  if (ch.broadcastHours && ch.broadcastHours.enabled && !isWithinBroadcastHours(ch, viewNow())) {
    markStaticReady();
    clearPlayerToBlank();
    // Off the air: the sign-off card, or the test pattern all night (BROADCAST HOURS › off the air).
    if (ch.broadcastHours.offAir === 'testPattern') {
      runCoreHooks('draw-test-pattern');
      testPatternCanvasEl.classList.remove('hidden');
    } else {
      showSignOffCard(ch);
    }
    showGuideOverlay(number, ch);
    scheduleBroadcastHoursRetune(ch);
    return;
  }

  // A channel the user has named/reserved but hasn't pointed at any content
  // yet — reuses the no-signal overlay with distinct copy instead of the
  // generic "NO SIGNAL" card, and skips all the playback scheduling below
  // since there's nothing to schedule. Clears the player the same way the
  // sign-off branch above does — .no-signal has no background of its own
  // (by design, so the static-canvas noise shows through behind its text on
  // every other no-signal variant), so without this the previous channel's
  // last decoded frame just sits there frozen underneath the COMING SOON
  // text instead of the static that's supposed to be there.
  if (!ch.files || ch.files.length === 0) {
    markStaticReady();
    clearPlayerToBlank();
    // Same test-pattern treatment as the !ch ("NO SIGNAL") branch above —
    // an empty channel is conceptually the same "nothing to show" state,
    // just with a name/number already reserved for it.
    const tp = S.config.testPattern;
    if (isEnabledByDefault(tp)) {
      runCoreHooks('draw-test-pattern');
      testPatternCanvasEl.classList.remove('hidden');
    }
    const copy = channelNoSignalCopy(ch, 'COMING SOON', `CH {channel} — ${ch.name ? ch.name.toUpperCase() : 'NEW CHANNEL'}`);
    showNoSignal(copy.title, copy.message, 'comingsoon');
    showGuideOverlay(number, ch);
    return;
  }

  // Not a bare playChannelLive(ch) followed by checkBreakState(ch): the
  // instant being tuned to (including a time-machine guide jump straight to
  // a program's start, jumpToGuideEntry/guide.js) can be exactly where a
  // 'pre'/'both' bumpIn is anchored (resolveBreakAt, interstitials.js).
  // Awaiting playChannelLive first meant the movie/show had already started
  // loading and playing by the time checkBreakState got a chance to decide
  // a bumper was due — the same "plays shortly after content starts instead
  // of before it" symptom scheduleBlockBoundaryRetune above used to have.
  // checkBreakState with contentJustEnded makes the break-or-content call
  // BEFORE anything touches `player`: it starts the bumper directly if one's
  // due (interrupting types never call playChannelLive at all), or falls
  // through to playChannelLive itself otherwise — see its own opts.contentJustEnded
  // branches.
  checkBreakState(ch, { contentJustEnded: true });
  if (tuneTimingEnabled()) console.log(`[tune] CH${number} checkBreakState done +${(performance.now() - window.__tuneT0).toFixed(0)}ms`);
  triggerDynamicOverlays(ch, 'tuneIn');
  showGuideOverlay(number, ch);
  scheduleBlockBoundaryRetune(ch);
  if (tuneTimingEnabled()) console.log(`[tune] CH${number} scheduleBlockBoundaryRetune done +${(performance.now() - window.__tuneT0).toFixed(0)}ms`);
  scheduleBroadcastHoursRetune(ch);
  scheduleAllInterrupts();
  if (S.timeMachineOn) updateVcrOsd();
  updateTimeShiftBadge();
}

/**
 * Re-tunes exactly when the broadcast-hours gate flips — sign-off (going
 * off the air mid-content) and sign-on (coming back) are both just "run
 * tuneToChannel again," so one retune driven by nextBroadcastHoursBoundary
 * handles both directions instead of needing separate mechanisms.
 * @param {object} ch The channel config on screen.
 */
export function scheduleBroadcastHoursRetune(ch) {
  clearTimeout(S.broadcastHoursTimer);
  if (!ch.broadcastHours || !ch.broadcastHours.enabled) return;
  const boundary = nextBroadcastHoursBoundary(ch, viewNow());
  if (!isFinite(boundary)) return;
  S.broadcastHoursTimer = setTimeout(() => {
    if (S.currentNumber !== ch.number || !canPlay()) return;
    tuneToChannel(ch.number, { silent: true });
  }, Math.max(0, boundary - viewNow()) + 500);
}

/**
 * Arms a timer for the channel's next schedule-source boundary (a block starting or ending)
 * that re-checks break state there and re-arms itself.
 * @param {object} ch The channel config on screen.
 */
export function scheduleBlockBoundaryRetune(ch) {
  clearTimeout(S.blockBoundaryTimer);
  const boundary = nextSourceBoundary(ch, viewNow());
  if (!isFinite(boundary)) return;
  // Captured now (before the boundary) so the timer callback below has
  // something to diff the post-boundary block identity against — see the
  // dayparting-chime comment inside the callback.
  const beforeSource = resolveActiveSource(ch, viewNow());
  const beforeBlockId = beforeSource && beforeSource.block && beforeSource.block.id;
  // nextSourceBoundary can look ~35 days out; setTimeout treats any delay past
  // 2^31-1 ms (~24.8 days) as ~0, which retuned the channel in a hot loop.
  // Wait out a far boundary in capped hops, then re-arm.
  const delayMs = Math.max(0, boundary - viewNow()) + 500;
  if (delayMs > 2147483647) {
    S.blockBoundaryTimer = setTimeout(() => {
      if (S.currentNumber === ch.number && canPlay()) scheduleBlockBoundaryRetune(ch);
    }, 2147483647);
    return;
  }
  S.blockBoundaryTimer = setTimeout(() => {
    if (S.currentNumber !== ch.number || !canPlay()) return;
    // S.config may have been replaced wholesale since this was armed.
    ch = getChannel(ch.number) || ch;
    // Dayparting transition chime — a short sting when the schedule crosses
    // into a genuinely DIFFERENT block (morning cartoons -> primetime),
    // not on a daily/weekly block's own re-airing of itself the next day
    // (resolveActiveSource's `key` changes on every daily occurrence, but
    // `.block.id` only changes when a different block actually takes over
    // — see resolveActiveSource's own key-suffix comment, schedule.js).
    // Opt-in (box-wide off by default) since it's a new ambient sound;
    // ch.hideDaypartChime lets one channel opt back out even when it's on.
    if (S.config.display && S.config.display.daypartChimeEnabled && !ch.hideDaypartChime) {
      const afterSource = resolveActiveSource(ch, viewNow());
      const afterBlockId = afterSource && afterSource.block && afterSource.block.id;
      if (beforeBlockId !== afterBlockId) playDaypartChime();
    }
    // Not a bare playChannelLive(ch): a block boundary is exactly where a
    // 'pre'/'both' bumpIn (resolveBreakAt, interstitials.js) is anchored
    // too (same bs.fileStartMs), and this timer previously raced the
    // separate break-boundary timer (scheduleNextBreak) for who gets to
    // touch `player` first. When this one won, the new block's content
    // started playing for a beat before the break timer caught up and cut
    // over — a bumper that's supposed to play BEFORE a movie instead
    // appeared shortly after it started. checkBreakState with
    // contentJustEnded makes this timer defer to the same break-or-content
    // decision every other boundary already goes through, so the bumper
    // (if due) takes the screen first and content only starts when nothing
    // is due — and it re-arms scheduleNextBreak itself, so no separate call
    // is needed here.
    checkBreakState(ch, { contentJustEnded: true });
    scheduleBlockBoundaryRetune(ch);
  }, delayMs);
}

/**
 * Tunes to the next or previous channel in the surfable lineup (plugin channels plus visible channels).
 * @param {number} direction +1 for up, -1 for down.
 */
export function changeChannel(direction) {
  const numbers = virtualChannelNumbers()
    .concat(sortedChannels().filter((c) => !c.hidden && !isHiddenForProfile(c.number)).map((c) => c.number))
    .sort((a, b) => a - b);
  if (numbers.length === 0) return;
  let idx = numbers.indexOf(S.currentNumber);
  if (idx === -1) idx = 0;
  else idx = (idx + direction + numbers.length) % numbers.length;
  tuneToChannel(numbers[idx]);
}

// ---------- Channel SCAN ----------
// The SCAN button off a real cable box: hold on each channel for a few
// seconds, then move on, until something is worth stopping for. Built on
// changeChannel rather than its own walk of the lineup so hidden channels,
// plugin channels, and tune gates all behave exactly as they do when
// surfing by hand.
//
// Real time, not viewNow(): the dwell is how long a person looks at the
// screen, which has nothing to do with what the schedule thinks the time is
// — a time-machine session scanning at ×7200 would otherwise flip channels
// faster than they could load. Stopped by literally any other input, which
// app.js arranges by calling stopChannelScan() from the keydown handler.
const DEFAULT_SCAN_DWELL_S = 8;
/**
 * Returns how long SCAN stays on each channel, from `controls.scanDwellSec` clamped to 2-60 s.
 * @returns {number} Dwell time in milliseconds.
 */
function scanDwellMs() {
  const s = settingNumber(S.config.controls && S.config.controls.scanDwellSec);
  return (s != null ? Math.min(60, Math.max(2, s)) : DEFAULT_SCAN_DWELL_S) * 1000;
}

/**
 * Reports whether a channel scan is running.
 * @returns {boolean} True while SCAN is active.
 */
export function isChannelScanning() {
  return S.scanTimer != null;
}

/**
 * Stops a running channel scan.
 * @param {object} [opts={}] Stop options.
 * @param {boolean} [opts.silent=false] Skip showing the channel banner.
 * @returns {boolean} True if a scan was running.
 */
export function stopChannelScan({ silent = false } = {}) {
  if (S.scanTimer == null) return false;
  clearInterval(S.scanTimer);
  S.scanTimer = null;
  if (!silent) showGuideOverlay(S.currentNumber, getChannel(S.currentNumber));
  return true;
}

/**
 * Starts SCAN (moving one channel up at once, then every dwell) or stops it if it is running.
 * @returns {boolean} True when a scan started, false when one was stopped.
 */
export function toggleChannelScan() {
  if (stopChannelScan()) return false;
  // Moving immediately makes the key feel like it did something; waiting a
  // full dwell first reads as the key having been ignored.
  changeChannel(1);
  showGuideOverlay(S.currentNumber, getChannel(S.currentNumber));
  S.scanTimer = setInterval(() => {
    if (!S.isPoweredOn || S.isSetupOpen) { stopChannelScan({ silent: true }); return; }
    changeChannel(1);
    showGuideOverlay(S.currentNumber, getChannel(S.currentNumber));
  }, scanDwellMs());
  return true;
}

/**
 * Jumps between only the channels marked as favorites — a no-op (not a
 * fallback to the full channel list) when none are set, since silently
 * surfing everything would defeat the point of a dedicated favorites key.
 * @param {number} direction +1 for the next favorite, -1 for the previous one.
 */
export function changeFavoriteChannel(direction) {
  const favs = sortedChannels().filter((c) => isFavorite(c.number) && !c.hidden && !isHiddenForProfile(c.number)).map((c) => c.number);
  if (favs.length === 0) return;
  let idx = favs.indexOf(S.currentNumber);
  if (idx === -1) idx = 0;
  else idx = (idx + direction + favs.length) % favs.length;
  tuneToChannel(favs[idx]);
}

/**
 * Real-remote-style "LAST" button: jumps back to whatever channel you were
 * on before the current one. Pressing it twice returns you to where you
 * started, same as a real cable box.
 */
export function jumpToLastChannel() {
  if (S.previousNumber == null) return;
  tuneToChannel(S.previousNumber);
}

window.tuneToChannel = tuneToChannel;
