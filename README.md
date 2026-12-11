# RerunTV

[![CI](https://github.com/Zhubbs19/RerunTV/actions/workflows/ci.yml/badge.svg)](https://github.com/Zhubbs19/RerunTV/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Zhubbs19/RerunTV/badge)](https://scorecard.dev/viewer/?uri=github.com/Zhubbs19/RerunTV)

**[Website](https://zhubbs19.github.io/RerunTV/)** · [User guide (wiki)](https://github.com/Zhubbs19/RerunTV/wiki) · [Code reference](https://zhubbs19.github.io/RerunTV/api/) · [Plug-in guide](PLUGIN_DEVELOPMENT.md)

> **Vibe-coded.** RerunTV was written almost entirely by an AI coding agent ([Claude Code](https://claude.com/claude-code)) under the project owner's direction, and it has not had an independent code review or security audit. See [How this project is built](#how-this-project-is-built).

> **Beta software with unsigned Windows installers.** Windows will warn you the first time you run one; see [Download and install](#download-and-install) for why and how to check the download.

A desktop simulator of an old broadcast cable box. Point channels at folders in your own
media library, then surf channels like it's live TV — complete with CRT scanlines, screen
flicker, a channel-change static burst, and an early-2000s digital program guide.

**The signature feature:** channels are never "restarted." Each channel gets an anchor time
the moment you assign it, and whenever you tune in, the app calculates what *would* be
playing right now if that folder had been looping continuously since then — just like
flipping to a real channel mid-show. Nothing runs in the background; it's arithmetic
against the wall clock, so closing the app for a week costs nothing and the schedule is
still "correct" when you come back.

> **Photosensitivity notice.** RerunTV imitates old television, and some of those effects flicker or
> flash: CRT scanline flicker, the static burst when you change channel, power-on/off animations,
> and the optional signal-glitch, breaking-news and emergency-alert overlays. It also plays whatever
> video you give it, which the app cannot control. If you are sensitive to flashing lights or
> patterns, turn the effects down or off before watching: **Setup → Picture & Sound** has the
> **CRT effect** switch (also the `C` key), the CRT **flicker** slider, and the **Channel static**
> switch, and the glitch and alert overlays can be disabled from the **Plug-ins** page. The built-in
> demo library below is deliberately gentle (slow, soft-colored pictures, quiet tones, and a config
> with static and flicker already off). This notice is general guidance, not medical advice.

## Download and install

Windows installers and an experimental Linux AppImage are on the [downloads page](https://zhubbs19.github.io/RerunTV/#/downloads), along with the changelog.

**Linux.** Mark the AppImage executable (`chmod +x RerunTV-<version>-x86_64.AppImage`) and run it. It does not
update itself, your channels are kept in `~/.config/RerunTV`, and features that need FFmpeg use the one from
your package manager. Starting at sign-in is Windows-only for now. Where the system blocks Chromium's sandbox,
as Ubuntu does by default since 24.04, the AppImage starts without it.

**The installers are not code-signed yet.** Windows SmartScreen will probably show "Windows protected
your PC" the first time you run one, and your browser may ask you to confirm the download. That is
expected for a new, unsigned open-source app and does not by itself mean anything is wrong. To go ahead,
click **More info**, then **Run anyway**.

Because the installer is unsigned, check that it really came from this project:

- Download it only from this repository's [Releases page](../../releases).
- Compare its SHA-256 with `SHA256SUMS.txt`, which is attached to each release:
  `Get-FileHash .\RerunTV-Setup-<version>.exe -Algorithm SHA256`
- Or verify the build provenance with the [GitHub CLI](https://cli.github.com/):
  `gh attestation verify .\RerunTV-Setup-<version>.exe --repo Zhubbs19/RerunTV`

If you would rather not run an unsigned installer, [build it from source](#setup). Signing the installers
is planned, and this section will be updated when it happens. Report anything suspicious through
[SECURITY.md](SECURITY.md).

## Screenshots

Everything below is the bundled synthetic demo library (slow, soft generated video, see
[Try it without your own media](#try-it-without-your-own-media)). No real shows are shown.

| Live TV with the channel banner | The program guide (Classic skin) |
| --- | --- |
| ![Live channel](docs/screenshots/live.jpg) | ![Program guide, Classic skin](docs/screenshots/guide.jpg) |

| The time machine, rewinding | The program guide (HD skin, the default) |
| --- | --- |
| ![Time machine](docs/screenshots/time-machine.jpg) | ![Program guide, HD skin](docs/screenshots/guide-hd.jpg) |

Channel setup:

![Channel setup](docs/screenshots/setup.png)

## Try it without your own media

RerunTV ships no video, so there is a generated demo lineup (five channels of synthetic test video and
tones, nothing copyrighted).

**Easiest:** download `RerunTV-demo-library.zip` from the [latest release](../../releases), unzip it
somewhere permanent, and add each folder as a channel (the zip has a README.txt with the steps).

**Or generate it yourself** from a source checkout. You need [ffmpeg](https://ffmpeg.org/download.html) on your PATH.

```bash
npm install
node scripts/make-demo-library.js demo-library
```

Then in the app open Channel Setup, add a channel per folder under `demo-library/`, and press
Start Watching. Pass `--seconds 60` for shorter clips that generate faster, and
`--config <userDataFolder>` to also write a ready-made channel lineup. That lineup also turns off
the channel-change static and CRT flicker.

## About RerunTV

- **You bring the media.** RerunTV ships no video, music, logos or schedules. Channels
  are folders from your own library, and the app is not affiliated with or endorsed by
  any broadcaster, network or studio. Any resemblance to a real channel's on-screen
  look is a period-style homage built from original code and free fonts.
- **No bundled/auto-downloaded binaries.** The `FFmpeg Transcode`
  plugin resolves a system-installed `ffmpeg` from PATH (or a custom path you
  set under DISPLAY & SYSTEM → FFMPEG). Install ffmpeg yourself
  ([ffmpeg.org](https://ffmpeg.org/download.html)) for codec-compatibility transcoding

## Requirements

- [Node.js](https://nodejs.org) v22.12 or newer (required to install Electron 45)
- Optional: [ffmpeg](https://ffmpeg.org/download.html) on your system PATH, for codec
  transcode

## Setup

```bash
npm install
npm start
```

On first launch you'll land on the **Channel Setup** screen.

1. Click **+ ADD CHANNEL** for each channel you want.
2. Give it a number and a name (e.g. `07` / "CARTOON CHANNEL"). Channels 1 and 2 are
   reserved for the built-in virtual channels.
3. Click **CHOOSE FOLDER** and pick a folder from your media library. The app scans it
   recursively and reads each file's duration — this takes a moment on large folders.
   Click **+ ADD FOLDER** to merge in more folders on the same channel — everything
   plays from one combined loop. Open **FOLDERS (N)** to see what's assigned and
   remove one. Click **+ ADD PHOTOS** to add a folder of photos as a slideshow.
4. Repeat as desired, then click **START WATCHING**.

Setup is saved to Electron's app-data folder. Press **S** any time to go back.

### Headless / server mode

```bash
npm run server
```

Runs without the full TV window and opens a small local browser control page with the
pairing code, viewer addresses, connection instructions, and a Stop button. Starting in
server mode explicitly enables the paired LAN viewer for that run even when **WATCH ON
OTHER DEVICES** was previously switched off. Use `npm run headless` instead when you want
the same server without automatically opening the local control page. Pairing, session
expiry, rate limits, and opaque media references remain enabled in both modes.

On an installed Windows build, **SYSTEM > NETWORK & DEVICES > START SERVER WHEN I SIGN IN**
registers server mode with Windows Startup Apps. At sign-in, the normal updater box runs
according to the selected update policy, then the local server control site opens in the
default browser. Opening RerunTV from the Start menu while that server is running switches
cleanly back to the full desktop interface.

The `android-tv-client/` project provides the matching large-screen client. It
auto-discovers RerunTV on the LAN, renders against a stable TV-sized viewport on 1080p and
4K panels, supports D-pad controls, and includes a phone remote served directly by the TV.

### AI assistants (MCP)

RerunTV includes a [Model Context Protocol](https://modelcontextprotocol.io) server, so Claude
Code and other MCP clients on the same computer can read the box and, if you allow it, edit it.
Switch on **SYSTEM › NETWORK › AI ASSISTANTS › LET AI ASSISTANTS READ THIS BOX**, restart, then:

```bash
claude mcp add reruntv -- "C:\path\to\RerunTV\RerunTV.exe" --mcp        # the installed app
claude mcp add reruntv -- node /path/to/RerunTV/scripts/mcp-server.js     # a source checkout
```

Ask the assistant to pair with the read code shown on that page (or the write code, shown while
**LET THEM CHANGE IT TOO** is on). Read tools: `box_status`, `list_channels`, `get_channel`,
`whats_on`, `explain_airing`, `find_airings`, `get_schedule`, `get_guide`, `get_grid`,
`preview_grid_slot`, `search_library`, `list_series`, `list_saved_queries`, `list_formats`,
`list_dayparts`, `list_ads`, `list_settings`, `get_setting`, `get_program_log`. Write tools: `tune`,
`book_grid_slot`, `move_grid_slot`, `update_grid_slot`, `remove_grid_slot`, `book_exception`,
`remove_exception`, `set_block_schedule`, `set_ad_traffic`, `update_library_items`, `set_setting`,
`set_channel_setting`. The server listens on 127.0.0.1 only,
pairs like a LAN device, and its writes go through the same config host and remote deny-list
as the LAN control panel, so plug-ins, network, updates and the PIN lock stay on the host.
Design: [docs/design/21-mcp-server.md](docs/design/21-mcp-server.md).

## Controls

| Key | Action |
|---|---|
| `↑` `↓` / PgUp PgDn | Change channel |
| `0`–`9` | Type a channel number directly (auto-tunes after a short wait you can set, or on the third digit with Tune after the wait off) |
| `.` | Sub-channel separator while typing a number (`7` `.` `1` → CH 7.1), when enabled |
| `Enter` | Confirm number entry, or show the guide banner |
| `G` | Open/close the full time-grid guide |
| `/` | Filter channels (inside the guide) |
| `I` | Show program details for the current channel |
| `S` | Back to Channel Setup |
| `M` | Mute / unmute |
| `SHIFT` + `M` | Cycle SAP audio mode (stereo / mono / SAP) |
| `+` `−` | Volume up / down |
| `C` | Toggle CRT effects |
| `V` | Cycle picture mode (standard / vivid / cinema) |
| `A` | Cycle aspect mode (contain / stretch / fill) |
| `Z` | Cycle the sleep timer (off / 30 / 60 / 90 / 120 min) |
| `F` | Fullscreen |
| `P` | Power off (any key wakes it) |
| `N` | Channel SCAN — hold on each channel a few seconds, any key stops |
| `X` | Mark an air check — save this moment to come back to |
| `T` | Time machine — VCR shuttle mode |
| `D` | Time machine calendar — pick any date and time and jump there |
| `L` | Return to live |
| `J` | Start the current show over from the beginning |
| `O` | Open the logo / layout editor for the tuned channel |
| `[` `]` | Jump to the previous/next commercial break (time machine only) |
| `Q` | Skip the commercial break that is playing (the show resumes where it left off) |
| `B` | Trigger a breaking-news overlay on demand |
| `K` | Toggle closed captions |
| `SHIFT` + `↑`/`↓` | Jump between favorite channels |
| `BKSP` | Return to the last channel |
| `SHIFT` + `BKSP` | Recent channels card |
| `H` | Hide/show the hint bar |
| `?` | Open the TV menu |
| `CTRL` + `1`–`4` | Save the current channel to a quick-jump slot |
| `ALT` + `1`–`4` | Recall a quick-jump slot |

The single-letter keys above (G, S, M, C, V, A, Z, F, P, O, T, D, J, L, N, I, X, H) can be remapped under
**SETTINGS › System › Keys**.

A game controller works as a remote: A is OK, B is Back, X is Info, Y is the guide, LB/RB change
channel, the triggers open the time machine and shuttle, B closes it where you are and View goes back to live, Menu
opens the TV menu, the D-pad and left stick move, the
right stick is the volume, and the stick clicks mute and recall the last channel. Every button can be given another
remote button, any keyboard shortcut, or Mini guide / Full page guide (a button for each view, whatever GUIDE opens as
says) under **SETTINGS › System › Remote & Keys › Game controller**. The controller is
ignored while another window is in front unless you turn that off there. On the setup screen the D-pad moves between
controls and A presses them; A on a text box opens an on-screen keyboard. While you use a controller with A, B, X and Y
buttons, the on-screen hints show its buttons instead of keys.

### Time machine

Enable it in **Box Settings** first. Press `T`, then `←`/`→` to rewind/fast-forward — tap
the same direction again to step up through ×60, ×300, ×1800, ×7200 (broadcast seconds per
real second). The picture scrubs like a tape under head-switching noise, and the readout
names the program you'd be landing on. `Enter` plays from there, `L` returns to live.

To jump to a date, press `D` for the calendar: arrows move by day or week, PageUp/PageDown by month
(with Shift, by year), `Home` goes to today, `1`–`7` or `[` `]` set the time of day, `Enter` goes. Days with a
date-range block on that channel (a December countdown, a Thanksgiving weekend) carry a dot, and the footer shows
what would be airing at the chosen moment. It is also in the TV menu under TIME MACHINE, and a channel's PREVIEW in setup
has a CALENDAR… button.

Easier for picking something specific: open the guide (`G`), select any program, press
`Enter` — it shifts time so that show starts from its beginning. With the time machine on,
the guide also scrolls backward into the past.

## Features

**Core, always available:**

- **Multi-folder channels** — merge several folders into one channel's loop; add/remove
  them independently without rescanning the rest
- **Photo slideshows** — **+ ADD PHOTOS** adds a folder of photos (JPG, PNG, GIF, WebP, BMP)
  to a channel as one slideshow program: one entry in the guide, a few seconds per photo
  (set per slideshow), and breaks, tune-in and the time machine land on the right photo like
  any other show. Dropping a folder that has only photos onto the lineup makes a photo
  channel. **RESCAN PHOTOS** picks up photos added to the folder later. Each slideshow can
  have background music (**MUSIC FOLDER…** or **ONE SONG…**), looped for as long as it airs and,
  like the photos, picked up mid-song where it would really be when you tune in. **SHUFFLE**
  plays the songs in a new order on every pass, and the music has its own volume under the
  box's
- **Sub-channels (opt-in)** — switch on ALLOW SUB-CHANNELS at the bottom of the LINEUP tab
  and a channel can sit at `7.1` / `7.2` the way a digital broadcast sub-channel does; type
  `7`, `.`, `1` on the keypad to tune one. Off by default, so ordinary channel numbers keep
  stepping by whole numbers
- **Time-grid guide** with half-hour columns, a live "now" line, channel icons, filtering
- **Seven-day program search and local reminders** directly from guide results, with a
  pending-reminder list you can edit, optional auto-tune when one comes due, and a desktop
  notification for the case the app is running behind another window
- **Schedule-drift correction** — a periodic check that the picture is still at the point
  the schedule says it should be, easing it back after a machine sleep or a long stall
- **Display wake lock** — keeps the monitor from sleeping while the set is powered on,
  including on still-picture states like a plugin channel, a NO SIGNAL card, or the guide
- **Air checks** — mark the moment you're watching with `X`, then jump straight back to it
  from the TV menu; nothing is recorded, a mark is just a channel and a point in time
- **Channel SCAN** — the old cable-box SCAN button: hold on each channel for a few seconds
  until something's worth stopping for, and any key stops it
- **Viewing history** — a log of what actually aired, kept in its own file rather than in
  your channel config, with estimated watch time and most-watched channel/program
- **Media keys** — the OS now-playing overlay shows the channel and program, and a
  keyboard's next/previous track keys change channel
- **Poster frames without a metadata match** — the program details card falls back to a
  frame pulled out of the file itself when there's no matched poster art
- **Channel icons** — assign an image per channel, or use the auto-colored number badge
- **Dayparting** — give a channel time blocks that swap in a different folder by hour
  (cartoons 6am–8pm, something else overnight); guide and playback both follow
- **Commercial breaks** — a box-wide default bumper folder and interval, overridable per channel
  (its own bumper folder, its own interval, or timed before/after each show instead of on a
  timer) and per schedule block (different ads for specific hours, or a block used purely to
  carve out an ad-free/ad-different stretch of the day without changing content)
- **Breaks at the fades** (opt-in) — mid-show breaks move to the nearest fade to black, so a
  break lands where the show was cut for commercials instead of mid-scene. Each file is read
  once (FIND FADES, or TITLES › AUTO-FILL › Find act breaks) to find its fades and where its
  end credits start, and a title's DETAILS can set where its credits start by hand (a time
  like 21:35, or a time before the end)
- **Generated station IDs, bumpers and promos** — a channel with no station ID of its own gets
  one made from its name, number, call letters and logo, in a style you pick; generated
  "we'll be right back" bumpers and network promos can join its breaks
- **Every channel and block its own way** — almost every break setting (station IDs and
  trivia, commercials per break or a target length, ad minutes per hour, first break, ad
  variety, fades, fit and end credits) can be set per channel or per schedule block; each
  Breaks page lists the channels and blocks that differ
- **Play order and stripping** — shuffled, shows in rotation or season by season, the lineup
  starting over each day; a weekday block can air one episode per day, carry another
  channel, or start on a moving holiday; off-air hours can show a test pattern or carry
  another channel overnight
- **Sped-up end credits** — a squeeze-back that plays the credits fast beside an "up next"
  promo, in four layouts, starting where a film's credits really begin
- **Fit to time slots** (opt-in, per channel or box-wide) — every program ends on the next
  half hour or hour: a long one is trimmed by its credits and a few percent of speed-up, within
  limits you set, and shows a formatted-for-television card; a short one gets breaks
- **Formats** — slot types by era (sitcom, drama hour, movie, news, kids, talk, game show,
  cable rerun) that lay out breaks, cold opens and station IDs the way stations did; breaks
  are filled to the second from your ads, and each ad can say how often it airs
- **Intros and credits by comparing episodes** — a series' shared title sequence, credits,
  trailing logo cards and recaps are found by sound and picture, so a fitted slot can cut
  the recap or shorten the theme; uncertain marks wait in LIBRARY › REVIEW
- **LIBRARY › IMPORT and show memory** — one guided page sorts a folder into series, movies,
  ads and bumpers, finds duplicates and missing episodes, fills the ad pool and suggests
  channels; each show's sound is learned so its next files are recognised whatever they are
  called (or by its title sequence's picture), shows can be taught from one file, two-story files
  can air each story on its own, and watched folders add new episodes. Tapes with their ads
  are split into pieces without re-encoding, their ads and stations remembered for the next
  tape, and aired as recorded or with fresh ads; one marks editor and one JOBS list serve
  the importer, the Video Splicer and REVIEW
- **Interactive Show & Ad Flow Builder** — a timeline canvas for scripting exactly when
  interstitials fire around a piece of content, with its own simulator
- **Air Check resolver console** — inspect source, schedule block, show position, break
  policy, eligible interstitials, and adjacent boundaries for any channel and time
- **Safe playback-order editor** — natural/reverse/folder sorting, seeded shuffle, and drag
  ordering with a live-impact preview before the channel is re-anchored
- **Portable channel packages** — export/import one channel with only its related flows,
  presets, pool entries, and conflict-safe id remapping
- **Per-channel broadcast identity** — optional theme, tune/static treatment, accent, and
  no-signal copy overrides that inherit box defaults unless explicitly changed
- **Opt-in library synchronization** — startup/periodic source polling for additions,
  missing titles, and unambiguous renames; automatic removal remains separately opt-in
- **Program details from your files** — episode titles, descriptions, ratings, series names
  and posters read from `.nfo` files beside your media and from tags inside the files
  (TITLES › AUTO-FILL, or LIBRARY › SYNC & TAGS for every channel); only empty details are filled
- **Media library** (LIBRARY) — a catalogue of every linked file, tag suggestions grouped by
  series, and smart channels built from a saved search, always previewed before anything on
  air changes. Nothing on disk is moved or renamed
- **Channel presets** (LIBRARY › PRESETS) — a whole channel described by intent (kinds of
  programs, when they air, what plays in the breaks) with no file paths, filled from your own
  library in one undo step; built-ins include MUSIC VIDEOS and CHRISTMAS TV, and a preset
  creator makes your own
- **Household profiles and DVR** — per-person favorites, reminders, resume points and history;
  RECORD ONCE / RECORD SERIES from the guide with quota, keep and simulated-tuner limits; a
  shared watch session across screens; a PIN parental lock
- **On Demand and DVR screens** — rent titles from your own library the way a cable box did
  (pretend prices, nothing charged): movies and shows by category, per-channel premium shelves,
  show packages, previews, and My Rentals with Resume and Restart, played on CH 1000 with pause
  and skip. DVR screens list recordings, future recordings and Set a Recording
- **Video Splicer** (LIBRARY › IMPORT › RECORDINGS) — cut a taped or ripped compilation into separate
  episode, commercial and bumper clips by finding black frames, silence, hard picture
  changes or a recurring logo card. A cut editor with a player and timeline lets you
  move, add and drop cuts, name and number episodes, and skip commercials that aired
  twice; clips start on the exact frame without the dead air of the break, and go
  straight onto a channel or into the ad pool. Runs queue in the background; clips can
  also be joined back into one file. Needs FFmpeg (the FFmpeg Transcode plug-in); the
  same tools run from a terminal too (`main/splicer/README.md`)
- **Compared and pinned backups** — preview meaningful differences before restore and keep
  important snapshots out of automatic rotation
- **Up-next banner** ~45s before a program ends
- **Channel logo bug** in the corner, like a network watermark
- **Live overlay layout editor** — drag and anchor the logo and viewer cards over the
  running channel, resize with handles, and optionally snap to 1–10% grid increments;
  a side panel lists every element by group and shows which ones you've placed
- **Theme-scoped guide genre colors** — opt-in palettes for movie, news, sports, kids, and
  any custom taxonomy genre; selected programs keep the theme's own focus treatment
- **Animated hint bar** — optional slide-up/slide-down transitions with independently
  adjustable reveal and hide timing (and automatic reduced-motion handling), and an option
  to run it edge to edge under a 4:3 picture
- **Auto-curation** — tag content by facets (era, mood, rating, etc.), then let day-part
  templates and a scheduler assemble channel lineups from the pool automatically
- **AUTO display mode** — simulates an era-appropriate resolution/aspect ratio per file or
  per theme, with a curvature slider and CRT bias controls
- **Power & auto-standby** with a CRT collapse/warm-up animation
- **Shut down the PC from the box** (opt-in, SYSTEM › POWER) — SHUT DOWN PC in the TV menu
  and on the companion remote, always with a 20-second countdown and CANCEL
- **Volume leveler** — plays shows and commercials at one steady loudness: each file is
  measured end to end and brought to a house level picked from your own shows; SMOOTH also
  evens out loud scenes inside a show
- **Synthesized sound effects** (channel click, volume tick, power thunk) — no audio files
- **Automatic codec repair** — files Chromium can't decode are transcoded to H.264 once via
  ffmpeg; the original moves to `_originals_backup/`, never deleted
- **Undo/redo, a command palette (Ctrl+K), full keyboard nav, and OS drag-and-drop** on
  the setup screen
- **Background auto-update** — checks, a settings panel to choose the policy (silent /
  prompt-first / off), and a guided install flow that preserves your channel library
- **Plugin channels are listed and editable too** — the Channel Setup screen's channel
  list has a PLUGIN CHANNELS section for every plugin-provided channel (Digital Music,
  Party Channel, Guide Channel, Public Access, etc.), where you can rename it, give it a
  different channel number (where the plugin allows it), and set its display overrides,
  right alongside your own channels
- **Plugin developer diagnostics** — registration/capability inventory, bounded main and
  renderer logs, reload status, and redacted JSON support bundles
- **One cable-box layout in three skins** — Classic '05 (blue, rounded, yellow focus, 4:3), HD '15
  (black, square, blue focus, 16:9) and Cloud Guide '16 (dark navy, tabs along the top, posters,
  rounded cells), modelled on digital cable boxes from the mid-2000s to the mid-2010s: the guide keeps
  live TV in its corner, a channel banner and Mini Guide over the picture, Quick and Main menus, Search
  with an on-screen keyboard, Listings by Channel, Messages, and a matching Channel Setup whose
  switches and choices follow the skin. New installs start on HD. A theme plug-in made before the
  skins draws in the HD layout in its own colours.

**Shipped as plugins** (install/remove from the **PLUGINS** tab — drop a folder in, or
install a `.zip` — or write your own, see [`PLUGIN_DEVELOPMENT.md`](PLUGIN_DEVELOPMENT.md)):

- **CH 0 — Video In**: shows a window/app running on this machine (KaraFun, PiKaraoke,
  anything) as a channel, like a real AUX input
- **CH 1 — Preview Guide**: branded header, live clock, and a scrolling now/next listing
  of every channel
- **CH 2 — Public Access**: a community bulletin board cycling text slides you write
- **CH 3 — Local Weather**: a synthetic forecast barker channel, or a real one via NOAA
- **CH 100 — Channel Mosaic**: a paging grid of what's airing on every other channel
  right now. Every tile is a paused frame seeked to that channel's live position, not a
  live feed, so a full page costs a fraction of what a wall of pictures would
- **CH 51 — Classified Intercept**: a fictional radar-and-satellite log channel
- **CH 96 — Shopping Network**, and
  **CH 98 — Pay-Per-View**: interactive fictional cable-channel experiences
- **CH 99 — Teletext Arcade**: a parody teletext-style teletext service, plus a playable
  Snake game
- **Closed captions** — sidecar `.srt`/`.vtt` or embedded subtitle streams, via the
  native `<track>` API, styled per-theme
- **Breaking news overlays** — random or on-demand, four visual styles, TTS readout
- **SMPTE test pattern** in place of a plain "no signal" card
- **Screensaver** — an idle-state overlay after a period of no interaction, themed per
  guide era
- **Ticker** — a bottom-of-screen scrolling text strip
- **Vintage audio texture** — ambient tape hiss/static/carrier hum tied to the active theme
- **Party Channel** — an opt-in, paired LAN guest page (photo/video bulletin, TTS announcements,
  soundboard, trivia, caption contest, vote-for-next, check-in wall, visual effects)
- **Cast to TV** — casts whatever's currently airing to a Chromecast/Google TV device on the
  LAN, kept in sync with the live schedule
- **Companion App** — turns a paired phone on the same WiFi into a remote and mobile setup
  surface; it also provides the API used by the Android companion app, which can read and
  drive whatever is on screen and edit each channel's schedule calendar
- **TMDB metadata matching** for the TITLES tab (needs a free API key) — down to the
  episode, with ratings, posters and cast for program info
- **TVmaze Episodes** — episode titles, synopses, series names and original air dates and
  networks from TVmaze, with no account or key
- **FFmpeg Transcode** — codec-compatibility fix-up (see "About RerunTV" above); resolves
  a system-installed `ffmpeg` from PATH or a custom path you set under DISPLAY & SYSTEM →
  FFMPEG

## Architecture

```
main/
  main.js                    Entry point: window creation, lifecycle, IPC registration
  preload.js                 contextBridge — exposes window.api.* to the renderer
  update-progress-preload.js contextBridge for the separate update-progress.html window
  config/                    config.js channels.json load/save, backups, update-time userData
                             guard · host.js config revisions + command replay · diff.js pure
                             config-summary diffing · window-state.js · window-ref.js
  plugins/                   plugins.js discovery, install/enable, capability approval ·
                             capabilities.js normalization + checked spawn/http/fs primitives ·
                             isolation.js spawns an isolated plugin as its own OS process ·
                             isolation-runtime.js the code running inside that process ·
                             rpc-channel.js RPC used across the isolation boundary
  media/                     media.js folder scanning, codec-compatibility transcode ·
                             dispatch.js routes a channel's `path` to local disk or a plugin's
                             mediaSource capability · bridge.js loopback HTTP server for a
                             mediaSource ref · protocol.js app:// scheme handler (HTTP Range
                             support) · loudness.js · cropdetect.js · ffmpeg-install.js · mime.js
  lan/                       lan.js address/port helpers · security.js pairing-code +
                             session-cookie auth · viewer-server.js LAN viewer HTTP server ·
                             viewer-projection.js config redaction for the viewer ·
                             discovery-server.js auto-discovery · startup-server.js server-mode
                             startup entry · connections.js WATCH ON OTHER DEVICES tracking ·
                             control-browse.js · asset-upload.js · tv-client.js
  updater/                   updater.js background checks, guided/silent install
                             (electron-updater) · state.js pure update-history helpers ·
                             api-cache.js cache for third-party API responses (in rerun.db)
  diagnostics/               diagnostics.js bounded/redacted support-bundle logging ·
                             history.js the viewing log (in rerun.db, kept out of channels.json)
  library/ personal/ splicer/  library store/scan/migrate, household/DVR service, Video Splicer
  ui/                        dialogs.js file/folder pickers · scale.js interface scaling ·
                             screen-placement.js · cec.js
  util/                      http.js shared readJsonBody()/serveStaticFile() · path-safety.js ·
                             db.js userData/rerun.db (built-in node:sqlite): caches, the viewing
                             log and the library index; channels.json stays JSON
plugins/
  <plugin-id>/manifest.json  id, category, capabilities, isolation
  <plugin-id>/main.js        optional — main-process half (IPC handlers, etc.)
  <plugin-id>/renderer.js    optional — renderer half (registers into core via
                             registerChannelType/registerThemePack/registerCoreHook/...)
  <plugin-id>/settings.js    optional — the plugin's own PLUGINS-tab settings UI
  <plugin-id>/style.css      optional
renderer/
  index.html
  css/                       tokens · setup · tv · overlays · guide
  js/
    app.js                   Entry point: init, screen switching, keyboard map
    api-contract.js          Canonical window.api surface, checked against the preload
    browser-api-shim.js      Browser fallback for window.api on the LAN viewer
    core/                    state.js shared state (S) + the viewNow() viewing clock ·
                             schedule.js live-schedule/dayparting math · interstitials.js
                             deterministic break resolver (resolveBreakAt) · commands.js
                             config-edit commands + undo · schedule-query.js · channels.js ·
                             dom.js · keymap.js / key-remap.js · audio.js · config-schema.js ·
                             util.js · perf.js · tagtaxonomy.js · programming-rules.js
    playback/                core.js tuning and primary playback · breaks.js
                             commercial/interstitial state · broadcast-fx.js · order.js ·
                             recovery.js mediaSource fetch/recovery · virtual.js plugin
                             channel rendering · timemachine.js VCR shuttle · power.js ·
                             history.js · bars.js · leveler*.js · recent-channels.js ·
                             dynamic-overlays.js
    guide/                   guide.js banner + time-grid guide · genres.js · model.js ·
                             program-search.js
    timeline/                edits.js · render.js · scrubber.js
    setup/                   Setup screen (index.js entry): channels, schedule/onair,
                             settings, interstitials + flowbuilder, plugins tab, command
                             palette, keyboard nav, drag-drop, backups, overlay editors,
                             onboarding, pin-lock.js (PIN-lock parental control), splicer
    tv/                      TV mode: usage-mode.js, input.js, menu.js, setup.js, details.js
                             (`I` key), touch.js, gamepad.js, client-viewport.js, wizard.js
    remote/                  input.js, profile.js, test.js — remote-button normalization
    display/                 themes.js, eras.js, mode.js, identity.js, contrast.js, audio-output.js
    library/                 sync*.js, relink.js, channel-package.js, curation*.js, airchecks.js
    personal/                dvr.js, dvr-scheduler.js, state.js
    plugin/                  host.js plugin registry + registerX() extension points ·
                             settings-schema.js · diagnostics.js
    update/                  notice.js, progress.js, highlights.js
    ui/                      Shared component kit (button, dialog, field, tabs, toast, ...)
```

Core stays plugin-agnostic — nothing in `main/` or `renderer/js/` (outside `plugin/host.js`
itself) names a specific plugin. Every channel and on-screen feature registers itself
into core through `plugin/host.js`'s extension points (`registerChannelType`,
`registerThemePack`, `registerCoreHook`, `registerSettingsPanel`, `registerInterrupt`,
and a few more), so installing or removing a plugin folder is the entire surface area of
adding or dropping a feature.

The Control Center is one sidebar of sections (Channels, Programming, Library, Picture &
Sound, Guide & Theme, Household, System, Plug-ins, Help). The page scrolls between a compact header with global
search and a pinned status bar holding save state, undo/redo and Start Watching
(Ctrl+Enter). Export and import live under System › Backups.

The renderer is served over a custom `app://` scheme rather than `file://`, because
Chromium refuses to load ES modules from a `file://` origin. That choice cascades: a
non-`file://` page also can't load `file://` media, so video is streamed through the same
handler — which is why `serveFile` in `main/media/protocol.js` implements Range requests.
The schedule math seeks constantly, so partial requests are load-bearing, not optional.

No bundler and no build step; the modules load natively.

Every "what's airing" calculation reads the clock through `viewNow()` rather than
`Date.now()`, which is what makes the time machine possible — shifting one offset moves
playback, the guide, dayparting, and the on-screen clocks together. Channel anchors
deliberately keep using real time, since they record when a folder was scanned.

## Design decisions

The choices that shaped the codebase (the full reasoning is in [`docs/design/`](docs/design/)):

- **One clock.** Everything about "what is on now" reads time through a single `viewNow()`, never
  `Date.now()`. Schedule resolution is a pure function of `(channel, timestamp)`, so the time machine
  (scrub backward or forward, tune in, get the right schedule) needs no playback log: it re-evaluates
  the same functions at another time.
- **Arithmetic, not state.** A channel never "restarts." What is playing is computed from an anchor
  time, so the app does no background work and closing it for a week costs nothing.
- **Every config edit is a command.** Edits are named commands with computed inverses, which gives
  undo/redo without storing snapshots, and the main process applies edits through one config host with
  revisions so two windows or a paired phone can't silently overwrite each other.
- **Plugins are explicit about power.** A plugin declares the IPC channels, binaries, ports and paths
  it needs, the user approves them, and plugins that ask for real capabilities run in a separate OS
  process. LAN pages need a per-boot pairing code and get view-only or control scope; administration
  is never remote.
- **Local first.** Playback and scheduling work offline. Anything that talks to the network (updates,
  weather, metadata lookups) is opt-in or clearly scoped. See [SECURITY.md](SECURITY.md).
- **Specs before big changes.** The larger reworks (usage modes, the programming timeline, the command
  layer, the library, households, eras) each started as a numbered design document.
- **Tested against the real app.** About 450 unit and contract tests run in CI, and a separate suite
  drives the real Electron window over the Chrome DevTools Protocol (`tests/ui/`).

## How this project is built

RerunTV is **vibe-coded**: an AI coding agent, [Claude Code](https://claude.com/claude-code), wrote almost
all of the code, working from the project owner's direction rather than the code being written by hand.

- **Who decides what.** The project owner sets the goals, makes the product and architecture calls (the
  numbered design documents in [docs/design/](docs/design/) are where they are written down), runs the
  app, and approves what ships.
- **How it is checked.** More than 700 automated tests (including property-based tests), CI that builds and
  launches the real installer on every push, CodeQL and OpenSSF Scorecard analysis, and dependency
  scanning. Many commits are authored or co-authored by Claude, and say so.
- **What it has not had.** An independent human code review or a third-party security audit. Expect rough
  edges, treat it as a beta, and read [SECURITY.md](SECURITY.md) before using the optional network features.
- **The agent's instructions are in the repository** ([CLAUDE.md](CLAUDE.md), [AGENTS.md](AGENTS.md)), so
  the way it works is visible too.

## Development

The git history was filtered before this repository was made public, to remove personal data and
third-party material that had been used for private testing. Commits, order and dates are otherwise
unchanged.

Questions and ideas are welcome in [Discussions](https://github.com/Zhubbs19/RerunTV/discussions), and bugs as
[issues](https://github.com/Zhubbs19/RerunTV/issues/new/choose). Pull requests are currently limited to
collaborators (open an issue first); see [CONTRIBUTING.md](CONTRIBUTING.md). The
[code reference](https://zhubbs19.github.io/RerunTV/api/) is generated from the comments in the source
(`npm run docs`, TypeDoc) and published with the website (`npm run site`,
`.github/workflows/pages.yml`). Third-party licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Packaging

```bash
npm run pack    # reproducible unpacked release build from the tracked plugin allowlist
npm run pack:personal # local build that also includes ignored plugins in this checkout
npm run dist    # Windows installer (NSIS)
npx electron-builder --linux --publish=never --config electron-builder.config.js    # Linux AppImage (run on Linux)
```

`npm test` runs tracked release-gating tests plus the plugin contract validator and fails
if no tests are discovered. It runs Node with `--throw-deprecation --pending-deprecation`, so a
deprecated API fails a test instead of printing a warning. `npm run test:coverage` (what CI runs)
adds a line, branch and function coverage report for the app code the tests load. The larger real-Electron/CDP suite lives under the tracked
`tests/ui/` working directory; run it with
`powershell -ExecutionPolicy Bypass -File tests\ui\run-ui-tests.ps1`. (Scratch scripts named
`tests/ui/audit-*.mjs` or `tests/ui/_tmp_*` are gitignored; see `tests/ui/README.md`.)

Release plugin contents are explicit in `build/bundled-plugins.json`; machine-local
integrations cannot silently change the default artifact.

No ffmpeg binary is bundled or downloaded — see "About RerunTV" above.

**Versioning.** Releases are `MAJOR.MINOR.PATCH-beta.N`: the base comes from `package.json` and `N` is
the CI build number, so every release is a pre-release and each is newer than the last
(`0.2.0-beta.7` > `0.2.0-beta.6`). Bump the base by hand for a new minor or major. The in-app update
check follows the beta series.

Pre-built beta installers (Windows, plus an experimental Linux AppImage) are published automatically as GitHub Releases from
the `deploy` branch — see the [Releases page](../../releases). **They're unsigned** (see [Download and install](#download-and-install) for how to
verify one), so Windows SmartScreen and your browser will likely warn you before running one.
SmartScreen: "More info" → "Run anyway". Chrome's download bar: the dropdown arrow →
"Keep".

## Supported video formats

Best results with **.mp4 (H.264)** and **.webm**. `.mov` and `.m4v` are scanned too.
Anything Chromium can't decode is caught automatically and transcoded once — or use
**FIX PLAYBACK** on a channel row to convert a whole channel up front instead of
on-demand.
