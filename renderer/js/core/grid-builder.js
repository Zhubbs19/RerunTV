// Building a whole grid at once (docs/design/20 phase 10): "Convert to grid" for a loop channel, and the
// station styles a preset can build ("1985 network affiliate", "1995 kids' Saturday morning", "1998 cable
// classics", "2005 movie channel").
//
// The builder reads a channel's programs (core/grid.js programsFor: each folder of its own files or a
// block's), sorts them by what they are from their episodes' lengths (half-hour shows, hour shows, movies,
// shorts) and books them the way the style says, with the era's formats (ERA_FORMAT_SETS: a 1985 sitcom
// and a 2008 sitcom differ by program length and ad load). Pure and DOM-free: the GRID tab previews the
// result with proposeEdit + diffSchedules and applies it as one channel.setFields; a preset compiles it
// into a new channel the same way.
import { programsFor, slotFile } from './grid.js';
import { BUILT_IN_FORMATS } from './formats.js';

// Each era's formats by kind of program: what a half hour, an hour and a kids' half hour air as (a movie's
// format follows its slot's length).
export const ERA_FORMAT_SETS = {
  '1960s': { half: 'sitcom-1960s', hour: 'drama-1960s', kids: 'kids-1970s' },
  '1970s': { half: 'sitcom-1970s', hour: 'drama-1970s', kids: 'kids-1970s' },
  '1980s': { half: 'sitcom-1980s', hour: 'drama-1980s', kids: 'kids-1980s' },
  '1990s': { half: 'sitcom-1990s', hour: 'drama-1990s', kids: 'kids-1990s' },
  '2000s': { half: 'sitcom-2000s', hour: 'drama-2000s', kids: 'kids-2000s' },
  '2010s': { half: 'sitcom-2010s', hour: 'drama-2010s', kids: 'kids-2010s' },
};
export const BUILDER_ERAS = Object.keys(ERA_FORMAT_SETS);

// The styles, in the order a picker lists them. `era` is the style's own era (Convert has none: pick one).
export const GRID_STYLES = [
  { id: 'convert', label: 'Convert this channel to a grid', era: null, help: 'Each half-hour show stripped weekdays from 4 p.m., hour shows a night each in prime time, movies on weekend nights. The rest of the day stays the channel’s loop.' },
  { id: 'affiliate-1985', label: '1985 network affiliate', era: '1980s', help: 'Afternoon strips of reruns, sitcoms and dramas in prime time from 8 (7 on Sunday), a movie on Saturday night, 1980s formats.' },
  { id: 'kids-saturday-1995', label: '1995 kids’ Saturday morning', era: '1990s', help: 'Saturday from 7 a.m. to noon, cartoons back to back in half hours, 1990s kids’ format with its bumpers.' },
  { id: 'cable-classics-1998', label: '1998 cable classics network', era: '1990s', help: 'Every show stripped across the whole day, every day, the lineup repeating from 6 a.m., in the cable rerun format.' },
  { id: 'movie-channel-2005', label: '2005 movie channel', era: '2000s', help: 'Movies back to back from 6 p.m. every night, each slot as long as the longest film needs.' },
];

const WEEKDAYS = [1, 2, 3, 4, 5];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

/**
 * 'HH:MM' from minutes after midnight (wrapping past midnight).
 * @param {number} min Minutes.
 * @returns {string} The time.
 */
