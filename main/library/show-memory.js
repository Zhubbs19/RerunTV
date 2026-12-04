// Show memory (docs/design/20 C12.1): the importer learns each show once, then recognises its files by
// themselves, whatever they are called.
//
// A profile is kept per series in the library index (store.js, row kind 'shows'):
//   identity   its name and the folder names its files came in
//   naming     the folders and a few example file names
//   shape      a typical file length, one story per file (two-story files come with segment items later)
//   sound      fingerprints of its title sequence and its credits music (fingerprint.js codes, packed)
//   episodes   every episode seen: season, number, title, length, and a 30 s print from 40% in
//   marks      where its intro and credits usually sit (from the start and from the end)
//   corrections what somebody changed (kept, and winning over the next guess)
// Signatures are packed fingerprints and stay local; nothing here is uploaded. A profile can be
// exported as a small `.rtvshow` file (signatures, marks, names; never media) and imported elsewhere.
//
// Recognising a file, cheapest first (recognize): its folder is one the show's files came in; its sound
// matches a known episode (then which episode is known exactly); the show's theme or credits music is in
// it (the show is known, the episode isn't). Pure apart from the fingerprint maths; the library service
// does the decoding and the storing.
const { matchPair, packCodes, storyCutAt, unpackCodes } = require('../media/fingerprint');

const PROFILE_VERSION = 1;
const STEP_S = 0.1;
// A known episode's print: this many seconds from this far into the file.
const EPISODE_PRINT_S = 30;
const EPISODE_PRINT_AT = 0.4;
// Signatures are at most this long.
const INTRO_MAX_S = 90;
const CREDITS_MAX_S = 60;
const STING_MAX_S = 20;
// Where a theme or credits music is looked for in a new file.
const HEAD_S = 600;
const TAIL_S = 480;
// How much of a print or signature has to match.
const EPISODE_MATCH_S = 20;
const SIGNATURE_SHARE = 0.6;
const SIGNATURE_MIN_S = 12;

/**
 * A profile id from a show's name.
 * @param {string} name The show's name.
 * @returns {string} The id.
 */
function profileIdOf(name) {
  return `show-${String(name || 'show').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'show'}`;
}

/**
 * The codes between two times.
 * @param {Uint16Array} codes A fingerprint.
 * @param {number} fromS Start, seconds.
 * @param {number} toS End, seconds.
 * @returns {Uint16Array} The slice.
 */
function sliceCodes(codes, fromS, toS) {
  return codes.slice(Math.max(0, Math.round(fromS / STEP_S)), Math.max(0, Math.round(toS / STEP_S)));
}

/**
 * The median of numbers, or null.
 * @param {Array<number>} list Numbers.
 * @returns {?number} The median.
 */
