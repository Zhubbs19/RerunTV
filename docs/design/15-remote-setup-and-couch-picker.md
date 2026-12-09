# 15. Full setup with a remote, and a couch file picker

Status: steps 1–4 built (2026-12-01); steps 5–7 not yet.

### Built (steps 1–4)

- **Setup navigation** (§2–§3): `renderer/js/tv/setup-nav.js`, pure rules in `tv/setup-nav-model.js`. Zones
  are `data-nav-zone` in `index.html`; `html.remote-nav` shows the ring and `#setup-remote-hint`. The phone
  (`pressCompanionRemote`, both modes), a controller (`gamepadInput`), a USB IR receiver in TV mode (`setupKeyCapture`,
  real key presses only) and the Android client all reach `remoteOnSetup`. Inside a list + detail pane, moves
  stay in that pane until its edge. Rows that take focus are the stops; their ⋯ opens on MENU or a long OK.
- **Controls** (§4): `ui/tv-pickers.js` (long-select list, colour swatches, date-time stepper). Move… on any
  `[draggable]` row replays the list's own drop. Icon buttons' tooltips show in the hint line.
- **Picker** (§5): every open/save dialog goes through `main/ui/pickers.js` (`tests/pickers.test.js` guards
  it); `main/ui/browse.js` lists the disk. The renderer half is `renderer/js/picker/`: `file-picker.js` (the
  desk layout) and `file-picker-tv.js` (the couch layout, one column, the cable-guide header and buttons,
  whole rows). The first TV design (three columns, tools row, corner buttons) was rejected as hard to use
  from the couch; §5.3's layout below is superseded by the one-column couch picker.
- The remote's DIALOG table gained MENU (`dialog-menu` event) and CH ▲▼ (Page Up/Down to the dialog).
- Verified live on a 4K TV at 300 % with the phone, a controller and IR receiver keys: setup 37/37, picker 21/21.
- **Setup size in TV mode** (2026-12-09, System › This Device, TV menu SETUP SIZE, default 150 %): while setup
  is open in TV mode the window zoom is the Interface size times this (`app.js` `applyInterfaceScale`,
  `main/ui/scale.js` `zoomWithMultiplier`), so its desk-sized type reads from the couch. It never makes the page
  narrower than 1100 px (where setup folds its sidebar) or zooms past 3x; leaving setup puts the zoom back.

The TV-mode audit of 2026-11-29 (`docs/audits/tv-mode-audit-2026-11-29.md`, run on a 4K TV driven by a
PC over HDMI and controlled from the companion app) found that watching, the guide and the TV menu work
well from the couch, but **full setup can't be used with a remote at all**: the phone's D-pad and IR receiver
arrows do nothing there, Back leaves setup in one press, and 24 places in setup open the Windows file
dialog, which a remote can't drive.

Doc 01 §2 made "full deep editing in TV mode" a non-goal and planned a handoff to a phone or computer
(§7) instead. That fits an Android TV box. It doesn't fit the setup this project is mostly used with,
where **the computer is the TV**: there is no other computer to hand off to, and the person is on the
couch with a phone remote (and soon an IR remote through a USB IR receiver).

**The rule this doc works to: RerunTV is a one-stop shop.**
- Everything a person does with the box happens inside the app, with nothing but a remote: Explorer,
  a browser, Notepad and the phone are all unnecessary. The one exception is copying the media onto a
  drive in the first place.
- The phone and a mouse are conveniences, never requirements.
- Every editor, including the ones built around a mouse, gets a way to work with D-pad + OK + Back. Each
  place that sends the person out of the app today gets an in-app replacement (§7).

This replaces doc 01's non-goal for the Electron app.

It proposes:
1. **one remote navigator** for the setup screen, used by every remote (§2);
2. **zones, focus memory and a Back ladder**, so moving around setup is predictable (§3);
3. **every control type operable** with ◀▶ and OK (§4);
4. an **in-app file and folder picker** for opening and saving, built for the couch and equally usable
   at a desk. A setting decides when it replaces the Windows dialogs: when a remote is in use, always,
   or never (§5);
