// ---------- LAN viewer (Jellyfin-style multi-device watching) ----------
// A LAN-facing server, independent from the remote-control server, that
// serves the *entire renderer bundle* to any browser on the network — not
// just button-press relaying. A connecting device becomes a second, fully
// independent instance of the same renderer code (see
// renderer/js/browser-api-shim.js, loaded only when Electron's own
// preload-provided window.api isn't present), computing its own live
// schedule state from the same config rather than the host proxying
// frames/decisions to it — so every existing feature (breaks, bumpers, CRT
// effects, time machine) works identically with nothing new to keep in
// sync. The server is opt-in and every request is authenticated through a
// short host-visible pairing code before any config, plugin, or media bytes
// leave the machine.
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { getConfigPath, loadConfig, getConfigVersion } = require('../config/config');
const { handoffInfo, saveRemoteProfile, MAX_PROFILE_BYTES } = require('./tv-client');
const { serveFile, serveMediaRef, pipeWebResponse } = require('../media/protocol');
const { trackConnection } = require('./connections');
const { VIEWER_PORT } = require('./lan');
const { isPathContained } = require('../util/path-safety');
const { createLanAccess, requestIp, originMatchesHost, hasJsonContentType, hasMultipartContentType } = require('./security');
const { resolveViewerPluginFile, projectPluginForViewer } = require('./plugin-files');
const { listDirectory } = require('./control-browse');
const { receiveAssetUpload } = require('./asset-upload');
const {
  VIDEO_EXTENSIONS, IMAGE_EXTENSIONS, AUDIO_EXTENSIONS, scanFolderForKind,
} = require('../media/media');
const { sanitizeViewerConfig, createViewerProjection } = require('./viewer-projection');
// This module is two directories below the application root.  Keep these
// paths rooted there: a single `..` resolves to main/, which has neither the
// package manifest nor the renderer bundle after the main-process split.
const { version: APP_VERSION } = require('../../package.json');

// The renderer bundle served to viewers.
const RENDERER_DIR = path.join(__dirname, '..', '..', 'renderer');
// docs/design/06 §4: command batches are small. A template or an import is a
// separate upload endpoint, not this one.
const MAX_COMMAND_BYTES = 256 * 1024;
// What a control client's folder browser will list, per kind of thing it is
// picking. Anything not named here is a folder or is not shown at all — the
// browser is for choosing media, not for reading the host's disks.
const BROWSE_FILTERS = {
  video: VIDEO_EXTENSIONS,
  image: IMAGE_EXTENSIONS,
  audio: AUDIO_EXTENSIONS,
  folder: new Set(),
};
// How many recent events the viewer remote bridge keeps for polling clients.
const VIEWER_REMOTE_EVENT_LIMIT = 128;
// Event-bus channels that may be published to paired viewers.
const VIEWER_REMOTE_CHANNELS = new Set([
  'remote:command',
  'remote:tune',
  'remote:setChannelFlag',
  'companion:configChanged',
  // The host wrote a config change a viewer would see (config-host.js's
  // change announcer). Carries no data; the viewer refetches /api/config.
  'config:changed',
  // The commands the host just applied (docs/design/05 §2.2). Unlike
  // config:changed this carries real config values — including host paths —
  // so /api/remote-events drops it for anything but a control session. See
  // CONTROL_ONLY_CHANNELS below.
  'config:applied',
  'personal:changed',
  'client:handoff',
  'session:changed',
  // Companion app's party/alerts relays (plugins/companion-app/main.js).
  // In headless/server mode there's no mainWindow to receive these over
  // IPC at all — a paired LAN viewer is the only possible display, so
  // these must also be publishable to the viewer bridge, not just
  // whitelisted for the (host-only, in normal mode) mainWindow path.
  'party:reaction',
  'party:triggerTrivia',
  'companion:triggerNews',
  'companion:setTicker',
]);

// Events on the shared bus that a `view` session must never receive. The bus
// is one list read by every paired device, so the filter is applied per request
// against that request's own scope rather than at publish time.
const CONTROL_ONLY_CHANNELS = new Set(['config:applied']);

/**
 * Reads and parses a small JSON request body.
 * @param {http.IncomingMessage} req The request.
 * @param {number} [maxBytes=8192] Largest body accepted.
 * @returns {Promise<object>} The parsed body (an empty body is `{}`).
 */
function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

/**
 * Creates the event bus paired viewers poll: a bounded, sequence-numbered list of allowed events plus the host's latest now-playing state.
 * @returns {object} `{ publish, updateState, getState, read }`.
 */
