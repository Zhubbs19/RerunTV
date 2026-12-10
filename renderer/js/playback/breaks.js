// The ad-break state machine — deciding when a commercial/station-ID/trivia/
// up-next/preemption/sign-off-or-on window is due (checkBreakState, the
// single unified boundary timer scheduleNextBreak re-arms), entering and
// leaving one (startBreak/endBreak), the "up next" promo bar and per-file
// content-advisory cues that ride alongside normal content playback
// (scheduleUpNextBar/cancelUpNextBar, scheduleContentAdvisoryCues), the
// dynamic-bumper text template resolver (renderDynamicText, plus its
// computeNextTitle/computeDaysUntil/computeEpisodesUntilWrap helpers), and
// the fade-to-black transition helpers used on nearly every cut into or out
// of a break (fadeOutPlayer/fadeInPlayer) — these live here rather than in
// playback-core.js because the break machine is by far their heaviest user.
// Split out of the former monolithic playback.js alongside playback-core.js
// (tune/source resolution) and playback-broadcast-fx.js (static/no-signal
// rendering, credits speedup, and every on-screen bug overlay) — see those
// files' own header comments.
import { playConfiguredSound, startSignOffTone, stopSignOffTone } from '../core/audio.js';
import { endOfBreakRun, entryWaitMs, nextBreakBoundary, resolveBreakAt } from '../core/interstitials.js';
import { clearDynamicOverlaysForBreak, triggerDynamicOverlays } from './dynamic-overlays.js';
import { hideTrackCard } from './track-card.js';
import {
  capabilityBadgeEl, contentAdvisoryCardEl, crtToggleFlash, dynamicBumperTextEl, episodeStatusBugEl, formatDisclaimerCardEl,
  fitSlotCardEl, fitSlotHeaderEl, fitSlotTextEl, guideGrid, localAvailCardEl, localAvailTextEl, logoBugEl, movieRatingCardEl, player, ratingBugEl,
  testPatternCanvasEl, triviaCardEl, triviaTextEl, upNextBarEl, upNextTitleEl,
} from '../core/dom.js';
import { applyDisplayMode, cacheVideoSize } from '../display/mode.js';
import { applyTvBezel, applyVolume, flashMessage } from './power.js';
import { runCoreHooks } from '../plugin/host.js';
import {
  computeSourcePosition, fillDayCounters, nextBlockStartMs, nextSourceBoundary, resolveActiveSource,
} from '../core/schedule.js';
import { S, viewNow, canPlay, breakHasPlayer } from '../core/state.js';
import { daypartValue } from '../core/dayparts.js';
import { programAfter } from '../core/schedule-query.js';
import { autoHideAfter, formatClock, getDisplayTitle } from '../core/util.js';
import { getChannel } from '../core/channels.js';
import { overrideValue, settingById } from '../core/settings-registry.js';
import { playChannelLive } from './core.js';
import { timeMachineGoTo, updateTimeShiftBadge } from './timemachine.js';
import { flashContentAdvisory, flashLocalAvailCut, resetCreditsSpeedup, updateLogoBug } from './broadcast-fx.js';
import { clearSlideshow } from './slideshow.js';
import { hideStationId, showGeneratedBumper, showSignOffMessage, showStationId } from './station-ident.js';

/**
 * Scoped by channel number — two channels can otherwise resolve identical
 * (type, windowStart) pairs, most reliably right after using a channel's own
 * DUPLICATE action (setup-channels.js), which deep-clones ch.anchor verbatim
 * along with its commercials/flow config: the clone's break windows then land
 * at the exact same timestamps as the original. Without the channel number
 * here, watching a break through to completion on one channel would mark the
 * other's identical window "already completed" too, silently skipping it.
 * @param {object} ch The channel config.
 * @param {object} resolved A `resolveBreakAt` result.
 * @returns {string} The break key.
 */
function breakKeyFor(ch, resolved) {
  return `${ch.number}:${resolved.type}:${resolved.windowStart}`;
}

// completedBreakKeys is reset to null on any time-machine jump (see
// shuttlePlay in timemachine.js) — it only ever accumulates during
// uninterrupted live playback, but on a box left running for weeks that's
// still one new entry per completed break window, forever. Set iteration
// order is insertion order, and breaks complete in chronological order
// during live play, so trimming from the front reliably drops the oldest
// entries first without needing to parse a timestamp back out of each key.
const COMPLETED_BREAK_KEYS_MAX = 500;
/**
 * Records a break window as watched through, keeping the set bounded.
 * @param {string} key The break key.
 */
function markBreakCompleted(key) {
  S.completedBreakKeys = S.completedBreakKeys || new Set();
  S.completedBreakKeys.add(key);
  if (S.completedBreakKeys.size > COMPLETED_BREAK_KEYS_MAX) {
    S.completedBreakKeys.delete(S.completedBreakKeys.values().next().value);
  }
}

/**
 * Clears the three fields that track "is a break currently on screen, and
 * what kind" — the shared core of a reset every power-off, channel-tune,
 * and shuttle-start needs to do before deciding what (if anything) plays
 * next. endBreak/tuneToChannel below additionally clear a couple of
 * break-*timing*-specific fields (awaitingBumperEnd, breakOverrunSince) of
 * their own right after calling this — this only covers the subset every
 * caller, including the ones outside this file (power.js, timemachine.js,
 * app.js), needs identically.
 */
export function resetActiveBreakState() {
  S.activeBreakKey = null;
  S.activeBreakInterruptsContent = false;
  S.activeBreakKind = null;
  S.activeBreakFit = false;
  S.activeBreakPlanned = false;
}

/**
 * One unified boundary timer drives every break type (commercial/channelId/
 * trivia/upNext) — replaces the old three independent setTimeout-interval
 * systems. Re-arms at exactly the next instant resolveBreakAt's result would
 * change, so live playback and the time-machine preview (timemachine.js)
 * always agree on what's airing at any given moment, past or future.
 * @param {object} ch The channel config.
 */
export function scheduleNextBreak(ch) {
  clearTimeout(S.breakTimer);
  const boundary = nextBreakBoundary(ch, viewNow());
  if (!isFinite(boundary)) return;
  // Re-resolve at fire time: S.config can be replaced wholesale after arming.
  S.breakTimer = setTimeout(() => checkBreakState(getChannel(ch.number) || ch), Math.max(0, boundary - viewNow()) + 1);
}

