# Changelog

What changed in RerunTV, newest first. This is the list the app shows under HELP > What's New.
It is generated from `renderer/js/setup/help.js` by `node scripts/release-notes.js --changelog`, so edit it there.
Each GitHub release lists the entries that are new since the release before it.

## 2026-12-11

- Start full screen (SYSTEM, and the TV menu): ALWAYS opens the TV full screen every time RerunTV starts. To start in TV mode too, set Usage mode to TV under SYSTEM › THIS DEVICE.
- Fill thin bars (PICTURE & SOUND, and the TV menu): a show almost the screen’s shape, like a widescreen film above the hint bar, now fills the screen instead of leaving a thin black band at the top and bottom, when that crops no more than 3% of the picture. Set it from 0 (keep every bar) to 10%.
- Interface size now follows your screen’s real resolution, whatever Windows display scaling is set to: a 4K TV looks the same at 300% scaling as at 100%, where before it came out too big. AUTO still picks the size; LOOK › SIZES › Interface size sets it by hand and now goes up to 300%.
- Picture in the guide (PICTURE & SOUND, and GUIDE PICTURE in the TV menu): the show in the guide’s and menus’ corner picture keeps its shape with thin black bars instead of being stretched to fill the box. Choose FILL to crop it to the box or STRETCH for the old look.
- Fixed: on Classic ’05, HD ’15 and Cloud Guide ’16 the Quick Menu, Main Menu and other pages stopped short of the bottom of the screen, leaving an empty strip where the hint bar was. They now reach the bottom edge.
- Classic ’05’s strip under the full guide is smaller, so the guide shows one more channel.
- Fixed: a channel’s logo on the bar after tuning could hang over the edge of the bar. It now sits inside it on Classic ’05, HD ’15 and Cloud Guide ’16, right beside the channel number.
- The hint bar can span the whole screen: with LOOK › CLOCK & HINT BAR › Hint bar spans the whole screen on, it runs edge to edge along the bottom, past the black bars of a 4:3 picture, and the picture moves up to sit above it. It is in the TV menu as HINT BAR FULL WIDTH.
- The volume leveler is rebuilt so shows, movies and commercials really do play at one loudness. Before, it aimed louder than most shows and couldn’t raise them, so ads stayed well above the programs. Now it turns everything down to a house level picked from your own shows (PICTURE & SOUND › SOUND › House level, blank for Auto): turn the TV up a little once and it stays even. Each file is measured end to end, an ad not measured yet starts at an ad’s level instead of full volume, and the box’s own sounds follow. The new SMOOTH mode also evens out loud scenes inside a show. New boxes start with the leveler on; an old leveler loudness goes back to Auto.
- A game controller button can now open the Mini guide or the Full page guide, whatever GUIDE opens as says, so a pad can have a button for each. Pick them under SYSTEM › REMOTE & KEYS › GAME CONTROLLER. With the guide up, the other button switches to that view and the same button closes it. The Guide choice still follows GUIDE opens as.

## 2026-12-10

- The time machine on Classic ’05 and HD ’15 now shows the guide’s DVR status bar: the show’s title and channel, a green bar for what has aired so far with a marker where you are, and the time with ▶ LIVE or a pause mark, red while the DVR is recording that show. Cloud Guide ’16 keeps the VCR display. Switch it off under GUIDE & TIME MACHINE › TIME MACHINE.
- Tune after the wait (SYSTEM › KEYS): switch it off and a typed channel number tunes on its third digit or when you press Enter, like a cable box with Auto-Tune off.
- Cloud Guide ’16 answers the remote like a guide streamed from the cable company: in the guide and menus each button takes a moment (200 ms to start). Set it from 0 to 500 ms under SYSTEM › KEYS; changing channels and volume stay instant.
- The channel card after tuning can now stay up to 15 seconds, and starts at 3 seconds on a new setup, the range the cable boxes had. It is also in the TV menu as FLIP BAR TIME.
- Classic ’05 now uses the navy blue of the 2008 boxes instead of a brighter royal blue: the page, the header’s steel-blue band, the buttons, the yellow focus and the dialogs all match the boxes’ own screens. The channel card after tuning is the 2008 flip bar again: full width along the bottom, the show’s title in yellow on a blue band with the channel and time, and the show’s times and description underneath.
- The three skins were measured against the boxes’ own screens and moved closer: buttons sit almost touching as on the boxes, HD ’15 has the rule under its logo row, larger header lines and a black time row with a short mark before each half hour, Classic ’05 has white half-hour times with ◀ ▶ arrows, a bold clock and description and flat text on the yellow focus, and the HD guide no longer puts a “<” beside the channel column.
- Cloud Guide ’16’s full guide shows the time in the corner of the time row, its channels as number over call letters, and its tabs (Guide, Recordings, On Demand, Search, Settings) along the top next to the logo. Press ▲ from the first row to reach them, ◀ ▶ to pick one and OK to open it.
- Classic ’05’s full guide has a strip under the listings, as the 2008 boxes did, pointing to one of the box’s features: Parental Lock, the Time Machine, Search or On Demand, a new one every five minutes. Press ▼ from the last row and OK, or click it, to open the feature.

## 2026-12-09

