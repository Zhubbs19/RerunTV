// The DVR screens (docs/design/17): the DVR Menu, My Recordings with how
// full the disk is, a recording's information (Play, Restart, Delete),
// Future Recordings and Set a Recording — the household DVR of doc 09 shown
// the way a mid-2000s cable box showed its DVR.
//
// Recordings are the Tape Deck plug-in's tapes (it does the capturing); they
// play in the On Demand player (ondemand/player.js) under the resume key the
// deck itself writes, `tape:<id>`, so either player picks up where the other
// stopped.
import { S, viewNow } from '../core/state.js';
import { formatChannelNumber, sortedChannels } from '../core/channels.js';
import { querySchedule } from '../core/schedule-query.js';
import { getDisplayTitle } from '../core/util.js';
import { tuneToChannel } from '../playback/core.js';
import { getRendererService } from '../plugin/host.js';
import { currentProfile, personalCommand } from '../personal/state.js';
import { DVR_WINDOW_DAYS, expandRecordingRequests } from '../personal/dvr.js';
import { guideRange, guideShortDay } from '../cable-guide/model.js';
import { formatLength, percentFull } from './catalog.js';
import { openStackPage, renderForm, renderInfo, renderList, renderMenu, setNote } from './page-kit.js';
import { playOnDemand } from './player.js';

const DVR_ITEMS = [
  { id: 'recordings', label: 'My Recordings', help: 'View a list of your recordings.' },
  { id: 'future', label: 'Future Recordings', help: 'See what is set to record.' },
  { id: 'set', label: 'Set a Recording', help: 'Pick a channel and a program to record.' },
];
// How far ahead Set a Recording lists programs.
const SET_WINDOW_MS = 2 * 86400000;

const clock24 = () => !!(S.config.display && S.config.display.clock24);

/**
 * The Tape Deck plug-in's service, which holds the recordings.
 * @returns {?object} The service, or null when the plug-in is off.
 */
function deck() {
  return getRendererService('tape-deck');
}

/**
 * Reads the tapes on the shelf.
 * @returns {Promise<Array<object>>} The tapes, newest first.
 */
async function loadTapes() {
  const service = deck();
  if (!service || typeof service.list !== 'function') return null;
  const result = await service.list();
  return (result && result.tapes) || [];
}

/**
 * When a recording aired, "Mon 8:00p" style.
 * @param {object} tape A tape (`startMs`, `recordedMs`).
 * @returns {string} The day and time.
 */
function airedText(tape) {
  const at = tape.startMs || tape.recordedMs;
  if (!at) return '';
  return `${guideShortDay(at, viewNow())} ${guideRange(new Date(at), new Date(tape.endMs || at), clock24()).split(/[-–]/)[0]}`.trim();
}

/**
 * Opens the DVR screens.
 * @returns {object} The page stack.
 */