/**
 * The single decision point for "what should be showing right now, break or
 * content" — called from the boundary timer, from handleContentEnded (a
 * natural video end lands on the same instant a pre/post/both break would),
 * from a bumper's own early end/error, and from every "resume live playback"
 * entry point (tuneToChannel, time-machine shuttlePlay/returnToLive, powerOn)
 * so tuning/returning into an already-in-progress break shows it immediately
 * instead of waiting for the next scheduled check. opts.contentJustEnded
 * tells it to fall through to playChannelLive when nothing's due, since
 * otherwise nothing else would advance content to the next file.
 * @param {object} ch The channel config.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.contentJustEnded] The call comes from content's own `ended` event.
 */
export function checkBreakState(ch, opts) {
  opts = opts || {};
  if (!canPlay() || S.currentNumber !== ch.number) return;
  if (S.easActive || !guideGrid.classList.contains('hidden')) {
    // Don't interrupt EAS or the open guide — check again shortly rather
    // than dropping the break entirely (same policy the old per-system
    // timers used).
    clearTimeout(S.breakTimer);
    S.breakTimer = setTimeout(() => checkBreakState(ch, opts), 5000);
    return;
  }
  const resolved = resolveBreakAt(ch, viewNow());
  if (resolved) {
    const key = breakKeyFor(ch, resolved);
    if (S.completedBreakKeys && S.completedBreakKeys.has(key) && S.activeBreakKey !== key) {
      if (S.activeBreakKey) endBreak(ch);
      // Same "content actually stopped and nothing else is going to restart
      // it" case as the isTextOnlyChannelId one below — this resolved break
      // is being treated as a no-op (already completed), so it must not
      // swallow a genuine content-ended tick either.
      else if (opts.contentJustEnded) playChannelLive(ch);
      scheduleNextBreak(ch);
      return;
    }
    if (S.activeBreakKey !== key) {
      // If a commercial video bumper is currently playing, let it finish playing
      // to its natural 'ended' event instead of cutting it off mid-stream when a
      // boundary timer ticks!
      if (S.awaitingBumperEnd) {
        if (!S.breakOverrunSince) S.breakOverrunSince = viewNow();
        if (viewNow() - S.breakOverrunSince < BUMPER_OVERRUN_GRACE_MS) {
          S.breakTimer = setTimeout(() => checkBreakState(ch, opts), 500);
          return;
        }
      }
      // Same preemption exception as endBreak below — a break-to-break
      // transition straight out of a preemption must not credit its time
      // back either.
      if (S.activeBreakKey && S.activeBreakInterruptsContent && S.activeBreakKind !== 'preemption' && !S.activeBreakFit) {
        S.contentLostMs += viewNow() - S.breakEnteredAtMs;
      }
      startBreak(ch, resolved, key);
      // startBreak leaves `player` completely untouched for a non-interrupting
      // break (currently only the text-only "YOU'RE WATCHING <channel>"
      // station-ID bar) — it assumes content is already playing underneath
      // and just overlays a bar on top of it. That assumption breaks when
      // this break happens to resolve at the exact instant content's own
      // 'ended' event fired (opts.contentJustEnded): the video is sitting
      // stopped on its last frame, not actually still playing, and since a
      // non-interrupting break never sets S.activeBreakInterruptsContent,
      // endBreak's shouldResume is false when this bar's window ends —
      // nothing was ever going to call playChannelLive again, leaving the
      // channel frozen indefinitely. Advance content now, underneath the
      // bar, exactly as a plain content-ended tick with no break at all
      // would have.
      if (opts.contentJustEnded && !S.activeBreakInterruptsContent) playChannelLive(ch);
    } else if (opts.contentJustEnded && !S.activeBreakInterruptsContent) {
      // Same frozen-player case as startBreak's own contentJustEnded check
      // above, but for a non-interrupting break that was ALREADY active
      // (S.activeBreakKey === key, so the `if` above never ran) when
      // content's 'ended' event happened to fire independently — e.g. the
      // station-ID bar started a few seconds before this file's natural
      // end, not at the same instant. Nothing in the branch above runs for
      // an unchanged break, so this tick would otherwise be silently
      // swallowed and the channel left frozen exactly like before that fix.
      playChannelLive(ch);
    }
  } else if (S.activeBreakKey) {
    if (S.awaitingBumperEnd) {
      // The scheduled windowEnd passed but the bumper's own 'ended'/'error'
      // hasn't fired — its probed duration (captured once when the file was
      // added, see probeDuration/setup-util.js) ran short of the real file.
      // Keep deferring to the real event instead of cutting the clip off
      // mid-play, bounded so a stuck/broken file can't hang the break
      // forever.
      if (!S.breakOverrunSince) S.breakOverrunSince = viewNow();
      if (viewNow() - S.breakOverrunSince < BUMPER_OVERRUN_GRACE_MS) {
        S.breakTimer = setTimeout(() => checkBreakState(ch, opts), 500);
        return;
      }
    }
    S.breakOverrunSince = null;
    endBreak(ch);
  } else if (opts.contentJustEnded) {
    playChannelLive(ch);
  }
  scheduleNextBreak(ch);
}

const BREAK_LABELS = {
  commercial: 'COMMERCIAL BREAK', upNext: 'UP NEXT', channelId: 'STATION ID',
  adBreakIn: 'COMMERCIAL BREAK', adBreakOut: 'AND NOW, BACK TO THE SHOW',
  signOff: 'SIGNING OFF', signOn: 'SIGNING ON', promo: 'COMING SOON', premiereJingle: 'PREMIERING NOW',
  preemption: 'SPECIAL REPORT',
  sweepsPromo: 'A SPECIAL EVENT',
  localAvail: 'STATION MESSAGE',
};

