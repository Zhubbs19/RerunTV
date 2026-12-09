# 19 — Station personality: eras that program, holiday takeovers, affiliates and sign-off

Status: plan, 2026-12-02. Nothing built. Builds on doc 18 (cards, per-channel and per-block settings,
play order, carrying a channel, seasonal ads, station IDs between programs), doc 10 (eras), doc 08
(channel presets) and doc 02 (ON AIR). Nine ideas that the doc 18 work made cheap, each with the settings
that make it configurable.

**See doc 20** (programming like a real station): its build plan folds in this doc's order, and §14 here
(breaks filled to the second, ad weights) is its phase 1.

## 1. Rules every idea follows

- **A setting is a registry entry first** (`core/settings-registry.js`): label, help, type, range or
  choices, default, home page and card, `override` for channels and blocks where it makes sense, and a
  `tv` item where a remote can step it. A static row in `index.html` for box-wide values, or a
  `rendered` row built from the registry.
- **The schedule stays a pure function of (channel, timestamp).** Anything that decides what airs is
  computed in `core/` from config and the instant, read through `settingFor` for the channel and block
  airing (`airingSetting`). No playback log, nothing counted at runtime.
- **Off by default, or equal to today.** Turning a new feature on is a choice; no lineup changes when
  this ships.
- **Every edit is a command** (`dispatch`, `commitInPlace`, `commitOwnerFields`, `commitConfigPatch` for
  the one-click bundles), so undo works and paired TVs follow.
- **Both layouts, both input modes.** New setup UI uses the doc 18 cards and override rows; cable-guide
  screens are checked against the reference screens; anything a remote should reach has a TV item.
- **Everything drawn on a channel is placeable** (CLAUDE.md): a new on-screen element is an
  `OVERLAY_LAYOUT_TARGETS` entry with a group, short name and sample text.
- **Names stay generic.** No network, show or brand names in presets, sample text or help (the commit
  scrub rule).

## 2. Era presets that set programming too

**What:** picking "1985 station" today changes the picture (theme, CRT, resolution, clock). It also
sets the programming that era had: ad load, break length, station IDs between programs, ad variety and
card positions.

**How:** extend `display/eras.js`. Each era gains a `programming` block next to `presentation`, applied
and cleared with the same override tracking (`applyEra`/`clearEra`/`noteEraOverride`), so a hand-edit
after applying stays a box-level exception and clearing restores every value.

| Era field (new) | Registry setting it writes | 1970s | 1980s | 1994 | 2000s | 2016 |
|---|---|---|---|---|---|---|
| `adMinutesPerHour` | `commercials-ad-cap` | 8 | 9 | 11 | 14 | 16 |
| `breakSeconds` | `commercials-break-seconds` | 60 | 90 | 120 | 150 | 180 |
| `stationIdTiming` | `stationid-timing` | between | between | clock | clock | clock |
| `adVariety` | `commercials-ad-variety` | off | same | same | shorter | shorter |
| `firstBreakMinutes` | `commercials-first-break` | 0 | 0 | 5 | 8 | 10 |
| `cardLayout` | overlay layout set (below) | none | classic | classic | lower | lower |

**Settings**

| id | Label | Type, choices | Default | Home › card | Overrides | TV |
|---|---|---|---|---|---|---|
| `era-programming` | Eras set programming too | switch | off | Guide & time machine › Theme › Era | — | ERA PROGRAMMING |
| `era-layout` | Eras move the on-screen cards | switch | off | same | — | — |
| `channel-era-programming` | This channel's era sets its programming | choice: follow the box / on / off | follow | a channel's LOOK › IDENTITY | channel | — |

- **Era programming is channel-specific** (Q1, decided). Each channel turns it on or off for itself
  with `channel-era-programming`; the box switch `era-programming` is only what "follow the box" means.
  One channel can run 1985 ad loads while the channel next to it keeps the box's own values.
- **A channel that pins an era** (`buildChannelIdentityPanel`, today presentation only) and has era
  programming on gets that era's programming values as a layer between its own settings and the box's.
  A channel with no pinned era and the box switch on reads the box's era. `settingFor` gains an optional
  era layer: block, channel, the channel's pinned era, box, default. The era values come from a pure
  lookup the registry is handed at boot (`setEraLookup(getEra)`), so the registry stays DOM-free.
- **Card layout sets** are named groups of `overlayLayouts` profiles shipped with each era ("classic":
  cards in the corners; "lower": a lower-third band). Applying one copies profiles into the box layout
  only where the box has none of its own; the editor shows them as "set by era".

**Built (2026-12-09, doc 20 phase 10).** Each built-in era has a `programming` block (the table above, minus
the card layout); `ERA_PROGRAMMING_FIELDS` (display/eras.js) maps each field to its setting. The registry's
`SETTING_LAYERS` gains an `era` layer between the box's daypart value and the box's own: with an era applied and
era programming on, those five settings read the era. One setting does both switches: `era-programming`
(Guide & time machine › Theme › Era, box switch, off) with a channel override (follow the box / on / off) on the
channel's BREAKS page, so a channel needs no era of its own and reads the box's applied era. The ERA panel says
what the era programs; the TV menu has ERA PROGRAMMING. Not built: per-channel pinned eras, era card layout
sets (`era-layout`), and the weekday-afternoon preset (§4).

**Tests:** apply, hand-edit, clear round-trips for the programming fields; a pinned-era channel reads its
era's ad cap through `settingFor`; the era layer loses to a channel's own value; a channel set to "off"
reads box values while the box switch is on, and a channel set to "on" reads its era while the box switch is off.

## 3. Holiday takeovers

