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
//   picture    frame hashes of its title sequence, so a copy with other sound (a dub) is still known
//   corrections what somebody changed (kept, and winning over the next guess): "this file isn't this
//              show" (by the file's sound, so a renamed copy is still refused) and "call it this" (a name
//              a folder or file suggested, mapped to the show's own)
//   taught     the episode somebody confirmed the marks on, when they did (teach)
// Signatures are packed fingerprints and stay local; nothing here is uploaded. A profile can be
// exported as a small `.rtvshow` file (signatures, marks, names; never media) and imported elsewhere.
//
// Recognising a file, cheapest first (recognize): its folder is one the show's files came in; its sound
// matches a known episode (then which episode is known exactly); the show's theme or credits music is in
// it (the show is known, the episode isn't). Pure apart from the fingerprint maths; the library service
// does the decoding and the storing.
const { MASK, matchPair, packCodes, pictureShare, storyCutAt, unpackCodes } = require('../media/fingerprint');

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
// The share of a title sequence's frames a file must show to be known by its picture.
const PICTURE_SHARE = 0.5;
// A promo (C13.3) plays a few seconds of its show: this much of the theme, credits or sting music, or of a
// known episode's sound, in an ad-length piece makes it a promo for that show.
const PROMO_RUN_S = 4;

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
  // One key per episode: its season and number when known, else its file name. Known episodes and new
  // ones use the same key, so learning a show again replaces an episode rather than adding it twice.
  const keyOf = (season, episode, file) => (season != null && episode != null ? `${season}x${episode}` : `?|${file}`);
  const known = new Map((prev.episodes || []).map((ep) => [keyOf(ep.season, ep.episode, ep.file), ep]));
  episodes.forEach((ep) => {
    if (!ep.codes || !(ep.duration > 0)) return;
    const at = ep.duration * EPISODE_PRINT_AT;
    const print = sliceCodes(ep.codes, at, at + EPISODE_PRINT_S);
    if (!print.length) return;
    const file = partsOf(ep.ref).name;
    // A file learned before its season and number were known is the same episode.
    known.delete(`?|${file}`);
    const key = keyOf(ep.season, ep.episode, file);
    // Its title cards' pictures (learned separately, withCards) stay when it is learned again.
    const before = known.get(key);
    known.set(key, {
      season: ep.season ?? null, episode: ep.episode ?? null, title: ep.title || null, file: partsOf(ep.ref).name,
      durationS: Math.round(ep.duration), print: packCodes(print), printAtS: Math.round(at * 10) / 10,
      ...(before && before.cards ? { cards: before.cards } : {}),
      // Each story's title (its card read at import), or what was known before.
      ...(Array.isArray(ep.stories) && ep.stories.some((t) => t && t.title)
        ? { stories: ep.stories.slice(0, 3).map((t) => ({ title: t && t.title ? String(t.title).slice(0, 200) : null })) }
        : (before && before.stories ? { stories: before.stories } : {})),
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
    // What somebody confirmed by teaching the show wins over what matching guesses later.
    shape: {
      storiesPerFile: prev.taught && prev.shape ? prev.shape.storiesPerFile : storiesPerFile,
      typicalLengthS: Math.round(median(episodes.map((ep) => ep.duration)) || (prev.shape && prev.shape.typicalLengthS) || 0),
    },
    sound: prev.taught && prev.sound ? prev.sound : { intro, credits, sting },
    episodes: [...known.values()].sort((a, b) => (a.season ?? 999) - (b.season ?? 999) || (a.episode ?? 999) - (b.episode ?? 999)),
    marks: prev.taught && prev.marks ? prev.marks : (withMarks.length ? marks : (prev.marks || marks)),
    picture: prev.picture || null,
    taught: prev.taught || null,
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
    if (refused(profile, file)) continue;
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
    // Its title sequence in the picture (a copy with other sound, a dub): the frames of the file's
    // first ten minutes, when the caller read them.
    const pic = profile.picture && profile.picture.intro;
    if (pic && pic.length && Array.isArray(file.frames) && file.frames.length) {
      const share = pictureShare(file.frames, pic);
      if (share >= PICTURE_SHARE) { offer({ ...base, how: 'picture', confidence: Math.round((0.65 + 0.2 * share) * 100) / 100 }); continue; }
    }
    if (profile.naming && (profile.naming.folders || []).includes(folder)) offer({ ...base, how: 'folder', confidence: 0.6 });
  }
  return best;
}

/**
 * The show an ad-length piece of a recording promotes (station memory's promos, C13.3): a remembered show
 * whose theme, credits or sting music, or a known episode's sound, plays in it for PROMO_RUN_S or more.
 * Looser than recognize, which wants most of a signature: a promo plays only a few seconds of it.
 * @param {Array<object>} profiles Show profiles.
 * @param {?Uint16Array} codes The piece's sound.
 * @returns {?{profileId: string, name: string, how: string, runS: number}} The show (how: 'theme',
 *   'credits', 'sting' or 'episode'), or null.
 */
function promoFor(profiles, codes) {
  if (!Array.isArray(profiles) || !codes || !codes.length) return null;
  let best = null;
  const longest = (sig, minRunS) => matchPair(codes, sig, { minRunS }).reduce((m, r) => Math.max(m, r.bEnd - r.bStart), 0);
  for (const profile of profiles) {
    const sound = profile.sound || {};
    const tries = [['theme', sound.intro], ['credits', sound.credits], ['sting', sound.sting]]
      .filter(([, sig]) => sig && sig.codes)
      .map(([how, sig]) => [how, unpackCodes(sig.codes), Math.min(PROMO_RUN_S, (sig.lengthS || PROMO_RUN_S) * 0.6)]);
    (profile.episodes || []).forEach((ep) => { if (ep.print) tries.push(['episode', unpackCodes(ep.print), PROMO_RUN_S]); });
    for (const [how, sig, minRunS] of tries) {
      const runS = longest(sig, minRunS);
      if (runS >= minRunS && (!best || runS > best.runS)) best = { profileId: profile.id, name: profile.name, how, runS: Math.round(runS * 10) / 10 };
    }
  }
  return best;
}

/**
 * Whether somebody said this file isn't this show: its sound matches a refused file's print (so a
 * renamed copy is refused too), or, without sound, its name and length do.
 * @param {object} profile A profile.
 * @param {object} file `{ ref, codes, duration }`.
 * @returns {boolean} True when the show must not be offered for it.
 */
function refused(profile, file) {
  const nots = (profile.corrections || []).filter((c) => c && c.kind === 'not');
  if (!nots.length) return false;
  const { name } = partsOf(file.ref);
  return nots.some((c) => {
    if (c.print && file.codes && file.codes.length) {
      return matchPair(file.codes, unpackCodes(c.print), { minRunS: 10 }).some((r) => r.bEnd - r.bStart >= EPISODE_MATCH_S);
    }
    return c.file === name && Math.abs((Number(c.durationS) || 0) - (Number(file.duration) || 0)) <= 2;
  });
}

/**
 * Keeps a correction on a profile, so it wins over the next guess (C12.1 Corrections). A repeated one
 * replaces the old.
 * @param {object} profile A profile.
 * @param {object} correction `{ kind: 'not', file, durationS, print? }` or `{ kind: 'name', from }`.
 * @param {number} [now] The time, ms.
 * @returns {object} The profile with it.
 */
function addCorrection(profile, correction, now = Date.now()) {
  const list = (profile.corrections || []).filter((c) => !(c.kind === correction.kind
    && (correction.kind === 'name' ? String(c.from).toLowerCase() === String(correction.from).toLowerCase() : c.file === correction.file)));
  const entry = correction.kind === 'name'
    ? { kind: 'name', from: String(correction.from).slice(0, 200), at: now }
    : { kind: 'not', file: String(correction.file || '').slice(0, 200), durationS: Math.round(Number(correction.durationS) || 0), ...(correction.print ? { print: correction.print } : {}), at: now };
  return { ...profile, corrections: [...list, entry].slice(-200), updatedAt: now };
}

/**
 * The names somebody mapped to a show ("call it this"), from every profile, for the importer.
 * @param {Array<object>} profiles Profiles.
 * @returns {Array<{from: string, to: string}>} The renames.
 */
function renamesOf(profiles) {
  return (profiles || []).flatMap((p) => (p.corrections || []).filter((c) => c.kind === 'name').map((c) => ({ from: c.from, to: p.name })));
}

/**
 * Teaches a show from one episode somebody checked (C12.1 "Teaching it a new show"): its signatures come
 * from the confirmed stretches of that file, and its usual marks from them.
 * @param {object} profile The profile so far (buildProfile).
 * @param {object} sample The episode: `{ ref, codes, duration, marks: { intro?, credits?, story2? }, frames? }`;
 *   intro and credits as `{ startS, endS }`, story2 as `{ atS }`, frames the intro's frame hashes.
 * @param {number} [now] The time, ms.
 * @returns {object} The profile.
 */
function teach(profile, sample, now = Date.now()) {
  const codes = sample.codes;
  const m = sample.marks || {};
  const sound = { ...(profile.sound || {}) };
  const marks = { ...(profile.marks || {}) };
  const shape = { ...(profile.shape || {}) };
  const span = (from, to, max) => {
    const len = Math.min(max, to - from);
    const slice = len > 0 ? sliceCodes(codes, from, from + len) : null;
    return slice && slice.length ? { codes: packCodes(slice), lengthS: Math.round(len * 10) / 10 } : null;
  };
  if (m.intro && m.intro.endS > m.intro.startS) {
    sound.intro = span(m.intro.startS, m.intro.endS, INTRO_MAX_S) || sound.intro || null;
    marks.introStartS = m.intro.startS;
    marks.introLengthS = Math.round((m.intro.endS - m.intro.startS) * 10) / 10;
  }
  if (m.credits && m.credits.endS > m.credits.startS) {
    sound.credits = span(m.credits.startS, m.credits.endS, CREDITS_MAX_S) || sound.credits || null;
    marks.creditsFromEndS = Math.round((sample.duration - m.credits.startS) * 10) / 10;
  }
  if (m.story2 && m.story2.atS > 0) {
    // The sting starts after the quiet the split was put in.
    let at = Math.round(m.story2.atS / STEP_S);
    while (at < codes.length && (codes[at] & MASK) && at - m.story2.atS / STEP_S < 50) at += 1;
    sound.sting = span(at * STEP_S, at * STEP_S + 8, STING_MAX_S) || sound.sting || null;
    shape.storiesPerFile = 2;
  } else if (m.story2 === null) {
    shape.storiesPerFile = 1;
    sound.sting = null;
  }
  const picture = Array.isArray(sample.frames) && sample.frames.length ? { intro: sample.frames.slice(0, 120) } : (profile.picture || null);
  return { ...profile, sound, marks, shape, picture, taught: { file: partsOf(sample.ref).name, at: now }, updatedAt: now };
}

// ---------- Title cards (C12.1 "Which episode": a known story's card names a re-encoded copy) ----------

// How long after a story starts its title card is read, and how many of its frames are kept.
const CARD_S = 8;
const CARD_FPS = 2;
const CARD_FRAMES = CARD_S * CARD_FPS;
// How much of a known card's frames must be in a file, and by how much it must beat the next best (two
// stories' cards often share a background; only a clear winner names the story).
const CARD_SHARE = 0.6;
const CARD_MARGIN = 0.2;

/**
 * Where each story's title card is in one file, from its series-matched marks: after the title sequence
 * for the first story, after the sting for the second.
 * @param {?object} marks The file's marks (`intro`, `story2`).
 * @returns {Array<{story: number, startS: number, durS: number}>} The stretches to read (story 0, 1).
 */
function cardWindows(marks) {
  const out = [];
  if (marks && marks.intro && marks.intro.endS > 0) out.push({ story: 0, startS: marks.intro.endS, durS: CARD_S });
  if (marks && marks.story2) {
    const from = Number(marks.story2.endS) > 0 ? marks.story2.endS : (Number(marks.story2.atS) || 0) + 3;
    if (from > 0) out.push({ story: 1, startS: from, durS: CARD_S });
  }
  return out;
}

/**
 * Where to look for a story's title card in a new file of a known show: around where the show's title
 * sequence usually ends, or after the second story's start. Wide, because a cold open moves it.
 * @param {object} profile The show's profile.
 * @param {?number} [storyAtS] Where the file's second story starts.
 * @returns {Array<{story: number, startS: number, durS: number}>} The stretches to read.
 */
function cardSearchWindows(profile, storyAtS = null) {
  const out = [];
  const m = profile.marks || {};
  if (Number.isFinite(m.introStartS) && Number.isFinite(m.introLengthS)) {
    const end = m.introStartS + m.introLengthS;
    out.push({ story: 0, startS: Math.max(0, end - 10), durS: CARD_S + 20 });
  }
  if (storyAtS > 0) out.push({ story: 1, startS: storyAtS, durS: CARD_S + 15 });
  return out;
}

/**
 * Keeps each file's title-card pictures on its known episode (one list of frame hashes per story).
 * @param {object} profile The profile.
 * @param {Map<string, Array<?Array<string>>>} cardsByFile File name -> cards by story.
 * @returns {object} The profile with them.
 */
function withCards(profile, cardsByFile) {
  if (!cardsByFile || !cardsByFile.size) return profile;
  return {
    ...profile,
    episodes: (profile.episodes || []).map((ep) => {
      const cards = cardsByFile.get(ep.file);
      if (!cards || !cards.some((c) => c && c.length)) return ep;
      return { ...ep, cards: cards.map((c) => (c || []).slice(0, CARD_FRAMES)) };
    }),
  };
}

/**
 * The known episode whose title card for a story is in these frames, if one clearly is.
 * @param {object} profile The show's profile.
 * @param {Array<string>} frames Frame hashes read where the card should be.
 * @param {number} story 0 for the first story, 1 for the second.
 * @returns {?{season: ?number, episode: ?number, title: ?string, share: number}} The episode, or null.
 */
function matchCard(profile, frames, story) {
  if (!frames || !frames.length) return null;
  const scored = (profile.episodes || [])
    .filter((ep) => ep.cards && ep.cards[story] && ep.cards[story].length)
    .map((ep) => ({ ep, share: pictureShare(frames, ep.cards[story]) }))
    .sort((a, b) => b.share - a.share);
  if (!scored.length || scored[0].share < CARD_SHARE) return null;
  if (scored[1] && scored[0].share - scored[1].share < CARD_MARGIN) return null;
  const { ep, share } = scored[0];
  const title = ep.stories && ep.stories[story] && ep.stories[story].title ? ep.stories[story].title : ep.title;
  return { season: ep.season, episode: ep.episode, title: title || null, share: Math.round(share * 100) / 100 };
}

/**
 * Everything a profile remembers, in words and numbers for its page (no signatures).
 * @param {object} profile A profile.
 * @returns {object} summarize() plus the episodes, marks, sound lengths, corrections and teaching.
 */
function details(profile) {
  const sound = profile.sound || {};
  return {
    ...summarize(profile),
    episodeList: (profile.episodes || []).map((e) => ({ season: e.season, episode: e.episode, title: e.title, file: e.file, durationS: e.durationS })),
    marks: profile.marks || {},
    sound: { intro: sound.intro ? sound.intro.lengthS : null, credits: sound.credits ? sound.credits.lengthS : null, sting: sound.sting ? sound.sting.lengthS : null },
    picture: !!(profile.picture && profile.picture.intro && profile.picture.intro.length),
    cards: (profile.episodes || []).filter((e) => e.cards && e.cards.some((c) => c && c.length)).length,
    aliases: (profile.identity && profile.identity.aliases) || [],
    examples: (profile.naming && profile.naming.examples) || [],
    corrections: (profile.corrections || []).map((c) => (c.kind === 'name' ? { kind: 'name', from: c.from, at: c.at } : { kind: 'not', file: c.file, at: c.at })),
    taught: profile.taught || null,
  };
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
    picture: !!(profile.picture && profile.picture.intro && profile.picture.intro.length),
    taught: !!profile.taught,
    corrections: (profile.corrections || []).length,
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
  else if (part === 'sound') {
    out.sound = { intro: null, credits: null, sting: null };
    out.picture = null;
    // Title-card pictures are part of what the show looks like.
    out.episodes = (profile.episodes || []).map(({ cards, ...ep }) => { void cards; return ep; });
  }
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
      ...(Array.isArray(e.cards) ? { cards: e.cards.slice(0, 3).map((c) => (Array.isArray(c) ? c.filter((h) => typeof h === 'string' && /^[0-9a-f]{16}$/.test(h)).slice(0, CARD_FRAMES) : [])) } : {}),
      ...(Array.isArray(e.stories) ? { stories: e.stories.slice(0, 3).map((t) => ({ title: t && t.title ? String(t.title).slice(0, 200) : null })) } : {}),
    })),
    marks: {
      introStartS: Number.isFinite(Number(p.marks && p.marks.introStartS)) ? Number(p.marks.introStartS) : null,
      introLengthS: Number.isFinite(Number(p.marks && p.marks.introLengthS)) ? Number(p.marks.introLengthS) : null,
      creditsFromEndS: Number.isFinite(Number(p.marks && p.marks.creditsFromEndS)) ? Number(p.marks.creditsFromEndS) : null,
    },
    picture: p.picture && Array.isArray(p.picture.intro) ? { intro: p.picture.intro.filter((h) => typeof h === 'string' && /^[0-9a-f]{16}$/.test(h)).slice(0, 120) } : null,
    // A name somebody mapped is about the show; what they refused was a file on their computer.
    corrections: (Array.isArray(p.corrections) ? p.corrections : []).filter((c) => c && c.kind === 'name' && c.from).slice(0, 50).map((c) => ({ kind: 'name', from: String(c.from).slice(0, 200), at: Date.now() })),
    learnedAt: Date.now(), updatedAt: Date.now(),
  };
}

/**
 * A profile as an `.rtvshow` file's content: no folders (they are this computer's).
 * @param {object} profile A profile.
 * @returns {object} The file's JSON.
 */
function exportProfile(profile) {
  const corrections = (profile.corrections || []).filter((c) => c.kind === 'name');
  const { taught, ...rest } = profile;
  void taught;
  return { kind: 'reruntv-show', version: PROFILE_VERSION, profile: { ...rest, corrections, naming: { folders: [], examples: (profile.naming && profile.naming.examples) || [] } } };
}

module.exports = {
  cardWindows, cardSearchWindows, withCards, matchCard, CARD_FPS,
  buildProfile, recognize, promoFor, summarize, details, forgetPart, addCorrection, renamesOf, teach, normalizeImportedProfile, exportProfile, profileIdOf, PROFILE_VERSION,
};