// Fade-to-black around a break bumper cut (entering or leaving) — resolves
// once the CSS opacity transition has had time to run, so callers can await
// it before swapping player.src and cutting over. These are the fallback
// durations used whenever a call site has no specific pool entry to read
// fadeOutMs/fadeInMs from (endBreak's own fade back to content, ordinary
// content-to-content cuts) — matches tv.css's own fallback transition-
// duration, so behavior is unchanged for anyone who never touches the new
// per-entry fields (setup-interstitials.js).
/**
 * Whether the logo bug steps aside for breaks on this channel: its own choice
 * (true hides, 'show' keeps it up) over the box-wide one; unset inherits. An
 * old `false` from when this was a plain checkbox means "not asked", so it
 * inherits too.
 * @param {object} ch The channel config.
 * @returns {boolean} True when the logo bug hides during breaks.
 */
export function logoBugHidesOnBreakFor(ch) {
  // The daypart on now can set it (docs/design/20 C5): the channel's for that daypart first.
  const where = { ch, config: S.config, atMs: viewNow() };
  const own = daypartValue('logo-hide-breaks', where, 'channel');
  if (own !== undefined && own !== '') return !!own;
  if (ch.logoBugHidesOnBreak === 'show') return false;
  if (ch.logoBugHidesOnBreak === true) return true;
  const box = daypartValue('logo-hide-breaks', where, 'box');
  if (box !== undefined && box !== '') return !!box;
  return !!(S.config.display && S.config.display.logoBugHideOnBreaks);
}

const DEFAULT_FADE_OUT_MS = 180;
const DEFAULT_FADE_IN_MS = 220;
/**
 * "Fade into and out of breaks" (commercials.breakFadeMs, 0-1000): one length
 * for both directions; unset keeps the 180/220 ms pair. A channel or the block
 * airing can set its own (PROGRAMMING › AD BREAKS), and an entry's own FADE IN / FADE OUT
 * still win.
 * @param {number} fallback The fade to use when nothing sets one, in ms.
 * @param {?object} [ch] The channel the break is on.
 * @returns {number} The fade length in ms.
 */
function breakFadeMs(fallback, ch) {
  const entry = settingById('break-fade-ms');
  let block;
  try { block = ch ? resolveActiveSource(ch, viewNow()).block : null; } catch (e) { block = null; }
  const own = overrideValue(entry, block, 'block') ?? overrideValue(entry, ch, 'channel');
  const raw = own !== undefined ? own : S.config.commercials && S.config.commercials.breakFadeMs;
  const v = Number(raw);
  return raw !== undefined && raw !== null && raw !== '' && Number.isFinite(v) && v >= 0 ? Math.min(1000, v) : fallback;
}
// How long checkBreakState will keep deferring a boundary-timer cutoff for a
// real-file bumper whose probed duration undershot its actual length, before
// giving up and cutting it anyway (see S.awaitingBumperEnd above).
const BUMPER_OVERRUN_GRACE_MS = 8000;
/**
 * Fades the player to black.
 * @param {number} [ms=DEFAULT_FADE_OUT_MS] The fade length.
 * @returns {Promise<void>} Resolves when the fade has had time to finish.
 */
export function fadeOutPlayer(ms = DEFAULT_FADE_OUT_MS) {
  return new Promise((resolve) => {
    // Inline style wins over tv.css's class-based transition-duration,
    // letting a per-entry fadeOutMs (startBreak) override the fallback
    // without needing a matching CSS rule per possible value.
    player.style.transitionDuration = `${ms}ms`;
    player.classList.add('screen-fade-out');
    setTimeout(resolve, ms);
  });
}
/**
 * Fades the player back in from black.
 * @param {number} [ms=DEFAULT_FADE_IN_MS] The fade length.
 */
export function fadeInPlayer(ms = DEFAULT_FADE_IN_MS) {
  player.style.transitionDuration = `${ms}ms`;
  requestAnimationFrame(() => player.classList.remove('screen-fade-out'));
}

const DAY_MS = 86400000;

/**
 * Returns the title of the file after the one airing now on a channel.
 * @param {object} ch The channel config.
 * @returns {string} The title, or empty when nothing is airing.
 */
export function computeNextTitle(ch) {
  // What really airs next, across a grid slot's or a block's end (core/schedule-query.js).
  try {
    const next = programAfter(ch, viewNow());
    if (next && next.file) return nextTitleOf(next.file);
  } catch (e) { /* fall back to the source's own next file */ }
  const source = resolveActiveSource(ch, viewNow());
  const pos = computeSourcePosition(source, viewNow());
  if (!pos || !pos.files.length) return '';
  const nextFile = pos.files[(pos.fileIndex + 1) % pos.files.length];
  return getDisplayTitle(nextFile);
}

/**
 * A next program's title as the up-next card and the credits panel say it, with NEW for a grid airing's
 * first time round.
 * @param {object} file The playlist entry.
 * @returns {string} The title.
 */
function nextTitleOf(file) {
  return `${getDisplayTitle(file)}${file.gridNew ? ' · NEW' : ''}`;
}

/**
 * Only resolves for a promo entry with a real dateRange target block (see
 * eligiblePromoEntries, interstitials.js) — blank for every other type,
 * since "days until" only means something when counting down to something.
 * @param {object} ch The channel config.
 * @param {object} entry The interstitial pool entry.
 * @returns {string} Whole days until the target block starts, or empty.
 */
function computeDaysUntil(ch, entry) {
  if (entry.type !== 'promo' || entry.blockAffinity == null) return '';
  const target = (ch.blocks || []).find((b) => b.id === entry.blockAffinity);
  if (!target) return '';
  const startMs = nextBlockStartMs(target, viewNow());
  if (!isFinite(startMs)) return '';
  return String(Math.max(0, Math.ceil((startMs - viewNow()) / DAY_MS)));
}

/**
 * How many more files air in the current lineup before it loops back to the
 * start — e.g. an upNext/channelId dynamic bumper reading "2 MORE EPISODES
 * TODAY" during a multi-episode ad pod (see ad "pods"/podMin-podMax,
 * interstitials.js) makes back-to-back episodes read as an intentional
 * programming block instead of just consecutive files. Unlike
 * {daysUntil} (a promo counting down to a future block's premiere), this is
 * same-lineup, same-day — how much is left before the current rotation
 * repeats.
 * @param {object} ch The channel config.
 * @returns {string} Files left before the lineup loops, or empty.
 */
function computeEpisodesUntilWrap(ch) {
  const source = resolveActiveSource(ch, viewNow());
  const pos = computeSourcePosition(source, viewNow());
  if (!pos || !pos.files.length) return '';
  return String(pos.files.length - pos.fileIndex - 1);
}

