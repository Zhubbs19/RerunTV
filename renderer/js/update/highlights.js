// "New things to try": a short, hand-kept list of what recent versions added
// that you would not stumble on, each with a TAKE ME THERE button that opens
// the right settings page and flashes the setting. Shown under the post-update
// card and in HELP › WHAT'S NEW. Edit this list when a version ships something
// worth pointing at; `setting` is a .setting-row data-setting value (optional).
// `since` is the version that shipped it: the post-update card shows only the
// highlights newer than the version you updated from (none, no section), and
// HELP shows them all. An entry without `since` is never shown as new.



export const HIGHLIGHTS = [
  { id: 'dvr-status-bar', title: 'The DVR status bar is back', text: 'On Classic and HD the time machine shows the guide’s own status bar: a green bar for what has aired, where you are and ▶ LIVE. Switch it off here.', tab: 'guidetm', subtab: 'timemachine', setting: 'tm-dvr-status-bar', since: '0.2.0-beta.59' },
  { id: 'import-recordings', title: 'Tapes with their ads, imported whole', text: 'IMPORT splits a recording into its shows, ads and bumpers without cutting it, remembers each ad and station for the next tape, and can air the tape as recorded or with fresh ads.', tab: 'library', subtab: 'libraryimport', since: '0.2.0-beta.53' },
  { id: 'marks-editor', title: 'One editor for every cut and mark', text: 'A recording’s pieces, the Video Splicer (now IMPORT › RECORDINGS), teaching a show and checking marks in REVIEW share one timeline editor. Everything that reads your media is listed in JOBS.', tab: 'library', subtab: 'librarysplicer', since: '0.2.0-beta.53' },
  { id: 'media-import', title: 'Import a folder in one go', text: 'IMPORT sorts a folder into series, movies and ads, finds what needs tidying, fills the ad pool and suggests channels, and learns each show’s sound to recognise its next files.', tab: 'library', subtab: 'libraryimport', since: '0.2.0-beta.52' },
  { id: 'formats', title: 'Formats: breaks laid out like a real station', text: 'Pick a slot type (a 90s sitcom, a 70s drama hour, a cable rerun…) and its breaks, cold open and station ID follow the era. Breaks are filled to the second from your ads.', tab: 'programming', subtab: 'formats', since: '0.2.0-beta.52' },
  { id: 'intros-credits', title: 'Intros and credits, found and cut to fit', text: 'Comparing a series’ episodes finds each one’s title sequence, credits and logo cards, so a fitted slot can shorten the theme or cut the recap the way syndication did. Uncertain finds wait in LIBRARY › REVIEW.', tab: 'programming', subtab: 'fit', since: '0.2.0-beta.52' },
  { id: 'generated-station-ids', title: 'Station IDs made for every channel', text: 'A channel with no station ID of its own gets one made in a style you pick, with generated bumpers and network promos if you like. Choose the look here, or give a channel or block its own.', tab: 'programming', subtab: 'stationbreaks', since: '0.2.0-beta.51' },
  { id: 'own-break-settings', title: 'Every channel and block its own way', text: 'Almost every break setting can now be set per channel or per schedule block, and a line on each Breaks page lists the ones that differ.', tab: 'programming', subtab: 'presets', since: '0.2.0-beta.51' },
  { id: 'play-order', title: 'Shuffle, rotate, start over each day', text: 'A channel’s CONTENT › ORDER card plays its shows shuffled, in rotation or season by season, and can start the lineup over every morning.', tab: 'channels', since: '0.2.0-beta.51' },
  { id: 'on-demand', title: 'Rent movies and shows On Demand', text: 'Browse your library by category, order a title and watch it whenever you like, with pause, Resume and My Rentals. The DVR has its own screens too. Choose the rental period, prices and previews here.', tab: 'guidetm', subtab: 'guidegrid', setting: 'ondemand-enabled', since: '0.2.0-beta.50' },
  { id: 'desk-setup', title: 'Set up at your desk while the TV plays', text: 'Setup on the desk monitor opens setup in its own window on your computer’s screen, and your changes show up on the TV as you make them. Switch it on here.', tab: 'display', subtab: 'screen', setting: 'desk-setup-enabled', since: '0.2.0-beta.48' },
  { id: 'couch-go-to', title: 'Go to any day with a remote', text: 'With a remote or controller, the time machine’s PICK A DATE is a page of rows: the day, the hour, the show and the channel. ◀ ▶ change them, OK goes.', tab: 'guidetm', subtab: 'timemachine', since: '0.2.0-beta.48' },
  { id: 'couch-setup', title: 'Set up from the couch', text: 'Channel Setup and a new file and folder picker work with your phone remote, a game controller or a TV remote through a USB IR receiver. Choose when the new picker opens here.', tab: 'audio', subtab: 'device', setting: 'file-picker', since: '0.2.0-beta.44' },
  { id: 'title-details', title: 'Set where the credits start', text: 'Each title’s DETAILS button on CONTENT › TITLES holds its description, rating, warnings and badges, and where its end credits start, typed as a time like 21:35.', tab: 'channels', since: '0.2.0-beta.42' },
  { id: 'photo-slideshows', title: 'Photo slideshows, with music', text: 'Add a folder of photos to any channel with + ADD PHOTOS: it airs as one slideshow program, with background music you can shuffle and set the volume of.', tab: 'channels', since: '0.2.0-beta.40' },
  { id: 'pause-for-breaks', title: 'Shows pause for their breaks', text: 'A show stops for its commercials and picks up where it left off, so the guide, tuning in and the time machine all agree. Press \\ in the time machine to jump to the end of a break.', tab: 'programming', subtab: 'presets', setting: 'commercials-pause-for-breaks', since: '0.2.0-beta.27' },
  { id: 'settings-homes', title: 'Setup, reorganised', text: 'BREAKS, ON SCREEN and a new GUIDE & TIME MACHINE section give each setting one home, with new ones for standby, the sleep timer, PIN relock and the time machine.', tab: 'guidetm', subtab: 'timemachine', since: '0.2.0-beta.27' },
  { id: 'remote-buttons', title: 'Your remote, your buttons', text: 'In TV mode, choose what ◀, ▶, OK, Back and the colour buttons do on live TV.', tab: 'audio', subtab: 'keys' },
  { id: 'found-credits', title: 'Credits squeezed on cue', text: 'Sped-up end credits start where each film’s credits really begin. FIND FADES now finds them too.', tab: 'programming', subtab: 'credits', setting: 'commercials-found-credits' },
  { id: 'act-breaks', title: 'Breaks at the real act breaks', text: 'Line mid-show ad breaks up with the fades to black where a show was originally cut for commercials.', tab: 'programming', subtab: 'presets', setting: 'commercials-snap-fades' },
  { id: 'tvmaze', title: 'Episode details from TVmaze', text: 'A TVMAZE button on each TITLES row fills in episode titles, synopses and when they first aired, with no account or key. Turn it on under Plug-ins.', tab: 'plugins', subtab: 'installed' },
  { id: 'file-details', title: 'Details from your own files', text: 'Fill in episode titles, descriptions and ratings from .nfo files and tags in your media, for every channel at once or as new files arrive.', tab: 'library', subtab: 'librarysync', setting: 'local-meta-fill' },
  { id: 'cable-guide-layout', title: 'A cable-box layout, in two skins', text: 'Pick the HD or Classic skin under Theme for a guide, banner, menus and setup modelled on a mid-2000s cable box.', tab: 'guide', subtab: 'guidetheme' },
  { id: 'search-by-show', title: 'Search lists each show once', text: 'On the HD and Classic skins, Search shows every matching show with how often it airs, and OK lists its airings. You can switch back to every airing in a row.', tab: 'guidetm', subtab: 'guidegrid', setting: 'search-group-by-title' },
  { id: 'layout-editor', title: 'A rebuilt on-screen layout editor', text: 'Press O while watching to drag the logo and every card over the real picture, with snapping, undo and a clean view (H).', tab: 'guide', subtab: 'logo' },
  { id: 'simple-advanced', title: 'Simple and Advanced settings', text: 'Simple shows the everyday controls; switch to Advanced in the sidebar for everything. Search finds both.', tab: 'channels' },
  { id: 'splicer', title: 'Cut and combine recordings', text: 'The Video Splicer is built in: split a recording into episodes, ads and bumpers, then join clips.', tab: 'library', subtab: 'librarysplicer' },
  { id: 'second-screen', title: 'TV on a second screen', text: 'Pick the screen and speakers RerunTV uses, with TV mode, screen edges and volume levelling per file.', tab: 'display', subtab: 'screen' },
  { id: 'keys', title: 'Choose your own keys', text: 'Reassign the shortcuts for live TV, with the hint bar following.', tab: 'audio', subtab: 'keys' },
  { id: 'reset', title: 'Reset a settings panel', text: 'Every busy panel ends with a button that puts it back to its defaults, and Undo brings your choices back.', tab: 'audio', subtab: 'keys', setting: 'startup-channel' },
  { id: 'settings-bundle', title: 'Carry your settings to another machine', text: 'Export just your look and options, with no channels, and import them elsewhere.', tab: 'audio', subtab: 'backups' },
  { id: 'logo-size', title: 'Logo bug sizing that fits any screen', text: 'One default size, scaled to 1080p or 4K automatically, anchored to the picture so it never sits on black bars.', tab: 'guide', subtab: 'logo', setting: 'logo-default-size' },
  { id: 'bars', title: 'Remove baked-in black bars', text: 'Finds letterbox bars inside the video itself and frames just the picture.', tab: 'display', subtab: 'picture', setting: 'aspect-bars' },
  { id: 'guide-columns', title: 'Guide columns of 15, 30 or 60 minutes', text: 'Shorter columns suit short shows and music videos.', tab: 'guidetm', subtab: 'guidegrid', setting: 'guide-slot-minutes' },
  { id: 'volume', title: 'Volume that remembers and fades', text: 'Each channel can keep its own volume, new channels fade in, and the sleep timer fades out.', tab: 'display', subtab: 'sound', setting: 'remember-channel-volume' },
  { id: 'recent', title: 'Recent channels and start over', text: 'Shift+Backspace lists the last channels you watched; J restarts the show on screen.', tab: 'help', subtab: 'shortcuts' },
  { id: 'cabinet', title: 'The music cabinet', text: 'On the music channel press OK, then CABINET: a CD rack or record crate of every album, with covers, favourites and search by artist.', tab: 'plugins', subtab: 'installed' },
  { id: 'leveler-consistent', title: 'A steadier volume leveler', text: 'CONSISTENT brings every show and ad down to one level, cuts loud ads deeper, and holds a file back until it has been measured.', tab: 'display', subtab: 'sound', setting: 'audio-leveler' },
  { id: 'pc-shutdown', title: 'Shut down the PC from the couch', text: 'Switch it on under SYSTEM › POWER: SHUT DOWN PC joins the TV menu and the companion remote, with a 20-second countdown you can cancel, and power-off can take the PC down with it.', tab: 'audio', subtab: 'system', setting: 'pc-shutdown-enabled' },
  { id: 'presets', title: 'Channel presets', text: 'Build a whole channel from a preset such as MUSIC VIDEOS or CHRISTMAS TV, or make your own: what plays, when, and which ads, with no file paths.', tab: 'library', subtab: 'librarypresets' },
  { id: 'plugin-permissions', title: 'Plugin permissions in plain words', text: 'Each plugin’s page says what it can reach, which sites it connects to, and what it has done since start. Plugins you install yourself now work too.', tab: 'plugins', subtab: 'installed' },
];

