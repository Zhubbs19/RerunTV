# 21 · An MCP server for the box

Status: built (2026-12-09).

## 1. What it is for

Claude Code and other Model Context Protocol clients should be able to look at a running RerunTV
box the way its owner does (the lineup, what is on, the guide, the grid, the library, the ad pool)
and, when the owner allows it, make the same small edits a LAN control panel can make. The first
user is the owner asking Claude about the lineup. The second is Claude acting as the schedule
builder (doc 20 phase 2d proposes grids; with MCP, Claude Code can read the library and book a
grid itself, one undoable command at a time).

## 2. Shape

```
 MCP client (Claude Code)
     │  stdio, JSON-RPC 2.0, one message per line
 node scripts/mcp-server.js        ← main/mcp/server.js, Electron-free
     │  computes schedules itself with the renderer's pure modules
     │  HTTP, Bearer token, 127.0.0.1:8727
 main/mcp/bridge.js                ← inside the running app (or the headless host)
     │  createLanAccess('mcp') pairing and sessions (main/lan/security.js)
     │  configHost.applyCommands(batch, { origin: 'client', remote: true, source: 'mcp' })
     │  library service call(method, payload, { remote: true })
     │  'remote:tune' to the TV window, or the viewer bridge when headless
```

- **The schedule is computed in the MCP process**, not in Electron main. The pure layer
  (`core/schedule-query.js`, `core/grid.js`, `core/dayparts.js`, `core/formats.js`,
  `library/query.js`) already runs under plain Node with a one-line `window` stub (the unit tests do
  it). Main stays a thin, single-threaded host: it hands out config and accepts commands. A whole
  guide sweep never blocks the TV window.
