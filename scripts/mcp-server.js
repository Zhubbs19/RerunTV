#!/usr/bin/env node
// RerunTV's MCP server for Claude Code and other MCP clients (docs/design/21).
//   claude mcp add reruntv -- node <repo>/scripts/mcp-server.js
// The server itself is main/mcp/server.js, which the packaged app also carries.
require('../main/mcp/server').main().catch((e) => {
  process.stderr.write(`[reruntv-mcp] ${e.stack || e.message}\n`);
  process.exit(1);
});