function createViewerRemoteBridge() {
  let latestState = { number: null, name: null };
  let sequence = 0;
  const events = [];
  return {
    publish(channel, data) {
      if (!VIEWER_REMOTE_CHANNELS.has(channel)) return false;
      sequence += 1;
      events.push({ sequence, channel, data });
      if (events.length > VIEWER_REMOTE_EVENT_LIMIT) events.shift();
      return true;
    },
    updateState(state) {
      if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
      latestState = { ...state };
      return true;
    },
    getState: () => ({ ...latestState }),
    read(after) {
      const hasCursor = after !== null && after !== undefined && after !== '';
      const cursor = Number(after);
      return {
        cursor: sequence,
        events: hasCursor && Number.isSafeInteger(cursor)
          ? events.filter((event) => event.sequence > cursor)
          : [],
      };
    },
  };
}

/**
 * Escapes a value for HTML text or attribute use.
 * @param {*} value The value (null and undefined become empty).
 * @returns {string} The escaped text.
 */
function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Whether a request comes from this machine and names a loopback Host on this server's own port.
 * @param {http.IncomingMessage} req The request.
 * @returns {boolean} True for a genuine local request.
 */
function isLoopbackRequest(req) {
  const ip = requestIp(req);
  if (!(ip === '::1' || ip === '127.0.0.1' || ip.startsWith('127.')
    || ip.startsWith('::ffff:127.'))) return false;
  // The socket address alone is not enough: a webpage in the user's own
  // browser can reach 127.0.0.1 too (DNS rebinding points an attacker's
  // hostname at it). Only a Host header naming a loopback address on this
  // server's own port passes, so a rebound hostname is refused.
  let hostUrl;
  try { hostUrl = new URL(`http://${req.headers.host || ''}`); } catch (e) { return false; }
  const hostname = hostUrl.hostname;
  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') return false;
  const localPort = req.socket && req.socket.localPort;
  return !localPort || Number(hostUrl.port || 80) === localPort;
}

/**
 * HTML of the loopback-only `/server` control page (pairing codes, viewer links, stop button).
 * @param {object} opts Page inputs.
 * @param {object} opts.access The viewer's LAN access gate (pairing codes).
 * @param {object} opts.state `{ viewerUrls, companionUrls }` to list.
 * @param {string} opts.controlToken Token the stop button must send.
 * @param {boolean} opts.canStop Whether to offer the stop button.
 * @returns {string} The full HTML document.
 */
