// The running box's side of the MCP server (docs/design/21).
//
// A small HTTP service on 127.0.0.1 that the stdio MCP server (main/mcp/server.js,
// a separate Node process an MCP client starts) talks to. It does what the LAN
// control routes do, minus everything an assistant doesn't need:
//
//   GET  /api/mcp/state           revision, whether writes are on, what the TV shows
//   GET  /api/mcp/config          config with credentials stripped (sanitizeViewerConfig)
//   POST /api/mcp/library/<m>     library reads (status, getIndex, lastScan), and item updates
//                                 (applyItemUpdates: a write session, a few fields only)
//   POST /api/mcp/commands        a command batch (control scope, writes switched on)
//   POST /api/mcp/tune            tune the TV (control scope, writes switched on)
//
// Pairing and sessions are main/lan/security.js's createLanAccess('mcp'), the same
// gate every LAN service uses: a read code and a write code (the `view` and
// `control` scopes), exchanged for a bearer token. The service is loopback only
// (bound to 127.0.0.1, and a rebound Host header is refused), off by default
// (network.mcpEnabled), and writes need network.mcpWrites as well, read on every
// request. Both switches are under `network`, which REMOTE_DENIED_SETTINGS keeps
// on the host, so neither a LAN client nor an MCP client can turn them on.
//
// A batch is applied through configHost.applyCommands with origin 'client' and
// remote true set HERE, so the host's remote deny-list applies exactly as it does
// to a LAN control client. MCP_COMMAND_TYPES narrows it further to what the
// tools send. Electron-free; main.js injects the host hooks.
const http = require('http');
const { isLoopbackRequest, readJsonBody } = require('../lan/viewer-server');
const { sanitizeViewerConfig } = require('../lan/viewer-projection');
const path = require('path');
const { hasJsonContentType, createLanAccess } = require('../lan/security');

// The bridge's fixed loopback port. The viewer is 8724, the party channel 8726.
const MCP_PORT = 8727;
// Largest command batch body accepted, in bytes.
const MAX_BODY_BYTES = 256 * 1024;
// Library methods an MCP client may call. All of them only read.
const MCP_LIBRARY_METHODS = new Set(['status', 'getIndex', 'lastScan']);
// Library methods that change it: a write session and changes switched on, like a command.
const MCP_LIBRARY_WRITE_METHODS = new Set(['applyItemUpdates']);
// The item fields an assistant may change in the library (a subset of applyItemUpdates' own list).
const MCP_LIBRARY_FIELDS = new Set(['title', 'tags', 'facets', 'kind', 'series', 'rating', 'description']);
// Command types an MCP client may send. Each still goes through the host's
// remote deny-list (main/config/host.js) like any LAN control client's.
const MCP_COMMAND_TYPES = new Set(['settings.set', 'channel.setFields', 'owner.setSettings', 'block.setHours', 'block.setDays', 'block.setPriority', 'item.set']);
// The only channel fields an MCP client may set with channel.setFields.
const MCP_CHANNEL_FIELDS = new Set(['grid']);
// item.set is for the ad pool's traffic fields only (docs/design/20 C6).
const MCP_POOL_FIELDS = new Set(['advertiser', 'category', 'flight', 'dayparts', 'ratings', 'position', 'perDay', 'perHour', 'airs']);

/**
 * Why the MCP bridge refuses a command before the host sees it, or null when it passes on to the host.
 * @param {object} cmd A config command.
 * @returns {?string} The refusal, or null.
 */
