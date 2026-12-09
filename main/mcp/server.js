#!/usr/bin/env node
// RerunTV's MCP server (docs/design/21): run by an MCP client such as Claude Code over stdio.
//
//   claude mcp add reruntv -- node <repo>/scripts/mcp-server.js        (from a checkout)
//   claude mcp add reruntv -- "<install>\RerunTV.exe" --mcp             (the installed app)
//
// It talks to the running box through the loopback bridge (main/mcp/bridge.js), which the owner
// switches on at SYSTEM › NETWORK › AI ASSISTANTS. Environment:
//   RERUNTV_MCP_URL       the bridge (default http://127.0.0.1:8727)
//   RERUNTV_PAIR_CODE     pair with this code at start-up instead of calling the pair tool
//   RERUNTV_MCP_SESSION   where the session token is kept (default ~/.reruntv/mcp-session.json)
//
// stdout carries the protocol and nothing else, so console output goes to stderr.
const { createProtocolHandler, serveStdio } = require('./protocol');
const { createBoxClient } = require('./client');
const { listTools, callTool, createToolContext } = require('./tools');

const INSTRUCTIONS = [
  'RerunTV is a cable-box simulator: numbered channels loop the owner\'s own media as if they had been airing continuously, with ad breaks, blocks and a booked grid.',
  'Start with box_status and list_channels. Times are local; pass ISO 8601 without an offset for local time.',
  'If a tool says it is not paired, ask the owner for the pairing code shown at SYSTEM › NETWORK › AI ASSISTANTS on the box and call pair.',
  'Try a booking with preview_grid_slot first; get_program_log and explain_airing say why something airs. Write tools (tune, book_grid_slot, move_grid_slot, update_grid_slot, remove_grid_slot, book_exception, remove_exception, set_block_schedule, set_ad_traffic, update_library_items, set_setting, set_channel_setting) need the WRITE code and changes allowed on the box; say what you will change before calling one.',
].join(' ');

/**
 * Starts the server on stdin/stdout.
 * @param {object} [opts] Options.
 * @param {boolean} [opts.exitOnEnd=false] Exit the process when stdin closes (`RerunTV.exe --mcp`, where
 *   Electron would otherwise keep running).
 * @returns {Promise<void>} Resolves when stdin closes.
 */
async function main({ exitOnEnd = false } = {}) {
  ['log', 'info', 'debug', 'warn'].forEach((level) => { console[level] = (...args) => process.stderr.write(`${args.map(String).join(' ')}\n`); });
  const version = (() => { try { return require('../../package.json').version; } catch (e) { return '0.0.0'; } })();
  const client = createBoxClient({
    baseUrl: process.env.RERUNTV_MCP_URL || undefined,
    sessionFile: process.env.RERUNTV_MCP_SESSION || undefined,
  });
  if (process.env.RERUNTV_PAIR_CODE && !client.hasSession()) {
    try { await client.pair(process.env.RERUNTV_PAIR_CODE); } catch (e) { process.stderr.write(`[reruntv-mcp] pairing failed: ${e.message}\n`); }
  }
  const ctx = createToolContext(client);
  const handler = createProtocolHandler({
    serverInfo: { name: 'reruntv', title: 'RerunTV', version },
    instructions: INSTRUCTIONS,
    listTools,
    callTool: (name, args) => callTool(ctx, name, args),
  });
  // Inside Electron (`RerunTV.exe --mcp`) process.stdin delivers nothing on Windows; reading fd 0 does.
  const input = process.versions.electron ? require('fs').createReadStream(null, { fd: 0 }) : process.stdin;
  await serveStdio(handler, input, process.stdout);
  if (exitOnEnd) setTimeout(() => process.exit(0), 50);
}

if (require.main === module) {
  main().catch((e) => { process.stderr.write(`[reruntv-mcp] ${e.stack || e.message}\n`); process.exit(1); });
}

module.exports = { main, INSTRUCTIONS };