- Recordings in IMPORT: a tape or rip with shows, commercials and bumpers back to back is spotted when you import it and split into its pieces, nothing cut or re-encoded. The episode’s acts join its show’s channel, the ads and bumpers join the pool, and the whole tape can air as recorded, with fresh ads in its own breaks, or as the program alone.
- Ad and station memory: every commercial a recording brings in is remembered, so the same ad on another tape is known (a 15-second cut of a 30 is linked to it) and a sharper copy can take its place. Bumpers and IDs are remembered under the station you name, and a later tape is recognised by them. MAKE A FORMAT turns a tape’s real breaks into a format, and EXPORT PIECES writes its pieces out as files when you want them.
- One marks editor: EDIT PIECES on a recording, the Video Splicer’s cuts, teaching a show and checking marks in LIBRARY › REVIEW all open the same timeline, with the pieces and their cuts, the marks found in the file (where each came from and how sure it was), and SPLIT HERE, nudging by a frame or a second, DROP and RESTORE.
- Show memory knows a show by its picture too, so a copy with other sound is still recognised. TEACH a show from one of its files, tell it a file isn’t that show (it remembers), and see everything it knows under DETAILS.
- The Video Splicer is now LIBRARY › IMPORT › RECORDINGS, and one JOBS list shows everything that reads or writes your media: imports, FIND FADES, background analysis and the Splicer’s splits and exports, with CANCEL and OPEN FOLDER.
- Fixed: a break preview (AIR CHECK) could jump back to the show’s place after a change to the show airing.
- Three looks: the guide, menus and every on-screen page now come in three skins, Cable Guide Classic ’05, Cable Guide HD ’15 and the new Cloud Guide ’16, picked from three cards on ON SCREEN › GUIDE THEME. The other theme packs are retired: a box, profile or era that used one now shows the closest of the three, and a channel’s own theme becomes a highlight colour for its number, logo plate and station ID, so the look no longer changes while you surf.
- Cloud Guide ’16 follows the 2016 cloud-era guides: tabs along the top instead of the Quick Menu’s tiles, the program’s poster in the guide’s header, On Demand shelves beside a row of posters, rounded cells and large light type. Behind Cloud Guide menus (GUIDE & TIME MACHINE › GUIDE, or the TV menu) can play the show full screen and dimmed behind every page instead of in a corner window.
- Guide and menu size is now two settings, one for a desk screen (140% to start) and one for TV mode (100%), from 75% to 200%; your old size becomes the desk size. They sit with the interface size and setup size on LOOK › SIZES.
- Setup is rearranged: BREAKS is now PROGRAMMING (Fit to time slots and Formats share one page, and the pool is AD POOL), ON SCREEN is now LOOK, Auto-curate sits under Smart channels and Sync and Tags share a page, GUIDE & TIME MACHINE has its own SEARCH and REMINDERS pages, and the new ON DEMAND & DVR section holds the On Demand settings and the DVR’s recordings. Search finds every setting where it now lives.
- A channel’s editor keeps its logo, number, name, what’s on and its tabs at the top while a page scrolls, with Preview, Channel tools and ⋯ beside the name; Add folder, Add files and Fix playback are in ⋯. Its BREAKS tab is four cards, Ad breaks, Which ads, Station ID & idents and Credits & fit, and starts with only what the channel changes: a card it leaves alone is one line with a Change button.
- The ad pool (PROGRAMMING › AD POOL) is a table you can sort by name, type, channel, length or how often it airs, with each channel’s entries folded until you open them. HOUSEHOLD has its own Profiles, Watch together and Parental lock pages. On a desk, the setting you’re on shows its help right under it, and the page’s title stays put.
- Every switch in setup now looks the same within a theme: an Off / On switch on Classic and HD, a toggle on Cloud Guide ’16, where choices are rounded bars. An ad’s dayparts and ratings are chips you tap, and dates and times open the guide’s own date picker instead of the computer’s calendar. A channel’s own setting has a RESET button beside it.
- The Main Menu is one page of seven: Guide, On Demand, Recordings, Time Machine, Watch, Messages and Settings. Settings shows what each is set to, picture, aspect, CRT effect, volume, sleep timer and hints, and ◀ ▶ change them. Changing channels stays on the remote and the Quick Menu. On Cloud Guide ’16 the tabs along the top are Guide, Recordings, On Demand, Search and Settings.
- Pages use more of the screen: Listings by Channel shows the program you’re on beside the list, with its poster, episode, description and a Watch or Remind button. Search lists your recent searches and most-watched shows before you type. A program’s info page lists the cast and the show’s next airings under its description.
- Everything now draws in the three cable-guide skins. A theme plug-in made before them still works: it shows in the HD layout in its own colours.
- The clock at the top of the guide, menus and setup always shows 12-hour time with am and pm (11:47pm). The 24-hour clock setting still changes the guide’s times and the program cards.
- The RerunTV logo now sits beside RERUN TV CABLE in the top-left corner of the guide, menus and pages.
- Classic ’05 tidied to match the 2008 boxes: the picture fills the header’s top-right corner (no inset frame), the guide’s program lines sit inside the header’s light band under the logo with the channel and rating lined up under the clock, and the On Demand menu’s buttons match the Main Menu’s.
- On Demand’s corner art is a solid panel sized to its box in every skin, and a channel’s station ID no longer shows over a menu or page.
- Fixed: program info in the Mini Guide (OK held on a program) drew its action buttons over the description in the HD and Cloud skins. The band now grows to fit the description, the buttons and the button’s meaning.
- The hint bar now shows in full screen too: it follows Show the hint bar, and H hides it there as in a window. Hidden, its space goes to the picture, which now grows to fill it in a window as well.

## 2026-12-08

- Formats: pick a slot type for the box, a channel or a block (BREAKS › FORMATS): sitcoms, dramas, movies, news, kids’ shows, talk and game shows by era, or a cable rerun. Each lays out its breaks the way stations did then: how long the program runs, how many breaks and how long each is, a cold open, the station ID after the program, and kids’ bumpers and ad limits. Copy one to make your own.
- Breaks filled to the second: a fitted break is sized to what your ads add up to exactly, with the end credits making up the rest. Every ad can say how often it airs, for the whole box or one channel or block, and the I card’s AIR MORE, AIR LESS and NEVER HERE buttons set it for the ad on screen.
- Intros and credits found by comparing a series’ episodes: FIND FADES now also finds each episode’s title sequence, end credits, trailing logo cards and recap, its chapters and where its program really ends. Fitted slots skip black at the end of a file. Marks it isn’t sure of wait in LIBRARY › REVIEW › MARKS TO CHECK, with a player and a scrub bar to accept, move or reject them.
- Cutting to fit: a format or channel can cut the recap, shorten the title sequence, cut credits to their last card and drop trailing logo cards, when a program needs the time or every time, in the order you choose. The scene after the last act is never cut.
- LIBRARY › IMPORT: point it at a folder and it sorts everything into series, movies, ads, bumpers and more, finds duplicates and missing episodes, fills the ad pool and suggests channels, all applied in one undo step. Two-story files can air each story on its own.
- Show memory: each imported series is learned by its sound, so its next files are recognised whatever they are called, even a copy of an episode you already have. Imported folders are watched for new files, new episodes of a known show can join its channel by themselves, and a newly added episode reads NEW EPISODE on its first airing.
- The first start after this update shows a note that your settings were updated for the new features; nothing you set changes.

## 2026-12-07

- Generated station IDs: a channel with no station ID of its own in the pool gets one made for it, from its name, number, call letters and logo, in a style you pick (a lower third, a card, a full-screen ident, a retro cable-box page and more), with its own colours, wording, animation and jingle. Generated bump-ins and bump-outs ("We’ll be right back") and network promos for the channel can join its ad breaks too. Any channel or schedule block can have its own look.
- A channel or a schedule block can now set its own value for almost every break setting: station IDs and trivia, how many commercials a break has, where breaks go, ad variety, no repeats, the break fade, fitting to time slots and sped-up end credits.
- New break options: fill each break to about a length, cap the commercial minutes per hour, keep the first break a few minutes into a show, air station IDs and trivia between programs (the show waits), or a trivia card in each ad break. An ad in the pool can air only in a season: between two dates, or for a few days from a holiday.
- The Breaks pages are split into titled cards with links to each, and Presets has its own tab. A line under each page’s title lists the channels and blocks that set their own values there. A channel’s BREAKS tab has the same pages and cards, with Show only what this channel changes, and a schedule block’s settings are behind one SETTINGS button.
- Play order: a channel or block can play its shows shuffled, one episode of each show in turn, or season by season, and start its lineup over at an hour every day, with a fresh shuffle each day. This replaces the old Shuffle order switch; a channel that had it on now plays shuffled.
- A weekday block can air one episode per day, a block can start from its first show or carry on where it left off, and a block can carry another channel for its hours. A date-range block can start on Easter, Mother’s Day, Memorial Day, Father’s Day, Labor Day or Super Bowl Sunday as well as Thanksgiving. Outside its broadcast hours a channel can show a test pattern or carry another channel overnight.
- Fitting to time slots can fill spare time with shorts and music videos (the pool’s new Filler type) before ads, and a new season start makes a program read NEW EPISODE again on its first airing after that date.
- The on-screen layout editor (O) is now a narrow panel at the side of the picture: elements are listed by group and marked when you’ve placed them, the selected one has its own controls, and picture shape, snap and guides are folded under More. Any element can be placed for one channel only.