**What:** a date-range block that starts on a moving holiday (Easter, Thanksgiving, …) can take over the
whole channel for its days: its own seasonal ads, station ID look, bumper wording and fitting.

**Already possible:** a block's own station ID look, generated bumpers, fit and breaks (doc 18). **New:**

| id | Label | Type, choices | Default | Home › card | Overrides | TV |
|---|---|---|---|---|---|---|
| `block-ad-season` | Seasonal ads during this block | choice: like the rest of the year / in-season ads first / only in-season ads | like the rest of the year | block SETTINGS › Ad breaks › Which ads | block | — |
| pool entry `season.rule = 'block:<id>'` | When it airs: "while <block> airs" | pool editor choice | — | Bumper & ad pool › entry | — | — |

- **In-season first and in-season only:** `inSeason()` (`core/interstitials.js`) learns a mode. With
  "first", the plan's base picks prefer entries whose season covers the block's dates; with "only",
  entries with no season are left out while the block airs (a break with nothing left is skipped).
- **"While a block airs"** seasons follow the block's own dates every year, so a Thanksgiving ad needs no
  dates of its own: `entryAirsOn(entry, atMs, ch)` checks `matchesTrigger(atMs, block)`.
- **MAKE IT A HOLIDAY TAKEOVER**, a button in a date-range block's SETTINGS panel, sets a bundle in one
  undoable step (`commitConfigPatch`): in-season ads first, the generated station ID look "Holiday"
  (a new `IDENT_LOOKS` entry), bumper wording "{channel} HOLIDAY MARATHON CONTINUES", promos every
  break, and the block's start mode "Start from its first show". Every field stays editable afterwards.

**Tests:** a "while block airs" entry is in season inside the block and out of it the day after; "only
in-season" leaves year-round ads out of the block's planned breaks; the takeover button's bundle is one
undo step.

**Built (2026-12-09, doc 20 phase 11).** `block-ad-season` is a block-only registry row (its SETTINGS › ORDER
page, card "Seasonal ads"). `inSeason(list, atMs, ch, block)` keeps only in-season seasonal entries for "only",
and prefers them for "first" when any is in season; a plan (no instant) judges seasons on `blockSeasonProbe(block)`,
the block's first day in a fixed year so the plan is the same every pass, and `plannedSegments` re-checks at airing
time (never swapping a year-round ad in under "only", preferring seasonal ones under "first"). A pool entry's
season `{ rule: 'block:<id>' }` ("WHILE <BLOCK> AIRS" in the pool editor's WHEN IT AIRS, listing the entry's
channel's date-range blocks, or every channel's for an entry on any channel) is in season when
`matchesTrigger(atMs, block)`; `entryAirsOn(entry, atMs, ch)` finds the block on the channel asked about, else
the entry's own. MAKE IT A HOLIDAY TAKEOVER is at the top of a date-range block's SETTINGS
(`applyHolidayTakeover`, `core/station-ident.js`, one `commitOwnerFields` step): `takeover: true`, in-season ads
first, the new Holiday `IDENT_LOOKS` entry, bump-out "{channel} HOLIDAY MARATHON CONTINUES", a promo in every
break, start mode "first". On a gridded channel `takeover: true` also makes the block win over the grid
(doc 20 C9). Tests: `tests/holiday-takeover.test.js`; live: `tests/ui/verify-takeover.mjs`.

## 4. Syndication-style weekday afternoons

**What:** a preset that builds a weekday afternoon of stripped reruns: several shows, one episode per day
each, back to back in half-hour slots, fitted to the half hour, the lineup restarting every morning.

**How:** a new built-in template in `library/channel-builder.js` (`weekday-afternoon`), plus what the
template schema needs to express it.

| Template field (new) | Meaning |
|---|---|
| `programming[].block.mode` | `'daily'` on a weekday block: one episode per day (doc 18) |
| `programming[].block.startMode` | `'first'` or `'continue'` |
| `programming[].block.playOrder` | as in Play order |
| `channel.restartHour`, `channel.programFit` | the daily restart and fit to time slots |
| `slots[].perShow` | a slot fills one block per matched show (folder), in order |

**Preset form options** (LIBRARY › PRESETS, the existing apply flow):

| Option | Choices | Default |
|---|---|---|
| Shows | 2–8 | 4 |
| Starts at | an hour | 3 PM |
| Each show airs | one episode per day / a loop | one episode per day |
| Fit to the half hour | on / off | on |
| Weekends | the same / off the air / the channel's own lineup | the channel's own lineup |

Compiling is pure (`compilePreset`); the preview shows the first week's grid before applying.

**Tests:** the compiled channel has one stripped block per show in consecutive slots; Monday shows
episode n+5 of what the previous Monday showed; the allow-list still drops unknown fields.

## 5. A network and its affiliates

**What:** one channel is the network; others are its affiliates. They carry the network for some
dayparts (prime time, late night, overnight) and keep their own station IDs, logo, and optionally their
own ads.

**Already possible:** a block can carry another channel, and so can overnight hours (doc 18). **New:**

| id | Label | Type, choices | Default | Home › card | Overrides | TV |
|---|---|---|---|---|---|---|
| `carry-ads` | While carrying another channel, ads come from | choice: that channel / this channel's own pool | that channel | a channel's BREAKS › Ad breaks › Which ads | channel, block | CARRIED ADS |
| `carry-ids` | While carrying, station IDs are | choice: this channel's / the carried channel's | this channel's | BREAKS › Station breaks › Station IDs & trivia | channel, block | — |
| `carry-logo` | While carrying, the logo is | choice: this channel's / the carried channel's | this channel's | LOOK › LOGO | channel, block | — |