/**
 * A dynamic entry's live text template (see the DYNAMIC checkbox,
 * setup-interstitials.js) — {channel}/{time}/{nextTitle}/{daysUntil}/
 * {episodesUntil}. {daysUntil} is what makes an escalating "premiering in N days"
 * countdown campaign work: the
 * same promo entry's on-screen number counts down day by day as the
 * premiere approaches, rather than being a static copy authored once.
 *
 * {dayNumber} / {daysLeft} count calendar days while a date range is airing
 * ("DAY {dayNumber:12/1} OF 25", "{daysLeft:12/25} DAYS TO CHRISTMAS"). Give the
 * date as month/day; with none they use the active dateRange block's own range.
 * Blank outside the range, so a stray bumper never shows a wrong number.
 * @param {?string} template The entry's text template.
 * @param {object} ch The channel config.
 * @param {object} entry The interstitial pool entry.
 * @returns {string} The filled text; empty for no template.
 */
export function renderDynamicText(template, ch, entry) {
  if (!template) return '';
  const filled = template
    .replace(/\{channel\}/g, (ch.name || `CHANNEL ${ch.number}`).toUpperCase())
    .replace(/\{time\}/g, formatClock(new Date(viewNow())))
    .replace(/\{nextTitle\}/g, computeNextTitle(ch))
    .replace(/\{daysUntil\}/g, computeDaysUntil(ch, entry))
    .replace(/\{episodesUntil\}/g, computeEpisodesUntilWrap(ch));
  return fillDayCounters(filled, ch, viewNow());
}

/**
 * Puts a resolved break on screen: a bumper, ad pod, trivia card, station ID, test pattern or other break type.
 * Starts the bumper at the matching offset when tuned in mid-window, and hands back to
 * `endBreak` when it finishes or fails.
 * @param {object} ch The channel config.
 * @param {object} resolved A `resolveBreakAt` result.
 * @param {?string} key The break key; `null` for a preview, which is never marked completed.
 */
