# 17. On Demand and the DVR screens

Status: built 2026-12-01.

The mid-2000s digital cable box this app's cable-guide layout copies (doc 13) had two features
that were screens rather than channels: **On Demand**, where you rented a movie or an episode
and watched it whenever you liked within a rental window, and the **DVR** screens, where you
found what you had recorded. RerunTV already had the parts underneath (the media library of
doc 07, the household DVR of doc 09). This doc gives them the box's screens.

## 1. What the reference boxes did

Both skins' reference screens (classic SD and HD) show the same flow:

| Screen | What is on it |
|---|---|
| On Demand Menu | The Main Menu's two-column buttons: New Releases, My Rentals, Movies, TV, Free, Kids, Categories, A-Z. The header's picture corner shows the operator's On Demand art instead of live TV. |
| Title list | A section bar ("On Demand New Releases"), full-width rows, a tag at the right edge: `NEW`, `Ends 01/12`, `Last Chance`, a check for a title you rented. The header shows the focused title, its price, length, year and cast. |
| Information | "Available Until", cast, description, and the action icons: Back, Order (or Resume / Restart once rented). |
| Order dialog | A bordered box: `BUY Order` / `⊘ Don't order`. Ordering starts the title at once. |
| My Rentals | The same list of what you rented, with the time left. Resume picks up where you stopped; Restart starts over. |
| Watching | Pause, rewind, fast-forward and stop, with the same trick-play bar the DVR used. Stop goes back to the title's information. |

The manuals add: the provider sets the rental period, you can watch as often as you like within
it, parental controls apply to On Demand too, and free titles start without an order.

The DVR screens: a DVR Menu (My Recordings, Future Recordings, Set a Recording), a recordings
list with how full the disk is, and a recording's information with Play, Restart and Delete.

## 2. Shape

- **On Demand is a screen in core**, not a plug-in (`renderer/js/ondemand/`). It is opened from
  the Main Menu, the Quick Menu, the TV menu and the desktop menu, and from its own channel in
  the guide, the way the boxes put a channel in the listings for it.
- **Its channel is built in.** `ondemand/player.js` registers a channel type the same way a
  plug-in does (`registerChannelType`, default CH 1000, renameable and renumberable in
  PLUGIN CHANNELS). Its only job is to own the picture while a rental or a recording plays, so
  the schedule, breaks and drift watchdog all stand down through the path plug-in channels
  already use. Tuned with nothing playing it shows an idle card and opens the menu.
- **The catalogue is the media library** (doc 07). `ondemand/catalog.js` is pure: library items
  in, titles, categories and prices out. Kinds map to shelves (movie, episode, short). Titles
  added in the last `onDemand.newReleaseDays` days are New Releases. Shorts and anything when
  prices are off are free.
- **Rentals are personal state** (doc 09): `profile.state.rentals[itemId] = { orderedAt,
  expiresAt, title, priceCents }`, written by the personal service's `rental.order` and
  `rental.return` commands. The rental clock is real time (`Date.now()` in the main process), not
  `viewNow()`: a rental is something you did, not something that aired. Resume points reuse
  `resume.set` with the key `vod:<itemId>`; a recording uses `tape:<tapeId>`, the key the tape
  deck already writes.
- **Prices are pretend.** Nothing is charged; the price is part of the look. `onDemand.showPrices`
  off makes every title free and hides the order step.
- **Parental controls apply**: a profile with a restriction only sees titles whose rating it
  allows, by the same rule the channel list uses (`isHiddenForProfile`).
- **Categories.** Movies opens on folders: All Movies, each genre, and each collection folder the
  library found movies in (a root such as `Holiday Movies`; a movie's own folder doesn't count),
  two titles or more. TV Shows opens on All Shows, each genre, and Cartoons & Shorts; a folder
  lists shows, a show lists its episodes.
- **Premium Channels** stand in for the boxes' premium-network shelves: one "<channel> On
  Demand" folder per channel, holding the library titles that channel plays. Like a premium
  network's On Demand they are included with the channel, so they play without an order and
  don't go into My Rentals.
- **Packages.** A show's paid episodes are also sold together (`packageFor`): about 40% off
  renting them one by one, between $4.99 and $29.99. Ordering an episode in a package shows the
  boxes' Package Notice (this program only / the package / don't order / package information).
  `rental.order` takes `itemIds` for a package; the price sits on its first title.
- **Previews.** An unrented paid title has Watch a Preview: `onDemand.previewSeconds` (default
  60, 0 turns it off) from a tenth of the way in, with the HD box's Video Preview box (Stop
  Preview / Order Now). A preview saves no resume point.
- **The HD banner's On Demand button** (`#flip-ondemand`) shows when the airing program is a
  library title and opens that title's information. The Classic banner has no buttons, as on
  the box.
- **DVR screens** list the tape deck's tapes that the DVR made (and any other tape), the
  profile's future recording requests, and a manual Set a Recording page. A recording plays in
  the same On Demand player. Without the Tape Deck plug-in the DVR screens say so.

## 3. Layouts

Logic is shared, markup and CSS fork (doc 13 §1):

- On the **cable-guide** layout the screens are `openCgPage` pages: the shared header, the
  corner art in the picture box, menu buttons, list rows and bordered dialogs from
  `cable-guide.css`.
- On the **legacy** layout the same page builder renders into a full-screen panel styled with the
  legacy tokens.

## 4. Settings

`onDemand.enabled`, `onDemand.rentalHours`, `onDemand.showPrices`, `onDemand.newReleaseDays`,
`onDemand.previewSeconds` (registry entries, GUIDE & TIME MACHINE › GUIDE › ON DEMAND, and the TV menu's guide section).

## 5. Deliberate differences

- Premium networks are the viewer's own channels, not real networks, and there is no adult
  category.
- Titles never rotate out of the catalogue; `Ends` / `Last Chance` tags are used only for a
  rental's own expiry in My Rentals.