5. **remote modes for the mouse-built editors**: ON AIR, flows, overlays, the splicer (§6);
6. an **in-app replacement for everything that leaves the app** today (§7);
7. then build order (§8) and checks (§9).

## 1. Today

- Inputs on the setup screen:
  - **Phone (companion app):** `pressCompanionRemote` (`remote/companion-control.js`) sends desktop keys
    (`ArrowDown`, `Enter`, `Escape`) as a window `KeyboardEvent` (app.js `relayRemoteKey`).
  - **IR receiver / keyboard in TV mode:** `routeKeydown` sees context `none` on setup and stands aside, so the
    keys reach `setup/keyboard.js` as plain keys.
  - **Game controller:** `gamepadInput` → `gamepadOnSetup` (`tv/input.js`), a real spatial navigator.
  - **Android client:** `RerunTVInput.native` → context `none` → ignored.
- `setup/keyboard.js` is Tab-first. Arrows only work once focus is inside a tab bar or list, and with
  focus on `<body>` (where setup opens) they do nothing. 8 ▼ presses in the audit: focus never moved.
- `gamepadOnSetup` already does most of what a remote needs: spatial moves over `#setup-screen`
  (`ui/focus.js moveFocusSpatially`), ◀▶ step a `<select>` or range slider (`stepControl`), OK presses,
  a text box opens the on-screen keyboard (`editWithKeyboard`). Only controllers reach it.
- Back on setup leaves it at once.
- Pointer-only inventory (2026-11-29):
  - 24 native picker calls through the six `dialog:select*` handlers (`main/ui/dialogs.js`) in 15 files;
  - drag in 13 files (channel list, flows, titles, theme browser, overlay editors, ON AIR, splicer);
  - right-click menus in 3 (channel list, ON AIR, presets; ⋯ buttons already cover most of them);
  - 62 number inputs, 25 sliders, 4 colour inputs and 2 date-time inputs, which `stepControl` doesn't
    handle except sliders;
  - 19 hover-only `title` tooltips in `index.html`.

## 2. One navigator for every remote

Rename `gamepadOnSetup` to `remoteOnSetup` and move it into its own module
(`renderer/js/tv/setup-nav.js`), with the pure parts (zone choice, Back ladder, stepping) separately
testable. Route to it:

| Input | Today on setup | After |
|---|---|---|
| Game controller | `gamepadOnSetup` | `remoteOnSetup` (unchanged behaviour) |
| Phone D-pad / OK / Back | desktop keys to `setup/keyboard.js` | `remoteOnSetup`, in **both** modes |
| Android client | ignored | `remoteOnSetup` |
| IR receiver / keyboard arrows, Enter, Esc | `setup/keyboard.js` | `remoteOnSetup` **in TV mode only** |
| Keyboard in desktop mode | `setup/keyboard.js` | unchanged (CLAUDE.md: desktop keys stay byte-for-byte) |

- The phone is a remote in either mode, so its D-pad always navigates. A physical keyboard in desktop
  mode keeps Tab, G-then-letter and J/K.
- **Entry focus:** when setup opens and the last input was a remote, focus the current section's
  sidebar button, so the first press already has somewhere to go.
- **Visible focus:** `html.gamepad-nav` becomes `html.remote-nav`. Any remote press sets it and pointer
  movement clears it. It draws a thick ring in the theme's focus colour, sized for distance (doc 04
  tokens). The cable-guide setup header already shows the focused row's help; keep that updating on
  remote focus.
- **Hint line:** in `remote-nav`, the status bar shows `▲▼◀▶ MOVE · OK SELECT · ◀▶ CHANGE · BACK`, or
  the focused control's own hint (a slider says `◀▶ ADJUST`).

## 3. Zones, focus memory and Back

Pure geometry jumps oddly on this layout (from a channel row straight into a colour swatch). Setup gets
four **zones**, marked with `data-nav-zone`: `sidebar`, `header` (search, ?), `content` (the section,
including list + detail and tab bars) and `status` (Undo, Redo, Search, Start Watching).

