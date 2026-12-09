// The Model Context Protocol over stdio, as much of it as a tool server needs (docs/design/21).
//
// MCP's stdio transport is JSON-RPC 2.0, one message per line, no embedded newlines. A tool
// server answers `initialize`, `tools/list` and `tools/call` (and `ping`), and ignores
// notifications. Hand-written rather than a dependency: it is this small, and the server has to
// run from a plain checkout with nothing installed. Electron-free and transport-free: `handle`
// takes one parsed message and resolves to the reply (or null for a notification), so tests
// drive it without pipes.

// Protocol revisions this server speaks, newest first. A client asking for one of these gets it
// back; any other gets the newest.
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

/**
 * A JSON-RPC error reply.
 * @param {*} id The request id.
 * @param {number} code The JSON-RPC error code.
 * @param {string} message The message.
 * @returns {object} The reply.
 */
function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } };
}

/**
 * Creates the message handler for a tool server.
 * @param {object} opts Options.
 * @param {object} opts.serverInfo `{ name, version }`.
 * @param {string} [opts.instructions] Text the client may show its model.
 * @param {Function} opts.listTools Returns the tool descriptors (`{ name, title, description, inputSchema, annotations }`).
 * @param {Function} opts.callTool `(name, args) => Promise<object>` resolving to an MCP tool result.
 * @returns {{handle: Function}} `handle(message)` resolves to the reply, or null when none is due.
 */
function createProtocolHandler({ serverInfo, instructions, listTools, callTool }) {
  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return msg && msg.id !== undefined ? rpcError(msg.id, -32600, 'Invalid request') : null;
    }
    const isNotification = msg.id === undefined || msg.id === null;
    if (isNotification) return null; // notifications/initialized, notifications/cancelled, ...
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    switch (msg.method) {
      case 'initialize': {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo,
            ...(instructions ? { instructions } : {}),
          },
        };
      }
      case 'ping':
        return { jsonrpc: '2.0', id: msg.id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id: msg.id, result: { tools: listTools() } };
      case 'tools/call': {
        if (typeof params.name !== 'string') return rpcError(msg.id, -32602, 'tools/call needs a tool name');
        const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
        try {
          return { jsonrpc: '2.0', id: msg.id, result: await callTool(params.name, args) };
        } catch (e) {
          // A tool that throws is a tool error the model should see, not a protocol failure.
          return { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: e && e.message ? e.message : String(e) }], isError: true } };
        }
      }
      default:
        return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  }
  return { handle };
}

/**
 * Runs a protocol handler over a pair of streams, one JSON message per line.
 * @param {object} handler A `createProtocolHandler` result.
 * @param {NodeJS.ReadableStream} input Where requests arrive (stdin).
 * @param {NodeJS.WritableStream} output Where replies go (stdout).
 * @returns {Promise<void>} Resolves when the input ends.
 */
function serveStdio(handler, input, output) {
  return new Promise((resolve) => {
    let buffer = '';
    const write = (reply) => { if (reply) output.write(`${JSON.stringify(reply)}\n`); };
    const onLine = (line) => {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { write(rpcError(null, -32700, 'Parse error')); return; }
      // Each request is answered when it is done; replies may come back out of order, as JSON-RPC allows.
      handler.handle(msg).then(write, (e) => write(rpcError(msg && msg.id, -32603, e.message)));
    };
    input.setEncoding('utf8');
    input.on('data', (chunk) => {
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        onLine(buffer.slice(0, nl).replace(/\r$/, ''));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    });
    input.on('end', () => { if (buffer.trim()) onLine(buffer); resolve(); });
  });
}

module.exports = { createProtocolHandler, serveStdio, PROTOCOL_VERSIONS };