export function openDvr() {
  let byTitle = false;

  const menuView = {
    kind: 'menu',
    render: (body, stack) => renderMenu(body, DVR_ITEMS.map((item) => ({
      label: item.label,
      run: () => stack.push(item.id === 'recordings' ? recordingsView() : item.id === 'future' ? futureView() : setView()),
    }))),
    onFocus: (i, stack) => {
      const item = DVR_ITEMS[i];
      if (item) stack.page.header.setFocus({ where: 'DVR Menu', name: item.label, help: item.help });
    },
  };

  const recordingsView = () => {
    let tapes = null;
    let loaded = false;
    let sorted = [];
    return {
      kind: 'list',
      render: (body, stack) => {
        if (!loaded) {
          body.innerHTML = '<div class="vod-empty">Reading your recordings…</div>';
          loadTapes().then((list) => { tapes = list; loaded = true; if (stack.page.el.isConnected) stack.refresh(); }, () => { tapes = null; loaded = true; stack.refresh(); });
          return;
        }
        if (!tapes) {
          body.innerHTML = '<div class="vod-empty">Recordings need the Tape Deck plug-in. Turn it on in PLUG-INS.</div>';
          return;
        }
        sorted = byTitle ? tapes.slice().sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), undefined, { numeric: true })) : tapes;
        const full = percentFull(tapes, currentProfile()?.state?.dvrPolicy?.quotaGb || 0);
        renderList(body, {
          heading: `DVR Recordings${full != null ? ` ${full}% Full` : ''}`,
          side: `◀ View by ${byTitle ? 'Title' : 'Date'} ▶`,
          rows: sorted.map((tape) => ({ text: tape.title || 'Untitled', tag: formatLength(tape.durationS), run: () => stack.push(recordingView(tape, () => { tapes = tapes.filter((t) => t.id !== tape.id); })) })),
          empty: 'Nothing is recorded yet. Press R on a show in the guide to record it.',
        }, stack);
        body.querySelector('.vod-section-mark').textContent = 'DVR';
      },
      onKey: (e, stack) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;
        byTitle = !byTitle;
        stack.refresh();
        return true;
      },
      onFocus: (i, stack) => {
        const tape = sorted[i];
        if (!tape) return;
        stack.page.header.setProgram({
          title: tape.title || 'Untitled',
          time: `${airedText(tape)} · ${formatLength(tape.durationS)}`,
          channel: tape.channelNumber != null ? `${formatChannelNumber(tape.channelNumber)} ${tape.channelName || ''}`.trim() : '',
        });
      },
    };
  };

  const play = (stack, tape, fromS) => {
    stack.close();
    playOnDemand({
      key: `tape:${tape.id}`, path: tape.path, title: tape.title || 'Untitled', source: 'DVR', durationS: tape.durationS || 0, startS: fromS,
      onExit: (why) => { if (why !== 'away') openDvr(); },
    }, (number) => tuneToChannel(number));
  };

  const recordingView = (tape, onDeleted) => ({
    kind: 'info',
    render: (body, stack) => {
      const point = currentProfile()?.state?.resumePoints?.[`tape:${tape.id}`];
      const at = point && !point.watched ? (point.positionMs || 0) / 1000 : 0;
      const actions = [{ icon: 'back', label: 'Go back to the previous screen', run: () => stack.pop() }];
      if (at > 0) actions.push({ icon: 'play', label: 'Resume where you left off', run: () => play(stack, tape, at) });
      actions.push({ icon: at > 0 ? 'start' : 'play', label: at > 0 ? 'Restart from the beginning' : 'Play this recording', run: () => play(stack, tape, 0) });
      actions.push({ icon: 'delete', label: 'Delete this recording', run: async () => {
        const ok = await stack.choose([
          { icon: 'delete', label: 'Delete this recording', value: true },
          { icon: 'cancel', label: 'Keep it', value: null },
        ], `Delete "${tape.title || 'Untitled'}"? This can't be undone.`);
        if (!ok) return;
        const result = await deck().delete(tape.id);
        if (result && result.error) { setNote(body, result.error); return; }
        // The DVR's own record of it goes too, so it isn't listed as recorded.
        const recordings = currentProfile()?.state?.recordings || {};
        for (const [key, rec] of Object.entries(recordings)) {
          if (rec.tapeId === tape.id) await personalCommand({ type: 'recording.remove', key }).catch(() => {});
        }
        onDeleted();
        stack.pop();
      } });
      renderInfo(body, {
        lines: [
          `Recorded ${airedText(tape)}${tape.channelNumber != null ? ` on ${formatChannelNumber(tape.channelNumber)} ${tape.channelName || ''}` : ''}`.trim(),
          `${formatLength(tape.durationS)}${at > 0 ? ` · stopped at ${Math.floor(at / 60)} min` : ''}`,
        ],
        actions,
      });
    },
    onFocus: (i, stack) => stack.page.header.setProgram({ title: tape.title || 'Untitled', time: `${airedText(tape)} · ${formatLength(tape.durationS)}`, channel: tape.channelName || '' }),
  });

  const futureView = () => {
    let airings = [];
    return {
      kind: 'list',
      render: (body, stack) => {
        const profile = currentProfile();
        const requests = profile?.state?.recordingRequests || [];
        const now = viewNow();
        airings = expandRecordingRequests(requests, S.config.channels || [], now, now + DVR_WINDOW_DAYS * 86400000);
        renderList(body, {
          heading: 'Future Recordings',
          side: `${airings.length} Scheduled`,
          rows: airings.map((a) => ({
            text: a.title,
            tag: `${guideShortDay(a.start, now)} ${guideRange(new Date(a.start), new Date(a.end), clock24())}`,
            run: async () => {
              const request = requests.find((r) => r.id === a.requestId);
              const cancel = await stack.choose([
                { icon: 'cancel', label: request && request.type !== 'airing' ? 'Cancel this series recording' : 'Cancel this recording', value: true },
                { icon: 'back', label: 'Keep it', value: null },
              ]);
              if (!cancel) return;
              await personalCommand({ type: 'recording.cancel', id: a.requestId }).catch((e) => console.warn('[dvr]', e.message));
              stack.refresh();
            },
          })),
          empty: 'Nothing is set to record. Use Set a Recording, or press R on a show in the guide.',
        }, stack);
        body.querySelector('.vod-section-mark').textContent = 'DVR';
      },
      onFocus: (i, stack) => {
        const a = airings[i];
        if (!a) return;
        const ch = (S.config.channels || []).find((c) => c.number === a.channel);
        stack.page.header.setProgram({ title: a.title, time: `${guideShortDay(a.start, viewNow())} ${guideRange(new Date(a.start), new Date(a.end), clock24())}`, channel: `${formatChannelNumber(a.channel)} ${ch ? ch.name || '' : ''}`.trim() });
      },
    };
  };

  const setView = () => {
    const channels = sortedChannels().filter((c) => !c.hidden && Array.isArray(c.files) && c.files.length);
    let chIndex = Math.max(0, channels.findIndex((c) => c.number === S.currentNumber));
    let progIndex = 0;
    let programs = [];
    const loadPrograms = () => {
      const ch = channels[chIndex];
      const now = viewNow();
      programs = ch ? querySchedule(ch, now, now + SET_WINDOW_MS, { breaks: false, offAir: false }).programs.filter((p) => p.end > now) : [];
      progIndex = Math.min(progIndex, Math.max(0, programs.length - 1));
    };
    loadPrograms();
    const programText = () => {
      const p = programs[progIndex];
      return p ? `${guideShortDay(p.start, viewNow())} ${guideRange(new Date(p.start), new Date(p.end), clock24())}  ${getDisplayTitle(p.file)}` : 'Nothing scheduled';
    };
    let repaint = () => {};
    const rows = [
      { label: 'Channel', value: () => `${formatChannelNumber(channels[chIndex].number)} ${channels[chIndex].name || ''}`.trim(), step: (dir) => { chIndex = (chIndex + dir + channels.length) % channels.length; progIndex = 0; loadPrograms(); } },
      { label: 'Program', value: programText, step: (dir) => { if (programs.length) progIndex = (progIndex + dir + programs.length) % programs.length; } },
    ];
    return {
      kind: 'form',
      render: (body, stack) => {
        if (!channels.length) { body.innerHTML = '<div class="vod-empty">There are no channels to record from.</div>'; return; }
        repaint = renderForm(body, {
          rows,
          actions: [
            { icon: 'record', label: 'Record this program', run: async () => {
              const p = programs[progIndex];
              if (!p) return;
              try {
                await personalCommand({ type: 'recording.request', requestType: 'airing', channel: channels[chIndex].number, start: p.start, end: p.end });
                stack.replace(futureView());
              } catch (e) { setNote(body, e.message); }
            } },
            { icon: 'cancel', label: 'Go back to the previous screen', run: () => stack.pop() },
          ],
        });
      },
      // ◀ ▶ change the focused row's value in place.
      onKey: (e) => {
        const row = document.activeElement && document.activeElement.closest && document.activeElement.closest('.vod-form-value');
        if (!row || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return false;
        rows[Number(row.dataset.index)].step(e.key === 'ArrowLeft' ? -1 : 1);
        repaint();
        return true;
      },
      onFocus: (i, stack) => stack.page.header.setFocus({ where: 'DVR Menu › Set a Recording', name: i === 0 ? 'Channel' : i === 1 ? 'Program' : '', help: i < 2 ? 'Press ◀ ▶ to change.' : 'Press OK to choose.' }),
    };
  };

  return openStackPage({ name: 'dvr', root: menuView });
}
