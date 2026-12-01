# 16 — Setup on the desk monitor

Status: built 2026-12-01 (uncommitted at the time of writing). Live check: `tests/ui/verify-desk-setup.mjs`
(14/14 against a real two-window run); unit tests: `tests/desk-setup.test.js`.

**As built, differences from the plan below:**
- Plugins load normally in the desk window (renderer.js too): theme packs and plugin channel types register
  there, and setup needs both. The desk window never tunes, and main mutes its audio
  (`webContents.setAudioMuted`), so channel code and theme sounds don't play twice.
- The settings live on Picture & Sound › Screen beside "Show on screen", not System › This device.
  "When the desk window closes" is Keep watching / Return the TV to live (ends a desk preview).
- A whole-config save (`saveConfigNow`, used by DONE, import, restore) had no broadcast; the host now sends
  `{ resync: true, client }` after one and other windows call `resyncFromHost`. Needed for two windows.
- PREVIEW, ON AIR's Watch from here and AIR CHECK's force go through `previewOnTv` (app.js); leaving setup
  through `leaveSetupScreen`. On the TV a desk preview is `S.deskPreviewActive`; S ends it (back to live).
- The live overlay editors still open the picture in whichever window you are in (muted in the desk window).

## 1. Why

RerunTV's intended use: **set it up at the PC with a mouse and keyboard, watch from the couch or bed with
a remote or controller.** The usual hardware is one PC with a desk monitor and the TV on HDMI as a second
screen. Today the app is one window, and that window is on the TV. Opening setup at the desk means the
setup screen appears *on the TV*, playback stops, and you edit a 10-foot screen from 2 feet away (or
drag the window across and back).

Goal: setup opens in **its own window on the desk monitor** while the TV keeps playing, and edits show
up on the TV as you make them. It is a setting: it can be switched off and configured.

## 2. What already exists (so this is smaller than it sounds)

- **The config host is a multi-client single writer** (`main/config/host.js`, doc 05 step 6). Every
  writer posts command batches with its own client id and the revision it built on; the host dedupes,
  applies compatible batches, refuses conflicting ones (the client resyncs), and broadcasts each applied
  batch as `config:applied`. The renderer (`core/state.js` `flushCommands` / `applyHostUpdate`) already
  works this way. **A second window running the same renderer is just another client.**
- **A setup-only boot exists**: `window.__controlClient` (the LAN `/control` panel) makes `app.js` boot
  straight into `showSetupScreen()` without starting the TV. It is tied to the browser shim today.
- **Background jobs are already gated** on `window.__isViewer` (DVR scheduler, curation, library sync,
  companion pushes, personal-state ownership). A desk window needs the same gates under its own flag.
- **The TV renderer already reacts live to other clients' edits** (`applyHostUpdate` bumps the config
  generation and notifies scheduling), which is how the LAN control panel's edits reach the screen.

## 3. What has to change