## 2026-12-06

- On Demand: rent movies and shows from your own media library and watch them whenever you like, the way a cable box’s On Demand worked. Open it from the Main Menu, the Quick Menu or the TV menu, or tune to its channel (CH 1000). Browse New Releases, Movies and TV Shows by category, Premium Channels (each of your channels’ titles, included with the channel), Kids, Categories and A-Z; order a title and it starts at once, and My Rentals keeps it, with Resume and Restart, until its rental runs out. Prices are pretend: nothing is ever charged.
- While a rental plays, OK or Space pauses, ◀ ▶ skip back 10 seconds or ahead 30, and Back stops and returns to the title, with a progress bar like the box’s. A show’s episodes can also be ordered together as a package, and a title you haven’t rented has Watch a Preview with Order Now.
- On the HD skin, the channel banner has an On Demand button when the show on now is in your library; it opens that title in On Demand.
- New DVR screens: My Recordings (with how full the DVR is and sorting by date or title), Future Recordings, and Set a Recording, where you pick a channel and a program. Recordings play with the same pause and skip controls. They need the Tape Deck plug-in.
- On Demand has its own settings under GUIDE & TIME MACHINE › GUIDE › ON DEMAND (and in the TV menu): switch it off, choose the rental period, show prices or make everything free, how new a New Release is, and how long previews run.

## 2026-12-05

- The HD and Classic skins look more like the cable boxes they copy: flat colours with no shine, Classic’s blues and yellow matched to the real screens, a thin grey line between the guide’s rows, and the day of the week in place of Today. The guide colours its programs by kind the way those boxes did (movies, sports, kids, news), guessing from a show’s details, tags or channel name when it has no genre. Turn the colours off with Color programs by genre (GUIDE & TIME MACHINE › GUIDE).
- The listings no longer show the search line, the hint bar or the arrows at the end of each channel, which the real guides didn’t have. Channel logos in the guide (GUIDE & TIME MACHINE › GUIDE, or the TV menu’s CHANNEL LOGOS) puts logos down the channel column; it is off unless you turn it on.
- Guide and menu size (GUIDE & TIME MACHINE › GUIDE, or the TV menu’s GUIDE SIZE) makes the HD and Classic guide, menus, program info and search bigger or smaller, from 50% to 200%, and the live picture stays in its box. In a window on a computer screen, about 140% gives the proportions of a TV.
- The header at the top of setup on the HD and Classic skins has even spacing, and moving between settings no longer shifts the page.

## 2026-12-04

- Setup can open on your computer’s own screen while the TV keeps playing. Switch on Setup on the desk monitor (PICTURE & SOUND › SCREEN) and S, the setup button or a menu opens setup in its own window on a screen that isn’t the TV’s. Changes show up on the TV as you make them, PREVIEW plays on the TV (press S there to go back to live), and CLOSE puts the window away. With a remote or controller in hand, setup still opens on the TV. Its settings choose the screen, what opens it, whether it opens when RerunTV starts, and whether closing it takes the TV back to live; the TV menu’s SETUP has a SETUP ON THE DESK button.
- The time machine’s Go To works with a remote. With a remote or controller, PICK A DATE opens as a page of rows you change with ◀ ▶: the day, the hour, the program (◀ ▶ step from show to show, and ◀ first goes back to the start of the one you’re in) and the channel. CH ▲ or RB moves a month ahead, CH ▼ or LB a month back, and OK on any row goes there. On the HD and Classic skins it is a guide page with the live picture in the corner. With a mouse and keyboard the month calendar opens as before.
- On the month calendar, moving with a remote picks the day as you go, so the schedule beside it is for the day you’re on; stepping onto a greyed day from the next or previous month turns the page, and OK on a day goes there. The picked day keeps a yellow outline once you move to the time or the GO button.
- Moving around with a remote or controller is easier to follow: the spot you land on flashes for a moment, the way a cable box redraws its highlight, and holding a direction steps a little more slowly. On the plain themes the TV menu marks where you are with a solid bar.
- Browsing channels in the banner (◀ ▶ after OK) now says so: a tab over the banner reads PREVIEW, which channel is still playing, and that OK switches to the one shown.
- GUIDE opens as (GUIDE & TIME MACHINE › GUIDE, or the TV menu’s SETUP › GUIDE & ON SCREEN): Automatic opens the full page of listings on a TV, with more channels, the program’s description and the live picture in the corner, and the mini guide on a desk. You can pick either one.
- Remote button sound (PICTURE & SOUND › SOUND): a short beep or click each time you press a remote or controller button, as some cable boxes made. Channel and volume buttons keep their own sounds. It is off unless you turn it on.

## 2026-12-03

- The guide no longer gets stuck when a channel’s schedule block ends partway through a movie. ▶ used to stop at that point (on a holiday channel, the first night of its daily blocks) because the guide listed the movie the folder picked back up from where it would have started, on top of the block’s last show. It now starts at the block’s end in the guide, the program details and the channel’s ON AIR schedule.

## 2026-12-02

- With a game controller that has A, B, X and Y buttons, the on-screen hints show the controller’s buttons instead of keys while you’re using it: Ⓐ TUNE, Ⓑ CLOSE, LB RB PAGE, and so on. Hints for keys the controller has no button for step aside. Press a key or move the mouse and they switch straight back. If you reassign a button, the hint shows where it now is. Turn it off with Show controller buttons in hints (SYSTEM › REMOTE & KEYS, or the TV menu’s SETUP › CONTROLS).
- On a controller, B now closes the time machine and keeps playing from the time you went back to, instead of jumping to live. The View button is a new Back to live button: it closes the time machine at live, or drops a time shift while you watch, and still backs out of menus like B. Reassign it under SYSTEM › REMOTE & KEYS › GAME CONTROLLER.

## 2026-12-01

