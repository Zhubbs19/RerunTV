// Photo slideshows as channel content (renderer/js/core/slideshow.js): a folder
// of photos is one program entry, which photo is up is a pure function of the
// program offset, and the schedule (guide listing, break plan) treats the
// entry like any other program. Also the main-process photo folder scan.
process.env.TZ = 'America/New_York'; // before any Date use
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false }), api: {} };
const load = (name) => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', name)).href);

const D0 = new Date(2026, 11, 1, 8, 0, 0, 0).getTime();

test('a slideshow entry is one program of photos x seconds', async () => {
  const s = await load('core/slideshow.js');
  const entry = s.buildSlideshowEntry({ folderPath: '/photos/Trip', photos: ['/photos/Trip/a.jpg', '/photos/Trip/b.jpg', ''], photoSeconds: 5 });
  assert.equal(entry.kind, 'slideshow');
  assert.equal(entry.path, '/photos/Trip');
  assert.deepEqual(entry.photos, ['/photos/Trip/a.jpg', '/photos/Trip/b.jpg']);
  assert.equal(entry.duration, 10);
  assert.equal(entry.folder, null);
  assert.ok(s.isSlideshowFile(entry));
  assert.ok(!s.isSlideshowFile({ path: '/v/a.mp4', duration: 30 }));
  assert.ok(!s.isSlideshowFile(null));
});

test('seconds per photo is clamped and defaults sensibly', async () => {
  const s = await load('core/slideshow.js');
  assert.equal(s.clampPhotoSeconds('abc'), s.DEFAULT_PHOTO_SECONDS);
  assert.equal(s.clampPhotoSeconds(0), s.MIN_PHOTO_SECONDS);
  assert.equal(s.clampPhotoSeconds(99999), s.MAX_PHOTO_SECONDS);
  assert.equal(s.clampPhotoSeconds(7.4), 7);
  assert.equal(s.buildSlideshowEntry({ folderPath: '/p', photos: ['/p/a.jpg'] }).photoSeconds, s.DEFAULT_PHOTO_SECONDS);
});

test('updating a slideshow keeps its other fields and recomputes its length', async () => {
  const s = await load('core/slideshow.js');
  const entry = { ...s.buildSlideshowEntry({ folderPath: '/p', photos: ['/p/a.jpg', '/p/b.jpg'], photoSeconds: 4 }), title: 'Summer' };
  const slower = s.updateSlideshowEntry(entry, { photoSeconds: 10 });
  assert.equal(slower.duration, 20);
  assert.equal(slower.title, 'Summer');
  assert.deepEqual(slower.photos, entry.photos);
  const more = s.updateSlideshowEntry(entry, { photos: ['/p/a.jpg', '/p/b.jpg', '/p/c.jpg'] });
  assert.equal(more.duration, 12);
  assert.equal(more.photoSeconds, 4);
  assert.notEqual(more, entry);
  assert.equal(entry.duration, 8, 'the original is not changed');
});

test('the photo on screen is a pure function of the program offset', async () => {
  const s = await load('core/slideshow.js');
  const entry = s.buildSlideshowEntry({ folderPath: '/p', photos: ['/p/1.jpg', '/p/2.jpg', '/p/3.jpg'], photoSeconds: 10 });
  assert.deepEqual(s.slideshowFrameAt(entry, 0), { index: 0, photo: '/p/1.jpg', remainingS: 10 });
  assert.deepEqual(s.slideshowFrameAt(entry, 12.5), { index: 1, photo: '/p/2.jpg', remainingS: 7.5 });
  assert.equal(s.slideshowFrameAt(entry, 29.9).index, 2);
  // Past the end (rounding at the boundary) stays on the last photo.
  assert.equal(s.slideshowFrameAt(entry, 31).index, 2);
  assert.equal(s.slideshowFrameAt(entry, 31).remainingS, 0);
  assert.equal(s.slideshowFrameAt({ ...entry, photos: [] }, 0), null);
});

