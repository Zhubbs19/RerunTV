// AIR MORE / AIR LESS / NEVER HERE for the ad on screen (docs/design/19 §14.1): the program info card
// (I) shows them during a commercial, so the ad's level on this channel can be changed from the couch.
// They write the same per-channel value as the channel's "How often each ad airs" list
// (`ch.adWeights[entryId]`, core/ad-weights.js), as one undoable step.
import { S, dispatch, viewNow } from '../core/state.js';
import { resolveBreakAt } from '../core/interstitials.js';
import { adAirs, airsLabel } from '../core/ad-weights.js';
import { settingFor } from '../core/settings-registry.js';
import { basenameNoExt } from '../core/util.js';

// The levels from least to most, for stepping.
const LADDER = ['rarely', 'normal', 'often', 'handpicked'];

/**
 * The ad on screen on a channel right now, or null (no break, a bumper, a generated spot, an entry
 * with no id).
 * @param {?object} ch The channel.
 * @returns {?object} The pool entry.
 */
export function adOnScreen(ch) {
  if (!ch) return null;
  let brk;
  try { brk = resolveBreakAt(ch, viewNow()); } catch (e) { return null; }
  const entry = brk && brk.type === 'commercial' ? brk.entry : null;
  return entry && !entry.generated && !entry.placeholder && entry.id != null ? entry : null;
}

/**
 * An ad's name for the card.
 * @param {object} entry The pool entry.
 * @returns {string} Its name.
 */
export function adName(entry) {
  return entry.label || entry.name || (entry.file && entry.file.path ? basenameNoExt(entry.file.path) : String(entry.id));
}

/**
 * How often an ad airs on a channel now (no block: a remote's choice is the channel's).
 * @param {object} ch The channel.
 * @param {object} entry The pool entry.
 * @returns {{airs: string, label: string}} The level and its label.
 */
export function adLevelOn(ch, entry) {
  const use = settingFor('commercials-weights', { ch, config: S.config || {} }) !== false;
  const a = adAirs(entry, ch, null, use);
  return { airs: a.airs, label: a.airs === 'custom' ? `×${a.weight}` : airsLabel(a.airs) };
}

/**
 * Moves an ad's level on a channel: 'more' and 'less' step along Rarely, Normal, Often, Handpicked;
 * 'never' leaves it out of this channel. One undoable step.
 * @param {object} ch The channel.
 * @param {object} entry The pool entry.
 * @param {string} how 'more', 'less' or 'never'.
 * @returns {string} The level set.
 */
export function stepAdLevel(ch, entry, how) {
  const now = adLevelOn(ch, entry).airs;
  let next;
  if (how === 'never') next = 'never';
  else if (now === 'never') next = how === 'more' ? 'rarely' : 'never';
  else {
    // A custom weight steps from Normal.
    const at = LADDER.indexOf(now === 'custom' ? 'normal' : now);
    next = LADDER[Math.max(0, Math.min(LADDER.length - 1, at + (how === 'more' ? 1 : -1)))];
  }
  const weights = { ...((ch.adWeights && typeof ch.adWeights === 'object') ? ch.adWeights : {}) };
  // Back to the pool's own level clears the channel's value instead of repeating it.
  const own = adAirs(entry, null, null).airs;
  if (next === own) delete weights[entry.id]; else weights[entry.id] = next;
  dispatch({ type: 'channel.setFields', channel: ch.number, fields: { adWeights: Object.keys(weights).length ? weights : undefined } },
    { label: `${airsLabel(next)}: ${adName(entry)} on CH ${ch.number}` });
  return next;
}

// The three actions as the card shows them.
export const AD_ACTIONS = [
  ['more', 'AIR MORE'],
  ['less', 'AIR LESS'],
  ['never', 'NEVER HERE'],
];
