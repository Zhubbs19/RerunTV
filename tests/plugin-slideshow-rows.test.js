// Photo slideshows in first-party plugins that read schedule rows: a
// slideshow row's `file.path` is its photo FOLDER, not a video. The channel
// mosaic (plugins/mosaic) shows the photo due now instead of loading the
// folder, and the Tape Deck planner (plugins/tape-deck) holds the slot as a
// slate instead of asking ffmpeg to cut a folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const pluginUrl = (id) => pathToFileURL(path.join(__dirname, '..', 'plugins', id, 'renderer.js')).href;

const registered = { services: {}, channelTypes: {} };
globalThis.window = globalThis.window || {};
globalThis.window.api = globalThis.window.api || {};
globalThis.window.RCBPlugins = {
  registerChannelType(id, def) { registered.channelTypes[id] = def; },
  registerRendererService(id, svc) { registered.services[id] = svc; },
  registerCoreHook() {},
  registerInterrupt() {},
  ctx: { settings: { getPluginSettings: () => ({}), updatePluginSettings() {} } },
};

const slideshow = {
  kind: 'slideshow', path: '/photos/Trip', photoSeconds: 5, duration: 15,
  photos: ['/photos/Trip/a.jpg', '/photos/Trip/b.jpg', '/photos/Trip/c.jpg'],
  folder: null, source: 'local',
};

// ---------- mosaic ----------

test('mosaic: a slideshow tile shows the photo due at its program offset', async () => {
  const { slideshowPhotoAt, liveEntry } = await import(pluginUrl('mosaic'));
  assert.equal(slideshowPhotoAt(slideshow, 0), '/photos/Trip/a.jpg');
  assert.equal(slideshowPhotoAt(slideshow, 5), '/photos/Trip/b.jpg');
  assert.equal(slideshowPhotoAt(slideshow, 9.9), '/photos/Trip/b.jpg');
  assert.equal(slideshowPhotoAt(slideshow, 999), '/photos/Trip/c.jpg', 'clamps to the last photo');
  // Same seconds-per-photo clamp as core: 0 means the 2 s minimum.
  assert.equal(slideshowPhotoAt({ ...slideshow, photoSeconds: 0 }, 2), '/photos/Trip/b.jpg');
  assert.equal(slideshowPhotoAt({ path: '/v/a.mp4', duration: 30 }, 3), null);
  assert.equal(slideshowPhotoAt({ ...slideshow, photos: [] }, 3), null);

  const now = 1_000_000;
  const ctx = {
    viewNow: () => now,
    channels: {
      getChannelSchedule: (ch) => [{ start: now - 7000, end: now + 8000, file: ch.files[0] }],
      // Program time runs 2 s behind air time here, as if a break had aired.
      videoSecondsAt: (file, airS) => airS - 2,
    },
  };
  const live = liveEntry(ctx, { number: 3, files: [slideshow] });
  assert.equal(live.offset, 5);
  assert.equal(live.photo, '/photos/Trip/b.jpg', 'uses program time, not air time');

  const video = liveEntry(ctx, { number: 4, files: [{ path: '/v/a.mp4', duration: 30 }] });
  assert.equal(video.photo, null);
  assert.equal(video.entry.file.path, '/v/a.mp4');

  assert.equal(liveEntry(ctx, { number: 5, files: [{ ...slideshow, photos: [] }] }), null,
    'an empty slideshow is no signal, not a folder loaded as video');
});

// ---------- tape deck ----------

test('tape deck: a slideshow row plans as a slate, the videos around it still cut', async () => {
  // The module starts a 30 s schedule timer on load; keep it from holding
  // the test process open.
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  try {
    await import(pluginUrl('tape-deck'));
  } finally {
    globalThis.setInterval = realSetInterval;
  }
  const service = registered.services['tape-deck'];
  assert.ok(service && typeof service.plan === 'function');

  const video = { path: '/v/show.mp4', duration: 600, title: 'SHOW' };
  const rows = [
    { start: 0, end: 10_000, file: video },
    { start: 10_000, end: 25_000, file: slideshow },
    { start: 25_000, end: 40_000, file: { ...video, path: '/v/next.mp4', title: 'NEXT' } },
  ];
  globalThis.window.RCBPlugins.ctx = {
    ...globalThis.window.RCBPlugins.ctx,
    channels: {
      resolveBreakAt: () => null,
      nextBreakBoundary: () => Infinity,
      getChannelSchedule: (ch, from, to) => rows.filter((r) => r.end > from && r.start < to),
      getDisplayTitle: (file) => (file.kind === 'slideshow' ? 'TRIP' : file.title),
    },
  };

  const segments = service.plan({ number: 7 }, 5_000, 30_000);
  assert.deepEqual(segments.map((s) => s.kind), ['content', 'slate', 'content']);
  const [first, photos, last] = segments;
  assert.equal(first.path, '/v/show.mp4');
  assert.deepEqual([first.inSeconds, first.outSeconds], [5, 10]);
  assert.equal(photos.path, undefined, 'never a segment pointing at the photo folder');
  assert.equal(photos.slideshow, true);
  assert.equal(photos.label, 'TRIP');
  assert.equal(photos.outSeconds - photos.inSeconds, 15, 'holds the slideshow\'s whole slot');
  assert.equal(last.path, '/v/next.mp4');
  assert.deepEqual([last.inSeconds, last.outSeconds], [0, 5]);
  assert.ok(!segments.some((s) => s.path === slideshow.path));
});