- **Local ads in a carried break:** the carried plan keeps its break lengths, so the network's schedule
  doesn't move. Each carried break is refilled from this channel's own pool to the second with §14's
  solver (Q2, decided), so the network's schedule stays put. Any remainder is filled as §14 says.
- **AFFILIATE SETUP** (Channel tools on the affiliate): pick the network and which dayparts to carry
  (prime time 8–11, late night 11:30–1, overnight after sign-off, a custom range). It creates the carry
  blocks or overnight carry in one undoable step. On the network's page, a line lists its affiliates.

**Tests:** a carried break re-picked from the local pool keeps its length and the network's next show
starts on time; local station IDs run over carried programs.

**Built (2026-12-09):** the three settings above (registry rows; `carry-ads` in BREAKS › Presets › Which ads,
`carry-ids` in Station breaks, `carry-logo` in On Screen › Logo, each with channel and block overrides).
`resolveBreakAt` hands a carried source's break to `carriedBreak` (`core/interstitials.js`): with the network's
IDs chosen, this channel's own ID gives way to the network's at the same instant; with this channel's own ads,
`localizeCarriedPod` refills each run of commercials in the pod with `fillToLength` from this channel's pool,
seeded by the run's start, so every lookup inside the break agrees and the run ends where the network's did (a
remainder the ads can't make is a generated promo of that length). The logo bug follows `logoOwnerAt`
(`playback/broadcast-fx.js`), rechecked each time content starts. CHANNEL TOOLS › "Carry a network (affiliate
setup)…" picks the network, hours (any range, past midnight too) and days, and whose ads, IDs and logo, and
adds the carry block with those settings as one undo step (`carryBlock`, `library/channel-builder.js`). Its
WHEN picks a daypart (prime time, late night: `daypartCarryHours` reads the channel's dayparts, each start rounded
up to the hour because triggers run on the hour, so late night is 12–2), overnight, or hours you choose. Overnight
sets the channel's off-the-air carry (`broadcastHours.offAir: 'simulcast'`, turning broadcast hours on at 6 AM–2 AM
when they were off) and the three settings at the channel level, since overnight has no block. The network's
OVERVIEW lists its AFFILIATES (`affiliatesOf`: carry blocks and overnight carries), each with when and an OPEN
button. Tests: `tests/affiliates.test.js`; live: `tests/ui/verify-affiliates.mjs`.

## 6. Channel identity bundles

**What:** save a channel's whole look as one file, apply it to other channels, or copy it across a
selection.

**How:** `library/channel-package.js` already exports a channel with its flows, presets and pool. A
second kind, `kind: 'identity'`, carries the look only.

| Included (each a checkbox when exporting) | Fields |
|---|---|
| Logo and card positions | `logoBugProfiles`, `overlayLayouts`, `tickerLayout` |
| Station ID look | `stationIdAuto`, generated bumper and promo wording |
| Identity | `broadcastIdentity`, colour, icon. Call letters are left out by default (Q4, decided): applying a bundle asks for this channel's letters, prefilled from the channel's name, and warns if another channel already uses them |
| Break settings | every `override.channel` value on the four Breaks pages |
| Order and timing | `playOrder`, `restartHour` |

**Where:** Channel tools › EXPORT LOOK…, APPLY A LOOK…, and the channel list's selection bar ›
COPY LOOK FROM CH n. An apply previews what changes (`diffSchedules` when break settings are included),
then commits one labelled patch. Media paths are never included.

**Tests:** export then apply to a blank channel reproduces every included field; unchecked groups are left
alone; a package with paths in it is rejected (`normalizeChannelPackage`).

**Built (2026-12-09, doc 20 phase 11)** in `library/channel-package.js`: `buildIdentityBundle(ch, groups)`
(`kind: 'reruntv-identity'`, groups in `IDENTITY_GROUPS`), `normalizeIdentityBundle` (refuses a path anywhere, an
unknown field, or a setting with no channel override) and `applyIdentityBundle(ch, bundle, { callLetters })`, which
makes the channel's own settings in each carried group exactly the bundle's and says what changed. A field holding
a media path (a custom icon file) is left out when the bundle is built. CHANNEL TOOLS has Export this channel's
look… (a checkbox per group), Apply a look… and Copy the look from another channel…; applying asks for this
channel's call letters (prefilled, warning when another channel has them), lists what changes, and commits one
labelled patch. Not built: COPY LOOK FROM on the multi-select bar, and a schedule diff in the preview.

## 7. A simpler TV menu for overrides

**What:** from the couch, see which channels differ from the box and put one back to the box defaults.

**TV menu items** (`tv/setup.js`):
- **SETUP › BREAKS › CHANNELS THAT DIFFER**: a list from `overridesOn()` across the Breaks pages
  ("CH 6 · 3 BREAK SETTINGS"). OK on a row opens that channel's submenu.
- **A channel's submenu** gains **BREAKS: 3 OWN SETTINGS** (OK lists them, each steppable where it has a
  `tv` item) and **USE THE BOX'S BREAK SETTINGS**, with a confirm that names what goes.
- **A new command, `channel.clearOverrides`** (`core/commands.js`), takes a channel and a list of homes,
  removes those override keys, and returns the inverse, so it is one undo step on any device and allowed
  for remote clients. The setup screen's channel BREAKS tab gets the same action as a button.

No new settings.

**Tests:** `channel.clearOverrides` removes exactly the override keys for the homes given and undoes in
place; the TV list matches `overridesOn()`.

