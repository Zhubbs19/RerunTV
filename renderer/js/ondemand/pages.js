// The On Demand screens (docs/design/17): the On Demand Menu, shelves of
// titles, a title's information with Order / Resume / Restart, the order
// dialog, and My Rentals — the flow of a mid-2000s cable box's video on
// demand, over the viewer's own media library. Movies and TV Shows open on
// category folders, Premium Channels on each channel's titles (included, so
// free), a show's episodes come as a package too, and a paid title has a
// short preview with Order Now.
//
// Ordering records a rental on the profile (personal service, `rental.order`)
// and starts the title on the On Demand channel (ondemand/player.js). Stopping
// it comes back here, to that title's information.
import { S } from '../core/state.js';
import { escapeHtml } from '../core/util.js';
import { tuneToChannel } from '../playback/core.js';
import { currentProfile, personalCommand } from '../personal/state.js';
import {
  MENU_SHELVES, activeRentals, buildCatalog, formatLeft, formatLength, formatPrice, movieCategories, networkShelves, packageFor,
  rentalState, rowName, shelfGroups, shelfPreview, shelfTitles, showCategories,
} from './catalog.js';
import { openStackPage, renderInfo, renderList, renderMenu, setNote } from './page-kit.js';
import { onDemandEnabled, playOnDemand, setOnDemandMenuOpener } from './player.js';

/**
 * The On Demand settings with their defaults.
 * @returns {object} `{ rentalHours, showPrices, newReleaseDays, previewSeconds }`.
 */
function settings() {
  const od = (S.config && S.config.onDemand) || {};
  return {
    rentalHours: Number(od.rentalHours) || 24,
    showPrices: od.showPrices !== false,
    newReleaseDays: Number(od.newReleaseDays) || 30,
    previewSeconds: od.previewSeconds == null ? 60 : Math.max(0, Number(od.previewSeconds) || 0),
  };
}

// Real time, not viewNow(): a rental runs on the wall clock (docs/design/17 §2).
const wallNow = () => Date.now();

/**
 * Reads the media library and builds the catalogue for the current profile.
 * @returns {Promise<Array<object>>} The titles.
 * @throws {Error} When this device has no media library.
 */
async function loadCatalog() {
  if (!window.api || typeof window.api.libraryCall !== 'function') throw new Error('On Demand needs the media library, which this screen cannot reach.');
  const status = await window.api.libraryCall('status', {});
  if (!status || !status.ok || !status.result || !status.result.built) return [];
  const response = await window.api.libraryCall('getIndex', {});
  if (!response || !response.ok) throw new Error((response && response.error) || 'The media library did not answer.');
  const profile = currentProfile();
  return buildCatalog(response.result.items, {
    ...settings(), nowMs: wallNow(), restriction: profile ? profile.restriction : 'none', roots: response.result.roots || [],
  });
}

/**
 * The profile's rental for a title, if it is still running.
 * @param {string} itemId The library item id.
 * @returns {?object} The rental, or null.
 */
function rentalFor(itemId) {
  const rental = currentProfile()?.state?.rentals?.[itemId];
  return rental && rentalState(rental, wallNow()).rented ? rental : null;
}

/**
 * Where a title was stopped, in seconds.
 * @param {string} itemId The library item id.
 * @returns {number} Seconds in, or 0.
 */
function resumeAt(itemId) {
  const point = currentProfile()?.state?.resumePoints?.[`vod:${itemId}`];
  return point && !point.watched ? (point.positionMs || 0) / 1000 : 0;
}

/**
 * The tag at a title row's right edge: a check for a rental, NEW, or the price.
 * @param {object} title A title.
 * @returns {object} `{ tag, badge }`.
 */
function rowTag(title) {
  if (rentalFor(title.id)) return { tag: '✓', badge: false };
  if (title.isNew) return { tag: 'NEW', badge: true };
  return { tag: settings().showPrices ? formatPrice(title.priceCents) : '', badge: false };
}

/**
 * Puts a title in the header the way the boxes did: title, length and year with its rating, then price or rental time.
 * @param {object} stack The page stack.
 * @param {?object} title The focused title.
 */
function headerFor(stack, title) {
  if (!title) return;
  const rental = rentalFor(title.id);
  const left = rental ? `Rented · ${formatLeft(rental.expiresAt - wallNow())}` : (title.free ? 'Free' : formatPrice(title.priceCents));
  stack.page.header.setProgram({
    title: rowName(title),
    time: `${formatLength(title.durationS)}${title.year ? ` (${title.year})` : ''}${title.cast.length ? ` · ${title.cast.slice(0, 2).join(', ')}` : ''}`,
    channel: left,
    rating: title.rating,
  });
}