test('a slideshow is one guide entry between programs, and keeps its photos through the break plan', async () => {
  const state = await load('core/state.js');
  const schedule = await load('core/schedule.js');
  const fit = await load('core/fit.js');
  const s = await load('core/slideshow.js');
  state.S.config = {
    commercials: { timing: 'interval', intervalMinutes: 15, podMin: 2, podMax: 2 },
    interstitials: {
      pool: [{ id: 'a', type: 'commercial', channelAffinity: 'any', weight: 1, file: { path: 'a.mp4', duration: 30 } }],
      presets: [], flows: [],
    },
    stationId: { enabled: false },
  };
  state.bumpConfigGeneration();
  const photos = Array.from({ length: 300 }, (_, i) => `/p/${String(i).padStart(3, '0')}.jpg`);
  const show = s.buildSlideshowEntry({ folderPath: '/p', photos, photoSeconds: 8 }); // 40 minutes of photos
  const ch = {
    number: 9, name: 'PHOTOS', anchor: D0, adsEnabled: true, blocks: [],
    files: [{ path: '/v/news.mp4', duration: 600 }, show],
  };
  const rows = schedule.getChannelSchedule(ch, D0, D0 + 3 * 3600000);
  assert.ok(!rows.truncated, 'hundreds of photos do not hit the listing cap');
  const slideshowRows = rows.filter((r) => s.isSlideshowFile(r.file));
  assert.ok(slideshowRows.length >= 2, 'the slideshow airs as whole program rows');
  assert.ok(rows.length < 20);
  // The airing copy carries the photos, and the photo is the one its seek offset says.
  const at = slideshowRows[0].start + 5 * 60000;
  const pos = schedule.computeSourcePosition(schedule.resolveActiveSource(ch, at), at, { ignoreContentLost: true });
  assert.ok(s.isSlideshowFile(pos.file));
  assert.equal(pos.file.path, '/p');
  const frame = s.slideshowFrameAt(pos.file, fit.seekOffsetOf(pos));
  assert.equal(frame.photo, photos[Math.floor(fit.seekOffsetOf(pos) / 8)]);
  // Never written back as an airing copy: plainFileEntry restores the program length.
  assert.equal(fit.plainFileEntry(pos.file).duration, show.duration);
  assert.ok(s.isSlideshowFile(fit.plainFileEntry(pos.file)));
});