**Built (2026-12-09, doc 20 phase 11).** The command is G2's `owner.clearSettings` with `homes: BREAK_HOMES`
(every page under Breaks); `breakOverrides(ch)` (core/settings-registry.js) is the list. TV menu: SETUP › BREAKS ›
CHANNELS THAT DIFFER lists each channel with its count; a channel's list (also BREAKS: n OWN SETTINGS on its
SETUP submenu) shows each own value, OK puts that one back to the box's, and USE THE BOX'S BREAK SETTINGS asks
on a confirm level naming what goes. A channel's BREAKS tab has the same button with a confirm dialog. Each own
setting isn't steppable from the list yet.

## 8. Schedule previews that show the new rules

**What:** ON AIR's week view (`setup/onair.js`) shows where the lineup restarts, the shuffled order of
any day, a stripped block's episode for the day, and which blocks carry another channel.

| id | Label | Type | Default | Home › card |
|---|---|---|---|---|
| `onair-markers` | Show restarts and carried channels on ON AIR | switch | on | a channel's Schedule › ON AIR (a toggle in its header) |

- **Restart lines** at the restart hour each day; a "new order" badge when Play order is shuffled.
- **Stripped blocks** label each day's program "EP 5 of 22".
- **Carry blocks** are drawn in the carried channel's colour with "CARRIES CH 9".
- **Any day**: the week view already walks the pure schedule; a day picker reaches next month without
  scrolling. Nothing new is stored.

**Tests:** `queryDay` returns restart and carry markers for a fixture; a shuffled day's titles match
`resolveActiveSource` at the same instants.

## 9. A sign-off sequence

**What:** instead of a single card, the broadcast day ends the way stations did: a closing message, an
anthem from the user's own pool, then the test pattern with a tone, then what the channel does overnight
(test pattern, carry another channel, or off). Sign-on runs the same in reverse before the first show.

| id | Label | Type, choices | Default | Home › card | Overrides | TV |
|---|---|---|---|---|---|---|
| `signoff-style` | Sign-off | choice: a card (today) / the classic sequence / a goodnight card, then overnight | a card | BREAKS › Station breaks › new card "Sign-off & sign-on" | channel | SIGN-OFF |
| `signoff-message` | Closing message | text, `{channel}` `{callsign}` `{community}` | THIS CONCLUDES OUR BROADCAST DAY | same | channel | — |
| `signoff-anthem` | Play an anthem from the pool | switch (pool type `anthem`) | on | same | channel | — |
| `signoff-pattern-minutes` | Test pattern before going dark | number 0–30 min | 5 | same | channel | — |
| `signoff-tone` | Tone over the test pattern | switch | on | same | channel | — |
| `signoff-tone-pitch` | Tone pitch | choice: 400 Hz / 1 kHz (classic) / 1.5 kHz / custom 100–4000 Hz | 1 kHz | same | channel | — |
| `signoff-tone-level` | Tone level | choice: quiet / medium / loud (−24 / −18 / −12 dBFS) | quiet | same | channel | — |
| `signon-style` | Sign-on | choice: a card (today) / the classic sequence | a card | same | channel | SIGN-ON |

- **The sequence is part of the schedule,** ending exactly at the broadcast day's end (like today's
  sign-off window, `windowEndingAt`), so the time machine and the guide see it. Its length is the sum of
  its parts: message (10 s), anthem (its file), pattern minutes.
- **New pool type `anthem`.** The closing message is drawn in the channel's generated station ID look, so
  it is placeable (it uses the `station-ident-spot` target).
- **The tone** is generated (a sine at the channel's pitch and level, default the classic 1 kHz at a
  quiet level) in `core/audio.js` and only plays while the pattern is up, under the channel's volume.
  The level is capped at −12 dBFS so a loud setting can't hurt speakers or ears (Q3, decided).

**Tests:** the sequence's segments end exactly at the boundary; with no anthem in the pool the step is
skipped and the rest close up; sign-on mirrors it after the start hour.

**Built (2026-12-09, doc 20 phase 11).** `signOffSequence(ch, block, boundary, 'signOff' | 'signOn')`
(core/interstitials.js) returns the parts in time (`phase` message, anthem, pattern, with `tone: { pitch, gain }`
on the pattern), or null for the card, so the default changes nothing. `resolveBreakAt` returns the part on the
air, and the boundary scan lists each part's start. The eight settings live on a new "Sign-off & sign-on" card on
BREAKS › STATION BREAKS (`signoff: true` rows), each with a channel override on its STATION BREAKS page; SIGN-OFF
and SIGN-ON are in the TV menu. New pool type `anthem`. Playback draws the message with `showSignOffMessage` in the
channel's generated station ID look (sign-on says GOOD MORNING. THIS IS {channel}), plays the anthem like any
bumper, and shows the test pattern with `startSignOffTone` (core/audio.js; capped at −12 dBFS, under the box's
volume), stopped when the break ends or the channel changes. Not built: a custom pitch, and the goodnight card's
own look. **Your own media, in order** (`'media'`, for both sign-off and sign-on): the channel's own Sign-off (Sign-on)
clips from the pool, by their ORDER IN SEQUENCE (`entry.sequenceOrder`, a pool editor field for those two types),
then the pool's order, back to back (`phase: 'clip'`), followed by the test pattern minutes (0 for none); with no
clips, the closing message stands in. Sign-on runs pattern first, then the clips in their order.

## 10. More "between programs" spots

**What:** station IDs and trivia can already air between programs. Network promos and generated up-next
bumpers ("COMING UP NEXT: {show}") can join them, in a set order.

| id | Label | Type, choices | Default | Home › card | Overrides | TV |
|---|---|---|---|---|---|---|
| `between-promo` | Network promos between programs | choice: off / every program / every 2nd / every 3rd | off | Station breaks › Network promos | channel, block | PROMOS BETWEEN SHOWS |
| `between-upnext` | Generated "coming up next" | switch | off | Station breaks › new card "Between programs" | channel, block | UP NEXT BETWEEN SHOWS |
| `between-upnext-text` | It says | text, `{show}` `{time}` `{channel}` | COMING UP NEXT: {show} | same | channel, block | — |
| `between-order` | Order between programs | choice: up next, ID, promo / ID, up next, promo / promo, ID, up next | up next, ID, promo | same | channel, block | — |