function startBreak(ch, resolved, key) {
  const {
    type, entry, label, windowStart, preemptionLabel,
  } = resolved;
  // A generated station ID planned between programs (entry.generated) takes over the screen like a bumper.
  const isTextOnlyChannelId = type === 'channelId' && !(entry && (entry.file || entry.generated));
  // A planned spot's slot (the schedule's length for it), for padding a shorter swapped-in ad.
  const plannedEndMs = resolved.planned ? resolved.windowEnd : null;
  // Unrecognized types (adBreakIn/adBreakOut/premiereJingle/promo/signOff/
  // signOn — see interstitials.js) simply match no configured rule, a safe
  // no-op — see DYNAMIC_OVERLAY_TRIGGERS, channels.js.
  triggerDynamicOverlays(ch, type);
  // A music channel's artist / song card belongs to the video, not the ad.
  if (!isTextOnlyChannelId) hideTrackCard();
  // How far into the break window the current moment already is. During
  // normal live playback this is ~0 (the timer fired right at windowStart).
  // In time machine mode, shuttlePlay can commit to a time mid-window, so
  // the bumper needs to start at the matching offset instead of 0 — otherwise
  // a 60s commercial whose window has 20s left would play 20s then get cut.
  const windowElapsedS = Math.max(0, (viewNow() - windowStart) / 1000);
  // Generation of this break's own async work (resolve/fade awaits, WAIT AFTER timer): a tune,
  // power-off or Setup opening bumps S.playbackSeq and retires it.
  const seq = S.playbackSeq;
  const superseded = () => seq !== S.playbackSeq || S.currentNumber !== ch.number || !canPlay();

  S.activeBreakKey = key;
  S.activeBreakInterruptsContent = !isTextOnlyChannelId;
  S.activeBreakKind = type;
  S.activeBreakFit = !!resolved.fit;
  // A break planned into the schedule (shows pause for breaks): Q skips it by
  // moving the view to where it ends (skipCurrentBreak).
  S.activeBreakPlanned = !!resolved.planned;
  S.awaitingBumperEnd = false;
  S.breakOverrunSince = null;
  // Some real networks drop their corner bug during breaks, some keep it up
  // through them — a per-channel opt-in (default off, today's "always
  // visible" behavior unchanged). Only for breaks that actually take over
  // the screen — not the text-only "you're watching" station-ID bar, which
  // doesn't interrupt content and coexists with the bug in real practice.
  if (logoBugHidesOnBreakFor(ch) && !isTextOnlyChannelId) logoBugEl.classList.add('hidden');
  // The start-of-program corner cards (rating, NEW EPISODE/REPEAT, CC badge, advisories) belong to the show; a break
  // that takes over the screen shouldn't wear them (a time-machine jump into a break re-flashes them).
  if (!isTextOnlyChannelId) {
    [ratingBugEl, episodeStatusBugEl, capabilityBadgeEl, formatDisclaimerCardEl, contentAdvisoryCardEl, movieRatingCardEl]
      .forEach((el) => el && el.classList.remove('show'));
  }
  // Marks when content stopped airing so endBreak can credit exactly this
  // much back (see S.contentLostMs) — a text-only station ID never stops
  // content, so it has nothing to credit.
  if (!isTextOnlyChannelId) S.breakEnteredAtMs = viewNow();

  if (isTextOnlyChannelId) {
    // Doesn't pause/replace content — just overlays a bar, same as today's
    // always-on auto "YOU'RE WATCHING <channel>" behavior. Nothing swaps on
    // `player`, so no ad-volume multiplier applies here.
    showStationId(ch, resolved);
    return;
  }
  // Any interrupting break ends an in-flight credits speedup (rate/mute/squeeze
  // panel) so that state can't leak into the break's own media.
  resetCreditsSpeedup();
  // The text laid over a dynamic bumper belongs to that bumper alone. A pod goes
  // bump-in -> ads -> bump-out without passing through endBreak, so unless the
  // next segment clears it, "DAY 7 OF 25" stays on top of every ad that follows.
  if (!entry || !entry.dynamic) dynamicBumperTextEl.classList.add('hidden');
  // Same for the trivia and local-avail cards: a flow can follow one with an ad or a bumper
  // without the break ever ending, and the card would otherwise stay over the next segment.
  if (type !== 'trivia') triviaCardEl.classList.add('hidden');
  if (type !== 'localAvail') localAvailCardEl.classList.add('hidden');
  if (type !== 'fitPlaceholder') fitSlotCardEl.classList.add('hidden');
  // A generated bump-in or bump-out (core/interstitials.js generatedBumperEntry) has no file: it
  // draws in the channel's station ID look and ends on the boundary timer, like localAvail below.
  if (entry && entry.generated) {
    cancelUpNextBar();
    player.pause();
    showGeneratedBumper(ch, resolved);
    return;
  }
  hideStationId();
  if (type === 'trivia') {
    cancelUpNextBar();
    player.pause();
    triviaTextEl.textContent = entry.text;
    triviaCardEl.classList.remove('hidden');
    return;
  }
  if (type === 'localAvail') {
    // Same boundary-driven (not 'ended'-event-driven) resume model as
    // trivia above — nothing plays on `player`, so checkBreakState's own
    // periodic boundary check is what ends this once viewNow() passes
    // windowEnd (which already includes this entry's waitMs, if any).
    cancelUpNextBar();
    player.pause();
    // A brief noise-flash right at the cut, mimicking real cable head-end
    // equipment switching feeds for a local ad insertion — distinct from a
    // national commercial's clean cut. Shown by default; ch.hideLocalAvailGlitch
    // opts a channel out, same "hideX" convention as the rating/episode-
    // status/format-disclaimer toggles above.
    if (!ch.hideLocalAvailGlitch) flashLocalAvailCut();
    localAvailTextEl.textContent = (entry && entry.text) || 'ONE MOMENT, PLEASE.';
    localAvailCardEl.classList.remove('hidden');
    return;
  }

  if (type === 'fitPlaceholder') {
    // A fitted break's placeholder (core/interstitials.js buildFitPod): marks
    // where a commercial or bumper belongs when the pool has none. Ends on
    // the boundary timer, like localAvail above.
    cancelUpNextBar();
    player.pause();
    fitSlotHeaderEl.textContent = entry.role === 'bumper' ? (ch.name || `CHANNEL ${ch.number}`).toUpperCase() : 'COMMERCIAL BREAK';
    fitSlotTextEl.textContent = entry.text;
    fitSlotCardEl.classList.remove('hidden');
    return;
  }

  // Built-in default sign-off/sign-on visual — a real station's test
  // pattern, for the slot's whole window, rather than a silent cut straight
  // from content to the persistent SIGN-OFF card (showSignOffCard). Only
  // reached when no custom bumper media is configured for this slot (see
  // resolveBreakAt's synthetic-window fallback, interstitials.js) — a
  // configured video always wins via the normal video-kind path below.
  // The classic sequence's closing (or good-morning) message, in the channel's station ID look.
  if ((type === 'signOff' || type === 'signOn') && resolved.phase === 'message') {
    cancelUpNextBar();
    player.pause();
    showSignOffMessage(ch, resolved);
    return;
  }
  if ((type === 'signOff' || type === 'signOn') && !entry) {
    cancelUpNextBar();
    player.pause();
    // The classic sequence's test pattern carries its tone (docs/design/19 §9).
    if (resolved.phase === 'pattern' && resolved.tone) startSignOffTone(resolved.tone);
    runCoreHooks('draw-test-pattern');
    testPatternCanvasEl.classList.remove('hidden');
    crtToggleFlash.textContent = BREAK_LABELS[type];
    crtToggleFlash.classList.add('show');
    return;
  }

  // Video-kind (commercial, upNext, channelId-with-video): swap the player
  // to the bumper, at the ad-volume multiplier rather than the channel's own.
  cancelUpNextBar();
  applyVolume();
  // Stop the outgoing show's own playback right now, synchronously — not
  // just fadeOutPlayer's CSS opacity fade below, which only hides it
  // visually while leaving it playing (audio included) underneath. Both
  // async branches below await resolvePlayablePath/toFileUrl before
  // actually swapping player.src to the bumper; on a slow resolve (a
  // network/plugin-backed media source, disk contention, anything not
  // near-instant) that gap is long enough to be audible/visible — the show
  // keeps running right through the start of its own scheduled break
  // instead of cutting the instant the break begins, same as the trivia/
  // localAvail branches above already correctly do with their own
  // synchronous player.pause(). S.contentLostMs still credits back the
  // FULL real-time window regardless (breakEnteredAtMs is captured before
  // this point), so schedule position isn't affected either way — this is
  // purely about the show visibly/audibly continuing when it shouldn't.
  player.pause();
  if (S.endedHandler) player.removeEventListener('ended', S.endedHandler);
  if (S.errorHandler) player.removeEventListener('error', S.errorHandler);

  if (label === 'post') crtToggleFlash.textContent = 'END OF PROGRAM';
  else if (label === 'pre') crtToggleFlash.textContent = 'UP NEXT';
  else if (type === 'preemption') crtToggleFlash.textContent = preemptionLabel;
  else crtToggleFlash.textContent = BREAK_LABELS[type] || 'COMMERCIAL BREAK';
  crtToggleFlash.classList.add('show');

  // Per-entry transition timing (setup-interstitials.js's FADE IN/FADE OUT/
  // WAIT AFTER fields) — null/unset falls back to the same defaults every
  // entry used before these fields existed, so an untouched entry's on-air
  // look doesn't change at all.
  const entryFadeOutMs = entry.fadeOutMs != null ? entry.fadeOutMs : breakFadeMs(DEFAULT_FADE_OUT_MS, ch);
  const entryFadeInMs = entry.fadeInMs != null ? entry.fadeInMs : breakFadeMs(DEFAULT_FADE_IN_MS, ch);
  const entryWaitAfterMs = entryWaitMs(entry);

  if (entry.dynamic) {
    (async () => {
      try {
        const filePath = (entry.bgFile && entry.bgFile.path) || '';
        const fileSource = (entry.bgFile && entry.bgFile.source) || 'local';
        const resolved = await window.api.resolvePlayablePath(fileSource, filePath);
        const [, url] = await Promise.all([fadeOutPlayer(entryFadeOutMs), window.api.toFileUrl(resolved.path)]);
        if (superseded() || S.activeBreakKey !== key) return;
        player.loop = true;
        clearSlideshow(); // a slideshow photo on the poster would show through the bumper's load
        player.src = url;
        dynamicBumperTextEl.textContent = renderDynamicText(entry.text, ch, entry);
        dynamicBumperTextEl.classList.remove('hidden');

        if (S.metaHandler) player.removeEventListener('loadedmetadata', S.metaHandler);
        const onMeta = () => {
          if (superseded()) return;
          player.currentTime = windowElapsedS;
          player.play().catch(() => {});
          player.removeEventListener('loadedmetadata', onMeta);
          if (S.metaHandler === onMeta) S.metaHandler = null;
          // AUTO resolution (display-mode.js) is per-CHANNEL, not
          // per-content-item — a bumper/ad playing mid-break shouldn't
          // silently leave the channel's own override (or last-detected
          // tier) stale just because it swapped player.src outside
          // playChannelLive/its onMeta, which is where every other
          // resolution re-apply happens. currentPlayerChannelNumber
          // confirms these are THIS channel's real dimensions — see its
          // comment in state.js. Must run before applyTvBezel below — see
          // the matching comment in playChannelLive's own onMeta.
          S.currentPlayerChannelNumber = ch.number;
          cacheVideoSize(filePath, player.videoWidth, player.videoHeight);
          applyDisplayMode();
          applyTvBezel(player.videoWidth, player.videoHeight, ch);
          fadeInPlayer(entryFadeInMs);
        };
        S.metaHandler = onMeta;
        player.addEventListener('loadedmetadata', onMeta);

        const resume = () => checkBreakState(ch);
        S.errorHandler = resume;
        player.addEventListener('error', S.errorHandler);
      } catch (err) {
        console.error('[DYNAMIC BUMPER RESOLVE ERROR]', err);
        checkBreakState(ch);
      }
    })();
    return;
  }

  (async () => {
    try {
      const filePath = (entry.file && entry.file.path) || '';
      const fileSource = (entry.file && entry.file.source) || 'local';
      const resolved = await window.api.resolvePlayablePath(fileSource, filePath);
      const [, url] = await Promise.all([fadeOutPlayer(entryFadeOutMs), window.api.toFileUrl(resolved.path)]);
      // The break may have ended/changed during the awaits above.
      if (superseded() || S.activeBreakKey !== key) return;
      player.loop = false; // a looping bumper before this one (time machine preview) must not make an ad replay instead of ending
      clearSlideshow(); // a slideshow photo on the poster would show through the ad's load
      player.src = url;
      S.awaitingBumperEnd = true;
      // An ad that is part of a recording (docs/design/20 C13): it starts at its in point and ends at its
      // out point instead of the file's own end.
      const partIn = Number(entry.file && entry.file.inS) > 0 ? Number(entry.file.inS) : 0;
      const partOut = Number(entry.file && entry.file.outS) > partIn ? Number(entry.file.outS) : null;

      if (S.metaHandler) player.removeEventListener('loadedmetadata', S.metaHandler);
      const onMeta = () => {
        if (superseded()) return;
        player.currentTime = partIn + windowElapsedS;
        player.play().catch(() => {});
        player.removeEventListener('loadedmetadata', onMeta);
        if (S.metaHandler === onMeta) S.metaHandler = null;
        // Same reasoning as the dynamic-bumper onMeta above — a plain
        // commercial/bumper file also swaps player.src outside
        // playChannelLive, so AUTO resolution needs its own re-apply here.
        // Must run before applyTvBezel below — see the matching comment in
        // playChannelLive's own onMeta.
        S.currentPlayerChannelNumber = ch.number;
        cacheVideoSize(filePath, player.videoWidth, player.videoHeight);
        applyDisplayMode();
        applyTvBezel(player.videoWidth, player.videoHeight, ch);
        fadeInPlayer(entryFadeInMs);
      };
      S.metaHandler = onMeta;
      player.addEventListener('loadedmetadata', onMeta);

      // The video itself ends the instant its own content runs out — a
      // configured WAIT AFTER (entryWaitAfterMs) holds on the now-ended
      // frame for that much longer before actually resuming, matching the
      // extended windowEnd buildPod/windowFor compute for this same entry
      // (interstitials.js) so live playback and the pure schedule-window
      // model (time machine, other channels) agree on when this break
      // really ends.
      const resume = () => {
        player.removeEventListener('ended', resume);
        player.removeEventListener('error', resume);
        player.removeEventListener('timeupdate', atOut);
        const finish = () => {
          // A WAIT AFTER timer that outlived its tune/power-off/Setup must not touch the new
          // state (it used to clear S.awaitingBumperEnd for the NEXT bumper).
          if (superseded()) return;
          S.awaitingBumperEnd = false;
          if (key) markBreakCompleted(key);
          // A planned spot swapped for a shorter one (PROGRAMMING › Ad variety)
          // ends before its slot does: hold black for the rest, not its last frame.
          if (plannedEndMs != null && plannedEndMs - viewNow() > 250) fadeOutPlayer(entryFadeOutMs);
          // A forced preview has no key, so checkBreakState would never end it: with nothing
          // scheduled due, take it off and go back to the show at its live position (a preview
          // credits no lost time back, so the show is where it would have been without it).
          if (!key && !S.activeBreakKey && S.activeBreakKind === type && !resolveBreakAt(ch, viewNow())) {
            S.breakEnteredAtMs = 0;
            endBreak(ch);
            scheduleNextBreak(ch);
            return;
          }
          // Re-resolve instead of unconditionally calling endBreak: a
          // multi-segment pod (bumpIn -> commercial -> bumpOut) has this
          // same entry-ended event fire at every segment boundary, not just
          // the pod's real end. Calling endBreak here unconditionally used
          // to resume real content for a frame or two before checkBreakState's
          // own next tick corrected course into the next segment — a visible
          // flash of the show between commercials. checkBreakState resolves
          // fresh: if another segment is due right now it transitions
          // straight into it (no content in between); only when nothing's
          // due does it fall through to endBreak, exactly as before.
          checkBreakState(ch);
        };
        if (entryWaitAfterMs > 0) setTimeout(finish, entryWaitAfterMs);
        else finish();
      };
      // A part's end is its out point: pause there and carry on as if the file had ended.
      function atOut() {
        // The break moved on (a tune, another segment): this listener must not touch the player again.
        if (superseded() || S.activeBreakKey !== key) { player.removeEventListener('timeupdate', atOut); return; }
        if (partOut == null || player.currentTime < partOut - 0.05) return;
        player.pause();
        resume();
      }
      if (partOut != null) player.addEventListener('timeupdate', atOut);
      S.endedHandler = resume;
      S.errorHandler = resume;
      player.addEventListener('ended', S.endedHandler);
      player.addEventListener('error', S.errorHandler);
    } catch (err) {
      console.error('[COMMERCIAL BUMPER RESOLVE ERROR]', err);
      S.awaitingBumperEnd = false;
      if (key) markBreakCompleted(key);
      endBreak(ch);
    }
  })();
}