function mcpCommandDenial(cmd) {
  if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') return 'Not a command.';
  if (!MCP_COMMAND_TYPES.has(cmd.type)) return `An assistant may not send ${cmd.type}.`;
  if (cmd.type === 'channel.setFields') {
    const fields = cmd.fields && typeof cmd.fields === 'object' ? Object.keys(cmd.fields) : [];
    if (!fields.length || fields.some((f) => !MCP_CHANNEL_FIELDS.has(f))) return 'An assistant may only change a channel\'s grid.';
  }
  if (cmd.type === 'item.set') {
    const fields = cmd.fields && typeof cmd.fields === 'object' ? Object.keys(cmd.fields) : [];
    if (cmd.collection !== 'pool' || !fields.length || fields.some((f) => !MCP_POOL_FIELDS.has(f))) return 'An assistant may only change an ad\'s traffic fields.';
  }
  return null;
}

/**
 * Why the MCP bridge refuses a library update before the library sees it, or null.
 * @param {*} payload The applyItemUpdates payload (`{ updates: [{ id, fields }] }`).
 * @returns {?string} The refusal, or null.
 */
function mcpLibraryDenial(payload) {
  const updates = payload && Array.isArray(payload.updates) ? payload.updates : null;
  if (!updates || !updates.length || updates.length > 200) return 'updates must be 1 to 200 items';
  for (const u of updates) {
    if (!u || typeof u.id !== 'string' || !u.fields || typeof u.fields !== 'object') return 'each update needs an id and fields';
    const keys = Object.keys(u.fields);
    if (!keys.length || keys.some((k) => !MCP_LIBRARY_FIELDS.has(k))) return 'An assistant may only change a library item\'s title, tags, facets, kind, series, rating or description.';
  }
  return null;
}

/**
 * Whether the MCP bridge should run, and whether it may write, per config.
 * @param {?object} config The config.
 * @returns {{enabled: boolean, writes: boolean}} The two switches.
 */
function mcpSwitches(config) {
  const net = (config && config.network) || {};
  return { enabled: !!net.mcpEnabled, writes: !!net.mcpEnabled && !!net.mcpWrites };
}

/**
 * Writes a JSON answer.
 * @param {http.ServerResponse} res The response.
 * @param {number} status The HTTP status.
 * @param {*} body The body to serialise.
 */
function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
}

/**
 * Starts the loopback MCP bridge.
 * @param {object} deps Host hooks.
 * @param {object} deps.access A createLanAccess('mcp', { scopes: ['view', 'control'] }) gate.
 * @param {Function} deps.snapshot Returns `{ config, revision }` (configHost.snapshot).
 * @param {Function} deps.getRevision Returns the host revision.
 * @param {Function} deps.applyCommands configHost.applyCommands.
 * @param {Function} [deps.libraryCall] The library service's `call(method, payload, opts)`.
 * @param {Function} [deps.getBoxState] Returns what the TV last reported (remote:state).
 * @param {Function} [deps.tune] Tunes the TV: `(number) => boolean`.
 * @param {string} [deps.appVersion] The app version, for the state answer.
 * @param {number} [deps.port=MCP_PORT] The port (0 for any, in tests).
 * @returns {{server: http.Server, ready: Promise<boolean>, port: Function}} The server, a promise that resolves once listening (false on error), and the bound port.
 */
