# CLAUDE.md

Guidance for Claude Code (or any AI agent) working in this repository.

## What this is

RerunTV is an Electron desktop app that simulates an old broadcast cable box. Channels are
folders from the user's own media library; the app never "restarts" a channel — it computes
what would be playing right now if that folder had been looping continuously since the
channel's anchor time, so tuning in mid-show works like real live TV. See `README.md` for
the user-facing feature list and `PLUGIN_DEVELOPMENT.md` for the plugin API.

Three processes: Electron **main** (`main/`, Node/Electron, single-threaded), the **renderer**
(`renderer/js/`, the on-screen "TV"), and optional **isolated plugin** processes
(`utilityProcess.fork()`, only for plugins whose manifest sets `"isolated": true`).

## The one invariant that matters most

Everything that reads "now" for schedule/playback purposes must go through `viewNow()`
(`renderer/js/core/state.js`), not `Date.now()` — it's time-machine-aware, so scrubbing
backward/forward in time and tuning in produce the correct schedule state with no separate
history to maintain. `Date.now()` is only correct for a short, closed list of deliberately
real-time exceptions (channel anchor timestamps, UI gesture timing, background scheduler
ticks) — each of those has a comment explaining why. When adding new schedule/playback code,
default to `viewNow()` and treat a bare `Date.now()` as a bug unless you can point to why it's
one of the exceptions.

