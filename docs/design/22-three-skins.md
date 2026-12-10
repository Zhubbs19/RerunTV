# 22 — Three skins: one layout for Classic '05, HD '15 and Cloud '16

Status: proposed 2026-12-09. The bug fixes from the same audit are built (private commit 5c41da0; see §0).

**Step 1 built (2026-12-09):** R3 ownership and R2's migration map.
- `renderer/js/display/theme-ids.js` holds the primary skins, the default and the retired packs with their
  accents; `main/config/renamed-plugins.js` keeps the same table, resolves rename chains in one pass, turns
  each channel's `broadcastIdentity.theme` into an accent and drops retired packs' per-theme settings.
  `tests/theme-ids.test.js` keeps the two tables equal.
- Pickers offer only the three skins (`selectableThemeEntries` in `plugin/host.js`); the skins share one
  `CABLE GUIDE` group in pack order. The eras point at the skins (1970s "Tube set", 2000s "Digital cable").
- A channel's identity no longer has a theme (`effectiveThemeId` is the box theme); its THEME / ERA field
  is gone. A household profile other than Everyone picks Box theme or a skin from a menu.
- Retired packs still ship and still register until step 4, so nothing stored can fail to paint.

**Step 2 built (2026-12-09):** R4's two guide sizes.
- `display.cableGuideScaleDesktop` (default 140 %) and `display.cableGuideScaleTv` (default 100 %), both
  75–200 %, as sliders with a sample cell at the text size the value gives on this screen
  (`setup/controls.js` `paintGuideSizeRow`), and TV menu items.
- Config migration 3 → 4 moves the old `cableGuideScale` to the desk size, raised to 75 %.
- `applyGridScale` (`cable-guide/index.js`) uses the size for the usage mode and re-runs on a mode change.

**Step 3 built (2026-12-09):** R1, Cloud '16 on the cable-guide layout.
- The pack registers `ui: 'cable-guide'`, `guideLayout: 'cloud'`; its style.css is now only tokens, sampled
  from the 2016 reference where the JPEG allows (page #111a29 → #0b1118, panels #1d2324, text #e6eaea,
  poster rim #c2dced) and the focused cell's bright blue (#1a7bc0, 4.5:1 with white).
- Structure in `cable-guide.css` under `[data-guide-layout="cloud"]`: the Quick Menu is a row of text
  tabs at the top with the current one outlined (tiles now carry a `.cg-tile-label` the other skins hide);
  the time row's corner is large; the focused row's other titles tint; menu items are plain text rows
  with the focus bar; a menu page's header centres a large title over a small caps line; the Flip Bar
  is a rounded, inset card; cells and the picture box round off.
- Setup, dialogs and the pages use the shared cable-guide shell in Cloud's tokens.
- Then the rest of step 3: the guide header shows the program's poster on its left (B; TMDB poster, else
  the show's TVmaze image, else none). On Demand's Main Menu is a shelf column with a row of the focused
  shelf's posters beside it (A; `shelfPreview` in `ondemand/catalog.js`, a title's `posterUrl`). The
  tabs stay on one line and slide to keep the focused one in view (`revealFocusedTab`). PICTURE ›
  "Behind Cloud Guide menus" (`display.cloudBackdrop`, TV menu item) picks the corner picture or the
  show full screen and dimmed behind the guide, menus and pages (`dimmedBackdrop`,
  `html[data-cg-backdrop]`). Live-checked in TV and desktop mode.

**Step 4 built (2026-12-09):** R2 pack removal.
- The ten pack folders are gone, along with their `build/bundled-plugins.json` and `.gitignore` entries,
  and the built-in `digital-2000s` entry in `themePackEntries`. A box whose packs are all missing still
  paints the base `:root` palette, but it is no longer offered as a theme.
- Seeding already deletes a copy it installed once the bundled source is gone. Discovery skips any other
  installed copy of a retired pack (`retiredPluginReason`, `main/plugins/plugins.js`) and logs it once.
- The theme row is three cards (`#theme-cards`, `setup/theme-browser.js`): a preview in the pack's colours,
  its name, its `description` and its screen shape. The search-and-groups theme browser is gone.