- Channel Setup works with a remote. The phone remote, a game controller, and in TV mode a keyboard-style remote (a USB IR receiver that turns a TV remote’s buttons into key presses) all move through setup: the arrows move around the sidebar, the page and the buttons, ◀ ▶ change lists, sliders and numbers, OK presses and switches, MENU opens a row’s ⋯ menu, CH ▲▼ page through long pages, and Back steps out one level at a time. A thick outline shows where you are, and a line in the status bar says what the buttons do there.
- With a remote, a long drop-down list opens as a list to pick from, colours open as swatches, and dates and times step by day, hour and minute. Lists you reorder by dragging get a Move menu instead (MENU on a row).
- A new file and folder picker for the couch. It looks like the TV menu: one column, starting with your recent folders, your channels’ folders, this PC and your drives. Inside a folder, what you came to do is the top row (Use this folder, Add 3 videos, Save here); ◀ or Back goes up a folder, and MENU has a typed path, a new folder, sorting, a filter and the Windows dialog. At a desk it opens as a window you use with the mouse and keyboard.
- SYSTEM › THIS DEVICE › File and folder picker chooses when the new picker opens: whenever you’re using a remote (the default), always, or never (the Windows dialog, as before). Its other settings choose where it starts, its sort order, previews and hidden files.
- Exporting your settings no longer names the file with .json twice.

## 2026-11-30

- Photos can now be channel content. In Channel Setup, + ADD PHOTOS (or a channel’s ⋯ menu › Add photo slideshow…) adds a folder of photos to a channel as one slideshow program: one entry in the guide, a few seconds per photo (set it on the slideshow’s row under CONTENT › FOLDERS), and tuning in, breaks and the time machine land on the right photo like any other show. Pick a folder with photos and no videos and RerunTV offers to make it a slideshow; drop one on the channel list and it becomes a photo channel. RESCAN PHOTOS picks up photos added to the folder later. Ordinary folder scans still only pick up videos, so poster and cover images in your TV folders never air.
- A slideshow can have background music: MUSIC FOLDER… plays every song in a folder and ONE SONG… loops one, for as long as the slideshow airs. Like the photos, tuning in lands mid-song where it would really be. SHUFFLE plays the songs in a new order on every pass, and the music has its own volume under the box’s; mute, the volume leveler and fades work as they do for shows.
- A channel airing a slideshow now shows its current photo in the channel mosaic (CH 100) instead of a black tile, and the Tape Deck can record a time range that includes a slideshow. The slideshow’s part of the tape is black under its title for now; the shows around it record as usual.
- Each title on a channel’s CONTENT › TITLES page has one DETAILS button for its description, genre, rating and warnings, caption badges and end credits, laid out like the rest of setup. Small labels beside the button show what you’ve set without opening it.
- You can set where a title’s end credits start as a time into the video (like 21:35) or a time before the end, or tell it never to speed up, and a line underneath says in words what will happen. Times can also be typed as 90s or 1m30s. MORE BULK EDITS sets it on many titles at once, and a channel’s END CREDITS default takes 1:30 too.
- The TITLES bulk tools are grouped into three lines, Select, Fill in and Edit, with the four automatic fill-ins under one AUTO-FILL menu. They stay greyed out until you pick some files.
- A channel’s OVERVIEW and PLAYBACK pages list their options as labelled rows with a line of help each, and the less-used channel actions (preview on another screen, export, save as a template, copy settings from another channel) share one CHANNEL TOOLS menu.
- Text fits its box across setup: drop-down lists no longer cut off the chosen value, long names in the ad pool wrap instead of stopping after a few letters, empty number boxes show their whole hint, and buttons keep their label on one line.
- Small controls are easier to hit (checkbox labels, ⋯ menus, tag chips, colour swatches), a channel of short shows opens its ON AIR schedule zoomed in far enough to click each program, and the flow builder’s sideways scroll bar shows on the cable-guide skins.
- The update window works again. It used to sit on “Preparing update” at 0% in the plain blue look for the whole update; it now shows the download’s progress and each step, drawn in your theme, at your screen’s size and on the screen RerunTV opens on. The update that installs this version still shows the old window; the next one shows the new.

## 2026-11-26

- Plug-ins that run in their own process now start the first time something uses them instead of all at once when RerunTV opens, which saves a lot of memory on a box with many plug-ins (each one is about 70 MB). Turn it off with Start plug-ins only when needed (SYSTEM › POWER & PLAYBACK, or the TV menu’s SETUP › POWER & PLAYBACK).
- Removing a channel now takes its own commercials and bumpers with it and takes it out of flows, ad presets and the PIN lock. A flow or preset aimed only at that channel is switched off rather than left to air everywhere. Undo brings it all back.
- Search lists shows whose title matches first. A show found because its description or tags mention what you typed now says so (“in description”, “tag”), and a show’s number of airings reads “17 airings” instead of “(17)”, which looked like a year.
- Picking a program that isn’t on now from the guide shows how far ahead of or behind live you are, even with the TIME SHIFT badge turned off. Press L to go back to live.
- When ffmpeg is missing, the message now says it isn’t installed and how to add it, instead of “binary not found at (unresolved)”.
- CHECK CHANNELS stays above the status bar in a small window, the time machine’s strip no longer shows through behind its calendar, a flow’s channel picker reads “Add a channel…” instead of looking like the flow’s target, and setup’s video thumbnails are let go while you watch TV.
- Commercials and bumpers tied to a channel you have since deleted now show up in BREAKS › BUMPER & AD POOL, in groups like “CH 420 (removed)”, so you can move them to another channel or delete them. They used to be listed nowhere, and a new channel given that number would have picked them up.
- Renaming a channel in Channel Setup updates its name in the channel list as you type, instead of only after you left the page.
- In the docked guide, a long program description no longer runs underneath the program’s action buttons.
- The channel mosaic’s channel names, titles and page counter are readable on the cable-guide skins; they used to be dark blue on black.
- HOUSEHOLD › WHO’S WATCHING shows a profile’s theme by its name instead of its internal id, and the TV menu’s setup list reads “Guide & On Screen”.

## 2026-11-25

- Moving a channel up or down from the TV menu now takes its flows, ad presets, ad targets and PIN lock with it, as moving it in Channel Setup always did. They used to stay behind on the old number, so a PIN lock could end up on the channel it swapped with.
- A flow aimed at a channel you have since deleted now says so: the channel shows as “(removed)” in the flow’s channel list, and a flow with no channels left warns that it airs nowhere. A new channel given that number would otherwise pick the flow up.
- Content ratings keep their capitals on the cable-guide skins (TV-MA, PG-13, NC-17 instead of TV-Ma, Pg-13, Nc-17).
- The docked guide no longer flashes as you move through it: the channel logos down the side used to blink out for a moment on every arrow press.
- The card that appears after an update shows this version’s What’s New as plain text. It used to show the release page’s raw HTML, with the download warning and a list of code changes, and its suggestions included features from many versions back; it now lists only what is new since the version you had.
- The guide no longer gets stuck a few days ahead. On a channel with many short files or schedule blocks, ▶ used to stop moving a couple of days out; it now pages as far ahead as you like.
- The guide shows which day you are looking at. On the cable-guide skins the docked guide’s corner shows the day and date (like Sun 11/29) instead of the clock once you leave today, the full-page guide shows the date beside the day, and the time slot where a new day starts is labelled with that day.

## 2026-11-17

