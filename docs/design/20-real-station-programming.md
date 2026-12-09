# 20 — Programming like a real station

Status: plan, 2026-12-03. Builds on doc 02 (programming timeline), doc 07 (library), doc 10 (eras),
doc 18 (settings pages, play order, fit), doc 19 (station personality, §14 breaks filled to the second
and ad weights). Nothing here is built.

The aim: a channel set up in RerunTV should be programmed the way a real station or cable network was.
Shows sit in time slots, episodes rotate, breaks fall where the format says, ads are booked by rules,
and the guide reads like a real listing. All of it stays a pure function of (channel, time), so the time
machine, tune-in and guide keep working with nothing stored, and all of it is configurable.

Part A is a short guide to how real programming works. Part B compares that with RerunTV today. Part C
is the new model, Part D the screens, Part E the engine, Part F the build plan.

---

# Part A. How a real station programs (the guide)

## A1. The broadcast day and its dayparts

A station's day starts at 6 a.m., not midnight, and is cut into dayparts. Each daypart has its own
audience, its own shows and its own ads.

| Daypart | US hours (Eastern) | Typical programming | Typical ads |
|---|---|---|---|
| Early morning | 6–9 a.m. | Local news, morning shows, cartoons | Breakfast, commuting, local car dealers |
| Daytime | 9 a.m.–4 p.m. | Talk, game shows, soaps, syndicated reruns | Household goods, personal injury lawyers, schools |
| Early fringe | 4–6 p.m. | Syndicated reruns, kids' blocks, talk | Toys (kids), fast food |
| Early news | 6–7 p.m. | Local and network news | Cars, banks, local business |
| Prime access | 7–8 p.m. | Game shows, entertainment magazines, sitcom reruns | Movies opening this week, fast food |
| Prime time | 8–11 p.m. (7–10 Sunday) | Network first-run series, movies, specials | National brands, new cars, movie trailers |
| Late news | 11–11:30 p.m. | Local news | Local business |
| Late night | 11:30 p.m.–2 a.m. | Talk shows, reruns | Beer, phone lines, music compilations |
| Overnight | 2–6 a.m. | Movies, infomercials, reruns, or sign-off | Direct response ("call now"), PSAs |

Cable networks use the same dayparts with fewer news slots and more repeats of the night's prime time.

## A2. The grid and the half hour

Programs start on the hour or half hour. A "half-hour" show is not 30 minutes of program: it is a slot
that holds the program plus its breaks. How much is program has shrunk over the decades:

| Era | 30-minute slot: program | 60-minute slot: program | Ad minutes per hour (network prime) |
|---|---|---|---|
| 1960s | about 25:30 | about 51 | 8–10 |
| 1970s–80s | about 24:00 | about 48 | 9–12 |
| 1990s | about 22:00 | about 44 | 12–14 |
| 2000s–2010s | about 21:00 | about 42 | 14–16 |
| Cable reruns, 2010s | 18–20 (sped up or cut) | 38–40 | 16–18 |

A rerun made for an earlier, longer slot has to be edited (cut, or "time compressed", played a little
fast) to fit a modern slot. That is what RerunTV's fit to time slots already imitates.

## A3. The format (the "clock")

Every slot type has a format: a fixed pattern of where the acts and breaks fall. A 1990s sitcom format:

| Minute | What airs |
|---|---|
| :00:00 | Cold open (teaser), 1–3 min |
| | Main titles |
| | Break 1 (about 2 min) |
| | Act one |
| :14 or so | Break 2, the longest (about 2:30) |
| | Act two |
| :26 or so | Break 3 (about 1:30), with local avail and station ID |
| | Tag (the short final scene) |
| | End credits, squeezed into a corner with a promo for what's next |

Real stations planned every hour this way, and the plan was written down as the program log: every
program, break, ad, promo and ID in order, to the second. Formats differ by type: a drama has four or
five acts, a movie has a break every 12–15 minutes, news has short blocks and "teases", kids' shows had
"we'll be right back" bumpers on both sides of every break (required by US rules from 1974 on).

## A4. Network time and local time

An affiliate carries a network's schedule. In each hour the network keeps most of the ad time and gives
the station "local avails", about 2 minutes, usually at :28–:30 and :58–:00. The station fills them with
local ads, its own promos and the station ID. US rules ask for a legal ID (call letters and city of
license) at sign-on, sign-off and each hour, as close to the top of the hour as practical.

## A5. Series, strips and rotation

- **Series** air weekly in prime time: first-run episodes from September (fall premiere) into May, then
  reruns through the summer.
- **Sweeps** (November, February, May, and July) are the ratings months: networks air their biggest
  episodes, stunts and specials then.
- **Strips** are a show that airs every weekday in the same slot. Syndicated reruns are stripped: a
  package of, say, 100 episodes runs in order, five a week, and starts over about every 20 weeks.
- **Movies** get a long slot (2 or 2.5 hours) and are "edited for television" to fit.
- **Marathons and stunts**: a weekend of one show, a theme week, a holiday block.
- **Preemption**: breaking news, a sports overrun or a special takes a slot; the episode that was
  scheduled usually airs the next week instead (it "slips"), it isn't lost.

## A6. Scheduling strategy

Programmers placed shows to hold an audience from one slot to the next:

| Strategy | What it means |
|---|---|
| Lead-in | Put a new show after a hit so the audience stays |
| Hammocking | Put a weak or new show between two hits |
| Tentpoling | Build the night around one strong show in the middle |
| Blocking | A run of shows of one kind (a sitcom night, Saturday morning cartoons) |
| Counterprogramming | Air something different from what other channels air in that slot |
| Stunting | Marathons, crossovers and specials to draw viewers for one night |
| Bridging | Start a show at an odd time so it runs over the competitor's start |

## A7. Traffic: how ads are placed

A station's traffic department books ads into breaks with rules:

- **Spot lengths** are 15, 30 and 60 seconds (10 s and 120 s exist). Breaks are built from them.
- **Flights**: a campaign runs between dates (a holiday sale, a movie opening this Friday).
- **Daypart restrictions**: toys only in kids' time, beer only after 9 p.m., a lawyer only in daytime.
- **Competitive separation**: two car dealers, or two fast-food chains, never in the same break.
- **Position**: first and last in a break are the most valuable spots.
- **Frequency**: an advertiser buys a number of airings per day or week, spread out, not bunched.
- **Unsold time** is filled with the station's own promos and public service announcements (PSAs).
- **Kids' ad limits**: from 1990, 12 minutes an hour on weekdays and 10.5 on weekends in children's
  programs.

## A8. Continuity and presentation

Between programs a station runs a fixed sequence: credits squeezed with a "next" promo, the station ID,
a bumper, maybe a short promo, then the next program's open. Prime time on some networks ran
"seamless": no break between shows, so viewers couldn't change channels. Movies got a special open
("Tonight's Sunday Night Movie"), and "We now return to..." after breaks. Promos for tonight's schedule
("Tonight at 9") and snipes (a lower-third animated promo during a show) advertised what's coming.

## A9. The listing

A real guide shows each slot's program, its episode title, a one-line description, NEW or a repeat
marker, the rating, CC and stereo marks, and for a movie its year, stars and running time. A preempted
slot shows what replaced it.

---

# Part B. RerunTV today, against that

| Real station | RerunTV today | Gap |
|---|---|---|
| Broadcast day, dayparts | Broadcast hours (on air / off air), schedule blocks by day and time | No daypart concept; settings can't differ by daypart without a block per day |
| Grid of half-hour slots | A channel is a looping folder; fit to time slots lines files up on :00/:30 | The schedule is "what the loop reaches", not "what is booked in this slot" |
| Format clock per slot type | Fit plans breaks by count per half hour and placement; ad cadence; break flows | No named formats; break positions are a setting, not the slot's own pattern |
| Series and rotation | Play order (as listed, shuffle, rotation, seasons), daily restart, stripped blocks | Rotation is per channel or block, not per series; no "NEW", premiere or rerun season |
| Strips | Stripped blocks (one episode per weekday) | Close; per-series state is not shared across channels |
| Movies edited for TV | Fit trims or extends; credits speedup; found credits | Close; no movie slot length or movie open |
| Preemption with slip | Preemption pre-empts a slot | The preempted episode is lost, not slipped |
| Network and affiliates | Simulcast blocks, overnight carry (doc 19 §5 plans affiliates) | Planned |
| Traffic rules | Pool with tags, seasons, weights (doc 19 §14.1), no-repeat, variety, cap | No categories (separation), no flights by advertiser, no dayparted ads, no position rules |
| Unsold time | Placeholders or random fill; doc 19 §14 fills to the second | Planned; no PSA type |
| Continuity | Station IDs, bumpers, up-next, generated idents, credits squeeze | No squeeze-with-promo, no seamless mode, no movie open |
| Listing | Guide with titles, descriptions, ratings, details card | No episode-level NEW/repeat from rotation; no preemption shown |

The big structural gap is the first row of each pair: RerunTV schedules **loops**, real stations
schedule **slots**. Everything else is an addition on top of either.

---

# Part C. The new programming model

The model keeps the loop and adds a grid above it. A channel with no grid behaves exactly as today.

## C1. Concepts

| Concept | What it is | Lives in |
|---|---|---|
| **Program** | Something that can be booked: a series (episodes from the library), a movie, a folder loop, a special, another channel (carry) | Library series (`library.series`) or a folder |
| **Format** | A slot type's clock: slot length, program length target, acts, break positions and lengths, local avail, ID position, credits treatment | `config.formats[]` with built-ins per era |
| **Slot** | A start time, a length, the days it airs, the program and the format | `ch.grid.slots[]` |
| **Rotation** | How a program picks its episode for an airing: in order, from a start date, skip what aired recently, premiere and rerun seasons | On the slot (defaults from the program) |
| **Daypart** | A named span of the broadcast day; a layer for settings and ad rules | `config.dayparts[]` (box), `ch.dayparts` (channel's own) |
| **Exception** | A dated change to the grid: a special, a preemption, a marathon, a holiday stunt | `ch.grid.exceptions[]` |
| **Traffic rules** | Categories, separation, flights, daypart limits, positions, frequency | Pool entries plus `config.traffic` |
| **Log** | The resolved, second-by-second schedule for an hour: program segments, breaks, every spot | Computed, never stored |

## C2. The grid

```
ch.grid = {
  broadcastDayStart: 6,            // hour the day starts; the guide's day boundary
  slots: [
    { id, days: [1,2,3,4,5], start: '16:00', length: 30, program: { series: 'id' },
      format: 'sitcom-90s', rotation: { order: 'inOrder', from: '2026-09-07' } },
    { id, days: [0], start: '19:00', length: 120, program: { movies: { tags: ['family'] } },
      format: 'movie-2h' },
  ],
  fill: { folder: '…' } | null,    // what airs in hours no slot covers: today's loop, or off air
  exceptions: [ { date, start, length, program, format, kind: 'special' | 'preempt' | 'marathon' } ],
}
```

- **Slots are the existing schedule blocks, grown up.** A block today has a trigger (days, or dates),
  a time range and files. A slot adds a program reference, a format and a rotation. Blocks keep working:
  a block is read as a slot whose program is its file list, whose format is "none" (today's behaviour)
  and whose rotation is its play order. No config is rewritten.
- **Hours no slot covers** fall back to the channel's loop (`fill`), so a half-gridded channel works:
  prime time booked, the rest of the day its usual loop.
- **Grid editing** stays in commands (`timeline/edits.js`, `proposeEdit` + `diffSchedules`).

**Built (2026-12-09, phase 5)** (`core/grid.js`, pure; GRID tab `setup/grid.js`):
- **Slots** live in `ch.grid.slots[]`: `{ id, label, days, start: 'HH:MM', length (minutes), files, program
  (which folder they came from), format?, perAiring?, rotation: { order, from, share?, skip? } }`. A slot keeps
  its own copy of the episodes (the pure layer can't reach the library index), taken from one of the channel's
  folders or a block's.
- **Resolution:** `resolveActiveSource` asks `gridSourceAt` first: the slot airing (the later start wins
  where two overlap; one starting before midnight runs past it), else blocks and the loop exactly as before.
  A slot's source is block-shaped: its airing's episodes, anchored at the slot's start, `single`, and a
  stand-in block (`grid: slotId`, never in `ch.blocks`) that turns fit on at the slot's length per episode
  with the slot's format, so the episodes fill the slot to the second with breaks (shorts under 10 minutes
  play back to back instead). Memoised per slot and day on `S.configGeneration`, so fit's caches see one
  array. `nextSourceBoundary` adds the exact next slot edge (`nextGridEdge`), since its scan looks only on
  the hour.
- **Episodes an airing:** the slot's `perAiring`, else as many as its length holds once each is fitted to
  the half hour (a 60-minute slot of 22-minute episodes airs two).
- **Not yet:** exceptions (phase 6), the "fill: off air" choice (broadcast hours already do it), drag to
  move or resize on the board (the slot panel sets day, start and length), Convert to grid (phase 10), and
  reading the library's series directly.

## C3. Formats

```
{ id: 'sitcom-90s', label: 'Sitcom, 1990s', slotMinutes: 30, programMinutes: 22,
  acts: 3, coldOpen: true,
  breaks: [ { after: 'coldOpen', seconds: 120 }, { after: 'act1', seconds: 150 },
            { after: 'act2', seconds: 90, local: 60, stationId: true } ],
  credits: { treatment: 'squeezeWithPromo', maxSeconds: 30 },
  fitLimits: { maxSpeedupPct: 4, maxTrimMinutes: 2 } }
```

- **Built-in formats** per era and type: sitcom, drama hour, movie 2h / 2.5h / 3h, news half hour, kids'
  half hour, talk hour, game show, music video hour, cable rerun (heavier load). Each era (doc 10, doc 19
  §2) brings its own set, so "1985 sitcom" and "2008 sitcom" differ by program length and ad load.
- **US practice first** (Q2, decided). The first release ships US network and cable formats. UK and
  European patterns (fewer, longer breaks; "natural breaks"; ad-free public channels) come later as a
  separate format pack, which the format data already allows; nothing in the engine is US-only.
- **Kids' rules follow the era** (Q5, decided). A kids' format turns on "we'll be right back" bumpers on
  both sides of each break for eras from 1974, and the kids' ad limit (12 minutes an hour on weekdays,
  10.5 on weekends) for eras from 1990. Earlier eras run without them. Both are format settings, so a
  channel or slot can override them.
- **Fit to time slots becomes a format** applied to every file (the "Auto" format): today's settings
  are its fields. `planFit` takes a format instead of a fit config. Existing fit settings map onto the
  Auto format, so nothing changes for a fitted channel.
- **Acts and break positions.** A format says how many acts; the break points come from the file's
  fades, found breaks and marks (doc 18 act breaks at fades, break marks), spaced to the format's
  target, then snapped. A file with real act-break marks (from the library) uses them as-is.
- **Breaks are filled by the §14 solver** to the format's lengths; the slot comes out exact.
- **Local avails** are tagged in the format, so an affiliate (doc 19 §5) fills just those with local
  spots and the rest from the network.
- **Formats are editable** in a FORMATS page (Part D), copied from a built-in.

**Built 2026-12-03 (phase 2):**
- `core/formats.js`: 25 built-in US formats (sitcom and drama hour for six eras, movies of 2, 2½ and
  3 hours, news, kids' half hour by era, talk, game show, music videos, cable rerun) and the user's own
  in `config.formats`.
- A format is a layer in `fitConfigFor`, between a channel's or block's own values and the box's.
  Auto (no format) adds nothing, so fitted channels plan exactly as before. A golden check over 80
  generated fitted configs is byte-identical.
- `planFit` takes from the format:
  - the break count per slot and each break's share of the break time (`breakShares`);
  - a cold open the first break waits for;
  - a station ID in the break after the program (`stationId` on the plan segment);
  - the kids' ad limit (`adMaxS` per break).
- `buildFitPod` lays the station ID in last (before the bump-out), gives kids' formats generated bumpers
  on both sides, and fills the time the ad limit keeps from ads with the network's generated promos.
  Pool sizing (`fitBreakReach`) sizes the ID break with each ID length added.
- **Settings and screens.** The setting is `program-fit-format` (box, channel, block, TV menu; its
  choices come from config through `choicesFor`). There's a Breaks › FORMATS page (`setup/formats.js`)
  that draws each format as a bar, copies a built-in, edits and removes your own. `formats` is a
  command collection.
- **Parts of a file** (C12.1's segment items): an entry with `inS`/`outS` and `duration` = the part's
  length. `seekOffsetOf` adds the in point, `fadesOf` reads only marks inside the part, and found
  credits don't apply. `segmentEntry(file, inS, outS)` makes one. Nothing creates them in the UI yet;
  the importer (2b) will.
- **Also built (the rest of phase 2):**
  - **Act breaks.** A title's own act breaks (TITLES › details › ACT BREAKS, `file.actBreaks`, with
    USE THE STRONGEST FADES as a start) place a fitted slot's breaks exactly, with no snapping
    (`actBreaksOf`).
  - **Local time.** A format's station-ID break ends with its local time (`localSeconds`, 60 s in
    the built-ins): the channel's own ads air last, and the spots in that stretch are marked `local`,
    ready for affiliates (doc 19 §5).
  - **Format in Air Check and on the info card.** Air Check's BREAK row names the format, which
    break of the slot it is, the station ID and the local time. The info card's "why it's on" line
    says "Formatted as …".

## C4. Rotation (which episode airs)

Rotation is a pure function: for a slot and an airing time, which episode?

| Order | Episode for the nth airing of this slot |
|---|---|
| In order | Episode n mod count, from a start episode |
| Syndication cycle | In order, five a week, restart after the package; optionally skip a set of "banned" episodes |
| Season by season | Season order, episodes in order or shuffled within the season |
| Shuffle | Seeded by the airing (day and slot), with no repeat inside a window of N airings |
| Network season | First-run from the premiere date in order; reruns of aired episodes in the summer weeks; premiere and finale flagged |
| Best of (sweeps) | Episodes tagged as favourites (library tag) weighted up in sweeps months |

- **n is counted, not stored.** For a weekly or weekday slot, n is the number of matching days between
  the rotation's start and the airing, like `countMatchingDays` today. Exceptions that preempt the slot
  are a finite list, so "slip" mode subtracts the preemptions before the airing: the preempted episode
  airs next time. "Lose" mode doesn't subtract.
- **One series, several slots.** A series stripped at 4 p.m. and also airing Sunday nights can share one
  rotation (the slots count together, in airing order) or keep separate ones. Shared counting is still a
  closed form: the sum of each slot's count up to the time, then order by time within the day.
- **NEW and repeat** come from rotation: the first time an episode airs after the rotation's start (or a
  season start, doc 18 `season-start`) it is NEW in the guide and banner; after that it is a repeat.