Schedule resolution is a pure function of `(channel, timestamp)` — `resolveActiveSource`,
`computeSourcePosition`, `boundarySlot`, `resolveActiveCommercials`, `resolveBreakAt`
(`renderer/js/core/schedule.js`, `renderer/js/core/interstitials.js`). This is what makes the
time-machine possible: no separate playback log, just re-evaluating the same functions at a
different timestamp. A channel file's `path` can now be a plain local path (unchanged) or a
`mediasource:<providerId>:<opaque-ref>` string routed to a plugin (`main/media/dispatch.js`,
`PLUGIN_DEVELOPMENT.md`'s `mediaSource` capability) — that abstraction lives entirely below
this layer (parsing/fetching a ref), so schedule.js's scheduling math never had to change to
support it.

Before fit, `finishSource` (`core/schedule.js`) applies a channel's or block's **play order and daily
restart** (`core/play-order.js`: a cached reordered list, an anchor at the last restart, a key with `@d<day>`)
and a block's start mode (`applyBlockStart`). Single-file sources (daily, weekly, stripped) carry `single: true`
and are left alone. A block or overnight hours can carry another channel (`simulcast`): that source comes back
already finished from the other channel, so don't finish it twice.

Fit to time slots (`core/fit.js`, opt-in per channel with a box default in `S.config.programFit`)
lives inside that same pure layer: `resolveActiveSource` passes its source through `applyFit`, which
aligns the anchor to the :00/:30 grid and swaps each file for a copy whose `duration` is its airing
slot and whose `fit` is the plan (program at a rate, sped-up credits, breaks). A position's `offset` is
then time into the slot; seek with `seekOffsetOf(pos)`, never `pos.offset`. Fitted breaks come from
`resolveBreakAt` with `fit: true` and are already in the schedule, so they add nothing to
`contentLostMs`; the ordinary ad cadence does not run on a fitted channel.

**Shows pause for ad breaks** (`S.config.commercials.pauseForBreaks`, default on) gives every
source that is NOT fitted the same treatment: `resolveActiveSource` passes it through
`applyBreakPlan` (`core/interstitials.js`), which swaps each file for a copy whose `duration` is its
air time and whose `fit` is a plan in fit.js's shape (`mode: 'breaks'`), with the file's own ad pods
as break segments. So the program pauses for its breaks in the pure schedule itself, not only in
live playback, and a time-machine jump, a tune-in or the guide no longer finds it minutes further on.
Rules that follow from it:
- **Every file of a planned source carries a plan**, so the fit-aware paths (`seekOffsetOf`, the
  playback hold during a break, `scheduleFitCredits`) apply uniformly. Seek with `seekOffsetOf(pos)`;
  a plugin maps a schedule row's offset with `ctx.channels.videoSecondsAt(file, airS)` (ctx v12).
- **Never write an airing copy into config.** Files from `resolveActiveSource` carry their air length
  and plan; copy them through `plainFileEntry` (`core/fit.js`) first (`timeline/edits.js` does).
- **A plan is pass-independent**: pod lengths are seeded by the file's place in one pass of the loop
  (not the global ordinal, not the block id), so the loop length is constant and a position stays a
  single modulo. Variety comes back at airing time (`plannedSegments` swaps spots of the same length
  to the second, seeded by when the break airs).
- **Program-tied breaks are in the plan** (the cadence in every timing mode, with 'interval' counted in
  program time from the loop start; flow steps; pre/post pods; up-next idents; tag-forced roll).
  **Clock-tied ones** (station IDs, trivia, promos, sweeps, sign-off/on, preemption, premiere jingle)
  still run over the program, and on a planned source are also returned with `fit: true`, so
  `contentLostMs` stays 0 and live playback never drifts from the plan.
- **Planned windows are exact**: `planFileStartMs` derives a file's airing start from its fixed place
  in the loop, so every lookup inside one break returns identical windows (breaks.js keys a break on
  `windowStart`). Don't derive planned windows from `atMs - pos.offset`.
- A channel with an ad override on a block other than the airing source's own keeps the overlay model
  (ads that change by the clock can't be planned per file). So does everything with the switch off.
- Q on a planned break (`skipPlannedBreak`, `playback/breaks.js`) moves the view to the break's end
  (`S.timeOffsetMs`), the way a DVR skips ads.
- **Generated breaks segments** (PROGRAMMING › STATION BREAKS): with no bumper in the pool, `buildPod` lays in a
  generated bump-in/out (`generatedBumperEntry`, `entry.generated`, a fixed `durationS`), and every Nth pod a
  generated network promo (type `commercial`, `kind: 'promo'`). They are real schedule time, so they're in the
  plan like any spot, and only in a pod that has ads. Playback draws them (`playback/station-ident.js`) in the
  channel's generated station ID look; station IDs themselves stay text-only over the program.
- **Breaks filled to the second** (docs/design/19 §14, `core/ad-fill.js`): where a break has a length to fill
  (a fitted break, or "Fill each break to about"), `fillToLength` picks the ads that add up to it, seeded, so
  every lookup agrees. **How often each ad airs** is `core/ad-weights.js` (`adAirs`: block, then channel
  `adWeights[entryId]`, then the entry's own `airs`/`weight`). Pass a channel's weights to
  `pickDeterministic(list, seed, slot, weightOf)` (`adWeigher(ch, block)` in interstitials.js); a handpicked
  ref carries `lead: true` and is never swapped. A fitted channel's breaks are sized to what its pool can fill
  (`fitBreakReach`, handed to `core/fit.js` via `setBreakReachProvider` because fit.js can't import
  interstitials.js back); the credits, then the program, make up the difference, never slower than real time.
- **Formats** (docs/design/20 C3, `core/formats.js`): a format is a layer of fit settings plus a break shape
  (shares, cold open, station-ID break, kids' bumpers and ad limit), picked per box, channel or block with
  `program-fit-format`. `fitConfigFor` puts it between the owner's own values and the box's; with no format
  (Auto) it adds nothing, so a change to formats must never alter an Auto plan. A playlist entry can be **part of
  a file** (`inS`/`outS`, `duration` = the part); seek through `seekOffsetOf`, which adds the in point.
- **A file's plan is a pipeline** (`planFile`, docs/design/19 G6): `PLAN_CONTRIBUTORS` add pods in order
  (cadence, tag-forced roll, up-next, station ID and trivia between programs), each pod's position goes
  through `PLAN_POSITION_SHAPERS` (clamp to the body, first-break minimum, edge snap), then `PLAN_SHAPERS`
  adjust the result (the hourly ad cap). A new plan step is a row in one of those lists, in the place
  that keeps today's order; pods are numbered and seeded in the order they're added, so moving a row
  changes what airs.

## Config mutation — read before caching anything

Config objects (channels, interstitial flows, blocks) are mutated **in place** throughout
the codebase — e.g. `setup/flowbuilder.js` does `.steps.splice()` /
`.steps.push()` on the same object reference, and several `main.js` IPC handlers mutate a
`loadConfig()` result before calling `saveConfig()` with it. **Do not add reference-based
memoization of anything derived from config** without first keying it on real invalidation
— a stale cache here means a wrong schedule airing.

`S.configGeneration` (`renderer/js/core/state.js`) is that invalidation: a counter bumped by
`bumpConfigGeneration()` on every known write to `S.config` — in-place mutation via
`saveConfigDebounced()` (the funnel almost every setup-screen edit already goes through,
bumped synchronously before its debounce timer, not inside it) and wholesale replacement via
`resetUndoBaseline()`/`pushUndoSnapshot()`/undo/redo, plus three call sites in `app.js` that
reassign `S.config` outside that funnel (screen-switch refetch, LAN-viewer config poll) and
bump it directly. Any new mutation site that doesn't already flow through one of those funnels
needs its own explicit `bumpConfigGeneration()` call, or a config change through it will go
unnoticed by every cache keyed on the generation. Two caches now key on it:
`resolveActiveCommercials`'s memoization (`core/schedule.js`) and `guide/guide.js`'s render-signature
fast path (skips the per-channel `getChannelSchedule()` sweep on the 30s guide tick when
config/window/filter/selection are all unchanged, just moving the live line and
`past`-dimming instead). A third, `core/schedule-query.js`'s per-day cache, keys on the channel
object plus the generation. Two more sit under the schedule layer (docs/design/19 G4, G7):
`airingSetting`'s effective-settings memo (`core/interstitials.js`: channel object -> block object ->
setting id, plain values only) and `core/config-index.js` (`channelByNumber`, `poolEntriesOfType`,
keyed on the pool array itself). Both also reset when `S.config` is replaced.

**Commands (`renderer/js/core/commands.js`, docs/design/05).** Every config edit in `renderer/js` is a
named command. There are no bare `saveConfigDebounced()` calls left, and
`tests/config-writes.test.js` fails if one is added. `node scripts/audit-config-writes.js`
reports them. Pick the right funnel from `core/state.js`:

- **`dispatch(command, { coalesce, label, skipUndo })`**: the command makes the change itself.
  Examples: `settings.set`, `channel.set`, `channel.insert`, `item.insert`, `item.remove`,
  `file.set`. Pass `{ coalesce: key }` for typing or slider drags so a burst is one undo step.
- **`commitInPlace(command, opts)`**: the UI already changed live objects it keeps references
  to, e.g. a rule row, a flow's cadence, a block's trigger, or an array an editor hands back.
  - The command states the value as it now stands, and is applied only to the undo baseline to
    get its inverse. S.config keeps its objects.
  - `commitItemEdit(collection, [item, cloneJson(item)-before])` is the list-item form.
  - `setup/util.js`'s `commitOwnerFields(channelOrBlock, fields)` is the channel-or-block form.
- **`commitConfigPatch(label, opts)`**: only for transforms that rewrite many parts of config
  at once (curation, tag rename everywhere, resync, import, relink). It records one labelled
  structural patch.
- Watching state written from the TV screen uses `{ skipUndo: true }`.

Undo history stores commands and inverses, not config snapshots, and undo rewinds `S.config`
**in place** (object identity survives). Don't store live config objects inside a command
payload that is kept in history. `dispatch` copies what it inserts, and the aliasing bug this
prevents was real. That copying is also why an editor holding live objects must use
`commitInPlace`: `dispatch` would leave the editor holding a detached copy.
`saveConfigDebounced` itself is still exported because plugin contexts use it.

**A channel's or block's own settings** (docs/design/19 G1–G2). The registry owns the override key
paths: `readOverride`, `writeOverride(entry, owner, level, value)` (takes a box value, stores its
`toOverride` form), `listOverrides`, `clearOverrides`, `overrideFields`. Never write an override path
by hand. To change them as commands, use `owner.setSettings { channel, block?, values: { id: value } }`
(null follows the level above) and `owner.clearSettings { channel, block?, homes }`: each value is
checked by `coerceSettingValue`, undo stores just those values, and a LAN client is refused any
setting marked `remote: false` (a command's own `remoteDenial(cmd)`, read by the host through
`commandRemoteDenial`). `settingSource(id, where)` returns `{ value, layer }`; the layers are data
(`SETTING_LAYERS`), so a new one (an era, a daypart) is one row.

**Channel numbers in config** are listed once, in `CHANNEL_REFS` (`core/commands.js`): renumber and swap
walk it (`remapChannelRefs`) and CHECK CHANNELS lists references to missing channels
(`danglingChannelRefs`). A new field that holds a channel number gets a row there in the same change.

**Channel reshapes** are append-only rows in `CHANNEL_MIGRATIONS` (`core/config-schema.js`), run on
load through the numbered config migrations and on any channel arriving later through
`normalizeChannel`. Each row must be idempotent; never reorder or remove one.

**Main-process config edits go through `configHost.applyCommands()`** (`main/config/host.js`,
exported from `main/config/config.js`), never a `loadConfig()`-modify-`saveConfig()` round trip. The
host broadcasts the applied commands, the renderer applies them via `applyHostUpdate()`, and a
renderer save that predates them gets them replayed on the host, so neither side reverts the
other. A host command must only *set* values (never append or splice), because replay can apply
it twice. Renderer code that needs an immediate save uses `saveConfigNow()` from `core/state.js`, not
`window.api.saveConfig()` directly: it carries the host revision.

Paired LAN viewers learn about config writes from a `config:changed` notice on the viewer event
bus (`main/config/config.js`'s `onViewerRelevantConfigChange`) and refetch `/api/config`. Their poll is
only a 60 s fallback now. If you add a new frequently rewritten piece of host-local watching
state (like `lastChannel` or `volume`), add it to `HOST_LOCAL_FIELDS` in `main/config/host.js`.
Otherwise every paired TV will refetch the whole lineup each time it changes.

## Security model (where the boundaries live)

- **Plugin fallbacks are data.** A plugin that should answer an IPC channel while it is disabled or
  unapproved declares `"fallbackIpc": { "<channel>": <JSON value> }` in its manifest; the old
  `registerFallback(ipcMain)` export is gone. `main/plugins/plugins.js` (`normalizeFallbackIpc`,
  `registerFallbackHandlers`) registers those answers.
- **Remote clients are deny-listed in `main/config/host.js`.** `REMOTE_DENIED_COMMANDS` and
  `REMOTE_DENIED_SETTINGS` name what a LAN control client may never change (plugin approvals and
  settings, network, updates, PIN lock, PC power). Add new host-only commands and settings there;
  the check is keyed on `remote`, not `origin`, so a second remote transport cannot skip it.
- **One generic plugin bridge.** A plugin's on-screen code reaches its own main.js through
  `ctx.ipc` → `window.api.pluginInvoke` → `plugins:invoke` (`main/plugins/bridge.js`), which only
  answers channels that plugin registered through its capability-checked `ctx.ipcMain`. New
  plugins don't get named entries in `main/preload.js`; that's what lets a locally installed
  plugin work in a release build. `capabilities.internet` (optional, signature-neutral when
  absent) is enforced inside an isolated plugin's process by `main/plugins/net-guard.js`, and
  `renderer/js/plugin/permissions.js` is the plain-language wording the approval prompt and
  plugin page share.
- **Writes are atomic.** Main-process JSON/state writers go through `main/util/atomic-write.js`
  (temp file, fsync, rename with retry on Windows' EPERM/EBUSY), not a bare `fs.writeFile`.
  Caches, the viewing log and the library catalogue live in `rerun.db` (`main/util/db.js`) as rows instead
  (schema steps in its `MIGRATIONS`, append-only). An open WAL database can't be
  file-copied safely, so the update safety copy in `main/config/config.js` skips its files and takes a
  `VACUUM INTO` snapshot (`snapshotDb`).
- **The MCP server** (docs/design/21): `main/mcp/server.js` (stdio, run as `node scripts/mcp-server.js`, or
  `RerunTV.exe --mcp` in the packaged app, whose run-as-Node fuse is off; main.js hands over before any app
  start-up, and the server reads fd 0 because Electron's `process.stdin` is silent on Windows)
  computes schedules in its own Node process with the renderer's pure modules and talks to
  `main/mcp/bridge.js`, a 127.0.0.1-only service paired through `createLanAccess('mcp')`. Its writes
  are command batches with `remote: true` (so the LAN deny-lists apply), narrowed further by
  `MCP_COMMAND_TYPES`/`MCP_CHANNEL_FIELDS`; its switches (`network.mcpEnabled`, `network.mcpWrites`)
  are host-only. A new tool is a row in `TOOLS` (`main/mcp/tools.js`) with a closed input schema and
  a case in `tests/mcp-server.test.js`; a write tool that needs a new command type widens the
  bridge's list in the same change. Live check: `run-ui-tests.ps1 -Script verify-mcp.mjs -ConfigJson
  '{"network":{"mcpEnabled":true}}'`.
- LAN pairing and session auth are in `main/lan/security.js`; `SECURITY.md` has the user-facing
  threat model, including the companion app's cleartext-LAN assumptions.

## Usage modes (desktop / TV)

`html[data-mode]` is `desktop` or `tv`, resolved per device by `renderer/js/tv/usage-mode.js`
(docs/design/01, contract C1). It is never stored in `channels.json`.

- **In TV mode**, remote buttons are normalized (`remote/input.js`, pure) and routed by on-screen
  context in `tv/input.js`, which runs before `handleKey` in `app.js`'s keydown listener.
- **Reuse the keyboard path.** Route a TV behaviour as `key:<Key>` whenever the keyboard handler
  already does the job, instead of writing a second implementation.
- **Desktop keys stay the same.** In desktop mode `routeKeydown` returns false, and keyboard
  behaviour must stay byte-for-byte unchanged (the UI suite checks it).
- **Layout and hints** key on `html[data-mode="tv"]` in CSS. Hint-bar spans tagged
  `data-hint-mode="tv"` replace the letter hints in TV mode.
- **Android client.** At `RerunTVInput.version` ≥ 2 it posts RAW Android key events —
  `native({ source: 'android', keyCode, scanCode, repeat, longPress, holdMs, action })` — and
  `remote/input.js` decides what each button means (`ANDROID_KEYCODES`, then this device's
  learn-mode overrides in `remote/profile.js`). There is no keycode table in Kotlin any more, so a
  new remote is a JS change; a host older than 2 can't drive the client at all. `native({ key })`
  (a RemoteKey name) still works for the phone remote and touch controls. Bump the version only
  for an incompatible change to that call.
- **TV overlays.** A new full-screen TV overlay calls `registerTvModal({ isOpen, element, cancel })`
  (`tv/input.js`) to get D-pad dialog handling (spatial focus, OK presses, Back cancels). Don't add
  another hardcoded check to `currentContext()`.
- **Setup with a remote** (docs/design/15). Every remote on the setup screen (phone, controller, a USB IR receiver in
  TV mode, the Android client) goes through `tv/setup-nav.js`'s `remoteOnSetup`. A new setup control must
  be reachable by position inside its zone (`data-nav-zone`); a control a D-pad can't work in place gets a
  remote picker (`ui/tv-pickers.js`) the way long selects, colours and date-times do. A physical keyboard in
  desktop mode never reaches it.
- **Open and save dialogs.** Call `showOpenDialog`/`showSaveDialog` from `main/ui/pickers.js`, never
  Electron's `dialog.show*Dialog` (`tests/pickers.test.js` fails). The File and folder picker setting
  decides whether the RerunTV picker (`renderer/js/picker/`) or the Windows dialog opens.
- **TV menu.** In TV mode `tv/menu.js` is a one-column hierarchy (`tvRootItems`); desktop keeps the
  flat grid (`actions()`). A setting a remote should reach goes in `tv/setup.js` as a `valueItem`
  (◀▶ steps it).
- **Plugin channels in TV mode** get `onAction(action, ctx)` (ctx v5) before core. Unhandled actions
  fall back to core, so ▲▼ still change channel.

## On-screen layout (cable-guide, three skins)

There is one layout, the cable-guide layout (docs/design/13, docs/design/22). The legacy layout was
retired (doc 22 §5.5): `html[data-ui]` always reads `cable-guide` (plugins still check it), and
`currentUiMode()` is a constant. Three skins ship: Classic '05, HD '15 and Cloud '16
(`html[data-guide-layout]` classic / hd / cloud). A third-party pack without `ui: 'cable-guide'` draws
as an HD-shaped skin in its own colours (`html[data-cg-mapped]`). A channel's identity theme is only an
accent colour. New installs start on `cable-guide-hd-15`.

- **Logic is shared, markup and CSS fork.** Don't fork schedule, guide-model or input code for the
  layout. New cable-guide CSS goes in `renderer/css/cable-guide.css` under
  `html[data-ui="cable-guide"]` (`tests/cable-guide.test.js` enforces the scope and the `--cg-*`
  token coverage). Keep `:is(...)` lists free of nested parentheses; the scope test's splitter
  can't read them.
- **Full pages** use `cable-guide/page.js`'s `openCgPage` (header, picture box, modal stack, Back).
- **Overlay signal.** Anything that shows over live TV registers with `registerOverlaySurface`
  (`display/overlay-signal.js`); a surface that is removed rather than hidden must call the
  unregister function it returns. Plugins that hide while a menu is up read
  `html[data-ui-overlay]`.
- **Everything drawn on a channel is placeable.** Any element shown over a channel other than the
  program itself (cards, bars, badges, generated station IDs, tickers) is an `OVERLAY_LAYOUT_TARGETS`
  entry (`display/mode.js`) with a `SAMPLE_TEXT` entry in `setup/overlay-layout-editor.js`, and its
  runtime position follows the saved profile (`savedOverlayLayout(id)`). Wire a new one in the same change.
- **Theme switching in tests** goes through `window.applyTheme()`, not a bare `data-theme` write,
  or the layout never changes.
- **Compare with reference screens.** Every cable-guide screen is checked side by side with
  screenshots of the real boxes before it is called done.

## Two windows: the TV and the desk setup window (docs/design/16)

With Picture & Sound › Screen › "Setup on the desk monitor" on, setup opens in a second window
(`main/ui/desk-setup.js`, the same bundle at `index.html?role=desk`) while the TV window keeps playing.

- **`getMainWindow()` still means the TV window.** Something that answers what a person just did (a
  dialog, the picker) uses `getActiveWindow()`. Something setup listens to goes through
  `sendToAppWindows()`. TV-window controls (fullscreen, UI scale, aspect lock) ignore
  `fromDeskWindow(event)`. All of these are in `main/config/window-ref.js`.
- **The desk window is just another config-host client.** Its edits are command batches like any
  window's. A whole-config save broadcasts `{ resync: true, client }` and the other windows resync.
- **`window.__deskSetup`** is set in `browser-api-shim.js` before any module runs. Background jobs check
  `isBackgroundOwner()` (`core/util.js`), not `window.__isViewer`, so none runs twice.
- **Leave setup with `leaveSetupScreen()`, preview with `previewOnTv()`** (app.js), never a bare
  `showTvScreen()` from a setup action: in the desk window those close it and send the preview to the TV.

## Setup screen patterns

- **Shell:** sidebar sections, a `#setup-content` scroll pane and a pinned status bar
  (docs/design/03). Section `data-tab` ids are older than their names: `display` is Picture &
  Sound, `audio` is System, `programming` is Programming (once Breaks) and `guide` is Look;
  `guidetm` is Guide & Time Machine, `ondemand` is On Demand & DVR and HELP is the header ? button
  (docs/design/22 §9). Keep ids when moving panels between sections. A page merged into another
  keeps its panel (`data-subtab-with="<parent>"`) and a hidden button (`data-subtab-merged`) that
  opens the parent page, so its id, registry `home` and search results still work.
- **Settings registry** (`core/settings-registry.js`, docs/design/14): every setting is one entry
  (path, label, help, type, range or choices, default, home page, level, per-channel override, TV
  menu item). It's pure, so pass it the config. `tests/settings-registry.test.js` checks each static
  row in index.html against its entry and checks that every box path is a section `settings.set`
  accepts (`SETTING_LABELS` in `core/commands.js`). So a new setting means a registry entry first:
  - `bound: true` wires a plain row through `setup/controls.js`'s `renderPathRows`;
  - `tv: { section }` puts it in the TV menu's SETUP;
  - `override` gives channels and blocks an `OverrideRow` (`setup/override-row.js`). The pure
    schedule layer reads such a setting through `settingFor` with the channel and the block
    airing (`airingSetting` in `core/interstitials.js`, `fitConfigFor(ch, block)`), never
    `S.config.<section>` directly, or a channel's or block's own value is ignored.
  Defaults come from the registry (`core/setting-defaults.js`).
- **Channels:** a list plus the selected channel's editor. `S.setupSelectedChannel` picks which
  channel; set it before `renderChannelList()` whenever numbers change.
- **New box-level settings:** write a `.setting-row` (`renderer/js/ui/field.js` SettingRow) with a
  sentence-case label wired `for` its control and a one-line help (`.setting-row-help`). The help is
  data: on a desk it shows under the focused row, in TV mode in the header for the focused row,
  and settings search reads it.
  - Use `data-depends-on` for settings that only apply while a switch is on.
  - Add `data-synonyms` for words people would search for.
- **Live layout editor** (the O key, LIVE EDITOR buttons): `setup/overlay-layout-editor.js`,
  re-exported by `setup/util.js`. The panel docks to the edge away from the selection, so a new control
  must not assume a fixed position. Keep the `.logobug-live-*` class names: the UI harness and the custom
  overlay editor (`setup/overlay-editor.js`) share them.
- **Search:** rows become search results automatically, and new setup actions go in
  `setup/command-palette.js`'s `searchActions()`.
- **A channel's SCHEDULE page** is ON AIR · BLOCKS · CALENDAR (docs/design/02 §4.5).
  - ON AIR (`setup/onair.js`) is the editable timeline. Gestures become commands in DOM-free
    `timeline/edits.js`.
  - Each edit is previewed with `proposeEdit` + `diffSchedules` (`core/schedule-query.js`) before
    it's dispatched.
  - A new schedule edit should follow that path. Anything derived from a proposed channel copy
    must key on the channel object, never `ch.number`, or it will read the live channel's
    cached results.

## Directory map

- `main/main.js` — app lifecycle, window creation, `ipcMain` registrations (grouped by
  `// ---------- Section ----------` divider comments — keep that convention when adding
  handlers).
- `main/<area>/` — focused modules split out of `main.js`, one folder per concern, each file with a
  header comment explaining its scope: `config/` (`config.js` config/backups, also where
  `backupUserDataForUpdate()`/`restoreUserDataIfWiped()` protect the portable userData folder across
  an auto-update install; `host.js` the config host; `diff.js` pure config-summary diffing;
  `window-state.js`, `window-ref.js`), `plugins/` (`plugins.js` discovery/loading, `activation-order.js` which
  plugins start together at boot (only `dependsOn` orders them), `capabilities.js` capability-checking, `isolation.js`/`isolation-runtime.js`/`rpc-channel.js`
  isolated-plugin processes), `lan/` (`viewer-server.js`, `discovery-server.js`, `startup-server.js`,
  `connections.js`, `control-browse.js`, `asset-upload.js`, `tv-client.js`, plus shared pairing/session
  auth in `security.js` and viewer-config redaction in `viewer-projection.js`), `media/` (`media.js`
  scan/transcode, `dispatch.js` the local-vs-plugin media-ref dispatch layer, `bridge.js`,
  `protocol.js` the `app://` scheme, `loudness.js`, `cropdetect.js`, `ffmpeg-install.js`, `mime.js`),
  `updater/` (`updater.js` via electron-updater, `state.js` pure history/version-transition helpers,
  `api-cache.js`), `diagnostics/` (`diagnostics.js` bounded/redacted logging for the support-bundle
  export, `history.js` viewing log), `library/` (store/scan/identity/migrate/service), `personal/`,
  `ui/` (dialogs, scale, screen placement, CEC), `system/` (`shutdown.js`, the opt-in PC-shutdown
  countdown behind SYSTEM › POWER, the TV menu's SHUT DOWN PC and the companion remote's button; its
  renderer half is `renderer/js/playback/pc-power.js`), and `util/` (`http.js`, `path-safety.js`, `db.js` the `<userData>/rerun.db` SQLite file via built-in `node:sqlite`,
  which holds the API, loudness and crop caches, the viewing log and the library index; channels.json stays JSON).
- `main/splicer/` — the Video Splicer (setup › LIBRARY › SPLICER): command-line scripts
  (`splice.js`, `combine.js`) run in an Electron utility process by `service.js`, which
  queues runs and streams their output to `renderer/js/setup/splicer.js`. The cut editor's
  data model is `renderer/js/library/splice-plan.js`. It was a plugin until 2026-09-26;
  an installed copy is skipped (`FOLDED_INTO_CORE`, `main/plugins/plugins.js`).
- `renderer/js/` — one folder per concern: `core/` (`state.js`, `schedule.js`, `interstitials.js`,
  `commands.js`, `schedule-query.js`, `keymap.js`/`key-remap.js`, `util.js`, ...), `playback/` (`core.js`,
  `breaks.js`, `timemachine.js`, `power.js`, `recovery.js`, ...), `guide/`, `timeline/`, `setup/` (the
  Channel Setup screen, entry `setup/index.js`), `tv/` (TV mode, `usage-mode.js`), `remote/`, `display/`
  (themes, eras), `library/`, `personal/`, `plugin/`, `update/`, and `ui/` (the component kit). `app.js` is
  the renderer entry point. `core/state.js` holds the single shared `S` object; `core/util.js` holds small
  pure helpers used across files (`formatClock`, `autoHideAfter`, `isEnabledByDefault`, etc.) — check there
  before writing a new one-off helper. Recent additions worth knowing about:
  `plugin/settings-schema.js`/`setup/plugin-settings.js` (the declarative plugin-settings
  contract and the PLUGINS-tab renderer that composes core + plugin sections, isolating one
  broken section from the rest of the tab), `update/notice.js`/`update/progress.js` (the
  update-ready toast and the separate `update-progress.html` window), `library/sync.js`/
  `library/sync-core.js`/`library/relink.js` (opt-in folder resync and the channel-health
  relink workflow), `library/channel-package.js` (portable single-channel export/import), and
  `api-contract.js` (the canonical `window.api` surface list, checked against the sandboxed
  preload by `tests/api-surface.test.js`). Channel presets (docs/design/08): the pure engine is
  `library/channel-builder.js` (`compilePreset` returns a channel plus ad-pool entries; a preset's
  `channel` may set only an allow-listed set of fields), the LIBRARY › PRESETS screen and the one
  preview-and-apply flow (`applyPreset`, also used by CHANNELS › + ADD CHANNEL) are
  `setup/presets.js`, saved presets live in the library index (`presets`), and the artist / song
  lower third a music channel shows is `playback/track-card.js` (`ch.trackCard`).
- `plugins/<id>/` — each plugin is self-contained: `manifest.json`, optional `style.css`,
  `renderer.js` (ES module, dynamic-imported from `app://plugins/`), optional `main.js`
  (main-process code), optional `settings.js` (manifest's `"settings"` field) for a plugin's
  PLUGINS-tab settings UI — kept separate from `renderer.js` so channel-render logic and
  settings-panel logic don't have to share a file; every first-party plugin now uses this
  split. Plugins cannot `import` core JS or each other's files directly (different origins) —
  shared core helpers are exposed via `window.RCBPlugins.ctx` (`renderer/js/plugin/host.js`'s
  `installGlobalApi()`). If two plugins need the same logic, expose it through `ctx` rather
  than duplicating it or having one plugin depend on another.
- `PLUGIN_DEVELOPMENT.md` — the plugin author's guide; keep it in sync with `ctx`'s actual
  shape when you add/remove something from `installGlobalApi()`.

## Working conventions

- **No sandboxed test suite, but this specific dev machine can actually run the real app.**
  Most sandboxes have no display and no `node_modules`, so the old default here was "verify
  syntax with `node --check <file>` and say UI changes are unverified." On the maintainer's own
  Windows dev machine, though, `node_modules` is installed and there's a real display — `electron
  . --remote-debugging-port=9222` launches an actual window with a working CDP endpoint (Electron
  supports `Page.captureScreenshot`/`Runtime.evaluate`/`Input.*`, but NOT the `Browser.*`
  window-management methods — no `Browser.setWindowBounds`; to start maximized, pre-seed
  `<userData>/window-state.json` with `{"isMaximized":true}` before launch instead, since
  `main.js` reads that file itself). A from-scratch CDP-driven UI test suite (`tests/ui/`, tracked —
  see `tests/ui/README.md`) was built and verified working end-to-end this way — full tab/subtab
  screenshot sweep plus targeted functional checks via `Runtime.evaluate` calling real exported
  functions (`S.config` mutations, dynamic `import()` of renderer modules, computed-style
  assertions), not just DOM presence checks. Two hard-won lessons if you rebuild or extend it:
  (1) **`main/config/config.js`'s `portableUserDataDir()` hardcodes config to `<repo>/userData` and
  ignores Electron's `--user-data-dir` switch entirely** — that's the developer's real live
  channel library, so any automated run MUST back it up (rename it aside) before launching and
  restore it after, in a `finally`/try-finally that also runs on a crash. (2) **`Start-Process`
  against `electron.cmd` returns the `cmd.exe` wrapper's PID, not any real `electron.exe`
  process** — killing "the" PID from `Start-Process` does not reliably kill anything and leaves
  orphaned processes holding file locks on `userData` (this actually happened and stalled a
  cleanup mid-session); find and kill every `electron.exe` whose command line mentions the repo
  path instead (`Get-CimInstance Win32_Process`), and wait for them to actually exit before
  touching `userData` again. Don't assume this capability exists in a fresh/different
  environment — verify `node_modules` and a working CDP handshake before relying on it, and
  never run the test suite's `.mjs` directly without its `.ps1` safety wrapper. For "screenshot
  every theme visually with real data" specifically (not the synthetic-fixture suite above), use
  `tests\ui\theme-visual-sweep.ps1` (`-Theme <id>` for just one) — see `tests/ui/README.md`'s "Full-theme
  visual sweep" section for what it does and two more gotchas specific to using a **real**
  (non-fresh) `userData` copy: the startup update-check gate delays the real window by up to 12s
  when `config.updates.strategy === "startup-auto"` (poll for the page, don't grab it once), and
  setting `S.currentNumber` directly does not tune a channel — use `tuneToChannel()` from
  `playback/core.js`. Keep this whole sweep scoped and bounded (one pass, one script) rather than
  spawning multiple overlapping agents at it — that happened once, produced three redundant
  partial runs, and was slower overall than just running the script directly.
  `package.json`'s `"test"` script is `node scripts/run-tests.js`, which runs the tracked unit tests in
  `tests/*.test.js` (not the CDP suite above; `npm test` gates commits). `npm run lint` runs ESLint
  (`eslint.config.js`) and CI fails on any finding, so fix what it reports rather than adding disable comments.
- **Comments are the code reference.** `npm run docs` builds TypeDoc HTML into `docs/api/html`
  (`scripts/build-docs.js`, `tsconfig.docs.json`) in about half a minute. TypeDoc reads the JavaScript
  through the TypeScript compiler (nothing is type-checked or emitted), so JSDoc types become real,
  linked types. It covers tracked files under `main/`, `renderer/js/`, `plugins/` and `plugin-dev-kit/`
  (`moduleDetection: "force"` keeps each plugin script's names its own); README.md is the front page and the
  other guides and `docs/design/` are pages beside the API. A comment directly above a top-level function,
  class, class member or variable (no blank line between; `/** */` or `//`) documents it, and its first
  sentence is the summary. The first comment block in a file (a `//` header) is the file's description. Keep
  writing ordinary comments; write `@` in prose inside backticks (`` `@keyframes` ``), or TypeDoc reads it as a
  tag. `scripts/typedoc-plugin.mjs` adds what TypeDoc doesn't do on its own:
  - the file headers and the functions, classes and constants a file doesn't export ("Internal" groups);
  - folding `@param opts.key` lines that TypeScript can't attach to the parameter's type into its description;
  - the website's look (`docs/typedoc/rerun.css`, the site header bar) and the design docs' Mermaid diagrams;
  - import, call, caller and class graphs from `scripts/docs-graphs.js`. It follows each file's imports to the
    real function, so an edge is only drawn when the reference resolves, and lays graphs out for reading
    (grouped by file, a second step only for short lists, long lists summarized). Graphviz is needed; without
    it the build skips the graphs.
  - **Every top-level function, class and class method gets a JSDoc block** (`/** ... */`): a
    one-sentence summary, then `@param {Type} name ...` for each parameter (`opts.key` for destructured
    fields, `[name=default]` for optional ones) and `@returns {Type} ...` when it returns a value.
    TypeDoc shows these as the parameter and return docs, and VS Code reads them for hover help.
  - TypeScript's JSDoc tags work too: `@typedef` and `@callback` declare a named type other comments can
    use, `{@link name}` links to another documented name.
  - Section dividers (`// ---------- X ----------`) and one-line notes on constants stay `//`; the
    plugin drops divider lines from the docs.

  The Pages workflow (`.github/workflows/pages.yml`)
  publishes it under `api/` of the project site, behind the website in `site/` (a Vite + React app: `npm run site` builds both
  into `_site/`, `npm run site:dev` serves it with live reload; feature pages are `site/src/pages/features/*.jsx`,
  listed in order in `site/src/features.json`); the Download button follows the newest release, so the page has no version to bump.
- **What's New is hand-kept.** When a push to `deploy` ships something users would notice, add a dated entry at the top of
  `CHANGELOG` in `renderer/js/setup/help.js` (HELP › What's New), run `node scripts/release-notes.js --changelog` to
  regenerate `CHANGELOG.md` (a test fails until you do) and, for something worth pointing at, add a `HIGHLIGHTS`
  item in `renderer/js/update/highlights.js` (the post-update card). The GitHub release body is built from the What's New
  items added since the previous release, with GitHub's generated commit list below it.
- Prefer editing existing files; keep helpers in their established home (`util.js` for
  renderer-wide helpers, a plugin's own file for plugin-local ones) rather than introducing a
  new shared module for a single use.
- The `Edit` tool's `replace_all` does plain substring matching, not word-boundary regex — a
  blind rename of a short identifier (`p`, `cc`, `sd`) can corrupt unrelated words or other
  scopes reusing the same name. Check `\b<name>\b` occurrences and scope renames per-function
  before using `replace_all`, or do it by hand.
- This app has no separate "staging" environment — `master` is deployed as-is. Commit with
  descriptive messages; only commit/push when asked.

## Recent work (context for future sessions)

An extensive audit-and-fix pass (see git log on `master`) covered, in order: security fixes
(path traversal, missing timeouts, unbounded request bodies), a broken feature, stale docs,
main.js/main/plugins/plugins.js decomposition into focused modules, general polish, a round of
performance fixes (async I/O instead of blocking calls, caching, bounded queues/caches,
debouncing), and a readability pass (naming, dense conditionals, comment trims, small
dedup). Two items — a `resolveActiveCommercials` memoization and a `guide/guide.js` DOM-diffing
fast path — were deferred twice for the config-mutation reason above before finally landing,
gated on the `S.configGeneration` counter described there. Any future cache derived from
config must key on that same counter (or extend it) rather than inventing its own
invalidation story.

A second, larger pass followed (still on `master`, all after the audit above): auto-update via
electron-updater (background checks, a settings panel, a guided/silent install flow, and the
userData-preservation fix in `main/config/config.js` after a real update wiped a user's channel
lineup — see `main/updater/updater.js`/`main/updater/state.js`); the media-source abstraction letting a
plugin supply channel content from somewhere other than local disk (`main/media/dispatch.js`,
the `mediaSource` plugin capability, `library/sync*.js`, `playback/recovery.js` for
provider-backed fetch/recovery); a plugin-settings split (every first-party plugin's UI moved
from `renderer.js` into its own `settings.js`, formalized by `plugin/settings-schema.js` and
composed by `setup/plugin-settings.js`); LAN hardening (`main/lan/security.js`'s per-service
pairing-code + session-cookie auth, `main/lan/viewer-projection.js`'s config redaction for the LAN
viewer); several new plugins and theme packs; and a UI/UX polish pass across `setup.css`/
`tokens.css`/`overlays.css`. This pass also produced a `tests/ui/` suite and an `AGENTS.md` (both tracked now; see
the test-suite note above; `AGENTS.md` is now just a pointer to this file). As with the
first pass, no new invalidation scheme was invented for config-derived state — the
`S.configGeneration` counter above is still the one to extend.