/**
 * Opens the On Demand screens.
 * @param {object} [opts] Where to start.
 * @param {string} [opts.infoFor] A library item id: open straight at that title's information.
 * @param {boolean} [opts.order=false] With `infoFor`, go straight to ordering it (Order Now in a preview).
 * @returns {?object} The page stack, or null when On Demand is off.
 */
export function openOnDemand({ infoFor = null, order: orderNow = false } = {}) {
  if (!onDemandEnabled()) return null;
  let catalog = null;
  let failure = null;
  const loading = loadCatalog().then((titles) => { catalog = titles; }, (e) => { failure = e.message; });

  // Draws a view once the catalogue is in, and a waiting line until then.
  const whenLoaded = (draw) => (body, stack) => {
    if (catalog) { draw(body, stack); return; }
    body.innerHTML = `<div class="vod-empty">${failure ? failure : 'Loading On Demand…'}</div>`;
    if (!failure) loading.then(() => { if (stack.page.el.isConnected) stack.refresh(); });
  };

  // The Cloud skin lays the menu out as its references do (docs/design/22 §4): the shelves as a
  // column on the left and, beside them, a row of posters from the focused shelf.
  const cloud = () => document.documentElement.dataset.guideLayout === 'cloud';
  let previewShelf = null;
  const paintPreview = (body, stack) => {
    const box = body.querySelector('.vod-shelf');
    if (!box || !previewShelf) return;
    if (!catalog) {
      box.innerHTML = `<div class="vod-shelf-title">${escapeHtml(previewShelf.label)}</div><div class="vod-empty">${failure ? escapeHtml(failure) : 'Loading On Demand…'}</div>`;
      if (!failure) loading.then(() => { if (body.isConnected) paintPreview(body, stack); });
      return;
    }
    const byId = new Map(catalog.map((t) => [t.id, t]));
    const rented = activeRentals(currentProfile()?.state?.rentals, wallNow()).map((r) => byId.get(r.itemId)).filter(Boolean);
    const titles = shelfPreview(catalog, previewShelf.id, { rented });
    box.innerHTML = `<div class="vod-shelf-title">${escapeHtml(previewShelf.label)}</div>
      <div class="vod-posters">${titles.map((t, i) => `<button type="button" class="vod-poster" data-index="${i}" tabindex="-1" title="${escapeHtml(rowName(t))}">${t.posterUrl
    ? `<img src="${escapeHtml(t.posterUrl)}" alt="">`
    : `<span class="vod-poster-name">${escapeHtml(rowName(t))}</span>`}</button>`).join('')}</div>
      ${titles.length ? '' : '<div class="vod-empty">Nothing here yet.</div>'}`;
    box.querySelectorAll('.vod-poster').forEach((el) => el.addEventListener('click', () => stack.push(infoView(titles[Number(el.dataset.index)]))));
  };
  const menuView = {
    kind: 'menu',
    render: (body, stack) => {
      renderMenu(body, MENU_SHELVES.map((shelf) => ({ label: shelf.label, run: () => openShelf(stack, shelf) })));
      if (cloud()) {
        const box = document.createElement('div');
        box.className = 'vod-shelf';
        body.appendChild(box);
        previewShelf = previewShelf || MENU_SHELVES[0];
        paintPreview(body, stack);
      }
    },
    onFocus: (i, stack) => {
      const shelf = MENU_SHELVES[i];
      if (!shelf) return;
      stack.page.header.setFocus({ where: 'On Demand Menu', name: shelf.label, help: shelf.help });
      if (cloud() && shelf !== previewShelf) {
        previewShelf = shelf;
        const body = stack.page.el.querySelector('.vod-view-menu');
        if (body) paintPreview(body, stack);
      }
    },
  };

  const openShelf = (stack, shelf) => {
    if (shelf.id === 'rentals') stack.push(rentalsView());
    else if (shelf.id === 'movies') stack.push(foldersView('On Demand Movies', () => movieCategories(catalog), (f) => titlesView(f.name, () => f.titles, ''), 'The library has no movies yet.'));
    else if (shelf.id === 'tv') stack.push(foldersView('On Demand TV Shows', () => showCategories(catalog), (f) => showsView(f), 'The library has no episodes yet.'));
    else if (shelf.id === 'categories') stack.push(foldersView('On Demand Categories', () => shelfGroups(catalog, 'categories'), (f) => titlesView(f.name, () => f.titles, ''), 'The library has no genres yet. Tag titles in LIBRARY › REVIEW.'));
    else if (shelf.id === 'premium') stack.push(foldersView('Premium Channels', () => networkShelves(catalog, S.config.channels).map((n) => ({ ...n, name: `${n.name} On Demand` })), (f) => titlesView(f.name, () => f.titles, '', false, f.name.replace(/ On Demand$/, '')), 'No channel plays titles from the library yet.'));
    else stack.push(titlesView(shelf.label === 'A-Z Listings' ? 'On Demand A-Z' : `On Demand ${shelf.label}`, () => shelfTitles(catalog, shelf.id), shelf.id === 'new' ? 'No titles were added to the library lately.' : 'Nothing here yet.'));
  };

  // Rows that open another level: categories, shows, networks.
  const foldersView = (heading, list, open, empty) => {
    let folders = [];
    const count = (f) => (f.shows ? f.shows.length : f.titles.length);
    const noun = (f) => (f.shows ? 'show' : 'title');
    return {
      kind: 'list',
      render: whenLoaded((body, stack) => {
        folders = list();
        renderList(body, {
          heading,
          rows: folders.map((f) => ({ text: f.name, tag: `(${count(f)})`, run: () => stack.push(open(f)) })),
          empty,
        }, stack);
      }),
      onFocus: (i, stack) => {
        const f = folders[i];
        if (f) stack.page.header.setFocus({ where: heading, name: f.name, help: `${count(f)} ${noun(f)}${count(f) === 1 ? '' : 's'}. Press OK to list them.` });
      },
    };
  };

  const showsView = (category) => foldersView(category.name, () => category.shows, (show) => titlesView(show.name, () => show.titles, '', true), 'No shows here.');

  const titlesView = (heading, list, empty, inShow = false, includedWith = null) => {
    let titles = [];
    return {
      kind: 'list',
      render: whenLoaded((body, stack) => {
        titles = list();
        renderList(body, {
          heading,
          side: `${titles.length} Title${titles.length === 1 ? '' : 's'}`,
          rows: titles.map((t) => ({ text: rowName(t, inShow), ...(includedWith ? { tag: 'Included', badge: false } : rowTag(t)), run: () => stack.push(infoView(t, includedWith)) })),
          empty,
        }, stack);
      }),
      onFocus: (i, stack) => headerFor(stack, titles[i]),
    };
  };

  const rentalsView = () => {
    let rows = [];
    return {
      kind: 'list',
      render: whenLoaded((body, stack) => {
        const byId = new Map(catalog.map((t) => [t.id, t]));
        rows = activeRentals(currentProfile()?.state?.rentals, wallNow()).filter((r) => byId.has(r.itemId)).map((r) => ({ rental: r, title: byId.get(r.itemId) }));
        renderList(body, {
          heading: 'On Demand My Rentals',
          rows: rows.map(({ rental, title }) => ({ text: rowName(title), tag: formatLeft(rental.leftMs), run: () => stack.push(infoView(title)) })),
          empty: 'You have no rentals. Order a title and it waits here until its rental runs out.',
        }, stack);
      }),
      onFocus: (i, stack) => headerFor(stack, rows[i] && rows[i].title),
    };
  };

  const play = (stack, title, fromS) => {
    stack.close();
    playOnDemand({
      key: `vod:${title.id}`, path: title.ref, title: rowName(title), source: 'On Demand', durationS: title.durationS, startS: fromS,
      // Stopping or reaching the end comes back to this title's information.
      onExit: (why) => { if (why !== 'away') openOnDemand({ infoFor: title.id }); },
    }, (number) => tuneToChannel(number));
  };

  // A preview: a stretch from a tenth of the way in, then back to the title (or on to ordering it).
  const preview = (stack, title) => {
    stack.close();
    playOnDemand({
      key: null, path: title.ref, title: rowName(title), source: 'Preview', durationS: title.durationS,
      startS: Math.floor(title.durationS / 10), preview: { lengthS: settings().previewSeconds },
      onExit: (why) => { if (why !== 'away') openOnDemand({ infoFor: title.id, order: why === 'order' }); },
    }, (number) => tuneToChannel(number));
  };

  // Rents titles (one, or a package's), then plays the one asked for.
  const rent = async (stack, body, title, { titles = [title], priceCents = title.priceCents, packageName = null } = {}) => {
    try {
      await personalCommand({
        type: 'rental.order', itemIds: titles.map((t) => t.id), titles: titles.map((t) => rowName(t)),
        hours: settings().rentalHours, priceCents, packageName,
      });
    } catch (e) {
      setNote(body, e.message);
      return;
    }
    play(stack, title, 0);
  };

  const order = async (stack, title, body) => {
    const pkg = packageFor(catalog || [], title);
    if (!pkg) {
      const choice = await stack.choose([
        { icon: 'buy', label: 'Order', value: 'order' },
        { icon: 'cancel', label: 'Don\'t order', value: null },
      ]);
      if (choice === 'order') rent(stack, body, title);
      return;
    }
    // The boxes' Package Notice: this title alone, the package, or a look at what is in it.
    const choice = await stack.choose([
      { icon: 'buy', label: `Order this program only (${formatPrice(title.priceCents)})`, value: 'one' },
      { icon: 'buy', label: `Order the package: ${pkg.titles.length} titles for ${formatPrice(pkg.priceCents)}`, value: 'package' },
      { icon: 'cancel', label: 'Don\'t order', value: null },
      { icon: 'list', label: 'Package information', value: 'info' },
    ], 'The program you have requested is also available as part of a package.');
    if (choice === 'one') rent(stack, body, title);
    else if (choice === 'package') rent(stack, body, title, { titles: pkg.titles, priceCents: pkg.priceCents, packageName: pkg.name });
    else if (choice === 'info') stack.push(packageView(pkg, title));
  };

  const packageView = (pkg, from) => {
    let titles = [];
    return {
      kind: 'list',
      render: whenLoaded((body, stack) => {
        titles = pkg.titles;
        renderList(body, {
          heading: pkg.name,
          side: `${titles.length} Titles · ${formatPrice(pkg.priceCents)}`,
          rows: [
            { text: `Order the whole package for ${formatPrice(pkg.priceCents)}`, tag: 'BUY', badge: true, run: async () => {
              const ok = await stack.choose([
                { icon: 'buy', label: 'Order', value: true },
                { icon: 'cancel', label: 'Don\'t order', value: null },
              ], `${pkg.titles.length} titles, ${settings().rentalHours} hours, for ${formatPrice(pkg.priceCents)}.`);
              if (ok) rent(stack, body, from, { titles: pkg.titles, priceCents: pkg.priceCents, packageName: pkg.name });
            } },
            ...titles.map((t) => ({ text: rowName(t, true), ...rowTag(t), run: () => stack.push(infoView(t)) })),
          ],
        }, stack);
      }),
      onFocus: (i, stack) => {
        if (i === 0) stack.page.header.setFocus({ where: 'Package Information', name: pkg.name, help: `Rents all ${pkg.titles.length} titles for ${formatPrice(pkg.priceCents)}.` });
        else headerFor(stack, titles[i - 1]);
      },
    };
  };

  const infoView = (title, includedWith = null) => ({
    kind: 'info',
    render: (body, stack) => {
      const rental = rentalFor(title.id);
      const at = resumeAt(title.id);
      const canWatch = rental || title.free || includedWith;
      const actions = [{ icon: 'back', label: 'Go back to the previous screen', run: () => stack.pop() }];
      if (canWatch && at > 0) actions.push({ icon: 'play', label: 'Resume where you left off', run: () => play(stack, title, at) });
      if (canWatch) actions.push({ icon: at > 0 ? 'start' : 'play', label: at > 0 ? 'Restart from the beginning' : 'Watch this title', run: () => play(stack, title, 0) });
      else {
        actions.push({ icon: 'buy', label: `Order this title for ${formatPrice(title.priceCents)}`, run: () => order(stack, title, body) });
        if (settings().previewSeconds > 0) actions.push({ icon: 'preview', label: 'Watch a preview', run: () => preview(stack, title) });
      }
      const expires = rental ? new Date(rental.expiresAt) : null;
      const pkg = canWatch ? null : packageFor(catalog || [], title);
      let first = `Rental period: ${settings().rentalHours} hours`;
      if (expires) first = `Available Until: ${expires.toLocaleDateString()} ${expires.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (${formatLeft(rental.expiresAt - wallNow())})`;
      else if (includedWith) first = `Included with ${includedWith}`;
      else if (title.free) first = 'Free On Demand';
      renderInfo(body, {
        lines: [
          first,
          pkg ? `Also part of a package: ${pkg.name}, ${pkg.titles.length} titles for ${formatPrice(pkg.priceCents)}` : '',
          title.cast.length ? title.cast.join(', ') : '',
          title.description,
        ],
        actions,
      });
      headerFor(stack, title);
      if (orderNow && title.id === infoFor && !canWatch) {
        orderNow = false;
        order(stack, title, body);
      }
    },
    onFocus: (i, stack) => headerFor(stack, title),
  });

  const stack = openStackPage({ name: 'ondemand', art: true, root: menuView });
  if (infoFor) {
    loading.then(() => {
      const title = catalog && catalog.find((t) => t.id === infoFor);
      if (title && stack.page.el.isConnected) stack.push(infoView(title));
    });
  }
  return stack;
}

setOnDemandMenuOpener(() => openOnDemand());