- **Long and short episodes in one slot**: the format absorbs the difference (fit, credits, solver). A
  double-length episode takes two slots when the format allows ("expand to the next slot").

**Built (2026-12-09, phase 5):** in order, season by season (seasons in order, episodes shuffled within each
season anew each time round) and shuffled (every episode once before any repeats), from the rotation's
`from` date; `skip` leaves episodes out. The airing number is counted from the calendar (`countDays`), never
stored. A `share` key makes slots count together in airing order (a weekday strip and a Sunday repeat).
NEW: an episode's first time round carries `gridNew` on its airing copy, which `episodeStatusAt` reads first
(`plainFileEntry` strips it). The slot panel lists the next ten airings. Slip (preemptions) comes with phase 6.

## C5. Dayparts

- The box defines the dayparts (Part A1 defaults, editable); a channel can rename or move them.
- **Dayparts are a settings layer**: block, daypart, channel, era, box, default, through G3's layered
  resolver (doc 19). So "ad load in late night" or "station IDs between programs in prime time only" is
  one override on a daypart, not a block per day.
- The guide can jump by daypart ("Prime time", "Late night").

**Built (2026-12-09, phase 3):**
- `core/dayparts.js` (pure): `DEFAULT_DAYPARTS` (Part A1, Sunday's prime time and late news an hour
  early through `sundayStartMin`), `boxDayparts`, `daypartsFor` (a channel's own list, `ch.dayparts`,
  keeps the box's ids, so the box's settings for a daypart follow it), `daypartAt` (a time before 6 a.m.
  belongs to the broadcast day before), `nextDaypartChange`, `daypartValue`.
