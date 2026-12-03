# 19 — Station personality: eras that program, holiday takeovers, affiliates and sign-off

Status: plan, 2026-12-02. Nothing built. Builds on doc 18 (cards, per-channel and per-block settings,
play order, carrying a channel, seasonal ads, station IDs between programs), doc 10 (eras), doc 08
(channel presets) and doc 02 (ON AIR). Nine ideas that the doc 18 work made cheap, each with the settings
that make it configurable.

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

- **A channel that pins an era** (`buildChannelIdentityPanel`, today presentation only) gets that era's
  programming values as a layer between its own settings and the box's. `settingFor` gains an optional
  era layer: block, channel, the channel's pinned era, box, default. The era values come from a pure
  lookup the registry is handed at boot (`setEraLookup(getEra)`), so the registry stays DOM-free.
- **Card layout sets** are named groups of `overlayLayouts` profiles shipped with each era ("classic":
  cards in the corners; "lower": a lower-third band). Applying one copies profiles into the box layout
  only where the box has none of its own; the editor shows them as "set by era".

**Tests:** apply, hand-edit, clear round-trips for the programming fields; a pinned-era channel reads its
era's ad cap through `settingFor`; the era layer loses to a channel's own value.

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
  doesn't move. `plannedSegments` re-picks each spot from this channel's own pool at the same length (the
  ad variety rule, seeded by channel), and holds any remainder on black.
- **AFFILIATE SETUP** (Channel tools on the affiliate): pick the network and which dayparts to carry
  (prime time 8–11, late night 11:30–1, overnight after sign-off, a custom range). It creates the carry
  blocks or overnight carry in one undoable step. On the network's page, a line lists its affiliates.

**Tests:** a carried break re-picked from the local pool keeps its length and the network's next show
starts on time; local station IDs run over carried programs.

## 6. Channel identity bundles

**What:** save a channel's whole look as one file, apply it to other channels, or copy it across a
selection.

**How:** `library/channel-package.js` already exports a channel with its flows, presets and pool. A
second kind, `kind: 'identity'`, carries the look only.

| Included (each a checkbox when exporting) | Fields |
|---|---|
| Logo and card positions | `logoBugProfiles`, `overlayLayouts`, `tickerLayout` |
| Station ID look | `stationIdAuto`, generated bumper and promo wording |
| Identity | `broadcastIdentity`, colour, call letters (off by default), icon |
| Break settings | every `override.channel` value on the four Breaks pages |
| Order and timing | `playOrder`, `restartHour` |

**Where:** Channel tools › EXPORT LOOK…, APPLY A LOOK…, and the channel list's selection bar ›
COPY LOOK FROM CH n. An apply previews what changes (`diffSchedules` when break settings are included),
then commits one labelled patch. Media paths are never included.

**Tests:** export then apply to a blank channel reproduces every included field; unchecked groups are left
alone; a package with paths in it is rejected (`normalizeChannelPackage`).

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
| `signon-style` | Sign-on | choice: a card (today) / the classic sequence | a card | same | channel | SIGN-ON |

- **The sequence is part of the schedule,** ending exactly at the broadcast day's end (like today's
  sign-off window, `windowEndingAt`), so the time machine and the guide see it. Its length is the sum of
  its parts: message (10 s), anthem (its file), pattern minutes.
- **New pool type `anthem`.** The closing message is drawn in the channel's generated station ID look, so
  it is placeable (it uses the `station-ident-spot` target).
- **The tone** is generated (a 1 kHz sine at a set level) in `core/audio.js` and only plays while the
  pattern is up, with the channel's volume.

**Tests:** the sequence's segments end exactly at the boundary; with no anthem in the pool the step is
skipped and the rest close up; sign-on mirrors it after the start hour.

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

### 12.4 Order

G1–G6 come first as §11's step 0, with G5's table landing before §5 (affiliates). G7–G11 go in with
whichever feature first needs them: G8 with §9 or §10, G9 with §3. G12 and G13 each get a doc of their own.

## 13. Open questions

- **Q1.** Should era programming apply to every channel (box values) or only to channels that pin an
  era? The plan does both, with the box switch off by default.
- **Q2.** Local ads in carried breaks: re-pick at the same length (the plan) or let the affiliate's breaks
  run their own length, which would move the network's schedule on that channel?
- **Q3.** Should the sign-off tone be configurable in pitch and level, or fixed at the classic 1 kHz?
- **Q4.** Identity bundles: include call letters by default, or leave them off so two channels don't end
  up with the same letters?