function median(list) {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Path parts of a ref.
 * @param {string} ref A local path.
 * @returns {{folder: string, name: string, folderName: string}} Its folder (lower case), file name and folder name.
 */
function partsOf(ref) {
  const segs = String(ref || '').split(/[\\/]/);
  const name = segs.pop() || '';
  return { folder: segs.join('/').toLowerCase(), name, folderName: segs[segs.length - 1] || '' };
}

/**
 * The best signature among the episodes for one mark: the most confident one of typical length.
 * @param {Array<object>} episodes Episodes with `codes` and `marks`.
 * @param {string} kind 'intro' or 'credits'.
 * @param {number} maxS The longest signature kept.
 * @returns {?{codes: string, lengthS: number}} The packed signature, or null.
 */
function bestSignature(episodes, kind, maxS) {
  const found = episodes.filter((ep) => ep.codes && ep.marks && ep.marks[kind] && ep.marks[kind].endS > ep.marks[kind].startS);
  if (!found.length) return null;
  const typical = median(found.map((ep) => ep.marks[kind].endS - ep.marks[kind].startS));
  const best = found.slice().sort((a, b) => (b.marks[kind].confidence || 0) - (a.marks[kind].confidence || 0)
    || Math.abs((a.marks[kind].endS - a.marks[kind].startS) - typical) - Math.abs((b.marks[kind].endS - b.marks[kind].startS) - typical))[0];
  const m = best.marks[kind];
  const len = Math.min(maxS, m.endS - m.startS);
  const codes = sliceCodes(best.codes, m.startS, m.startS + len);
  return codes.length ? { codes: packCodes(codes), lengthS: Math.round(len * 10) / 10 } : null;
}

/**
 * Builds (or grows) a show's profile from its episodes.
 * @param {object} input What was confirmed.
 * @param {string} input.name The show's name.
 * @param {Array<object>} input.episodes `{ ref, codes, duration, marks?, season?, episode?, title? }`;
 *   `codes` a fingerprint (Uint16Array), `marks` series-matched marks (intro, credits).
 * @param {?object} [input.previous] The profile so far: what it knew stays unless this replaces it.
 * @param {number} [input.now] The time, ms.
 * @returns {object} The profile.
 */
function buildProfile({ name, episodes, previous = null, now = Date.now() }) {
  const prev = previous || {};
  const id = prev.id || profileIdOf(name);
  const known = new Map((prev.episodes || []).map((ep) => [`${ep.season}x${ep.episode}|${ep.title || ''}`, ep]));
  episodes.forEach((ep) => {
    if (!ep.codes || !(ep.duration > 0)) return;
    const at = ep.duration * EPISODE_PRINT_AT;
    const print = sliceCodes(ep.codes, at, at + EPISODE_PRINT_S);
    if (!print.length) return;
    const key = ep.season != null && ep.episode != null ? `${ep.season}x${ep.episode}|` : `?|${partsOf(ep.ref).name}`;
    for (const k of known.keys()) if (k.startsWith(key)) known.delete(k);
    known.set(key, {
      season: ep.season ?? null, episode: ep.episode ?? null, title: ep.title || null, file: partsOf(ep.ref).name,
      durationS: Math.round(ep.duration), print: packCodes(print), printAtS: Math.round(at * 10) / 10,
    });
  });
  const folders = new Set(prev.naming && prev.naming.folders ? prev.naming.folders : []);
  const aliases = new Set(prev.identity && prev.identity.aliases ? prev.identity.aliases : []);
  const examples = (prev.naming && prev.naming.examples ? prev.naming.examples : []).slice();
  episodes.forEach((ep) => {
    const p = partsOf(ep.ref);
    folders.add(p.folder);
    if (p.folderName && !/^(s(eason)?[ ._-]?\d+|specials?)$/i.test(p.folderName)) aliases.add(p.folderName);
    if (examples.length < 5 && !examples.includes(p.name)) examples.push(p.name);
  });
  const intro = bestSignature(episodes, 'intro', INTRO_MAX_S) || (prev.sound && prev.sound.intro) || null;
  const credits = bestSignature(episodes, 'credits', CREDITS_MAX_S) || (prev.sound && prev.sound.credits) || null;
  // Two stories a file: most episodes have a second story's sting in their middle.
  const withSting = episodes.filter((ep) => ep.marks && ep.marks.story2);
  const twoStories = episodes.length && withSting.length * 2 >= episodes.length;
  const sting = (twoStories && bestSignature(episodes, 'story2', STING_MAX_S)) || (prev.sound && prev.sound.sting) || null;
  const storiesPerFile = withSting.length ? (twoStories ? 2 : 1) : ((prev.shape && prev.shape.storiesPerFile) || 1);
  const withMarks = episodes.filter((ep) => ep.marks);
  const marks = {
    introStartS: median(withMarks.map((ep) => ep.marks.intro && ep.marks.intro.startS)),
    introLengthS: median(withMarks.map((ep) => ep.marks.intro && ep.marks.intro.endS - ep.marks.intro.startS)),
    creditsFromEndS: median(withMarks.map((ep) => ep.marks.credits && ep.duration - ep.marks.credits.startS)),
  };
  return {
    id,
    version: PROFILE_VERSION,
    name: prev.name || name,
    identity: { names: [...new Set([...(prev.identity && prev.identity.names ? prev.identity.names : []), name])], aliases: [...aliases].slice(0, 20) },
    naming: { folders: [...folders].slice(0, 50), examples },
    shape: { storiesPerFile, typicalLengthS: Math.round(median(episodes.map((ep) => ep.duration)) || (prev.shape && prev.shape.typicalLengthS) || 0) },
    sound: { intro, credits, sting },
    episodes: [...known.values()].sort((a, b) => (a.season ?? 999) - (b.season ?? 999) || (a.episode ?? 999) - (b.episode ?? 999)),
    marks: withMarks.length ? marks : (prev.marks || marks),
    corrections: prev.corrections || [],
    learnedAt: prev.learnedAt || now,
    updatedAt: now,
  };
}

/**
 * Whether a signature is in a stretch of a file.
 * @param {Uint16Array} codes The file's codes for the stretch.
 * @param {?object} signature `{ codes, lengthS }` (packed).
 * @returns {?number} How much of the signature matched, 0..1, or null when it didn't.
 */
function signatureShare(codes, signature) {
  if (!signature || !signature.codes || !codes.length) return null;
  const sig = unpackCodes(signature.codes);
  const runs = matchPair(codes, sig, { minRunS: Math.min(SIGNATURE_MIN_S, signature.lengthS * 0.5) });
  const best = runs.reduce((m, r) => Math.max(m, r.bEnd - r.bStart), 0);
  const share = best / Math.max(1, signature.lengthS);
  return share >= SIGNATURE_SHARE || best >= Math.max(SIGNATURE_MIN_S * 2, 30) ? Math.min(1, share) : null;
}

/**
 * Recognises one file against the remembered shows (C12.1 "How a new file is recognised").
 * @param {Array<object>} profiles Show profiles.
 * @param {object} file `{ ref, codes, duration }` (codes a fingerprint, Uint16Array).
 * @returns {?object} `{ profileId, name, how, confidence, season?, episode?, title? }`: how is 'episode'
 *   (its sound matched a known episode), 'theme' or 'credits' (the show's own music is in it), or
 *   'folder' (it sits where the show's files came from); null when nothing matched. For a show with two
 *   stories a file, `storyAtS` is where the second one starts (its sting found in the file's middle).
 */
function recognize(profiles, file) {
  const hit = recognizeShow(profiles, file);
  if (!hit || !file.codes || !file.codes.length) return hit;
  const profile = profiles.find((p) => p.id === hit.profileId);
  const sting = profile && profile.shape && profile.shape.storiesPerFile === 2 && profile.sound && profile.sound.sting;
  if (!sting) return hit;
  const d = file.duration || file.codes.length * STEP_S;
  const from = d * 0.3;
  const runs = matchPair(sliceCodes(file.codes, from, d * 0.7), unpackCodes(sting.codes), { minRunS: Math.min(3, sting.lengthS * 0.6) });
  const best = runs.sort((x, y) => (y.bEnd - y.bStart) - (x.bEnd - x.bStart))[0];
  if (!best || best.bEnd - best.bStart < Math.min(3, sting.lengthS * 0.6)) return hit;
  // The sting's own start in the file: where the match began, less how far into the sting that was.
  const stingAt = from + best.aStart - best.bStart;
  return { ...hit, storyAtS: storyCutAt(file.codes, Math.max(from, stingAt)) };
}

/**
 * Which show a file belongs to (recognize, before the story split).
 * @param {Array<object>} profiles Show profiles.
 * @param {object} file `{ ref, codes, duration }`.
 * @returns {?object} The match, or null.
 */
function recognizeShow(profiles, file) {
  if (!Array.isArray(profiles) || !profiles.length || !file) return null;
  const { folder } = partsOf(file.ref);
  const codes = file.codes || null;
  let best = null;
  const offer = (hit) => { if (!best || hit.confidence > best.confidence) best = hit; };
  for (const profile of profiles) {
    const base = { profileId: profile.id, name: profile.name };
    if (codes && codes.length) {
      // A known episode: its print is in the file, so which episode it is is known too.
      for (const ep of profile.episodes || []) {
        const runs = matchPair(codes, unpackCodes(ep.print), { minRunS: 10 });
        if (runs.some((r) => r.bEnd - r.bStart >= EPISODE_MATCH_S)) {
          offer({ ...base, how: 'episode', confidence: 0.95, season: ep.season, episode: ep.episode, title: ep.title });
          break;
        }
      }
      if (best && best.profileId === profile.id && best.how === 'episode') continue;
      const d = file.duration || codes.length * STEP_S;
      const theme = signatureShare(sliceCodes(codes, 0, Math.min(HEAD_S, d)), profile.sound && profile.sound.intro);
      if (theme != null) { offer({ ...base, how: 'theme', confidence: Math.round((0.7 + 0.2 * theme) * 100) / 100 }); continue; }
      const credits = signatureShare(sliceCodes(codes, Math.max(0, d - TAIL_S), d), profile.sound && profile.sound.credits);
      if (credits != null) { offer({ ...base, how: 'credits', confidence: Math.round((0.6 + 0.2 * credits) * 100) / 100 }); continue; }
    }
    if (profile.naming && (profile.naming.folders || []).includes(folder)) offer({ ...base, how: 'folder', confidence: 0.6 });
  }
  return best;
}

/**
 * What a profile remembers, without its signatures, for the setup screen.
 * @param {object} profile A profile.
 * @returns {object} `{ id, name, episodes, seasons, intro, credits, folders, learnedAt, updatedAt }`.
 */
function summarize(profile) {
  const eps = profile.episodes || [];
  return {
    id: profile.id, name: profile.name, episodes: eps.length,
    seasons: [...new Set(eps.map((e) => e.season).filter((s) => s != null))].length,
    intro: !!(profile.sound && profile.sound.intro), credits: !!(profile.sound && profile.sound.credits),
    stories: (profile.shape && profile.shape.storiesPerFile) || 1,
    introLengthS: profile.sound && profile.sound.intro ? profile.sound.intro.lengthS : null,
    folders: (profile.naming && profile.naming.folders || []).length, learnedAt: profile.learnedAt, updatedAt: profile.updatedAt,
  };
}

/**
 * A profile with one part forgotten (the setup screen's FORGET).
 * @param {object} profile A profile.
 * @param {string} part 'episodes', 'sound', 'marks', 'naming' or 'corrections'.
 * @returns {object} The profile without it.
 */
function forgetPart(profile, part) {
  const out = { ...profile };
  if (part === 'episodes') out.episodes = [];
  else if (part === 'sound') out.sound = { intro: null, credits: null, sting: null };
  else if (part === 'marks') out.marks = { introStartS: null, introLengthS: null, creditsFromEndS: null };
  else if (part === 'naming') out.naming = { folders: [], examples: [] };
  else if (part === 'corrections') out.corrections = [];
  return out;
}

/**
 * Checks a profile read from an `.rtvshow` file before it is kept: the known parts, the right types,
 * nothing else (and never a path to media).
 * @param {*} raw The parsed file.
 * @returns {object} The profile.
 * @throws {Error} When it isn't a show profile.
 */
function normalizeImportedProfile(raw) {
  const p = raw && raw.kind === 'reruntv-show' ? raw.profile : raw;
  if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !p.name.trim()) throw new Error('That file isn’t a RerunTV show profile.');
  const sig = (s) => (s && typeof s.codes === 'string' && Number(s.lengthS) > 0 ? { codes: s.codes, lengthS: Number(s.lengthS) } : null);
  const name = p.name.trim().slice(0, 120);
  return {
    id: profileIdOf(name), version: PROFILE_VERSION, name,
    identity: { names: (p.identity && Array.isArray(p.identity.names) ? p.identity.names : [name]).map(String).slice(0, 20), aliases: (p.identity && Array.isArray(p.identity.aliases) ? p.identity.aliases : []).map(String).slice(0, 20) },
    // Folders are this computer's; an imported profile brings none.
    naming: { folders: [], examples: (p.naming && Array.isArray(p.naming.examples) ? p.naming.examples : []).map(String).slice(0, 5) },
    shape: { storiesPerFile: Number(p.shape && p.shape.storiesPerFile) === 2 ? 2 : 1, typicalLengthS: Number(p.shape && p.shape.typicalLengthS) || 0 },
    sound: { intro: sig(p.sound && p.sound.intro), credits: sig(p.sound && p.sound.credits), sting: sig(p.sound && p.sound.sting) },
    episodes: (Array.isArray(p.episodes) ? p.episodes : []).filter((e) => e && typeof e.print === 'string').slice(0, 2000).map((e) => ({
      season: Number.isFinite(Number(e.season)) ? Number(e.season) : null, episode: Number.isFinite(Number(e.episode)) ? Number(e.episode) : null,
      title: e.title ? String(e.title).slice(0, 200) : null, file: e.file ? String(e.file).slice(0, 200) : null,
      durationS: Number(e.durationS) || 0, print: e.print, printAtS: Number(e.printAtS) || 0,
    })),
    marks: {
      introStartS: Number.isFinite(Number(p.marks && p.marks.introStartS)) ? Number(p.marks.introStartS) : null,
      introLengthS: Number.isFinite(Number(p.marks && p.marks.introLengthS)) ? Number(p.marks.introLengthS) : null,
      creditsFromEndS: Number.isFinite(Number(p.marks && p.marks.creditsFromEndS)) ? Number(p.marks.creditsFromEndS) : null,
    },
    corrections: [],
    learnedAt: Date.now(), updatedAt: Date.now(),
  };
}

/**
 * A profile as an `.rtvshow` file's content: no folders (they are this computer's).
 * @param {object} profile A profile.
 * @returns {object} The file's JSON.
 */
function exportProfile(profile) {
  return { kind: 'reruntv-show', version: PROFILE_VERSION, profile: { ...profile, naming: { folders: [], examples: (profile.naming && profile.naming.examples) || [] } } };
}

module.exports = {
  buildProfile, recognize, summarize, forgetPart, normalizeImportedProfile, exportProfile, profileIdOf, PROFILE_VERSION,
};