- Spatial moves stay inside the current zone.
- A zone is left only at its edge:
  - ◀ at the content's left edge goes to the sidebar, on the current section;
  - ▶ from the sidebar goes into content;
  - ▲ at the top of content goes to the header;
  - ▼ at the bottom of content goes to the status bar.
- **Focus memory:** each zone remembers its last element per section (by a stable key: `id`,
  `data-setting`, or the row's channel number), so ▶ from the sidebar returns where you were.
- **Moving between sections:** ▲▼ in the sidebar only moves the highlight. OK, or ▶, opens the
  section. Opening a section on every ▲▼ would re-render long panels while you're just passing through.
- **Paging:** CH ▲▼ (PageUp/PageDown on a USB IR receiver) scroll the content pane by a screen and move focus to
  the first control in view.
- **Back ladder**, first match wins:
  1. close an open popup, menu or dialog (kit menus and dialogs already cancel on Back);
  2. leave a text field without changing it;
  3. in a list + detail detail pane, go back to the selected row (`listDetailBehavior.handleEscape`);
  4. in content, header or status, go to the sidebar on the current section;
  5. in the sidebar, leave setup for live TV (the same as Start Watching).
- **Long-press OK / MENU** on a row opens its ⋯ menu, replacing right-click.

## 4. Every control works with ◀▶ and OK

Extend `stepControl` and the OK action per control type:

| Control | ◀▶ | OK |
|---|---|---|
| `<select>` | previous / next option (exists) | ≤ 6 options: next option. More: a TV list picker (a `registerTvModal` list, current value focused) |
| range slider | step (exists); held = accelerate | nothing |
| number input | step by `step` within `min`/`max`; held = accelerate | number pad (on-screen keyboard, digits layer) |
| checkbox / `.ui-toggle` | nothing | toggle (click) |
| `.ui-segment` | previous / next segment | nothing |
| `.ui-stepper` | its − / + | number pad |
| text / search / password | nothing | on-screen keyboard (exists), plus **Type on phone** when a companion is paired (doc 01 §7) |
| `<input type=color>` | nothing | a swatch grid (the theme palette plus recent colours) |
| `datetime-local` | nothing | a date + time stepper dialog (day ◀▶, hour ◀▶, minute ◀▶) |
| swatch rows, chips, tab bars | move (spatial) | select |
| ⋯ row buttons | move | open menu (kit `ui/menu.js`, already D-pad aware in dialogs) |

- **Tooltips:** a control whose only explanation is a hover `title` shows that text in the hint line
  while focused, so nothing needs hover.
- **Reorder without drag:** lists that reorder by drag (channels, flow steps, title rows, presets) get
  **Move…** in the row's ⋯ menu. It uses doc 01 §6.4's pick-up mode: the row lifts, ▲▼ move it, OK
  drops it, Back puts it back. Each drop is one command, so Undo works.

## 5. The RerunTV file and folder picker

An in-app browser that looks like the rest of the box. It is one picker for both modes:
- a full-screen, remote-first layout in TV mode;
- a windowed, mouse-and-keyboard layout at a desk (§5.5).

The **File & folder picker** setting (§5.6) decides when it replaces the Windows dialog, and can turn it
off entirely.

### 5.1 Where it plugs in

Every OS dialog the app opens today:
- The 24 setup call sites, and plugins, go through
  `window.api.select{Folder,Image,Audio,Video,Executable,Css}` → `main/ui/dialogs.js`.
- Five more call `dialog.show*` directly:
  - config export and import (`main/config/config.js`);
  - the support-bundle save (`main/diagnostics/diagnostics.js`);
  - the splicer's open and save (`main/main.js`, passed to `createSplicerService`);
  - plugin install from a zip (`main/plugins/plugins.js`).

All of them move behind one module, `main/ui/pickers.js`, with `open({ kind, multiple, extensions,
title })` and `save({ title, defaultName, extensions })`. `dialogs.js` and the five callers call it, and a
unit test fails if `dialog.showOpenDialog` or `dialog.showSaveDialog` appears anywhere else (the same
way `tests/config-writes.test.js` guards config writes). The choice between pickers happens there, so
**no renderer caller changes**:

- The renderer keeps main told whether the last input was a remote (`ui:setPickerContext`,
  `{ remote: boolean }`):
  - `true` in TV mode;
  - `true` while `remote-nav` is on;
  - `false` after a mouse or keyboard input in desktop mode.
- On each `dialog:select*` call, main picks the RerunTV picker or the Windows dialog from
  `config.controls.filePicker` (§5.6) and that context. For the RerunTV picker it sends `picker:open`
  with `{ requestId, kind, multiple, extensions, title }` to the main window and awaits
  `picker:result`. It returns exactly what the native dialog would: a path, an array, `null` or `[]`.
- A picker that isn't answered within a short time (the renderer is reloading, or no window is shown)
  falls back to the Windows dialog, so a pick can never hang.
- The RerunTV picker has **USE WINDOWS DIALOG…** for anything it can't reach (a network place Windows
  has mapped differently, say), and returns whatever that dialog returns.