- A consistency pass over Channel Setup on the cable-guide skins: every button uses one text size (Remove, Delete and the main action in a panel used to be larger), a remove button is marked by a red rim instead of red lettering, text boxes and lists beside a button are the same height as it, and the PIN, date and password boxes match the others. Labels, hints and empty-list messages that were written in capitals now read in the same case as the buttons.
- The on-screen keyboard is drawn in the cable-guide skin, on the TV screen and in setup.
- On the two cable-guide skins, the pop-up questions in Channel Setup (Add Channel, remove and rename prompts, error messages) now look like the rest of the setup screen: the same buttons, text boxes and wording style. In every theme a button’s label stays on one line, so Add Channel’s four choices no longer wrap.

## 2026-11-16

- The companion app’s NEARBY BOXES search now finds a box this phone has paired with before. It used to list nothing once the phone had been paired, so the address had to be typed again. Needs companion app 0.4.1.

## 2026-11-15

- A game controller now works on the setup screen: the D-pad or left stick moves between controls, ◀▶ change a list or slider, and A presses the one in focus.
- Pressing A on a text box opens an on-screen keyboard you type on with the controller, on the setup screen and anywhere else a text box has focus. It has upper case, lower case and symbols; the bottom-left key switches between them, DONE keeps the text and B cancels. Turn it off with On-screen keyboard for text boxes (SYSTEM › REMOTE & KEYS › GAME CONTROLLER, or SETUP › CONTROLS in the TV menu).
- Dialogs answer the controller in desktop mode too: the D-pad moves between their buttons, A presses and B cancels.

## 2026-11-14

- Game controllers have their own settings: SYSTEM › REMOTE & KEYS › GAME CONTROLLER. Choose what every button, trigger and stick direction does, either a remote button (OK, Guide, Channel up…) or any keyboard shortcut (Fullscreen, Sleep timer, Skip the commercial break…). Press a button on the controller and its row lights up.
- New on a controller out of the box: the right stick is the volume, clicking the left stick mutes, clicking the right stick goes back to the last channel, and in TV mode holding A opens the TV menu.
- A controller is now ignored while another window is in front, so playing a game on the same PC doesn’t change channels. Respond while another window is in front turns that off; Stick dead zone helps a worn stick. Both are also in the TV menu under SETUP › CONTROLS.

## 2026-11-13

- A phone the box no longer recognises goes back to the companion app’s pairing screen. Before, it showed NO SIGNAL and its Settings page failed with a JSON error.
- The companion app can now reach every screen on the box. Its new SCREEN tab shows what the TV is showing (a setup page, a dialog, the TV menu, the guide or a plugin page) and lists every button, switch, list and text field on it. Tap one to press it, pick a choice, move a slider or type into a field with the phone’s keyboard. The phone’s D-pad, OK, Back and Menu now work the way the box’s own remote does in TV mode, so the TV menu and dialogs answer them too. The plug-in, network, update, backup, PIN lock and PC power controls are shown but stay locked: they’re changed on the box.
- The companion app has the schedule calendar: MORE › SCHEDULE CALENDAR shows what each channel airs on every day of the month, with overlaps and blocks that have no folder marked. Add a block for a day, change a block’s dates, hours, days, priority and how it runs, give it a folder from your channel folders, remove it, or override one day of a daily or weekly block.

## 2026-11-12

- The phone companion app wears your box’s theme: Cable Guide HD ’15 gives it black screens with blue buttons, Classic ’05 navy with yellow, and every other theme its own colours. It changes when you change the box’s theme and opens in the last box’s colours.

## 2026-11-11

- Shows and movies now pause for their commercial breaks. Before, the schedule kept a program running underneath its ads, so jumping with the time machine, tuning in or reading the guide found it minutes further on after every break, as if it had played during the commercials. Now it picks up exactly where it stopped, and the guide gives each program its full time, breaks included. On by default; turn it off with BREAKS › CADENCE & PRESETS › Shows pause for ad breaks, or for one channel on its BREAKS › ADS page (a schedule block can set its own too).
- New break settings under BREAKS › CADENCE & PRESETS and in the TV menu’s new SETUP › BREAKS: how far breaks keep from a show’s start and end, ad variety (other ads the same length, also slightly shorter ones, or the same ads every time), and whether Q may skip a break (always, only in the time machine, or never). A channel can set its own ad break interval on its BREAKS › ADS page.
- More you can now set: when Up next appears and how long the rating and other program cards stay up (ON SCREEN › PROGRAM CARDS), where the end-of-break jump lands, what a file that won’t play does (fix it, stand by until the next program, or show an error, under SYSTEM › START-UP & POWER or per channel on its PLAYBACK page) and how often a stalled file is retried, what sped-up end credits sound like (muted, kept or turned down), and a 15-minute grid for fit to time slots.
- A channel’s ad cadence now counts program time, and a break that would land within a minute of a program’s start or end moves to between programs. Each break plays the same length every time it airs, with different ads of the same length so it still varies. Skipping a break (Q) moves you ahead to where it ends, the way a DVR skips ads.
- The time machine can jump to the end of a break: press \ (beside ] ) or pick END OF BREAK in the TV menu’s TIME MACHINE. It lands a few seconds before the show comes back, so you can check the cut back without sitting through the ads.
- Setup is reorganised so each setting has one home. PROGRAMMING is now BREAKS; the guide and the time machine have their own GUIDE & TIME MACHINE section; HELP moved to the ? button at the top. A channel’s ADVANCED page is now PLAYBACK, and its program card switches moved to LOOK › PROGRAM CARDS. Settings search finds every setting by its new place, a channel’s own settings included.
- New settings: a warning before auto-standby turns the TV off, and whether RerunTV starts on or in standby (SYSTEM › START-UP & POWER); how long the sleep timer fades, and when its countdown appears; relocking a PIN channel after a while or when the TV is turned off (HOUSEHOLD); the welcome-back card and how long away counts (ON SCREEN › PROGRAM CARDS); how long the trivia card and the station ID bar stay up, and the fade into and out of breaks (BREAKS); how loud the volume leveler aims (PICTURE & SOUND › SOUND); and how often to check for updates.
- The time machine’s jumps and ranges are yours to set under GUIDE & TIME MACHINE › TIME MACHINE: which morning and weekend day its presets go to, how many days the date picker reaches, the week’s first day, the scrubber’s first step and span, and the fastest shuttle speed.
- In TV mode you can choose what ◀, ▶, OK, Back and the colour buttons do on live TV: SYSTEM › REMOTE & KEYS › REMOTE BUTTONS, or SETUP › REMOTE in the TV menu. The guide and menus keep their own keys.
- The companion app’s Settings screen now shows the same sections and pages as setup here, with a Simple and Advanced view, every setting’s default even if you never changed it, and the new settings above. The phone’s remote counts down to the end of a break, offers SKIP BREAK only where your skipping rule allows it, and has END OF BREAK in its time machine. A paired phone can no longer change the PIN lock, network, update or PC power settings; those stay on the box.

## 2026-11-10

- Plugin channels show the channel banner on the Cable Guide themes too, with the channel’s name and what’s on.
- Changing channels while the banner is up now switches it to the new channel. Before, flipping onto a plugin channel left the previous channel’s banner on screen.