- **The layer:** `SETTING_LAYERS` is now block, the channel's own for the daypart on
  (`ch.daypartSettings[daypartId]`), the channel, the box's daypart (`config.dayparts[i].settings`),
  the box, the default. A channel's own everyday value beats the box's daypart (the box saying "fewer IDs
  late at night" shouldn't overrule a channel that set its own); the order the bullet above gives put the
  daypart above the channel, which this reverses for the box's dayparts only. Values are stored in the
  box's form.
- **Only what the clock decides, for now.** A loop channel's break plan has to be the same whenever it
  airs (a position is one modulo of a constant loop length), so a setting that changes a plan can't
  change by the time of day until phase 5 gives programs fixed slots. The daypart layer answers only
  when the caller passes the time (`settingSource(id, { ..., atMs })`, `airingSetting(id, ch, block,
  atMs)`), and only for settings marked `daypart: true` (`daypartSettings()`): station IDs and trivia on
  the clock (on, how often, how long), the logo bug (hidden in breaks, number), the generated station
  ID's whole look and the generated bumpers' and promos' look and words. Planned reads pass no time,
  and a golden dump of 120 random configs is identical to before.
- The break timer (`nextCandidateBoundary`) adds the next daypart edge when any daypart sets a station
  ID or trivia setting, so a cadence that changes at 8 p.m. is looked at again at 8 p.m.
- **Setup:** GUIDE & TIME MACHINE › GUIDE › DAYPARTS (`setup/dayparts.js`): each daypart's name, start
  and Sunday start, ADD / REMOVE / RESET TO THE US DAYPARTS, what's on now, and per daypart its own
  settings ("Add a setting for this daypart", grouped by card). A channel's ADVANCED page has DAYPARTS:
  its own times (a tick) and its own settings per daypart. `settings.set ['dayparts']`;
  `channel.setFields` `dayparts`/`daypartSettings`.
- **Not yet:** planned settings by daypart (ad load, cadence, formats; phase 5), the guide's daypart
  jumps (phase 8), and a block's own value per daypart (a block is already a time of day).

## C6. Traffic

Pool entries gain traffic fields; the break solver (doc 19 §14) applies them as filters and weights.

| Field | Meaning |
|---|---|
| `advertiser` | Who the ad is for; frequency and separation count by advertiser |
| `category` | Product category (cars, fast food, toys, beer, movies, local, PSA, promo…) for separation |
| `flight` | Dates it runs (doc 19's seasons are the same idea, generalised) |
| `dayparts` | Dayparts it may air in (empty = any) |
| `ratings` | Program ratings it may air in (no beer in a TV-Y show) |
| `position` | Any / first in break / last in break |
| `perDay`, `perHour` | Frequency caps (doc 19 §14.1's handpicked limits, generalised) |
| `airs` | Doc 19 §14.1's weight: Handpicked, Often, Normal, Rarely, Never here |

Box traffic settings: separate categories in one break (on), separation window (one break / 15 min /
30 min), kids' ad limit in kids' formats (on, per era), what fills unsold time (promos, PSAs, ads,
fillers, in order). All with channel, block and daypart overrides.

**Separation and frequency stay pure** because they only look at the same break and at breaks a fixed
clock distance away, each of which is itself a pure function of time. To avoid a chain (break k depends
on k-1 depends on k-2…), separation across breaks uses a hash of the clock window instead of the actual
previous picks: each category gets "its" breaks in the window by seed, which spreads them without
looking back.

**Built (2026-12-09, phase 4)** (`core/traffic.js`, pure):
- **Fields** on a commercial in the pool, in its editor: ADVERTISER, CATEGORY (`TRAFFIC_CATEGORIES`, the
  importer's guesses use the same ids), RUNS FROM … TO (`flight`), POSITION (first / last), AT MOST AN
  HOUR (`perHour`), AT MOST (ABOUT) A DAY (`perDay`), ONLY IN THESE DAYPARTS, ONLY IN SHOWS RATED.
  `airs` stays doc 19's AIRS. Seasons (`season`) stay as they were beside flights.
- **Where the rules act:** they decide which ad of a length fills each spot, never a break's length. A
  planned break (shows pause) is booked in `plannedSegments`, the same airing-time pass that swaps
  spots for variety, from same-length alternatives the plan keeps (`trafficAlts`, only when the pool
  has traffic fields); a break over the show in `buildPod` at its real time; a fitted break at the end
  of `buildFitPod` (the program's rating is in its memo key). `bookBreak` swaps a spot that breaks a
  rule or shares a category or advertiser with an earlier spot (with separation on); failing that,
  unsold time is a PSA (a commercial in category `psa` of that length), then a generated network promo,
  as `traffic-unsold` says; then ads booked first or last move there. Handpicked spots stay.
- **Pure across breaks:** a 15 or 30 minute separation window gives each category and advertiser one
  half of every window by a hash of the window (`windowAllows`), and `perDay` books an ad only in a
  seeded 12 minutes of each of its `perDay` windows of the day (`frequencyAllows`), so nothing looks back
  at earlier breaks. `perHour` is planned with the show: `limitHandpicked` now keeps any ad with its own
  `perHour` to it, as it kept handpicked ads.
- **Settings** (BREAKS › AD BREAKS › TRAFFIC card): `traffic-separate` (on), `traffic-separation-window`
  (one break / 15 / 30 minutes), `traffic-unsold` (a PSA then a promo / a PSA / a promo / keep the ad).
  Each has channel and block overrides and is daypart-able (decided when the break airs).
- **Unchanged without traffic fields:** a pool with none skips all of it; the golden dump of 120 random
  configs is identical.
- **Not yet:** the kids' ad limit stays the format's (phase 2's `adMaxS`); per-week frequency; a traffic
  report (phase 9's PROGRAM LOG).

## C7. Promos that know the schedule

Because the grid knows what airs when, the station can promote it:

- **"Tonight at 9"** promos generated from the grid (title, time, the series' art), in the channel's
  generated station ID look, as pool type `promo` with `generated: 'tonight'`.
- **"Coming up next"** and **"Next on"** snipes (a lower third in the last minutes of a program), an
  `OVERLAY_LAYOUT_TARGETS` entry.
- **Credits squeezed with a promo** for the next program (format `credits.treatment`), drawn by
  playback like the existing credits speedup, with the next slot's title.
- **Cross-channel promos** ("Tonight on CH 12") from another channel's grid, opt-in per channel.

**Built (2026-12-09, phase 7):**
- **Tonight at**: the generated network promo (`generatedPromoScenes`, playback/station-ident.js) adds a scene
  for the channel's next booked airing within a day (`nextBookedAiring` in core/grid.js: a slot's next
  airing that isn't preempted, or a special or marathon), worded by `promoWhen` (TONIGHT AT 9 within the
  broadcast day, TOMORROW AT, then the weekday), with the slot's name, the episode and ALL NEW for a first
  airing. Setting *Promote the booked shows* (`commercials-auto-promo-tonight`, per channel and block).
- **Cross-channel**: *Also promote channel* (`commercials-auto-promo-other`, a channel number; 0 is none)
  adds TONIGHT AT 9 ON <that channel> from its grid. It is a `CHANNEL_REFS` row (`promo-other-channel`).
- **Next on / credits with promo**: the UP NEXT card and the credits-squeeze panel now take what airs next
  from the schedule (`programAfter`, core/schedule-query.js), so at a slot's or a block's end they name the
  next slot's episode (with NEW) instead of skipping (the card) or naming the loop's next file (the panel).
  The card's lead counts from where that next program starts.
- **Not yet:** the generated promo as a pool type of its own (`generated: 'tonight'`), the series' art in the
  promo, and a moving lower-third snipe separate from the UP NEXT card.

## C8. Continuity per format

The format's edges carry the continuity: a movie open ("Tonight's movie") and "We now return",
seamless transitions (no break between two programs) in a block flagged seamless, top-of-hour legal ID
placed in the break nearest :00 (format flag `stationId: true`, with the existing ID styles), and kids'
bumpers on both sides of each break in kids' formats of eras that had them (C3).

## C9. Special events

- **Exceptions** replace a slot on a date: special, preemption, marathon (a series in every slot of a
  span, in order), stunt night.
- **A preempted episode slips by default** (Q3, decided): it airs at the slot's next airing, and every
  later episode moves one airing on, as networks did. A slot can choose "lose" instead (the rotation
  carries on as if it had aired). The guide shows the slipped episode at its new airing.
- **Holiday takeovers** (doc 19 §3) become exceptions generated from a holiday rule.
- **Overruns**: a special or a sports event can run long and push the rest of the night (a "rolling
  delay"): every later slot that night starts that many minutes late, the late news is shortened. This
  is still pure: the overrun is a dated exception with a length.

**Sequences (2026-12-09):** a slot whose rotation order is `sequence` ("The same list every airing, in order")
plays its whole file list in order every airing, as the files are: no fitting, no ad breaks (its stand-in block
carries `programFit: off` and `commercials: { enabled: false }`), never NEW, starting from its first file each
time; its length is the list's running time (`sequenceMinutes`, rounded down so it never replays the first file).
On the GRID slot panel AIRS › "Chosen media, in order…" turns a slot into one and shows a SEQUENCE editor (add any
of the channel's files, ▲ ▼ ✕). With the slot's days and start, that is a run of chosen media at a time of day on
chosen days. The MCP tools accept `order: 'sequence'`.

**Built (2026-12-09, phase 6)** (`core/grid.js`; GRID tab's EXCEPTIONS strip):
- `ch.grid.exceptions[]` = `{ id, kind: 'special' | 'preempt' | 'marathon', date, start, length, label?, files?,
  program?, fromEpisode?, format?, overrun? }`. An exception wins over every slot it covers (`exceptionAt`,
  checked first in `gridSourceAt`); a special airs its program, a marathon its series in order from
  `fromEpisode`, as many whole episodes as its length holds; a preemption with no files lets the blocks and
  the loop air underneath.
- **Slip**: a slot airing whose start an exception covers is preempted (`preemptionOf`); `rotationPosition`
  subtracts preempted airings since the rotation's start, shared rotations included, so the episode airs next
  time. `rotation.onPreempt: 'lose'` keeps the count. `nextAirings` lists a preempted airing with
  `preemptedBy` and no files.
- **Overrun** is a rolling delay: the exception runs `overrunMinutes` longer (quarter hours for a special,
  whole episodes for a marathon, since fit lands each program on its grid size), and every slot later that
  broadcast day (to 6 a.m.) starts that much later (`airingWindow`).
- **Holiday takeovers (built 2026-12-09):** a date-range block marked `takeover` (MAKE IT A HOLIDAY TAKEOVER,
  doc 19 §3) generates exceptions, never stored: `takeoverExceptionsIn(ch, year)` gives one `preempt` with no
  files per day the block's range covers (its hours, or all day), `generated: true`, memoized per channel, year
  and the takeover blocks' triggers on the config generation. With nothing of its own, each lets the takeover
  block air underneath, and the slots it covers slip like any preemption. `exceptionsNear(ch, ms)` (own plus
  generated around a day) feeds `preemptionOf`, `exceptionAt` and the edge scan; `preemptedBetween` takes every
  year in its span. Date ranges come from `core/schedule.js` through `setDateRangeProvider` (it imports
  grid.js). The GRID tab's EXCEPTIONS strip shows each takeover's next run as a dashed tile (read-only: it
  follows its block).
- **Stunt nights (built 2026-12-09):** kind `stunt` with `parts: [{ label, program, files, length }]`; its
  `length` is the parts' sum (kept so by the editor and the MCP tool). `stuntWindows` lays the parts back to back
  (the last takes any overrun); `stuntPartSource` airs the part on at an instant, fitted to its own length like a
  slot, keyed per part, and the part edges are source edges. The slots it covers slip as under any exception.
  The listing names the part and adds "Part of <stunt>." (`listingOf` → `stunt`). Editor: KIND › Stunt night shows
  PARTS (program, episode, length; ▲ ▼ ✕; + ADD A PART).
- **Live length (built 2026-12-09):** a special with `live: true` (a sports feed) ends when its recording does
  (`liveSeconds`): `exceptionWindow`'s end is exact, unfitted and with no added breaks (its stand-in block is
  `asIs`, its recording has its own). A long one pushes later slots that broadcast day by exactly the difference
  (`overrunDelayMs` now sums real end minus booked end, which for the others is the rounded overrun as before);
  a short one gives the rest of its booking back: a slot it preempted never comes back for its tail
  (`gridSourceAt` skips a preempted airing), so the blocks and loop air until the next slot, which starts on
  time. The editor's RUNS line says how long it runs and what moves. MCP `book_exception` takes `kind: 'stunt'`
  with `parts`, and `live`.

## C10. The listing

The guide reads the grid directly: slot title is the program, the episode title and description come
from the rotation's pick, NEW/repeat from rotation, movie year and runtime from the library, and a
preempted slot shows the replacement with "Preempted: …" in its details. The cable-guide layout shows
these as the real boxes did (doc 13 reference rule applies).

**Built (2026-12-09, phase 8):**
- `listingOf(entry, titleOf)` (guide/model.js, pure) lists an airing: on a grid the program is the slot's
  name (or an exception's), the episode is the rotation's pick, NEW is its first time round; a special
  carries SPECIAL and the slots it preempted (`block.exception.preempts`, set by core/grid.js's
  exceptionSource). Off the grid it is the file's title exactly as before.
- **Legacy guide**: the cell shows the slot's name with a NEW (or SPECIAL) mark; the info panel reads
  "Prime Nights: The Dundies · NEW" and a special's description starts "Preempted: Late Show."
- **Cable-guide**: the cell and the info header show the program alone (no badge, as the reference boxes);
  the description carries the episode in quotes, "New." and "Preempted: …"; the flip bar likewise.
- **Daypart jumps**: `]` and `[` in the guide, and NEXT: PRIME TIME / BACK: DAYTIME in the program menu
  (hold OK on a remote), move the guide to a daypart's start (`daypartJump`, core/dayparts.js). Without the
  time machine it won't go before now.
- **Not yet:** movie year and runtime from the library in the cell, and the TV menu's read-only GRID board.

## C11. Formatting content automatically from what's in the file

**Yes, this is possible**, and part of it is built. To fit a format well, the engine needs to know where
each piece of an episode is. Detection finds those pieces once per file, in the background, and the
format uses them.

**What an episode is made of**

| Piece | What it is | Why the format needs it |
|---|---|---|
| Recap | "Previously on…" | Cable reruns often cut it |
| Cold open | The teaser before the titles | The first break goes after it |
| Title sequence | The theme and opening titles | Can be shortened or cut to make time, as syndication did |
| Acts and act breaks | Where the original ad breaks were | Breaks go there |
| Tag | The short scene after the last act | Must never be cut |
| End credits | From where credits start to where they end | Squeezed, sped up, or run with a promo |
| Post-credits scene | A scene after the credits | Kept, unless the format cuts it |
| Trailing cards | Production company logos, "next week on", black | Trimmed to make time |
| Content end | The last frame that belongs to the episode | The real program length |

**Today** (`main/media/breakdetect.js`): one ffmpeg pass per file finds black + silence (act-break
candidates, which mid-show breaks snap to), and a short pass on the tail finds where credits start,
only when the credits are on black. Results are cached per file.

**What detection adds**, in order of cost:

1. **Chapters** (`ffprobe -show_chapters`): many files carry named chapters ("Intro", "Opening",
   "Credits", "Preview"). Free and exact when present.
2. **Content end**: the last stretch of black and silence at the tail, and anything after it shorter
   than a few seconds, so the program's real length is known.
3. **Matching across a series** (the strongest signal). Episodes of one series share their title
   sequence, their credits music and their trailing logos. Comparing a short audio fingerprint of each
   episode against the others in its season finds those shared stretches, wherever they are. This is how
   media servers find intros, and it works for credits over picture, which the black-frame pass can't.
   - Audio: ffmpeg decodes a low-rate mono copy; a small fingerprint (energy per band per 0.1 s)
     is computed in JS; matching runs in a utility process. No new binary is needed.
   - Picture: the trailing logo cards are found by comparing frame hashes across episodes
     (`main/splicer/logo-detect.js` already hashes frames for the Splicer).
   - Shared near the start = title sequence; shared near the end = credits music and logos; shared and
     in the first minute, ending in a cut = recap.
4. **Credits over picture** with no series to compare: text-on-screen density and steady vertical motion
   (a credits roll) in the last minutes, read from a tiny scaled copy, as a weaker fallback.
5. **The tag**: the stretch between the last act break and the credits start, kept as a whole.

**Built so far (2026-12-03, phase 2a):**
- **Chapters.** `parseChapters` reads them from the header ffmpeg prints, a short read. Named ones
  mean something (`chapterRoles`): an intro chapter's end, a credits chapter's start (which beats the
  black-frame guess as `creditsFound`, `source: 'chapters'`), and the boundaries in between, which
  become strong break marks, replacing a fade within 15 s.
- **Content end.** `findContentEnd` takes the last non-black frame of the credits pass the app already
  runs, so it costs nothing extra. A fitted slot ends where the program does: `contentEndOf` and
  `program-fit-trimTail`, on by default. The credits lead is counted without the trimmed tail.
- **Files already analysed** get only these two short reads, never the full pass again.
- **Marks** (`core/content-marks.js`): a file's parts are saved as `contentMarks` (`recap`, `intro`,
  `credits`, `postCredits`, `cards`, `tag`), each `{ startS, endS, source, confidence }`. `mergeMarks`
  applies the priority below; a hand mark (accepted, moved or rejected in REVIEW) never changes.
  Named chapters give recap, intro and credits marks.
- **Matching across a series** (`main/media/fingerprint.js`): ffmpeg decodes the sound at 5 kHz mono;
  every 0.1 s, 16 bands over a 0.2 s window become 15 bits (Haitsma-Kalker), with near-silent frames
  masked. Equal codes vote for an offset between two episodes, and the best offsets are checked frame
  by frame (under 5 of 15 bits differing, averaged over 2 s; gaps up to 4 s joined). Each episode is
  compared with two neighbours on each side in episode order. Shared near both starts is the title
  sequence, near both ends the credits, a separate short stretch at the very end the trailing cards
  (always after the credits), and clips in the first two and a half minutes that sit in another
  episode's middle a recap. A stretch after the credits that differs per episode is marked as a scene
  after the credits at confidence 0.4, so it always goes to REVIEW. Confidence comes from how many
  partners agree (three 0.95, two 0.85, one of one 0.6, one of several 0.45). A copy of the same
  episode is ignored. Fingerprints are cached in `rerun.db` (`cacheTable` 'fingerprint', by path, size
  and modified time); one decode at a time at below-normal priority, about a second per half-hour
  episode; matching yields between pairs, about 40 ms for six episodes. Library calls `fingerprintFile`
  and `matchSeries` (host-only). Series are grouped by `series.name` and season, else by folder
  (`seriesGroups`). It runs after FIND FADES and FIND ACT BREAKS while
  `analysis-match-series` is on. A series-matched credits start becomes `creditsFound`
  (`source: 'series'`), beating the black-frame one.
- **Trailing cards by picture**: each file's last 40 s as 16x16 grey frames, two a second, cached
  with its fingerprint. A run of shared, non-blank frames ending where the picture does is compared
  across episodes:
  - 20 s or less is the cards;
  - longer is the credits (the same every week), and busy frames at its end (logos after text on black)
    are the cards.
  The picture beats the sound for cards. It also finds credits the sound missed. A run that starts at
  the edge of the 40 s window goes to REVIEW.
- **Credits over picture** (`findRollingCredits`, opt-in `analysis-text-credits`): a steady upward
  roll of sharp-edged frames for at least 20 s in a 96x54 grey copy of the tail, at confidence 0.45 or
  less, so it goes to REVIEW. Used only when no stronger credits mark exists.
- **The tag** (`findTag`): from the last act break (hand-set, else a chapter boundary or a fade of
  strength 0.5 or more in the program's second half) to the credits start, 10 s to 5 min. The fit never
  cuts it, never speeds it up with the credits, and moves a break that would fall inside it to its start.
- **REVIEW** (LIBRARY › REVIEW › MARKS TO CHECK, `setup/mark-review.js`): marks below
  `analysis-review-below` (low 0.5, medium 0.75, or never), one row per file and mark, with PREVIEW (a
  small player over the mark), ACCEPT, MOVE (typed times) and REJECT.
- **Cut settings** (BREAKS › FIT TO TIME SLOTS › CUTTING TO FIT, channel and block overrides; blocks
  stand in for dayparts): `cutWhen` (only when the slot needs time / every time), `cutRecap`,
  `cutTitles` (keep / shorten to `titlesKeepSeconds` / cut to the 3 s title card), `cutCredits` (as set /
  run / cut to the 5 s last card), `cutPostCredits`, `cutCards` (cut by default), and `cutOrder`, one of
  four orders. `planFit` cuts whole pieces in that order, then squeezes the credits and speeds up the
  program. Cuts are skipped in the plan's segments (`plan.cuts`). Playback seeks over each one
  (`scheduleFitCuts`). With no marks, plans are unchanged (golden checks identical).
- **Formats** may set `cutRecap`, `cutTitles` (and `titlesKeepSeconds`), `cutPostCredits` and `cutCards`
  (`FORMAT_CUTS`, edited on Breaks › FORMATS); unset follows the channel. The built-in cable rerun
  format cuts the recap and shortens the titles to 10 s.
- **Background analysis** (`library/analysis-queue.js`, `analysis-new-files`): reads every unread local
  file, one at a time 20 s apart, then compares each series once a session. It is **off by default**,
  not on as the table below says: a few thousand files is many hours of reading from the media drive.
  It runs in the window that owns background jobs, and retries an unreadable file next session.
- **REVIEW** has a scrub bar from 30 s before a mark to 30 s after, with PLAY, START HERE and END HERE.
- **A recap ends in a cut**: its end moves to the nearest fade or chapter boundary within 5 s. A recap
  with no cut near its end drops to 0.45 and goes to REVIEW.
- **Matching runs in its own Electron utility process** (`fingerprint-worker.js`, below-normal priority,
  one per series). If that process can't start, or doesn't answer within 5 minutes, matching runs in the
  main process, pausing between pairs.
- **Background analysis progress** shows beside its switch: files left, read and compared this session,
  and the file being read.
- **Cut order**: any arrangement of the five steps is valid (`normalizeCutOrder`). A format arranges its
  own with ▲ ▼ on Breaks › FORMATS, and "Make time by" lists every custom order in use besides the four
  presets.
- **Still text credits over a scene** (`findStillTextCredits`, same frames and setting as the roll pass,
  used when there is no roll): at least 20 s of frames that carry a few lines of sharp, bright strokes,
  not a whole frame of detail, ending in the last minute read. A busy scene can look like text, so these
  are found at 0.35 and always go to REVIEW. On real files it found both films' rolls (0.45) and one
  episode's text credits, inside the stretch series matching found.

**Which source wins**, per mark: what you set by hand (TITLES details) > an NFO or sidecar file >
chapters > matching across the series > the black-frame and text passes. Each mark keeps its source and
a confidence. Low-confidence marks show in LIBRARY › REVIEW (doc 07) for you to accept, move or reject,
with a scrub-bar preview.

**What the format does with them** (each one a format setting, with channel, block and daypart
overrides):

| Setting | Choices | Default |
|---|---|---|
| Recap | keep / cut | keep |
| Title sequence | keep / shorten to the theme's first N seconds / cut (keep the show's title card) | keep |
| Breaks go at | the file's act breaks / even spacing / the format's minutes | act breaks |
| End credits | run / speed up / squeeze with a promo / cut to the last card | squeeze with a promo |
| Post-credits scene | keep / cut | keep |
| Trailing cards and "next week" | keep / cut | cut |
| Order of what's cut to make time | a list you can reorder | trailing cards, recap, credits, title sequence, speed |

The fit then works in that order: it cuts or squeezes what you allow, in your order, before it speeds
up the program, and the §14 solver fills the breaks to the second. A film works the same way: its
credits start lets the credits take up the slack (doc 19 §14), and its trailing logos are trimmed.

**Where it runs:** a LIBRARY › ANALYSE queue (below-normal priority, one file at a time, like loudness
and crop detection today), started for new files when "Analyse new files" is on, or by hand for a
folder or series. Results go into the library index (`rerun.db`) beside the file's other details, so
every channel that airs the file uses them. A file is analysed once; a change to the file (size or
modified time) analyses it again.

**Settings for detection**

| id | Label | Type, choices | Default | Home › card |
|---|---|---|---|---|
| `analyse-new-files` | Analyse new files in the background | switch | on | Library › Analyse |
| `analyse-match-series` | Find intros and credits by comparing a series' episodes | switch | on | same |
| `analyse-text-credits` | Look for credits over picture | switch | off | same |
| `analyse-review-below` | Ask me to check marks below this confidence | choice: never / low / medium | low | same |

**Tests:** fingerprint matching finds a shared stretch at a known offset in synthetic audio; the
priority order picks a hand mark over a found one; content end ignores a trailing black stretch; a
format with "cut trailing cards" gains exactly their length; the tag is never cut; a file with no marks
falls back to today's behaviour.

## C12. The media importer: organised and configured from the start

**What:** one guided IMPORT flow for adding media. Point it at a folder or drive and it works out what
everything is, organises it, analyses it and offers channels built from it. Most of what a person sets
up by hand later (series, seasons, movie or episode, ratings, credits starts, act breaks, ad pool types,
which channel it belongs on) is answered once at import, in a few group decisions.

**Today the pieces exist separately:**
- an incremental scan and file identity (`main/library/scan.js`, `identity.js`);
- tag suggestions grouped by series, one action per group (`library/tagging.js`, LIBRARY › REVIEW);
- NFO sidecars and container tags (`library/local-metadata.js`);
- optional TMDB and TVmaze lookups (plugins, internet only when approved);
- channel presets (`library/channel-builder.js`, LIBRARY › PRESETS);
- C11's analysis.

The importer runs them in order, as one flow, and asks only what it can't work out.

**The steps** (a full page, `openCgPage` in the cable-guide layout, the setup shell's page in legacy;
remote reachable, doc 15):

| Step | What happens | What you decide |
|---|---|---|
| 1. Where | Pick folders or a drive; it remembers them as library roots | Which folders; whether to watch them for new files |
| 2. Scan | Lists every video and audio file; probes length and streams; reads NFOs, tags and chapters | Nothing; it shows progress and can run in the background |
| 3. What is it | Checks show memory first (C12.1); then sorts files into series (with season and episode), movies, music videos, shorts, commercials, bumpers, station IDs, promos and specials, from folder and file names (`S01E02`, `1x02`, `Movie (1994)`), NFOs, tags, length and, if approved, TMDB/TVmaze | Accept each group in one action, or fix it ("these are commercials, not shorts") |
| 4. Clean up | Finds duplicates, multi-part episodes ("Part 1/2"), double episodes, missing episodes in a season, odd files (samples, extras, trailers) | Keep, merge, mark as extra, or skip |
| 5. Details | Fills titles, episode titles, descriptions, ratings, years and art from the best source (C11's priority: yours > NFO > tags > online) | Whether to look online for what's missing |
| 6. Analyse | Queues C11's analysis per series: chapters, content end, intros and credits by matching episodes, act breaks | Run now or overnight; shows an estimate |
| 7. Ads and interstitials | Files sorted as commercials, bumpers, IDs, promos go into the ad pool with their type, length, and a guessed category and decade from their names and folders (C6 traffic fields) | Accept the categories; set any as Handpicked or Rarely |
| 8. Channels | Suggests channels from what was found: one per series with enough episodes, genre and decade channels, a movie channel, a music video channel, a kids' block from kids-rated series, each from a preset with a grid and formats (Part C) | Tick the ones to create; rename, renumber, pick an era |
| 9. Review | A summary: what was added, what's still unsure (sent to LIBRARY › REVIEW), and a preview of the first day of each new channel | Apply, in one undoable step (`commitConfigPatch`) |

**Rules it follows:**
- **Nothing on disk is moved or renamed** unless you ask (an optional "Organise files" step can rename
  into `Show/Season 01/Show - S01E01 - Title.ext`, shown as a list of renames first, undoable from a log).
- **Nothing airs until step 9 is applied**, and existing channels are never changed by an import; new
  files for a series that already has a channel are offered as "add to CH 12".
- **Every guess keeps its source and confidence** (doc 07's evidence rule), so a later scan or a hand
  edit wins and nothing is overwritten that somebody set.
- **Online lookups are opt-in** through the existing plugins and their internet approval.
- **It can be re-run.** Importing the same folder again only handles what's new or changed (the scan is
  incremental), and watched folders run steps 2–7 automatically and leave the decisions in REVIEW.

**How the guesses are made** (pure, in `library/`, testable without files):
- **Naming patterns**: a table of common episode and movie patterns, plus learning from the folder
  itself (if 40 files in a folder follow one pattern, the odd one out is flagged, not guessed).
- **Length**: under 2 minutes with no series pattern is likely an ad, bumper or ID; 20–25 and 40–50
  minutes are likely episodes; over 75 minutes likely a movie; 3–6 minutes in a music folder likely a
  music video.
- **Folders**: names like "commercials", "bumpers", "ids", "promos", "psa", "trailers", "music videos",
  "cartoons" set the type for the whole folder; a year or decade in a path sets the era.
- **Ad categories**: words in names ("car", "toyota", "pizza", "cereal", "toy") map to C6's categories
  through a small editable table; unknown stays uncategorised (separation then ignores it).
- **Series grouping** uses tagging.js's groups, so "accept this series" is one action as today.

**Built so far (2026-12-04, phase 2b first slice):**
- **LIBRARY › IMPORT** (`setup/importer.js`) runs the nine steps on one page. Its decisions are pure in
  `library/importer.js`:
  1. A folder becomes a library location (the new host-only `addRoot`).
  2. Scan, lengths, and the files' own .nfo files and tags.
  3. tagging.js's groups, one tick each.
  4. `findCleanup` finds:
     - duplicates (the bigger copy is kept);
     - episodes in parts;
     - two episodes in one file;
     - gaps in a season;
     - extras;
     - a name or length unlike the rest of its folder.

     Duplicates and extras are left out by default.
  5. Details from step 3's groups.
  6. Analysis: overnight, right away or not now, with an estimate. It turns on background analysis;
     overnight reads only 1–6 a.m. (`analysis.overnight`).
  7. `adEntriesFromImport`:
     - commercials, bump-ins and -outs, station IDs and promos go into the pool with their length;
     - a guessed `category` (a small name table) and `era` from the path are kept on the entry until
       phase 4's traffic fields use them.
  8. `suggestChannels`: today's loop channels.
     - One per series with `import-min-episodes` episodes.
     - Movies (3+), music videos (10+), shorts (10+).
     - A series that already has a channel is offered as an addition to it.
  9. APPLY: the catalogue details, then the channels and pool entries as one undo step
     (`importCommands`), and the first programs of each new channel.
- **Settings:** `import-suggest-channels`, `import-min-episodes`, `import-auto-analyse`.
- **Re-importing** a folder offers nothing new. Live check: a scratch library (two series, a movie,
  commercials, bumpers) imports, airs with breaks from the imported pool, and one undo takes it back.
- **A series that already has a channel** is found by folder, by series name on its files, or by a
  channel named after it, and offered as new episodes for it.
- **Built later (2026-12-04 to 12-09), so phase 2b's own steps are all in:**
  - watched folders (C12.1's note below);
  - **online lookups** (`import-online-details`, off): step 5's LOOK UP MISSING DETAILS ONLINE asks the
    metadata plugins through ctx v13's `ctx.library.registerDetailsSource` (`library/details-sources.js`).
    TVmaze Episodes answers series (episode lists, genres), TMDB Metadata answers movies. Core never
    reaches the internet itself. `onlineDetailUpdates` fills only empty fields, each marked `online:<source>`,
    with genres mapped to the box's own words (`boxGenreOf`);
  - **Organise files** (`import-rename-files`, off): `planRenames` lists `Show/Season 01/Show - S01E01 -
    Title.ext` (a double keeps both numbers, a movie becomes `Title (1994).ext`), never a file a channel
    or the pool uses. The host's `renameFiles` moves the ticked ones with their sidecars (.nfo, subtitles),
    the catalogue follows, and each batch is logged (store row kind `renames`). UNDO RENAMES on IMPORT's
    first page (`undoRenames`) puts them back, and every channel and pool entry follows (`remapPathCommands`,
    one undo step);
  - **parts kept together**: a 'parts' finding is ticked "keep the parts together as one episode" by
    default. `mergeParts` puts them back to back with a shared `partOf` and "(part 1 of 2)" titles, and
    `core/play-order.js` moves such a run as one unit in every order (no `partOf`, no change);
  - **double episodes split**: FIND WHERE THEY SPLIT reads each one's chapters and fades (the host's
    `detectBreakMarks`), and `doubleSplitAt` takes a chapter near the middle, else a strong fade there, else
    nothing. `splitDoubles` airs the two as parts of the file, numbered;
  - **genre, decade and kids' channels**: `suggestThemeChannels` offers a shuffled mix when 20 or more
    programs from two or more shows share a kids' rating or genre, a genre or a decade, offered unticked
    (they share programs with the series channels). Grid versions wait for phase 5;
  - **a full page**: in the cable-guide layout the TV menu's SETUP › IMPORT MEDIA opens the same flow as an
    `openCgPage` page over the TV (`openImportPage`); in legacy it opens setup's IMPORT page.
- **Still waiting on later phases**, as the build plan says: step 7's traffic fields (phase 4) and step 8's
  grid, formats per slot and presets (phases 5 and 10).

### C12.1 Show memory: the importer learns each show

**The goal:** the first time a show is imported, it takes a few confirmations. Every time after, a new
file of that show (one episode, a season, a different rip, a file holding two stories, or one story on
its own) is recognised, split, named, analysed and slotted into its channel with no questions.

**A show profile** is kept per series in the library index (`rerun.db`, a new `show_profiles` table,
append-only migration). It's built from what was confirmed at import and grows with every import:

| Part | What it remembers | Learned from |
|---|---|---|
| Identity | The series' ids at each metadata source (TMDB, TVmaze), its names and spellings ("Show", "Show (1999)", the folder names used) | The first confirmed match |
| Naming | The file and folder patterns its files came in, per source folder | Each import |
| Shape | Whether a half hour holds one story or two (or three), typical story and file lengths, cold open or not | Confirmed splits |
| Sound signatures | Audio fingerprints of the theme, the title-card sting before each story, the credits music, the end logos | C11 matching, confirmed once |
| Picture signatures | Perceptual hashes of the title sequence, each story's title card (its background and layout, without the title text), the end card and logos | Confirmed marks |
| Known episodes | For every episode and story seen: its title, season and number, its title-card frame hash, a short audio fingerprint, its length | Each confirmed file |
| Marks | Where the intro, cards, act breaks and credits usually sit, relative to the start and end | C11, confirmed |
| Programming | The channel, slot, format, rotation and ad rules it was given | The importer's step 8 or later edits |
| Corrections | What the user changed ("this is season 2, not 3", "not a two-parter") | Every correction |

**How a new file is recognised**, cheapest first, stopping as soon as one is sure:

1. **The file's own name and folder**, against the profile's naming patterns (`Show S03E14`,
   `Show - 3x14a`, a folder named after the show).
2. **A known episode**: its short audio fingerprint matches one already seen, so it's a re-import or
   another copy. The match is exact; nothing else is needed.
3. **The show's signatures**: the theme or the title-card sting is in the file, so it's this show even if
   the name says nothing ("VIDEO_TS_01.mkv", "Saturday tape 3").
4. **Which episode**:
   - a title card whose picture hash matches a known story's card → that story;
   - otherwise the card's title text, read by OCR (optional, below), fuzzy-matched against the series'
     episode list from TMDB or TVmaze, including stories listed together ("Title A / Title B");
   - otherwise length and order: the next unseen numbers in a season the user picked.
5. **Online lookup** for anything still unknown, only with a metadata plugin approved.

**Files with two (or more) stories in them**
- The profile knows the show's shape. Each story begins with the title-card sting and card, so the
  boundaries are found by matching those signatures, then snapped to the nearest black or cut.
- The file is **not cut**. Each story becomes a **segment item** in the library: the file plus an in and
  an out point, with its own title, number, card and credits. Nothing is re-encoded.
- A single story imported on its own (an 11-minute file) is the same kind of item with the whole file
  as its range, so the two forms can be mixed in one rotation.
- How they air is a format choice, per channel or slot: **pair them as released** (the two stories that
  came in one half hour stay together), **pair in order** (story 1+2, 3+4), or **pair at random** with
  no repeats inside the rotation window. A pair fills a half-hour slot with the format's breaks
  between and after the stories, as real broadcasts did.
- For anything that needs a real file (the Tape Deck, export), the Splicer (`main/splicer/`) can cut
  segment items into files on request.

**Slotting it straight in**
- A recognised file of a show that already has a channel and slot is added to that show's episode list
  in its place (season and number order), so the grid's rotation (C4) picks it up when its turn comes.
  New episodes can be flagged NEW for their first airing.
- With "Add to the show's channel without asking" on, this happens during the background scan and shows
  only as a line in the import summary: "3 new episodes of Show added to CH 12".
- A new show with no profile goes through the guided steps once.

**Teaching it a new show** (the first import of a series):
1. The importer picks one file and shows its timeline with what it found: intro, title cards, act breaks,
   credits, end logos.
2. You confirm or drag each mark, and say how many stories the file holds. This takes about a minute.
3. It applies the result to every other file of the show and lists only the ones that don't match the
   pattern, with the reason ("no title card found", "length 44 min, expected 22").
4. The profile is saved, and the next import of the show needs nothing.

**Sharing profiles**
- A profile can be exported as a small `.rtvshow` file and imported on another box. It holds
  signatures, marks, names and ids, never media. The same file could come in a channel package (doc 08).
- Profiles stay local unless exported. Nothing is uploaded.

**OCR (optional)**
- Reading title-card text needs OCR, which isn't bundled. Two routes, both opt-in:
  - the operating system's own OCR on Windows (`Windows.Media.Ocr`, through a small main-process
    helper), so nothing is downloaded;
  - a plugin (a new `ocr` capability), for other platforms or better engines.
- Without OCR, cards are still matched by picture once a story has been confirmed once, and new stories
  fall back to the episode list's order.

**Engine work this needs**
- **Segment items in the schedule**: a playlist entry with `inS` and `outS`. Its `duration` is
  `outS - inS`, playback seeks to `inS + offset` (`seekOffsetOf`) and stops at `outS`, and breaks,
  credits and found marks are read relative to the segment. Plans stay pass-independent; airing copies
  keep the range (`plainFileEntry` copies it).
- **Pairing** as a format feature (C3): a format with `stories: 2` takes two items per slot from the
  rotation.
- **Profiles in `rerun.db`** with migrations; signatures stored compactly (fingerprints as packed
  arrays, hashes as 64-bit values).
- **Matching** runs in a utility process with the analysis queue (C11), one file at a time, below-normal
  priority.

**Built so far (2026-12-04, phase 2b, show memory first slice)** (`main/library/show-memory.js`):
- **Storage:** profiles live in the library index as their own row kind (`shows`), so no schema step.
  A profile keeps:
  - identity (names, folder names);
  - naming (folders, example names);
  - shape (typical length);
  - sound: the title sequence and credits music, packed fingerprints from the best-matched episode, at
    most 90 s and 60 s;
  - every episode's 30 s print from 40% in;
  - the usual marks;
  - corrections (kept, not yet written).
- **Learning:** after an IMPORT is applied, each accepted series (and each already-named series in the
  import) is learned in the background: fingerprints (cached), the series match for its intro and
  credits, then the profile. Learning again grows it.
- **Recognising** (`recognize`), on the next import, for files whose names don't say which episode:
  - a known episode's print in the file: that episode, at 0.95;
  - the show's theme in its first 10 minutes: the show, at 0.7–0.9;
  - its credits music in the last 8 minutes;
  - a folder its files came from, at 0.6.

  It goes in as evidence beneath the file's own .nfo, so step 3's groups pick it up.
- **On the page:** IMPORT lists the shows it remembers, with EXPORT (an `.rtvshow` file: signatures,
  marks and names, never folders or media), FORGET and IMPORT A SHOW. Setting `import-show-memory`.
- **Checks:** a re-encoded, renamed copy is known as exactly its episode, a new episode by its theme,
  and an unrelated file not at all, in unit tests, with real ffmpeg, and live in the app.
- **Watched folders** (`library/import-watch.js`, `import-watch-folders`, on): an import marks its folder
  watched (`root.watch`). Every hour the window that owns background jobs:
  - scans each watched folder (a scan reports `addedItems`);
  - reads the new files' lengths;
  - recognises the new files by sound.

  With `import-auto-add-known` (off by default), new episodes of a show that already has a channel
  (a name, or a recognition at 0.85 or more; never the folder alone) join the end of its loop.
  Everything else waits for IMPORT. IMPORT shows the last check, with CHECK NOW.
- **Adding to a running channel keeps what's on air** (both IMPORT and the watch): the anchor moves
  through `library/reanchor.js`, and the new episodes appear from the next loop.
- **NEW for the first airing** (`import-new-flag`, on): added episodes carry `addedAt`. `episodeStatusAt`
  reads NEW EPISODE on the first airing after it (the previous airing a loop earlier came before), then
  REPEAT. Pure, with no history.
- **Fixed along the way:** `plainFileEntry` wrote a trimmed program's content end back as the file's
  length (from 2a's trailing-black trim); plans now carry `fileS` when they differ.
- **Files with two stories:**
  - **Finding the split.** Series matching marks `story2`: a short stretch (2.5–30 s) that the
    episodes share in their middles (30–70%), after the title sequence. That is the title-card sting
    before the second story. The split (`atS`) is snapped back to the start of the quiet within 3 s
    before the sting (`storyCutAt`).
  - **Matching changes that made a 5 s sting findable.** A code now votes with its twins one bit
    away, and 24 candidate offsets are checked instead of 8. On real series the results didn't
    change, except one credits mark that became more confident, and no false second story appeared.
  - **Show memory** learns `shape.storiesPerFile` (2 when most episodes have a story2) and the sting
    as a signature. `recognize` then returns `storyAtS` for a new file of the show.
  - **IMPORT, step 4:** LOOK FOR TWO STORIES (the host-only `findStories`), then "air each story on
    its own". Setting `import-split-stories`: ask (look when I say) / always / never.
  - **Splitting:** `splitStories` turns each file into two parts of itself (phase 2's `inS`/`outS`,
    nothing re-encoded, titled "(1 of 2)" and "(2 of 2)"), kept in order, so the two stories from one
    half hour stay together ("pair as released"). The folder watch splits a known two-story show's new
    files the same way.
  - **Checks:** synthetic, and live on generated clips: each split within a second, six parts from
    three files, and playback seeks inside the file. The real two-story series in the user's library
    shares no sound between episodes (its theme was cut in those copies), so it couldn't be used.
- **Show memory, the rest (2026-12-04):**
  - **Picture signature:** the title sequence's frames (9x8 grey difference hashes, one a second) from
    the best-matched episode, learned with the show. A file the sound doesn't place has its first ten
    minutes read at two frames a second, and is known by its picture when half the signature's
    detailed frames have a close match (`how: 'picture'`). On a real series: 0.94 for the same show,
    0.03 or less for another.
  - **Corrections, kept and winning:**
    - NOT THIS SHOW on a recognised file stores the file's 30 s print, so it and any renamed copy are
      never offered for that show again.
    - Renaming a series in IMPORT's step 3 stores "call it this", so the next import maps the old name
      to it (`showRenames`).
    - An exported profile carries the renames, never the refused files.
  - **Teaching a show:** TEACH on a series group compares a few of its files and opens one with its
    marks (title sequence, credits, a second story) to confirm or move with a player and a scrub bar.
    SAVE WHAT IT LEARNED:
    - takes the signatures and picture from the confirmed stretches (`teach`);
    - checks the show's other files against it, listing the ones that don't fit, with the reason (no
      title sequence or credits music, no second story, length unlike the rest);
    - adds the rest as known episodes.

    What was taught wins over later automatic learning.
  - **The show's page:** DETAILS lists everything it remembers, with FORGET by part (sound and
    picture, episodes, marks, folders, corrections) as well as the whole show.
  - **Pairing stories** (`import-story-pairing`): as released, or at random, where a new channel of
    split files plays its stories shuffled with a new pairing each day (play order 'shuffle').
  - **Fixed:** a profile grown again stored a file learned without its season and number twice.
- **The rest of C12.1 (2026-12-09):**
  - **Title cards by picture:** learning a show reads each episode's cards (8 s at 2 frames a second, after
    the title sequence for the first story and after the sting for the second; `cardWindows`) and keeps them
    on the episode (`cards`). A file the show is known in but whose sound names no episode has the same
    places read; a card that clearly wins (0.6 of its frames, 0.2 ahead of the next) names the episode
    (`how: 'card'`) and, for the second story, `story2`. FORGET sound and picture forgets the cards.
  - **OCR** (`import-ocr`: off / Windows OCR / a plugin): READ TITLE CARDS reads each two-story file's
    cards and each recognised file still without an episode. Windows OCR is `main/library/ocr.js`
    (Windows.Media.Ocr through a short PowerShell script, nothing downloaded); a plugin reads frames the
    host hands it through ctx v13's `registerTextReader`. `cardTitleText` drops the show's name and credit
    lines; `matchEpisodeTitle` matches the rest to the show's episode list (online, or show memory's
    titles), either half of a "Title A / Title B" entry. Split parts take the story's title and number, and
    show memory learns each story's title.
  - **Pair in order** (`import-story-pairing` 'order'): `storiesInOrder` sorts split parts by their own
    numbers, so stories released out of order air 1+2, 3+4.
  - **Not yet:** pairing per slot of a format, which needs phase 5's slots.

**Settings for show memory**

| id | Label | Type, choices | Default | Home › card |
|---|---|---|---|---|
| `import-show-memory` | Remember each show's look and sound to recognise it next time | switch | on | Library › Import › Show memory |
| `import-auto-add-known` | Add new episodes of known shows to their channel without asking | switch | off | same |
| `import-split-stories` | Split files that hold more than one story | choice: ask / always / never | ask | same |
| `story-pairing` | Pair stories in a half hour | choice: as released / in order / at random | as released | Library › Import today (as `import-story-pairing`); Breaks › Formats and per slot with phase 5 |
| `import-ocr` | Read title cards to name stories | choice: off / Windows OCR / a plugin | off | Library › Import › Show memory |
| `import-new-flag` | Mark newly added episodes NEW for their first airing | switch | on | same |

Each show's profile also has its own page in LIBRARY (the series' page), listing what it remembers, with
FORGET (clear a part) and EXPORT.

**Tests:**
- a profile built from fixture clips recognises a renamed copy by audio and a new file by its sting;
- a synthetic two-story file is split at the card stings within half a second, and each segment plays
  only its range;
- a single-story file and a split story share one rotation;
- pairing as released, in order and at random fills a half hour with no repeat in the window;
- a known story's card hash names a re-encoded copy;
- a correction is kept and wins over the next guess;
- an exported profile imported on a clean library recognises the same fixtures;
- segment items keep their range through `plainFileEntry`, the time machine and the guide.

**Live check:** teach a fixture show from one file, then import ten more with meaningless names,
including two-story files and single stories; all are named, split and slotted; the channel airs two
stories per half hour with breaks between.

### C12.2 Settings and tests for the importer

**Settings**

| id | Label | Type, choices | Default | Home › card |
|---|---|---|---|---|
| `import-watch-folders` | Watch imported folders for new files | switch | on | Library › Import |
| `import-auto-analyse` | Analyse new files after import | choice: right away / overnight / never | overnight | same |
| `import-online-details` | Look up missing details online | switch | off | same (needs a metadata plugin) |
| `import-suggest-channels` | Suggest channels after an import | switch | on | same |
| `import-rename-files` | Offer to rename files into Show/Season folders | switch | off | same |
| `import-min-episodes` | A series needs at least this many episodes for its own channel | number 1–100 | 13 | same |

**Tests:** naming patterns over a fixture list of real-world-style names (with expected series, season,
episode, year); length and folder rules; a folder with one odd file flags it; re-importing changes
nothing; a file someone edited keeps their values; channel suggestions from a fixture library match a
golden list; step 9 is one undo.

**Live check:** import a scratch folder of short test clips named like a real library (two series, a
movie, a commercials folder, a bumpers folder); accept the defaults; the new channels air with breaks
from the imported pool and episodes in order.

## C13. The Splicer, rebuilt as the importer's recordings path

**Today** (LIBRARY › SPLICER, `main/splicer/`, `setup/splicer.js`, `library/splice-plan.js`): a
separate page for compilation recordings (a tape or rip with shows, commercials and bumpers back to
back).
- **Finding cuts:** black, silence, scene changes and a recurring logo card.
- **Editing:** an editor for keeping, nudging and merging cuts and naming clips, plus a finder for
  commercials that aired twice.
- **Output:** writes real files (smart cut: a frame-accurate start at near stream-copy speed), sorted
  into folders by length, then hands episodes to a channel and ads to the pool. COMBINE CLIPS joins
  files.

It works, but it sits apart from everything above: it cuts files that the importer would then have to
recognise again, and what it learns from one tape is forgotten by the next.

**The redesign in one line:** a recording is just another thing the importer can import. Its pieces
become segment items (C12.1) that point into the recording, recognised with show memory and a new ad
and station memory, and nothing has to be cut into files unless you want files.

**Built so far (2026-12-05, phase 2c first slice):**
- **Spotting.** IMPORT's step 3 spots recordings: a file named like one ("tape", "as aired", "with
  commercials", from 5 minutes) is read at once (`import-detect-recordings`). Any other file of half an
  hour or more that isn't named like an episode or a film gets IS IT A RECORDING?.
- **Pieces** (`main/library/recordings.js`, the host's `findPieces`):
  - breakdetect's black-and-silence pass (cached in `rerun.db`), cut by the Splicer's own pure
    `mergeBoundaries` / `edgeTrim` / `clipsFromCuts`;
  - sorted by length: bumpers up to 12 s, commercials up to 125 s, program;
  - a program's acts grouped into episodes (a new one at a show's title sequence, or past about an
    episode's length).

  On the fixture tape: two acts, ads of 30, 30 and 15 s, and a 7 s bumper, read in 2.5 s.
- **Recognising.** Each act goes to show memory, and the episode's recognition spreads to all its acts.
  Each ad goes to ad memory.
- **Ad memory** (C13.2, row kind `ads`):
  - every commercial a recording import confirms keeps its first 60 s of fingerprint, its length and its
    copies (file, in point, picture width);
  - the same ad on another tape is known (80% of the shorter matches and the lengths agree) and isn't
    added again;
  - a cut of it (15 s of a 30 s ad) is linked as a version (`versionOf`);
  - a copy at least 25% wider is offered as the better copy and swapped into its pool entry (linked by
    `memoryId`).

  `import-ad-memory` switches it.
- **Applying** (`recordingSuggestions`):
  - the episode's acts join the show's channel (or a new one) as parts of the tape, titled
    "Show 1x2 Title (part 1 of 2)";
  - the tape's commercials and bumpers go into the pool as parts too;
  - nothing is cut or re-encoded.

  Each piece's type can be changed (program, commercial, bumper, leave out).
- **Airing the whole tape** (C13.5, `tapeChannel`, setting `import-tape-airs`), on a Recordings channel:
  - **as recorded**: the file itself, with no ads of the channel's own;
  - **with fresh ads**: its acts as parts, each carrying `recordedBreakS`, the length of the tape's own
    break after it (or the ads that close the tape). The break plan's `recorded-break` contributor (last in
    `PLAN_CONTRIBUTORS`) lays in one pod filled to that length, bumpers included, and the ordinary cadence
    stays out of such a file;
  - **program only**: its acts with nothing between.
- **Station memory, light** (C13.3): the tape's bumpers and IDs go to ad memory too, with `kind: 'bumper'`
  and the station typed on the recording's row. `findPieces` names the station most of a tape's known
  bumpers belong to (`stationOf`), and the row offers it.
- **Station memory by picture** (C13.3, 2026-12-06): a remembered bumper or ID keeps up to 24 frame hashes of its
  picture (`pictures`, two frames a second, flat frames left out), like a show's title sequence in show memory.
  - A bumper seen again by its sound is remembered again (no new pool entry), so one learned before it had a
    picture gains it.
  - `findPieces` looks at each short piece (35 s or less, up to 80 a tape) that no sound matched against those
    pictures (`matchPicture`, 60% of the kept frames). A match is `how: 'picture'` and names its station, so a
    bumper with a new soundtrack still says which station the tape is from (`stationOf` counts them, `byPicture`,
    and the row says "1 by picture").
  - Applying such a piece adds it to the pool and remembers its sound as a version of the bumper it looks like
    (`pictureOf`), under that station.
- **Promos for a show** (C13.3): an ad-length piece that plays a remembered show's theme, credits or sting music,
  or a known episode's sound, for 4 s or more (`promoFor`, show-memory.js; looser than recognising an episode) is a
  promo for that show. So is a piece marked a promo in the marks editor whose name contains a channel's name
  (`promotedShowOf`). Its pool entry carries `promotes` and airs on the show's channel (`importCommands` ties it,
  to a channel already in the box or one the same import makes). Ad memory keeps the show on the row
  (`promotes`), so the same promo on a later tape is known as one without hearing the show again.
- **A format from a tape** (`formatFromRecording`, core/formats.js): MAKE A FORMAT measures the first
  episode with a break after it: the slot, the program length, each break's share, and a cold open (a
  first act of 5 minutes or less). It is added to BREAKS › FORMATS as the user's own.
- **A station's real format** (C13.3, 2026-12-09): `breakPatterns` (core/formats.js) measures every whole slot on a
  tape (an episode whose last break is on the tape too): its acts and the break after each, to a tenth of a second
  (a gap of black under 10 s inside an act is no break). APPLY keeps them in station memory (row kind `stations`,
  `learnStation`; a tape applied again replaces its own slots) under the station typed on the row, the daypart
  (`DAYPARTS`, guessed from the name by `daypartOf`: "Thursday night" is prime time) and the decade (from the path,
  or picked). STATION'S FORMAT on the row makes "Channel 9, prime time, as recorded" (`formatFromPatterns`): the
  slots of that daypart (narrowed to the decade when any are from it), the slot length and break count most of
  them share, each break's average length. Its break shares are those lengths in seconds, so a slot with the same
  break time airs them to the second (checked through `planFit`); the cold open is the first act's average. Where
  the other breaks fall is still the planner's even spread: a format has no act positions. MAKE A FORMAT's hour
  formats now use an hour grid (on a 30-minute grid the planner ran their shares twice).
- **Settings** (C13.8): `import-station-memory` (bumpers aren't remembered when off, and the row asks for no
  station) and `import-better-copy` (ask: a tick on the piece, ticked; use it; keep the old one).
- **Marks editor model** (C13.4, `library/splice-plan.js`, still importing nothing):
  - piece types (`PIECE_TYPES`: episode, story, commercial, bumper, station ID, promo, PSA, trailer, leave
    out), each exporting to one Splicer folder (`setPieceType`);
  - `splitAt` (the half before keeps its name and type);
  - marks (`addMark` / `moveMark` / `setMarkDropped` / `marksOf`): a point or a stretch with its source and
    confidence; moving one makes it the user's own;
  - `modelFromPieces` / `piecesFromModel` take the importer's pieces in and back out unchanged.

  **The editor screen** (`setup/marks-editor.js`, `openMarksEditor`): the recording's player over two lanes
  (the pieces by type with their cuts, and the marks with their source and confidence in the tooltip), a
  toolbar (SPLIT HERE, ADD A MARK HERE, and for the selected cut or mark: nudge by a frame or a second, END
  HERE, PLAY ACROSS IT, DROP / RESTORE; arrow keys and Delete do the same), and the pieces list (what each
  is, its name, play, MERGE WITH NEXT). IMPORT opens it with EDIT PIECES on a recording; saving goes through
  `piecesAfterEdit`, which keeps a piece's recognition when its range didn't change and gives a split act
  its episode and show.

  **The Splicer page uses it too** (LIBRARY › SPLICER's PREVIEW CUTS / REVIEW CUTS): the editor's slot options
  (`header`, `toolExtras`, `middle`, `pieceExtra`, `actions`, `idPrefix`, `clipOptions`, `marks: false`) carry the
  Splicer's own parts: the recording picker, USE THIS FRAME AS THE LOGO, the cut pictures, the naming row, the
  REPEAT OF chips and the FIND REPEATS / DON'T SAVE REPEATS / SPLIT THESE CLIPS row. A clip's "Goes to" folder is
  now the editor's finer type (a station ID or promo still splits into its folder).

  **Teaching a show** (IMPORT's TEACH) opens the sample file in it: the title sequence and credits matching
  found sit on the marks lane (source and confidence in the tooltip), ADD A MARK HERE offers just those two,
  and a second story is a split (`teachModel` / `teachMarksOf`, setup/show-memory-ui.js); SAVE WHAT IT LEARNED
  sends what the lane says. **REVIEW › MARKS TO CHECK** keeps ACCEPT and REJECT on each row, and EDIT MARKS
  opens the file's marks in the editor (`reviewModel`, library/break-marks.js; a rejected mark shows dropped).
  SAVE MARKS turns the edits into the same decisions (`reviewDecisions`: dropped is rejected, moved or restored
  is moved, a mark to check left alone is accepted) as one undo step. Both keep their editor across a redraw
  of the page, so a library refresh doesn't stop the player or lose the selection. The editor gained
  `markKinds` and `piecesList` options for this.
- **Export** (C13.6): EXPORT PIECES writes the kept pieces through the Splicer (`splitRecordingPieces`, one
  `splitPlan` run listed in JOBS as an export), into episodes / commercials / bumpers folders beside the tape.
- **One JOBS list** (C13.7): `library/jobs.js` is the registry (pure: add, update, log, finish, cancel, list;
  the last 40 finished are kept) and `setup/jobs-list.js` draws it, the same list on LIBRARY › IMPORT (under the
  import) and on the Splicer page (where RUNS was). In it: the Splicer's runs (finding cuts, cut pictures and
  repeats are analysis; splits, combines and EXPORT PIECES their own kinds; CANCEL and OPEN FOLDER as before),
  IMPORT's reading of a recording for its pieces, reading and learning a show to teach it, FIND FADES (with
  CANCEL), FIND ACT BREAKS, and background analysis, one job per file read or series compared. The host side is
  unchanged: the Splicer's queue still runs one at a time, and the rest each run where they did.
- **The Splicer under IMPORT** (C13.7): LIBRARY › IMPORT has a FOLDERS / RECORDINGS strip (`data-goto-subtab`), and
  RECORDINGS is the Splicer page. Its sub-tab keeps its id (`librarysplicer`) with a hidden button marked
  `data-subtab-parent="libraryimport"`, so IMPORT stays lit (`is-parent-active`), the breadcrumb, search paths and
  Go to actions read Import › Recordings, and every old link to the page (settings homes, the update card, the UI
  suite) still lands on it. Search finds it by its old name too (Open the Video Splicer).
- **Engine:** a pool entry's file can have `inS` / `outS`. The break player starts at the in point and
  stops at the out point (checked live: a 15 s ad inside the tape played from 633.2 s and stopped at
  648.3 s).
- **Not yet:**
  - a station's logo bug in the corner of its programs (position and look, for doc 19 identity bundles);
  - a format's act positions (a station's real format keeps them, the planner doesn't use them yet);
  - a STATIONS list to see and forget what station memory holds (`listStations`, `forgetStation` exist);
  - traffic fields from the tape's date (needs phase 4).

### C13.1 How a recording comes in

1. **Detected at import.** Step 3 ("What is it") spots a recording: a long file with many short
   stretches between black-and-silence gaps, or one where show memory finds a show plus a lot of
   unrecognised material. It asks "This looks like a recording with ads: split it?" A folder can be
   marked "These are recordings" to skip the question.
2. **Cuts are found** by the same detectors as today (`main/splicer/cuts.js` and its signals), run in the
   shared analysis queue (C11) instead of a separate job runner.
3. **Pieces are recognised**, best source first:
   - **show memory** (C12.1) names the episode stretches and finds their title, cold open and credits;
   - **ad memory** (C13.2) names commercials it has seen before, on any tape;
   - **station memory** (C13.3) names the network's or station's bumpers, IDs and promos;
   - what's left is sorted by length, as today, and marked to check.
4. **You review** in the marks editor (C13.4) only what it wasn't sure of.
5. **Apply**: episodes join their show (and its rotation), ads and bumpers join the pool with traffic
   fields filled in, and the recording itself is kept as one item, so it can also air as recorded
   (C13.5).

### C13.2 Ad memory

The "aired twice" finder grows into a library-wide memory of every commercial:
- Each confirmed ad keeps a short audio fingerprint and a few picture hashes, its length, its advertiser
  and category (C6), and where it came from (which recording, which year, which channel if known).
- **The same ad on a later tape is recognised** and isn't added to the pool again. If the new copy is
  better (higher resolution, longer at the edges, no tracking lines), you're offered "use the better
  copy", and the pool entry switches to it.
- **Versions** (the same ad cut to 15 and 30 seconds) are linked, so separation and frequency count
  them as one advertiser.
- The recording's date gives the ad a decade and a season (a toy ad recorded in December is a holiday
  flight), which become its traffic fields as suggestions.

### C13.3 Station memory

Like a show profile, for a network or local station seen on recordings:
- its bumpers, IDs, promos and "we'll be right back" cards (picture hashes and audio stings);
- its logo bug (position and look), so the logo bug can be recreated on a channel (doc 19 identity
  bundles);
- **its real format**: the measured length and position of every break in each recorded hour, per
  daypart and decade. One click turns it into a format (C3), "as recorded from this station", so a channel
  can run the exact break pattern a real station used.

### C13.4 One marks editor for everything

Today's cut editor becomes the one timeline editor that every part of this doc uses:
- the Splicer's cuts;
- teaching a show (C12.1);
- reviewing C11's marks (intro, act breaks, credits);
- a file's TITLES details.

It has lanes: a picture strip, the waveform, the found cuts and marks (with source and confidence), and
the labelled pieces. Actions: add, nudge, drop and restore a cut; merge or split pieces; name a piece;
say what it is (episode, story, commercial, bumper, ID, promo, PSA, trailer, skip). Keyboard and
remote both work (doc 15), with a remote picker for the type. The data model stays
`library/splice-plan.js`, extended with marks and pieces, and stays pure and tested.

### C13.5 Airing a recording as recorded

A recording can be put on a channel as itself: a slot or an exception (C9) plays the tape exactly as it
aired, original ads and all ("Thursday night, 1993, as broadcast"). Options per slot:
- **as recorded**;
- **with fresh ads** (the tape's breaks refilled from the pool to the same lengths by the §14 solver,
  like an affiliate's local avails);
- **program only** (the episodes, formatted like any others).

### C13.6 Files, when you want them

Cutting real files becomes an EXPORT action, not the default:
- export any piece, a whole show's pieces, or every ad, with today's smart cut;
- COMBINE stays as "join pieces into one file" (and the Tape Deck uses the same exporter);
- a **virtual join** also exists: two parts of a two-parter recorded on separate tapes become one item
  that plays the pieces in order, with no file written.

### C13.7 What moves where

| Today | After |
|---|---|
| LIBRARY › SPLICER page | LIBRARY › IMPORT › Recordings tab; the old menu entry and search action open it |
| `main/splicer/service.js` job runner | The shared analysis and export queue (one JOBS list for analysis, splits and exports) |
| `cuts.js`, `smart-cut.js`, `combine.js`, `logo-detect.js` | Kept, pure parts unchanged; called by the importer and the exporter; still usable from the command line |
| Clips sorted into folders by length | Pieces in the library, named and typed; folders only on export |
| "Aired twice" | Ad memory (C13.2) |
| Logo card reference images | Station memory signatures (C13.3) |
| Remembered folders (`video-splicer/settings.json`) | Carried over as import roots and export folder defaults |

Splits already done stay as they are: their files import like any other files, and show and ad memory
recognise them.

### C13.8 Settings

| id | Label | Type, choices | Default | Home › card |
|---|---|---|---|---|
| `import-detect-recordings` | Spot recordings with ads in them | switch | on | Library › Import › Recordings |
| `import-ad-memory` | Remember commercials to recognise them on other recordings | switch | on | same |
| `import-station-memory` | Remember networks' and stations' bumpers, IDs and break patterns | switch | on | same |
| `import-better-copy` | When a better copy of a known ad turns up | choice: ask / use it / keep the old one | ask | same |
| `recording-airs` | A recording on a channel airs | choice: as recorded / with fresh ads / program only | as recorded | per slot |
| `export-cut-mode` | Cut exported files | choice: smart cut / exact (re-encode) / fast (keyframes) | smart cut | Library › Import › Export |

### C13.9 Tests

- a fixture recording (two episodes, eight ads, four bumpers) splits into the right pieces;
- an ad from one fixture tape is recognised on another, and the better copy is offered;
- 15 and 30 second versions link to one advertiser;
- a station's measured break pattern becomes a format that reproduces it to the second;
- "as recorded", "with fresh ads" and "program only" each air the right thing and keep the tape's length;
- segment pieces play only their range;
- export produces the same files as today's splitter for the same cuts (golden test over
  `tests/splicer.test.js` fixtures);
- `splice-plan.js` and `cuts.js` still agree.

**Live check:** import a fixture tape with an episode of a taught show and ads, one of which was
imported from another tape before. Expected: the episode is named, the known ad is recognised, and the
rest is offered for review. Then put the tape on a channel "as recorded" and "with fresh ads".

## C14. AI help for the memories: built in, or Claude

**What:** AI that answers the questions the importer can't answer from the file alone, and writes the
answers into show, ad and station memory as suggestions. Three connections answer through one
interface:
- **RerunTV's own built-in AI** (C14.4), which runs on the PC;
- **your own Claude Code**, on your Claude plan (C14.3);
- **a Claude API key** (C14.3).

None is needed: everything in C11–C13 works without AI. It earns its keep on the first import of a
show, on recordings full of unknown ads, and on files named nothing useful.

### C14.1 What it does

| Job | What it sends | What comes back (structured) |
|---|---|---|
| **Which show and episode** is this file | File and folder names, length, 3–6 small frames (the title card, the first seconds, the end card), and the series' episode list if a metadata plugin has one | `{ series, season, episode, stories: [{ title, number }], confidence, why }` |
| **Read a title card** | The card frame | Its title text. This replaces OCR (C12.1) for anyone using the plugin |
| **Teach a show faster** (C12.1) | Frames around each found mark | Which mark is the title sequence, a story card, credits start, a logo |
| **What is this ad** | 3–4 frames, the file name, length, the recording's date if known | `{ advertiser, product, category, decade, season, isPsa, isPromo, promoFor }` filling C6's traffic fields |
| **What is this piece of a tape** (C13) | Frames from an unrecognised piece | Bumper, ID, promo (for which show), PSA, news tease, which network or station |
| **Is this the same ad** | Frames from two candidates that fingerprint matching couldn't settle | Same / a different version / different |
| **Build me a schedule** | The request in words ("a 1994 Saturday morning", "a sitcom night like 1989"), with read-only tools over the library and the formats | A proposed grid (C2), shown as a `proposeEdit` preview; nothing applies until you accept it |

The schedule builder uses tool use: Claude can list series, episodes, formats and channels through
read-only tools the plugin defines, and returns a grid in a fixed schema. It never writes config itself.

### C14.2 How its answers are used

- **Answers are evidence, not facts** (doc 07's rule). Each is stored with source `claude`, the model
  and a confidence, at this rank in C11's order: yours > NFO or sidecar > chapters > an exact
  fingerprint match to a known episode > **Claude** > name, length and folder guesses.
- **Asked once.** An answer goes into the show, ad or station profile, so the same file, ad or card is
  never sent twice, and later imports of the show use the memory with no call at all.
- **Below a confidence the user picks**, an answer goes to REVIEW with Claude's one-line reason
  ("the card reads 'Title A'; episode list has it as S02E05a").

### C14.3 Connecting to Claude: your subscription or an API key

| | **Your Claude Code** (a subscription) | **API key** (pay per use) |
|---|---|---|
| What it uses | The Claude Code already installed on this PC, signed in with the person's own Claude plan (Pro or Max), run headless (`claude -p` with JSON output) | An Anthropic Console API key, through the official SDK |
| What it costs | Comes out of the plan's usage limits; no bill | Per token; the estimate, monthly limit and half-price batches below apply |
| Big imports | Limited by the plan's usage limits; the queue spreads calls out and pauses when a limit is hit, resuming later | Fast; overnight batches |
| What works | Every job in C14.1, one question per run. No batches; no dollar estimate (a count of questions instead) | Everything |
| Speed | Slower: each question starts a Claude Code run | Fast |
| Set up | Detected automatically if `claude` is on the PATH and signed in; nothing to paste | Paste a key once |
| Who it's for | One person using their own subscription on their own PC. Not offered on a LAN viewer, never shared with other boxes, and the plugin doesn't sign anyone in: it only runs the Claude Code the person installed themselves | Anyone, including heavy imports |

- **Choosing:** the plugin page shows both. With Claude Code detected and no key, it uses Claude Code.
  With both, a setting picks, and "use the API for big imports" can send imports over a set size to the
  API.
- **The same requests either way.** The plugin builds one question (instructions, frames written to a
  temporary folder for Claude Code to read, the JSON schema it must answer in) and hands it to whichever
  connection is in use. The answer is checked against the schema the same way, so the rest of C14 doesn't
  know which one ran.
- **Claude Code runs locked down:** a temporary working folder holding only that question's frames, no
  tools beyond reading those files, no network tools, a time limit, and the folder deleted afterwards.
- **Terms.** Using your own subscription through your own installed Claude Code is personal use. The
  plugin's page links to Anthropic's current terms, and the Claude Code connection is described as for
  the person's own use.

### C14.4 RerunTV's own AI, built in (nothing leaves the PC)

A third way to answer the same questions, and the default: AI that ships with RerunTV and runs inside
it. No account, no server to install, no cost per question. It lives in core (`main/ai/`), not in a
plugin, and answers through the same `assist` interface, so the importer, the memories and REVIEW don't
change.

**What's built in, in three layers** (each one useful without the next):

| Layer | What it does here | Model kind | Download |
|---|---|---|---|
| **1. Senses** | Speech to text (transcripts of ads, promos, teases, dialogue); text in pictures (title cards, ad phone numbers, "TONIGHT 8/7c"); a picture embedding for every frame it looks at | A small Whisper-class speech model, an OCR model, a CLIP-class picture model | About 300–600 MB, once |
| **2. Learner** | Learns from what you confirm: every confirmed show card, ad, bumper and ID becomes an example, and new pieces are named by their nearest confirmed examples (picture embedding, transcript and fingerprint together). No training run and no GPU needed; it gets better with every confirmation | No extra model: a nearest-neighbour index over layer 1's embeddings, stored with the memories | None |
| **3. Looker** | The C14.1 questions in words: which show and episode from frames and names, what's this ad, what's this tape piece, a draft schedule | A small open vision-language model, quantised | 1–4 GB depending on the size picked; optional |

**The Learner is the heart of "memory".** It's what makes the second import of anything near-instant:
- a story card you confirmed once is recognised in a different rip, colour or crop by its embedding;
- an ad you named once is named again on any tape, even in a different edit, by picture plus words;
- a station's bumper style is recognised from a few examples, so a never-seen bumper of that
  station is named with it.

It needs only layer 1, works on any PC, and its examples live in `rerun.db` with the show, ad and
station profiles (C12.1, C13). Exporting a profile exports its examples (embeddings only, never
frames).

**How it runs**
- **Runtime:** ONNX Runtime in an Electron utility process (the analysis queue's, C11), using the
  graphics card where the runtime supports it (DirectML on Windows, CUDA where installed) and the CPU
  otherwise. Layer 3 uses a llama.cpp-based runtime embedded the same way. Both are native modules
  rebuilt for Electron by electron-builder, for Windows and the Linux AppImage. **Which libraries and
  which models is the spike's question** (Part F, phase 2d): the plan fixes the layers and the
  interface, not the vendor.
- **Not in the installer.** Models are downloaded inside RerunTV when the person turns a layer on. The
  prompt shows each model's name, source, licence and size, and nothing downloads without their yes.
  Only models whose licences allow this (Apache, MIT and the like) are offered, and each download is
  checked against a checksum.
- **Kept out of the update backup.** Models are large and replaceable, so they live in a models folder
  beside userData (not inside it). `backupUserDataForUpdate()` and the restore list
  (`OWN_DATA_ENTRIES`) never copy them, and an update can't wipe them either.
- **Fits the PC.** On first use it checks memory and graphics and offers the layer-3 size that fits
  ("small: works on this PC, slower" / "medium: recommended for your graphics card"), or suggests
  staying with layers 1–2.
- **Polite.** One model loaded at a time, unloaded after a few idle minutes, below-normal priority,
  and by default only while the TV isn't playing, so it never stutters playback.

**For people who already run models:** a setting points layer 3 at an outside local server (Ollama,
LM Studio, a llama.cpp server) on `localhost` instead of the built-in runtime, to use a bigger model
than RerunTV offers.

**How it compares with Claude:**
- **Privacy:** best; nothing is uploaded.
- **Cost:** free per question; the price is a one-time download and the PC's time.
- **Quality:** layers 1–2 are strong at what they do (reading, hearing, recognising what you've already
  confirmed). Layer 3 is weaker than Claude at hard first-time identification and at building
  schedules, so its answers start at a lower confidence and more go to REVIEW.
- **Speed:** layers 1–2 are fast on any PC; layer 3 depends on the graphics card.

**Mixing:** each job can go to its own connection. The default:
- senses and the Learner always run built in;
- the Learner answers first, and anything it knows is settled with no other call;
- what it doesn't know goes to the Looker, if it's downloaded;
- only what the Looker is unsure of goes on to Claude (subscription or API), if either is set up.

### C14.5 Privacy, cost and control

- **Off by default.** Turning it on asks for the plugin's approval. The API connection needs
  `capabilities.internet` limited to Anthropic's API host (enforced by `main/plugins/net-guard.js`) and a
  key. The Claude Code connection needs a new capability, `runLocalTool` (run one named program the
  person installed), worded in the approval prompt as "Run your installed Claude Code to answer
  questions about your media". The key is
  stored with Electron's `safeStorage`, never in `channels.json`, never sent to LAN viewers.
- **Never media.** Only small still frames (scaled to about 512 px, JPEG), names, lengths and dates.
  No video, no audio. Before the first call of an import it shows exactly what will be sent for one
  file.
- **Cost before you spend.** The plugin counts tokens (the token-counting endpoint) and shows an
  estimate per import ("about 140 files, about $0.40"), and stops at a monthly limit you set.
- **Batches for big imports.** An overnight import (C12, `import-auto-analyse: overnight`) sends its
  questions through Message Batches, at half the price, and applies the results when they arrive.
- **Caching.** The fixed instructions and a show's episode list are sent as a cached prefix, so the
  second and later questions about one show cost much less.
- **Models.** Default Claude Opus 5.5 (`claude-opus-5-5`). A setting can pick Claude Haiku 5.5 for
  bulk work such as ad classification, where it is far cheaper; the user decides.
- **Refusals and failures** leave the item exactly as it was (it goes to REVIEW); nothing is guessed in
  their place.

### C14.6 Where it lives

- A plugin, `plugins/claude-assist/` (isolated, `"isolated": true`). Its `main.js` has two connection
  modules behind one interface (`ask(question) → answer`): `api.js` with the official `@anthropic-ai/sdk`,
  and `claude-code.js`, which runs the local `claude` program headless. Requests use structured outputs (`output_config.format`) so every
  answer is validated JSON, adaptive thinking at a low effort for classification and a higher one for
  the schedule builder.
- It registers as a new plugin capability, **`assist`**: the importer asks `assist.identify(file)`,
  `assist.classifyAd(piece)`, `assist.readCard(frame)`, `assist.proposeGrid(request)` through the generic
  plugin bridge (`ctx.ipc`), the same way it uses TMDB and TVmaze. Any other provider could implement the
  same capability.
- Frames come from the analysis queue (C11), which already decodes the file; no second decode.
- The built-in AI (C14.4) is core, in `main/ai/`:
  - `runtime.js`: loading, unloading and device choice;
  - `senses/`: speech, OCR and embeddings;
  - `learner.js`: the example index, pure apart from its storage;
  - `looker.js`: the vision model, or an outside local server;
  - `models.js`: the catalogue of offered models, downloads with checksums, and the models folder.
- The Claude plugin and the built-in AI answer through one `assist` router in core, which applies the
  mixing rule.
- `PLUGIN_DEVELOPMENT.md` documents the `assist` capability and its schemas.

### C14.7 Settings (Library › Import › AI, and the Claude plugin's page)

| id | Label | Type, choices | Default |
|---|---|---|---|
| `ai-senses` | Built-in AI: transcripts, title-card text and picture matching | switch (downloads about 300–600 MB on first use) | off; offered in the importer's first run |
| `ai-learner` | Learn from what I confirm, to recognise it next time | switch | on (needs senses) |
| `ai-looker` | Built-in AI: answer questions about shows, ads and tapes | choice: off / small / medium / large / an outside local server | off; first use suggests the size that fits this PC |
| `ai-idle-only` | Run the built-in AI only while the TV isn't playing | switch | on |
| `assist-enabled` | Use Claude to help recognise shows, ads and recordings | switch | off |
| `assist-connection` | Connect through | choice: on this PC only / your Claude Code / an API key / Claude Code, and the API for big imports | on this PC; Claude only for what it isn't sure of, when set up |
| `assist-per-job` | Send each job to | per job (shows, cards, ads, tape pieces, schedules): this PC / Claude / off | see C14.4's mix |
| `assist-local-escalate` | When the built-in AI isn't sure, ask Claude | switch | on, if Claude is set up |
| `assist-api-over` | Use the API for imports bigger than | number of files, 10–5000 | 200 |
| `assist-cc-pace` | With Claude Code, ask at most | choice: 10 / 30 / 60 questions an hour / as fast as allowed | 30 an hour |
| `assist-jobs` | Ask Claude about | multi-choice: shows and episodes / title cards / ads / tape pieces / schedules | all |
| `assist-model` | Model | choice: Claude Opus 5.5 / Claude Haiku 5.5 for bulk work | Claude Opus 5.5 |
| `assist-monthly-limit` | With the API, stop when this month's cost reaches | money, $0–$100 | $5 |
| `assist-review-below` | Send answers below this confidence to REVIEW | choice: low / medium / high | medium |
| `assist-batch-overnight` | Use the half-price overnight queue for big imports | switch | on |

### C14.8 Tests

With a mocked API client:
- nothing is called when the plugin is off;
- a cached profile answer means no call;
- every response is checked against its schema, and an invalid or refused one changes nothing;
- the cost estimate matches the token counts given;
- the monthly limit stops calls;
- frames are scaled and no media file path or bytes leave the main process;
- answers rank below a hand edit and an NFO and above name guesses;
- `proposeGrid` output goes through `proposeEdit` and never writes config;
- the Claude Code connection (with a fake `claude` program) gets only the question's temporary folder,
  respects the time limit, deletes the folder, and its answers pass the same schema check;
- a usage-limit reply from Claude Code pauses the queue and resumes later, losing nothing;
- "the API for big imports" sends an import over the size to the API and a small one to Claude Code;
- the connection in use never changes what is stored;
- with "on this PC only", no request leaves `localhost` (net-guard denies everything else);
- a fake local server's JSON answers pass the same schema check, with the lower starting confidence;
- an unsure local answer goes on to Claude only when escalation is on and Claude is set up;
- transcripts name a fixture ad from its spoken advertiser; embeddings match a re-coloured card;
- local models wait while the TV is playing when idle-only is on;
- the Learner names a fixture ad from one confirmed example after a re-encode and a crop, and names a
  new station bumper from three examples of that station;
- an answer the Learner is sure of makes no Looker or Claude call;
- models download only after a yes, are checked against their checksums, live outside userData, and
  are neither copied nor removed by `backupUserDataForUpdate()` and the restore;
- one model is loaded at a time and unloads after the idle time.

---

# Part D. Screens

All follow the setup patterns (docs 03, 04, 14, 18): registry settings, cards, override rows, search,
remote reachable by zone.

| Screen | Where | What it does |
|---|---|---|
| **GRID** | A channel's SCHEDULE page: the first tab once the channel has slots (Q4, decided); channels with no slots keep ON AIR first and show GRID beside it | A week board like a station's schedule board: dayparts down the side, days across, slots as tiles. Drag a series from the library onto it; drag to move or resize; a tile shows program, format and rotation. Exceptions show as dated tiles in a strip above. |
| **FORMATS** | BREAKS › a new Formats page | The format library: built-ins (read-only, copy to edit) and your own. A format editor shows the clock as a bar (acts, breaks, credits) with lengths you can drag. |
| **ROTATION** | On a slot's panel | Order, start, slip or lose, shared with other slots, NEW handling; "show the next 10 airings" preview. |
| **DAYPARTS** | Guide & Time Machine › a Dayparts card | Edit the box's dayparts; a channel can override in its SETTINGS. |
| **TRAFFIC** | BREAKS › Ad breaks › a Traffic card, and the ad editor | Categories, separation, flights, daypart and rating limits, positions, caps, unsold fill. |
| **PROGRAM LOG** | A channel's SCHEDULE page, a LOG tab | The resolved hour, second by second, like a station's printed log: program segments, each break and spot, with why each spot was picked ("separation", "flight", "handpicked"). Printable / exportable as text. |
| **IMPORT** | LIBRARY › IMPORT, and the first-run screen for a new install | C12's nine steps; also offered when a new drive with media is connected. Tabs: Folders, Recordings (C13), Shows (profiles), Ads and stations (memories), Jobs |
| **ANALYSE** | LIBRARY › a new Analyse page | The analysis queue, per-series results, and the marks to review. A file's TITLES details show its marks on a bar. |
| **Air Check** | Existing | Gains the format and slot names and the log's reasons. |
| **Presets** | LIBRARY › PRESETS | New presets that build a whole grid: "1985 network affiliate", "1995 kids' Saturday morning", "1998 cable classics network", "2005 movie channel". |
| **TV menu** | Channel menu | GRID (read-only board), SKIP TO DAYPART, and the slot's NOW / NEXT with rotation info. Editing stays on setup with mouse or remote (doc 15). |

**PROGRAM LOG and Air Check: built (2026-12-09, phase 9).** `core/program-log.js` (pure) lists a span from
the same resolvers playback uses: each program with where it came from (`sourceOf`: grid slot and format,
exception, block, the loop), its parts between breaks, each break and its spots in order with why each is
there (`spotReason`: handpicked and from which layer, its advertiser, category, flight, dayparts and position,
swapped by traffic, unsold time, generated, or an unfilled placeholder). SCHEDULE › LOG (`setup/program-log.js`)
shows it an hour, three hours or the broadcast day at a time, with ‹ › and NOW, and COPY AS TEXT puts the
printed form (`logText`) on the clipboard. An air check now records `source` and, in a break, `spot` with its
reason (`airCheckWhy`); the setup list shows them. Not yet: a file export (it would need a save path through
main/ui/pickers.js) and printing.

A "Convert to grid" tool on a loop channel proposes a grid: it groups the channel's files by series
(library identity), suggests slots by episode length and count, and shows the proposed week as a diff
before applying, in one undoable step.

**Built (2026-12-09, phase 10):** `core/grid-builder.js` (pure). `bookablePrograms` sorts a channel's programs
(its folders, `programsFor`) by their episodes' median length into half hours, hours, movies (slot as long as
the longest film needs at about 84% program) and shorts (left to the loop), and flags kids' shows. `buildGrid(ch,
style, { era, from })` books them in a style: **Convert** (weekday strips from 4 p.m., hour shows a weeknight
each at 9 and 10, leftover half hours paired at 8, movies Saturday and Sunday at 8), **1985 network affiliate**
(strips from 3, prime time Monday to Saturday, Sunday prime from 7, a Saturday movie), **1995 kids' Saturday
morning**, **1998 cable classics** (every show stripped across the day from 6 a.m., shared rotations) and
**2005 movie channel** (back to back from 6 p.m., none past 6 a.m.). `ERA_FORMAT_SETS` gives each era's half-hour,
hour and kids' formats; a movie's format follows its slot length. GRID › BUILD A GRID… previews the slots and the
hours of the next week that change (`proposeEdit` + `diffSchedules`), and APPLY replaces the slots in one undo
step, keeping exceptions. A preset's `grid: { style, era }` builds the new channel's grid the same way; four
built-ins use it (1985 Network Affiliate, 1995 Kids' Saturday Morning, 1998 Cable Classics Network, 2005 Movie
Channel). Grouping is by folder, not by library series identity.

---

# Part E. Engine

## E1. The pure resolution chain

```
slotAt(ch, t)           grid + exceptions + fill → the slot airing (or the loop / off air)
  └ programAirAt        rotation → the episode (file) for this airing, its airing start
      └ formatPlan      format + file → program segments, breaks, credits (planFit's job)
          └ breakLog    traffic + solver → each break's spots, to the second
```

- Each step is a pure function of (channel, time) with caches keyed on `S.configGeneration` and the
  object (G4, G7 in doc 19). `resolveActiveSource` becomes the loop case of `slotAt`; schedule.js's
  scheduling math for loops doesn't change.
- `finishSource` stays the funnel: a slot's source is "finished" by its rotation (instead of play order)
  and its format (instead of applyFit / applyBreakPlan), so the rules in CLAUDE.md (seek with
  `seekOffsetOf`, never write an airing copy into config, plans are pass-independent) still hold.
- **Slots make plans simpler.** A slot has a fixed start and length, so a file's airing start comes from
  the slot, not from its place in a loop. `planFileStartMs` is the slot's start; no modulo across a loop.

## E2. Data and migration

- `ch.grid`, `config.formats`, `config.dayparts`, traffic fields on pool entries: new, optional fields.
  Absent means today's behaviour.
- A schema version and append-only migrations (doc 19 G10). Blocks are not converted on load; they're
  read as slots.
- Library series need stable ids and episode order (season, episode). Doc 07's library already has
  series records; rotation uses `series.items` in season/episode order, falling back to file order.
- Host-only and remote rules: grid, formats and traffic are ordinary config and go through commands and
  the config host (`applyCommands`), with no new host-local fields.

## E3. Performance

- A week of guide for 100 channels is up to about 100 × 336 half-hour slots: rotation and format plans
  are cached per slot airing; the solver table per pool (doc 19 §14).
- The schedule engine with explicit context (doc 19 G13) lets the GRID's previews and the PROGRAM LOG
  run on a copy of config, and week queries run in a worker.

## E4. Tests

- Golden test: every existing fixture channel (no grid) produces identical schedules before and after.
- Rotation: in-order counts across DST, a slipped preemption airs next time, shared rotation across two
  slots, NEW only on first airing.
- Formats: each built-in lands on its slot length to the second with a mixed pool; acts snap to fades.
- Traffic: separation never puts two of a category in one break; flights and dayparts respected; kids'
  limits hold; unsold fill order.
- Invariants over random grids (doc 19 G11): slots never overlap, every second of the day resolves to
  exactly one thing, the guide and tune-in agree.

---

# Part F. Build plan

Doc 19's groundwork (G1–G7) comes first: override accessors, the layered resolver, the settings memo,
the plan pipeline, config indexes. Doc 19 §14 (breaks filled to the second, ad weights) is the first
feature, because every format relies on it.

| Phase | What | Depends on | Ships as |
|---|---|---|---|
| 0 | Doc 19 G1–G7, G10, G11. **Built 2026-12-03** (doc 19 §12.4) | — | No visible change; golden tests |
| 1 | Doc 19 §14 + §14.1: exact fill, ad weights | 0 | Better breaks everywhere |
| 2 | **Formats**: format data, built-ins, Auto format replaces fit config, FORMATS page. **Built 2026-12-03** (see C3's note) | 1 | Fit channels pick a format; acts and break positions per format |
| 2a | **Content analysis** (C11): chapters and content end first, then series matching, then the review queue and the format's cut settings | 2 | Episodes formatted from what's in them |
| 2b | **Media importer** (C12) and **show memory** (C12.1; segment items and pairing go in with phase 2): steps 1–5 and 9 first (they only use what exists), then 6 (needs 2a), 7 (needs 4's traffic fields) and 8 (needs 5's grid and 10's presets for full channels; until then it suggests today's loop channels) | 2a | Media organised and configured at import |
| 2c | **Splicer into the importer** (C13): marks editor first (shared with 2a and 2b), then recordings in the importer, ad memory, station memory and formats from recordings, airing a recording, export | 2b, and 4 for ad traffic fields | One place to bring in tapes, recognised and reused |
| 2d | **Built-in AI and Claude assist** (C14): a spike first (runtimes and models on this PC and on Linux), then senses and the Learner (no account, any PC), then the Looker, then the Claude plugin: identify and read cards first, then ads and tape pieces, then the schedule builder | 2b (show memory), 2c (ad and station memory), 5 for the schedule builder | Faster first imports; unknown ads named |
| 3 | **Dayparts** as a settings layer and the Dayparts card. **Built 2026-12-09** for the clock-decided settings (C5's note) | 0 (G3) | Settings per daypart |
| 4 | **Traffic** fields, separation, flights, daypart and rating limits, positions, unsold fill, Traffic card. **Built 2026-12-09** (C6's note) | 1, 3 | Station-like ad booking |
| 5 | **Grid and rotation**: slots, rotation orders, blocks read as slots, GRID tab, NEW/repeat. **Built 2026-12-09** (C2's and C4's notes; blocks keep resolving as before rather than being read as slots) | 2 | Booked prime time; strips; series rotation |
| 6 | **Exceptions**: specials, preemption with slip, marathons, overruns; holiday takeovers on top (doc 19 §3). **Built 2026-12-09**, holiday takeovers included | 5 | Real special nights |
| 7 | **Promos from the grid**: Tonight at, Next on snipes, credits with promo, cross-channel. **Built 2026-12-09** (C7's note) | 5 | The station promotes itself |
| 8 | **Listing**: guide reads the grid, preempted marks, daypart jumps. **Built 2026-12-09** (C10's note) | 5, 6 | A real-looking guide |
| 9 | **PROGRAM LOG** and Air Check reasons. **Built 2026-12-09** (Part D's note) | 4, 5 | See why everything aired |
| 10 | **Presets and Convert to grid**; era format sets (doc 19 §2). **Built 2026-12-09** (Part D's note; doc 19 §2's note) | 5, 2 | One-click real stations |
| 11 | Doc 19's remaining features (affiliates, bundles, sign-off, TV overrides) on the new model | 5 | |

Every phase follows the working conventions: each new setting is a registry entry with a setup row and,
where it fits, a TV menu item; anything drawn on a channel is an overlay target; unit tests, `npm test`,
`npm run lint`, a live check through `tests/ui/run-ui-tests.ps1`, and What's New when it reaches
`deploy`. Doc 19's build order is folded into this table; doc 19 stays the spec for its own sections.

## Decisions (formerly open questions)

All answered 2026-12-03.


- **Q1. Decided (2026-12-03): the channel's loop.** Hours no slot covers play the channel's usual loop
  (C2's `fill`). Off air and overnight carry stay available through broadcast hours as today.
- **Q2. Decided (2026-12-03): US first, UK and European later** as a separate format pack (C3).
- **Q3. Decided (2026-12-03): slip**, with "lose" as a per-slot choice (C9).
- **Q4. Decided (2026-12-03): GRID first** on channels with slots; ON AIR first elsewhere (Part D).
- **Q5. Decided (2026-12-03): with the eras that had them**: bumpers from 1974, ad limits from 1990,
  both overridable (C3).