### 5.2 Listing the disk

A new `main/ui/browse.js`, with `fs:browse` IPC (main window only, never a LAN route):

- `places()` returns:
  - drives: `A:`–`Z:` that exist, with volume labels; `/` and `/media`, `/mnt` mounts on Linux;
  - Home, Videos, Music, Pictures, Downloads, Desktop;
  - every folder already used by a channel or library root (`library/store`), labelled with the
    channel or root name;
  - recent picks (the last 8, in rerun.db).
- `list(dir, { kind })` returns the folders and the matching files, with name, size, modified time and
  kind. It uses `media.js`'s `VIDEO/AUDIO/IMAGE_EXTENSIONS`, so the picker and the scanner agree on what
  a video is. Hidden and system entries are skipped. Results are paged, 200 at a time, for huge folders.
- Paths are resolved and checked with `util/path-safety.js`. Errors (no access, a drive that went away)
  come back as a row, not an exception.

### 5.3 What it looks like

- **Left: places.** **Middle: the folder** as a list of big rows (icon, name, then
  "12 videos · 3 folders" or the size and length). **Top: a breadcrumb.** **Bottom: hint line and the
  primary button.**
- Folder mode: OK on a folder opens it. **USE THIS FOLDER** (always visible, the primary action)
  returns the folder being shown, with a count of matching files, so you can see you picked the right
  one ("Adds 1,329 videos from 7 folders" style).
- File mode: OK on a file picks it, or toggles it when `multiple`. Multi-select shows a tick per row,
  a running count, **SELECT ALL** and **DONE (n)**.