/**
 * Setup's AIR CHECK console uses the same playback path as a naturally
 * resolved break, but with an explicit pool entry selected by the user.
 * This is a preview-only action; it does not alter schedule state or mark a
 * deterministic slot as completed.
 * @param {object} ch The channel config.
 * @param {object} entry The interstitial pool entry to preview.
 * @returns {boolean} False when either is missing.
 */
export function forceInterstitialPreview(ch, entry) {
  if (!ch || !entry) return false;
  const durationS = entry.dynamic ? (entry.durationS || 15) :
    ((entry.file && entry.file.duration) || (entry.type === 'trivia' ? 8 : 15));
  const windowStart = viewNow();
  startBreak(ch, {
    type: entry.type, entry, label: 'preview', windowStart,
    windowEnd: windowStart + durationS * 1000 + entryWaitMs(entry),
  }, null);
  return true;
}

/**
 * When the Q key / blue button may skip a break: PROGRAMMING › AD BREAKS › "Skipping a
 * break". 'always' (the default), 'timeMachine' (only while the time machine is open, so live TV
 * plays its ads like real TV) or 'never'.
 * @returns {string} 'always', 'timeMachine' or 'never'.
 */
export function skipBreaksPolicy() {
  const v = S.config.commercials && S.config.commercials.skipBreaks;
  return v === 'timeMachine' || v === 'never' ? v : 'always';
}

