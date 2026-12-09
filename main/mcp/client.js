// The MCP server's connection to the running box (docs/design/21): HTTP to the loopback bridge
// (main/mcp/bridge.js) with a bearer session, and the saved session that keeps it paired across
// restarts. Electron-free; runs in the stdio server's own Node process.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// Where the session token is kept between runs, unless RERUNTV_MCP_SESSION names another file.
const DEFAULT_SESSION_FILE = path.join(os.homedir(), '.reruntv', 'mcp-session.json');
// How long one request to the box may take.
const REQUEST_TIMEOUT_MS = 30000;

/**
 * Creates the client.
 * @param {object} [opts] Options.
 * @param {string} [opts.baseUrl] The bridge, e.g. `http://127.0.0.1:8727`.
 * @param {string} [opts.sessionFile] Where the session token is saved.
 * @param {string} [opts.token] A token to use instead of a saved one.
 * @param {Function} [opts.fetchImpl] fetch, for tests.
 * @returns {object} `{ pair, get, post, hasSession, sessionScope }`.
 */
function createBoxClient(opts = {}) {
  const baseUrl = String(opts.baseUrl || 'http://127.0.0.1:8727').replace(/\/+$/, '');
  const sessionFile = opts.sessionFile || DEFAULT_SESSION_FILE;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  let session = opts.token ? { token: opts.token, scope: '' } : readSession();

  function readSession() {
    try {
      const saved = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
      return saved && typeof saved.token === 'string' && saved.baseUrl === baseUrl ? saved : null;
    } catch (e) { return null; }
  }

  function saveSession(next) {
    session = next;
    try {
      fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
      const tmp = `${sessionFile}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(tmp, sessionFile);
    } catch (e) { /* the session still works for this run */ }
  }

  async function request(method, route, body, extraHeaders = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(`${baseUrl}${route}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(session && session.token ? { Authorization: `Bearer ${session.token}` } : {}),
          ...extraHeaders,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (e) {
      throw new Error(`RerunTV isn't answering at ${baseUrl}. Start RerunTV and switch on SYSTEM › NETWORK › "Let AI assistants read this box".`, { cause: e });
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (res.status === 401 || (res.status === 200 && data === null && /<html/i.test(text))) {
      throw new Error('Not paired with RerunTV yet. Ask for the pairing code shown at SYSTEM › NETWORK › AI ASSISTANTS on the box, then call the pair tool with it.');
    }
    if (!res.ok && !(data && typeof data === 'object')) throw new Error(`RerunTV answered ${res.status}.`);
    if (data && data.error && !res.ok) {
      const err = new Error(data.error);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  return {
    /**
     * Exchanges a pairing code for a session and saves it.
     * @param {string} code The 8-digit code from the box.
     * @returns {Promise<{scope: string}>} The session's scope ('view' or 'control').
     */
    async pair(code) {
      const clean = String(code || '').replace(/\D/g, '');
      if (clean.length !== 8) throw new Error('A pairing code is 8 digits.');
      session = null;
      const data = await request('GET', `/api/mcp/state?pair=${clean}`);
      if (!data || typeof data.token !== 'string') throw new Error('That pairing code was not accepted.');
      saveSession({ token: data.token, scope: data.scope, baseUrl, pairedAt: new Date().toISOString() });
      return { scope: data.scope };
    },
    get: (route) => request('GET', route),
    post: (route, body) => request('POST', route, body || {}),
    hasSession: () => !!(session && session.token),
    sessionScope: () => (session && session.scope) || '',
  };
}

module.exports = { createBoxClient, DEFAULT_SESSION_FILE };