- **In the plan:** `planFile` already adds the station ID and trivia refs at a file's start; these join
  them in the chosen order. Each is real schedule time, so the next show waits. On a show that doesn't
  pause for breaks they sit over its first seconds, like station IDs.
- **"Every 2nd/3rd program"** counts the file's place in one pass of the loop (`i % n`), keeping the plan
  pass-independent.

**Tests:** a planned file starts with the spots in the chosen order and lengths; every-2nd places a promo
on alternate files; the overlay model shows them over the first seconds.

## 11. Build order

Step 0 is the backend groundwork in §12.1 (G1–G6). Each step ships on its own with unit tests, `npm test`, `npm run lint`, a live check through
`tests/ui/run-ui-tests.ps1`, and HELP › What's New when it reaches `deploy`.

1. **More between-programs spots** (§10): smallest, all in `planFile`.
2. **TV menu overrides** (§7) and `channel.clearOverrides`.
3. **Holiday takeovers** (§3): `inSeason` modes, "while a block airs", the takeover button.
4. **Sign-off sequence** (§9).
5. **Affiliates** (§5): local ads in carried breaks, affiliate setup.
6. **Identity bundles** (§6).
7. **Era programming** (§2): the era layer in `settingFor` touches every read, so it goes after the
   features it sets exist.
8. **Weekday afternoon preset** (§4): uses §2's eras for its ad load.
8a. **Breaks filled to the second** (§14) can go first of all, ahead of step 1: it only changes which ads
   a break picks, and §5 (affiliates) needs it.
9. **ON AIR markers** (§8).

## 12. Backend groundwork

Doc 18 added per-channel and per-block values for about 80 settings, three new source transforms and a
dozen plan steps, each wired in place. Doc 19 adds an era layer, bundles that copy many values at once,
and more plan steps. These reworks make that cheaper and safer. They change no behaviour on their own.

### 12.1 Before §11 step 1 (needed by several features)