## 2026-11-09

- Your media library, viewing history and saved lookups (TMDB results and the volume-levelling and black-bar measurements) now live in one database file, rerun.db, instead of large files rewritten on every change. Library edits and the viewing log save only what changed, and the viewing history keeps up to 50,000 programs instead of 2,000.
- Nothing to do: everything moves over by itself the first time this version starts, and the old library file is kept beside it as library/index.json.pre-sqlite. Your channel lineup is unchanged and stays in channels.json.

## 2026-11-08

- Fourteen older themes are gone: the blue guide grids the Cable Guide skins replaced, near-copies of other themes, and looks not based on a TV box. If you used one, your box switches to the closest theme still included (most go to Cable Guide HD ’15 or Classic ’05).

## 2026-11-07

- RerunTV opens about a second sooner: plugins that run in their own process now start side by side instead of one after another. A plugin still waits for the plugins it depends on.

## 2026-11-06

- RerunTV runs on a newer engine (Electron 45, Chromium 156), with its security fixes.

## 2026-11-05

- Sped-up end credits now start where a film’s credits really begin, instead of a fixed 90 seconds before the end. FIND FADES (PROGRAMMING › CADENCE & PRESETS) and FIND ACT BREAKS on a channel’s TITLES now also find where each file’s end credits start, from the same read, and a channel with SPEED UP END CREDITS on uses it. Credits on a black background are found; ones over picture keep the channel’s lead time. On a channel fitted to time slots, the credits squeeze starts there too. Turn it off with Speed up credits from where they start.

## 2026-11-04

- Breaks inside a show can land where it was really cut for commercials. PROGRAMMING › CADENCE & PRESETS › Line up mid-show breaks with fades moves each mid-show break to the nearest fade to black (within 3 minutes, adjustable), so a break no longer cuts a scene in half. Breaks with no fade nearby stay where they were. On a channel fitted to time slots, the breaks spread through each program move the same way.
- The fades are found by reading each show once: FIND FADES there does every show on channels that break inside shows, and FIND ACT BREAKS on a channel’s TITLES does the files you select. About half a minute per episode, a few minutes per film; you can stop and pick up later. Openings and end credits are ignored.

## 2026-11-03

- TMDB matches go down to the episode: a file with a season and episode (S02E01 in its name, or from its details) gets that episode’s own title, description and air date instead of the show’s, and MATCH searches by the show’s name rather than the whole file name.
- A TMDB match fills in an empty TV rating from the US rating; a film’s rating becomes the one it airs under (PG-13 shows as TV-14).
- Matching prefers a film for a feature-length file and a show for an episode, and keeps a year in the name to pick the right version. MATCH FOR SELECTED looks a show up once for all its episodes, and re-does episodes that only had the show’s description.
- Both are switches under PLUGINS › TMDB Metadata › MATCHING.
- New plugin, TVmaze Episodes: a TVMAZE button on each TITLES row fills in an episode’s title, synopsis and series name, and records when and on which network it first aired. No account or key; data from TVmaze.com (CC BY-SA).
- Program info shows what the matches found. On the cable-box layout the page is headed by the series, the description opens with the episode in quotes and ends with “Starring …” and “First aired September 20, 2005 on its network.” The I card on other themes adds the series and episode number, the poster, and first-aired and cast tags. GUIDE & THEME › Cast and air date on program info turns the credits off.
- DETAILS FROM YOUR FILES also picks up posters beside your media (a file’s own -thumb or -poster image, a movie folder’s poster.jpg or folder.jpg, a show folder’s poster) for the I card.

## 2026-11-02

- Fit to time slots (opt-in, per channel or for the whole box): each program ends on the next half hour or hour. One that runs a little long is shortened by speeding up its end credits, then gently sped up, within limits you set, and shows a formatted-for-television card; one that runs short gets breaks to fill the gap. End credits gain settings for when they speed up, how much they may save, and four squeeze-back layouts.
- The full guide’s header no longer overlaps: title and channel, time and rating, and two lines of description all fit above the search line.
- The Classic skin uses a typeface closer to the original boxes’, and the Mini Guide sits straight on the picture without a border.
- Episode titles, descriptions, ratings and series names can come from the files themselves: .nfo files beside them (the kind media centers and library managers write) and tags stored inside them. Use READ NFO & TAGS on a channel’s TITLES page, or LIBRARY › SYNC › DETAILS FROM YOUR FILES to fill in every channel at once or to fill new files as they arrive. Only empty details are filled, and release names or website banners left in a file’s tags are ignored.
- LIBRARY › REVIEW can read the same files, so its suggestions use a show’s real name, episode titles, ratings and descriptions where a file has them.
- A TMDB match now belongs to the file, not one channel: it reaches every channel and schedule block that plays the same file, a file newly added to a channel picks up what its other copies already have, and LIBRARY › SYNC › FILL IN ALL CHANNELS NOW shares matches you made earlier.
- TMDB matching finds titles whose file names carry a year, such as “Some Special 1964”, “(1995). Some Film” or “An Episode (February 13, 1943)”. The year is used to pick the right version instead of being searched for.
- On the cable-box layout, a program page ends with “Starring …” when a TMDB match found the cast. The TMDB Metadata plugin asks for approval once after updating, because it now declares the site it contacts.
- A new on-screen layout modelled on a mid-2000s digital cable box, in two skins: HD (black, square, blue focus) and Classic (blue, rounded, yellow focus). Pick either under GUIDE & THEME › Theme; every older theme keeps the layout it always had.
- On the new layout: the guide keeps the live picture in its corner, the channel banner and a Mini Guide sit over the picture, MENU opens a Quick Menu and then the Main Menu, and I opens a program page with its actions as icons.
- New pages there: Search with an on-screen keyboard, Listings by Channel, and Messages (your reminders and a downloaded update; an envelope in the corner counts them).
- Channel Setup on the new layout shows the setting you are on and what it does at the top, instead of a line under every row, and on/off and choice settings read as ‹ value › bars.
- The RECORD button on a remote now records; captions and audio-track buttons work.
- New installs start on the HD skin.
- The new layout has depth: shaded bars and cells, a focus that glows, and panels, buttons and dialogs that cast a shadow. Classic gets the glossy buttons of its era.
- In a desktop window the new layout uses smaller type, so the guide shows about twice as many channels; TV mode keeps the size you can read from across the room.
- Short shows no longer clutter a row: back-to-back episodes too short to label merge into one guide cell, named for the series when they are all one show.
- Buttons are spaced evenly, with more room around them.
- The update window that shows while RerunTV updates now matches your theme, including the HD and Classic skins.
- Channel logos on the HD and Classic skins: each channel’s icon shows in the guide, the Mini Guide, the channel banner and program pages. While a menu or page shows the picture in its corner, the logo bug shrinks with it into the same spot.
- The time machine calendar fills the screen and shows the chosen day’s whole schedule for a channel, with special programming named and marked. Pick a program to jump to its start, or step through channels with ‹ ›.
- On the HD and Classic skins: no scrollbars, screens cut instantly like a real cable box, and What’s New and the guide’s top line use the skin’s own type.
- Search on the HD and Classic skins lists each show once, with how many times it airs; OK on it lists every airing. Prefer the old list of every airing? Turn off Group search results by show under GUIDE & THEME › Guide (also in the TV menu).
- Fixes on the HD and Classic skins: the guide’s time row lines up with the programs under it, the menu opens over the guide instead of underneath it, choosing Search no longer types an A, and channel names show as you wrote them.
- Lists on the skins show whole rows instead of a half-cut one at the bottom: the full guide, Search, Listings by Channel and the calendar’s day.
- The time machine bar, quick notices, TIME SHIFT, Recent Channels and the calendar take the skin’s look and are readable from the couch; the LIVE marker no longer covers a program title.
- Pointing with the mouse outlines a choice instead of filling it, so only the focused or chosen item looks selected. Setup on the skins reads in title case, and the channel banner and corner tags stay out of the way while a menu or page is up.