/**
 * Opens the page a highlight points at. `showSetup` brings the setup screen up
 * first when the TV is showing.
 * @param {object} highlight A HIGHLIGHTS entry (`tab`, optional `subtab` and `setting`).
 * @param {Function} [showSetup] Shows the setup screen; awaited when given.
 * @returns {Promise<void>} Resolves once the tabs are switched (the row flash follows a frame later).
 */
export async function goToHighlight(highlight, showSetup) {
  if (typeof showSetup === 'function') await showSetup();
  document.querySelector(`.setup-tab-btn[data-tab="${highlight.tab}"]`)?.click();
  if (highlight.subtab) {
    document.querySelector(`.setup-tab-panel[data-tab-panel="${highlight.tab}"] .setup-subtab-btn[data-subtab="${highlight.subtab}"]`)?.click();
  }
  if (!highlight.setting) return;
  requestAnimationFrame(() => {
    const row = document.querySelector(`.setting-row[data-setting="${highlight.setting}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.remove('search-target-flash');
    void row.offsetWidth;
    row.classList.add('search-target-flash');
    setTimeout(() => row.classList.remove('search-target-flash'), 1400);
  });
}

/**
 * Fills `container` with the list. onGo runs before navigating (the post-update
 * card closes itself there).
 * @param {HTMLElement} container Where the rows go; its contents are replaced.
 * @param {object} [opts] Hooks.
 * @param {(highlight: object) => *} [opts.onGo] Called (and awaited) before navigating.
 * @param {Function} [opts.showSetup] Passed to goToHighlight.
 * @param {Array<object>} [opts.items=HIGHLIGHTS] Which highlights to list.
 * @returns {number} How many rows were added.
 */
export function renderHighlights(container, { onGo, showSetup, items = HIGHLIGHTS } = {}) {
  container.innerHTML = '';
  items.forEach((highlight) => {
    const row = document.createElement('div');
    row.className = 'highlight-row';
    const text = document.createElement('div');
    text.className = 'highlight-text';
    const title = document.createElement('strong');
    title.textContent = highlight.title;
    const body = document.createElement('span');
    body.textContent = highlight.text;
    text.append(title, body);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = 'Take Me There';
    button.addEventListener('click', async () => {
      if (onGo) await onGo(highlight);
      await goToHighlight(highlight, showSetup);
    });
    row.append(text, button);
    container.appendChild(row);
  });
  return items.length;
}