function hhmm(min) {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * The movie format for a slot of this many minutes.
 * @param {number} minutes The slot's length.
 * @returns {string} A built-in movie format id.
 */
function movieFormat(minutes) {
  return minutes <= 120 ? 'movie-120' : minutes <= 150 ? 'movie-150' : 'movie-180';
}

/**
 * What a program is, from its episodes' median length: 'short', 'half', 'hour' or 'movie', and how many
 * minutes one airing takes on the grid.
 * @param {Array<object>} files The episodes.
 * @returns {{kind: string, minutes: number, medianS: number}} The kind and grid minutes.
 */
export function programKind(files) {
  const lengths = files.map((f) => Number(f.duration) || 0).filter((n) => n > 0).sort((a, b) => a - b);
  const median = lengths.length ? lengths[Math.floor(lengths.length / 2)] : 0;
  const max = lengths.length ? lengths[lengths.length - 1] : 0;
  if (median < 600) return { kind: 'short', minutes: 30, medianS: median };
  if (median < 35 * 60) return { kind: 'half', minutes: 30, medianS: median };
  if (median < 70 * 60) return { kind: 'hour', minutes: 60, medianS: median };
  // A movie slot is as long as its longest film needs, at a movie format’s program share (about 84%).
  return { kind: 'movie', minutes: Math.max(120, Math.ceil(max / 60 / 0.84 / 30) * 30), medianS: median };
}

/**
 * Whether a program reads as a kids' show (its folder, label or tags say cartoon, kids, animation).
 * @param {object} program A programsFor entry.
 * @returns {boolean} True when it does.
 */
function isKids(program) {
  const words = `${program.label} ${program.key}`.toLowerCase();
  if (/cartoon|kids|animat|toon|nick|disney|sesame|muppet|scooby|looney|bugs bunny|spongebob/.test(words)) return true;
  return program.files.some((f) => (f.tags || []).some((t) => /cartoon|kids|animation/i.test(t)) || (f.facets && /cartoon|animation|kids/i.test(String(f.facets.genre || ''))));
}

/**
 * The channel's programs sorted for booking: each with its kind, grid minutes, kids flag and episode count.
 * Programs with fewer than `minEpisodes` episodes (a stray file) are left to the loop.
 * @param {object} ch The channel.
 * @param {number} [minEpisodes=2] The fewest episodes a program needs.
 * @returns {Array<object>} `{ key, label, files, kind, minutes, kids }`, the biggest first.
 */
export function bookablePrograms(ch, minEpisodes = 2) {
  return programsFor(ch)
    .map((p) => ({ ...p, ...programKind(p.files), kids: isKids(p) }))
    .filter((p) => p.files.length >= minEpisodes || p.kind === 'movie')
    .sort((a, b) => b.files.length - a.files.length || a.label.localeCompare(b.label));
}

/**
 * Builds a grid for a channel in a style. Nothing is written: the caller previews and applies it.
 * @param {object} ch The channel.
 * @param {string} styleId A GRID_STYLES id.
 * @param {object} [opts] Options.
 * @param {?string} [opts.era] The era for formats (a BUILDER_ERAS id); the style's own when not given.
 * @param {string} [opts.from] Rotation start, 'YYYY-MM-DD'.
 * @returns {{slots: Array<object>, notes: Array<string>, used: Array<string>, left: Array<string>}} The slots,
 *   what was done, and which programs were booked and which were left to the loop.
 */
export function buildGrid(ch, styleId, { era = null, from = null } = {}) {
  const style = GRID_STYLES.find((s) => s.id === styleId);
  if (!style) throw new Error(`No grid style "${styleId}".`);
  const set = ERA_FORMAT_SETS[era || style.era || '1990s'] || ERA_FORMAT_SETS['1990s'];
  const known = new Set(BUILT_IN_FORMATS.map((f) => f.id));
  const fmt = (id) => (known.has(id) ? id : undefined);
  const programs = bookablePrograms(ch);
  const slots = [];
  const used = new Set();
  const notes = [];
  const rotation = (order = 'inOrder', share) => ({ order, ...(from ? { from } : {}), ...(share ? { share } : {}) });
  const book = (p, days, startMin, length, format, extra = {}) => {
    slots.push({
      id: `slot-${slots.length + 1}`, label: p.label, days: days.slice(), start: hhmm(startMin), length,
      files: p.files.map(slotFile), program: p.key, ...(format ? { format } : {}), rotation: rotation(extra.order, extra.share),
      ...(extra.perAiring ? { perAiring: extra.perAiring } : {}),
    });
    used.add(p.key);
  };
  const of = (kind) => programs.filter((p) => p.kind === kind);

  if (style.id === 'convert' || style.id === 'affiliate-1985') {
    const affiliate = style.id === 'affiliate-1985';
    // Afternoon strips: half-hour shows, weekdays, from 4 p.m. (3 p.m. for an affiliate's longer day part), up to 3 hours.
    const halves = of('half').filter((p) => !p.kids || !affiliate);
    const stripStart = affiliate ? 15 * 60 : 16 * 60;
    const strips = halves.slice(0, 6);
    strips.forEach((p, i) => book(p, WEEKDAYS, stripStart + i * 30, 30, fmt(set.half)));
    // Prime time: hour shows one a weeknight at 9 and 10, the remaining half-hours paired at 8 and 8:30.
    const hours = of('hour');
    const evenings = affiliate ? [1, 2, 3, 4, 5, 6] : WEEKDAYS;
    hours.slice(0, evenings.length * 2).forEach((p, i) => book(p, [evenings[i % evenings.length]], (i < evenings.length ? 21 : 22) * 60, 60, fmt(set.hour)));
    const primeHalves = (strips.length ? halves.slice(strips.length) : halves).slice(0, evenings.length * 2);
    primeHalves.forEach((p, i) => book(p, [evenings[Math.floor(i / 2) % evenings.length]], 20 * 60 + (i % 2) * 30, 30, fmt(set.half)));
    // Sunday prime starts at 7 for an affiliate: the strips' first show leads it.
    if (affiliate && halves.length) book(halves[0], [0], 19 * 60, 30, fmt(set.half), { share: `sun-${halves[0].key}` });
    // Movies: Saturday (and Sunday for Convert) night.
    of('movie').slice(0, affiliate ? 1 : 2).forEach((p, i) => book(p, [affiliate ? 6 : [6, 0][i]], 20 * 60, p.minutes, fmt(movieFormat(p.minutes)), { order: 'shuffle' }));
    notes.push(`${slots.length} slots: ${strips.length} afternoon strips, ${Math.min(hours.length, evenings.length * 2)} hour shows and ${primeHalves.length} half hours in prime time.`);
  } else if (style.id === 'kids-saturday-1995') {
    const kids = of('half').filter((p) => p.kids);
    const pick = (kids.length ? kids : of('half')).slice(0, 10);
    if (!kids.length && pick.length) notes.push('No show reads as a cartoon, so the half-hour shows fill Saturday morning.');
    pick.forEach((p, i) => book(p, [6], 7 * 60 + i * 30, 30, fmt(set.kids)));
    notes.push(`${pick.length} half hours on Saturday morning from 7.`);
  } else if (style.id === 'cable-classics-1998') {
    const shows = [...of('half'), ...of('hour')];
    if (shows.length) {
      // Back to back from 6 a.m. for 24 hours, the list repeating; each show keeps one rotation all day.
      let at = 6 * 60;
      let i = 0;
      while (at < 30 * 60 && i < 96) {
        const p = shows[i % shows.length];
        book(p, EVERY_DAY, at, p.minutes, fmt(p.kind === 'hour' ? set.hour : 'cable-rerun'), { share: `day-${p.key}` });
        at += p.minutes;
        i += 1;
      }
      notes.push(`${shows.length} shows stripped across the day, ${slots.length} slots a day.`);
    }
  } else if (style.id === 'movie-channel-2005') {
    const movies = of('movie');
    if (movies.length) {
      const length = Math.max(...movies.map((p) => p.minutes));
      const share = 'movies';
      // A movie folder's films rotate shuffled; several folders share one list.
      let at = 18 * 60;
      let i = 0;
      while (at + length <= 30 * 60 && i < 6) {
        book(movies[i % movies.length], EVERY_DAY, at, length, fmt(movieFormat(length)), { order: 'shuffle', share, perAiring: 1 });
        at += length;
        i += 1;
      }
      notes.push(`${i} movies a night from 6 p.m., ${length} minutes each.`);
    }
  }
  if (!slots.length) notes.push('Nothing on this channel fits this style.');
  const left = programs.filter((p) => !used.has(p.key)).map((p) => p.label);
  return { slots, notes, used: programs.filter((p) => used.has(p.key)).map((p) => p.label), left };
}