- The screensaver's automatic per-era variants went with the packs; its VARIANT picker still offers all five.
- Not yet: drawing a third-party pack without `ui: 'cable-guide'` as a cable-guide skin (§5.4). That needs
  the legacy layout gone, so it moves to the last step (§5.5).

**Step 5 started (2026-12-09):** R6's section map (§9), with every `data-tab` and `data-subtab` id kept.
- Breaks is Programming; Fit and Formats share a page; Station breaks comes before End credits; the pool
  is Ad pool. Auto-curate sits under Smart channels, and Sync and Tags share a page.
- On Screen is Look, with a Sizes page (the two guide sizes, interface size, setup size in TV mode).
- Guide & Time Machine has Search and Reminders pages. On Demand & DVR (`ondemand`: `vod`, `dvr`) is new,
  holding the On Demand card and the DVR's recordings (still filled by `refreshHouseholdPanel`).
- A merged page keeps its panel (`data-subtab-with`) and a hidden button (`data-subtab-merged`) that opens
  the page it joined, so registry homes, search and links still reach it; hidden tabs aren't arrow stops.
- Then the channel editor: one sticky header band (`.channel-editor-head`) with the logo, number, name,
  call letters, Preview, Channel tools and ⋯ (Add…, plug-in sources and Fix playback; STOP FIXING shows
  in the band while a fix runs), one line of what it holds and what's on, and the tabs. Content starts at
  22% of the screen on a desk (was 42%) and 33% in TV mode (was 63–70%).
- The channel BREAKS tab is four cards with links (`CHANNEL_BREAK_CARDS`, `buildChannelBreaksPage`).
  "Show only what this channel changes" is on by default, and an unchanged card is one line with
  CHANGE…. Fields with no box value (ad weights, the credits layout) draw under the filtered rows
  (`buildCardRows` `keepExtras`). A channel with three settings of its own: 1.2 screens, was 8.1.
- Then the rest, which finishes step 5: Household has Profiles, Watch together and Parental lock pages
  (`profiles`, `together`, `lock`). The ad pool is a table: a header that sorts by name, type, channel,
  length or airs, channel groups folded until opened (a search opens them), one line per entry in fixed
  columns, and an open group drawn 40 rows at a time as it scrolls (`renderGroupRows`). On a desk the
  setup header keeps the page's own sentence and the focused row shows its help under its control
  (`cg-help-open`, focus only); TV mode still shows the focused row in the header.

**Step 6 built (2026-12-09):** R7, one control style per skin (§10).
- Every on/off in setup is the skin's switch. Classic and HD use the `‹ On ›` cycler; outside a setting row
  it's compact. Cloud has a toggle switch, and its choices are rounded bars with a caret.
