// Watching imported folders for new files (docs/design/20 C12 "watched folders run steps 2–7
// automatically", C12.1 "Slotting it straight in"). While Library › Import › "Watch imported folders"
// is on, each library location an import marked as watched is scanned now and then:
//   - new files are catalogued, their lengths read;
//   - show memory recognises the ones whose names don't say what they are;
//   - new episodes of a show that already has a channel are added to it at the end of its loop, keeping
//     what's on air (library/reanchor.js through importer.js importCommands), when "Add new episodes of
//     known shows to their channel without asking" is on, and marked NEW for their first airing;
//   - everything else waits for IMPORT, which offers only what's new.
// Runs only in the window that owns background jobs (core/util.js isBackgroundOwner).
import { S, dispatch, viewNow } from '../core/state.js';
import { isBackgroundOwner, plural } from '../core/util.js';
import { applyRecognitions, importCommands, knownAdditions, needsRecognition } from './importer.js';

const FIRST_DELAY_MS = 5 * 60 * 1000;
const GAP_MS = 60 * 60 * 1000;

const status = { timer: null, running: false, lastAt: null, lines: [], waiting: 0, probe: null };

/**
 * How the background check reads new files' lengths (setup/library.js probeDurations, handed over by the
 * setup screen so this module doesn't reach into setup).
 * @param {?Function} probe Called with item ids.
 */
export function setWatchProbe(probe) {
  status.probe = probe;
}

/**
 * The box's watch settings, with defaults.
 * @param {?object} config The box config.
 * @returns {{watch: boolean, autoAdd: boolean, newFlag: boolean, showMemory: boolean}} The settings.
 */
export function watchPrefs(config) {
  const p = (config && config.import) || {};
  return { watch: p.watchFolders !== false, autoAdd: p.autoAddKnown === true, newFlag: p.newFlag !== false, showMemory: p.showMemory !== false };
}

/**
 * What the last check did, for the IMPORT page.
 * @returns {{running: boolean, lastAt: ?number, lines: Array<string>, waiting: number}} The status.
 */
export function watchStatus() {
  return { running: status.running, lastAt: status.lastAt, lines: status.lines.slice(), waiting: status.waiting };
}

/**
 * Calls one library method on the host.
 * @param {string} method The method.
 * @param {object} [payload] Its arguments.
 * @returns {Promise<*>} The result.
 */
async function call(method, payload = {}) {
  const response = await window.api.libraryCall(method, payload);
  if (!response || !response.ok) throw new Error((response && response.error) || 'The library did not answer.');
  return response.result;
}

/**
 * Checks every watched folder once.
 * @param {object} [opts] Options.
 * @param {Function} [opts.probe] Reads new items' lengths (setup/library.js probeDurations); without it,
 *   items with no length wait for IMPORT.
 * @returns {Promise<object>} `{ scanned, added, waiting }`.
 */
export async function checkWatchedFolders({ probe = null } = {}) {
  if (status.running || !window.api || typeof window.api.libraryCall !== 'function') return { scanned: 0, added: 0, waiting: 0 };
  status.running = true;
  const lines = [];
  let scanned = 0;
  let addedCount = 0;
  let waiting = 0;
  try {
    const prefs = watchPrefs(S.config);
    const { roots } = await call('status');
    for (const root of (roots || []).filter((r) => r.watch && r.kind === 'local')) {
      let summary;
      try {
        // eslint-disable-next-line no-await-in-loop -- one folder at a time
        summary = await call('scanRoot', { rootId: root.id });
      } catch (e) {
        lines.push(`${root.label || root.ref}: ${e.message}`);
        continue;
      }
      scanned += 1;
      const ids = summary.addedItems || [];
      if (!ids.length) continue;
      // eslint-disable-next-line no-await-in-loop -- in order, after the scan
      if (probe && summary.needsDuration && summary.needsDuration.length) await probe(summary.needsDuration);
      // eslint-disable-next-line no-await-in-loop -- in order, after the lengths
      const index = await call('getIndex');
      let items = ids.map((id) => index.items[id]).filter((item) => item && item.duration > 0);
      if (prefs.showMemory && items.some(needsRecognition)) {
        // eslint-disable-next-line no-await-in-loop -- one folder at a time
        const { results } = await call('recognizeFiles', { refs: items.filter(needsRecognition).map((item) => item.ref) });
        items = applyRecognitions(items, results).items;
      }
      // A known two-story show's files are split where show memory found the second story.
      const splits = new Map(items.filter((item) => item.memory && item.memory.storyAtS > 0).map((item) => [item.ref, item.memory.storyAtS]));
      const additions = prefs.autoAdd ? knownAdditions(items, S.config, splits) : [];
      if (additions.length) {
        const commands = importCommands({ channels: additions }, { makeChannel: () => null, config: S.config, atMs: viewNow(), addedAt: prefs.newFlag ? viewNow() : null });
        if (commands.length) {
          dispatch(commands, { label: `Add new episodes from ${root.label || 'a watched folder'}` });
          additions.forEach((a) => {
            addedCount += a.files.length;
            lines.push(`${plural(a.files.length, 'new episode')} of ${a.name} added to CH ${a.addTo}.`);
          });
        }
      }
      const placed = new Set(additions.flatMap((a) => a.files.map((f) => f.path)));
      const left = ids.length - placed.size;
      waiting += left;
      if (left > 0) lines.push(`${plural(left, 'new file')} in ${root.label || root.ref} — IMPORT it to sort ${left === 1 ? 'it' : 'them'} out.`);
    }
  } finally {
    status.running = false;
    status.lastAt = Date.now();
    status.lines = lines;
    status.waiting = waiting;
  }
  return { scanned, added: addedCount, waiting };
}

/**
 * Arms the next check.
 * @param {number} ms When.
 */
function arm(ms) {
  clearTimeout(status.timer);
  status.timer = setTimeout(async () => {
    try {
      if (watchPrefs(S.config).watch) await checkWatchedFolders({ probe: status.probe });
    } catch (e) {
      console.warn('[import-watch] check failed:', e && e.message);
    }
    arm(GAP_MS);
  }, ms);
  // Under node (the unit tests) a pending check mustn't keep the process alive.
  if (status.timer && typeof status.timer.unref === 'function') status.timer.unref();
}

if (typeof window !== 'undefined' && isBackgroundOwner()) arm(FIRST_DELAY_MS);