function startMcpBridge(deps) {
  const { access, snapshot, getRevision, applyCommands } = deps;
  const port = deps.port === undefined ? MCP_PORT : deps.port;
  const writesOn = () => mcpSwitches(snapshot().config).writes;

  async function handle(req, res) {
    // Loopback only, and only a loopback Host: a webpage in a browser on this
    // machine can reach 127.0.0.1 through a rebound hostname, never with this Host.
    if (!isLoopbackRequest(req)) { sendJson(res, 403, { error: 'This service only answers this computer.' }); return; }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!mcpSwitches(snapshot().config).enabled) { sendJson(res, 503, { error: 'The MCP server is switched off on the box.' }); return; }
    const kind = req.method === 'GET' ? 'read' : 'write';
    if (!(await access.authorize(req, res, url, kind))) return;
    if (req.method !== 'GET' && !hasJsonContentType(req)) { sendJson(res, 403, { error: 'Forbidden' }); return; }

    if (url.pathname === '/api/mcp/state' && req.method === 'GET') {
      sendJson(res, 200, {
        revision: getRevision(),
        appVersion: deps.appVersion || '',
        scope: access.scopeOf(req),
        writes: writesOn(),
        box: typeof deps.getBoxState === 'function' ? deps.getBoxState() : null,
      });
      return;
    }
    if (url.pathname === '/api/mcp/config' && req.method === 'GET') {
      const snap = snapshot();
      sendJson(res, 200, { revision: snap.revision, config: sanitizeViewerConfig(snap.config) });
      return;
    }
    if (url.pathname.startsWith('/api/mcp/library/') && req.method === 'POST') {
      const method = decodeURIComponent(url.pathname.slice('/api/mcp/library/'.length));
      const writing = MCP_LIBRARY_WRITE_METHODS.has(method);
      if ((!MCP_LIBRARY_METHODS.has(method) && !writing) || typeof deps.libraryCall !== 'function') {
        sendJson(res, 403, { ok: false, error: 'That library call is not open to assistants.' });
        return;
      }
      if (writing) {
        if (!access.requireScope(req, res, 'control')) return;
        if (!writesOn()) { sendJson(res, 403, { ok: false, error: 'Changes by assistants are switched off on the box (SYSTEM › NETWORK).' }); return; }
      }
      let payload;
      try { payload = await readJsonBody(req, MAX_BODY_BYTES); } catch (e) { sendJson(res, 400, { ok: false, error: 'Bad request' }); return; }
      const refused = writing ? mcpLibraryDenial(payload) : null;
      if (refused) { sendJson(res, 409, { ok: false, reason: 'denied', error: refused }); return; }
      try {
        sendJson(res, 200, { ok: true, result: await deps.libraryCall(method, payload, { remote: true }) });
      } catch (e) {
        sendJson(res, 409, { ok: false, error: e.message });
      }
      return;
    }
    if ((url.pathname === '/api/mcp/commands' || url.pathname === '/api/mcp/tune') && req.method === 'POST') {
      if (!access.requireScope(req, res, 'control')) return;
      if (!writesOn()) { sendJson(res, 403, { ok: false, error: 'Changes by assistants are switched off on the box (SYSTEM › NETWORK).' }); return; }
      let body;
      try { body = await readJsonBody(req, MAX_BODY_BYTES); } catch (e) { sendJson(res, 400, { ok: false, error: 'Bad request' }); return; }
      if (url.pathname === '/api/mcp/tune') {
        const number = Number(body.channel);
        if (!Number.isFinite(number) || typeof deps.tune !== 'function') { sendJson(res, 400, { ok: false, error: 'channel must be a number' }); return; }
        sendJson(res, 200, { ok: !!deps.tune(number) });
        return;
      }
      const batch = Array.isArray(body.commands) ? body.commands : null;
      if (!batch || !batch.length || batch.length > 20) { sendJson(res, 400, { ok: false, error: 'commands must be 1 to 20 commands' }); return; }
      const denied = batch.map(mcpCommandDenial).find(Boolean);
      if (denied) { sendJson(res, 409, { ok: false, reason: 'denied', error: denied }); return; }
      // origin and remote are facts of this route, never the caller's to choose.
      const result = await applyCommands(batch, {
        id: typeof body.id === 'string' ? body.id.slice(0, 128) : undefined,
        baseRevision: Number.isInteger(body.baseRevision) ? body.baseRevision : undefined,
        client: 'mcp',
        source: 'mcp',
        origin: 'client',
        remote: true,
      });
      sendJson(res, result && result.ok === false ? 409 : 200, result);
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end('Internal error');
      else res.destroy();
    });
  });
  const ready = new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => resolve(true));
  });
  return { server, ready, port: () => (server.address() ? server.address().port : port) };
}

