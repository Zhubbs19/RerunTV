// HELP tab: feature guide, shortcuts reference, changelog, release notes and
// the update settings panel. Split out of settings.js.
import { S, dispatch } from '../core/state.js';
import { escapeHtml, readableReleaseNotes } from '../core/util.js';
import { alertDialog } from './dialogs.js';
import { helpShortcutsGridEl, helpChangelogListEl, helpVersionEl, checkUpdatesBtn, updateModeSelect, updateStatusLineEl, updateSettingsPanelEl, helpReleaseNotesListEl, releaseNotesPanelEl, helpGuideListEl, helpGuideSearchEl, helpPrintManualBtn, hintBarEl } from '../core/dom.js';

// ---------- HELP tab: feature guide + shortcuts reference + changelog ----------
// The shortcuts grid is built from the hint bar's own spans (index.html)
// rather than a second hand-typed copy — one source of truth for "what do
// the keys do," so this can't drift out of sync with the real hint bar the
// way a duplicated list would the next time a shortcut changes. The guide
// below has no such live source to build from (it's explaining *why*/*how*,
// not reciting an existing list), so it's hand-written and needs updating by
// hand when a covered feature changes shape.
let helpTabRendered = false;

// Written to be read by an actual beginner, not a hobbyist who already knows
// what a "bumper pool" is — short sentences, plain everyday words, one idea
// per paragraph. Still uses numbered SECTIONs and NOTE:/TIP:/CAUTION:
// callouts (renderHelpGuide below bolds those words) since that structure
// genuinely helps scanning, but the prose itself should read like a friendly
// person explaining the app, not a 1980s owner's manual. `group` doubles as
// the SECTION heading shown above a run of same-group entries.
const HELP_GUIDE = [
  { group: 'SECTION 1 — WELCOME', title: 'Getting Started With This Guide', body: [
    'Welcome! This guide explains what everything in the setup screen does, organized by tab so it\'s easy to find what you need.',
    'TIP: Use the SEARCH THE GUIDE box above if you already know roughly what you\'re looking for — it searches both the topic titles and the text inside them.',
    'Don\'t feel like you need to read this all at once. Most people just build their first channel (see SECTION 2 below) and come back here later when they want to try something new.',
    'NOTE: RerunTV is in beta. If something looks wrong, check HELP › WHAT\'S NEW for recent changes, and report problems on the project\'s GitHub page.',
    'NOTE: RerunTV is vibe-coded: an AI coding agent wrote almost all of it under the direction of the project owner, and it has not had an independent code review or security audit. See the README on GitHub for details.',
  ] },
  { group: 'SECTION 2 — GETTING STARTED', title: '2.1 Setting Up Your First Channel', body: [
    'STEP 1: Go to the LINEUP tab and click "+ ADD CHANNEL". A new, empty channel will show up.',
    'STEP 2: Click "ADD FOLDER" and pick a folder of video files on your computer. The app scans it, figures out how long each video is, and builds a playlist for you automatically. A big folder might take a minute — that\'s normal.',
    'STEP 3: Want more than one folder on the same channel? Just repeat step 2. You could put cartoons and movies on the same channel, or keep them on separate channels — totally up to you.',
    'NOTE: You can rename a channel or change its number any time by clicking directly on its NAME or NUMBER in the list.',
    'TIP: PLAY ORDER (a channel’s CONTENT › ORDER card) shuffles the lineup. On its own the shuffled order stays the same every time the channel loops; with START THE LINEUP OVER EACH DAY set, it is a new order every day.',
    'STEP 4: When you\'re ready, click "START WATCHING" in the bottom-right corner to leave this screen and start watching. That\'s it!',
  ] },
  { group: 'SECTION 2 — GETTING STARTED', title: '2.2 Trying RerunTV Without Your Own Media', body: [
    'No library handy? Each release on GitHub has RerunTV-demo-library.zip, a gentle demo lineup of generated test video: slow soft colors, quiet tones, nothing copyrighted.',
    'STEP 1: Download the zip from the Releases page on GitHub and unzip it somewhere permanent. (Developers can generate the same thing with scripts/make-demo-library.js, which needs Node and ffmpeg.)',
    'STEP 2: In the LINEUP tab, click "+ ADD CHANNEL" for each folder it created, use "ADD FOLDER" to point the channel at it, then click "START WATCHING".',
    'TIP: The zip has a README.txt with these steps and suggested channel numbers.',
  ] },
  { group: 'SECTION 3 — CHANNELS', title: '3.1 Editing a Channel: Folders, Schedule, Titles, Ads, and Logo', body: [
    'Pick a channel in the list to open its settings. The pages along the top are OVERVIEW (the common options), CONTENT (FOLDERS and TITLES), SCHEDULE, LOOK (LOGO, OVERLAYS, TICKER, IDENTITY), BREAKS (ADS, END CREDITS, FIT TO TIME SLOTS) and ADVANCED. The main ones:',
    'FOLDERS — add or remove which video folders feed this channel.',
    'TITLES — rename individual shows, set their order, and fill in episode titles, descriptions and posters (see 3.6).',
    'SCHEDULE — set up a real broadcast-style schedule using PROGRAMMING BLOCKS, plus a CALENDAR for marking special dates.',
    'ADS — control how often commercial breaks happen on this channel. END CREDITS and FIT TO TIME SLOTS are covered in 4.5.',
    'LOGO — show a small logo in the corner of the screen while this channel is playing, like a real TV network watermark.',
    'NOTE: If you don\'t set up any BLOCKS, the channel just plays through its whole library on a loop. Blocks are completely optional — only bother with them once you want an actual schedule, like "cartoons in the morning, movies at night."',
  ] },
  { group: 'SECTION 3 — CHANNELS', title: '3.2 Programming Blocks and the Calendar', body: [
    'A PROGRAMMING BLOCK is just a time slot with its own lineup — for example, "cartoons, weekdays, 4–6 PM." You can trigger a block two ways: by day of the week and time (repeats every week), or by a specific date range (great for holidays or a limited-time marathon).',
    'TIP: Turn on WEEKLY ROTATION on a block if you want its lineup to change from week to week instead of repeating the exact same shows every time.',
    'ON AIR (the first view in SCHEDULE) shows the week this channel will actually broadcast, with every show, ad break and sign-off after blocks, calendar days, presets and flows are all applied. Click any program to see which block or preset produced it, the breaks inside it, and a WATCH FROM HERE button.',
    'The CALENDAR (same tab as SCHEDULE) shows you a full month at once, color-coded by what\'s playing each day. It automatically flags anything that conflicts, and you can override a single day without messing up your regular schedule.',
  ] },
  { group: 'SECTION 3 — CHANNELS', title: '3.3 Previewing, Fixing Problems, and Editing Multiple Channels', body: [
    'PREVIEW (on every channel row) shows you what that channel would look like at any date and time, right in the setup screen — no need to actually tune to it. Use the quick-jump buttons to skip to the start of a show, the next ad break, an hour later, and so on.',
    'CAUTION: If you move, rename, or delete video files outside the app, the channel won\'t know where they went. Click "CHECK CHANNELS" to scan for anything missing, and "FIX PLAYBACK" to relink or remove those files.',
    'Need to change something on a bunch of channels at once — like favoriting several, or bulk-deleting? Ctrl+click channels in the list to pick several (Shift+click picks a range, Ctrl+A picks them all) and the editor turns into bulk actions for the selection. Esc goes back to one channel.',
    'The selection bar can also hide channels from tuning, or shift their schedules by some hours, and it tells you how many programs will move first.',
    'TIP: DUPLICATE, RUNNING BEHIND… on a channel\'s menu makes a copy that runs a few hours behind the original, so the two are never on the same episode — like the East and West Coast feeds of a real network.',
  ] },
  { group: 'SECTION 3 — CHANNELS', title: '3.4 Playback Order, Channel Packages, and Broadcast Identity', body: [
    'The TITLES editor can sort naturally, reverse, restore folder order, create a repeatable seeded shuffle, or accept drag-and-drop ordering. Every automatic reorder previews the change and asks before it re-anchors the live channel.',
    'EXPORT CHANNEL creates a portable package containing that channel and the programming resources it directly uses. IMPORT CHANNEL merges one into your current box, remaps conflicting channel/resource numbers, and can relink missing local folders without replacing unrelated settings.',
    'IDENTITY lets one channel override the box theme, tune sound, static style, and accent colors. Leave any choice on INHERIT to keep following the box-wide theme.',
  ] },
  { group: 'SECTION 3 — CHANNELS', title: '3.5 Sub-Channels (7.1, 7.2)', body: [
    'Off by default. Most lineups are whole numbers all the way through, and there is no reason to put decimal points in front of everyone who does not want them.',
    'Switch on ALLOW SUB-CHANNELS at the bottom of the LINEUP tab and a channel number can then carry one decimal place, so you can run 7.1 and 7.2 alongside 7 the way a digital broadcast station carries sub-channels. Type the number into a channel\'s number box as 7.1.',
    'To tune one from the remote, type the main number, press the period key, then the sub-channel digit: 7 . 1. Everything else treats it as an ordinary channel — it sorts straight after 7, appears in the guide, takes blocks and breaks, and can be marked as a favorite.',
    'Only one decimal place is allowed. 7.1 is a channel, 7.12 is not.',
    'NOTE: with the option on, the up/down arrows in a number box step in tenths rather than whole numbers — that is the trade, and why it is off unless you ask for it. Switching it back off later does not break a sub-channel you already made: it stays in the lineup, in the guide and tunable. The option only controls whether you can type a new one.',
  ] },
  { group: 'SECTION 3 — CHANNELS', title: '3.6 Episode Titles, Descriptions and Posters', body: [
    'A guide full of file names is no fun, so the TITLES page has a few ways to fill in the real details. They only fill in what\'s empty, so nothing you typed yourself gets overwritten.',
    'AUTO-FILL › Read NFO files and embedded tags (on a channel’s TITLES page) reads what is already on your disk: the .nfo files that media centers and library managers write next to your videos, and the tags stored inside the files themselves. It also picks up a poster sitting beside your media (a file\'s own -poster or -thumb image, or a poster.jpg or folder.jpg in its folder). To do every channel at once, or to fill in new files as they arrive, use LIBRARY › SYNC & TAGS › DETAILS FROM YOUR FILES.',
    'MATCH looks a title up on TheMovieDB (the TMDB Metadata plugin, which needs a free API key). A file with a season and episode in its name, like S02E01, gets that episode\'s own title, description and air date; a feature-length file is matched to a film. A year in the name is used to pick the right version. MATCH FOR SELECTED does many rows at once and looks each show up only once.',
    'TVMAZE (the TVmaze Episodes plugin) fills in episode titles, synopses and series names, and records when and on which network an episode first aired. It needs no account or key.',
    'A match belongs to the file, not the channel: every channel and block that plays the same file gets it too.',
    'Press I while watching to see what was found: the series, the episode, the poster, the cast and when it first aired. Prefer it without the cast and air date? Turn off Cast and air date on program info under GUIDE & TIME MACHINE › GUIDE.',
    'NOTE: The two lookup plugins reach the internet, so each asks for your approval before its first use. Their settings are on the PLUG-INS tab.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.1 The Ad Pool', body: [
    'This is the shared library of everything that plays between shows — commercials, station IDs, "up next" bumpers, trivia cards. Each item is tagged with which channels or blocks it belongs to, so ad breaks automatically pull from the right ones.',
    'STEP 1: Click "+ ADD FOLDER" to bring in a whole folder of commercials at once, or "+ ADD ENTRY" to add one by hand — you can even make a text-only station ID with no video file needed.',
    'The GLOBAL DEFAULT AD CADENCE sets how often breaks happen for any channel that hasn\'t set its own. Drag directly on the timeline, or type in exact break points.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.2 Ad Presets and the Show & Ad Flow Builder', body: [
    'PRESETS (PROGRAMMING › PRESETS) lets you save a break pattern and apply it to anything with a matching tag, instead of picking one channel at a time — handy if you want every "sitcom"-tagged show to break the same way.',
    'ADVANCED FLOWS is a visual builder for the rare channel that needs an exact order of segments, bumpers, ad pods, and IDs instead of the usual automatic cadence.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.3 On-Screen Extras', body: [
    'TEXT TICKER scrolls a message along the bottom of the screen, like a news channel.',
    'The Emergency Alert System and Breaking News Alerts have their own settings — look for SETTINGS next to each one in the PLUG-INS tab. EAS runs a periodic test alert (or press E to trigger one now); Breaking News interrupts with a styled bulletin, either automatically or on demand with the B key.',
    'NOTE: Press I any time to see details about what\'s currently playing, including why it is on (the block or lineup that picked it). Press T to open the TIME MACHINE and jump the schedule backward or forward, and Q to skip the commercial break you are in (the blue button on a remote) — the show comes back where it left off.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.4 Air Check', body: [
    'AIR CHECK is the broadcast resolver console. Pick a channel and time to see which source, show position, schedule block, ad policy, and output RerunTV resolves, plus why that result won. Previous/next boundary buttons make timing problems easier to isolate.',
    'The pool inspector shows which bumper and ad entries are eligible. FORCE ON TV previews one selected entry without rewriting the real schedule.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.5 Breaks at Fades, End Credits, and Fitting Programs to Time Slots', body: [
    'Three options make a channel run more like a real station. All of them are off until you turn them on.',
    'LINE UP MID-SHOW BREAKS WITH FADES (PROGRAMMING › AD BREAKS › WHERE BREAKS GO) moves each break inside a show to the nearest fade to black, within 3 minutes by default, so a break lands where the show was really cut for commercials instead of in the middle of a scene. A break with no fade nearby stays where it was.',
    'STEP 1: First the shows have to be read once to find their fades. FIND FADES on that same page does every show on channels that break inside shows; AUTO-FILL › Find act breaks and end credits on a channel\'s TITLES page does just the files you pick. Expect about half a minute per episode and a few minutes per film. You can stop and pick up later.',
    'SPEED UP END CREDITS (a channel\'s PROGRAMMING › END CREDITS) plays the credits fast while the screen promotes what\'s on next, the way networks squeeze credits to the side. Choose from four layouts. The same reading that finds fades also finds where a film\'s credits really start, so the speed-up begins there instead of a fixed time before the end.',
    'FIT PROGRAMS TO TIME SLOTS (box-wide under PROGRAMMING › FIT & FORMATS, or per channel under BREAKS) makes every program end on the next half hour or hour. A program that runs a little long is shortened by speeding up its credits, then by playing it slightly fast, within limits you set, and opens with a formatted-for-television card. One that runs short gets breaks to fill the gap, from your ad pool or as placeholder slots.',
    'TIP: Keep PLAY A PROGRAM FASTER BY AT MOST at 5% or below. Stations really did this, but above that voices start to sound rushed.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.6 Finding Your Way Around the Breaks Pages', body: [
    'Each Breaks page is split into titled cards, with a row of links at the top that jumps to each one; a number on a link counts the settings on that card you changed from the default.',
    'When a channel or schedule block sets its own value for something on a page, a line under the page title says so. SHOW lists them, and each one opens that channel or block.',
    'A channel’s BREAKS tab has the same pages and cards (Ad breaks, Station breaks, End credits, Fit to time slots), each row starting on "Box default". SHOW ONLY WHAT THIS CHANNEL CHANGES hides the rest.',
    'A schedule block’s SETTINGS button opens the same pages for that block, each row starting on "Channel setting", plus its own ad schedule. USE THE CHANNEL’S SETTINGS clears everything the block sets.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.7 Play Order, Stripping, Holidays and More Break Options', body: [
    'PLAY ORDER (a channel’s CONTENT › ORDER, or a block’s SETTINGS › ORDER) plays shows shuffled, one episode of each show in turn, or season by season. START THE LINEUP OVER EACH DAY AT begins every day with the first show at that hour; shuffled, the order is new each day.',
    'A weekday block can air ONE EPISODE PER DAY (its mode on the block card), and a block can CARRY another channel for its hours. A date-range block can start on a holiday that moves: Easter, Mother’s Day, Memorial Day, Father’s Day, Labor Day, Thanksgiving or Super Bowl Sunday. Outside broadcast hours a channel can show a test pattern or carry another channel overnight.',
    'PROGRAMMING › AD BREAKS can fill each break to about a length, cap commercial minutes per hour, and keep the first break a few minutes into a show. PROGRAMMING › STATION BREAKS can air station IDs and trivia between programs (the show waits) and trivia inside each ad break. An entry in the pool can air only in a season.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.8 Formats, Breaks Filled to the Second and How Often Each Ad Airs', body: [
    'A FORMAT (PROGRAMMING › FIT & FORMATS) is a named slot type the way a station laid out a half hour: a sitcom, drama hour, movie, news, kids’ or talk slot, by era from the 1960s to the 2010s, or a cable rerun. It sets how much of the slot is program, how many breaks there are and how long each is, a cold open before the first break, a station ID in the break after the program, and kids’ rules (bumpers around every break, an hourly ad limit). Pick one for the box, a channel or a block with FORMAT on FIT TO TIME SLOTS; Auto keeps your own settings. COPY a built-in one to make your own.',
    'With SIZE BREAKS TO WHAT THE AD POOL CAN FILL on, a fitted break is set to a length your ads add up to exactly, and the end credits (then a slightly faster program) make up the difference. Each ad in the pool can say how often it airs (AIRS: more, normal, less, rarely), and a channel or block can say the same for any ad. On the TV, the I card’s AIR MORE, AIR LESS and NEVER HERE buttons do it for the ad on screen.',
    'TRAFFIC (PROGRAMMING › AD BREAKS) books ads the way a station’s traffic department did. In the pool, each commercial can say who it’s for (ADVERTISER), its CATEGORY, the dates it runs, the dayparts and show ratings it may air in, first or last in its break, and at most how often an hour or a day. KEEP COMPETING ADS APART keeps two ads of one category or advertiser out of the same break (or out of the same 15 or 30 minutes); an ad that can’t air in a spot is swapped for another of the same length, or the spot becomes unsold time filled with a PSA or a network promo. A break’s length never changes.',
    'A title can be part of a file: its own in and out points, so one story out of a two-story episode can air on its own. TITLES › ACT BREAKS places a fitted program’s breaks exactly where its act breaks are.',
  ] },
  { group: 'SECTION 4 — THE PROGRAMMING SECTION', title: '4.9 Intros, Credits and Cutting to Fit', body: [
    'FIND FADES (PROGRAMMING › AD BREAKS) and FIND ACT BREAKS (a channel’s TITLES) now also read each file’s chapters, where its program really ends, and, with FIND INTROS AND CREDITS BY COMPARING A SERIES’ EPISODES on, compare each episode with the others in its series: what they share near the start is the title sequence, near the end the credits and trailing logo cards, and clips from another episode at the start a recap. Each file is read once, a few seconds per episode, and the results are kept.',
    'LOOK FOR CREDITS OVER PICTURE adds a weaker check for a credits roll or lines of text over a scene. ANALYSE NEW FILES IN THE BACKGROUND reads every unread show one at a time (off at first: a big library takes many hours).',
    'Anything found with too little certainty waits in LIBRARY › REVIEW › MARKS TO CHECK, with a small player and a scrub bar: ACCEPT it, MOVE it (START HERE / END HERE) or REJECT it. A mark you checked is never changed by the next analysis. ASK ME TO CHECK MARKS sets how sure a mark must be to skip this.',
    'CUTTING TO FIT (PROGRAMMING › FIT & FORMATS) can cut the recap, shorten or cut the title sequence, cut the end credits to their last card, cut a scene after the credits, and cut trailing logo cards, only when a program needs the time or every time, in an order you choose. The tag (the scene between the last act and the credits) is never cut. A format can set these too: the cable rerun format cuts the recap and shortens the theme.',
  ] },
  { group: 'SECTION 5 — LOOK, PICTURE & SOUND, GUIDE & TIME MACHINE', title: '5.1 Picture Adjustments and the CRT Look', body: [
    'The CRT sliders — SCANLINES, VIGNETTE, GRAIN, FLICKER, CURVATURE, and BURN-IN — recreate the look of an old TV screen. Watch the preview update live as you drag each one.',
    'COMFORT AND PHOTOSENSITIVITY: some of these effects flicker or flash: the FLICKER slider, the CHANNEL STATIC burst when you change channel, the power on and off animations, and the optional signal-glitch, breaking-news and emergency-alert overlays. If you are sensitive to flashing lights or patterns, set FLICKER to 0, turn CHANNEL STATIC off, press C to switch the CRT effect off entirely, and turn the glitch and alert plugins off in the PLUG-INS tab. The first-run setup also offers this as a choice between FULL RETRO LOOK, GENTLE and MINIMAL. The pictures themselves come from your own media, which RerunTV can\'t change.',
    'This is general guidance, not medical advice. If you ever feel unwell while watching, stop and take a break.',
    'Press V any time to cycle through picture-color presets (P is POWER), or press A to cycle how the picture fits the screen: STANDARD (safe letterboxing, with a border for non-widescreen content if your theme has one), STRETCH (deliberately distorted, like squeezing a widescreen picture onto an old TV), and FILL (zooms in to fill the whole screen, cropping the edges).',
  ] },
  { group: 'SECTION 5 — LOOK, PICTURE & SOUND, GUIDE & TIME MACHINE', title: '5.2 Themes and the Channel Logo', body: [
    'GUIDE THEME (LOOK › THEME) changes the whole look and feel of your box in one click — the channel-change animation, the idle screensaver, the sound effects, the on-screen guide, and the picture\'s color, all at once, not just a color swap.',
    'CHANNEL LOGO shows a small logo in a corner of the screen while you\'re watching. TIP: Leave it in the same spot long enough and it develops a faint "burn-in" ghost, just like a real old TV — that\'s intentional, not a bug.',
    'SIGN-OFF & SIGN-ON (PROGRAMMING › STATION BREAKS) changes how a channel with broadcast hours ends its day: THE CLASSIC SEQUENCE ends exactly at sign-off time with a closing message in the channel’s station ID look, an anthem (add one to the pool as an Anthem), then the test pattern with a steady tone (pitch and level are yours; it never plays louder than −12 dBFS). YOUR OWN MEDIA, IN ORDER plays the channel’s Sign-off clips from the pool (set each one’s ORDER IN SEQUENCE in the pool editor) back to back, ending at sign-off time, then the test pattern if you keep one; sign-on does the same with Sign-on clips. A goodnight message alone is the other choice. Sign-on can run the sequence the other way round. A channel can choose its own on its STATION BREAKS page.',
    'A channel’s LOOK travels as one file: CHANNEL TOOLS › EXPORT THIS CHANNEL’S LOOK saves its logo and card positions, station ID look, identity and colour, break settings and play order (pick which), never its media or call letters. APPLY A LOOK… puts one on a channel, and COPY THE LOOK FROM ANOTHER CHANNEL… does it without a file; both ask for this channel’s call letters and list what changes. Undo puts it back.',
    'A channel that sets break settings of its own says so at the top of its BREAKS tab, with USE THE BOX’S BREAK SETTINGS to put them all back. From the couch: TV menu › SETUP › PROGRAMMING › CHANNELS THAT DIFFER lists them; pick a channel to put one setting back, or all of them.',
    'ERA (LOOK › THEME) sets a decade’s look in one step. Switch on ERAS SET PROGRAMMING TOO and its programming follows as well: how many commercial minutes an hour, how long a break is, station IDs between programs or on the clock, ad variety and when the first break comes (a 1980s station ran about 9 minutes an hour in 90-second breaks; 2016, 16 minutes in 3-minute ones). A channel can turn this on or off for itself on its BREAKS page, and its own values always win.',
  ] },
  { group: 'SECTION 5 — LOOK, PICTURE & SOUND, GUIDE & TIME MACHINE', title: '5.3 The Cable-Box Layout (Three Skins)', body: [
    'The whole box uses one layout, modelled on digital cable boxes from the mid-2000s to the mid-2010s, in three skins picked on LOOK › THEME. CABLE GUIDE CLASSIC \'05 is navy blue and rounded with a pale-yellow focus, and its full guide has a strip under the listings that points to one of the box’s features (▼ from the last row, then OK). CABLE GUIDE HD \'15 is black and square with a blue focus bar. CLOUD GUIDE \'16 is dark navy with rounded cells, the time in the corner of the guide and its tabs along the top (▲ from the first row, then OK). New installs start on HD.',
    'On this layout the guide keeps live TV playing in its corner. The channel banner and a Mini Guide sit over the picture, MENU opens a Quick Menu and then the Main Menu, and I opens a full program page with its actions as icons.',
    'It has a few pages of its own: SEARCH with an on-screen keyboard (each show is listed once with how many times it airs; turn off Group search results by show under GUIDE & TIME MACHINE › SEARCH for the old list of every airing), LISTINGS BY CHANNEL, and MESSAGES, which holds your reminders and any downloaded update. An envelope in the corner counts them.',
    'This setup screen changes too: it shows the setting you are on and what it does at the top, instead of a line of help under every row.',
    'TIP: In a desktop window the layout uses smaller type, so the guide fits about twice as many channels. TV mode keeps type you can read from across the room.',
  ] },
  { group: 'SECTION 5 — LOOK, PICTURE & SOUND, GUIDE & TIME MACHINE', title: '5.4 Watching With a Remote or Controller', body: [
    'Everything on the TV screen works with a remote or a game controller. Wherever you move, the spot you land on flashes briefly, the way a cable box redraws its highlight, so you can follow it from across the room.',
    'GUIDE OPENS AS (GUIDE & TIME MACHINE › GUIDE) chooses what GUIDE shows first: the mini guide over the picture, or the full page of listings with the picture in a corner. AUTOMATIC opens the full page in TV mode and the mini guide at a desk. FULL PAGE GUIDE and DOCK GUIDE in the TV menu switch it while the guide is open.',
    'In the time machine, PICK A DATE opens as a page of rows when you are using a remote: DAY, TIME, PROGRAM and CHANNEL. ◀ ▶ change the row you are on (on PROGRAM they step from show to show, and ◀ first goes back to the start of the one you are in), CH ▲ or RB moves a month ahead, CH ▼ or LB a month back, and OK on any row goes there. With a mouse and keyboard the month calendar opens instead.',
    'Browsing channels in the banner (OK, then ◀ ▶) shows a tab reading PREVIEW, which channel is still playing, and OK WATCH. The picture stays on the channel you were watching until you press OK.',
    'REMOTE BUTTON SOUND (PICTURE & SOUND › SOUND) adds a short beep or click to every remote or controller press. Channel and volume buttons keep their own sounds. It is off unless you turn it on.',
  ] },
  { group: 'SECTION 5 — LOOK, PICTURE & SOUND, GUIDE & TIME MACHINE', title: '5.5 Dayparts', body: [
    'A station’s day starts at 6 a.m. and is cut into dayparts: early morning, daytime, early fringe, early news, prime access, prime time (8 to 11, 7 to 10 on Sunday), late news, late night and overnight. GUIDE & TIME MACHINE › GUIDE › DAYPARTS lists them; rename them, move their start times (Sunday can start differently), add or remove one, or put back the US dayparts.',
    'Each daypart can set its own station IDs and trivia on the clock (whether they run, how often, how long), the logo bug, and the look and words of generated station IDs, bumpers and promos: “Add a setting for this daypart”. A channel can do the same for itself on its ADVANCED page, and move its own dayparts. A channel’s own setting wins over the box’s daypart; the channel’s daypart wins over both.',
    'NOTE: Station IDs and trivia set to air between programs, and everything about ad breaks, stay the same all day for now: they are planned with each show.',
  ] },
  { group: 'SECTION 5 — LOOK, PICTURE & SOUND, GUIDE & TIME MACHINE', title: '5.6 The Grid: Booking Shows Into Slots', body: [
    'A channel’s SCHEDULE › GRID is a week board, the broadcast day (6 a.m. to 6 a.m.) down the side with its dayparts and the days across. Click a half hour to book a show there: a slot airs one of the channel’s folders (or a block’s) on its days, at its time, for its length, fitted to the slot with its breaks. Hours no slot covers air the channel’s blocks and loop as before.',
    'Each airing moves on to the next episode: in order, season by season, or shuffled with no repeat until every episode has aired, counted from the rotation’s FROM date. An hour-long slot of half-hour episodes airs two. Give two slots the same name under SHARED WITH SLOTS NAMED and they move through one list together, like a weekday strip with a Sunday night repeat. An episode’s first time round shows as NEW; after that it’s a repeat. The slot panel lists its next ten airings.',
    'EXCEPTIONS, above the board, change one date: + ADD A SPECIAL books a special (one program), a marathon (a series in order, as many episodes as fit) or a preemption (the slots it covers don’t air; the blocks and loop do). A slot an exception covers is preempted, and its episode airs at the slot’s next airing instead; set WHEN PREEMPTED to skip it. RUNS OVER makes a special run long: every slot later that night starts that much later, until 6 a.m. The station promotes what you book: with GENERATED NETWORK PROMOS on (PROGRAMMING › STATION BREAKS), a promo names the next booked show or special (TONIGHT AT 9, with NEW for a first airing), ALSO PROMOTE CHANNEL adds another channel’s, and the UP NEXT card names the next slot’s episode. In the guide a booked slot is listed by its name, with NEW on a first airing, and a special says what it preempted; ] and [ (or NEXT and BACK in the program menu) jump to the next or previous daypart.',
    'To air particular media in a particular order at a time of day on certain days, book a slot and set AIRS to CHOSEN MEDIA, IN ORDER…: the SEQUENCE list under it adds any of the channel’s files and puts them in order (▲ ▼). It plays the same list every airing, as the files are, with no fitting and no ad breaks, and the slot lasts exactly as long as the list.',
    'To make a channel an affiliate of another, use CHANNEL TOOLS › CARRY A NETWORK (AFFILIATE SETUP)…: pick the network and when to carry it (prime time, late night, overnight while off the air, or hours and days you choose), and whether its breaks air the network’s ads or this channel’s own (filled to the same length, so the network’s schedule never moves), and whose station IDs and logo show. A network’s OVERVIEW lists the channels that carry it.',
    'For a holiday, make a date-range block (it can start on Thanksgiving, Easter and other moving days), open its SETTINGS and press MAKE IT A HOLIDAY TAKEOVER: in-season ads first, a Holiday station ID look, marathon bumpers and a promo in every break, starting from its first show. On a channel with a grid it takes the whole day, and the slots it covers air their episodes next time. In the pool, WHEN IT AIRS › WHILE <BLOCK> AIRS ties an ad to that block’s dates every year.',
    'On the GRID tab an exception can be a STUNT NIGHT: several programs one after another (PARTS), each fitted to its own length, with the slots it covers airing their episodes next time. A SPECIAL can be LIVE, like a sports feed: it runs as long as its recording, as it is, and a long one pushes the rest of that night by exactly the overrun while a short one hands the time back.',
    'BUILD A GRID… (on the GRID tab) books a whole week at once from the channel’s own shows: CONVERT strips half-hour shows in the afternoon, puts hour shows in prime time and movies on weekend nights, and the station styles (1985 network affiliate, 1995 kids’ Saturday morning, 1998 cable classics, 2005 movie channel) build those stations, with the formats of the era you pick. It shows what it would book and how much of the week changes; APPLY is one undo step. LIBRARY › PRESETS has the same four stations as presets that make a new channel.',
    'SCHEDULE › LOG is the channel’s program log, the way a station printed one: what airs second by second, each program with where it came from (a slot and its format, a block, a special, the loop), its parts, and every break with each spot and why it is there (handpicked, its advertiser or category, swapped by traffic, unsold time). ‹ and › step through it; COPY AS TEXT copies it. An air check you mark also remembers where the moment came from.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.1 Volume Controls', body: [
    'The box has two separate volume levels — CONTENT (your shows) and COMMERCIAL/BUMPER — both set as a percentage you can adjust live with the +/- keys. Turn up the commercial volume if your ads always sound quiet, or down if they blast.',
    'NOTE: Any individual channel or block can set its own volume, which always overrides the two sliders above.',
    'VOLUME LEVELER (PICTURE & SOUND › SOUND) plays shows, movies and commercials at one steady loudness. Each file is measured end to end once in the background, and everything is turned down to a house level picked from your own shows (House level, blank for Auto), so turn the TV up a little once. ON evens out files; SMOOTH also evens out loud scenes inside a show. A file not measured yet starts at a typical ad’s or show’s level, never at full volume.',
    'VINTAGE CRT AUDIO FILTER & SFX softens the sound a bit and can add a faint hum and mechanical click sounds, for that old-TV-speaker feel.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.2 The Companion App (Phone Browser Page)', body: [
    'Enable COMPANION APP LAN ACCESS (REMOTE + SETTINGS + FILES) in the Companion App plugin, save, and restart. Its pairing link opens a full remote in any browser on the same WiFi; the short code is exchanged for a private session before controls or channel data are available.',
    'NOTE: This only works on your home WiFi, not over cellular data or from outside the house.',
    'TIP: If the remote page won\'t load, double check your phone is on the exact same WiFi network as the box (not a guest network) — that\'s the most common issue.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.3 Watching on Other Screens (The LAN Viewer)', body: [
    'WATCH ON OTHER DEVICES is off by default. Enable it, save, and restart, then open its pairing link on a laptop, tablet, or second TV. The viewer receives schedule data and opaque media ids, never host filesystem paths.',
    'NOTE: Each paired viewer is an independent read-only instance of the channel lineup and can tune locally without changing the main box.',
    'There\'s also an early Android TV app included in this project for a proper big-screen version of the same viewer, if you\'re comfortable building it yourself.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.4 The Party Page (Guest Bulletin & Jukebox)', body: [
    'When the PARTY channel (see SECTION 7) is enabled and RerunTV restarted, it shows a pairing QR code for the guest page. Guests need no account, but must use that host-issued link before posting or controlling party features.',
    'From that page, a guest can: post a photo or short video to the screen, send a text-to-speech announcement, play a sound effect, join a trivia round, submit a caption contest entry, vote for what plays next, check in on the guest wall, and — if the jukebox is turned on — add or vote to skip a song.',
    'TIP: The QR code shows right on screen whenever the PARTY channel is idle, so guests can just scan it — no need to read a URL out loud over the music.',
    'NOTE: Anything posted from the party page only lasts for that session — it\'s not saved permanently, and clears out the next time the box restarts.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.5 The Android Companion App and Connected Devices', body: [
    'There\'s also a separate Android app (different from the browser remote above) with quick-tap favorite channels you set up yourself, plus the same core remote controls — a faster option if you\'re often using just one hand.',
    'Its SCREEN tab shows what the TV is showing right now (a setup page, a dialog, the TV menu, the guide or a plugin page) and lists every button, switch, list and text field on it. Tap one to press it, pick a choice, move a slider, or type into a field with the phone\'s keyboard. Its D-pad, OK, BACK and MENU work the way the box\'s own remote does. Plugin, network, update, backup, PIN lock and PC power controls are listed but locked; change those on the box.',
    'MORE › SCHEDULE CALENDAR on the app shows each channel\'s month the way SCHEDULE › CALENDAR does here. Add a block for a day, change a block\'s dates, hours, days, priority and how it runs, pick its folder from your channel folders, remove it, or override one day of a daily or weekly block.',
    'CONNECTED DEVICES shows every remote, viewer, and party guest currently active on your network. NOTE: A device drops off this list about 30 seconds after it stops checking in — think of it as "who\'s active right now," not a permanent list.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.6 Backing Up Your Settings', body: [
    'CAUTION: Your settings are backed up automatically on a rotating basis, and you can also click "snapshot now" any time for a manual backup. If something ever goes wrong, click "RESTORE" next to any backup to roll back to it — and if that wasn\'t what you wanted, Ctrl+Z undoes even that (see SECTION 8).',
    'TIP: Give an important backup a LABEL (like "before reorganizing cartoons") and PIN it so automatic rotation never removes it. PREVIEW shows channel, title-count, schedule, and box-setting differences before you restore.',
    'A few big changes save a named restore point first, without you asking: importing a config, settings or channel, applying a channel preset, and relinking a folder.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.7 Opt-In Library Synchronization', body: [
    'LIBRARY SYNC is off by default. When enabled, it checks only the folders already linked to your channels, either after startup or at your chosen interval, and adds new titles automatically.',
    'Likely renames preserve your title, tags, and other metadata only when the match is unambiguous. Missing titles are reported but kept by default; automatic removal is a separate warned option you must explicitly enable.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.8 Staying On Schedule and Staying Awake', body: [
    'Two settings in SYSTEM › POWER keep a long unattended session honest.',
    'KEEP THE DISPLAY AWAKE holds off your monitor\'s screensaver and sleep timer while the set is powered on. Playing video normally keeps a screen up by itself, but a plugin channel, a NO SIGNAL card, or an open guide is a still picture as far as your computer is concerned. Powering the set off, including into AUTO STANDBY, releases it again immediately.',
    'KEEP PLAYBACK IN SYNC re-checks every 20 seconds that the picture is still at the point the schedule says it should be, and eases it back if it has fallen behind. This matters most after the computer sleeps and wakes, when the wall clock has moved on but the video has not. It also covers a file that stalls long enough to lose its place.',
    'NOTE: Turn the sync option off if your media lives somewhere slow enough that you would rather sit through an occasional stall than be moved past it. Everything else about the schedule is unaffected either way.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.9 Updates and Beta Releases', body: [
    'RerunTV is in beta, and releases are numbered like 0.2.0-beta.7: the first part is the version, and the number after beta only goes up, so a higher one is always newer.',
    'In SYSTEM, the UPDATE POLICY setting decides when updates happen: BEFORE APP OPENS — INSTALL AUTOMATICALLY, AFTER APP OPENS — INSTALL WHEN I QUIT, AFTER APP OPENS — ASK WHEN READY, ONLY WHEN I ASK, or NEVER. CHECK NOW looks for a newer build right away, and HELP › WHAT\'S NEW lists what changed.',
    'Your channels and settings live in the userData folder next to the app, and a backup is taken before an update installs, so an update keeps your lineup.',
    'NOTE: Beta installers are not code-signed, so Windows SmartScreen may warn the first time you run one. Choose "More info" and then "Run anyway" if you downloaded it from the project\'s own GitHub releases page.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.10 Shutting Down the PC From the Box', body: [
    'If RerunTV is the only thing your computer does, you can turn the whole PC off from the couch. It is off by default.',
    'Switch on ALLOW SHUTTING DOWN THE PC FROM RERUNTV (SYSTEM › POWER). The TV menu then has SHUT DOWN PC, and so does the companion remote. Both ask first, then count down 20 seconds on the screen and on the phone, with CANCEL on either.',
    'A second switch, SHUT DOWN THE PC WHEN THE BOX IS TURNED OFF, makes the box\'s own power-off (P, the remote\'s power button, or the TV menu) shut the computer down too.',
    'NOTE: AUTO STANDBY and the screen turning itself off never shut the PC down, only a power-off you choose.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.11 Profiles, Recordings and Watching Together', body: [
    'The HOUSEHOLD section is for sharing the box. WHO\'S WATCHING holds a profile per person: favorites, hidden channels, reminders, recordings, resume points and viewing history belong to the selected profile, while the channels and programming stay shared.',
    'ON DEMAND & DVR › DVR lists what this profile has asked to record. In the guide, pick a program and choose RECORD ONCE or RECORD SERIES. Click QUOTA to cap the space recordings use, KEEP to hold only the newest few episodes of each series, and SIMULATED TUNERS to limit how many recordings can happen at once, the way a real DVR could.',
    'WATCH TOGETHER starts a shared session that another screen on your network can JOIN, so both stay on the same channel.',
    'PARENTAL LOCK asks for a four-digit PIN before tuning to a channel or rating you restrict. CAUTION: The PIN starts as 1234, so change it before you rely on it.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.12 The Media Library: Catalogue, Review and Smart Channels', body: [
    'LIBRARY keeps a catalogue of every file in the folders your channels use, so you can tag and find things without digging through folders.',
    'CATALOGUE lists your linked folders. SCAN looks for new and changed files, and UPDATE LOCATION… fixes the paths if you moved a whole folder yourself. Nothing on your disk is ever moved, renamed or deleted from here.',
    'REVIEW shows tag suggestions grouped by series or folder, so one decision covers a whole show. It can also READ NFO & TAGS so its suggestions use a show\'s real name. Accepting a suggestion only changes the catalogue; what airs doesn\'t change until you rebuild a smart channel.',
    'SMART CHANNELS build a channel from a saved search over the catalogue, like "sitcoms from the 90s." Make one with NEW SAVED QUERY, then BUILD CHANNEL…, and REBUILD… later to pick up new matches. You always see a preview of what will change on air first. With REBUILD SMART CHANNELS AFTER A SCAN on, a rebuild happens by itself only when what\'s on right now can stay on; anything else waits there for you.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.13 Channel Presets', body: [
    'A CHANNEL PRESET (LIBRARY › PRESETS) is a whole channel described by what it should be, not by file paths: which kinds of programs, when they air, what plays in the breaks, and what shows on screen. RerunTV fills it from your own library.',
    'Each preset shows how much of your library fits it. Building a channel from one previews the result first, and the whole thing is a single undo step. Built-in presets include MUSIC VIDEOS (shuffled around the clock, with the artist and song shown as each video starts) and CHRISTMAS TV.',
    'The preset creator lets you make your own: slots of programs by kind, genre, era, series or tag; weekly or date-range blocks or a 24/7 loop; ads that play only on that channel; shuffle; and the artist / song card. Start from scratch, from an existing channel, from an imported file, or by customizing a built-in one.',
    'TIP: + ADD CHANNEL on the CHANNELS list offers the same presets, so a new channel can start from one.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.14 The Video Splicer', body: [
    'Got an old tape or a rip with shows, commercials and bumpers all run together? The Video Splicer (LIBRARY › IMPORT › RECORDINGS) cuts it into separate clips, sorted by length into episodes, commercials and bumpers. The recording itself is never changed.',
    'STEP 1: Pick the recording under SPLIT A RECORDING. PREVIEW CUTS finds the cuts (black frames, silence, hard picture changes) and opens them in an editor; REVIEW CUTS adds a before-and-after picture of every cut; SPLIT cuts straight away with no editing.',
    'STEP 2: In the editor, add, nudge or drop cuts, merge clips, name them, and say where each one goes. It can also find commercials that aired twice. Then choose SPLIT THESE CLIPS.',
    'STEP 3: Send the clips straight into RerunTV: episodes onto a channel, commercials and bumpers into the ad pool. COMBINE CLIPS does the opposite and joins clips into one file.',
    'NOTE: The Splicer needs FFmpeg (see the FFmpeg Transcode plugin). Its runs wait in a queue and carry on while you do other things; they are listed in JOBS with the rest of the analysis, splits and exports.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.15 Setup on the Desk Monitor', body: [
    'If the TV is a second screen on your computer, setup can open on the computer’s own screen while the TV keeps playing. Switch on SETUP ON THE DESK MONITOR (PICTURE & SOUND › SCREEN). It needs two screens; with one, setup opens as usual.',
    'S, the setup button or a menu then opens setup in its own window on a screen that is not the TV’s. Changes show up on the TV as you make them. PREVIEW and WATCH FROM HERE play on the TV with a FROM THE DESK banner; press S on the TV to go back to live. CLOSE (or WATCH TV) puts the window away.',
    'Its other settings: DESK MONITOR picks the screen; OPEN SETUP THERE FROM chooses keyboard and mouse only (a remote or controller still opens setup on the TV), everything, or only the SETUP ON THE DESK button in the TV menu; OPEN IT WHEN RERUNTV STARTS keeps it beside the TV from the start; WHEN THE DESK WINDOW CLOSES keeps the TV on what it is showing or takes it back to live.',
    'NOTE: These settings can only be changed on the computer itself, not from the companion app or another device.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.16 On Demand and the DVR Screens', body: [
    'ON DEMAND (Main Menu, Quick Menu, TV menu, or CH 1000) rents titles from your media library the way a cable box did. Browse NEW RELEASES, MOVIES and TV SHOWS by category, PREMIUM CHANNELS (each of your channels\' titles, included with the channel), KIDS, CATEGORIES and A-Z. OK on a title shows its details; ORDER starts it at once.',
    'MY RENTALS keeps each rental until it runs out (24 hours unless you change it), so you can stop and come back with RESUME or RESTART. A show\'s episodes can also be ordered together as a package, and WATCH A PREVIEW plays part of a title before you order it. NOTE: Prices are pretend. Nothing is ever charged.',
    'While a rental plays, OK or Space pauses, ◀ ▶ skip back 10 seconds or ahead 30, and Back stops. Rentals belong to the selected profile, and its rating limits apply.',
    'DVR (same menus) lists MY RECORDINGS, with how full the DVR is (◀ ▶ sort by date or title), FUTURE RECORDINGS (OK cancels one) and SET A RECORDING, where ◀ ▶ pick a channel and a program. Recording needs the Tape Deck plug-in.',
    'Its settings are under ON DEMAND & DVR › ON DEMAND: switch it off, the rental period, prices, how new a New Release is, and the preview length.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.17 Importing Media and Show Memory', body: [
    'LIBRARY › IMPORT adds a folder or a drive in one guided page: it scans it, sorts what it found into series, movies, music videos, shorts, commercials, bumpers, station IDs and promos, lists what needs tidying (duplicates, episodes in parts, two episodes in one file, missing episodes, extras, odd files), fills details from the files’ own .nfo files and tags, files the ads, bumpers, station IDs and promos into the ad pool, and suggests channels: one per series with enough episodes, plus movies, music videos and shorts, and (unticked) a kids’, genre or decade channel when several shows share one. Nothing on disk is moved or renamed unless you ask, and nothing airs until APPLY IMPORT, which is one undo step. Importing the same folder again offers only what’s new.',
    'Half-hour files that hold two stories can air each story on its own (LOOK FOR TWO STORIES): each becomes a part of its file, nothing re-encoded, and the two from one file stay together.',
    'SHOW MEMORY learns each series an import accepts: its theme, its credits music and the sound of every episode. The next time, a file is recognised by its sound, whatever it is called: a copy of a known episode as exactly that episode, a new episode by the show’s theme. EXPORT a show to share what it learned (never your files), FORGET it, or IMPORT A SHOW from another box.',
    'Show memory also keeps the picture of each show’s title sequence, so a file whose sound it can’t place is recognised by its first minutes. TEACH a show from one of its files: its title sequence and credits open on the marks editor’s lane to move or add, and a second story is a split. NOT THIS SHOW refuses a file, and the refusal is kept. DETAILS lists everything it remembers, with FORGET by part.',
    'RECORDINGS: a tape or rip with shows, commercials and bumpers back to back is spotted at import (named like one, or say IS IT A RECORDING?) and split into its pieces, which become parts of the one file. Ad memory recognises its commercials on any later tape and offers a sharper copy; station memory remembers its bumpers under the station you type. The tape can air as recorded, with fresh ads in its own breaks or as the program only, MAKE A FORMAT measures its breaks into a format, and EDIT PIECES opens it in the marks editor. The RECORDINGS tab beside FOLDERS is the Video Splicer (6.14).',
    'JOBS, under the import and on the Splicer page, lists everything reading or writing media: reading recordings and shows, FIND FADES, background analysis, and the Splicer’s finds, splits and exports, with CANCEL while running and OPEN FOLDER after.',
    'Imported folders are watched: every hour new files there are catalogued and recognised. With ADD NEW EPISODES OF KNOWN SHOWS TO THEIR CHANNEL WITHOUT ASKING on, a new episode joins the end of its show’s channel, and what is on now stays on. A newly added episode reads NEW EPISODE on its first airing.',
    'An episode in parts plays as one program, its parts back to back even on a shuffled channel. A file holding two episodes (S01E05-E06) can air as two: FIND WHERE THEY SPLIT looks for a chapter or a fade near its middle. With LOOK UP MISSING DETAILS ONLINE switched on, a metadata plugin (TVmaze Episodes, TMDB Metadata) fills episode titles, descriptions and genres a file doesn’t have; nothing you set is replaced.',
    'READ TITLE CARDS (Read title cards to name stories: Windows OCR or a plugin) reads each story’s title card and names it from the show’s episode list; stories can then be paired in order. Show memory also remembers each story’s card by its picture, so a copy with different sound is still known. With Offer to rename files on, Organise files lists each rename into Show/Season folders first and moves only what you tick; UNDO RENAMES on the IMPORT page puts every file back, and the channels follow.',
  ] },
  { group: 'SECTION 6 — HOUSEHOLD, LIBRARY & SYSTEM', title: '6.18 AI Assistants (Claude Code and MCP)', body: [
    'An AI assistant on this computer, such as Claude Code, can look at your box through RerunTV’s MCP server: the lineup, what is on now and why, when a show airs next, any channel’s schedule, the guide, the grid, the library and its saved queries, formats, dayparts, settings and the ad pool with its traffic details. It can also try a grid booking and show what would change, without changing anything. Switch on LET AI ASSISTANTS READ THIS BOX (SYSTEM › NETWORK › AI ASSISTANTS) and restart RerunTV. It only answers programs on this computer, never other devices.',
    'Run the command shown under CONNECT CLAUDE CODE once in a terminal (claude mcp add reruntv -- "…\\RerunTV.exe" --mcp). Then ask the assistant to pair with the READ code shown there. It keeps its pairing until you press FORGET PAIRED. It can also read a channel’s program log and explain why something is on.',
    'LET THEM CHANGE IT TOO adds a WRITE code. An assistant paired with it can tune the TV, book, edit, move and remove grid slots and specials, change when a block airs, set an ad’s traffic details, tag and name library items, change the settings a phone remote may change, and give a channel or block its own value for a setting that can differ per channel. Plug-ins, network, updates, the PIN lock and PC power can only be changed here, and an assistant can never switch its own access on. Its changes are not in this screen’s UNDO; ask it to change them back, or edit them here.',
  ] },
  { group: 'SECTION 7 — SPECIAL & VIRTUAL CHANNELS', title: '7.1 The Built-In Channels', body: [
    'Alongside your own channels, the box comes with a few special built-in ones — a program guide, a community bulletin board, a weather channel, a party channel, and more. Each one is its own plugin, and you can turn any of them on or off from the PLUG-INS tab, even the ones that come on by default.',
    'CH1 PREVIEW GUIDE is a scrolling program guide, like an old cable listings channel. CH2 PUBLIC ACCESS shows rotating community bulletin slides.',
    'CH0 AUX/VIDEO IN acts like a "line in" — it can even capture a window or app running on this same computer (like a karaoke app). CH3 WEATHER shows current conditions for your area.',
    'CH94 PARTY (see SECTION 6.4) is the interactive guest channel with photos, trivia, voting, and more.',
    'A few higher channel numbers (51, 88, and 94–99) are used for fun extras — a fake late-night channel, a game channel, shopping-channel parodies, a music visualizer, a pay-per-view screen, and a teletext channel. Each is its own plugin too, and any of them will automatically step aside if you already have a real channel using that number.',
    'CH910 DIGITAL MUSIC CHANNEL plays genre "stations" from your own music folders, styled like a digital-cable music service, with on-demand pause and seek and a search by song, artist, album or year. Set up its stations in the PLUG-INS tab. It asks for permission to read your music folders the first time.',
  ] },
  { group: 'SECTION 7 — SPECIAL & VIRTUAL CHANNELS', title: '7.2 CH 100 — The Channel Mosaic', body: [
    'CH 100 is a preview mosaic: a grid showing what is airing on every one of your other channels right now, paging through the lineup a screenful at a time.',
    'Each tile is a still frame taken from that channel\'s current position, not a live picture. That is deliberate — a wall of moving video would cost far more than the whole rest of the box put together, and a real cable mosaic was a page of near-stills too.',
    'Tiles per page, how long a page stays up, and how often the frames refresh are all on the PLUG-INS tab under Channel Mosaic. If a big lineup makes the page stutter, lower the tile count first; it matters more than the refresh rate.',
  ] },
  { group: 'SECTION 8 — OPERATING THIS SETUP SCREEN', title: '8.1 Undo, Redo, the Command Palette, and Keyboard Shortcuts', body: [
    'Made a mistake? Press Ctrl+Z to undo your last change, and Ctrl+Shift+Z (or Ctrl+Y) to redo it. There are also UNDO/REDO buttons at the bottom of the screen — they gray out automatically when there\'s nothing to undo or redo.',
    'NOTE: Regular watching — changing the channel, adjusting volume, switching picture mode — doesn\'t count as a "setting" and won\'t show up in this undo history.',
    'Press Ctrl+K, or the SEARCH button, to search everything on this screen — settings, channels, upcoming programs, and actions like adding a channel or exporting your settings.',
    'TIP: You can also get around this whole screen with just the keyboard. Arrow keys (or J and K) move between sections and list rows, Enter selects a row and Enter again moves into its editor, Esc goes back to the list, Delete removes, and Ctrl+Enter starts watching.',
    'Press G and then a letter to jump to a section: C Channels, P Breaks (programming), L Library, S Picture & Sound, G On Screen, T Guide & Time Machine, H Household, Y System, U Plug-ins, ? Help.',
  ] },
  { group: 'SECTION 8 — OPERATING THIS SETUP SCREEN', title: '8.2 Searching the Guide and Reminders', body: [
    'Type at least two letters in the full guide search to find matching program titles, descriptions, or tags across the next seven days. Choose a result to jump the guide to it.',
    'The button next to the guide\'s search switches which channels the guide lists: ALL CHANNELS, your FAVORITES, or channels you have not watched in the last 14 days.',
    'SET REMINDER creates a local reminder. When the viewing clock reaches the program, a toast offers TUNE NOW or DISMISS; reminders follow the time-machine clock just like the schedule itself.',
    'Everything you have pending is listed under GUIDE & TIME MACHINE › REMINDERS. Remove one you set by mistake, or clear the lot. Each reminder tidies itself up a few minutes after its program ends.',
    'Two options live with that list. TUNE AUTOMATICALLY changes the channel for you the moment a reminder comes due. The desktop-notification option covers the case this box is built for — still broadcasting behind whatever you are actually working in, where an on-screen toast is invisible. It only fires when the RerunTV window is not the one you are looking at.',
  ] },
  { group: 'SECTION 8 — OPERATING THIS SETUP SCREEN', title: '8.3 Air Checks — Marking a Moment', body: [
    'Press X while watching, or pick MARK AIR CHECK from the TV menu, and the box remembers exactly where you were: which channel, and what moment of its schedule was on screen.',
    'To go back, open the TV menu and choose one of the AIR CHECK entries listed there. The viewing clock shifts to that instant and the channel tunes, so the programme picks up exactly where it was.',
    'Nothing is recorded and nothing is copied. Because a channel plays the same thing at the same time no matter when you ask, a channel number and a timestamp already describe the moment completely. A mark costs a few dozen bytes.',
    'CAUTION: re-scanning a channel\'s folder or changing its playback order re-anchors that channel. Marks made before that will land on whatever airs at that time afterwards, which may be something else. The full list, with a REMOVE button on each, is under SYSTEM › AIR CHECK.',
  ] },
  { group: 'SECTION 8 — OPERATING THIS SETUP SCREEN', title: '8.4 Channel Scan and the Viewing Log', body: [
    'Press N to start SCAN. The box holds on each channel for about eight seconds and then moves on, showing the channel banner as it goes, exactly like the SCAN button on an old cable box. Pressing any key stops it on whatever is on screen.',
    'SYSTEM › DIAGNOSTICS keeps a VIEWING HISTORY: one row for each programme that actually reached the screen, with an estimated watch time and your most-watched channel and programme.',
    'That log lives in the box\'s database (rerun.db in the userData folder), separate from your channel configuration, and keeps up to 50,000 programmes. It is never included in a config backup or export, which also means CLEAR HISTORY cannot be undone by restoring a backup. Turn the whole thing off with the checkbox on that panel if you would rather nothing were logged.',
  ] },
  { group: 'SECTION 9 — THE PLUG-INS TAB', title: '9.1 Installing, Turning On/Off, and Removing Plugins', body: [
    'A lot of what this box can do — every special channel from SECTION 7, the remote control, weather and show-info lookups, even audio streaming features that need extra processing behind the scenes — comes from individual PLUGINS, listed on the PLUG-INS tab. Some come built in and turned on by default; you can add more yourself.',
    'STEP 1: To add one, either click "INSTALL FROM ZIP…" and pick the file, or drop its folder into the plugins folder (click "OPEN PLUGINS FOLDER" to find it) and click "RESCAN".',
    'Use the checkbox next to each plugin to turn it on or off, then click "SAVE CHANGES". Like most changes on this tab, turning a plugin on/off or adding a new one only takes effect after you restart the app.',
    'NOTE: To remove a plugin you installed yourself, delete its folder from the plugins folder ("OPEN PLUGINS FOLDER") and click RESCAN. Plugins that came built in are different — if a future app update removes one, it cleans up after itself automatically the next time you restart. You don\'t need to do anything.',
  ] },
  { group: 'SECTION 9 — THE PLUG-INS TAB', title: '9.2 What a Plugin Is Allowed to Do', body: [
    'Some plugins need extra permissions — to talk to the internet, open another program, or run their own little web page. Each plugin lists exactly which of these it needs and why, right in the PLUG-INS tab. The first time you use a plugin like this (or after an update adds a new permission), you\'ll see a prompt to approve it before it can run.',
    'CAUTION: Only install plugins from sources you trust. Approving a permission limits what a plugin is allowed to do — it doesn\'t guarantee the plugin only does good things with the access you give it.',
    'If a plugin asks for approval again after an update, its permissions changed or it was renamed. Review the list and approve it again to keep using it.',
    'Many plugins also run in their own separate, walled-off space instead of sharing the app\'s own — similar to how each tab in a web browser runs separately. That way, if one plugin crashes or misbehaves, it can\'t take the rest of the box down with it, and it\'s genuinely limited by your computer to only what it asked permission for.',
  ] },
  { group: 'SECTION 9 — THE PLUG-INS TAB', title: '9.3 Developer Diagnostics and Support Bundles', body: [
    'PLUGIN DEVELOPER DIAGNOSTICS shows main and renderer load state, registered extension points, declared capability activity, published services, recent bounded logs, and whether a restart is still needed.',
    'EXPORT REDACTED SUPPORT BUNDLE writes that snapshot as JSON. Credential-shaped fields, authorization strings, URL credentials, and user-specific filesystem roots are removed first; your channel configuration and media inventory are not included.',
  ] },
];

/**
 * Whether a guide entry's group, title or body contains the search text.
 * @param {object} entry A `HELP_GUIDE` entry (`group`, `title`, `body`).
 * @param {string} q Lower-case search text; empty matches everything.
 * @returns {boolean} True when the entry matches.
 */
function guideMatchesQuery(entry, q) {
  if (!q) return true;
  const haystack = `${entry.group} ${entry.title} ${entry.body.join(' ')}`.toLowerCase();
  return haystack.includes(q);
}

/**
 * Draws the feature guide, filtered by the guide search box, with a group heading above each run of same-group entries.
 */
function renderHelpGuide() {
  if (!helpGuideListEl) return;
  const q = (helpGuideSearchEl && helpGuideSearchEl.value.trim().toLowerCase()) || '';
  helpGuideListEl.innerHTML = '';
  const matches = HELP_GUIDE.filter((entry) => guideMatchesQuery(entry, q));
  if (!matches.length) {
    const empty = document.createElement('div');
    empty.className = 'titles-empty';
    empty.textContent = 'NO GUIDE TOPICS MATCH THAT SEARCH.';
    helpGuideListEl.appendChild(empty);
    return;
  }
  let lastGroup = null;
  matches.forEach((entry, i) => {
    if (entry.group !== lastGroup) {
      lastGroup = entry.group;
      const groupHeader = document.createElement('div');
      groupHeader.className = 'help-guide-group-header';
      groupHeader.textContent = entry.group;
      helpGuideListEl.appendChild(groupHeader);
    }

    const card = document.createElement('div');
    // Expanded by default while a search is narrowing things down (so a
    // match's own text is immediately visible, not hidden behind another
    // click), and for the very first topic otherwise — everything else
    // starts collapsed so the guide reads as a scannable table of contents
    // rather than one long wall of text.
    const open = !!q || i === 0;
    card.className = 'help-guide-card' + (open ? ' open' : '');

    // A plain div with role="button" here, not a real <button> — a real
    // <button> given `display: flex` collapsed to ~8px regardless of its
    // content (its flex-computed height never made it into the parent
    // div's auto-height calculation, a Blink quirk specific to form
    // controls with an overridden display), so its content painted outside
    // the card's own overflow:hidden clip and never showed on screen.
    // Every other custom clickable header in this codebase (e.g.
    // .interstitial-card-summary) already uses a div for exactly this
    // reason — tabIndex + a keydown handler restore the button-like
    // keyboard activation a real <button> would give for free.
    const header = document.createElement('div');
    header.className = 'help-guide-card-header';
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', String(open));
    header.tabIndex = 0;
    const chevron = document.createElement('span');
    chevron.className = 'help-guide-chevron';
    chevron.textContent = open ? '▾' : '▸';
    const title = document.createElement('span');
    title.textContent = entry.title;
    header.appendChild(chevron);
    header.appendChild(title);
    const toggle = () => {
      const nowOpen = card.classList.toggle('open');
      chevron.textContent = nowOpen ? '▾' : '▸';
      header.setAttribute('aria-expanded', String(nowOpen));
    };
    header.addEventListener('click', toggle);
    header.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });
    card.appendChild(header);

    const body = document.createElement('div');
    body.className = 'help-guide-card-body';
    entry.body.forEach((para) => {
      const p = document.createElement('p');
      // A paragraph opening with one of the manual's own callout words —
      // STEP 1:, NOTE:, TIP:, CAUTION: — gets that lead-in word bolded and
      // set off, the way a real manual's marginal callouts read, instead of
      // just running straight into the sentence like the rest of the prose.
      const calloutMatch = para.match(/^((?:STEP \d+|NOTE|TIP|CAUTION):)\s*/);
      if (calloutMatch) {
        const strong = document.createElement('strong');
        strong.className = 'manual-callout';
        strong.textContent = calloutMatch[1];
        p.appendChild(strong);
        p.appendChild(document.createTextNode(' ' + para.slice(calloutMatch[0].length)));
      } else {
        p.textContent = para;
      }
      body.appendChild(p);
    });
    card.appendChild(body);

    helpGuideListEl.appendChild(card);
  });
}

if (helpGuideSearchEl) helpGuideSearchEl.addEventListener('input', renderHelpGuide);

/**
 * Renders the same manual-voice callout ("STEP 1:", "NOTE:", "TIP:",
 * "CAUTION:") that renderHelpGuide bolds on screen, so the printed page
 * keeps that visual distinction too instead of reading as flat prose.
 * @param {string} para One guide paragraph.
 * @returns {string} An escaped HTML `<p>` element.
 */
function paraToHtml(para) {
  const calloutMatch = para.match(/^((?:STEP \d+|NOTE|TIP|CAUTION):)\s*/);
  if (!calloutMatch) return `<p>${escapeHtml(para)}</p>`;
  const label = escapeHtml(calloutMatch[1]);
  const rest = escapeHtml(para.slice(calloutMatch[0].length));
  let kind = 'step';
  if (/CAUTION/.test(label)) kind = 'caution';
  else if (/TIP/.test(label)) kind = 'tip';
  else if (/NOTE/.test(label)) kind = 'note';
  return `<p class="callout callout-${kind}"><strong>${label}</strong> ${rest}</p>`;
}

/**
 * Builds a complete, self-contained (inline CSS, no external assets) HTML
 * document styled like the perfect-bound owner's manual that used to ship
 * taped inside a real cable box — reuses HELP_GUIDE verbatim rather than
 * keeping a second hand-written copy of the same instructions, so the
 * on-screen guide and the printable one can never drift out of sync with
 * each other. Handed to window.api.openPrintableManual (main.js writes it
 * to a temp file and opens it with the OS's default browser, since a
 * sandboxed renderer can't write files or reliably open a real
 * window.open() window itself) rather than rendered inside this app's own
 * window, so Ctrl+P / the browser's own print dialog works normally.
 * @returns {string} The full HTML document.
 */
function buildPrintableManualHtml() {
  const today = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  let sectionsHtml = '';
  let lastGroup = null;
  let tocHtml = '';
  HELP_GUIDE.forEach((entry) => {
    if (entry.group !== lastGroup) {
      lastGroup = entry.group;
      sectionsHtml += `<h2>${escapeHtml(entry.group)}</h2>`;
      tocHtml += `<li>${escapeHtml(entry.group)}</li>`;
    }
    sectionsHtml += `<div class="topic"><h3>${escapeHtml(entry.title)}</h3>${entry.body.map(paraToHtml).join('')}</div>`;
  });

  // Palette pulled from this app's own indigo/gold theme (tokens.css's
  // default digital-2000s vars) rather than literal antique sepia paper —
  // the manual VOICE stays retro (SECTION numbering, STEP/NOTE/TIP/CAUTION
  // callouts, "congratulations on your new..." framing), but the visual
  // design is a clean, modern print layout: a sans display face for
  // headings, generous whitespace, a two-column grid TOC, and rounded
  // color-coded callout cards instead of parchment-and-serif pastiche.
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>RerunTV — Owner's Manual</title>
<style>
  @page { margin: 0.75in; }
  * { box-sizing: border-box; }
  body {
    font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
    color: #1b1f3b;
    background: #f3f4fb;
    max-width: 7.6in;
    margin: 0 auto;
    padding: 48px 28px 90px;
    line-height: 1.55;
    font-size: 13px;
  }
  .cover {
    text-align: center;
    padding: 56px 32px;
    margin-bottom: 40px;
    border-radius: 20px;
    background: linear-gradient(160deg, #292f6b 0%, #4147a3 55%, #6a6fd6 100%);
    color: #fff;
  }
  .cover .badge {
    display: inline-block;
    font-size: 28px;
    width: 60px; height: 60px; line-height: 60px;
    border-radius: 50%;
    background: rgba(255,255,255,0.15);
    margin-bottom: 16px;
  }
  .cover .eyebrow { letter-spacing: 4px; font-size: 11px; opacity: 0.75; text-transform: uppercase; font-weight: 600; }
  .cover h1 { font-size: 38px; letter-spacing: 1px; margin: 10px 0 6px; font-weight: 800; }
  .cover .subtitle { font-size: 14px; opacity: 0.85; margin-bottom: 18px; }
  .cover .model-line {
    display: inline-block;
    font-size: 11px; letter-spacing: 0.5px; font-weight: 600;
    background: rgba(255,255,255,0.14);
    padding: 6px 14px;
    border-radius: 999px;
  }
  .toc {
    background: #fff;
    border: 1px solid #dcdff2;
    border-radius: 14px;
    padding: 22px 26px;
    margin-bottom: 40px;
    box-shadow: 0 1px 3px rgba(30,35,90,0.06);
  }
  .toc h2 { margin: 0 0 12px; font-size: 12px; letter-spacing: 2px; color: #4147a3; text-transform: uppercase; border: none; padding: 0; }
  .toc ul { columns: 2; gap: 28px; padding-left: 18px; font-size: 12.5px; color: #3a3f5c; }
  .toc li { margin-bottom: 4px; break-inside: avoid; }
  h2 {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 2px;
    text-transform: uppercase;
    color: #4147a3;
    border-bottom: 2px solid #dcdff2;
    padding-bottom: 8px;
    margin-top: 40px;
    page-break-after: avoid;
  }
  .topic {
    page-break-inside: avoid;
    margin: 16px 0;
    padding: 16px 18px;
    background: #fff;
    border: 1px solid #e4e6f4;
    border-radius: 12px;
  }
  .topic h3 { font-size: 14px; margin: 0 0 8px; color: #1b1f3b; font-weight: 700; }
  .topic p { margin: 8px 0; font-size: 12.5px; color: #3a3f5c; }
  .callout {
    border-radius: 8px;
    border-left: 4px solid #6a6fd6;
    padding: 8px 14px;
    background: #f3f4fb;
    margin: 10px 0 !important;
  }
  .callout strong { color: #4147a3; }
  .callout-caution { border-left-color: #d64550; background: #fdf2f3; }
  .callout-caution strong { color: #b3313b; }
  .callout-tip { border-left-color: #2fa36a; background: #f1f9f4; }
  .callout-tip strong { color: #23825a; }
  footer {
    margin-top: 56px;
    padding-top: 18px;
    border-top: 1px solid #dcdff2;
    font-size: 10.5px;
    color: #6b70a0;
    text-align: center;
  }
  @media print {
    body { background: #fff; }
    .cover { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .toc { break-after: page; }
    .topic { box-shadow: none; }
  }
</style>
</head>
<body>
  <div class="cover">
    <div class="badge">&#128250;</div>
    <div class="eyebrow">Owner's Manual</div>
    <h1>RerunTV</h1>
    <div class="subtitle">Channel Setup &amp; Programming System</div>
    <div class="model-line">MODEL: SYSTEM CONFIG REV 1.0 &nbsp;·&nbsp; PRINTED ${escapeHtml(today)}</div>
  </div>
  <div class="toc">
    <h2>Table of Contents</h2>
    <ul>${tocHtml}</ul>
  </div>
  ${sectionsHtml}
  <footer>Please retain this manual for future reference. Ctrl+P (or your browser's Print command) to print or save as PDF.</footer>
</body></html>`;
}

if (helpPrintManualBtn) {
  helpPrintManualBtn.addEventListener('click', async () => {
    try {
      await window.api.openPrintableManual(buildPrintableManualHtml());
    } catch (e) {
      alertDialog(`Couldn't open the printable manual: ${e.message}`, { variant: 'error' });
    }
  });
}

const CHANGELOG = [
  { date: '2026-12-11', items: [
    'Start full screen (SYSTEM, and the TV menu): ALWAYS opens the TV full screen every time RerunTV starts. To start in TV mode too, set Usage mode to TV under SYSTEM › THIS DEVICE.',
    'Fill thin bars (PICTURE & SOUND, and the TV menu): a show almost the screen’s shape, like a widescreen film above the hint bar, now fills the screen instead of leaving a thin black band at the top and bottom, when that crops no more than 3% of the picture. Set it from 0 (keep every bar) to 10%.',
    'Interface size now follows your screen’s real resolution, whatever Windows display scaling is set to: a 4K TV looks the same at 300% scaling as at 100%, where before it came out too big. AUTO still picks the size; LOOK › SIZES › Interface size sets it by hand and now goes up to 300%.',
    'Picture in the guide (PICTURE & SOUND, and GUIDE PICTURE in the TV menu): the show in the guide’s and menus’ corner picture keeps its shape with thin black bars instead of being stretched to fill the box. Choose FILL to crop it to the box or STRETCH for the old look.',
    'Fixed: on Classic ’05, HD ’15 and Cloud Guide ’16 the Quick Menu, Main Menu and other pages stopped short of the bottom of the screen, leaving an empty strip where the hint bar was. They now reach the bottom edge.',
    'Classic ’05’s strip under the full guide is smaller, so the guide shows one more channel.',
    'Fixed: a channel’s logo on the bar after tuning could hang over the edge of the bar. It now sits inside it on Classic ’05, HD ’15 and Cloud Guide ’16, right beside the channel number.',
    'The hint bar can span the whole screen: with LOOK › CLOCK & HINT BAR › Hint bar spans the whole screen on, it runs edge to edge along the bottom, past the black bars of a 4:3 picture, and the picture moves up to sit above it. It is in the TV menu as HINT BAR FULL WIDTH.',
    'The volume leveler is rebuilt so shows, movies and commercials really do play at one loudness. Before, it aimed louder than most shows and couldn’t raise them, so ads stayed well above the programs. Now it turns everything down to a house level picked from your own shows (PICTURE & SOUND › SOUND › House level, blank for Auto): turn the TV up a little once and it stays even. Each file is measured end to end, an ad not measured yet starts at an ad’s level instead of full volume, and the box’s own sounds follow. The new SMOOTH mode also evens out loud scenes inside a show. New boxes start with the leveler on; an old leveler loudness goes back to Auto.',
    'A game controller button can now open the Mini guide or the Full page guide, whatever GUIDE opens as says, so a pad can have a button for each. Pick them under SYSTEM › REMOTE & KEYS › GAME CONTROLLER. With the guide up, the other button switches to that view and the same button closes it. The Guide choice still follows GUIDE opens as.',
  ] },
  { date: '2026-12-10', items: [
    'The time machine on Classic ’05 and HD ’15 now shows the guide’s DVR status bar: the show’s title and channel, a green bar for what has aired so far with a marker where you are, and the time with ▶ LIVE or a pause mark, red while the DVR is recording that show. Cloud Guide ’16 keeps the VCR display. Switch it off under GUIDE & TIME MACHINE › TIME MACHINE.',
    'Tune after the wait (SYSTEM › KEYS): switch it off and a typed channel number tunes on its third digit or when you press Enter, like a cable box with Auto-Tune off.',
    'Cloud Guide ’16 answers the remote like a guide streamed from the cable company: in the guide and menus each button takes a moment (200 ms to start). Set it from 0 to 500 ms under SYSTEM › KEYS; changing channels and volume stay instant.',
    'The channel card after tuning can now stay up to 15 seconds, and starts at 3 seconds on a new setup, the range the cable boxes had. It is also in the TV menu as FLIP BAR TIME.',
    'Classic ’05 now uses the navy blue of the 2008 boxes instead of a brighter royal blue: the page, the header’s steel-blue band, the buttons, the yellow focus and the dialogs all match the boxes’ own screens. The channel card after tuning is the 2008 flip bar again: full width along the bottom, the show’s title in yellow on a blue band with the channel and time, and the show’s times and description underneath.',
    'The three skins were measured against the boxes’ own screens and moved closer: buttons sit almost touching as on the boxes, HD ’15 has the rule under its logo row, larger header lines and a black time row with a short mark before each half hour, Classic ’05 has white half-hour times with ◀ ▶ arrows, a bold clock and description and flat text on the yellow focus, and the HD guide no longer puts a “<” beside the channel column.',
    'Cloud Guide ’16’s full guide shows the time in the corner of the time row, its channels as number over call letters, and its tabs (Guide, Recordings, On Demand, Search, Settings) along the top next to the logo. Press ▲ from the first row to reach them, ◀ ▶ to pick one and OK to open it.',
    'Classic ’05’s full guide has a strip under the listings, as the 2008 boxes did, pointing to one of the box’s features: Parental Lock, the Time Machine, Search or On Demand, a new one every five minutes. Press ▼ from the last row and OK, or click it, to open the feature.',
  ] },
  { date: '2026-12-09', items: [
    'Recordings in IMPORT: a tape or rip with shows, commercials and bumpers back to back is spotted when you import it and split into its pieces, nothing cut or re-encoded. The episode’s acts join its show’s channel, the ads and bumpers join the pool, and the whole tape can air as recorded, with fresh ads in its own breaks, or as the program alone.',
    'Ad and station memory: every commercial a recording brings in is remembered, so the same ad on another tape is known (a 15-second cut of a 30 is linked to it) and a sharper copy can take its place. Bumpers and IDs are remembered under the station you name, and a later tape is recognised by them. MAKE A FORMAT turns a tape’s real breaks into a format, and EXPORT PIECES writes its pieces out as files when you want them.',
    'One marks editor: EDIT PIECES on a recording, the Video Splicer’s cuts, teaching a show and checking marks in LIBRARY › REVIEW all open the same timeline, with the pieces and their cuts, the marks found in the file (where each came from and how sure it was), and SPLIT HERE, nudging by a frame or a second, DROP and RESTORE.',
    'Show memory knows a show by its picture too, so a copy with other sound is still recognised. TEACH a show from one of its files, tell it a file isn’t that show (it remembers), and see everything it knows under DETAILS.',
    'The Video Splicer is now LIBRARY › IMPORT › RECORDINGS, and one JOBS list shows everything that reads or writes your media: imports, FIND FADES, background analysis and the Splicer’s splits and exports, with CANCEL and OPEN FOLDER.',
    'Fixed: a break preview (AIR CHECK) could jump back to the show’s place after a change to the show airing.',
    'Three looks: the guide, menus and every on-screen page now come in three skins, Cable Guide Classic ’05, Cable Guide HD ’15 and the new Cloud Guide ’16, picked from three cards on ON SCREEN › GUIDE THEME. The other theme packs are retired: a box, profile or era that used one now shows the closest of the three, and a channel’s own theme becomes a highlight colour for its number, logo plate and station ID, so the look no longer changes while you surf.',
    'Cloud Guide ’16 follows the 2016 cloud-era guides: tabs along the top instead of the Quick Menu’s tiles, the program’s poster in the guide’s header, On Demand shelves beside a row of posters, rounded cells and large light type. Behind Cloud Guide menus (GUIDE & TIME MACHINE › GUIDE, or the TV menu) can play the show full screen and dimmed behind every page instead of in a corner window.',
    'Guide and menu size is now two settings, one for a desk screen (140% to start) and one for TV mode (100%), from 75% to 200%; your old size becomes the desk size. They sit with the interface size and setup size on LOOK › SIZES.',
    'Setup is rearranged: BREAKS is now PROGRAMMING (Fit to time slots and Formats share one page, and the pool is AD POOL), ON SCREEN is now LOOK, Auto-curate sits under Smart channels and Sync and Tags share a page, GUIDE & TIME MACHINE has its own SEARCH and REMINDERS pages, and the new ON DEMAND & DVR section holds the On Demand settings and the DVR’s recordings. Search finds every setting where it now lives.',
    'A channel’s editor keeps its logo, number, name, what’s on and its tabs at the top while a page scrolls, with Preview, Channel tools and ⋯ beside the name; Add folder, Add files and Fix playback are in ⋯. Its BREAKS tab is four cards, Ad breaks, Which ads, Station ID & idents and Credits & fit, and starts with only what the channel changes: a card it leaves alone is one line with a Change button.',
    'The ad pool (PROGRAMMING › AD POOL) is a table you can sort by name, type, channel, length or how often it airs, with each channel’s entries folded until you open them. HOUSEHOLD has its own Profiles, Watch together and Parental lock pages. On a desk, the setting you’re on shows its help right under it, and the page’s title stays put.',
    'Every switch in setup now looks the same within a theme: an Off / On switch on Classic and HD, a toggle on Cloud Guide ’16, where choices are rounded bars. An ad’s dayparts and ratings are chips you tap, and dates and times open the guide’s own date picker instead of the computer’s calendar. A channel’s own setting has a RESET button beside it.',
    'The Main Menu is one page of seven: Guide, On Demand, Recordings, Time Machine, Watch, Messages and Settings. Settings shows what each is set to, picture, aspect, CRT effect, volume, sleep timer and hints, and ◀ ▶ change them. Changing channels stays on the remote and the Quick Menu. On Cloud Guide ’16 the tabs along the top are Guide, Recordings, On Demand, Search and Settings.',
    'Pages use more of the screen: Listings by Channel shows the program you’re on beside the list, with its poster, episode, description and a Watch or Remind button. Search lists your recent searches and most-watched shows before you type. A program’s info page lists the cast and the show’s next airings under its description.',
    'Everything now draws in the three cable-guide skins. A theme plug-in made before them still works: it shows in the HD layout in its own colours.',
    'The clock at the top of the guide, menus and setup always shows 12-hour time with am and pm (11:47pm). The 24-hour clock setting still changes the guide’s times and the program cards.',
    'The RerunTV logo now sits beside RERUN TV CABLE in the top-left corner of the guide, menus and pages.',
    'Classic ’05 tidied to match the 2008 boxes: the picture fills the header’s top-right corner (no inset frame), the guide’s program lines sit inside the header’s light band under the logo with the channel and rating lined up under the clock, and the On Demand menu’s buttons match the Main Menu’s.',
    'On Demand’s corner art is a solid panel sized to its box in every skin, and a channel’s station ID no longer shows over a menu or page.',
    'Fixed: program info in the Mini Guide (OK held on a program) drew its action buttons over the description in the HD and Cloud skins. The band now grows to fit the description, the buttons and the button’s meaning.',
    'The hint bar now shows in full screen too: it follows Show the hint bar, and H hides it there as in a window. Hidden, its space goes to the picture, which now grows to fill it in a window as well.',
  ] },
  { date: '2026-12-08', items: [
    'Formats: pick a slot type for the box, a channel or a block (BREAKS › FORMATS): sitcoms, dramas, movies, news, kids’ shows, talk and game shows by era, or a cable rerun. Each lays out its breaks the way stations did then: how long the program runs, how many breaks and how long each is, a cold open, the station ID after the program, and kids’ bumpers and ad limits. Copy one to make your own.',
    'Breaks filled to the second: a fitted break is sized to what your ads add up to exactly, with the end credits making up the rest. Every ad can say how often it airs, for the whole box or one channel or block, and the I card’s AIR MORE, AIR LESS and NEVER HERE buttons set it for the ad on screen.',
    'Intros and credits found by comparing a series’ episodes: FIND FADES now also finds each episode’s title sequence, end credits, trailing logo cards and recap, its chapters and where its program really ends. Fitted slots skip black at the end of a file. Marks it isn’t sure of wait in LIBRARY › REVIEW › MARKS TO CHECK, with a player and a scrub bar to accept, move or reject them.',
    'Cutting to fit: a format or channel can cut the recap, shorten the title sequence, cut credits to their last card and drop trailing logo cards, when a program needs the time or every time, in the order you choose. The scene after the last act is never cut.',
    'LIBRARY › IMPORT: point it at a folder and it sorts everything into series, movies, ads, bumpers and more, finds duplicates and missing episodes, fills the ad pool and suggests channels, all applied in one undo step. Two-story files can air each story on its own.',
    'Show memory: each imported series is learned by its sound, so its next files are recognised whatever they are called, even a copy of an episode you already have. Imported folders are watched for new files, new episodes of a known show can join its channel by themselves, and a newly added episode reads NEW EPISODE on its first airing.',
    'The first start after this update shows a note that your settings were updated for the new features; nothing you set changes.',
  ] },
  { date: '2026-12-07', items: [
    'Generated station IDs: a channel with no station ID of its own in the pool gets one made for it, from its name, number, call letters and logo, in a style you pick (a lower third, a card, a full-screen ident, a retro cable-box page and more), with its own colours, wording, animation and jingle. Generated bump-ins and bump-outs ("We’ll be right back") and network promos for the channel can join its ad breaks too. Any channel or schedule block can have its own look.',
    'A channel or a schedule block can now set its own value for almost every break setting: station IDs and trivia, how many commercials a break has, where breaks go, ad variety, no repeats, the break fade, fitting to time slots and sped-up end credits.',
    'New break options: fill each break to about a length, cap the commercial minutes per hour, keep the first break a few minutes into a show, air station IDs and trivia between programs (the show waits), or a trivia card in each ad break. An ad in the pool can air only in a season: between two dates, or for a few days from a holiday.',
    'The Breaks pages are split into titled cards with links to each, and Presets has its own tab. A line under each page’s title lists the channels and blocks that set their own values there. A channel’s BREAKS tab has the same pages and cards, with Show only what this channel changes, and a schedule block’s settings are behind one SETTINGS button.',
    'Play order: a channel or block can play its shows shuffled, one episode of each show in turn, or season by season, and start its lineup over at an hour every day, with a fresh shuffle each day. This replaces the old Shuffle order switch; a channel that had it on now plays shuffled.',
    'A weekday block can air one episode per day, a block can start from its first show or carry on where it left off, and a block can carry another channel for its hours. A date-range block can start on Easter, Mother’s Day, Memorial Day, Father’s Day, Labor Day or Super Bowl Sunday as well as Thanksgiving. Outside its broadcast hours a channel can show a test pattern or carry another channel overnight.',
    'Fitting to time slots can fill spare time with shorts and music videos (the pool’s new Filler type) before ads, and a new season start makes a program read NEW EPISODE again on its first airing after that date.',
    'The on-screen layout editor (O) is now a narrow panel at the side of the picture: elements are listed by group and marked when you’ve placed them, the selected one has its own controls, and picture shape, snap and guides are folded under More. Any element can be placed for one channel only.',
  ] },
  { date: '2026-12-06', items: [
    'On Demand: rent movies and shows from your own media library and watch them whenever you like, the way a cable box’s On Demand worked. Open it from the Main Menu, the Quick Menu or the TV menu, or tune to its channel (CH 1000). Browse New Releases, Movies and TV Shows by category, Premium Channels (each of your channels’ titles, included with the channel), Kids, Categories and A-Z; order a title and it starts at once, and My Rentals keeps it, with Resume and Restart, until its rental runs out. Prices are pretend: nothing is ever charged.',
    'While a rental plays, OK or Space pauses, ◀ ▶ skip back 10 seconds or ahead 30, and Back stops and returns to the title, with a progress bar like the box’s. A show’s episodes can also be ordered together as a package, and a title you haven’t rented has Watch a Preview with Order Now.',
    'On the HD skin, the channel banner has an On Demand button when the show on now is in your library; it opens that title in On Demand.',
    'New DVR screens: My Recordings (with how full the DVR is and sorting by date or title), Future Recordings, and Set a Recording, where you pick a channel and a program. Recordings play with the same pause and skip controls. They need the Tape Deck plug-in.',
    'On Demand has its own settings under GUIDE & TIME MACHINE › GUIDE › ON DEMAND (and in the TV menu): switch it off, choose the rental period, show prices or make everything free, how new a New Release is, and how long previews run.',
  ] },
  { date: '2026-12-05', items: [
    'The HD and Classic skins look more like the cable boxes they copy: flat colours with no shine, Classic’s blues and yellow matched to the real screens, a thin grey line between the guide’s rows, and the day of the week in place of Today. The guide colours its programs by kind the way those boxes did (movies, sports, kids, news), guessing from a show’s details, tags or channel name when it has no genre. Turn the colours off with Color programs by genre (GUIDE & TIME MACHINE › GUIDE).',
    'The listings no longer show the search line, the hint bar or the arrows at the end of each channel, which the real guides didn’t have. Channel logos in the guide (GUIDE & TIME MACHINE › GUIDE, or the TV menu’s CHANNEL LOGOS) puts logos down the channel column; it is off unless you turn it on.',
    'Guide and menu size (GUIDE & TIME MACHINE › GUIDE, or the TV menu’s GUIDE SIZE) makes the HD and Classic guide, menus, program info and search bigger or smaller, from 50% to 200%, and the live picture stays in its box. In a window on a computer screen, about 140% gives the proportions of a TV.',
    'The header at the top of setup on the HD and Classic skins has even spacing, and moving between settings no longer shifts the page.',
  ] },
  { date: '2026-12-04', items: [
    'Setup can open on your computer’s own screen while the TV keeps playing. Switch on Setup on the desk monitor (PICTURE & SOUND › SCREEN) and S, the setup button or a menu opens setup in its own window on a screen that isn’t the TV’s. Changes show up on the TV as you make them, PREVIEW plays on the TV (press S there to go back to live), and CLOSE puts the window away. With a remote or controller in hand, setup still opens on the TV. Its settings choose the screen, what opens it, whether it opens when RerunTV starts, and whether closing it takes the TV back to live; the TV menu’s SETUP has a SETUP ON THE DESK button.',
    'The time machine’s Go To works with a remote. With a remote or controller, PICK A DATE opens as a page of rows you change with ◀ ▶: the day, the hour, the program (◀ ▶ step from show to show, and ◀ first goes back to the start of the one you’re in) and the channel. CH ▲ or RB moves a month ahead, CH ▼ or LB a month back, and OK on any row goes there. On the HD and Classic skins it is a guide page with the live picture in the corner. With a mouse and keyboard the month calendar opens as before.',
    'On the month calendar, moving with a remote picks the day as you go, so the schedule beside it is for the day you’re on; stepping onto a greyed day from the next or previous month turns the page, and OK on a day goes there. The picked day keeps a yellow outline once you move to the time or the GO button.',
    'Moving around with a remote or controller is easier to follow: the spot you land on flashes for a moment, the way a cable box redraws its highlight, and holding a direction steps a little more slowly. On the plain themes the TV menu marks where you are with a solid bar.',
    'Browsing channels in the banner (◀ ▶ after OK) now says so: a tab over the banner reads PREVIEW, which channel is still playing, and that OK switches to the one shown.',
    'GUIDE opens as (GUIDE & TIME MACHINE › GUIDE, or the TV menu’s SETUP › GUIDE & ON SCREEN): Automatic opens the full page of listings on a TV, with more channels, the program’s description and the live picture in the corner, and the mini guide on a desk. You can pick either one.',
    'Remote button sound (PICTURE & SOUND › SOUND): a short beep or click each time you press a remote or controller button, as some cable boxes made. Channel and volume buttons keep their own sounds. It is off unless you turn it on.',
  ] },
  { date: '2026-12-03', items: [
    'The guide no longer gets stuck when a channel’s schedule block ends partway through a movie. ▶ used to stop at that point (on a holiday channel, the first night of its daily blocks) because the guide listed the movie the folder picked back up from where it would have started, on top of the block’s last show. It now starts at the block’s end in the guide, the program details and the channel’s ON AIR schedule.',
  ] },
  { date: '2026-12-02', items: [
    'With a game controller that has A, B, X and Y buttons, the on-screen hints show the controller’s buttons instead of keys while you’re using it: Ⓐ TUNE, Ⓑ CLOSE, LB RB PAGE, and so on. Hints for keys the controller has no button for step aside. Press a key or move the mouse and they switch straight back. If you reassign a button, the hint shows where it now is. Turn it off with Show controller buttons in hints (SYSTEM › REMOTE & KEYS, or the TV menu’s SETUP › CONTROLS).',
    'On a controller, B now closes the time machine and keeps playing from the time you went back to, instead of jumping to live. The View button is a new Back to live button: it closes the time machine at live, or drops a time shift while you watch, and still backs out of menus like B. Reassign it under SYSTEM › REMOTE & KEYS › GAME CONTROLLER.',
  ] },
  { date: '2026-12-01', items: [
    'Channel Setup works with a remote. The phone remote, a game controller, and in TV mode a keyboard-style remote (a USB IR receiver that turns a TV remote’s buttons into key presses) all move through setup: the arrows move around the sidebar, the page and the buttons, ◀ ▶ change lists, sliders and numbers, OK presses and switches, MENU opens a row’s ⋯ menu, CH ▲▼ page through long pages, and Back steps out one level at a time. A thick outline shows where you are, and a line in the status bar says what the buttons do there.',
    'With a remote, a long drop-down list opens as a list to pick from, colours open as swatches, and dates and times step by day, hour and minute. Lists you reorder by dragging get a Move menu instead (MENU on a row).',
    'A new file and folder picker for the couch. It looks like the TV menu: one column, starting with your recent folders, your channels’ folders, this PC and your drives. Inside a folder, what you came to do is the top row (Use this folder, Add 3 videos, Save here); ◀ or Back goes up a folder, and MENU has a typed path, a new folder, sorting, a filter and the Windows dialog. At a desk it opens as a window you use with the mouse and keyboard.',
    'SYSTEM › THIS DEVICE › File and folder picker chooses when the new picker opens: whenever you’re using a remote (the default), always, or never (the Windows dialog, as before). Its other settings choose where it starts, its sort order, previews and hidden files.',
    'Exporting your settings no longer names the file with .json twice.',
  ] },
  { date: '2026-11-30', items: [
    'Photos can now be channel content. In Channel Setup, + ADD PHOTOS (or a channel’s ⋯ menu › Add photo slideshow…) adds a folder of photos to a channel as one slideshow program: one entry in the guide, a few seconds per photo (set it on the slideshow’s row under CONTENT › FOLDERS), and tuning in, breaks and the time machine land on the right photo like any other show. Pick a folder with photos and no videos and RerunTV offers to make it a slideshow; drop one on the channel list and it becomes a photo channel. RESCAN PHOTOS picks up photos added to the folder later. Ordinary folder scans still only pick up videos, so poster and cover images in your TV folders never air.',
    'A slideshow can have background music: MUSIC FOLDER… plays every song in a folder and ONE SONG… loops one, for as long as the slideshow airs. Like the photos, tuning in lands mid-song where it would really be. SHUFFLE plays the songs in a new order on every pass, and the music has its own volume under the box’s; mute, the volume leveler and fades work as they do for shows.',
    'A channel airing a slideshow now shows its current photo in the channel mosaic (CH 100) instead of a black tile, and the Tape Deck can record a time range that includes a slideshow. The slideshow’s part of the tape is black under its title for now; the shows around it record as usual.',
    'Each title on a channel’s CONTENT › TITLES page has one DETAILS button for its description, genre, rating and warnings, caption badges and end credits, laid out like the rest of setup. Small labels beside the button show what you’ve set without opening it.',
    'You can set where a title’s end credits start as a time into the video (like 21:35) or a time before the end, or tell it never to speed up, and a line underneath says in words what will happen. Times can also be typed as 90s or 1m30s. MORE BULK EDITS sets it on many titles at once, and a channel’s END CREDITS default takes 1:30 too.',
    'The TITLES bulk tools are grouped into three lines, Select, Fill in and Edit, with the four automatic fill-ins under one AUTO-FILL menu. They stay greyed out until you pick some files.',
    'A channel’s OVERVIEW and PLAYBACK pages list their options as labelled rows with a line of help each, and the less-used channel actions (preview on another screen, export, save as a template, copy settings from another channel) share one CHANNEL TOOLS menu.',
    'Text fits its box across setup: drop-down lists no longer cut off the chosen value, long names in the ad pool wrap instead of stopping after a few letters, empty number boxes show their whole hint, and buttons keep their label on one line.',
    'Small controls are easier to hit (checkbox labels, ⋯ menus, tag chips, colour swatches), a channel of short shows opens its ON AIR schedule zoomed in far enough to click each program, and the flow builder’s sideways scroll bar shows on the cable-guide skins.',
    'The update window works again. It used to sit on “Preparing update” at 0% in the plain blue look for the whole update; it now shows the download’s progress and each step, drawn in your theme, at your screen’s size and on the screen RerunTV opens on. The update that installs this version still shows the old window; the next one shows the new.',
  ] },
  { date: '2026-11-26', items: [
    'Plug-ins that run in their own process now start the first time something uses them instead of all at once when RerunTV opens, which saves a lot of memory on a box with many plug-ins (each one is about 70 MB). Turn it off with Start plug-ins only when needed (SYSTEM › POWER & PLAYBACK, or the TV menu’s SETUP › POWER & PLAYBACK).',
    'Removing a channel now takes its own commercials and bumpers with it and takes it out of flows, ad presets and the PIN lock. A flow or preset aimed only at that channel is switched off rather than left to air everywhere. Undo brings it all back.',
    'Search lists shows whose title matches first. A show found because its description or tags mention what you typed now says so (“in description”, “tag”), and a show’s number of airings reads “17 airings” instead of “(17)”, which looked like a year.',
    'Picking a program that isn’t on now from the guide shows how far ahead of or behind live you are, even with the TIME SHIFT badge turned off. Press L to go back to live.',
    'When ffmpeg is missing, the message now says it isn’t installed and how to add it, instead of “binary not found at (unresolved)”.',
    'CHECK CHANNELS stays above the status bar in a small window, the time machine’s strip no longer shows through behind its calendar, a flow’s channel picker reads “Add a channel…” instead of looking like the flow’s target, and setup’s video thumbnails are let go while you watch TV.',
    'Commercials and bumpers tied to a channel you have since deleted now show up in BREAKS › BUMPER & AD POOL, in groups like “CH 420 (removed)”, so you can move them to another channel or delete them. They used to be listed nowhere, and a new channel given that number would have picked them up.',
    'Renaming a channel in Channel Setup updates its name in the channel list as you type, instead of only after you left the page.',
    'In the docked guide, a long program description no longer runs underneath the program’s action buttons.',
    'The channel mosaic’s channel names, titles and page counter are readable on the cable-guide skins; they used to be dark blue on black.',
    'HOUSEHOLD › WHO’S WATCHING shows a profile’s theme by its name instead of its internal id, and the TV menu’s setup list reads “Guide & On Screen”.',
  ] },
  { date: '2026-11-25', items: [
    'Moving a channel up or down from the TV menu now takes its flows, ad presets, ad targets and PIN lock with it, as moving it in Channel Setup always did. They used to stay behind on the old number, so a PIN lock could end up on the channel it swapped with.',
    'A flow aimed at a channel you have since deleted now says so: the channel shows as “(removed)” in the flow’s channel list, and a flow with no channels left warns that it airs nowhere. A new channel given that number would otherwise pick the flow up.',
    'Content ratings keep their capitals on the cable-guide skins (TV-MA, PG-13, NC-17 instead of TV-Ma, Pg-13, Nc-17).',
    'The docked guide no longer flashes as you move through it: the channel logos down the side used to blink out for a moment on every arrow press.',
    'The card that appears after an update shows this version’s What’s New as plain text. It used to show the release page’s raw HTML, with the download warning and a list of code changes, and its suggestions included features from many versions back; it now lists only what is new since the version you had.',
    'The guide no longer gets stuck a few days ahead. On a channel with many short files or schedule blocks, ▶ used to stop moving a couple of days out; it now pages as far ahead as you like.',
    'The guide shows which day you are looking at. On the cable-guide skins the docked guide’s corner shows the day and date (like Sun 11/29) instead of the clock once you leave today, the full-page guide shows the date beside the day, and the time slot where a new day starts is labelled with that day.',
  ] },
  { date: '2026-11-17', items: [
    'A consistency pass over Channel Setup on the cable-guide skins: every button uses one text size (Remove, Delete and the main action in a panel used to be larger), a remove button is marked by a red rim instead of red lettering, text boxes and lists beside a button are the same height as it, and the PIN, date and password boxes match the others. Labels, hints and empty-list messages that were written in capitals now read in the same case as the buttons.',
    'The on-screen keyboard is drawn in the cable-guide skin, on the TV screen and in setup.',
    'On the two cable-guide skins, the pop-up questions in Channel Setup (Add Channel, remove and rename prompts, error messages) now look like the rest of the setup screen: the same buttons, text boxes and wording style. In every theme a button’s label stays on one line, so Add Channel’s four choices no longer wrap.',
  ] },
  { date: '2026-11-16', items: [
    'The companion app’s NEARBY BOXES search now finds a box this phone has paired with before. It used to list nothing once the phone had been paired, so the address had to be typed again. Needs companion app 0.4.1.',
  ] },
  { date: '2026-11-15', items: [
    'A game controller now works on the setup screen: the D-pad or left stick moves between controls, ◀▶ change a list or slider, and A presses the one in focus.',
    'Pressing A on a text box opens an on-screen keyboard you type on with the controller, on the setup screen and anywhere else a text box has focus. It has upper case, lower case and symbols; the bottom-left key switches between them, DONE keeps the text and B cancels. Turn it off with On-screen keyboard for text boxes (SYSTEM › REMOTE & KEYS › GAME CONTROLLER, or SETUP › CONTROLS in the TV menu).',
    'Dialogs answer the controller in desktop mode too: the D-pad moves between their buttons, A presses and B cancels.',
  ] },
  { date: '2026-11-14', items: [
    'Game controllers have their own settings: SYSTEM › REMOTE & KEYS › GAME CONTROLLER. Choose what every button, trigger and stick direction does, either a remote button (OK, Guide, Channel up…) or any keyboard shortcut (Fullscreen, Sleep timer, Skip the commercial break…). Press a button on the controller and its row lights up.',
    'New on a controller out of the box: the right stick is the volume, clicking the left stick mutes, clicking the right stick goes back to the last channel, and in TV mode holding A opens the TV menu.',
    'A controller is now ignored while another window is in front, so playing a game on the same PC doesn’t change channels. Respond while another window is in front turns that off; Stick dead zone helps a worn stick. Both are also in the TV menu under SETUP › CONTROLS.',
  ] },
  { date: '2026-11-13', items: [
    'A phone the box no longer recognises goes back to the companion app’s pairing screen. Before, it showed NO SIGNAL and its Settings page failed with a JSON error.',
    'The companion app can now reach every screen on the box. Its new SCREEN tab shows what the TV is showing (a setup page, a dialog, the TV menu, the guide or a plugin page) and lists every button, switch, list and text field on it. Tap one to press it, pick a choice, move a slider or type into a field with the phone’s keyboard. The phone’s D-pad, OK, Back and Menu now work the way the box’s own remote does in TV mode, so the TV menu and dialogs answer them too. The plug-in, network, update, backup, PIN lock and PC power controls are shown but stay locked: they’re changed on the box.',
    'The companion app has the schedule calendar: MORE › SCHEDULE CALENDAR shows what each channel airs on every day of the month, with overlaps and blocks that have no folder marked. Add a block for a day, change a block’s dates, hours, days, priority and how it runs, give it a folder from your channel folders, remove it, or override one day of a daily or weekly block.',
  ] },
  { date: '2026-11-12', items: [
    'The phone companion app wears your box’s theme: Cable Guide HD ’15 gives it black screens with blue buttons, Classic ’05 navy with yellow, and every other theme its own colours. It changes when you change the box’s theme and opens in the last box’s colours.',
  ] },
  { date: '2026-11-11', items: [
    'Shows and movies now pause for their commercial breaks. Before, the schedule kept a program running underneath its ads, so jumping with the time machine, tuning in or reading the guide found it minutes further on after every break, as if it had played during the commercials. Now it picks up exactly where it stopped, and the guide gives each program its full time, breaks included. On by default; turn it off with BREAKS › CADENCE & PRESETS › Shows pause for ad breaks, or for one channel on its BREAKS › ADS page (a schedule block can set its own too).',
    'New break settings under BREAKS › CADENCE & PRESETS and in the TV menu’s new SETUP › BREAKS: how far breaks keep from a show’s start and end, ad variety (other ads the same length, also slightly shorter ones, or the same ads every time), and whether Q may skip a break (always, only in the time machine, or never). A channel can set its own ad break interval on its BREAKS › ADS page.',
    'More you can now set: when Up next appears and how long the rating and other program cards stay up (ON SCREEN › PROGRAM CARDS), where the end-of-break jump lands, what a file that won’t play does (fix it, stand by until the next program, or show an error, under SYSTEM › START-UP & POWER or per channel on its PLAYBACK page) and how often a stalled file is retried, what sped-up end credits sound like (muted, kept or turned down), and a 15-minute grid for fit to time slots.',
    'A channel’s ad cadence now counts program time, and a break that would land within a minute of a program’s start or end moves to between programs. Each break plays the same length every time it airs, with different ads of the same length so it still varies. Skipping a break (Q) moves you ahead to where it ends, the way a DVR skips ads.',
    'The time machine can jump to the end of a break: press \\ (beside ] ) or pick END OF BREAK in the TV menu’s TIME MACHINE. It lands a few seconds before the show comes back, so you can check the cut back without sitting through the ads.',
    'Setup is reorganised so each setting has one home. PROGRAMMING is now BREAKS; the guide and the time machine have their own GUIDE & TIME MACHINE section; HELP moved to the ? button at the top. A channel’s ADVANCED page is now PLAYBACK, and its program card switches moved to LOOK › PROGRAM CARDS. Settings search finds every setting by its new place, a channel’s own settings included.',
    'New settings: a warning before auto-standby turns the TV off, and whether RerunTV starts on or in standby (SYSTEM › START-UP & POWER); how long the sleep timer fades, and when its countdown appears; relocking a PIN channel after a while or when the TV is turned off (HOUSEHOLD); the welcome-back card and how long away counts (ON SCREEN › PROGRAM CARDS); how long the trivia card and the station ID bar stay up, and the fade into and out of breaks (BREAKS); how loud the volume leveler aims (PICTURE & SOUND › SOUND); and how often to check for updates.',
    'The time machine’s jumps and ranges are yours to set under GUIDE & TIME MACHINE › TIME MACHINE: which morning and weekend day its presets go to, how many days the date picker reaches, the week’s first day, the scrubber’s first step and span, and the fastest shuttle speed.',
    'In TV mode you can choose what ◀, ▶, OK, Back and the colour buttons do on live TV: SYSTEM › REMOTE & KEYS › REMOTE BUTTONS, or SETUP › REMOTE in the TV menu. The guide and menus keep their own keys.',
    'The companion app’s Settings screen now shows the same sections and pages as setup here, with a Simple and Advanced view, every setting’s default even if you never changed it, and the new settings above. The phone’s remote counts down to the end of a break, offers SKIP BREAK only where your skipping rule allows it, and has END OF BREAK in its time machine. A paired phone can no longer change the PIN lock, network, update or PC power settings; those stay on the box.',
  ] },
  { date: '2026-11-10', items: [
    'Plugin channels show the channel banner on the Cable Guide themes too, with the channel’s name and what’s on.',
    'Changing channels while the banner is up now switches it to the new channel. Before, flipping onto a plugin channel left the previous channel’s banner on screen.',
  ] },
  { date: '2026-11-09', items: [
    'Your media library, viewing history and saved lookups (TMDB results and the volume-levelling and black-bar measurements) now live in one database file, rerun.db, instead of large files rewritten on every change. Library edits and the viewing log save only what changed, and the viewing history keeps up to 50,000 programs instead of 2,000.',
    'Nothing to do: everything moves over by itself the first time this version starts, and the old library file is kept beside it as library/index.json.pre-sqlite. Your channel lineup is unchanged and stays in channels.json.',
  ] },
  { date: '2026-11-08', items: [
    'Fourteen older themes are gone: the blue guide grids the Cable Guide skins replaced, near-copies of other themes, and looks not based on a TV box. If you used one, your box switches to the closest theme still included (most go to Cable Guide HD ’15 or Classic ’05).',
  ] },
  { date: '2026-11-07', items: [
    'RerunTV opens about a second sooner: plugins that run in their own process now start side by side instead of one after another. A plugin still waits for the plugins it depends on.',
  ] },
  { date: '2026-11-06', items: [
    'RerunTV runs on a newer engine (Electron 45, Chromium 156), with its security fixes.',
  ] },
  { date: '2026-11-05', items: [
    'Sped-up end credits now start where a film’s credits really begin, instead of a fixed 90 seconds before the end. FIND FADES (PROGRAMMING › CADENCE & PRESETS) and FIND ACT BREAKS on a channel’s TITLES now also find where each file’s end credits start, from the same read, and a channel with SPEED UP END CREDITS on uses it. Credits on a black background are found; ones over picture keep the channel’s lead time. On a channel fitted to time slots, the credits squeeze starts there too. Turn it off with Speed up credits from where they start.',
  ] },
  { date: '2026-11-04', items: [
    'Breaks inside a show can land where it was really cut for commercials. PROGRAMMING › CADENCE & PRESETS › Line up mid-show breaks with fades moves each mid-show break to the nearest fade to black (within 3 minutes, adjustable), so a break no longer cuts a scene in half. Breaks with no fade nearby stay where they were. On a channel fitted to time slots, the breaks spread through each program move the same way.',
    'The fades are found by reading each show once: FIND FADES there does every show on channels that break inside shows, and FIND ACT BREAKS on a channel’s TITLES does the files you select. About half a minute per episode, a few minutes per film; you can stop and pick up later. Openings and end credits are ignored.',
  ] },
  { date: '2026-11-03', items: [
    'TMDB matches go down to the episode: a file with a season and episode (S02E01 in its name, or from its details) gets that episode’s own title, description and air date instead of the show’s, and MATCH searches by the show’s name rather than the whole file name.',
    'A TMDB match fills in an empty TV rating from the US rating; a film’s rating becomes the one it airs under (PG-13 shows as TV-14).',
    'Matching prefers a film for a feature-length file and a show for an episode, and keeps a year in the name to pick the right version. MATCH FOR SELECTED looks a show up once for all its episodes, and re-does episodes that only had the show’s description.',
    'Both are switches under PLUGINS › TMDB Metadata › MATCHING.',
    'New plugin, TVmaze Episodes: a TVMAZE button on each TITLES row fills in an episode’s title, synopsis and series name, and records when and on which network it first aired. No account or key; data from TVmaze.com (CC BY-SA).',
    'Program info shows what the matches found. On the cable-box layout the page is headed by the series, the description opens with the episode in quotes and ends with “Starring …” and “First aired September 20, 2005 on its network.” The I card on other themes adds the series and episode number, the poster, and first-aired and cast tags. GUIDE & THEME › Cast and air date on program info turns the credits off.',
    'DETAILS FROM YOUR FILES also picks up posters beside your media (a file’s own -thumb or -poster image, a movie folder’s poster.jpg or folder.jpg, a show folder’s poster) for the I card.',
  ] },
  { date: '2026-11-02', items: [
    'Fit to time slots (opt-in, per channel or for the whole box): each program ends on the next half hour or hour. One that runs a little long is shortened by speeding up its end credits, then gently sped up, within limits you set, and shows a formatted-for-television card; one that runs short gets breaks to fill the gap. End credits gain settings for when they speed up, how much they may save, and four squeeze-back layouts.',
    'The full guide\u2019s header no longer overlaps: title and channel, time and rating, and two lines of description all fit above the search line.',
    'The Classic skin uses a typeface closer to the original boxes\u2019, and the Mini Guide sits straight on the picture without a border.',
    'Episode titles, descriptions, ratings and series names can come from the files themselves: .nfo files beside them (the kind media centers and library managers write) and tags stored inside them. Use READ NFO & TAGS on a channel’s TITLES page, or LIBRARY › SYNC › DETAILS FROM YOUR FILES to fill in every channel at once or to fill new files as they arrive. Only empty details are filled, and release names or website banners left in a file’s tags are ignored.',
    'LIBRARY › REVIEW can read the same files, so its suggestions use a show’s real name, episode titles, ratings and descriptions where a file has them.',
    'A TMDB match now belongs to the file, not one channel: it reaches every channel and schedule block that plays the same file, a file newly added to a channel picks up what its other copies already have, and LIBRARY › SYNC › FILL IN ALL CHANNELS NOW shares matches you made earlier.',
    'TMDB matching finds titles whose file names carry a year, such as “Some Special 1964”, “(1995). Some Film” or “An Episode (February 13, 1943)”. The year is used to pick the right version instead of being searched for.',
    'On the cable-box layout, a program page ends with “Starring …” when a TMDB match found the cast. The TMDB Metadata plugin asks for approval once after updating, because it now declares the site it contacts.',
    'A new on-screen layout modelled on a mid-2000s digital cable box, in two skins: HD (black, square, blue focus) and Classic (blue, rounded, yellow focus). Pick either under GUIDE & THEME › Theme; every older theme keeps the layout it always had.',
    'On the new layout: the guide keeps the live picture in its corner, the channel banner and a Mini Guide sit over the picture, MENU opens a Quick Menu and then the Main Menu, and I opens a program page with its actions as icons.',
    'New pages there: Search with an on-screen keyboard, Listings by Channel, and Messages (your reminders and a downloaded update; an envelope in the corner counts them).',
    'Channel Setup on the new layout shows the setting you are on and what it does at the top, instead of a line under every row, and on/off and choice settings read as ‹ value › bars.',
    'The RECORD button on a remote now records; captions and audio-track buttons work.',
    'New installs start on the HD skin.',
    'The new layout has depth: shaded bars and cells, a focus that glows, and panels, buttons and dialogs that cast a shadow. Classic gets the glossy buttons of its era.',
    'In a desktop window the new layout uses smaller type, so the guide shows about twice as many channels; TV mode keeps the size you can read from across the room.',
    'Short shows no longer clutter a row: back-to-back episodes too short to label merge into one guide cell, named for the series when they are all one show.',
    'Buttons are spaced evenly, with more room around them.',
    'The update window that shows while RerunTV updates now matches your theme, including the HD and Classic skins.',
    'Channel logos on the HD and Classic skins: each channel\u2019s icon shows in the guide, the Mini Guide, the channel banner and program pages. While a menu or page shows the picture in its corner, the logo bug shrinks with it into the same spot.',
    'The time machine calendar fills the screen and shows the chosen day\u2019s whole schedule for a channel, with special programming named and marked. Pick a program to jump to its start, or step through channels with \u2039 \u203a.',
    'On the HD and Classic skins: no scrollbars, screens cut instantly like a real cable box, and What\u2019s New and the guide\u2019s top line use the skin\u2019s own type.',
    'Search on the HD and Classic skins lists each show once, with how many times it airs; OK on it lists every airing. Prefer the old list of every airing? Turn off Group search results by show under GUIDE & THEME \u203a Guide (also in the TV menu).',
    'Fixes on the HD and Classic skins: the guide\u2019s time row lines up with the programs under it, the menu opens over the guide instead of underneath it, choosing Search no longer types an A, and channel names show as you wrote them.',
    'Lists on the skins show whole rows instead of a half-cut one at the bottom: the full guide, Search, Listings by Channel and the calendar\u2019s day.',
    'The time machine bar, quick notices, TIME SHIFT, Recent Channels and the calendar take the skin\u2019s look and are readable from the couch; the LIVE marker no longer covers a program title.',
    'Pointing with the mouse outlines a choice instead of filling it, so only the focused or chosen item looks selected. Setup on the skins reads in title case, and the channel banner and corner tags stay out of the way while a menu or page is up.',
  ] },
  { date: '2026-10-29', items: [
    'Plugins you install yourself now work in a release build: a plugin talks to its own background code through one shared, checked route instead of needing its own entry built into the app.',
    'Plugin permissions in plain words: the approval prompt and each plugin’s page say where it runs, which sites, files, programs and ports it can use, and whether it is sandboxed (a plugin that is not gets a red APPROVE FULL ACCESS button). A plugin can list the sites it connects to, and a sandboxed one is held to that list. Each plugin’s page also shows what it has done since start: calls, refused calls, sites reached and sites blocked.',
    'Companion app on Android: the app now reaches the box over your home network (it could not before in installed builds), and SCAN QR CODE reads the pairing QR on the Companion App panel. A failed connection or scan now says what was tried and why it failed.',
  ] },
  { date: '2026-10-22', items: [
    'Skip a commercial break with Q (the blue button on a remote, SKIP BREAK on the phone). The show comes back where it left off.',
    'The sleep timer now shows a SLEEP m:ss countdown over the picture for its last five minutes, and the phone remote shows it too, along with how long the current show has left and what is next.',
    'The I details card also says why the show is on: the block or lineup that picked it and the ad flow behind its breaks.',
    'The guide has a channel view button next to search: ALL CHANNELS, FAVORITES, or channels you have not watched in 14 days.',
    'When the box starts after a long time away, a short card says how long it was off and lists your next reminders.',
    'Setup: DUPLICATE, RUNNING BEHIND… copies a channel shifted by some hours (a second copy of a channel that is never on the same episode); the multi-select bar can hide channels from tuning and shift their schedules, with a count of the programs that will move. The CHANNELS sidebar item is badged when files are missing.',
    'Restore points: importing a config, settings or channel, applying a preset and relinking a folder each save a named backup first (SETTINGS › Backups).',
    'Shut down the PC from the box. SYSTEM › POWER has a new switch, off by default, that adds SHUT DOWN PC to the TV menu (desktop and TV mode) and a SHUT DOWN PC button to the companion remote. Both ask first, then count down 20 seconds on the screen and on the phone, with CANCEL on either. A second option makes the box’s own power-off (P, the remote’s power button, the TV menu) shut the computer down too; auto standby and the screen turning off never do.',
    'Steadier playback: Setup no longer lets a break or channel change start playing behind it, a paused or stalled picture resumes by itself, and a time-of-day block that crosses midnight (10 PM to 2 AM) with a day filter now follows the right day.',
    'Folders on a slow or sleeping drive: files that cannot be read yet are skipped and listed instead of being added as 3-minute videos, and a failed save keeps you in Setup with a message.',
    'Safer sharing: a phone or tablet paired to control the box now needs the pairing code again after 7 days, a guest on the viewer link can no longer see the companion app code, and a plugin that is off or waiting for approval stays completely inert. The Cast to TV plugin asks for approval again.',
  ] },
  { date: '2026-10-18', items: [
    'Volume leveler has a new CONSISTENT setting (PICTURE & SOUND › VOLUME). It levels every show and commercial to a slightly lower common volume, so quiet files are no longer stuck below loud ones when the master volume is high, loud ads are cut deeper, and a file is held back for the moment before its loudness is measured instead of blasting.',
  ] },
  { date: '2026-10-17', items: [
    'Channel presets: LIBRARY › PRESETS lists every preset (built in, from a plugin, or yours) with how much of your library fills it, and builds a channel from one in one undo step. A preset creator lets you make your own: slots of programs (kind, genre, era, series, tags), weekly or date-range blocks or a 24/7 loop, a slot of ads that play only on that channel, shuffle, and the artist / song card. Start from scratch, from an existing channel, from an imported file, or by customizing a built-in.',
    'Two new built-in presets: MUSIC VIDEOS (music videos around the clock, shuffled, with music ads and the artist and song shown on screen as each video starts and ends) and CHRISTMAS TV (only Christmas movies, specials and episodes, with Christmas ads in the breaks).',
    'A channel can show an artist / song card as each video starts and ends (the IDENTITY tab). It reads the artist and title the library tagged, or an “Artist - Title” filename.',
    'Auto-tagging now recognises music videos (artist and title from an “Artist - Title” name in a music folder), bumpers and commercials by their folder, and the specific holiday in a path (christmas, halloween, …) as a tag, plus more genres (sci-fi, western, fantasy, crime, game show, …). The library item editor gained Artist and Album.',
  ] },
  { date: '2026-10-12', items: [
    'First-run setup now has a CHOOSE HOW IT LOOKS page (page 2 of 3): FULL RETRO LOOK, GENTLE (no screen flicker or channel-change static) or MINIMAL (no CRT effect at all), with a note for people who are sensitive to flashing. You can change it later under Picture & Sound. The TV-mode setup wizard has the same choice (page 3 of 5).',
    'RerunTV is now in beta: releases are numbered 0.2.0-beta.N, and the update check follows them.',
    'Three plugins have new names (your settings, approvals and theme carry over on first launch): the music channel plugin (CH 910) is now Digital Music Channel and asks you to approve it once, the guide plugin is now Guide Channel, and the 1994 guide theme is now Scrolling Guide 94.',
    'A generated demo library (scripts/make-demo-library.js) lets anyone try the app with slow, soft test video and static and flicker already off, and the README has a photosensitivity notice listing the CRT effect, flicker and channel static switches.',
  ] },
  { date: '2026-10-08', items: [
    'Time machine: a scrub you have parked now holds still, so pressing Enter or T lands exactly where the picture was however long you waited. Picking a date on the calendar plays straight away with a note of where it landed, and T after a scrub no longer reloads the video.',
  ] },
  { date: '2026-10-07', items: [
    'Time machine calendar: press D (or TIME MACHINE › PICK A DATE… in the TV menu, or CALENDAR… in a channel\'s PREVIEW) to pick any date and time on a month grid. Days with a date-range block carry a dot, and the footer shows what would be airing there.',
    'Date-range blocks can repeat every year on their own: RESTART FROM ITS FIRST FILE EACH YEAR begins the playlist again at the start of each year\'s range, and STARTS ON THANKSGIVING follows the 4th Thursday of November.',
  ] },
  { date: '2026-10-06', items: [
    'Bumper text can count calendar days: DAY {dayNumber:12/1} OF 25 shows the day of a run that started Dec 1, and {daysLeft:12/25} counts down to Dec 25. Both stay blank outside the range.',
    'A channel can take individual videos as well as whole folders: ADD FILES in the channel\'s actions (or its ⋯ menu, or CONTENT › Folders) picks several at once, and files you add this way are listed there with their own REMOVE buttons.',
    'Audit fixes: the REPEAT / NEW EPISODE badge and other start-of-show corner cards no longer linger after a channel change or sit on top of a break; the sponsor message card no longer sticks on screen; the O-key layout editor now returns to the picture instead of Setup; the footer no longer sticks on SAVING…; release notes in HELP read as plain text.',
    'Setup polish: sentence-case helper text on a channel\'s LOOK page, tidier Sound rows, the No signal card lines up under Dynamic overlays, and the header search clears when you change tabs.',
    'The flow editor shows older bump-in/bump-out steps in its Bumper type list, the flow list updates its target channels as you edit, and the guide explains an empty channel search when upcoming programs still match.',
  ] },
  { date: '2026-10-05', items: [
    'The live overlay layout editor (O key) was rebuilt: a preview of the real picture, smart snapping to edges and other elements, undo/redo, and H to tuck the controls away into a clean view.',
    'The logo and corner badges keep their margin on letterboxed or pillarboxed pictures and stay on the picture instead of on black bars.',
    'Two audit rounds hardened the LAN viewer, plugin approvals, media limits and the personal PIN, and finished setup-screen validation and accessibility.',
  ] },
  { date: '2026-10-04', items: [
    'Remove baked-in black bars: finds letterbox bars inside the video itself and frames just the picture. New default logo size that scales to 1080p or 4K, reset-this-panel buttons, and a settings-only export/import.',
    'Remappable keys for live TV (SYSTEM › Keys), per-channel number chip, and a Guide & Theme page split into Guide, Theme and On-screen.',
    'Music channel: cover art, a CD-rack / record-crate cabinet and search by artist, song, album or year.',
    'Combiner now converts only the clips that differ, reports progress, and uses the GPU when re-encoding.',
  ] },
  { date: '2026-09-29', items: [
    'Simple and Advanced settings views: Simple shows everyday controls and search still finds everything; Advanced shows the lot.',
  ] },
  { date: '2026-09-26', items: [
    'The Video Splicer is built in (LIBRARY › SPLICER): cut recordings into episodes, ads and bumpers, then combine clips.',
    'Updates now keep your library, profiles and assets when the installer replaces the app folder.',
    'Digital Music: pause and seek on demand, and search the library by song, artist, album or year.',
  ] },
  { date: '2026-09-23', items: [
    'TV on a second screen: per-screen placement and fullscreen, TV mode per screen, a sound output picker, screen edges, follow the TV\'s power state, and volume levelling per file.',
  ] },
  { date: '2026-09-13', items: [
    'TV mode for a couch and remote: a TV menu, banner hub, remote test and learn mode, on-screen keyboard, game controllers, Tizen/webOS remotes and HDMI-CEC.',
    'Time machine scrubber strip with a Go to menu, guide program actions, shorts grouped in the guide, breaks drawn as a band, and call letters.',
    'SCHEDULE › ON AIR is an editable programming timeline with edit previews and an explanation of every layer.',
    'A media library with catalogue, review and smart channels; households, DVR and watching together; theme eras; a LAN control panel; and full undo/redo for every setting.',
  ] },
  { date: '2026-08-24', items: [
    'Unified the app typography around the original cable-guide face, with a separate readable face reserved for longer descriptions; fixed the downloaded-update notice so its copy and actions fit as a responsive card.',
    'Added five explicit update policies, including the new recommended pre-launch update flow, plus a two-step first-time setup that explains local-media privacy, autosave/backups, optional integrations, and the update choice.',
    'Channel Health can now relink a moved local media folder: it preserves the old relative layout, verifies the proposed replacement, previews unresolved files, and updates shared channel/schedule references as one undoable edit.',
    'Completed the feature audit: channel packages, Air Check, safe playback-order editing, guide-wide program search/reminders, backup comparison and pinned snapshots, per-channel broadcast identity, opt-in smart library sync, and redacted plugin diagnostics/support export.',
  ] },
  { date: '2026-08-19', items: [
    'Boot-time power-on animation (DISPLAY > PICTURE toggle, on by default) — the app now plays the same powering-on CRT flash the manual power button uses when it first lands on the TV screen, instead of cutting straight to live video. Wood-Grain Console, Late-Night UHF, and Digital Satellite each got their own period-appropriate version (sluggish tube warm-up, tearing signal, crisp digital snap).',
    'Fixed a real bug where an approved plugin\'s REVIEW & APPROVE PERMISSIONS button could keep showing (and the approval could silently be lost) after a restart — the approval write and the settings screen\'s own autosave were racing each other.',
    'PLUGINS tab: an approved plugin now shows a plain "Permissions approved" note instead of the approve button, with REVOKE PERMISSIONS and FULLY UNINSTALL actions next to it — uninstall opens its own themed confirm dialog since it permanently deletes the plugin\'s files.',
  ] },
  { date: '2026-08-17', items: [
    'Full undo/redo (Ctrl+Z / Ctrl+Shift+Z) for setup-screen edits, with toolbar buttons and a command palette (Ctrl+K) for jumping to any tab/sub-tab or running common actions.',
    'Keyboard-nav overhaul of the setup screen: arrow-key navigation between tabs/sub-tabs and between channel rows/interstitial cards, with Enter/Delete acting on the focused row.',
    'Drag video files straight from Explorer onto a channel row or the interstitials pool to add them, instead of only via CHOOSE/ADD FOLDER.',
    'App-wide QOL batch: save-state indicator, breadcrumb trail, session-resume for setup tabs, labeled backups, a migration notice, cross-channel search + NOW/NEXT dashboard, copy-channel-settings, drag-to-reorder channels, a combined health dashboard, and bulk bumper/ad preview.',
    'This HELP tab.',
  ] },
  { date: '2026-08-16', items: [
    '4 new theme eras — Wood-Grain Console (1978), Late-Night UHF (1988), Network Prime Time (1996), Digital Satellite (2001) — each with its own channel-change transition, idle screensaver, synthesized sound (tune/power SFX + ambient texture), guide-grid look, and CRT picture bias, not just a recolor.',
    'Fixed a Shopping Network modal that could survive a channel change; fixed the PPV order button showing the wrong price; fixed a clipped bulk-title input.',
    'Virtual Channels settings panel is now collapsible with a filter instead of one long scroll of 17 cards.',
    'New "STRIP RELEASE TAGS" bulk button cleans up scene-release-style filenames in the Titles editor.',
    'Live CRT-effect preview swatch on the DISPLAY tab.',
  ] },
  { date: '2026-08-09', items: [
    'Bulk-tag by folder/selection with tag autocomplete, rotating config backups with restore, PREVIEW/test-tune (with block picker + quick-jump buttons), channel health check, SMPTE test pattern for unconfigured channels, episode countdown bumper placeholder.',
    'Interstitials/ad-preset UI redesigned into collapsible cards; settings sub-tabs added across DISPLAY/PROGRAMMING/AUDIO & SYSTEM; setup screen widened to use most of the window.',
  ] },
  { date: '2026-08-05', items: [
    'Channel EDIT view unified into one tabbed panel (Folders/Schedule/Titles/Ads/Logo); per-channel calendar with color-coded days, conflict detection, and inline day-override editing; blocks unified onto one trigger schema (day-of-week or date-range, with daily/weekly advent-calendar modes); tagged-interstitials pool replacing the old separate commercial/station-ID/trivia systems; per-channel/per-block volume and content-vs-ad volume layers.',
  ] },
];

/**
 * 'off' also disables CHECK NOW — "never" means no update network requests,
 * including user-triggered ones. main-updater.js enforces the same rule.
 */
function refreshUpdateModeUI() {
  const strategy = (S.config.updates && S.config.updates.strategy) || 'startup-auto';
  if (checkUpdatesBtn) checkUpdatesBtn.disabled = strategy === 'off';
}

/**
 * Sets the update panel's status line.
 * @param {string} text The status text; '' clears it.
 */
function setUpdateStatus(text) {
  if (updateStatusLineEl) updateStatusLineEl.textContent = text;
}

/**
 * Bound once (renderHelpTab's helpTabRendered guard keeps this from
 * double-firing) — config.updates itself can still change afterward via
 * undo/import, same caveat as the rest of this once-rendered tab.
 */
function initUpdateSettingsPanel() {
  if (updateModeSelect) {
    updateModeSelect.value = (S.config.updates && S.config.updates.strategy) || 'startup-auto';
    updateModeSelect.addEventListener('change', () => {
      dispatch({ type: 'settings.set', path: ['updates', 'strategy'], value: updateModeSelect.value });
      refreshUpdateModeUI();
      setUpdateStatus('');
    });
  }
  refreshUpdateModeUI();

  if (checkUpdatesBtn) {
    checkUpdatesBtn.addEventListener('click', async () => {
      checkUpdatesBtn.disabled = true;
      const originalText = checkUpdatesBtn.textContent;
      checkUpdatesBtn.textContent = 'CHECKING…';
      try {
        const result = await window.api.checkForUpdates();
        if (result.status === 'dev-mode') {
          setUpdateStatus('Update checks only run in a packaged build — this is a dev copy running from source.');
        } else if (result.status === 'unsupported-platform') {
          setUpdateStatus('Automatic updates are Windows-only for now. Download new builds by hand on this system.');
        } else if (result.status === 'disabled') {
          setUpdateStatus('Update checks are turned off (UPDATE POLICY: NEVER, above).');
        } else if (result.status === 'downloading') {
          setUpdateStatus(`Update v${result.version} found — downloading now. You'll be notified once it's ready.`);
        } else if (result.status === 'up-to-date') {
          setUpdateStatus(`You're on the latest version (v${result.version}), checked just now.`);
        } else {
          setUpdateStatus(`Update check failed: ${result.message}`);
        }
      } catch (e) {
        setUpdateStatus(`Update check failed: ${e.message}`);
      } finally {
        checkUpdatesBtn.disabled = (S.config.updates && S.config.updates.strategy) === 'off';
        checkUpdatesBtn.textContent = originalText;
      }
    });
  }
}

// Month abbreviations for release dates.
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/**
 * Formats a release's ISO date as "Mon D, YYYY".
 * @param {?string} iso The ISO timestamp.
 * @returns {string} The formatted date, or '' when missing or invalid.
 */
function formatReleaseDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/**
 * Live GitHub Releases feed — fetched once per HELP-tab visit (main
 * process caches the actual HTTP call for an hour regardless, see
 * main-updater.js's RELEASE_NOTES_TTL_MS), so re-opening HELP later in the
 * same session still shows current data without hammering GitHub's API.
 * @returns {Promise<void>}
 */
async function renderReleaseNotes() {
  if (!helpReleaseNotesListEl) return;
  helpReleaseNotesListEl.textContent = 'Loading…';
  let releases;
  try {
    releases = await window.api.getReleaseNotes();
  } catch (e) {
    releases = [];
  }
  if (!releases || releases.length === 0) {
    helpReleaseNotesListEl.textContent = 'Couldn\'t reach GitHub for release notes right now — try again later.';
    return;
  }
  helpReleaseNotesListEl.innerHTML = '';
  releases.forEach((r) => {
    const entry = document.createElement('div');
    entry.className = 'help-changelog-entry';
    const date = document.createElement('div');
    date.className = 'help-changelog-date';
    date.textContent = `${r.name}${r.prerelease ? ' (pre-release)' : ''} — ${formatReleaseDate(r.publishedAt)}`;
    entry.appendChild(date);
    const body = document.createElement('div');
    // Release bodies are markdown but this is a plain-text panel, not a
    // markdown renderer — bullet lines still read fine as plain text
    // (GitHub's own convention, "- " per line), and escaping the rest
    // avoids trusting arbitrary release-note HTML/script content.
    body.className = 'help-release-body';
    body.textContent = r.body ? readableReleaseNotes(r.body) : 'No description.';
    entry.appendChild(body);
    helpReleaseNotesListEl.appendChild(entry);
  });
}

/**
 * Builds the HELP tab's content the first time it is opened; later calls do nothing.
 */
export function renderHelpTab() {
  if (helpTabRendered) return; // static content — no need to rebuild on every visit
  helpTabRendered = true;

  renderHelpGuide();

  if (helpVersionEl) {
    window.api.getAppVersion().then((v) => {
      if (v) helpVersionEl.textContent = `v${v}`;
    });
  }

  // Not exposed to the LAN viewer's browser-api-shim (nothing to install on
  // a read-only browser tab) — hide the whole panel rather than wire up
  // controls that would just error.
  if (!window.api.checkForUpdates) {
    if (updateSettingsPanelEl) updateSettingsPanelEl.classList.add('hidden');
  } else {
    initUpdateSettingsPanel();
  }

  if (!window.api.getReleaseNotes) {
    if (releaseNotesPanelEl) releaseNotesPanelEl.classList.add('hidden');
  } else {
    renderReleaseNotes();
  }

  if (helpShortcutsGridEl && hintBarEl) {
    helpShortcutsGridEl.innerHTML = '';
    Array.from(hintBarEl.children).filter((span) => span.dataset.hintMode !== 'tv').forEach((span) => {
      const item = document.createElement('div');
      item.className = 'help-shortcut-item';
      item.innerHTML = span.dataset.padOriginal ?? span.innerHTML; // the keys, not controller icons
      helpShortcutsGridEl.appendChild(item);
    });
  }

  if (helpChangelogListEl) {
    helpChangelogListEl.innerHTML = '';
    CHANGELOG.forEach((entry) => {
      const group = document.createElement('div');
      group.className = 'help-changelog-entry';
      const date = document.createElement('div');
      date.className = 'help-changelog-date';
      date.textContent = entry.date;
      group.appendChild(date);
      const list = document.createElement('ul');
      entry.items.forEach((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        list.appendChild(li);
      });
      group.appendChild(list);
      helpChangelogListEl.appendChild(group);
    });
  }
}