- Previews:
  - images show a thumbnail in a side panel;
  - videos show their length, from the duration cache, or probed on focus and cached;
  - audio shows tags (from the music channel's tag parser).
  - Thumbnails of video frames are later work (§8).
- Keys:
  - ▲▼ rows, ◀ up a folder (or into places at the root), ▶ into a folder;
  - CH ▲▼ page;
  - Back up a folder, then cancel at the place root;
  - colour keys where present: red = parent, green = select all, yellow = filter by name (on-screen
    keyboard), blue = sort (name / date / size).
- **Type a path:** a row at the top opens the on-screen keyboard (or Type on phone) for a typed path,
  e.g. `\\nas\media`. A share opened this way is kept under a **Network** place, so a NAS never has to
  be mapped as a drive in Windows first.
- **Save mode** (config export, support bundle, splicer output):
  - the same browser, with a file-name row (the on-screen keyboard at the couch) and **SAVE HERE**;
  - a name that already exists asks before replacing it, with Keep both as the default.
- **Folder actions:** **NEW FOLDER** (named with the keyboard) in folder and save modes, so an output
  folder never needs Explorer. Nothing else: no deleting, moving or renaming files. That is file
  management, and it sits on the excluded side of the one-stop rule.
- Sized to doc 01's TV density (≥ 24 px body at 1080p, ≥ 64 px targets, 5 % safe margins) in TV mode,
  and to the setup density in desktop mode (§5.5).
- Built from the kit (doc 04) in both layouts. Cable-guide CSS goes in `cable-guide.css` under
  `html[data-ui="cable-guide"]` and must be compared with real i-Guide screens before it's called done.
- Registered with `registerTvModal`, so the phone, IR receiver, controller and Android client all drive it the
  same way, and with `registerOverlaySurface` if it opens over live TV.

### 5.4 From the phone

The companion SCREEN tab sees the picker like any other surface (`snapshotScreen` lists its rows), so
the phone can tap through it too. No new route is needed. A phone-side folder browser is left out: the
TV picker is the one picker.

### 5.5 At a desk (desktop mode)

The same component and the same `fs:browse` data, laid out as a dialog over setup (a kit modal, about
70 % of the window) instead of full screen. What it adds over the Windows dialog is RerunTV's own
places, the "adds N videos" count, length and tag previews, and the same look as the app.

- **Mouse:**
  - click a row to select it, double-click a folder to open it;
  - double-click a file to pick it (or toggle it in multi-select);
  - Ctrl-click and Shift-click in multi-select;
  - click any breadcrumb segment to jump there;
  - drop a folder or files from Explorer onto the picker to use them.
- **Keyboard:**
  - arrows move, Enter opens or picks, Backspace goes up a folder, Esc cancels;
  - typing starts a filter (no on-screen keyboard at a desk);
  - Ctrl+A selects all, Ctrl+L focuses an editable path bar.
- **Remote:** if a remote is used while the desktop picker is open, it behaves as in §5.3, and the
  layout is the same apart from size.
- Respects the app's light and dark theme packs and the cable-guide layout the same way setup does.

### 5.6 Settings

All in the settings registry (doc 14), so each one gets a setup row, search, a default, and a TV menu
item under SETUP › CONTROLS. Box-wide, in `config.controls`. The home is System › This device, next to
Usage mode and Interface size. Sub-settings use `data-depends-on` and are hidden while the picker is
set to Windows dialog.

| id | path | label | choices / range | default | TV menu |
|---|---|---|---|---|---|
| `file-picker` | `controls.filePicker` | File & folder picker | `auto` "RerunTV picker when using a remote" · `rerun` "Always RerunTV picker" · `windows` "Always Windows dialog" | `auto` | FILE PICKER |
| `file-picker-start` | `controls.filePickerStart` | Picker opens at | `last` last folder used for that kind · `channel` the channel's own folder · `places` the places list | `last` | PICKER OPENS AT |
| `file-picker-previews` | `controls.filePickerPreviews` | Show previews | on/off (thumbnails, lengths, tags) | on | PICKER PREVIEWS |
| `file-picker-hidden` | `controls.filePickerHidden` | Show hidden and system files | on/off | off | SHOW HIDDEN FILES |
| `file-picker-sort` | `controls.filePickerSort` | Sort files by | `name` · `date` · `size` (blue key and a header click change it, and remember it) | `name` | SORT FILES BY |
| `file-picker-places` | `controls.filePickerPlaces` | Places to show | multi: drives · home folders · channel folders · library roots · recent | all | — (setup only) |

- `auto` is what a couch user wants without thinking: a remote gets the RerunTV picker, a mouse gets the
  dialog it's used to. `rerun` is for people who prefer the RerunTV picker at a desk too. `windows`
  turns the feature off and restores today's behaviour exactly.
- Recent picks are stored in rerun.db. A **Clear recent folders** action sits beside the row.
- Each new `controls.*` path is checked by `tests/settings-registry.test.js`: the row exists, its label
  and help match the registry, and `settings.set` accepts the path.

## 6. Remote modes for the mouse-built editors

Under the one-stop rule none of these gets to say "use a mouse". Each keeps its mouse UI unchanged and
gains a remote mode that takes over while `remote-nav` is on. The rule they share:
- **Pick, then act.** ▲▼ (or spatial moves) choose the thing, OK picks it up.
- **While it's picked up:**
  - the D-pad moves or nudges it, CH ▲▼ resizes or changes the step;
  - OK puts it down, Back puts it back where it was;
  - each put-down is one command, so Undo works.
- **⋯ (long OK) on the picked thing** lists everything a right-click or drag could do there.

Per editor:
- **ON AIR timeline** (`setup/onair.js`, edits via `timeline/edits.js`):
  - Focus walks blocks in time order (▲▼ across days in the week view).
  - Picked up, ◀▶ move a block by the snap step and CH ▲▼ change the step (5 min, 30 min, 1 h). ⋯ holds
    Lengthen / Shorten, Split here, Duplicate, Delete, Insert block before or after, and Edit (the block
    form, a normal remote-navigable form under §4).
  - Every move is previewed with `proposeEdit` + `diffSchedules` the way a drag is today. The diff line
    shows in the hint bar before OK commits it.
- **CALENDAR:** the month grid is buttons, so zones (§3) cover it. Picking a day opens its block picker
  as a list. Folder choices use the RerunTV picker.
- **Flow builder** (`setup/flowbuilder.js`): steps are a list. Move… reorders them, ⋯ adds a step before
  or after (a list of step types) or removes one, and OK edits the step's form.
- **Overlay layout editor** (the O key / LIVE EDITOR, `setup/overlay-layout-editor.js`):
  - ▲▼ cycles the on-screen elements with a visible outline. OK picks one up.
  - Picked up, the D-pad nudges position, CH ▲▼ changes size, and holding a direction accelerates.
  - ⋯ holds Align (corners and centre, snapped to the 5 % safe area), Reset, and the element's settings
    form.
- **Custom overlay editor** (`setup/overlay-editor.js`): the same element list and pick-up model; text
  through the on-screen keyboard; images and CSS through the RerunTV picker.
- **Video Splicer cut editor** (`setup/splicer.js`, `library/splice-plan.js`):
  - Playhead: ◀▶ scrub 1 s, hold to accelerate, CH ▲▼ jump 10 s.
  - Cuts: ▲▼ jump between cuts, OK adds a cut at the playhead. On a focused cut, ⋯ holds Delete,
    Nudge ±1 frame, Mark as commercial / bumper / episode, Name and number (keyboard), and Skip repeat.
  - Output: output folders through the RerunTV picker (save mode).
- **Lists reordered by drag** (channels, titles, theme browser, presets): Move… from §4.
- **Theme browser:** a grid. Focusing a theme previews it, OK applies it (as TV SETUP's theme item does
  today).

The phone handoff (doc 01 §7) stays as an extra on each of these. The QR is available, but nothing
depends on it.

## 7. Nothing leaves the app

Every place the app hands the person to another program today, and its in-app replacement:

| Today | Where | In-app replacement |
|---|---|---|
| Windows open/save dialogs | §5.1's 29 call paths | The RerunTV picker (§5) |
| **Open plugins folder** (Explorer) to add a plugin by hand | `plugins:openFolder`, `main/main.js` | PLUG-INS › **Install plug-in…**: the RerunTV picker in folder or zip mode, then the existing approval prompt. The Explorer button stays as a desktop extra. |
| Splicer **show in folder** (Explorer) | `showItemInFolder`, splicer service | **Show clips**: opens LIBRARY filtered to that run's output, where clips can go straight onto a channel or the ad pool |
| **Printable manual** (opens the browser) | `manual:openPrintable` | HELP is already in-app and is the primary path. Print stays a desktop extra. |
| Mapping a NAS as a drive in Windows | none (an OS chore today) | Typed `\\server\share` paths and the Network place (§5.3) |
| A remote only works while RerunTV's window has focus | IR receiver keystrokes | A **Remote works in the background** setting: RerunTV registers the remote's keys globally (Electron `globalShortcut`) while it runs. A **Bring RerunTV to front** button action (`remote.buttons`) is the backstop. |
| Typing anywhere | on-screen keyboard exists; Type on phone is planned | Both, everywhere a text box is (§4) |

Out of scope by the rule, or not RerunTV's to replace:
- copying or downloading media onto a drive;
- deleting, moving or renaming media files;
- the IR receiver's own one-time learning of the remote's buttons (the receiver's own program does that). RerunTV's
  Remote test and Customize buttons take over from there, and HELP gets a "Setting up a USB IR receiver" page
  listing the keys to assign.

The server status page and the control panel open in a browser **on another device** by design (doc 06),
so they aren't exits.

## 8. Build order

Each step ships on its own and is useful alone.

1. **Navigator for every remote** (§2): `tv/setup-nav.js`, routing for phone / Android / IR-receiver-in-TV-mode,
   entry focus, `remote-nav` ring and hint line.
2. **Zones, focus memory, Back ladder, paging, long-press ⋯** (§3).
3. **Controls** (§4): number, toggle, segment, stepper, list picker for long selects, colour, date-time,
   tooltips into the hint line, Move… reordering.
4. **RerunTV picker** (§5):
   - `browse.js` + IPC;
   - `pickers.js` with all 29 call paths moved behind it, plus the guard test;
   - the settings (§5.6);
   - the browser UI for folders, single files, multiple files and saving, in the TV layout and the
     desktop layout;
   - previews from caches, recent picks, the Network place, New folder.
5. **Remote work outside the window and the plugin installer** (§7): Remote works in the background,
   Bring to front, Install plug-in…, Show clips, the IR receiver help page.
6. **Remote modes, one editor at a time** (§6), roughly in order of use: ON AIR, CALENDAR, flow builder,
   overlay layout editor, splicer cut editor, custom overlay editor, theme browser.
7. **Later:** video-frame thumbnails in the picker, an ffmpeg frame cached in rerun.db the same way as
   air-check stills.

## 9. Checks

- **Unit (`tests/*.test.js`):**
  - zone and edge choice, Back ladder order, `stepControl` per control type;
  - `browse.list` filtering and paging (temp dirs);
  - the picker choice in `dialogs.js` for each `filePicker` value × remote/mouse context, with a
    stubbed window, plus the timeout fallback;
  - the registry rows for §5.6;
  - desktop keyboard unchanged on setup.
- **One-stop walk, live:** using only phone buttons from live TV:
  - create a channel from a folder;
  - give it a block on ON AIR and move that block an hour;
  - reorder two flow steps;
  - nudge the logo bug;
  - add three cuts in the splicer and send the clips to the channel;
  - install a plug-in from a zip;
  - export a backup.

  No OS window may open at any point (checked by listing top-level windows over CDP and with
  `Get-Process`).
- **Desktop picker, live:** pick a folder and multiple files with the mouse with the setting on
  `rerun`; with `windows`, the native dialog opens.
- **Live (`tests/ui/` driver, through `run-ui-tests.ps1` with the installed userData, on the TV
  screen):**
  - from live TV, using only phone buttons:
    - reach every sidebar section and the first and last control of each;
    - change one setting of each control type, and undo it;
    - add a folder to a channel through the couch picker;
    - add two files with multi-select;
  - the focus ring is on screen after every press;
  - Back from deep inside returns to live TV in at most 4 presses;
  - the same walk with IR receiver keys in TV mode;
  - a desktop-mode keyboard pass shows nothing changed.
- **Screens** compared side by side with the cable-guide references (CLAUDE.md), and the picker shot on
  the TV at 300 % and at a 1080p 100 % window.

## 10. Open questions

1. **Picker trigger.** Settled by the File & folder picker setting (§5.6): `auto` by default, with
   "always" and "never" one choice away.
2. **Which folders it can see.** Proposed: the whole local disk and mapped drives, like the native
   dialog. A remote LAN client never gets `fs:browse`.
3. **Doc 01's non-goal.** This doc reverses it for the Electron app only. The Android client keeps the
   curated TV SETUP plus handoff, since it has no local disk worth browsing.

## 11. Interactions with other docs

- **01** usage modes: replaces §2's deep-editing non-goal for Electron; reuses §6.4 pick-up mode and §7
  handoff.
- **03** setup shell: zones map onto its sidebar / content / status bar; desktop keyboard (§7)
  unchanged.
- **04** components: focus ring and density tokens; the picker is built from kit parts.
- **05** commands: every change from a remote is the same command the mouse would make.
- **06** companion: SCREEN tab sees the picker and the setup zones; Type on phone.
- **13** cable-guide layout: the picker and the editors' remote-mode outlines and hint lines get cable-guide styles, compared with the references.