test('the photo folder scan finds images, skipping hidden files and NAS thumbnails', async () => {
  const { scanFolderForPhotos, scanFolderForVideos } = require('../main/media/media.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-photos-'));
  try {
    const touch = (rel) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), '');
    };
    ['b.JPG', 'a.png', 'sub/c.webp', 'notes.txt', 'clip.mp4', '.hidden.jpg', '.thumbnails/t.jpg', '@eaDir/x.jpg'].forEach(touch);
    const photos = await scanFolderForPhotos(root);
    assert.deepEqual(photos.map((p) => path.relative(root, p)), ['a.png', 'b.JPG', path.join('sub', 'c.webp')]);
    const videos = await scanFolderForVideos(root);
    assert.deepEqual(videos.map((p) => path.relative(root, p)), ['clip.mp4']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('background music loops its tracks and is a pure function of the program offset', async () => {
  const s = await load('core/slideshow.js');
  const show = s.buildSlideshowEntry({ folderPath: '/p', photos: ['/p/1.jpg', '/p/2.jpg'], photoSeconds: 60 });
  assert.equal(s.slideshowMusicAt(show, 10), null, 'no music, nothing to play');
  assert.ok(!s.hasSlideshowMusic(show));
  const music = s.buildSlideshowMusic({
    kind: 'folder', ref: '/m',
    tracks: [{ path: '/m/a.mp3', duration: 30 }, { path: '/m/bad.mp3', duration: 0 }, { path: '/m/b.mp3', duration: 45 }],
  });
  assert.deepEqual(music.tracks.map((t) => t.path), ['/m/a.mp3', '/m/b.mp3'], 'unreadable tracks are dropped');
  const withMusic = s.withSlideshowMusic(show, music);
  assert.ok(s.hasSlideshowMusic(withMusic));
  assert.equal(withMusic.duration, show.duration, 'music never changes the program length');
  assert.deepEqual(s.slideshowMusicAt(withMusic, 0), { index: 0, track: music.tracks[0], offsetS: 0, remainingS: 30 });
  assert.deepEqual(s.slideshowMusicAt(withMusic, 40), { index: 1, track: music.tracks[1], offsetS: 10, remainingS: 35 });
  // 75 s of music, looped: 100 s in is 25 s into the first track again.
  assert.deepEqual(s.slideshowMusicAt(withMusic, 100), { index: 0, track: music.tracks[0], offsetS: 25, remainingS: 5 });
  const silent = s.withSlideshowMusic(withMusic, null);
  assert.ok(!('music' in silent));
  assert.ok(s.hasSlideshowMusic(withMusic), 'the original is not changed');
});

test('a slideshow keeps its music through photo-time changes', async () => {
  const s = await load('core/slideshow.js');
  const show = s.withSlideshowMusic(
    s.buildSlideshowEntry({ folderPath: '/p', photos: ['/p/1.jpg'], photoSeconds: 5 }),
    s.buildSlideshowMusic({ kind: 'file', ref: '/m/a.mp3', tracks: [{ path: '/m/a.mp3', duration: 200 }] }),
  );
  const slower = s.updateSlideshowEntry(show, { photoSeconds: 20 });
  assert.equal(slower.music, show.music);
  assert.equal(slower.duration, 20);
});

test('the music folder scan finds audio files only', async () => {
  const { scanFolderForKind } = require('../main/media/media.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-music-'));
  try {
    ['b.mp3', 'a.FLAC', 'cover.jpg', 'clip.mp4', '.hidden.mp3', 'disc 2/c.m4a'].forEach((rel) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), '');
    });
    const rel = (list) => list.map((p) => path.relative(root, p));
    assert.deepEqual(rel(await scanFolderForKind(root, 'audio')), ['a.FLAC', 'b.mp3', path.join('disc 2', 'c.m4a')]);
    assert.deepEqual(rel(await scanFolderForKind(root, 'photo')), ['cover.jpg']);
    assert.deepEqual(rel(await scanFolderForKind(root, null)), ['clip.mp4']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('shuffled music is deterministic, reshuffles each pass, and never repeats a song across a pass', async () => {
  const s = await load('core/slideshow.js');
  const tracks = Array.from({ length: 6 }, (_, i) => ({ path: `/m/${i}.mp3`, duration: 10 }));
  const show = s.withSlideshowMusicOptions(s.withSlideshowMusic(
    s.buildSlideshowEntry({ folderPath: '/p', photos: ['/p/1.jpg'], photoSeconds: 5 }),
    s.buildSlideshowMusic({ kind: 'folder', ref: '/m', tracks }),
  ), { shuffle: true });
  assert.equal(show.music.shuffle, true);
  const passOrder = (pass) => Array.from({ length: 6 }, (_, i) => s.slideshowMusicAt(show, pass * 60 + i * 10 + 1).track.path);
  const orders = Array.from({ length: 30 }, (_, pass) => passOrder(pass));
  orders.forEach((order) => assert.deepEqual([...order].sort(), tracks.map((t) => t.path), 'each pass plays every song once'));
  assert.deepEqual(passOrder(3), orders[3], 'the same instant always gives the same song');
  assert.ok(new Set(orders.map((o) => o.join())).size > 1, 'passes are not all in the same order');
  assert.ok(orders.some((o) => o.join() !== tracks.map((t) => t.path).join()), 'shuffled, not listed order');
  for (let p = 1; p < orders.length; p++) assert.notEqual(orders[p][0], orders[p - 1][5], `pass ${p} starts on a new song`);
  // Position within the song is unaffected by the order.
  assert.equal(s.slideshowMusicAt(show, 64.5).offsetS, 4.5);
  // Fewer than three songs: shuffle has nothing useful to do, listed order it is.
  const two = s.withSlideshowMusicOptions(s.withSlideshowMusic(show, s.buildSlideshowMusic({ kind: 'folder', ref: '/m', tracks: tracks.slice(0, 2) })), { shuffle: true });
  assert.equal(s.slideshowMusicAt(two, 21).track.path, '/m/0.mp3');
  const off = s.withSlideshowMusicOptions(show, { shuffle: false });
  assert.ok(!('shuffle' in off.music));
  assert.equal(s.slideshowMusicAt(off, 1).track.path, '/m/0.mp3');
});

test('music volume is clamped, defaults to full, and keeps the songs', async () => {
  const s = await load('core/slideshow.js');
  const show = s.withSlideshowMusic(
    s.buildSlideshowEntry({ folderPath: '/p', photos: ['/p/1.jpg'] }),
    s.buildSlideshowMusic({ kind: 'file', ref: '/m/a.mp3', tracks: [{ path: '/m/a.mp3', duration: 100 }] }),
  );
  assert.equal(s.slideshowMusicGain(show), 1);
  assert.equal(s.slideshowMusicGain(null), 1);
  const quiet = s.withSlideshowMusicOptions(show, { volume: 35 });
  assert.equal(quiet.music.volume, 35);
  assert.equal(s.slideshowMusicGain(quiet), 0.35);
  assert.deepEqual(quiet.music.tracks, show.music.tracks);
  assert.equal(s.clampMusicVolume(150), 100);
  assert.equal(s.clampMusicVolume(-5), 0);
  assert.equal(s.clampMusicVolume(''), s.DEFAULT_MUSIC_VOLUME);
  assert.ok(!('volume' in s.withSlideshowMusicOptions(quiet, { volume: 100 }).music), 'full volume is the default, not stored');
  assert.equal(s.withSlideshowMusicOptions(quiet, { shuffle: true }).music.volume, 35, 'changing shuffle keeps the volume');
  assert.ok(!('music' in s.withSlideshowMusicOptions(s.withSlideshowMusic(show, null), { volume: 20 })));
});