- Pick-several lists (an ad's dayparts and ratings) are chips. A selection box in a list is a tick box.
  No checkbox in setup keeps the browser's look.
- Dates and times open the cable-guide picker on a desk as well as with a remote (`pickDateForInput`,
  `DATE_INPUT_FIELDS`: day only for a date, hour and minute for a time). Escape cancels; typing into a
  focused box still works.
- `OverrideRow` has one look: "Box default (…)" dim while it follows, RESET beside a value of its own.
  The per-channel picture selects say BOX DEFAULT, not INHERIT (BOX DEFAULT).
- Customize Buttons already drew in the skin's font and colours. The guide sizes became sliders in step 2.
- Not done: number boxes stay boxes. Most have no fixed range, so a slider would invent one.

**Step 7 built (2026-12-09):** R5, the Main Menu (§8), in `tv/menu.js`.
- The root is seven items: Guide ›, On Demand, Recordings ›, Time Machine ›, Watch ›, Messages, Settings ›.
  The guide's own actions still come first while the guide is open.
- Guide › holds Listings by time, Listings by channel, Search, Mini guide (`openGuideGrid({ docked })`),
  and Tune to number and Quick-jump slots. Those two stay so a remote without digit keys can still tune.
- Recordings › holds My recordings (the DVR), My Shows and Reminders.
- Watch › holds what's on now, with Audio as a value row, Record this show, Watch together and Continue on.
- Settings › holds Picture & sound as value rows (Picture, Aspect, CRT effect, Volume, Mute, Audio), Remote,
  Who's watching, Sleep timer and Hints as value rows, TV mode, Setup and Power off.
- Time Machine's Pick day & hour is two value rows and GO.
- The Channels section left the menu.
- Cloud (Q3, taken as proposed): the Quick Menu's tabs are Guide, Recordings, On Demand, Search and
  a Settings gear. Settings starts with Watch, Time Machine and Messages, the "Now" rows. The seven-item
  page is still there on a second Menu press.

**Step 8 built (2026-12-09):** R8, pages that use the screen (§11).
- Listings by Channel: the list takes the left half. The right is the focused program's panel: poster,
  title, time and episode, description, and what OK does as a button (Watch Now, Watch From the Start,
  Set or Cancel a Reminder).
- Search with nothing typed lists Recent Searches (this device, saved when a result is opened) and Your
  Most-Watched Shows. Those come from the viewing log, an episode counting for its series
  (`mostWatchedShows`, cable-guide/model.js). Picking one searches for it; the tips show only when
  there are neither.
- Program info: the description first, then the cast and first airing on a line of their own, then the
  show's next airings (up to four over three days, on any channel that holds it), then the tiles. Cloud
  draws the tiles as a card.

**Step 9 built (2026-12-09):** the legacy layout is retired (§5.5), finishing the build order.
- `html[data-ui]` always reads `cable-guide`; `currentUiMode()` is a constant. `isCableGuidePack`
  replaces `uiModeForPack`, and `paintedThemeId` is gone: the box skin paints everything.
- A pack registered without `ui: 'cable-guide'` draws as an HD-shaped skin in its own colours
  (`html[data-cg-mapped]`, §5.4, built here as planned).
- Removed: On Demand's legacy-layout CSS (55 rules), the TV menu's desktop grid (`actions()`, its column
  maths and key handling), the legacy guide header and search box paths and the legacy program
  popover, and every layout check in the renderer.
- Kept on purpose: the `#shortcuts-overlay` markup (the companion remote reads `#tv-menu-title`,
  TV dialogs use `.tv-menu-btn`), and the unscoped base CSS the cable-guide sheet builds on.
- Left: the "Guide open/close animation" settings no longer do anything (the cable-guide pages never
  animated). The update-progress window keeps its own check of its own page.

Builds on doc 13 (the cable-guide layout), doc 03 (setup shell), doc 04 (theme contract), doc 10 (eras),
doc 14 and 18 (settings registry and pages) and doc 15 (setup with a remote). Where this doc and those
disagree, this one wins; §12 lists the changes to them.

The audit behind it is `docs/audits/2026-12-09-ui-audit-three-themes.md` (untracked). Its evidence sheets
are in `docs/audits/ui-audit-2026-12-09/`. The reference notes for Cloud '16 are in the gitignored
`design-refs/cloud-2016-notes.md`.

## 0. Decisions already made

- **Three primary themes.** RerunTV's UI is built around Cable Guide Classic '05, Cable Guide HD '15 and
  Cloud Guide '16, and nothing else. The other theme packs are removed because they don't share the
  design rules of these three (user, 2026-12-09).
- **Large reworks are in scope.** Changes don't have to be small, provided each skin keeps its identity.
- **Built with the audit (5c41da0):**
  - The household Everyone profile no longer overrides the box theme.
  - Screen shape Auto follows the theme (pack `screenShape`).
  - The guide and menu size is capped where a page still fits.
  - Setup size in TV mode.
  - Main Menu › Guide opens the full listings.
  - The contrast fixes.

## 1. Why

The audit ran every screen of the three themes in desktop and TV mode, at four window sizes, four guide
sizes and three interface sizes. It found that the three primary themes are **three different UI
systems**, not three skins:

| | Classic '05 | HD '15 | Cloud '16 |
|---|---|---|---|
| Layout | cable-guide | cable-guide | legacy |
| Menu | Quick Menu → Main Menu list | same | 4×10 button grid |
| Guide | Mini Guide, full Listings | same | docked grid with search box and filter chip |
| Program info | full page | full page | floating card |
| Setup controls | title case, `‹ Off ›` cyclers | same | caps, checkboxes, a second row of panel chips |
| Guide size setting | applies | applies | ignored |

Setup has the same problems in all three, because it is shared code:

- Pages are long: the ad pool is 15 screens, and a channel's Breaks tab is 8–12.
- Settings are misfiled: On Demand and reminders sit under the guide, and the theme under On Screen.
- Control styles are mixed within one skin.
- A channel editor's header and tabs use about 45 % of the screen before any content.

## 2. Goals and non-goals

**Goals**
1. One layout (cable-guide) and three skins on it. Each skin keeps its identity (§3), with structure
   forked only where the references differ.
2. Only the three packs ship. Every saved theme id maps to one of them, and nothing a person picked is
   lost silently.
3. One owner for the look: the box theme, with a household profile as a visible exception.
4. Menus and setup reorganised so that a setting lives where a person would look for it, and every page
   fits a few screens.
5. One control style per skin.
6. Every screen works in desktop and TV mode, from 1024×768 to 4K, at every size setting.

**Non-goals**
- Third-party theme packs keep loading through `registerThemePack`. A pack without `ui: 'cable-guide'`
  is shown as a cable-guide skin with its palette mapped (§5.4); RerunTV no longer ships a legacy layout
  for it.
- The schedule layer, commands, settings registry and plugin APIs keep their contracts (§13).

## 3. The three skins

| | Classic '05 | HD '15 | Cloud '16 |
|---|---|---|---|
| Era and box | mid-2000s SD digital box on a tube set | 2015 HD box | 2016 cloud-rendered HD guide |
| Screen shape | 4:3 | 16:9 | 16:9 |
| Page | blue gradient (#001b84) | near black (#010101) | charcoal navy (#0f1524 → #0a0e18), soft vertical gradient |
| Type | Istok Web, bold | Roboto Condensed | Barlow, light and regular, large |
| Focus | solid yellow fill (#f9fe82) | solid blue fill (#207baa) | solid blue fill on cells and rows; thin blue outline on posters and tabs |
| Shapes | rounded pills with a rim | square | rounded 6–10 px |
| Categories | filled cells | thin edge tick | small caps tags ("NEW") in blue; green for new or recommended |
| Video behind pages | picture box top right | picture box top right | the program full screen behind, dimmed, plus a picture box top right |
| Menu | Quick Menu → two-column list | same | top tab bar (Guide · Recordings · On Demand · Search · Settings) |
| Header | logo, three lines, clock | same | page title large and centred with a caps subtitle; clock in the corner |

Classic and HD stay as they are, matched to their reference screens (doc 13). Cloud '16 is new
structure, defined in §4 from the references.

## 4. R1 — Cloud '16 on the cable-guide layout

**References** (`design-refs/cloud-2016-notes.md`, images in `design-refs/screens/cloud-2016/`):
- **Cloud-era guide A** (photos from 2013): top tabs, a date at the start of the time row, outlined
  focus on tabs, tiles and rows, a category list beside poster rows. A 2014 review of its next
  version describes the program playing full screen behind the guide, dimmed almost to black; no
  photo of that version was found.
- **Cloud-era guide B** (2016): cloud-rendered, so flat fills and thin rules; a left menu column; a
  large thin centred title; a poster header on the guide; a big clock in the grid's corner cell; a
  solid blue fill for the focused cell, with the rest of its row tinted. Its guide grid was seen
  online but couldn't be saved.

The pack's palette (charcoal, one blue, a green accent) is already close to B. Cloud '16 takes its
**structure from both**, as listed below. A part neither reference shows is an open question (§16),
per the strict-reference rule.

**How it plugs in**
- The pack registers `ui: 'cable-guide'` and `guideLayout: 'cloud'`.
- Its colours come from the `--cg-*` tokens, plus a few new ones the other packs set to `none`:
  - `--cg-backdrop-dim`: the opacity of the dimmed program behind pages;
  - `--cg-radius-card`: card and poster corner radius;
  - `--cg-tab-rule`: the tab outline.
- Structure goes in `renderer/css/cable-guide.css` under `html[data-ui="cable-guide"][data-guide-layout="cloud"]`.
  The scope test already enforces the first half of that selector.
- Logic stays shared: the guide model, `viewNow()`, the page and modal stack, input contexts and the
  picture box.

**Surface by surface**

| Surface | Cloud '16 |
|---|---|
| Listings (full guide) | Full screen over the dimmed program. Header: poster art left, title (large, light), episode · time · channel · rating, description; picture box top right with a "Guide options" hint. Corner cell: big current time. Time row starts with the day and date. Cells: flat navy, thin dark gaps, light-weight titles, "NEW" tag. Focus: solid blue cell, the rest of its row tinted. |
| Mini Guide | Same cells, three rows, over the program at the bottom. Neither reference shows one, so it stays the shared Mini Guide in Cloud's colours (Q1). |
| Flip Bar | A rounded translucent card at the bottom: channel logo and number, title, time with a progress line, Info / Guide buttons. Neither reference shows a channel banner, so it keeps today's Cloud card. |
| Quick Menu | Replaced by the top tab bar shown over the dimmed program. `?` opens it, left and right move between tabs. |
| Main Menu | The tab bar's pages (§8): Guide, Recordings, On Demand, Search, Settings. Each page has a large thin centred title and caps subtitle. Lists use rows with a solid blue focus; posters use a blue outline. |
| Program info | The audit found Cloud's current floating card right. It becomes the shared program info page, laid out as a card over the dimmed program: poster, title, meta, description, action buttons in a row. |
| Search, Listings by Channel, Messages | The shared full pages with Cloud's header and cells. |
| On Demand, DVR | A category list on the left, poster rows on the right with row titles and a "View all" on each row (reference A shows both; B shows the poster rows). |
| Dialogs, PIN, exit | Rounded dark cards with one blue default button; the exit dialog uses vertical rows like the other skins. |
| Setup | The shared setup shell in Cloud's tokens and controls (§10): title case, toggles, rounded bars. |

**Removed for Cloud.** These are legacy pieces the references don't show, so they go:
- the guide's search box and filter chip in the header;
- the red now-line;
- the 4×10 TV menu grid.

## 5. R2 — Remove the other packs

### 5.1 What goes

- **Packs:** `analog-90s`, `cable-box-osd`, `digital-satellite-2000s`, `master-control`,
  `network-primetime-90s`, `outrun-synthwave`, `scrolling-guide-94`, `uhf-public-access-80s`,
  `vhs-retro-80s`, `wood-console-70s`.
- **The built-in default:** `digital-2000s`.
  - It's core's fallback palette (`plugin/host.js` `themePackEntries`, `display/identity.js`).
  - The new fallback is `cable-guide-hd-15`, already the new-install default.

### 5.2 Migration map

The retired ids join `RETIRED_THEME_IDS` in `main/config/renamed-plugins.js`, the mechanism the
2026-11 trim used. It's idempotent and runs on every load.

| Old theme | Becomes | Why |
|---|---|---|
| `wood-console-70s`, `vhs-retro-80s`, `uhf-public-access-80s`, `analog-90s`, `scrolling-guide-94`, `network-primetime-90s`, `cable-box-osd` | `cable-guide-classic-05` | tube-set, SD era |
| `digital-2000s`, `digital-satellite-2000s`, `master-control` | `cable-guide-hd-15` | digital, flat |
| `outrun-synthwave` | `cable-guide-hd-15` | dark |

The map covers every place a theme id is stored:
- `config.theme`;
- each channel's `broadcastIdentity.theme` (see R3);
- era snapshots;
- `display.themeFontOverrides` and `display.guideGenreStyles` keys;
- each household profile's `state.theme` (`main/personal/service.js` `normalizeProfile`, which
  already runs `currentThemeId`).

### 5.3 Installed copies

- A retired pack's folder in `<userData>/plugins` is skipped at discovery and listed in PLUG-INS ›
  Diagnostics as removed, with the same report-once logging `FOLDED_INTO_CORE` uses.
- Seeding never re-installs a retired pack.
- Its plugin-keyed config is dropped, the same as the 2026-11 trim.

### 5.4 Eras

The five built-in eras keep their decades and CRT and resolution values. Their `theme` field changes:

- 1970s, 1980s and 1994 → Classic '05;
- 2000s → HD '15;
- 2016 → Cloud '16.

The era picker's labels lose the pack names ("Wood console" becomes "1970s — Tube set, 4:3"). A
third-party pack registered without `ui: 'cable-guide'` is drawn as a cable-guide skin. Its `--accent`,
`--surface-*` and `--text` tokens map to `--cg-focus`, `--cg-page` and `--cg-text` (`display/themes.js`),
and `guideLayout` defaults to `hd`.

### 5.5 Then the legacy layout

Once nothing selects it, the legacy layout goes in its own step:
- `html[data-ui="legacy"]`;
- the legacy guide header, the TV menu grid;
- the legacy per-theme rules in `tokens.css`, `guide.css` and `overlays.css`.

Plugins that read `html[data-ui]` keep working: the attribute stays and always reads `cable-guide`
for one release. `PLUGIN_DEVELOPMENT.md` says so. This is the largest step in the doc by deleted lines,
and the riskiest, so it comes last (§14).

## 6. R3 — Who owns the look

- **The box theme** is set in Setup › Look › Theme (§9). That page shows the three skins as large
  preview cards, each with a one-line description and its screen shape.
- **A household profile** may pick one of the three, using a picker with the same three cards instead of
  today's cycle-through button. Setup's Theme page says when a profile overrides the box. Built:
  `profileThemeOverride`, the note and the "Use the box theme" button.
- **A channel's identity theme no longer changes the layout or palette.** `broadcastIdentity.theme`
  migrates to an accent colour, `broadcastIdentity.accent`, taken from the old pack's `--accent`. The
  accent tints the channel's Flip Bar number, its rail logo plate and its station ID, so the layout never
  changes while you surf.
- **The companion app** keeps reading the painted theme from `/state` (`companion-theme.js`), which is
  now always one of the three.

## 7. R4 — Size model

Built: the size cap (`effectiveGridScale`), Setup size in TV mode, and the theme's screen shape. Still
to do:

- **Two guide sizes.** `display.cableGuideScale` splits into `cableGuideScaleDesktop` (default 140 %,
  the reference proportions at desk distance) and `cableGuideScaleTv` (default 100 %).
  - The old value migrates to the desktop one.
  - The minimum rises from 50 to 75 %. Your installed config is at 50 %, so the migration raises it.
  - Both appear in setup as sliders with a live sample cell, and in the TV menu.
- **Auto interface size** gets checked on a real 4K TV, at both 100 % and 300 % Windows scaling, with
  the new TV-mode setup size.

## 8. R5 — Main Menu

The Main Menu today is two pages (16 items):
- Page 1: Guide, Listings by Channel, Search, Messages, Time Machine, On Demand, DVR, Channels,
  Watch, Profile.
- Page 2: My Shows, Watch Together, Continue on…, Picture & Sound, Remote, Setup, System.

Proposed: **one page of seven**, the same items in every skin:

| Item | Opens |
|---|---|
| **Guide** | Listings by Time (full page) · Listings by Channel · Search · Mini Guide |
| **On Demand** | the On Demand page |
| **Recordings** | DVR and My Shows together: recordings, scheduled, reminders |
| **Time Machine** | today's Time Machine submenu; Pick Day & Hour becomes two value rows (`Day: ‹ Wed Dec 9 ›`, `Hour: ‹ 4 PM ›`) |
| **Watch** | what's on now: Info, Start Over, Skip This Break, Return to Live, Audio Track, Captions, Mark Air Check, Record, Watch Together, Continue on… |
| **Messages** | Message Center |
| **Settings** | Picture & Sound (value rows: `Picture: ‹ Standard ›`, `Aspect: ‹ Fill ›`, `CRT effect: ‹ Off ›`), Remote, Who's Watching, Sleep Timer, TV Mode, Hints, Setup…, Power Off |

- **Channels** (CH ▲▼, Last, Recent, Favourites, Tune to Number, Quick-Jump) leaves the Main Menu.
  Those are remote buttons and Quick Menu tiles already.
- Every settings row shows its value.
- **Classic and HD** draw it as today's two-column list.
- **Cloud** draws it as the top tab bar, with Guide, Recordings, On Demand and Search as tabs. Settings
  is the gear at the right. Neither reference shows where Watch, Time Machine and Messages go; the
  proposal is rows on a first "Now" card of the Settings page (Q3).

## 9. R6 — Setup information architecture

**Rules**
- A setting lives where a person would look for it.
- A page fits in about three screens.
- A channel's page shows that channel's settings first.

The `data-tab` and `data-subtab` ids and the registry `home` strings stay the same (CLAUDE.md: keep
ids when moving panels). Only labels, order and cards change.

| # | Section (label) | `data-tab` | Sub-tabs |
|---|---|---|---|
| 1 | Channels | `channels` | list + editor (below) |
| 2 | Programming | `programming` | Ad breaks · Presets · Station breaks · End credits · **Fit & formats** (`fit` + `formats` merged; a format is a layer of fit settings) · Flows · Ad pool |
| 3 | Library | `library` | Catalogue · Import (with the Splicer) · Review · Smart channels (with Auto-curate) · Presets · **Sync & tags** (`librarysync` + `tagtaxonomy`) |
| 4 | Look | `guide` | **Theme** (the three skins, era, fonts) · Logo bug · Program cards · Clock, hints & overlays · **Sizes** (guide and menu size per mode, interface size, setup size in TV mode) · Custom CSS |
| 5 | Picture & Sound | `display` | Picture · Sound · Screen |
| 6 | Guide & Time Machine | `guidetm` | Guide grid · Search · Time Machine · **Reminders** (moved off the guide page) |
| 7 | On Demand & DVR | new `ondemand` | On Demand (the five `ondemand-*` from the guide page) · DVR (the policy rows from Household) |
| 8 | Household | `household` | Profiles · Watch together · Parental lock |
| 9 | System | `audio` | Start-up & power · Remote & keys · This device · Network · Updates · Backups · Air check · Diagnostics (with the box status page) |
| 10 | Plug-ins | `plugins` | Installed · Diagnostics |
| — | Help | `help` | Feature guide · Shortcuts · What's New |

**The channel editor**
- A sticky compact header holds the logo, number and name (editable in place in every skin, as Cloud
  does today), the NOW line, and one row of actions with Add… and Fix playback in its ⋯ menu.
- The six tabs sit in the same sticky band.
- Content starts at about 20 % of the screen height, not 45 %.

**A channel's Breaks tab** (8–12 screens today) becomes four cards with the page index (doc 18 §3.3):
1. Ad breaks
2. Which ads
3. Station ID & idents
4. Credits & fit

"Show only what this channel changes" is on by default. A card with no changes shows one line ("Uses
the box's ad breaks · Change…").

**The ad pool** (15 screens of cards) becomes a virtualised table:
- columns: thumbnail, name, type, channel, length, airs;
- sortable, and grouped by channel with each group folded;
- the detail editor beside it, as today.

**Header help.** In TV mode the header shows the focused row's help (doc 13). On a desktop the
subtitle stays the page's own sentence, and the help shows under the focused row. Today the help
replaces the subtitle, which reads like a wrong page title.

## 10. R7 — One control style per skin

| Kind | Classic '05 | HD '15 | Cloud '16 |
|---|---|---|---|
| On/off | `‹ On ›` cycler | `‹ On ›` cycler | toggle switch |
| Choice | cycler; list picker for long lists | same | rounded select bar; same list picker |
| Number | slider with value | slider | slider |
| Date / time | the cable-guide date picker (`ui/tv-pickers.js`) | same | same |
| Button | pill with rim | square bar | rounded bar |
| Box default override | one `OverrideRow` look: value, "Box default (…)" in the dim colour, Reset | same | same |

**Places to replace** (found by the audit):
- native checkboxes: ad pool dayparts and ratings, Look's "Override logo bug", "Allow sub-channels",
  "Dynamic", plug-in rows;
- native `mm/dd/yyyy` date inputs in the ad pool;
- the three styles of override row on a channel's Breaks tab;
- "Guide and menu size" as a bare number box;
- the legacy-styled Customize Buttons dialog.

## 11. R8 — Pages that use the screen

- **Listings by Channel:** the list on the left half, with the focused show's description and actions
  on the right, as on the boxes.
- **Search:** with nothing typed, recent searches and today's most-watched shows beside the keyboard.
- **Program info (`I`):** the description uses the space under the header. Cast, the next airings of
  the same show, and the action tiles follow in that order. Classic and HD keep their tile row; Cloud
  draws it as a card (§4).

## 12. Changes to other docs

- **Doc 13:** three skins instead of two; the size cap; `screenShape`; Cloud's structure (§4).
- **Doc 04 §4.1:** `screenShape` (built), the Cloud-only tokens, and the legacy-pack palette mapping (§5.4).
- **Doc 10:** the era → skin map (§5.4).
- **Doc 03 / 18:** the section map (§9), which replaces doc 03 §3 and doc 18's page maps where they
  differ.
- **Doc 15:** setup size in TV mode (built).

## 13. Constraints

- The schedule layer is untouched. `viewNow()`, the break plan and fit don't care which skin is up.
- Every config edit is a command. Migrations are append-only rows: config migrations,
  `CHANNEL_MIGRATIONS`, and the personal-state normaliser.
- Every new setting is a registry entry with a setup row and a TV menu item.
- Every element drawn on a channel stays an `OVERLAY_LAYOUT_TARGETS` entry.
- All cable-guide CSS is scoped under `html[data-ui="cable-guide"]`, with no nested parentheses in
  `:is()`. `tests/cable-guide.test.js` checks token coverage for the new pack.
- Every Cloud screen is compared side by side with the references before it's called done.
- Desktop keyboard behaviour stays byte-for-byte unchanged (doc 01).

## 14. Build order

Each step ends with `npm test`, lint, and a live pass over the audit's matrix for the screens it
touched (both modes, 1024 to 4K, guide size 75–200 %).

1. **R3 ownership and R2's migration map.** The retired-id map, the eras remap, the profile theme
   picker, and channel identity theme → accent. The packs still ship, but nothing selects them any more.
2. **R4 two guide sizes**, with the migration from the single value.
3. **R1 Cloud '16 skin.** Tokens and pack registration, then listings, Mini Guide, Flip Bar, the tab
   bar, the pages, dialogs, and setup tokens. Each surface gets a side-by-side check against the
   references.
4. **R2 pack removal.** Delete the ten pack folders and `digital-2000s`; retire them in discovery; one
   theme page with three cards.
5. **R6 setup IA**, one section at a time, each with its registry `home` / `card` changes and the
   settings-registry test.
6. **R7 controls**, per control kind, across every page.
7. **R5 Main Menu** in Classic and HD, then Cloud's tab version.
8. **R8 pages.**
9. **Retire the legacy layout** (§5.5).

## 15. How it is checked

- **Unit tests:**
  - the migration map, idempotent across three loads;
  - eras;
  - the theme ownership tests (`tests/theme-ownership.test.js`);
  - registry homes and cards;
  - token coverage for the Cloud pack.
- **Live:** the audit's REPL driver matrix, re-run per step. Three themes × two modes × four window
  sizes × four guide sizes, plus every setup page scrolled top to bottom. The automatic checks (clipped
  text, off-screen text, contrast, type under 11 px, console errors) must show no new failures.
- **The installed config** (12 channels, a profile theme, a 50 % guide size) loads with no visible
  change except the migrated theme, which shows in the What's New entry.

## 16. Open questions

- **Q1.** Cloud '16's Mini Guide: neither reference shows a three-row strip. Use the shared Mini Guide in
  Cloud's tokens, or open the full guide from GUIDE in Cloud?
- **Q2.** Should the dimmed program behind Cloud's pages have a darkness setting? Reference A had one.
- **Q3.** Where do Watch, Time Machine and Messages live in Cloud's tab bar: a "Now" card on Settings, or
  a fifth tab?
- **Q4.** Do third-party legacy packs still appear in the theme list as "other skins" (§5.4), or only in
  PLUG-INS?
- **Q5.** Should channel identity accents (§6) be offered in setup, or only kept from migrated identity
  themes?