| # | Rework | Why now | Where |
|---|---|---|---|
| G1 | **Override accessors in the registry**: `readOverride`, `writeOverride`, `listOverrides(owner, level, homes)`, `clearOverrides(owner, level, homes)`, pure | Bundles (§6), clear-to-box (§7), the takeover button (§3), affiliate setup (§5) and eras (§2) all read or write many override keys. Today `writeOverride` lives in `setup/override-row.js` and keys have five shapes (`podMin`, `stationIdCadence.x`, `programFit.x`, `creditsSpeedup.x`, `stationIdAuto.x`) | `core/settings-registry.js` |
| G2 | **Setting commands**: `owner.setSettings { channel, block?, values: { id: value } }` and `owner.clearSettings { channel, block?, homes }`, each value checked by `coerceSettingValue`, set-only (host replay-safe), refused for remote clients when the entry says `remote: false` | OverrideRow commits whole top-level fields (`commitOwnerFields(owner, ['programFit'])`), so undo stores the whole object and a LAN client can't change one channel setting safely. One command per bundle is one undo step. | `core/commands.js`, `main/config/host.js` |
| G3 | **A layered resolver with provenance**: `settingSource(id, where)` returns `{ value, layer }` with layer `block`, `channel`, `era`, `box` or `default`; the layer order is data (`SETTING_LAYERS`); `settingFor` stays as the value-only wrapper | The era layer (§2) becomes one row in the list. Override rows can say "Set by the 1985 era" instead of only "Box default"; Air Check can say why a break is 2 minutes long. | `core/settings-registry.js` |
| G4 | **An effective-settings memo** keyed on `S.configGeneration`, the channel object and the block object (WeakMaps), so each `(id, ch, block)` is resolved once per config change | `airingSetting` now runs inside the hottest loops (`nextCandidateBoundary`, `buildPod`, `planFile`, `breakAtSource`), and the era layer adds a lookup to each. Same invalidation rule as every other cache (CLAUDE.md, "Config mutation"). | `core/interstitials.js` beside `airingSetting` |
| G5 | **Reference integrity in one table**: `CHANNEL_REFS` lists every number-keyed reference (pool affinity, preset and flow channels, PIN locks, preemption windows, `block.simulcast`, `broadcastHours.offAirChannel`, and later the affiliate's network). Renumber, swap and remove all use it; bundles strip it; CHECK CHANNELS lists dangling ones (a block carrying a deleted channel) | Found while planning this: renumbering didn't carry `block.simulcast` or `offAirChannel` (fixed 2026-12-02 in `remapChannelRefs`, with a test). A table stops the next new reference from being missed. | `core/commands.js`, `setup/channel-health` |
| G6 | **The plan as a pipeline**: `planFile` becomes an ordered list of *contributors* (cadence pods, flow steps, forced roll, up-next ident, between-program spots) that each add refs at positions, then *shapers* (first-break minimum, edge snap, the hourly cap, local re-picks for affiliates) that adjust them | It has grown to about ten inline steps in a fixed order. §10's order setting, §3's season modes and §5's local ads are each one entry in the list, and each step can be tested alone. Output stays identical (a golden test over the existing fixtures). | `core/interstitials.js` |

### 12.2 Alongside the features (cheaper with, fine without)

| # | Rework | Why |
|---|---|---|
| G7 | **Config indexes keyed on the generation**: channel by number, block by id, pool by type (then by channel affinity), with season predicates compiled once | `poolFor` filters the whole pool on every call, and seasons add date maths per entry; carry looks channels up by scanning. |
| G8 | **A table of generated spots**: `GENERATED_KINDS` (`in`, `out`, `promo`, `ident`, and next `upnext`, `signoff`, `goodnight`) with each kind's length setting, what it draws and its overlay target | Playback and `buildPod` branch on `entry.kind` in several places; §9 and §10 would add more branches. |
| G9 | **Pool filters as a list**: `poolFor(type, ctx)` with composable filters (affinity, tags, timing, season, block season mode, local or carried) | The argument list is already six long, and §3 and §5 each add a rule. |
| G10 | **A schema version and append-only migrations** for channel fields, like `MIGRATIONS` in `main/util/db.js` | The shuffle migration sits inline in `normalizeChannel`; eras, bundles and carry fields will need more. A version number also lets an older build refuse a newer config cleanly. |
| G11 | **Test groundwork**: one shared fixture builder (channel, blocks, pool, config) and invariant tests over random configs: `resolveBreakAt`, `nextBreakStart` and `breakEntriesInWindow` agree; plan lengths are the same every pass; carry never loops; renumbering keeps every reference | Each test file repeats the same setup. With this many interacting options, invariants catch combinations no hand-written case covers. |

### 12.3 Later (large, worth planning separately)

| # | Rework | What it buys |
|---|---|---|
| G12 | **Source spans per day**: each channel's day as a cached list of `{ from, to, source }` built once per config change, and `resolveActiveSource` a lookup into it. Restarts, carries, stripped episodes and block starts become span edges with markers. | The guide, ON AIR, break search and boundary scans stop re-resolving the same source thousands of times. §8's markers come straight from the span markers. `nextSourceBoundary` becomes exact instead of an hourly scan. |
| G13 | **A schedule engine with explicit context**: the `core/` resolvers take `{ config, generation }` instead of reading `S`, with today's `S`-bound functions kept as thin wrappers | Week-long queries can run in a worker without freezing setup. The LAN companion's guide can be answered from the main process. Previews (a proposed edit, a bundle, "what would 1985 do") can run on a copy of the config side by side. Tests stop needing to set `S.config`. |

### 12.4 Built (2026-12-03, doc 20 phase 0)

G1–G7, G10 and G11 are built. Nothing they touch changes what airs: a dump of plans and break
lookups over 120 generated configs is byte-identical before and after.
- **G1, G3:** in `core/settings-registry.js`.
- **G2:** `owner.setSettings` and `owner.clearSettings` in `core/commands.js`, with `commandRemoteDenial`
  read by the host.
- **G4:** the `airingSetting` memo in `core/interstitials.js`.
- **G5:** `CHANNEL_REFS` and `danglingChannelRefs`, listed by CHECK CHANNELS.
- **G6:** `PLAN_CONTRIBUTORS`, `PLAN_POSITION_SHAPERS` and `PLAN_SHAPERS`.
- **G7:** `core/config-index.js`. Season predicates aren't compiled yet; that waits for §3.
- **G10:** `CHANNEL_MIGRATIONS` and config schema v2.
- **G11:** `tests/helpers/schedule-fixtures.js` and `tests/schedule-groundwork.test.js`.

### 12.5 Order

G1–G6 come first as §11's step 0, with G5's table landing before §5 (affiliates). G7–G11 go in with
whichever feature first needs them: G8 with §9 or §10, G9 with §3. G12 and G13 each get a doc of their own.

## 13. Decisions (formerly open questions)

All answered by 2026-12-03.


- **Q1. Decided (2026-12-03): channel-specific.** Era programming is set per channel (§2's
  `channel-era-programming`), using the era that channel pins. The box switch is only the value that
  channels left on "follow the box" use.
- **Q2. Decided (2026-12-03): fill to the same length, by computation.** The local ads are chosen from
  the channel's own pool so their lengths add up to the carried break, and the same solver becomes an
  option for every break on every channel (§14). The network's schedule never moves.
- **Q3. Decided (2026-12-03): configurable.** Pitch and level settings per channel, defaulting to the
  classic 1 kHz at a quiet level (§9).
- **Q4. Decided (2026-12-03): left out, asked per channel.** A bundle never carries call letters by
  default; applying one prompts for them and warns on a duplicate (§6).

## 14. Breaks filled to the second

**What:** every break is filled by computing which ads from the channel's own pool add up to its length,
instead of picking ads at random until the next one doesn't fit. Shows then land on the schedule
exactly. The same computation reaches the end credits of a movie whose credits start is known, so the
credits take up the last few seconds instead of the program being sped up or a filler card airing.

**Today:** `buildFitPod` (`core/interstitials.js`) picks seeded random ads while they fit, then fills what
is left with a placeholder card ("WE'LL BE RIGHT BACK") or black. `buildPod` on a channel that isn't
fitted does the same against the pod length and leaves the remainder as a short gap. `planFit`
(`core/fit.js`) chooses the break time first and never asks whether the pool can fill it.

**How:**

- **A pure solver, `core/ad-fill.js`.** `fillToLength(candidates, targetS, { seed, toleranceS, maxSpots,
  allowRepeat })` returns the ads to air, in order, and the seconds left over.
  - Lengths are rounded to the half second, so it is a bounded subset sum. The reachability table is
    built **once per pool** (per channel, block and tag set, cached on `S.configGeneration`), not once per
    break: a 4-minute ceiling with 300 spots is about 144,000 steps, once.
  - Variety comes from the walk back through the table: at each step the seed picks among the spots that
    still reach the target. So the combination changes from break to break, stays the same every time
    that break is computed (time machine, guide, tune-in), and a week-long guide query does no new
    table work.
  - **Odd lengths don't take over.** A pool of 30 s spots plus one 20 s spot can only hit some lengths
    with the 20 s spot, so it would air in nearly every break. Each spot carries a weight, lower the more
    breaks in the same hour (by clock, so it stays pure) could use it, and the walk prefers higher
    weights. When the only exact fill would repeat a spot past the no-repeat rule, the solver takes the
    nearest fill instead and hands the remainder on.
  - Every existing rule is a filter before the solve: tags, seasons, no-repeat, ad variety, the hourly
    cap. The solver never picks an ad the old picker couldn't have picked.
  - Ties go to fewer repeats, then more distinct advertisers, then fewer spots.
  - `reachableLengths(candidates, maxS)` returns every break length the pool can fill exactly, cached
    per pool on `S.configGeneration` (G4, G7).
- **What fills a remainder,** in this order:
  1. a filler (pool type Filler) of the right length;
  2. a generated spot (bump-in, bump-out, promo), whose length is flexible inside its limits (G8);
  3. a movie's end credits (below);
  4. a placeholder card, or black on a channel with placeholders off.
- **Fitting asks the pool first.** With exact fill on, `planFit` snaps each break it plans to the
  nearest length in `reachableLengths`. It then absorbs the difference in this order:
  1. the end credits, when the file has a credits start;
  2. playing the program slightly fast, within the existing limit;
  3. the remainder rules above.
- **End credits as the flex.** A file with a credits start ("given": the file's TITLES details, an NFO
  or found credits) has a credits window that can be sped up within the existing credits settings
  (`creditsRate`, `creditsMaxSqueezeSeconds`). By default this applies to movies; the existing "Speed up
  credits on" choice (always / movies / when fitting / never) still decides which files qualify. A file
  with no credits start is never touched. The credits only ever absorb seconds: they never make a break
  longer.
- **Not only fitted channels.** With exact fill on, a channel that isn't fitted fills each cadence break
  to `commercials-break-seconds` exactly, so its breaks keep a steady length, and a carried break (§5) is
  refilled to its exact length.
- **Pass-independent, as before.** The plan stores break lengths, not ad picks, so `plannedSegments` runs
  the solver at airing time. It is seeded by when the break airs, the way the variety swaps are today, so
  a loop's length never changes and a position stays a single modulo.

**Built 2026-12-03 (doc 20 phase 1, first slice):**
- **The solver and AIRS levels.** `core/ad-fill.js` (`fillToLength`, `reachableLengths`) and
  `core/ad-weights.js` (`entryAirs`, `adAirs`). `pickDeterministic` takes weights, including fractional
  ones; whole-number weights pick exactly as before.
- **Where exact fill applies.** It's used wherever a break has a length to fill:
  - fitted breaks (`buildFitPod`, fillers and ads solved together; a placeholder only for a true
    remainder);
  - "Fill each break to about" pods (`buildPod`).
  A break built from a count of ads has no length to fill, so it's unchanged.
- **Where solving happens.** It happens where the break is built, not at airing time: a planned pod
  is solved once at plan time (seeded by its place in the loop, so the plan stays pass-independent),
  and airing-time variety stays as same-length swaps.
- **Handpicked ads:**
  - they lead their pod;
  - variety swaps never move them away and never swap one in;
  - the `handpicked-limits` plan shaper keeps them to their hourly at-most and at-least per program hour;
  - a fitted break keeps the limit by share (`handpickedLeadsHere`).
- **Settings and screens.** The settings are `commercials-exact-fill`, `commercials-exact-tolerance`,
  `commercials-weights`, `commercials-handpicked-max` and `commercials-handpicked-min`. The pool
  editor's AIRS choice (with an ad's own limits), and a channel's and block's "How often each ad airs"
  list (`owner.adWeights`).