## 2026-10-29

- Plugins you install yourself now work in a release build: a plugin talks to its own background code through one shared, checked route instead of needing its own entry built into the app.
- Plugin permissions in plain words: the approval prompt and each plugin’s page say where it runs, which sites, files, programs and ports it can use, and whether it is sandboxed (a plugin that is not gets a red APPROVE FULL ACCESS button). A plugin can list the sites it connects to, and a sandboxed one is held to that list. Each plugin’s page also shows what it has done since start: calls, refused calls, sites reached and sites blocked.
- Companion app on Android: the app now reaches the box over your home network (it could not before in installed builds), and SCAN QR CODE reads the pairing QR on the Companion App panel. A failed connection or scan now says what was tried and why it failed.

## 2026-10-22

- Skip a commercial break with Q (the blue button on a remote, SKIP BREAK on the phone). The show comes back where it left off.
- The sleep timer now shows a SLEEP m:ss countdown over the picture for its last five minutes, and the phone remote shows it too, along with how long the current show has left and what is next.
- The I details card also says why the show is on: the block or lineup that picked it and the ad flow behind its breaks.
- The guide has a channel view button next to search: ALL CHANNELS, FAVORITES, or channels you have not watched in 14 days.
- When the box starts after a long time away, a short card says how long it was off and lists your next reminders.
- Setup: DUPLICATE, RUNNING BEHIND… copies a channel shifted by some hours (a second copy of a channel that is never on the same episode); the multi-select bar can hide channels from tuning and shift their schedules, with a count of the programs that will move. The CHANNELS sidebar item is badged when files are missing.
- Restore points: importing a config, settings or channel, applying a preset and relinking a folder each save a named backup first (SETTINGS › Backups).
- Shut down the PC from the box. SYSTEM › POWER has a new switch, off by default, that adds SHUT DOWN PC to the TV menu (desktop and TV mode) and a SHUT DOWN PC button to the companion remote. Both ask first, then count down 20 seconds on the screen and on the phone, with CANCEL on either. A second option makes the box’s own power-off (P, the remote’s power button, the TV menu) shut the computer down too; auto standby and the screen turning off never do.
- Steadier playback: Setup no longer lets a break or channel change start playing behind it, a paused or stalled picture resumes by itself, and a time-of-day block that crosses midnight (10 PM to 2 AM) with a day filter now follows the right day.
- Folders on a slow or sleeping drive: files that cannot be read yet are skipped and listed instead of being added as 3-minute videos, and a failed save keeps you in Setup with a message.
- Safer sharing: a phone or tablet paired to control the box now needs the pairing code again after 7 days, a guest on the viewer link can no longer see the companion app code, and a plugin that is off or waiting for approval stays completely inert. The Cast to TV plugin asks for approval again.

## 2026-10-18

- Volume leveler has a new CONSISTENT setting (PICTURE & SOUND › VOLUME). It levels every show and commercial to a slightly lower common volume, so quiet files are no longer stuck below loud ones when the master volume is high, loud ads are cut deeper, and a file is held back for the moment before its loudness is measured instead of blasting.

## 2026-10-17

- Channel presets: LIBRARY › PRESETS lists every preset (built in, from a plugin, or yours) with how much of your library fills it, and builds a channel from one in one undo step. A preset creator lets you make your own: slots of programs (kind, genre, era, series, tags), weekly or date-range blocks or a 24/7 loop, a slot of ads that play only on that channel, shuffle, and the artist / song card. Start from scratch, from an existing channel, from an imported file, or by customizing a built-in.
- Two new built-in presets: MUSIC VIDEOS (music videos around the clock, shuffled, with music ads and the artist and song shown on screen as each video starts and ends) and CHRISTMAS TV (only Christmas movies, specials and episodes, with Christmas ads in the breaks).
- A channel can show an artist / song card as each video starts and ends (the IDENTITY tab). It reads the artist and title the library tagged, or an “Artist - Title” filename.
- Auto-tagging now recognises music videos (artist and title from an “Artist - Title” name in a music folder), bumpers and commercials by their folder, and the specific holiday in a path (christmas, halloween, …) as a tag, plus more genres (sci-fi, western, fantasy, crime, game show, …). The library item editor gained Artist and Album.

## 2026-10-12

- First-run setup now has a CHOOSE HOW IT LOOKS page (page 2 of 3): FULL RETRO LOOK, GENTLE (no screen flicker or channel-change static) or MINIMAL (no CRT effect at all), with a note for people who are sensitive to flashing. You can change it later under Picture & Sound. The TV-mode setup wizard has the same choice (page 3 of 5).
- RerunTV is now in beta: releases are numbered 0.2.0-beta.N, and the update check follows them.
- Three plugins have new names (your settings, approvals and theme carry over on first launch): the music channel plugin (CH 910) is now Digital Music Channel and asks you to approve it once, the guide plugin is now Guide Channel, and the 1994 guide theme is now Scrolling Guide 94.
- A generated demo library (scripts/make-demo-library.js) lets anyone try the app with slow, soft test video and static and flicker already off, and the README has a photosensitivity notice listing the CRT effect, flicker and channel static switches.

## 2026-10-08

- Time machine: a scrub you have parked now holds still, so pressing Enter or T lands exactly where the picture was however long you waited. Picking a date on the calendar plays straight away with a note of where it landed, and T after a scrub no longer reloads the video.

## 2026-10-07