function controlPage({ access, state, controlToken, canStop }) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const viewerUrls = Array.isArray(state.viewerUrls) ? state.viewerUrls : [];
  const companionUrls = Array.isArray(state.companionUrls) ? state.companionUrls : [];
  const linkRows = viewerUrls.map((entry) => `
    <a class="url-card" href="${escapeHtml(entry.url)}" target="_blank" rel="noopener">
      <strong>${escapeHtml(entry.name || 'Network adapter')}</strong><span>${escapeHtml(entry.url)}</span>
    </a>`).join('') || '<p class="muted">No LAN adapter is currently available.</p>';
  const companionRows = companionUrls.map((entry) => `
    <a class="url-card compact" href="${escapeHtml(entry.url)}" target="_blank" rel="noopener">
      <strong>${escapeHtml(entry.name || 'Companion')}</strong><span>${escapeHtml(entry.url)}</span>
    </a>`).join('');
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'">
<title>RerunTV Server</title><style>
:root{color-scheme:dark;font-family:Inter,Segoe UI,system-ui,sans-serif;background:#050913;color:#f4f7ff}
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(circle at 50% 0,#182d5b 0,#081124 42%,#03060d 100%)}
main{width:min(760px,calc(100% - 32px));margin:0 auto;padding:42px 0 64px}.eyebrow{color:#63d9f5;font:800 12px/1.2 monospace;letter-spacing:.2em}
h1{margin:8px 0 4px;color:#ffd447;font:900 clamp(34px,7vw,58px)/1 'Arial Narrow',sans-serif;letter-spacing:.06em;text-shadow:3px 3px #02040a}
.status{display:inline-flex;align-items:center;gap:8px;margin:10px 0 28px;color:#9ff3b0;font-weight:800}.dot{width:10px;height:10px;border-radius:50%;background:#42dc71;box-shadow:0 0 14px #42dc71}
.panel{margin:14px 0;padding:22px;background:linear-gradient(180deg,#152b59,#0b1936);border:1px solid #345486;box-shadow:3px 3px #02050b}
h2{margin:0 0 10px;color:#f4f7ff;font:800 18px/1.2 'Arial Narrow',sans-serif;letter-spacing:.08em}.pair{display:flex;align-items:center;justify-content:space-between;gap:20px}
.code{color:#ffd447;font:900 clamp(34px,8vw,56px)/1 monospace;letter-spacing:.16em}.muted{color:#aebbd4;line-height:1.55}.url-card{display:block;margin-top:10px;padding:14px 16px;color:#fff;text-decoration:none;background:#07152f;border:2px solid #416ba1}
.url-card:hover,.url-card:focus{color:#07111f;background:#ffd447;border-color:#fff;outline:3px solid #63d9f5}.url-card strong,.url-card span{display:block}.url-card span{margin-top:4px;font:600 13px/1.35 monospace;overflow-wrap:anywhere}.compact{padding:10px 14px}
.steps{margin:0;padding-left:22px;color:#d9e1f1;line-height:1.65}button{width:100%;min-height:52px;margin-top:12px;color:#fff;background:#8b2530;border:2px solid #ff6b72;font:800 16px monospace;letter-spacing:.08em;cursor:pointer}
button:hover,button:focus{background:#cf3442;outline:3px solid #fff}.stopped{color:#ffd447;font-weight:800}@media(max-width:560px){main{padding-top:24px}.panel{padding:17px}.pair{align-items:flex-start;flex-direction:column}}
</style></head><body><main><div class="eyebrow">HEADLESS VIEWER CONTROL</div><h1>RERUNTV SERVER</h1><div class="status"><span class="dot"></span>ONLINE // PORT ${VIEWER_PORT}</div>
<section class="panel"><div class="pair"><div><h2>TV PAIRING CODE</h2><p class="muted">Enter this once when the Android TV viewer asks to pair. This code only lets a device watch.</p></div><div class="code">${escapeHtml(access.pairingCode)}</div></div></section>
${access.pairingCodes && access.pairingCodes.control ? `<section class="panel"><div class="pair"><div><h2>CONTROL PAIRING CODE</h2><p class="muted">A separate code for a device that may also CHANGE settings. This page is only reachable from this machine, so the code never travels over the network. Plugin installs, permissions and updates stay on the host either way.</p></div><div class="code">${escapeHtml(access.pairingCodes.control)}</div></div></section>` : ''}
<section class="panel"><h2>CONNECT THE ANDROID TV APP</h2><ol class="steps"><li>Open RerunTV on the TV.</li><li>Choose SCAN. The headless server is advertised automatically.</li><li>Press CONNECT, then enter the pairing code above.</li></ol></section>
<section class="panel"><h2>VIEWER ADDRESSES</h2>${linkRows}</section>
${companionRows ? `<section class="panel"><h2>COMPANION / REMOTE</h2>${companionRows}</section>` : ''}
${canStop ? '<section class="panel"><h2>SERVER POWER</h2><p class="muted">Stops playback and disconnects every viewer cleanly.</p><button id="stop" type="button">STOP RERUNTV SERVER</button><p id="stop-status" class="stopped" hidden>Server is stopping. You may close this page.</p></section>' : ''}
</main>${canStop ? `<script nonce="${nonce}">document.getElementById('stop').addEventListener('click',async()=>{const b=document.getElementById('stop');b.disabled=true;b.textContent='STOPPING…';try{await fetch('/server/stop',{method:'POST',headers:{'X-RerunTV-Control':'${controlToken}'}});document.getElementById('stop-status').hidden=false}catch(e){b.disabled=false;b.textContent='STOP RERUNTV SERVER'}});</script>` : ''}</body></html>`;
}

/**
 * `pluginServices` is the same shared, mutated-in-place object every
 * plugin's ctx.services already is (see main-plugins.js) — core has no
 * business knowing which plugin, if any, wants to offer a "watch live"
 * link on the LAN viewer page, so it just reads whatever's published under
 * this one generic key instead of calling a party-specific URL builder
 * directly. This server starts (see main.js's app.whenReady()) before
 * loadMainPlugins() has run, but that's fine: the object reference is
 * captured once here and read fresh on every actual request, which only
 * ever arrives well after boot has finished populating it.
 * `control` is the LAN write path (docs/design/05 §2.4, 06 §4). It is only
 * reachable by a session that entered the separate control pairing code, and
 * everything it can do goes through the same configHost.applyCommands() the
 * Electron renderer uses — the host stays the single writer, and a LAN client
 * is just another client with a base revision and a batch id. Administration
 * (plugin install, capability approval, updates, network services) is not here
 * and is not grantable remotely.
 * @param {object} pluginServices The shared `ctx.services` object (gets `viewerRemoteBridge`).
 * @param {object} [pluginRuntime={}] Host hooks (`pluginsDir`, `listPlugins`, `applyCommands`, `snapshot`, `getRevision`, `assetsDir`, `libraryCall`, `personalCall`, `getControlState`, `requestStop`) and test overrides (`access`, `projection`, `loadConfig`, `port`, `host`).
 * @returns {object} `{ server, access, projection, ready }`; `ready` resolves true once listening, false on error.
 */
function startViewerServer(pluginServices, pluginRuntime = {}) {
  const services = pluginServices || {};
  const remoteBridge = services.viewerRemoteBridge || createViewerRemoteBridge();
  services.viewerRemoteBridge = remoteBridge;
  const pluginsDir = pluginRuntime.pluginsDir || null;
  const access = pluginRuntime.access || createLanAccess('viewer', { readLimit: 1200, writeLimit: 30 });
  const projection = pluginRuntime.projection || createViewerProjection();
  const loadViewerConfig = pluginRuntime.loadConfig || loadConfig;
  const port = pluginRuntime.port === undefined ? VIEWER_PORT : pluginRuntime.port;
  const host = pluginRuntime.host || '0.0.0.0';
  const controlToken = crypto.randomBytes(32).toString('base64url');
  // /api/config is polled by every paired TV and rebuilt (parse, redact,
  // project, stringify) on each hit. The default loader is cached against
  // channels.json's own version, so it is rebuilt exactly when the file
  // changes. A caller-supplied loader (tests) is never cached.
  let projectedCache = { version: null, json: '' };
  function projectedConfigJson() {
    if (loadViewerConfig !== loadConfig) return JSON.stringify(projection.project(loadViewerConfig()));
    const version = getConfigVersion();
    if (projectedCache.version !== version) {
      projectedCache = { version, json: JSON.stringify(projection.project(loadViewerConfig())) };
    }
    return projectedCache.json;
  }
  const server = http.createServer(async (req, res) => {
    try {
      await handleRequest(req, res);
    } catch (e) {
      // An unhandled throw here (a malformed URL/Range header, an fs error
      // that slips past serveFile's own catch, etc.) would otherwise become
      // an unhandled promise rejection with the LAN client left hanging on
      // a response that never comes — respond with a clean 500 instead.
      if (!res.headersSent) res.writeHead(500).end('Internal error');
      else res.destroy();
    }
  });

  async function handleRequest(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    // A small server dashboard for the PC that launched headless mode. It
    // deliberately bypasses viewer pairing only for loopback sockets; LAN
    // clients receive a plain 404 and cannot learn the pairing code or stop
    // the process. The stop request also needs an unguessable page-embedded
    // header, so an unrelated local webpage cannot submit it cross-origin.
    if (url.pathname === '/server' || url.pathname === '/server/stop') {
      if (!isLoopbackRequest(req)) { res.writeHead(403).end('Forbidden'); return; }
      if (url.pathname === '/server' && req.method === 'GET') {
        const state = typeof pluginRuntime.getControlState === 'function'
          ? pluginRuntime.getControlState() : {};
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
          'X-Content-Type-Options': 'nosniff',
        }).end(controlPage({
          access, state, controlToken,
          canStop: typeof pluginRuntime.requestStop === 'function',
        }));
        return;
      }
      if (url.pathname === '/server/stop' && req.method === 'POST'
          && req.headers['x-reruntv-control'] === controlToken
          && typeof pluginRuntime.requestStop === 'function') {
        res.writeHead(202, { 'Content-Type': 'application/json' }).end('{"stopping":true}');
        setImmediate(pluginRuntime.requestStop);
        return;
      }
      res.writeHead(405).end('Method not allowed');
      return;
    }
    const requestKind = req.method === 'GET' ? 'read' : 'write';
    if (!(await access.authorize(req, res, url, requestKind))) return;

    // CSRF gate for EVERY mutating route, not just /api/commands: a JSON body
    // (a plain HTML form cannot send one) from this host's own origin or a
    // native client with no Origin at all. authorize() has already refused a
    // mismatched Origin; the asset upload alone may be multipart.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const allowMultipart = url.pathname === '/api/control/assets';
      const typeOk = hasJsonContentType(req) || (allowMultipart && hasMultipartContentType(req));
      if (!typeOk || !originMatchesHost(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Forbidden' }));
        return;
      }
    }

    // ---------- Control scope (docs/design/06 §4) ----------
    // Everything under here refuses a `view` session outright. A viewer that
    // somehow reaches these gets a 403, never a partial answer. An access
    // object that predates scopes has no control sessions to offer, so it
    // refuses rather than falling through to the route.
    const hasControlScope = (request, response) => (typeof access.requireScope === 'function'
      ? access.requireScope(request, response, 'control')
      : (response.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'This host does not offer control sessions.' })), false));

    // Watching is personal even for a read-only TV session. The server binds
    // one profile id to the authenticated session and ignores ids supplied by
    // the browser for reads/writes. Profile creation and editing remain under
    // /api/control/personal below.
    if (url.pathname.startsWith('/api/personal/') && req.method === 'POST') {
      if (typeof pluginRuntime.personalCall !== 'function') {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'This host has no profile store.' }));
        return;
      }
      const method = decodeURIComponent(url.pathname.slice('/api/personal/'.length));
      let payload;
      try { payload = await readJsonBody(req, MAX_COMMAND_BYTES); } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'Bad request' }));
        return;
      }
      try {
        const summaries = method === 'listProfiles' || method === 'selectProfile'
          ? await pluginRuntime.personalCall('listProfiles', {}, { remote: true }) : null;
        let selectedId = typeof access.profileOf === 'function' ? access.profileOf(req) : null;
        if (!selectedId) selectedId = summaries?.find((entry) => entry.id === 'everyone')?.id || 'everyone';
        let result;
        if (method === 'listProfiles') {
          result = summaries;
        } else if (method === 'selectProfile') {
          const target = summaries.find((entry) => entry.id === payload.id);
          if (!target) throw new Error('Profile not found.');
          const current = summaries.find((entry) => entry.id === selectedId);
          if (current && current.restriction !== 'none' && current.hasPin) {
            const verified = await pluginRuntime.personalCall('verifyProfile', { id: current.id, pin: payload.pin }, { remote: true });
            if (!verified) throw new Error('The current profile PIN is incorrect.');
          }
          if (typeof access.setProfile !== 'function' || !access.setProfile(req, target.id)) throw new Error('This viewer cannot remember a profile.');
          selectedId = target.id;
          result = await pluginRuntime.personalCall('getProfile', { id: selectedId }, { remote: true });
        } else if (method === 'getProfile') {
          result = await pluginRuntime.personalCall('getProfile', { id: selectedId }, { remote: true });
        } else if (method === 'command') {
          result = await pluginRuntime.personalCall('command', { ...payload, profileId: selectedId }, { remote: true });
        } else if (method === 'presence') {
          result = await pluginRuntime.personalCall(method, { ...payload, profileId: selectedId }, { remote: true });
        } else if (method === 'session' || method === 'handoff' || method === 'status') {
          result = await pluginRuntime.personalCall(method, payload, { remote: true });
        } else {
          throw new Error('That profile action requires a control session.');
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ok: true, result }));
      } catch (e) {
        res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ok: false, error: e.message }));
      }
      return;
    }
    if (url.pathname === '/api/commands' && req.method === 'POST') {
      if (!hasControlScope(req, res)) return;
      trackConnection('viewer', req, 'control');
      // A browser form post can't send JSON, and a cross-site fetch() that
      // does is stopped by the Origin check; both close a CSRF route to the
      // host's config writer.
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))
          || !originMatchesHost(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Forbidden' }));
        return;
      }
      if (typeof pluginRuntime.applyCommands !== 'function') {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'This host cannot accept commands' }));
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, MAX_COMMAND_BYTES);
      } catch (e) {
        if (!res.writableEnded) res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Bad request' }));
        return;
      }
      const batch = Array.isArray(body.commands) ? body.commands : null;
      if (!batch || !batch.length) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'commands must be a non-empty array' }));
        return;
      }
      // The client names itself, but it cannot name its own privilege. Both
      // flags are set HERE, at the point where "this arrived over HTTP" is a
      // local fact, rather than by whoever wired applyCommands in — a wiring
      // that forgot one would quietly hand a LAN editor the host's authority.
      //   origin 'client'  it is conflict-checked like any other client
      //   remote  true     the administration commands are refused
      //                    (main/config/host.js's REMOTE_DENIED_*)
      const result = await pluginRuntime.applyCommands(batch, {
        id: typeof body.id === 'string' ? body.id.slice(0, 128) : undefined,
        baseRevision: Number.isInteger(body.baseRevision) ? body.baseRevision : undefined,
        client: typeof body.client === 'string' ? body.client.slice(0, 64) : undefined,
        source: 'lan-control',
        origin: 'client',
        remote: true,
      });
      // A refusal is a normal answer the client acts on, not a server error;
      // 409 is what it is, so a fetch() wrapper cannot mistake it for success.
      res.writeHead(result.ok === false ? 409 : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(result));
      return;
    }

    if (url.pathname === '/api/control/config' && req.method === 'GET') {
      if (!hasControlScope(req, res)) return;
      // Real paths, because an editor has to show and change them — but never
      // credentials. sanitizeViewerConfig drops every credential-shaped key,
      // which is the one thing that stays on the host (docs/design/06 §4).
      const snapshot = typeof pluginRuntime.snapshot === 'function'
        ? pluginRuntime.snapshot() : { config: loadViewerConfig(), revision: 0 };
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ config: sanitizeViewerConfig(snapshot.config), revision: snapshot.revision }));
      return;
    }

    // The host's own folders, for a client with no native file dialog
    // (docs/design/06 §5). control-browse.js decides what is listable; this
    // route only carries the question and the answer.
    if (url.pathname === '/api/control/browse' && req.method === 'GET') {
      if (!hasControlScope(req, res)) return;
      const kind = url.searchParams.get('kind') || 'folder';
      const target = url.searchParams.get('path');
      const result = listDirectory(loadViewerConfig(), target, {
        extensions: Object.prototype.hasOwnProperty.call(BROWSE_FILTERS, kind) ? BROWSE_FILTERS[kind] : BROWSE_FILTERS.folder,
      });
      res.writeHead(result.error ? 400 : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(result));
      return;
    }

    // Turning a chosen folder into a channel's files. Same roots as the
    // browser above — the client names a folder, and the host checks it again
    // rather than trusting that it came from a listing it served.
    if (url.pathname === '/api/control/scan' && req.method === 'GET') {
      if (!hasControlScope(req, res)) return;
      const target = url.searchParams.get('path');
      const listing = listDirectory(loadViewerConfig(), target, { extensions: BROWSE_FILTERS.folder });
      if (listing.error) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: listing.error }));
        return;
      }
      // kind=photo / kind=audio: the folder's photos or music, for a photo slideshow.
      const files = await scanFolderForKind(listing.path, url.searchParams.get('kind'));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ path: listing.path, files }));
      return;
    }

    // Asset upload (docs/design/06 §5, doc 12 Priority 3 item 1): a file that
    // only exists on the editing device, not anywhere the folder browser
    // above can see. Image-only, size-capped — see asset-upload.js.
    if (url.pathname === '/api/control/assets' && req.method === 'POST') {
      if (!hasControlScope(req, res)) return;
      if (!pluginRuntime.assetsDir) {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'This host has no asset storage configured.' }));
        return;
      }
      const result = await receiveAssetUpload(pluginRuntime.assetsDir, req, require('busboy'));
      if (!result.ok) {
        if (!res.writableEnded) res.writeHead(result.status || 400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: result.error }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ path: result.path, url: `/api/control/assets/${encodeURIComponent(result.fileName)}` }));
      return;
    }

    // Serves an uploaded asset back for preview in the picker, and as the
    // eventual channel-logo/overlay image itself once its host path is set
    // in config — same static-file path a browse-picked file already gets
    // via /media, just scoped to this one host-owned directory.
    if (url.pathname.startsWith('/api/control/assets/') && req.method === 'GET') {
      if (!hasControlScope(req, res)) return;
      if (!pluginRuntime.assetsDir) { res.writeHead(404).end('Not found'); return; }
      const fileName = decodeURIComponent(url.pathname.slice('/api/control/assets/'.length));
      if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
        res.writeHead(400).end('Bad request');
        return;
      }
      await pipeWebResponse(await serveFile(path.join(pluginRuntime.assetsDir, fileName), req.headers.range), res);
      return;
    }

    // The media library (docs/design/07) for a control session. The same
    // service as the host window's IPC, with `remote` set here so migration
    // and root moves — whole-library rewrites — stay on the host.
    if (url.pathname.startsWith('/api/control/library/') && req.method === 'POST') {
      if (!hasControlScope(req, res)) return;
      if (typeof pluginRuntime.libraryCall !== 'function') {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'This host has no library.' }));
        return;
      }
      const method = decodeURIComponent(url.pathname.slice('/api/control/library/'.length));
      let payload;
      try { payload = await readJsonBody(req, MAX_COMMAND_BYTES); } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'Bad request' }));
        return;
      }
      try {
        const result = await pluginRuntime.libraryCall(method, payload, { remote: true });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ok: true, result }));
      } catch (e) {
        res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ok: false, error: e.message }));
      }
      return;
    }

    // Profile state is separate from channels.json (docs/design/09 C5).
    // A control session may manage it; view-only sessions never receive a
    // profile store or learn which other profiles exist.
    if (url.pathname.startsWith('/api/control/personal/') && req.method === 'POST') {
      if (!hasControlScope(req, res)) return;
      if (typeof pluginRuntime.personalCall !== 'function') {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'This host has no profile store.' }));
        return;
      }
      const method = decodeURIComponent(url.pathname.slice('/api/control/personal/'.length));
      let payload;
      try { payload = await readJsonBody(req, MAX_COMMAND_BYTES); } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'Bad request' }));
        return;
      }
      try {
        const result = await pluginRuntime.personalCall(method, payload, { remote: true });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ok: true, result }));
      } catch (e) {
        res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ok: false, error: e.message }));
      }
      return;
    }

    if (url.pathname === '/api/control/state' && req.method === 'GET') {
      if (!hasControlScope(req, res)) return;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({
          revision: typeof pluginRuntime.getRevision === 'function' ? pluginRuntime.getRevision() : 0,
          appVersion: APP_VERSION,
          sessions: typeof access.sessionCounts === 'function' ? access.sessionCounts() : {},
        }));
      return;
    }

    // In headless mode there is no Electron renderer to connect the PC-side
    // Companion service to what is playing. The authenticated TV viewer
    // reports its state here, and polls the sibling event route for remote
    // commands queued by that Companion service through viewerRemoteBridge.
    if (url.pathname === '/api/remote-state' && req.method === 'POST') {
      try {
        const state = await readJsonBody(req);
        if (!remoteBridge.updateState(state)) { res.writeHead(400).end('Bad request'); return; }
        res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      } catch (e) {
        if (!res.writableEnded) res.writeHead(400).end('Bad request');
      }
      return;
    }

    // TV clients (docs/design/01, main-tv-client.js): a Remote-test capture
    // from the Android client, saved on this host.
    if (url.pathname === '/api/remote-profile' && req.method === 'POST') {
      try {
        const profile = await readJsonBody(req, MAX_PROFILE_BYTES);
        const result = saveRemoteProfile(path.dirname(getConfigPath()), profile);
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify(result.ok ? { ok: true } : result));
      } catch (e) {
        if (!res.writableEnded) res.writeHead(400).end('Bad request');
      }
      return;
    }

    if (url.pathname === '/api/handoff-info' && req.method === 'GET') {
      // Mint a control-scope pairing URL off this same request's own origin
      // (docs/design/06 §4) rather than pointing at the Companion page —
      // same one-time-code mechanism as main.js's viewerControlAccessUrls,
      // just built here because this route is reached by any device, not
      // only the host window.
      // Only a session that already holds control scope may be handed the
      // control code; a view-only device would otherwise pair up to control.
      const canMintControl = typeof access.scopeOf === 'function' && access.scopeOf(req) === 'control';
      const controlUrls = canMintControl && access.pairingCodes && access.pairingCodes.control
        ? [{ url: access.pairingUrl(`${url.origin}/control`, 'control') }]
        : [];
      const info = controlUrls.length
        ? await handoffInfo(controlUrls, require('qrcode'), { writable: true })
        // The Companion URLs carry its pairing code, so a view-only device
        // gets the empty "turn on sharing" answer instead.
        : await handoffInfo([], require('qrcode'));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(info));
      return;
    }

    if (url.pathname === '/api/remote-events' && req.method === 'GET') {
      const result = remoteBridge.read(url.searchParams.has('after') ? url.searchParams.get('after') : null);
      // The cursor still advances past a filtered event, so a viewer simply
      // never sees it rather than retrying for something it will never get.
      const isControl = typeof access.scopeOf === 'function' && access.scopeOf(req) === 'control';
      const selectedProfile = typeof access.profileOf === 'function' ? access.profileOf(req) : null;
      const events = result.events.filter((event) => {
        if (!isControl && CONTROL_ONLY_CHANNELS.has(event.channel)) return false;
        if (event.channel === 'personal:changed') return !!selectedProfile && event.data?.profileId === selectedProfile;
        return true;
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ cursor: result.cursor, events }));
      return;
    }

    if (req.method !== 'GET') {
      res.writeHead(405).end('Method not allowed');
      return;
    }
    trackConnection('viewer', req, typeof access.scopeOf === 'function' ? access.scopeOf(req) : '');
    const range = req.headers.range;

    if (url.pathname === '/api/config') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(projectedConfigJson());
      return;
    }

    if (url.pathname === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ version: APP_VERSION }));
      return;
    }

    if (url.pathname === '/api/plugins') {
      // Only what a viewer's loader reads; capabilities, integrity hashes,
      // data directories and raw load errors stay on the host.
      const plugins = typeof pluginRuntime.listPlugins === 'function'
        ? pluginRuntime.listPlugins().map(projectPluginForViewer).filter(Boolean)
        : [];
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(plugins));
      return;
    }

    if (url.pathname === '/api/media-name') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ name: projection.name(url.searchParams.get('id')) }));
      return;
    }

    // Cross-link to whatever plugin (if any) published a "watch live"
    // link — a viewer already has the whole config via /api/config above,
    // so it knows locally whether that plugin's feature is even enabled;
    // this just supplies the URL to link to when it is.
    if (url.pathname === '/api/viewer-live-link') {
      const urls = services.viewerLiveLinkUrls || [];
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ urls }));
      return;
    }

    // Same semantics as the app://media/?p=... handler in
    // registerAppProtocol — just reachable over the LAN port instead of
    // only Electron's internal scheme, reusing the exact same Range-aware
    // serveMediaRef() (dispatches to a media-source plugin's readRange for a
    // mediasource:<id>:... ref, same as the app:// version, so a LAN viewer
    // watching a plugin-sourced channel streams correctly too — not just
    // the main window). Unlike the app:// version (only ever reachable from
    // this app's own sandboxed renderer), this is a plain LAN HTTP endpoint
    // The browser never receives `p` or another host/provider reference.
    // Only ids registered while projecting the authenticated config resolve.
    if (url.pathname === '/media') {
      const target = projection.resolve(url.searchParams.get('id'));
      if (!target) { res.writeHead(400).end('Bad request'); return; }
      await pipeWebResponse(await serveMediaRef(target, range), res);
      return;
    }

    if (pluginsDir && url.pathname.startsWith('/plugins/')) {
      let rel;
      try { rel = decodeURIComponent(url.pathname.slice('/plugins/'.length)); } catch (e) { res.writeHead(400).end('Bad request'); return; }
      // Browser-side files only: never a plugin's main-process entry, hidden
      // files, or anything that is not a static web asset.
      const resolved = resolveViewerPluginFile(pluginsDir, rel);
      if (!resolved) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      await pipeWebResponse(await serveFile(resolved, range), res);
      return;
    }

    // The control panel (docs/design/06 §3) is the SAME renderer bundle, not a
    // second admin app — served from /control so the browser has somewhere to
    // land, and marked so the shim boots into the setup shell instead of
    // straight to playback. The marker is a convenience, never a permission:
    // every write still has to pass requireScope('control') on the routes
    // above, so opening /control with a view session gets an editor that
    // cannot save, not an editor that can.
    if (url.pathname === '/control' || url.pathname === '/control/') {
      if (!hasControlScope(req, res)) return;
      // Exactly /control, no trailing slash: index.html's asset URLs are
      // relative, so they must resolve against the root. From /control they
      // do; from /control/ they would all gain a /control/ prefix and 404.
      if (url.pathname === '/control/') { res.writeHead(301, { Location: '/control' }).end(); return; }
      // The unmodified file, through the same serveFile every other static
      // asset uses, so it keeps its Content-Security-Policy header. Nothing is
      // injected into it: index.html's CSP has no 'unsafe-inline', and it
      // deliberately contains no inline <script> at all. browser-api-shim.js
      // recognises this page from its own URL instead.
      await pipeWebResponse(await serveFile(path.join(RENDERER_DIR, 'index.html'), null), res);
      return;
    }

    // Everything else is a static asset out of renderer/ (index.html, the
    // JS modules, CSS, fonts) — same containment check as every other
    // static handler in this file, keeping requests from escaping
    // renderer/ via ../.
    const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const resolved = path.normalize(path.join(RENDERER_DIR, rel));
    if (!isPathContained(RENDERER_DIR, resolved)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    await pipeWebResponse(await serveFile(resolved, range), res);
  }

  server.on('error', (err) => {
    // Don't crash the app if the port's taken (e.g. a second instance) —
    // LAN viewers just won't be reachable this run.
    console.error(`LAN viewer server failed to start on port ${VIEWER_PORT}:`, err.message);
  });
  // Explicit values instead of relying on Node's built-in defaults — this is
  // a LAN-facing server, and elsewhere in this subsystem (readFormBody's
  // 1024-byte cap, main-lan-security.js's rate limits) request/response
  // bounds are deliberate, not incidental. headersTimeout/requestTimeout
  // only bound how long a client can take to SEND a request — they don't
  // apply to how long a response takes to stream out, so a long-lived Range
  // video stream to an actively-watching viewer is unaffected. maxConnections
  // caps concurrent sockets against a connection-flood DoS; 200 is far more
  // than any real home LAN's simultaneous viewer/API traffic needs.
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.maxConnections = 200;
  const ready = new Promise((resolve) => {
    server.once('listening', () => resolve(true));
    server.once('error', () => resolve(false));
  });
  server.listen(port, host);
  return { server, access, projection, ready };
}

module.exports = { startViewerServer, sanitizeViewerConfig, createViewerProjection, createViewerRemoteBridge, isLoopbackRequest, readJsonBody };