- **Tests.** `tests/ad-fill.test.js`.

**Second slice, built 2026-12-03:**
- **Fitted breaks sized to the pool** (`program-fit-solveBreaks`, on).
  - `fitBreakReach` (interstitials.js) works out every break total the pool can fill: untagged ads,
    fillers, and the bump-in and bump-out lengths on offer. It hands that to `core/fit.js` through
    `setBreakReachProvider`.
  - `planFit` moves each break to the nearest such total with `sizeBreaksToPool`.
  - The difference is paid by the credits first (`program-fit-creditsAbsorb`: movies with a known
    credits start, by default), then a slightly faster program, within the existing limits. Never
    slower than real time.
- **At airing time,** `buildFitPod` tries other bumper pairs when the first pair leaves a middle that
  can't be filled exactly. A few seconds left over become a generated promo of exactly that length
  (3–30 s) when the channel airs generated spots.
- **Pool entry ids:** config schema 3 gives every pool entry an id.
- **Air Check** has a BREAK row ("2:00 · 5 spots, exact", and how the airing ad's level was set).
- **The info card** shows the ad on screen during a commercial, with AIR MORE / AIR LESS / NEVER HERE
  (`tv/ad-airs-actions.js`), in both layouts.
- Tests are in `tests/ad-fill.test.js`.

**Still open:** G8's table of generated spots (the remainder promo uses the existing promo entry).
The AIR MORE / AIR LESS / NEVER HERE tiles stay on the cable-guide info page: the user kept them on
2026-12-03, as an agreed exception to the cable-guide reference rule.

### 14.1 How often each ad airs: weights and handpicked ads

**Today:** a pool entry has a WEIGHT (a whole number, 1 and up) that `pickDeterministic` uses by putting
the entry in the draw that many times. So an ad can be made more common, never rarer, and the weight is
the same on every channel.

**New:** every ad says how often it airs, in words, and a channel or block can say it differently.

| Airs | Weight | What the solver does |
|---|---|---|
| Handpicked | — | Placed first in every break it fits, then the rest is solved around it, within its own limits below |
| Often | 3 | Three times as likely as Normal |
| Normal | 1 | Today's default |
| Rarely | 0.25 | A quarter as likely as Normal |
| Never here | 0 | Left out (on a channel or block only) |
| Custom | any number from 0.1 to 100 | For anyone who wants today's number field |

- **The weight feeds the solver's walk** (§14): at each step it picks among the spots that still reach
  the target in proportion to weight × the odd-length weight. An exact fill still wins over weight:
  a Rarely ad that is the only way to make a break come out even still airs, and the next break leans
  away from it.
- **Handpicked ads are tried first** and the solver fills the rest of the break around them. When a
  handpicked ad would make the break impossible to fill exactly, it moves to the next break instead of
  leaving a gap. Two limits keep a handpicked ad from airing in every break:
  - **At most** N times an hour (default 2);
  - **at least** N times an hour (default 0): when an hour is about to end short, the last breaks of
    the hour try it first. Both are counted by clock hour, so they stay pure functions of the time.
- **Where an ad's frequency is set:**
  - the ad's own editor (BREAKS › POOL, `setup/interstitials.js`): an AIRS choice replaces the WEIGHT
    number; Custom shows the number again;
  - a channel's or block's BREAKS › Ad breaks › Which ads card: a list of the pool's ads for that
    channel with an AIRS choice each, defaulting to "as the pool says". This writes
    `ch.adWeights[entryId]` or `block.adWeights[entryId]`, the same override shape as other settings
    (G1), and the card's "Show only what this channel changes" filter lists just those;
  - the TV menu: none per ad (too many rows for a remote); the channel's ON-SCREEN ad info (the I card
    during a break) gets AIR MORE / AIR LESS / NEVER HERE for the ad on screen, which writes the same
    channel override.