- Time machine calendar: press D (or TIME MACHINE › PICK A DATE… in the TV menu, or CALENDAR… in a channel's PREVIEW) to pick any date and time on a month grid. Days with a date-range block carry a dot, and the footer shows what would be airing there.
- Date-range blocks can repeat every year on their own: RESTART FROM ITS FIRST FILE EACH YEAR begins the playlist again at the start of each year's range, and STARTS ON THANKSGIVING follows the 4th Thursday of November.

## 2026-10-06

- Bumper text can count calendar days: DAY {dayNumber:12/1} OF 25 shows the day of a run that started Dec 1, and {daysLeft:12/25} counts down to Dec 25. Both stay blank outside the range.
- A channel can take individual videos as well as whole folders: ADD FILES in the channel's actions (or its ⋯ menu, or CONTENT › Folders) picks several at once, and files you add this way are listed there with their own REMOVE buttons.
- Audit fixes: the REPEAT / NEW EPISODE badge and other start-of-show corner cards no longer linger after a channel change or sit on top of a break; the sponsor message card no longer sticks on screen; the O-key layout editor now returns to the picture instead of Setup; the footer no longer sticks on SAVING…; release notes in HELP read as plain text.
- Setup polish: sentence-case helper text on a channel's LOOK page, tidier Sound rows, the No signal card lines up under Dynamic overlays, and the header search clears when you change tabs.
- The flow editor shows older bump-in/bump-out steps in its Bumper type list, the flow list updates its target channels as you edit, and the guide explains an empty channel search when upcoming programs still match.

## 2026-10-05

- The live overlay layout editor (O key) was rebuilt: a preview of the real picture, smart snapping to edges and other elements, undo/redo, and H to tuck the controls away into a clean view.
- The logo and corner badges keep their margin on letterboxed or pillarboxed pictures and stay on the picture instead of on black bars.
- Two audit rounds hardened the LAN viewer, plugin approvals, media limits and the personal PIN, and finished setup-screen validation and accessibility.

## 2026-10-04

- Remove baked-in black bars: finds letterbox bars inside the video itself and frames just the picture. New default logo size that scales to 1080p or 4K, reset-this-panel buttons, and a settings-only export/import.
- Remappable keys for live TV (SYSTEM › Keys), per-channel number chip, and a Guide & Theme page split into Guide, Theme and On-screen.
- Music channel: cover art, a CD-rack / record-crate cabinet and search by artist, song, album or year.
- Combiner now converts only the clips that differ, reports progress, and uses the GPU when re-encoding.

## 2026-09-29

- Simple and Advanced settings views: Simple shows everyday controls and search still finds everything; Advanced shows the lot.

## 2026-09-26

- The Video Splicer is built in (LIBRARY › SPLICER): cut recordings into episodes, ads and bumpers, then combine clips.
- Updates now keep your library, profiles and assets when the installer replaces the app folder.
- Digital Music: pause and seek on demand, and search the library by song, artist, album or year.

## 2026-09-23

- TV on a second screen: per-screen placement and fullscreen, TV mode per screen, a sound output picker, screen edges, follow the TV's power state, and volume levelling per file.

## 2026-09-13

- TV mode for a couch and remote: a TV menu, banner hub, remote test and learn mode, on-screen keyboard, game controllers, Tizen/webOS remotes and HDMI-CEC.
- Time machine scrubber strip with a Go to menu, guide program actions, shorts grouped in the guide, breaks drawn as a band, and call letters.
- SCHEDULE › ON AIR is an editable programming timeline with edit previews and an explanation of every layer.
- A media library with catalogue, review and smart channels; households, DVR and watching together; theme eras; a LAN control panel; and full undo/redo for every setting.

## 2026-08-24

- Unified the app typography around the original cable-guide face, with a separate readable face reserved for longer descriptions; fixed the downloaded-update notice so its copy and actions fit as a responsive card.
- Added five explicit update policies, including the new recommended pre-launch update flow, plus a two-step first-time setup that explains local-media privacy, autosave/backups, optional integrations, and the update choice.
- Channel Health can now relink a moved local media folder: it preserves the old relative layout, verifies the proposed replacement, previews unresolved files, and updates shared channel/schedule references as one undoable edit.
- Completed the feature audit: channel packages, Air Check, safe playback-order editing, guide-wide program search/reminders, backup comparison and pinned snapshots, per-channel broadcast identity, opt-in smart library sync, and redacted plugin diagnostics/support export.

## 2026-08-19

- Boot-time power-on animation (DISPLAY > PICTURE toggle, on by default) — the app now plays the same powering-on CRT flash the manual power button uses when it first lands on the TV screen, instead of cutting straight to live video. Wood-Grain Console, Late-Night UHF, and Digital Satellite each got their own period-appropriate version (sluggish tube warm-up, tearing signal, crisp digital snap).
- Fixed a real bug where an approved plugin's REVIEW & APPROVE PERMISSIONS button could keep showing (and the approval could silently be lost) after a restart — the approval write and the settings screen's own autosave were racing each other.
- PLUGINS tab: an approved plugin now shows a plain "Permissions approved" note instead of the approve button, with REVOKE PERMISSIONS and FULLY UNINSTALL actions next to it — uninstall opens its own themed confirm dialog since it permanently deletes the plugin's files.

## 2026-08-17

- Full undo/redo (Ctrl+Z / Ctrl+Shift+Z) for setup-screen edits, with toolbar buttons and a command palette (Ctrl+K) for jumping to any tab/sub-tab or running common actions.
- Keyboard-nav overhaul of the setup screen: arrow-key navigation between tabs/sub-tabs and between channel rows/interstitial cards, with Enter/Delete acting on the focused row.
- Drag video files straight from Explorer onto a channel row or the interstitials pool to add them, instead of only via CHOOSE/ADD FOLDER.
- App-wide QOL batch: save-state indicator, breadcrumb trail, session-resume for setup tabs, labeled backups, a migration notice, cross-channel search + NOW/NEXT dashboard, copy-channel-settings, drag-to-reorder channels, a combined health dashboard, and bulk bumper/ad preview.
- This HELP tab.

## 2026-08-16

- 4 new theme eras — Wood-Grain Console (1978), Late-Night UHF (1988), Network Prime Time (1996), Digital Satellite (2001) — each with its own channel-change transition, idle screensaver, synthesized sound (tune/power SFX + ambient texture), guide-grid look, and CRT picture bias, not just a recolor.
- Fixed a Shopping Network modal that could survive a channel change; fixed the PPV order button showing the wrong price; fixed a clipped bulk-title input.
- Virtual Channels settings panel is now collapsible with a filter instead of one long scroll of 17 cards.
- New "STRIP RELEASE TAGS" bulk button cleans up scene-release-style filenames in the Titles editor.
- Live CRT-effect preview swatch on the DISPLAY tab.

## 2026-08-09

- Bulk-tag by folder/selection with tag autocomplete, rotating config backups with restore, PREVIEW/test-tune (with block picker + quick-jump buttons), channel health check, SMPTE test pattern for unconfigured channels, episode countdown bumper placeholder.
- Interstitials/ad-preset UI redesigned into collapsible cards; settings sub-tabs added across DISPLAY/PROGRAMMING/AUDIO & SYSTEM; setup screen widened to use most of the window.

## 2026-08-05

- Channel EDIT view unified into one tabbed panel (Folders/Schedule/Titles/Ads/Logo); per-channel calendar with color-coded days, conflict detection, and inline day-override editing; blocks unified onto one trigger schema (day-of-week or date-range, with daily/weekly advent-calendar modes); tagged-interstitials pool replacing the old separate commercial/station-ID/trivia systems; per-channel/per-block volume and content-vs-ad volume layers.
