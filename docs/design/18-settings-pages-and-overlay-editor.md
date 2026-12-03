# 18 — Settings pages and the overlay editor, rebuilt for finding things

Status: §3, §4 and §10 built 2026-12-02 (uncommitted at the time of writing), plus per-channel positions
for every on-screen element (Q4). Unit tests for §10: `tests/programming-options.test.js`; live check:
`tests/ui/verify-programming-options.mjs`. Unit tests: `tests/settings-registry.test.js` (cards, `overridesOn`, card panels in
`index.html`), `tests/overlay-editor-groups.test.js`. Live check: `tests/ui/verify-doc18.mjs` (both layouts,
the block panel, the editor, task step counts). Builds on doc 14 (the settings registry and "one home per
idea"), doc 03 (setup shell), doc 13 (cable-guide layout) and doc 15 (remote on setup). Where this doc and
doc 14 disagree, this one wins; §9 lists the changes to doc 14.

**As built, differences from the plan below:**
- **Open questions decided** (§11): Q1 the cable-guide layout hides the on-this-page index (the reference
  screens show none); Q2 the block SETTINGS panel opens in place under its block; Q3 the editor's panel
  docks right by default, away from the selection, and remembers an edge you choose with ⇆; Q4 built
  afterwards: every element can be placed for one channel (`ch.overlayLayouts[id]`, the ticker keeps
  `ch.tickerLayout`; `display/mode.js` `overlayProfilesFor`), saved with the editor's SAVE.
- **§10 as built:**
  - Play order changes per *day*, not per pass: with "Start the lineup over each day" set, the order
    (shuffled) is new each day and every day starts at the first show; without it a shuffle is one fixed
    order. A per-pass reshuffle would move files between loop places, which the break plan can't allow.
    `core/play-order.js`, applied in `finishSource` (`core/schedule.js`) before fit and the break plan.
  - "When the block comes on" is a block SETTINGS › Order row (`block.startMode`); it needs the block to
    have hours. One episode per day is the block card's ONE EPISODE PER DAY mode on a weekday block.
  - Simulcast is a block card choice (`block.simulcast`) and broadcast hours' off-air choice
    (`broadcastHours.offAir`: signOff, testPattern or simulcast with `offAirChannel`). Infomercials were
    left out: they need content the box doesn't have.
  - Station IDs between programs air as a generated ident in the break plan that covers the picture
    (`generatedBumperEntry('ident')`); on a show that doesn't pause for breaks they sit over its first
    seconds. Trivia "in each ad break" is a spot after the ads.
  - Seasonal pool entries (`entry.season`, `entryAirsOn`) stay out of a break plan's base picks unless
    the pool has nothing else, and join as same-length swaps in season; with ad variety off they don't air
    in planned breaks.
  - Fit fillers are a pool type (`filler`) and the fit fill choice "Shorts and music videos, then ads".
  - The rerun label's "New season starts" is On Screen › Program cards (`display.seasonStart`).
- **Cards** are the pages' existing `.panel`s, tagged `data-card` in `index.html` and listed in the
  registry (`cardsIn`, `CARD_LISTS` in `core/settings-registry.js`); the registry test checks each card's
  panel holds its static rows. On Picture, Remote & keys and Screen the cards follow the panels that were
  already there (CRT effect, Motion, Picture mode & aspect, Channel static; Tuning, Remote buttons, Game
  controller; Screen & speakers, Desk setup window, App display mode), so only Guide and Screen were split.
- **The index** (`setup/page-index.js`) is a row of buttons inside `#setup-content`, not its own nav
  zone: a remote reaches it by position like any other control there.
- **Channel END CREDITS** uses six new registry entries (`credits-speedup-*`, no box path). Their rows read
  "Default (…)" on a channel instead of "Box default (…)". The squeeze layout, up-next panel and backdrop
  stay as plain rows on the Speed-up card (`buildCreditsExtras`).
- **The overlay editor's scope switch** is offered for the logo when the editor is opened with the O key
  (`logoScope`), where it knows the channel's own store; elsewhere the scope shows as text. Cancel puts
  the channel's own placement back the way it was opened.
- **T3** (station IDs off for one block) takes 6 steps, not 5: a channel's Schedule tab opens on ON AIR
  (doc 02), so reaching a block's SETTINGS takes one click more than planned.

## 1. Why

Doc 14 gave every setting one registry entry and one home page. Since then the registry has grown to 272
settings, most of them on the break pages, and every break setting can now be set per channel and per
schedule block. The model is still right. The pages no longer fit it:

| Page | Settings today | Doc 14 limit (two cards of eight rows) |
|---|---|---|
| Breaks › Station breaks | **61** | 16 |
| Picture & sound › Picture | 21 | 16 |
| Guide & time machine › Guide | 21 | 16 |
| System › Remote & keys | 18 | 16 |
| Picture & sound › Screen | 16 | at the limit |
| Breaks › Fit to time slots | 16 | at the limit |
| Breaks › Cadence & presets | 15 rows + the presets editor | over, with the editor |

Override surfaces have the same problem:
- **A channel's BREAKS tab** shows 28 rows on ADS and about 52 on STATION ID, each one long list.
- **Its END CREDITS page** is still the old hand-built panel, while ADS, FIT and STATION ID use
  `OverrideRow`.
- **A schedule block** has five buttons in a row (ADS, STATION ID, FIT & CREDITS, TITLES, THEME). Each
  opens its own panel, laid out differently from the channel's pages.
- **Doc 14 §4's "Channels that differ"** list was never built, so nothing on a box page says that CH 67
  sets its own value.

The live overlay editor (the O key) has grown the same way (screenshots: `tests/ui/overlay-editor-out/`):
- **The panel is 1500 × 320 px across the top of a 1904 × 1041 window**, about a third of the picture it
  is meant to show. It has 37 controls, all always visible.
- **What to edit is one flat dropdown of 15 names**, such as "CC/SAP/STEREO BADGE" and "GENERATED STATION
  ID (LOWER THIRD / READOUT)". It has no groups, and nothing marks which elements were already placed.
- **The scope changes silently.** The logo reads "Applies to channel 6 only", every other element "Applies
  to all channels", and the pill is the only sign.
- **Rarely used controls take a whole row.** "Picture it is saved for" (aspect, window, resolution) is
  greyed out whenever "Follow what is playing" is on, which is the default. Snap grid, nudge step, guides
  and preview sit beside it.
- **Saving is ambiguous.** It has two save buttons ("APPLY" in the head, "APPLY PLACEMENT" in the body),
  and the keyboard help is one 200-character line.

## 2. The bar: intuitive and easy to navigate

"Intuitive" is judged by tasks, not by looks. Each of these must work for someone who has never seen the
setup screen, with no search, in the number of steps shown (counted from the setup screen's first page).
They are also the live check (§8).

| # | Task | Steps at most |
|---|---|---|
| T1 | Make ad breaks longer on every channel | 3 |
| T2 | Make one channel's ad breaks longer | 4 |
| T3 | Turn station IDs off for one schedule block | 5 |
| T4 | Find which channels don't follow the box ad variety | 3 |
| T5 | Change the generated station ID's slogan | 3 |
| T6 | Move the rating card to the top right | 3 (from the TV) |
| T7 | Move the logo on one channel only, and know it is only that channel | 4 (from the TV) |
| T8 | Put a moved card back where it was | 2 (inside the editor) |

Rules that follow from the bar, for every page in this doc:
1. **A page answers one question.** Its title says which ("Where breaks go", not "Advanced").
2. **Nothing scrolls past two screens** at 1920 × 1080 with the default interface size. Longer content
   gets an on-this-page index (§3.3).
3. **The same idea sits in the same place at every level.** A setting is in the same sub-page with the
   same label on the box, on a channel and on a block.
4. **Every override says what it overrides.** "Box default (on)" and "Channel setting (off)", as
   `OverrideRow` already does. A changed row stands out (`.is-overridden`).
5. **Every place a value differs is findable from the box page** (§3.4).
6. **One way to save and one way out**, in the same corner every time.

## 3. Setup pages

### 3.1 Page map: Breaks

Sub-tabs stay at seven, so the bar still fits one row in both layouts. The two long pages are split into
cards with an index (§3.3) rather than more sub-tabs.

| Sub-tab (label) | `data-subtab` id | Cards (registry ids) |
|---|---|---|
| **Ad breaks** | `presets` (kept) | **How often**: `commercials-interval`, `commercials-pod-min`, `commercials-pod-max`, `commercials-pause-for-breaks`, `commercials-skip-breaks`. **Where breaks go**: `commercials-break-edge`, `commercials-snap-fades`, `commercials-snap-window`, `commercials-find-fades`. **Which ads**: `commercials-ad-variety`, `commercials-ad-variety-seconds`, `commercials-no-repeat`, `bumpers-no-repeat`, `interstitials-no-repeat`, `break-fade-ms` |
| **Presets** | `adpresets` (new) | The named presets editor, moved off the cadence page |
| **Station breaks** | `stationbreaks` (kept) | **Station IDs & trivia**: the six `cadence` entries. **Generated station ID**: the `ident` entries, one card per `IDENT_GROUPS` heading, with the live preview beside them. **Generated bumpers**: the `bump` entries. **Network promos**: the `promo` entries |
| **End credits** | `credits` (kept) | **Speed-up**: `credits-speedup-*`, `commercials-found-credits`. **When fitted**: the `program-fit-credits*` entries |
| **Fit to time slots** | `fit` (kept) | **Fitting**: the switch, grid, strategy, trim, speed-up, minimum program. **Breaks in fitted slots**: break time, placement, per half hour, fill, placeholders, bumpers. **Disclaimer card**: the two disclaimer entries |
| **Flows** | `flows` (kept) | Unchanged |
| **Bumper & ad pool** | `pool` (kept) | Unchanged |

The registry gets a `card` key next to `home` (`home: 'programming/presets', card: 'which-ads'`). The
`home` strings stay, so `tests/settings-registry.test.js` and every stored sub-tab id keep working. Only
the presets editor moves; `adpresets` is added to `SECTIONS`, `PAGE_LABELS` and the sub-tab bar.

### 3.2 Page map: the other long pages

Same treatment, same rule (cards, index, no new sub-tabs):

| Page | Cards |
|---|---|
| Picture & sound › Picture | **CRT**: the eight `crt-*`, `boot-power-anim`. **Picture shape**: `picture-mode`, `aspect-*`, `movie-mode`, `bezel-inset`. **Between channels**: `static-*`, `guide-anim*` |
| Guide & time machine › Guide | **The grid**: slots, slot length, names, logos, size, genre colours, specials at the top, opens as, live preview. **Search & shorts**: merge shorts, group by title. **On demand**: the five `ondemand-*`. **Program info & reminders**: cast line, card length, the three `reminder-*` |
| System › Remote & keys | **Tuning**: start channel, entry wait, scan, sleep steps and countdown. **Game controller**: the five `gamepad-*`. **Remote buttons**: the seven `remote-button-*` |
| Picture & sound › Screen | **Where it shows**: target, TV-mode screen, screen-off, edge, title bar. **Desk setup window**: the five `desk-setup-*`. **Picture size**: display aspect, window, resolution, priority, overlays, UI extent |

### 3.3 Cards and the on-this-page index

- **A card** is the existing `.panel` with a heading. Long cards (the generated station ID) can fold, and
  each card's open or folded state is remembered per page.
- **The index** is a row of chips under the sub-tab bar, one per card, shown only when the page has three
  or more cards. A chip scrolls its card into view and lights up while that card is on screen. A chip
  with a count ("Which ads · 2") shows how many rows on that card differ from their default, using the
  same test as RESET THIS PANEL TO DEFAULTS (`setup/controls.js`).
- **With a remote** (doc 15), the chips are a navigation zone (`data-nav-zone="page-index"`) above the
  cards. LEFT and RIGHT move between chips, and OK jumps to the card and focuses its first row.
- **In the cable-guide layout** the real boxes' setup screens show no chips. Per the cable-guide rule
  (CLAUDE.md, and the "only what the references show" note), the cable-guide skin renders the index as
  its own list-style left-hand menu, or drops it, whichever the reference screens support. This is open
  question Q1.

### 3.4 Channels that differ

Every box page gets a strip under its title, shown only when something differs:

```
 3 channels and 1 block set their own values here        [ SHOW ▾ ]
   CH 67 Family Classics · ad variety, pod size                ›
   CH 70 Movie Weekends · pause for ads                        ›
   CH 71 Cartoon Matinee · 2 settings                          ›
   CH 67 › Holiday Weekend (block) · station IDs               ›
```

- It is built from the registry: every entry with this `home` and an `override`, checked against every
  channel and block with `overrideValue`. It is pure, so it goes in `core/settings-registry.js` as
  `overridesOn(home, config)` with a unit test.
- `›` opens that channel's matching sub-page (or the block's panel, §3.6) with the changed rows
  highlighted.
- The same function feeds a "differs" chip count in the sidebar's Channels list later; that is not part
  of this doc.

### 3.5 A channel's pages

- **The BREAKS tab gets the same sub-pages as the Breaks section**, minus Flows and the pool: Ad breaks ·
  Station breaks · End credits · Fit to time slots. Its rows are built from the registry by `home` and
  `card`, not by `override.page`, so a channel page matches its box page card for card. `override.page`
  stays in the registry, unchanged, for search's jump target.
- **A filter**, "Show only what this channel changes", sits at the top of each sub-page. On, the page
  shows only rows with an override plus each card's heading. It is remembered per device.
- **END CREDITS moves onto `OverrideRow`**, using the `credits-speedup-*` entries. The channel-only
  extras with no box value (squeeze mode, squeeze image) stay as plain rows on the same card.
- **The Content tab gets an Order card** for the play-order options in §10 (it holds the shuffle switch's
  replacement), so what airs and in what order sit together.
- **ADS ENABLED ON THIS CHANNEL** stays the first row of Ad breaks; the rest of the page dims while it is
  off, the way fit fields already do.

### 3.6 A block's settings

The five block buttons become three: **SETTINGS**, **TITLES** and **THEME**. SETTINGS opens one panel:

```
┌ Holiday Weekend · settings ───────────────────────────────────────────┐
│ [ Ad breaks · 2 ] [ Station breaks ] [ End credits ] [ Fit · 1 ]      │
│ ☐ Show only what this block changes                                    │
│                                                                        │
│ HOW OFTEN                                                              │
│  Commercials per break, at least   [ Channel setting (2)      ]        │
│  Shows pause for ad breaks          [ Off                ▾ ] ●         │
│ ...                                                                    │
│ AD OVERRIDE FOR THIS BLOCK                                             │
│  ☐ Use its own break schedule (timer, set points, pre/post)            │
│                                         [ USE THE CHANNEL'S SETTINGS ] │
└────────────────────────────────────────────────────────────────────────┘
```

- **The tabs inside the panel** are the channel's BREAKS sub-pages, and a count shows how many rows the
  block changes. The button reads `SETTINGS · 3` when the block changes three things.
- **The old block ads override** (`block.commercials`, the timing mode, breakpoints and pod size of an ad
  policy) becomes the last card of Ad breaks, "Ad override for this block", with its checkbox. Its
  meaning is unchanged.
- **USE THE CHANNEL'S SETTINGS** clears every override the block holds, after a confirm that lists them.
- The station ID look preview moves with the Station breaks tab. The FIT & CREDITS panel from
  2026-12-02 folds into End credits and Fit.

### 3.7 Search and Simple view

- **Search results name the card**: "Breaks › Ad breaks › Which ads › Ad variety". Opening one scrolls to
  the card and flashes the row (search already flashes rows).
- **Simple view** keeps `level`: a card whose rows are all advanced is hidden, and the index shows only
  the cards still on the page.

## 4. The overlay editor

### 4.1 Layout

A narrow panel docks to the left or right edge, whichever is away from the selection, the way the top
and bottom docking works today. It is 340 px wide at the default interface size, about 18% of a 1904 px
window instead of 31% of the height.

```
┌──────────────────────────────┐
│ ON-SCREEN LAYOUT        ✕    │  title + close (= Cancel)
│ CH 6 · Sitcom Classics · 16:9│  what is playing
├──────────────────────────────┤
│ ▾ CHANNEL BRANDING           │  element list, grouped
│   ● Channel logo      CH 6   │   ● = placed by you; CH 6 = this channel only
│     Station ID spot          │
│     "You're watching"        │
│ ▸ PROGRAM CARDS (7)          │
│ ▸ POP-UPS (4)                │
│ ▸ TICKER                     │
├──────────────────────────────┤
│ CHANNEL LOGO                 │  inspector for the selected element
│ Applies to ( This channel |  │   scope switch, only where both exist
│              All channels )  │
│ ┌───┬───┬───┐                │
│ │   │   │   │  X [92.0] %    │   place pad beside position
│ ├───┼───┼───┤  Y [87.0] %    │
│ │   │   │ ● │  Size [108] px │
│ └───┴───┴───┘  Opacity ━━━○ 55%
│ [ Put it back ]              │   = REVERT THIS ONE
├──────────────────────────────┤
│ ▸ More: picture shape, snap, │  folded drawer (§4.4)
│   guides, preview            │
├──────────────────────────────┤
│ [ Cancel ]        [ Save ]   │  the only save
│ ?  Keys                      │
└──────────────────────────────┘
```

### 4.2 The element list

Groups and their members (labels in sentence case, short, no slashes):

| Group | Elements (OVERLAY_LAYOUT_TARGETS id → label) |
|---|---|
| Channel branding | logo-bug → Channel logo; station-ident-spot → Station ID spot; station-id-bar → "You're watching" |
| Program cards | guide-overlay → Now playing; upnext-bar → Up next; rating-bug → Rating; episode-status-bug → New / repeat; content-advisory-card → Advisory; format-disclaimer-card → Formatted for your screen; capability-badge → CC · SAP · stereo |
| Pop-ups | channel-entry → Channel number; volume-indicator → Volume; timeshift-badge → Time shift; vcr-osd → VCR / time machine |
| Ticker | ticker-bar → Text ticker |

- `OVERLAY_LAYOUT_TARGETS` gains `group` and `short` fields. The long `label` stays for the layout tests
  and the plugin-facing list.
- **A dot** marks an element with a saved placement for the current picture shape. A small **CH n** tag
  marks one whose placement is this channel's own.
- **Hovering an item** outlines that element on the picture. **Clicking the picture** selects the element
  under the pointer, as now, and opens its group.
- `[` and `]` still step through elements, now in list order.

### 4.3 Scope

- **Where an element can be per channel** (the logo, the ticker, and any target added to
  `PER_CHANNEL_OVERLAY_TARGET_IDS` later), the inspector shows a two-way switch "This channel / All
  channels". Today the editor picks the store from how it was opened; the switch makes the choice
  visible and changeable.
- **Switching to "This channel"** copies the current placement as the channel's starting point.
  Switching back asks before dropping the channel's own placement.
- **Elements that are only box-wide** show "All channels" as plain text, not a disabled switch.

### 4.4 The "More" drawer

Folded by default; the open or folded state is remembered (in the existing `loadUi` store):
- **Picture shape it is saved for**: aspect, window, resolution and "Follow what is playing". While
  following, the three selects are replaced by one line, "Saving for 16:9 · native (what's playing)",
  instead of three greyed controls.
- **Snap**: grid size and nudge step.
- **Guides**: grid, TV safe areas, both or off; "Show other elements".
- **Preview on**: the real picture, full screen, 4:3, 2.35:1 or 1.85:1.
- **Same for all shapes**.

### 4.5 Saving, undo and keys

- **One Save** at the bottom right of the panel and one **Cancel** at the bottom left (✕ in the title
  does the same as Cancel). The head's APPLY chip goes.
- **Undo and redo** stay as Ctrl+Z and Ctrl+Y, and as two small icon buttons in the title bar.
- **The keyboard help** moves into a `?` popover, laid out as two columns of keys and what each does. The
  first time the editor opens on a device, the popover shows by itself once.
- **H** (hide the panel and guides) and **B** (hold to see the original) stay.

### 4.6 What does not change

- **Stored data**: `display.logoBugProfiles`, `ch.logoBugProfiles`, `display.overlayLayouts`,
  `ch.tickerLayout`, one profile per picture shape and resolution.
- **The stage**: grid, safe areas, selection handles, readout tag, gap lines, snapping and alignment
  guides.
- **Class names.** `.logobug-live-*` stays (CLAUDE.md; `tests/ui/verify-overlay-layout-editor.mjs` uses
  83 of them, and `setup/overlay-editor.js` shares them). New parts get new `.logobug-live-*` names; old
  ones that disappear (the head row, `logobug-live-chip-apply`) are dropped from the tests in the same
  change.
- **Entry points**: the O key, the LIVE EDITOR buttons, and the per-channel ticker entry
  (`perChannelOverlay`).
- **Rule for new elements.** "Everything drawn on a channel is placeable" (CLAUDE.md): a new element is an
  `OVERLAY_LAYOUT_TARGETS` entry, now with a `group`, plus its `SAMPLE_TEXT`.

### 4.7 Remote and TV mode

The editor has no D-pad handling today, which fits the intended use: set up at the PC, watch from the
couch. This doc keeps it that way, but the side panel is built as nav zones (list, inspector, footer) so
a later change can call `registerTvModal` without another rebuild.

## 5. Both layouts

- **Logic and markup are shared** (doc 13 §1): the same cards, index, strip and side panel in legacy and
  cable-guide. CSS forks under `html[data-ui="cable-guide"]` in `renderer/css/cable-guide.css`.
- **The cable-guide setup screen** has fixed header and row metrics (doc 13, "CG setup header spacing"
  note). Cards become its section headings, and the "differs" strip becomes a plain row list. Every new
  cable-guide screen is checked side by side with the reference screenshots before it is called done.
- **The overlay editor draws over live TV** in both layouts and is not part of the reference screens. It
  uses the app's own tokens (doc 04).

## 6. Constraints

- **Ids stay**: setting ids, control ids, `data-tab` and `data-subtab` ids, stored sub-tab ids, config
  paths (doc 03 §8). The only new sub-tab id is `adpresets`.
- **Desktop keys stay byte-for-byte** (doc 01 §10). The editor's keys are unchanged.
- **Every edit stays a command**: `dispatch` for the box, `commitOwnerFields` for channels and blocks
  (CLAUDE.md, "Commands"). Nothing here adds a mutation path.
- **The registry test grows**: every entry with a `home` that has cards has a `card`, and every card id is
  declared once per home. Static rows in `index.html` move inside their card's panel; ids and labels are
  unchanged, so the row-matching test keeps passing.
- **Performance**: building a channel's BREAKS sub-page renders only its own sub-page (lazy), as the
  sectioned page does now. `overridesOn()` walks channels × blocks × entries for one home; at 100
  channels and 30 entries that is a few thousand `readPath` calls, fine without a cache.

## 7. Build order

Each step ships on its own, with `npm test` and `npm run lint` clean and its live check passing.

1. **Registry `card` keys and `overridesOn()`**, with unit tests. No UI change.
2. **Cards and the index on Breaks › Ad breaks**, and the presets editor moved to `adpresets`. Then the
   same on Station breaks, End credits and Fit.
3. **The "Channels that differ" strip** on the four Breaks pages.
4. **A channel's BREAKS tab rebuilt from `home` and `card`**, plus the filter. END CREDITS moves onto
   `OverrideRow`.
5. **The block SETTINGS panel** replaces ADS, STATION ID and FIT & CREDITS.
6. **The overlay editor side panel**: list, inspector, drawer, one Save, keys popover. Then the scope
   switch.
7. **Cards on Picture, Guide, Remote & keys and Screen.**
8. **Docs**: README's setup section, the site's feature pages that name setup paths (`site/src/pages/
   features/*.jsx`), the wiki, and HELP › What's New when it ships.

## 8. How it is checked

- **Unit**: `tests/settings-registry.test.js` (cards declared, every carded home complete),
  `overridesOn()` against a fixture with channel and block overrides.
- **Live** (`tests/ui/`, through `run-ui-tests.ps1 -UserDataSource …`): one driver per build step, plus a
  task driver that performs T1–T8 by clicking only, with no search and no direct `S.config` writes, and
  fails any task that takes more than its step count. Screenshots of every rebuilt page in both layouts,
  compared with the reference screens for cable-guide.
- **The overlay editor's existing suite** (`verify-overlay-layout-editor.mjs`) keeps passing, with its
  selectors updated in the same change.

## 9. Changes to doc 14

- **§4 "a home holds at most two cards of eight rows; longer ones split into sub-pages"** becomes
  "longer ones split into cards with an index"; sub-tabs per section stay at seven or fewer.
- **§4's Breaks › Cadence** is renamed **Ad breaks**, and the presets editor gets its own sub-tab.
- **§4's "Channels that differ"** is specified in §3.4 here.

## 10. New programming options

Candidates found by checking what the box already does (2026-12-02): order is only `shuffle: true/false`;
block modes are loop, daily and weekly, with daily and weekly only on date-range blocks;
`startRule: 'thanksgiving'` is the only floating date; pool entries have no date window; station IDs and
trivia are tied to the clock only; fit fills spare time only with ads or placeholders.

Every option below follows the same rules as everything else:
- **It is a registry entry** with a home and card from §3, channel and block overrides where marked, and a
  TV item where a remote can step it.
- **It keeps the schedule a pure function of `(channel, timestamp)`** (CLAUDE.md, "The one invariant"):
  no playback log, nothing counted at runtime. Each row says how.
- **It is off, or equal to today's behaviour, by default**, so no existing lineup changes when it lands.

### Tier 1: the shape of the schedule

| Option | Values | Home › card | Overrides | How it stays pure |
|---|---|---|---|---|
| **Play order** (replaces the shuffle switch) | In order · Shuffle · Shuffle, no repeat across loops · Shows in rotation, episodes in order · Seasons in order, episodes shuffled | Content › Order (a channel page) | channel, block | Each loop's order is a seeded shuffle of the loop number (as today). "No repeat across loops" re-seeds when a loop would open with the previous loop's last file. Rotation interleaves shows by `facets`/folder, each show's queue in order. `shuffle: true` migrates to "Shuffle". |
| **Air one episode per day** (stripping) | Off · On | Schedule › block card | block | Lets a day-of-week block use the existing daily and weekly modes: episode *n* airs on its *n*th matching day since the anchor, counted from the calendar, not from what aired. |
| **When a block starts** | Pick up its loop where the clock says · Start from its first show · Carry on where it last left off | Schedule › block card | block | "First show" anchors each window at the block's start (generalises `anchorToRange`). "Carry on" counts only the block's own airtime since its anchor, summed from the trigger's windows. |
| **Restart the lineup each day at** | Off · an hour (0–23) | Content › Order | channel, block | The loop's anchor is today's hour, the way `rangeAnchorMs` works for one-day blocks. |
| **Simulcast another channel** | Off · a channel number | Schedule › block card ("Carry CH n") | block | The block's source is `resolveActiveSource(otherChannel, t)`. A loop of two channels carrying each other is refused when saving. |
| **More floating dates** | Thanksgiving (today) · Easter · Memorial Day · Labor Day · Mother's Day · Father's Day · Halloween week · first/last *weekday* of a month | Schedule › date-range block | block | Each is a pure date function next to the Thanksgiving one in `core/schedule.js`. |

### Tier 2: breaks

| Option | Values | Home › card | Overrides | How it stays pure |
|---|---|---|---|---|
| **Break length** | Count of commercials (today) · Fill about *n* seconds | Breaks › Ad breaks › How often | channel, block | `buildPod` picks seeded spots until the next one would pass the target. In the plan, the pod length is fixed per loop place, as now. |
| **Ad minutes per hour, at most** | Off · 2–20 min | Breaks › Ad breaks › How often | channel, block | A plan-time cap: pods are trimmed in file order once a program hour reaches the cap. The `era` packs can set it ('80s about 9 min, today about 14). |
| **First break no earlier than** | 0–20 min into a show | Breaks › Ad breaks › Where breaks go | channel, block | A plan-time rule next to `breakEdgeSeconds`: cold opens stay whole. |
| **Station IDs air** | On the clock (today) · Between programs only | Breaks › Station breaks › Station IDs & trivia | channel, block | "Between programs" puts the ID in the plan at file boundaries, like the up-next ident, so it takes schedule time instead of covering the show. |
| **Trivia cards air** | On the clock (today) · Between programs only · In breaks only | same card | channel, block | As above; "in breaks" makes a trivia card one spot of a pod. |
| **Seasonal ads** | Each pool entry: Any time (today) · between two dates · a named holiday | Breaks › Bumper & ad pool (entry editor) | — | `poolFor` filters by the break's own instant; in the plan, by the airing instant at `plannedSegments` time, the same way spot variety is chosen. |

### Tier 3: filling and the overnight

| Option | Values | Home › card | Overrides | How it stays pure |
|---|---|---|---|---|
| **Fill spare fitted time with** | Ads (today) · Placeholders (today) · Shorts from a folder · Music videos from a folder | Breaks › Fit › Breaks in fitted slots | channel, block | Fillers are picked like pool spots: seeded by loop place, laid in until the gap is shorter than the shortest filler; the rest becomes a black hold. |
| **Overnight** | Off · Sign off (today's broadcast hours) · Test pattern · Infomercials (a pool type) · Simulcast CH *n* | Schedule › Broadcast hours | channel | A night block made from the existing pieces: broadcast hours' window, the test pattern, the simulcast source above. |
| **Rerun label** | Off · Mark a program "REPEAT" after its first airing this season | On screen › Program cards | channel | "First airing" is the first loop that contains the file after the season start date, computed from the anchor; no history. |

### Not proposed

- **"Don't repeat an episode for N days"** needs to know what aired, which breaks the pure schedule. "No
  repeat across loops" (Tier 1) gives most of it.
- **Ads by viewer** (a household profile's own ads) would make two TVs disagree about the same instant.
- **Per-channel overlay positions for every card** is Q4 below, not a programming option.

### Where they go in the build order

They land after the restructure (§7), so each one goes into its final page and card once, not twice.
Tier 1's play order and stripping come first: they change what airs, not only how breaks look. Each
option is its own change with unit tests on its resolver and a live check, as in §8.

## 11. Open questions

- **Q1.** The on-this-page index in the cable-guide layout: a left-hand menu like the reference setup
  screens, or no index there at all? Needs the reference screenshots checked.
- **Q2.** Should the block SETTINGS panel open in place under the block card (as panels do now) or as a
  side sheet over the block list, so the list stays visible?
- **Q3.** Does the overlay editor's side panel default to the right edge, matching the logo's usual
  corner, or remember the last edge used (as the top and bottom dock does today)?
- **Q4.** Should the per-channel scope switch extend to the program cards (a channel whose rating card
  sits elsewhere)? It is a stored-data change (`ch.overlayLayouts`), so it is left out unless asked for.