/**
 * The Q key / blue button: leave the commercial break on screen and go back to
 * the show. Only breaks that took the picture from the show can be skipped,
 * and never an emergency alert or a preemption (those are not the viewer's to
 * dismiss). Returns whether anything was skipped.
 * @returns {boolean} True when a break was skipped.
 */
export function skipCurrentBreak() {
  const ch = getChannel(S.currentNumber);
  if (!ch || !S.isPoweredOn || S.easActive) return false;
  if (!S.activeBreakKey || !S.activeBreakInterruptsContent || S.activeBreakKind === 'preemption') return false;
  const policy = skipBreaksPolicy();
  if (policy === 'never' || (policy === 'timeMachine' && !S.timeMachineOn)) {
    flashMessage(policy === 'never' ? 'SKIPPING BREAKS IS OFF' : 'BREAKS CAN BE SKIPPED IN THE TIME MACHINE', 'skipBreakFlashTimer');
    return false;
  }
  // In the time machine a skip is a jump to where the break ends.
  if (S.timeMachineOn) {
    if (S.activeBreakFit && !S.activeBreakPlanned) return false;
    const brk = resolveBreakAt(ch, viewNow());
    if (!brk) return false;
    const end = brk.planned ? brk.breakEnd : endOfBreakRun(ch, brk);
    timeMachineGoTo(end + 1, 'BREAK SKIPPED', { play: true });
    return true;
  }
  // A planned break (the program pauses for it) is skipped the way a DVR skips
  // ads: the view moves on to where the break ends, so the show resumes where
  // it stopped and the TIME SHIFT badge shows how far ahead of live this is.
  if (S.activeBreakPlanned) return skipPlannedBreak(ch);
  // A fitted break is part of the slot: skipping it would only freeze the program until it ends.
  if (S.activeBreakFit) return false;
  if (S.endedHandler) player.removeEventListener('ended', S.endedHandler);
  if (S.errorHandler) player.removeEventListener('error', S.errorHandler);
  if (S.metaHandler) player.removeEventListener('loadedmetadata', S.metaHandler);
  S.endedHandler = null; S.errorHandler = null; S.metaHandler = null;
  endBreak(ch);
  scheduleNextBreak(ch);
  return true;
}

/**
 * Skips a planned break (one laid into the schedule, interstitials.js applyBreakPlan) by moving the
 * view forward to just past its end, then takes it off screen.
 * @param {object} ch The channel config.
 * @returns {boolean} True when a planned break was skipped.
 */
function skipPlannedBreak(ch) {
  const brk = resolveBreakAt(ch, viewNow());
  if (!brk || !brk.planned || !(brk.breakEnd > viewNow())) return false;
  if (S.endedHandler) player.removeEventListener('ended', S.endedHandler);
  if (S.errorHandler) player.removeEventListener('error', S.errorHandler);
  if (S.metaHandler) player.removeEventListener('loadedmetadata', S.metaHandler);
  S.endedHandler = null; S.errorHandler = null; S.metaHandler = null;
  S.timeOffsetMs += brk.breakEnd - viewNow() + 1;
  updateTimeShiftBadge();
  endBreak(ch);
  scheduleNextBreak(ch);
  return true;
}

/**
 * Takes a break off screen and, if it interrupted the show, resumes the show.
 * Credits the break's time back to the show unless it was a preemption.
 * @param {object} ch The channel config.
 */