- **"Now" is `viewNow()`** in the MCP process. Its time offset is 0, so it is the real clock: a tool
  that takes `at` evaluates the same pure functions at that instant (the time-machine property).
  What the box itself is showing, including its own time-machine offset, comes from `box_status`
  (the renderer's `remote:state`, the same snapshot the companion app reads).
- **Config is cached by revision.** Each call asks the bridge for the host revision and refetches
  only when it moved; a new config bumps `S.configGeneration` so every memo keyed on it resets.

## 3. Security

- **Off by default.** SYSTEM › NETWORK › "Let AI assistants read this box" (`network.mcpEnabled`)
  starts the bridge; "…and change it" (`network.mcpWrites`) allows write tools. Both live under
  `network`, which is already in `REMOTE_DENIED_SETTINGS`: no LAN client and no MCP client can turn
  the MCP server on, or widen it to writes. Only a person at the host window can.
- **Loopback only.** The bridge binds 127.0.0.1, refuses a non-loopback socket and refuses a `Host`
  header that isn't `127.0.0.1`/`localhost` (DNS rebinding).
- **Paired like a LAN device.** `createLanAccess('mcp', { scopes: ['view', 'control'] })`: the setup
  row shows a read code, and a write code while writes are allowed. The `pair` tool exchanges a code
  for a bearer session (`?pair=` with `Accept: application/json`, the native-client path), saved to
  `~/.reruntv/mcp-session.json` (mode 0600) so pairing survives restarts. Sessions persist in
  `<userData>/lan-sessions/mcp.json`; a control session keeps its 7-day ceiling.
- **Writes are commands, deny-listed exactly like a LAN control client.** The bridge forces
  `origin: 'client', remote: true` itself, so `remoteDenial` (`REMOTE_DENIED_COMMANDS`,
  `REMOTE_DENIED_SETTINGS`, a command's own `remoteDenial`, no `config.patch`) applies unchanged. On
  top of that the bridge accepts only the command types the MCP tools send
  (`MCP_COMMAND_TYPES`: `settings.set`, `owner.setSettings`, `channel.setFields` with only `grid`,
  `block.setDays`/`setHours`/`setPriority`, and `item.set` on the ad pool with only traffic fields), checks the
  writes switch on every request (not at start-up), and requires a control-scope session.
  `set_setting` writes only settings the companion app may (`remoteEditable` + `coerceSettingValue`);
  `owner.setSettings` carries its own `remoteDenial` for settings marked `remote: false`.
- **Library calls**: reads (`status`, `getIndex`, `lastScan`) with any session; `applyItemUpdates` only with a
  write session and changes on, and only for title, tags, facets, kind, series, rating and description
  (`mcpLibraryDenial`).
- **Credentials never leave.** Config goes through `sanitizeViewerConfig`, the same stripping the
  LAN control panel gets.

## 4. Tools

| Tool | Kind | What |
| --- | --- | --- |
| `pair` | session | Exchange a pairing code for a session |
| `box_status` | read | What the TV shows now, power, time-machine offset; whether writes are on |
| `list_channels` | read | Number, name, kind, file count, blocks, grid slots |
| `whats_on` | read | Program on now (or `at`) and next, per channel or for all |
| `get_schedule` | read | Programs (and breaks) on one channel in a window, ≤ 7 days |
| `get_guide` | read | Every channel's programs in a window, ≤ 12 hours |
| `get_grid` | read | A channel's booked slots and each one's next airings |
| `search_library` | read | Library items by text / kind / series / a `where` query |
| `list_series` | read | Library series |
| `list_formats` | read | Built-in and own formats |
| `list_dayparts` | read | The broadcast day, box or channel |
| `list_ads` | read | Ad pool with traffic fields (advertiser, category, flight, dayparts, rating) |
| `list_settings` | read | Settings an assistant may change, with current values |
| `get_channel` | read | One channel in depth: blocks, grid slots, broadcast hours, its own settings |
| `explain_airing` | read | What airs at a moment and why (`explainLayers`: slot, block or loop; ad rule) |
| `find_airings` | read | When a title airs, across channels, over the next days (≤ 7) |
| `get_setting` | read | A setting's effective value and the layer it came from (`settingSource`) |
| `list_saved_queries` | read | Saved library queries (with current match counts) and channel presets |
| `preview_grid_slot` | read | A booking tried on a copy (`proposeEdit` + `diffSchedules`), nothing written |
| `get_program_log` | read | The PROGRAM LOG (doc 20 phase 9): programs, parts, breaks, spots and why; rows or printed text |
| `tune` | write | Tune the TV to a channel |
| `book_grid_slot` | write | Book a slot from a channel's program (folder) or listed paths |
| `move_grid_slot` | write | Change a slot's days, start or length |
| `remove_grid_slot` | write | Remove a slot |
| `update_grid_slot` | write | A slot's name, format, episodes per airing, rotation |
| `set_channel_setting` | write | A channel's or block's own value for an overridable setting (`owner.setSettings`) |
| `book_exception` | write | A special, preemption or marathon on one date (doc 20 phase 6), with overrun |
| `remove_exception` | write | Remove one |
| `set_block_schedule` | write | A block's days, hours and priority (`block.setDays` / `setHours` / `setPriority`) |
| `set_ad_traffic` | write | A pool ad's traffic fields (`item.set` on `pool`, traffic fields only) |
| `update_library_items` | write | Library items' title, kind, rating, description, series and tags (`applyItemUpdates`) |
| `set_setting` | write | Set one remote-editable setting by registry id |

Every write is one command batch through the config host, so the TV window, the desk setup window
and paired LAN viewers pick it up as they do any other client's batch. Like a LAN control panel's
edits, it does not join the box window's own undo history: to take one back, the tool that made it
(or the opposite edit) is the undo. A batch built against an old revision is conflict-checked by the
host like any client's.

## 5. Running it from the installed app

The packaged build turns off Electron's run-as-Node fuse, so the installed app can't run the server as
plain Node. `RerunTV.exe --mcp` is the server instead: main.js hands over to `main/mcp/server.js` before
anything else (no window, no single-instance lock, no updater, no config, Chromium's files in a temp
folder) and exits when stdin closes. Inside Electron `process.stdin` delivers nothing on Windows, so the
server reads fd 0 with `fs.createReadStream`. The Electron binary writes one blank line (CR LF) to stdout before any script runs; it can't be turned
off from JS, and MCP clients skip it (the official SDK's stdio reader passes over non-JSON lines).
SYSTEM › NETWORK › AI ASSISTANTS shows the right command for
the build it runs in (`connectCommand`). Tested on an `npm run pack` build: the handshake, the tools and the
renderer modules loading from inside `app.asar`, and the live check run through it against a running app.

## 6. Not yet

Adding, removing or reordering a channel's files or blocks, adding ads to the pool, library scans and
saved queries, and the TV menu's view of what an assistant changed.
