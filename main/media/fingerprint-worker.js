// Runs series matching (fingerprint.js matchSeries) in its own Electron utility process, so comparing a
// long series never holds up the main process. Started per request by the fingerprint service's
// `runMatch`, at below-normal priority; it answers one message and exits.
//
// In:  { episodes: [{ codes, tail, duration, contentEndS }] } with `codes` and `tail` as the cache's
//      base64 text (null when missing).
// Out: { results: [{ marks, partners }] } or { error }.
const { matchSeries, unpackCodes, unpackFrames } = require('./fingerprint');

process.parentPort.once('message', async (event) => {
  try {
    const episodes = (event.data && event.data.episodes || []).map((ep) => ({
      codes: ep.codes ? unpackCodes(ep.codes) : null,
      tail: ep.tail ? unpackFrames(ep.tail) : null,
      duration: ep.duration,
      contentEndS: ep.contentEndS,
    }));
    const results = await matchSeries(episodes, { yieldNow: async () => {} });
    process.parentPort.postMessage({ results });
  } catch (e) {
    process.parentPort.postMessage({ error: e && e.message ? e.message : String(e) });
  }
  process.exit(0);
});