/**
 * The command a person runs once to add this server to Claude Code.
 * @param {object} where Where the app is.
 * @param {string} where.appPath The app's root (app.getAppPath(); inside app.asar when packaged).
 * @param {boolean} where.packaged Whether this is the installed app.
 * @param {string} where.execPath The app's executable (process.execPath).
 * @returns {string} The `claude mcp add` command.
 */
function connectCommand({ appPath, packaged, execPath }) {
  // The packaged build has Electron's run-as-Node fuse off, so the app runs the server itself (main.js --mcp).
  if (packaged) return `claude mcp add reruntv -- "${execPath}" --mcp`;
  return `claude mcp add reruntv -- node "${path.join(appPath, 'scripts', 'mcp-server.js')}"`;
}

/**
 * Wires the MCP service into the host: the setup row's IPC, the TV's reported state, and (when
 * switched on at start-up) the bridge itself.
 * @param {object} deps Host hooks.
 * @param {object} deps.ipcMain Electron's ipcMain.
 * @param {object} deps.bootConfig Config as loaded at start-up (decides whether the bridge runs).
 * @param {string} deps.userDataDir Where paired sessions are remembered.
 * @param {Function} deps.snapshot configHost.snapshot.
 * @param {Function} deps.getRevision configHost.getRevision.
 * @param {Function} deps.applyCommands configHost.applyCommands.
 * @param {Function} [deps.libraryCall] The library service's call.
 * @param {Function} deps.tune `(number) => boolean`.
 * @param {string} deps.command The connect command (connectCommand).
 * @param {string} [deps.appVersion] The app version.
 * @param {number} [deps.sessionTtlMs] How long a paired session is remembered.
 * @returns {Promise<object>} `{ access, running }`.
 */
async function registerMcpHost(deps) {
  const { ipcMain } = deps;
  let boxState = null;
  // The same snapshot the companion app reads; a second listener beside its own.
  ipcMain.on('remote:state', (event, state) => {
    if (!state || typeof state !== 'object' || state.companionReply) return;
    boxState = { ...(boxState || {}), ...state };
  });
  const switches = mcpSwitches(deps.bootConfig);
  let access = null;
  let running = false;
  if (switches.enabled) {
    access = createLanAccess('mcp', {
      scopes: ['view', 'control'],
      readLimit: 600,
      writeLimit: 60,
      sessionsFile: path.join(deps.userDataDir, 'lan-sessions', 'mcp.json'),
      sessionTtlMs: deps.sessionTtlMs,
    });
    const bridge = startMcpBridge({
      access,
      snapshot: deps.snapshot,
      getRevision: deps.getRevision,
      applyCommands: deps.applyCommands,
      libraryCall: deps.libraryCall,
      getBoxState: () => boxState,
      tune: deps.tune,
      appVersion: deps.appVersion,
    });
    running = await bridge.ready;
  }
  // The setup row (SYSTEM › NETWORK › AI ASSISTANTS), host window only. The row shows the write code
  // only while its own copy of config allows writes (the host may not have that save yet when it asks);
  // a write session is refused by the bridge whenever writes are off, whatever code paired it.
  ipcMain.handle('mcp:getStatus', async () => {
    const live = mcpSwitches(deps.snapshot().config);
    return {
      enabled: live.enabled,
      writes: live.writes,
      running,
      restartNeeded: live.enabled !== running,
      url: `http://127.0.0.1:${MCP_PORT}`,
      command: deps.command,
      readCode: running && access ? access.pairingCodes.view : null,
      writeCode: running && access ? access.pairingCodes.control : null,
      sessions: running && access ? access.sessionCounts() : {},
    };
  });
  ipcMain.handle('mcp:forgetSessions', async () => (access ? access.revokeAll() : 0));
  return { access, running };
}

module.exports = { startMcpBridge, registerMcpHost, connectCommand, mcpCommandDenial, mcpLibraryDenial, mcpSwitches, MCP_PORT, MCP_LIBRARY_METHODS, MCP_COMMAND_TYPES };