- **Migration:** a stored `weight` of 1 reads as Normal, 3 as Often, any other number as Custom with
  that number, so no ad changes how often it airs. Pool entries get a stable `id` if they lack one (G10),
  because the per-channel overrides key on it.
- **Resolution:** block, then channel, then the ad's own setting, then Normal, through the same layered
  resolver as settings (G3), so Air Check can say "Rarely (set on this channel)".

**Settings for this part**

| id | Label | Type, choices | Default | Home › card | Overrides | TV |
|---|---|---|---|---|---|---|
| `commercials-handpicked-max` | A handpicked ad airs at most | choice: 1 / 2 / 3 / 4 times an hour / every break it fits | 2 an hour | Breaks › Ad breaks › Which ads | channel, block | — |
| `commercials-handpicked-min` | A handpicked ad airs at least | choice: no minimum / 1 / 2 times an hour | no minimum | same | channel, block | — |
| `commercials-weights` | Use each ad's AIRS setting | switch | on | same | channel, block | — |

An ad can also set its own at-most and at-least numbers in its editor, which win over these.

**Tests:** a Rarely ad airs about a quarter as often as a Normal one over a simulated week (within a
set tolerance); Never here leaves it out on that channel only; a handpicked ad leads its break and
respects its hourly at-most and at-least; a stored weight of 3 reads as Often and keeps its share;
a channel's override wins over the pool's, a block's over the channel's; weights never stop an exact fill
from being found when one exists.

### 14.2 Settings and tests for exact fill

**Settings**

| id | Label | Type, choices | Default | Home › card | Overrides | TV |
|---|---|---|---|---|---|---|
| `commercials-exact-fill` | Pick ads that fill each break exactly | switch | on | Breaks › Ad breaks › How breaks are built | channel, block | EXACT BREAKS |
| `commercials-exact-tolerance` | Allowed gap at the end of a break | choice: none / 1 s / 2 s / 5 s | 1 s | same | channel, block | — |
| `program-fit-solve-breaks` | Size breaks to what the ad pool can fill | switch | on | Breaks › Fit to time slots | channel, block | — |
| `credits-absorb` | Let end credits make up the last seconds | choice: movies with a credits start / anything with a credits start / never | movies | Breaks › Fit to time slots › End credits | channel, block | — |

- Exact fill defaults on because it only changes which ads are picked, never when a show starts. Turning
  it off brings back today's random picking for a channel or block that wants it. It does change which ad
  airs where on every channel after the update, so What's New says so.
- **Lengths are measured, not trusted.** A file's real length (29.97 s, a trailing black frame) is the
  catalogue's probed duration, and the tolerance setting absorbs the rest. No pool entry's length is
  edited.
- The Air Check (and §8's ON AIR markers) shows each break's fill: "2:00 · 5 spots, exact" or "2:00 ·
  4 spots + 0:07 credits".

**Tests** (`tests/ad-fill.test.js`):
- the solver finds an exact fill when one exists and reports the remainder when none does;
- the same seed gives the same picks and different seeds vary;
- every filter (tags, season, no-repeat, variety, cap) still holds;
- `reachableLengths` matches a brute-force check over small pools;
- a fitted movie with a credits start lands on the grid with no placeholder, and its credits never run
  slower than real time;
- a file with no credits start is never sped up by the solver;
- a planned source's loop length is the same every pass with exact fill on;
- the time machine, tune-in and guide see the same picks for a break;
- a carried break refilled from the local pool keeps its exact length;
- a pool with one odd-length spot doesn't air it in more than its share of breaks;
- a week-long `getChannelSchedule` with exact fill on is no slower than 1.2× the same query with it off.

**Live check:** a fitted channel with a mixed pool (15, 30 and 60 s spots and a few odd lengths) airs
through three slots with no placeholder card. A movie with a credits start ends on the :00.