function endBreak(ch) {
  const shouldResume = S.activeBreakInterruptsContent;
  // Preemption is the one break type that must NOT credit its time back —
  // see resolveBreakAt's comment (interstitials.js). Captured before
  // resetActiveBreakState() clears S.activeBreakKind below, same as
  // shouldResume above.
  const skipResumeLag = S.activeBreakKind === 'preemption' || S.activeBreakFit;
  if (S.activeBreakKey) markBreakCompleted(S.activeBreakKey);
  resetActiveBreakState();
  S.awaitingBumperEnd = false;
  S.breakOverrunSince = null;
  hideStationId();
  triviaCardEl.classList.add('hidden');
  localAvailCardEl.classList.add('hidden');
  fitSlotCardEl.classList.add('hidden');
  crtToggleFlash.classList.remove('show');
  dynamicBumperTextEl.classList.add('hidden');
  // Cleans up the default sign-off/sign-on test-pattern visual (above) if
  // that's what was showing — a no-op otherwise, since every other break
  // path already hides this itself once its own content is ready.
  testPatternCanvasEl.classList.add('hidden');
  stopSignOffTone();
  clearDynamicOverlaysForBreak();
  player.loop = false;
  applyVolume();
  // Credits back exactly how long content was actually off-screen for this
  // break, so the next computeLiveContentPosition() call resumes right
  // where it left off instead of having skipped ahead by the break length.
  // Preemption deliberately skips this: content resumes via the plain,
  // un-lagged live schedule position instead, matching real broadcast TV
  // where the rest of the world's schedule didn't wait for the interruption
  // to end.
  if (shouldResume && S.breakEnteredAtMs) {
    if (!skipResumeLag) S.contentLostMs += viewNow() - S.breakEnteredAtMs;
    S.breakEnteredAtMs = 0;
  }
  if (shouldResume && S.currentNumber === ch.number && canPlay()) {
    if (logoBugHidesOnBreakFor(ch)) updateLogoBug(ch);
    const seq = S.playbackSeq;
    (async () => {
      await fadeOutPlayer(breakFadeMs(DEFAULT_FADE_OUT_MS, ch));
      if (seq !== S.playbackSeq || S.currentNumber !== ch.number || !canPlay() || breakHasPlayer()) return;
      // fadeInOnReady: reveal only once the resumed show has actually
      // decoded a frame, instead of unfading immediately after src is set
      // (which exposed whatever stale/black frame was sitting in the
      // element while the new file was still seeking/decoding — the
      // "prolonged black screen after a commercial" bug).
      await playChannelLive(ch, { fadeInOnReady: true });
    })();
  }
}

/**
 * Schedules file.advisoryCues (array of { offsetS, text }, setup-panels.js's
 * TITLES tab) — one setTimeout per cue still ahead of the current position,
 * each guarded the same way scheduleUpNextBar's callback is (bails if the
 * user tuned away or powered off before it fired). Re-scheduling on every
 * onMeta call clears the previous file's cues automatically, same
 * self-cleanup shape as scheduleUpNextBar/scheduleCreditsSpeedup.
 * @param {object} ch The channel config.
 * @param {object} file The playlist entry now playing.
 * @param {number} seekOffsetS Seconds into the file playback starts at.
 */
export function scheduleContentAdvisoryCues(ch, file, seekOffsetS) {
  (S.contentAdvisoryCueTimers || []).forEach((t) => clearTimeout(t));
  S.contentAdvisoryCueTimers = [];
  if (ch.hideContentAdvisory || !file.advisoryCues || !file.advisoryCues.length) return;
  file.advisoryCues.forEach((cue) => {
    const delayMs = (Number(cue.offsetS) - seekOffsetS) * 1000;
    // NaN (a blank/garbled offset) fails the comparison below, so test for it explicitly: it
    // used to reach setTimeout(NaN), which fires immediately and flashed every bad cue at once.
    if (!Number.isFinite(delayMs)) return;
    if (delayMs < 0) return; // already past this cue's point in the file
    const timer = setTimeout(() => {
      if (S.currentNumber !== ch.number || !S.isPoweredOn) return;
      if (!triggerDynamicOverlays(ch, 'contentAdvisory')) flashContentAdvisory(ch, cue.text);
    }, delayMs);
    S.contentAdvisoryCueTimers.push(timer);
  });
}

/**
 * Cancels the pending "up next" bar and hides it.
 */
export function cancelUpNextBar() {
  clearTimeout(S.upNextTimer); S.upNextTimer = null;
  clearTimeout(S.upNextHideTimer); S.upNextHideTimer = null;
  upNextBarEl.classList.remove('show');
}

/**
 * Show "UP NEXT: <title>" for ~8s starting ~45s before the current file
 * ends — a network promo, never interrupting content. The title is what the
 * schedule airs next (programAfter), across a grid slot's or a block's end.
 * @param {object} ch The channel config.
 * @param {object} pos The live position: `{ file, offset, files, fileIndex }`.
 */
export function scheduleUpNextBar(ch, pos) {
  cancelUpNextBar();
  if (!S.config.upNext || S.config.upNext.enabled === false) return;
  let remainingMs = (pos.file.duration - pos.offset) * 1000;
  // EXTRAS › "Up next appears": how long before the program ends (10-120 s, default 45).
  const leadS = Number(S.config.upNext && S.config.upNext.leadSeconds);
  const leadMs = (Number.isFinite(leadS) && leadS >= 10 ? Math.min(120, leadS) : 45) * 1000;
  // What airs next comes from the schedule, so across a grid slot's or a block's end it names the next
  // slot's program (docs/design/20 C7), not the next file of what's on now, and the program on now
  // ends where that one starts.
  let nextTitle = null;
  try {
    const next = programAfter(ch, viewNow());
    if (next && next.file) {
      nextTitle = nextTitleOf(next.file);
      remainingMs = Math.min(remainingMs, next.start - viewNow());
    }
  } catch (e) { nextTitle = null; }
  if (remainingMs < leadMs + 15000) return;
  if (!nextTitle) {
    const boundary = nextSourceBoundary(ch, viewNow());
    if (isFinite(boundary) && boundary - viewNow() < remainingMs + leadMs) return;
    nextTitle = getDisplayTitle(pos.files[(pos.fileIndex + 1) % pos.files.length]);
  }
  S.upNextTimer = setTimeout(() => {
    if (S.currentNumber !== ch.number || !S.isPoweredOn) return;
    upNextTitleEl.textContent = nextTitle;
    upNextBarEl.classList.add('show');
    playConfiguredSound('card', ch.number);
    const duration = (S.config.upNext && S.config.upNext.duration) || 8000;
    S.upNextHideTimer = autoHideAfter(S.upNextHideTimer, duration, () => upNextBarEl.classList.remove('show'));
  }, remainingMs - leadMs);
}