### 3.1 Main process
1. **A window registry** beside `window-ref.js`: the TV window (today's main window) and at most one desk
   setup window. `getMainWindow()` stays "the TV window".
2. **Broadcast `config:applied` to every app window**, not only the main one (`config.js:885`).
3. **Audit the 29 `getMainWindow()` uses.** Most stay TV-only (fullscreen, UI scale, CEC, screen placement,
   update progress). The ones that answer a request must answer *the window that asked*: open/save
   dialogs (`ui/pickers.js`, 6 uses) parent to `BrowserWindow.fromWebContents(event.sender)`, and the
   picker's remote/desk context is per window.
4. **Create the desk window**: same `preload.js`, same CSP and navigation guards, loads
   `index.html?role=desk`. Placed on the chosen display (reuse the screen-placement module, never the
   TV's screen), with its own saved bounds (`desk-window-state.json`). `backgroundThrottling` can stay on
   for it: nothing plays there.
5. **IPC**: `deskSetup:open`, `deskSetup:close`, `deskSetup:status`, and a `deskSetup:changed` event so
   the TV window knows whether a desk window is up.

### 3.2 Renderer (`?role=desk`)
1. A `window.__deskSetup` flag read once at boot (next to `__controlClient`). `init()` boots to setup;
   `installTvScreen`, `installPcPower`, the drift watchdog, media session, wake lock, update notice and
   every `__isViewer`-gated background job are skipped (a shared `isBackgroundOwner()` helper instead of
   repeating both flags).
2. **Plugins**: load each plugin's `settings.js` and style, **not** its `renderer.js`, so a plugin's
   channel code and timers never run twice. Plugin settings sections already live in `settings.js`
   (the settings split), which is what makes this possible.
3. **DONE / Back** close the desk window instead of switching to the TV screen. Setup's PREVIEW and the
   channel preview tune **the TV** (an IPC to the TV window) rather than playing in the desk window.
4. **Undo** stays per window (each client has its own command history); a refused batch resyncs that
   window as it does today.
5. The desk window keeps the desktop look whatever the TV is doing: usage mode is per device and the
   desk window always resolves to desktop.

### 3.3 The TV window
- When a desk window is open, the TV's own SETUP still works (for the remote), and shows a one-line note
  "Setup is also open on the desk monitor".
- Edits from the desk land live through `applyHostUpdate`; nothing new is needed for that.

## 4. Settings (toggleable and configurable)

Registry entries (doc 14) with setup rows under **System › This device** and TV menu items under
SETUP › CONTROLS:

| Setting | Path | Choices | Default |
|---|---|---|---|
| Setup on the desk monitor | `deskSetup.enabled` | on / off | off |
| Desk monitor | `deskSetup.screen` | Automatic (a screen that isn't the TV's) / each connected screen | Automatic |
| Open setup there from | `deskSetup.openFrom` | Keyboard and mouse only / Everything / Only the button | Keyboard and mouse only |
| Keep it open at launch | `deskSetup.openAtLaunch` | on / off | off |
| When the desk window closes | `deskSetup.onClose` | Keep watching / Return the TV to the channel being previewed | Keep watching |

"Keyboard and mouse only" means: S, the setup button or a mouse click opens the desk window; a remote or
controller still opens setup on the TV. With only one screen connected, the setting does nothing and the
row says so. These are host-local (`HOST_LOCAL_FIELDS`, so paired TVs don't refetch) and host-only
(`REMOTE_DENIED_SETTINGS`: a LAN client can't open windows on this PC).

## 5. Steps

1. Main: window registry, `config:applied` to all windows, dialog parenting by sender (audit list in the
   commit). Unit tests for the registry and the screen choice (pure).
2. Renderer: `?role=desk` boot, background-owner gate, settings-only plugin load, DONE closes.
3. Desk window creation, placement, saved bounds, IPC; TV-side note.
4. Settings: registry, rows, TV items, `HOST_LOCAL_FIELDS`, deny-list.
5. PREVIEW on the TV from the desk window.
6. Live check (CDP sees both windows as pages): edit in the desk window and see it on the TV; a conflict
   from both windows resyncs cleanly; plugins load once; nothing plays in the desk window; closing it
   leaves the TV playing. Then CLAUDE.md, What's New, manual.

## 6. Risks
- A plugin whose `settings.js` assumes its `renderer.js` ran (shared module state). Check every
  first-party plugin; a plugin can opt out with a manifest flag and show "Open this on the TV".
- Code that assumes `S.isSetupOpen` means the TV is in setup. The desk window must never set it in the
  TV renderer; it only affects its own copy.
- Two windows writing watching-state (volume, last channel): the desk window never writes it.
- Test harness: launch flags and the userData safety rules apply unchanged; PC shutdown is already forced
  off in test copies.

## 7. Not doing
- Moving the one window between screens (still one screen at a time, playback stops).
- Using the LAN `/control` page in a browser for this: it is deny-listed for host-only settings by design
  and has no file pickers.
