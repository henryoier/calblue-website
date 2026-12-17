// The gallery's albums from the club's database: the albums photographers add in the members
// app. They are read when a page is opened, so a published album is in the gallery at once.
//
// The 19 albums of before are written into the pages themselves. A page that cannot reach the
// database shows what it always showed: nothing here is needed for them, except to follow a
// photo that an admin removed.
//
// On the gallery page an album stands where the albums of its competition stand: each section of
// the page names the competitions it holds. A competition the page has no section for gets a
// section of its own, named after it. An album that names no competition stands in a first
// section, "Latest albums".
//
// Every piece of text is set as text. Nothing the database says is written as markup.
(function (root) {
  'use strict';

  const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MOST_PHOTOS = 9999;
  const GENERIC_PAGE = 'gallery-album.html';
  const whole = (value, most) => Number.isInteger(value) && value >= 1 && value <= most;
  const plain = (text) => String(text).toLowerCase().replace(/\s+/g, ' ').trim();
  const line = (value, most) => typeof value === 'string' && value.length >= 1 && value.length <= most
    && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
  const problem = (code) => { const error = new Error(code); error.code = code; return error; };

  /** "2026-12-06" as the site writes a day: "December 6, 2026". "" when it is not a day. */
  function dayText(day) {
    const found = typeof day === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
    if (!found) return '';
    const year = Number(found[1]);
    const month = Number(found[2]);
    const date = Number(found[3]);
    const real = new Date(Date.UTC(year, month - 1, date));
    if (real.getUTCFullYear() !== year || real.getUTCMonth() !== month - 1 || real.getUTCDate() !== date) return '';
    return `${MONTHS[month - 1]} ${date}, ${year}`;
  }

  /** Where a photo is kept in the media bucket: "gallery/<slug>/thumb/007.jpg". "" when it is not a photo. */
  function photoPath(slug, number, kind) {
    if (!line(slug, 80) || !SLUG.test(slug) || !whole(number, MOST_PHOTOS) || (kind !== 'thumb' && kind !== 'full')) return '';
    return `gallery/${slug}/${kind}/${String(number).padStart(3, '0')}.jpg`;
  }

  /** "1 photo", "12 photos", "1,327 photos". */
  const countText = (photos) => (photos === 1 ? '1 photo' : `${photos.toLocaleString('en-US')} photos`);

  /** An album's own address: the page that was built for it, or the page that shows any album. */
  function albumAddress(slug, pages) {
    const built = pages && typeof pages.get === 'function' ? pages.get(slug) : '';
    return built || `${GENERIC_PAGE}?album=${encodeURIComponent(slug)}`;
  }

  /**
   * One published album as the database gives it to everyone, read strictly:
   * { slug, title, competition, playedOn, day, photos, cover, legacy, credit }. `competition` and
   * `credit` are "" when there is none. Null when anything is not as expected.
   */
  function cleanAlbum(source) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
    const day = dayText(source.played_on);
    const noCompetition = source.competition === null || source.competition === undefined;
    const noCredit = source.credit === null || source.credit === undefined;
    if (!line(source.slug, 80) || !SLUG.test(source.slug) || !line(source.title, 120) || !day
        || !(noCompetition || line(source.competition, 120)) || typeof source.legacy !== 'boolean'
        || !whole(source.photos, MOST_PHOTOS) || !whole(source.cover, MOST_PHOTOS)
        || !(noCredit || line(source.credit, 2000))) return null;
    return { slug: source.slug, title: source.title, competition: noCompetition ? '' : source.competition, playedOn: source.played_on,
      day, photos: source.photos, cover: source.cover, legacy: source.legacy, credit: noCredit ? '' : source.credit };
  }

  /** The published albums, in the database's order: the latest first. Null when the answer is not that. */
  function cleanList(data) {
    if (!Array.isArray(data) || data.length > 2000) return null;
    const albums = data.map(cleanAlbum);
    if (albums.includes(null) || new Set(albums.map((album) => album.slug)).size !== albums.length) return null;
    return albums;
  }

  /** One album with the numbers of its photos, in order. Null when the answer is not that. */
  function cleanOpened(data) {
    const album = cleanAlbum(data);
    const numbers = album && Array.isArray(data.numbers) ? data.numbers : null;
    if (!numbers || numbers.length !== album.photos || !numbers.includes(album.cover)
        || !numbers.every((number, index) => whole(number, MOST_PHOTOS) && (index === 0 || number > numbers[index - 1]))) return null;
    return { ...album, numbers: [...numbers] };
  }

  /**
   * Ask the database as a visitor. Answers null for an album that is not published: the database
   * refuses that question with "gallery_not_found" (or "gallery_invalid" for what is no folder's
   * name). Fails with code "offline" (no answer) or "refused" (any other refusal).
   */
  async function ask(api, name, parameters) {
    let response;
    try {
      response = await root.fetch(`${api.url}/rest/v1/rpc/${name}`, { method: 'POST',
        headers: { apikey: api.key, Authorization: `Bearer ${api.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(parameters) });
    } catch (error) {
      throw problem('offline');
    }
    let data;
    try { data = await response.json(); } catch (error) { throw problem('refused'); }
    if (response.ok) return data;
    const missing = data && typeof data === 'object' && ((data.code === 'P0001' && data.message === 'gallery_not_found')
      || (data.code === '22023' && data.message === 'gallery_invalid'));
    if (missing) return null;
    throw problem('refused');
  }

  const make = (documentRef, tag, className, text) => {
    const made = documentRef.createElement(tag);
    if (className) made.className = className;
    if (text !== undefined) made.textContent = text;
    return made;
  };
  // "Photos by" and the names, as two pieces: the names are the people's own and stay as written.
  function creditLine(documentRef, credit, className) {
    const lineElement = make(documentRef, 'span', className);
    const names = make(documentRef, 'span', '', credit);
    names.setAttribute('translate', 'no');
    lineElement.append(make(documentRef, 'span', '', 'Photos by'), ' ', names);
    return lineElement;
  }

  /**
   * An album's card for the gallery page, built as the page's own cards are written. `own` is the
   * competition the card's section is named after: a card there does not name it again.
   */
  function albumCard(documentRef, album, base, href, own) {
    const card = make(documentRef, 'a', 'album-card');
    card.setAttribute('href', href);
    card.dataset.albumSlug = album.slug;
    const image = documentRef.createElement('img');
    image.setAttribute('src', `${base}/${photoPath(album.slug, album.cover, 'thumb')}`);
    image.setAttribute('alt', album.title);
    image.setAttribute('loading', 'lazy');
    const copy = make(documentRef, 'div', 'album-card-copy');
    const title = make(documentRef, 'h3', '', album.title);
    title.setAttribute('translate', 'no');
    const meta = make(documentRef, 'span', 'album-card-meta');
    meta.append(make(documentRef, 'span', '', countText(album.photos)),
      album.credit ? creditLine(documentRef, album.credit, 'album-card-credit') : make(documentRef, 'span', '', 'Complete album →'));
    const competition = own && plain(own) === plain(album.competition) ? '' : album.competition;
    copy.append(make(documentRef, 'span', '', [album.day, competition].filter(Boolean).join(' • ')), title, meta);
    card.append(image, copy);
    return card;
  }

  /**
   * The section of the gallery page that holds a competition's albums, or null. A section names
   * the competitions it holds: data-gallery-competitions="2026 SWPL Pacific Premier League|Abronzino Cup*".
   * The first name is the section's own. A name that ends with * holds every competition that
   * begins so. Capitals and spacing make no difference.
   */
  function sectionOf(sections, competition) {
    const wanted = plain(competition || '');
    if (!wanted) return null;
    const holds = (name) => {
      if (!name.endsWith('*')) return name !== '' && wanted === name;
      const beginning = name.slice(0, -1).trim();
      return beginning !== '' && wanted.startsWith(beginning);
    };
    return sections.find((section) => (section.dataset.galleryCompetitions || '').split('|').map(plain).some(holds)) || null;
  }

  /**
   * One section with the albums photographers added to its competition. Each stands among the
   * section's own albums by its day, the latest first, and the section's count follows. Cards
   * that were drawn before are taken away first. `days` are the days of every album the database
   * listed, by folder: a card of the page's own leads to "gallery-<folder>.html".
   */
  function placeIn(documentRef, section, albums, days, base, pages) {
    const list = section.querySelector('.album-list');
    if (!list) return;
    const drawn = [...list.querySelectorAll('.album-card[data-album-slug]')];
    if (!drawn.length && !albums.length) return;   // nothing to take away and nothing to add: the section is as it is written
    drawn.forEach((card) => card.remove());
    const own = [...list.querySelectorAll('.album-card')];
    const named = (section.dataset.galleryCompetitions || '').split('|')[0];
    const dayOf = (card) => {
      if (card.dataset.albumSlug) return days.get(card.dataset.albumSlug) || '';
      const found = /^gallery-([a-z0-9-]+)\.html$/.exec(card.getAttribute('href') || '');
      return (found && days.get(found[1])) || '';
    };
    // The latest first; two albums of one day stay in the database's order.
    for (const album of [...albums].sort((a, b) => (a.playedOn < b.playedOn ? 1 : a.playedOn > b.playedOn ? -1 : 0))) {
      const older = [...list.querySelectorAll('.album-card')].find((card) => dayOf(card) < album.playedOn);
      list.insertBefore(albumCard(documentRef, album, base, albumAddress(album.slug, pages), named), older && older.parentNode === list ? older : null);
    }
    // "7 match albums • 1,525 photos": the section's own albums, as their cards count them, and those added.
    const count = section.querySelector('.gallery-category-meta span');
    if (!count) return;
    const digits = (card) => Number(((card.querySelector('.album-card-meta span') || {}).textContent || '').replace(/[^\d]/g, '')) || 0;
    const photos = own.reduce((sum, card) => sum + digits(card), 0) + albums.reduce((sum, album) => sum + album.photos, 0);
    const total = own.length + albums.length;
    const text = `${total === 1 ? '1 match album' : `${total} match albums`} • ${countText(photos)}`;
    if (count.textContent !== text) count.textContent = text;
  }

  /**
   * The sections of the competitions the page has none for: each named after its competition, as
   * it was typed, above the page's own sections, the competition of the latest album first.
   * `groups` are [{ name, albums }]. A section that was drawn or built before is used again; one
   * whose competition has no album any more is taken away. Returns the sections.
   */
  function showFresh(documentRef, first, groups, days, base, pages) {
    const nav = documentRef.querySelector('.gallery-category-nav');
    const before = new Map();
    for (const section of documentRef.querySelectorAll('[data-gallery-added]')) before.set(plain(section.dataset.galleryCompetitions || ''), section);
    if (nav) for (const link of nav.querySelectorAll('[data-gallery-added-link]')) link.remove();
    const own = nav ? nav.querySelector('a:not([data-gallery-latest-link])') : null;
    const sections = groups.map((group) => {
      const key = plain(group.name);
      let section = before.get(key);
      before.delete(key);
      if (!section) {
        // Its id: the name's letters and digits, and nothing else of what was typed.
        const word = key.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'competition';
        let id = `added-${word}`;
        for (let more = 2; documentRef.getElementById(id); more += 1) id = `added-${word}-${more}`;
        section = make(documentRef, 'section', 'gallery-category');
        section.id = id;
        section.dataset.galleryAdded = '';
        section.dataset.galleryCompetitions = group.name;
        section.setAttribute('aria-labelledby', `${id}-heading`);
        const heading = make(documentRef, 'div', 'gallery-category-heading');
        const names = make(documentRef, 'div');
        const title = make(documentRef, 'h3', '', group.name);
        title.id = `${id}-heading`;
        names.append(make(documentRef, 'p', '', 'Competition'), title);
        const meta = make(documentRef, 'div', 'gallery-category-meta');
        meta.append(make(documentRef, 'span'));
        heading.append(names, meta);
        section.append(heading, make(documentRef, 'div', 'album-list'));
      }
      first.parentNode.insertBefore(section, first);   // each before the page's own first section: so they stand in this order
      if (nav) {
        const link = make(documentRef, 'a');
        link.setAttribute('href', `#${section.id}`);
        link.dataset.galleryAddedLink = '';
        link.append(make(documentRef, 'span', '', 'Competition'), make(documentRef, 'strong', '', group.name));
        nav.insertBefore(link, own);
      }
      placeIn(documentRef, section, group.albums, days, base, pages);
      return section;
    });
    before.forEach((section) => section.remove());
    return sections;
  }

  /**
   * The gallery page: an album a photographer added stands in the section of its competition.
   * A competition the page has no section for gets one, named after it, above the page's own.
   * An album that names no competition stands in a first section, "Latest albums". Returns
   * { latest, placed, added }: how many albums stand in "Latest albums", how many in the section
   * of their competition, and how many sections were made for competitions.
   */
  function showAdded(documentRef, albums, base) {
    const sections = [...documentRef.querySelectorAll('.gallery-category:not([data-gallery-latest]):not([data-gallery-added])')];
    if (!sections.length || !sections[0].parentNode) return { latest: 0, placed: 0, added: 0 };
    const added = albums.filter((album) => !album.legacy);
    // A page that was built for an album is where its card leads: noted before any card is taken away.
    const pages = new Map();
    for (const card of documentRef.querySelectorAll('.gallery-category .album-card[data-album-slug]')) {
      const href = card.getAttribute('href') || '';
      if (/^gallery-[a-z0-9-]+\.html$/.test(href) && href !== GENERIC_PAGE) pages.set(card.dataset.albumSlug, href);
    }
    const days = new Map(albums.map((album) => [album.slug, album.playedOn]));
    const held = new Map(sections.map((section) => [section, []]));
    const fresh = new Map();   // a competition the page has no section for: its name, plainly -> { name, albums }
    const loose = [];
    for (const album of added) {
      const section = sectionOf(sections, album.competition);
      const key = plain(album.competition);
      if (section && section.querySelector('.album-list')) held.get(section).push(album);
      else if (!key) loose.push(album);
      else if (fresh.has(key)) fresh.get(key).albums.push(album);
      else fresh.set(key, { name: album.competition, albums: [album] });
    }
    sections.forEach((section) => placeIn(documentRef, section, held.get(section), days, base, pages));
    const made = showFresh(documentRef, sections[0], [...fresh.values()], days, base, pages);
    const result = { latest: showLatest(documentRef, made[0] || sections[0], loose, base, pages), placed: added.length - loose.length, added: made.length };
    // Re-index only after the complete set has been reconciled, including removals.
    documentRef.dispatchEvent(new CustomEvent('calblue:albums', { detail: days }));
    return result;
  }

  /**
   * The first section, "Latest albums": the albums photographers added that name no competition,
   * the latest first. With none, the section is not there. Returns how many it shows.
   */
  function showLatest(documentRef, first, added, base, pages) {
    let section = documentRef.querySelector('[data-gallery-latest]');
    const nav = documentRef.querySelector('.gallery-category-nav');
    let link = nav ? nav.querySelector('[data-gallery-latest-link]') : null;
    if (!added.length) {
      if (section) section.remove();
      if (link) link.remove();
      return 0;
    }
    if (!section) {
      section = make(documentRef, 'section', 'gallery-category');
      section.id = 'latest-albums';
      section.dataset.galleryLatest = '';
      section.setAttribute('aria-labelledby', 'latest-albums-heading');
      const heading = make(documentRef, 'div', 'gallery-category-heading');
      const names = make(documentRef, 'div');
      const title = make(documentRef, 'h3', '', 'Latest albums');
      title.id = 'latest-albums-heading';
      names.append(make(documentRef, 'p', '', 'New'), title);
      const meta = make(documentRef, 'div', 'gallery-category-meta');
      meta.append(make(documentRef, 'span'));
      heading.append(names, meta);
      section.append(heading, make(documentRef, 'div', 'album-list'));
      first.parentNode.insertBefore(section, first);
    }
    if (nav && !link) {
      link = make(documentRef, 'a');
      link.setAttribute('href', '#latest-albums');
      link.dataset.galleryLatestLink = '';
      link.append(make(documentRef, 'span', '', 'New'), make(documentRef, 'strong', '', 'Latest albums'));
      nav.insertBefore(link, nav.firstChild);
    }
    const total = added.reduce((sum, album) => sum + album.photos, 0);
    const count = section.querySelector('.gallery-category-meta span');
    if (count) count.textContent = `${added.length === 1 ? '1 album' : `${added.length} albums`} • ${countText(total)}`;
    section.querySelector('.album-list').replaceChildren(...added.map((album) => albumCard(documentRef, album, base, albumAddress(album.slug, pages))));
    return added.length;
  }

  /** One photo of an album's page: a button that opens it larger, as album.js writes them. */
  function photoButton(documentRef, album, base, number, position) {
    const total = album.numbers.length;
    const padded = String(number).padStart(3, '0');
    const alt = `${album.title}, ${album.competition ? `${album.competition} ` : ''}photo ${position} of ${total}`;   // as album.js writes it
    const button = make(documentRef, 'button', 'album-photo');
    button.type = 'button';
    button.dataset.galleryItem = '';
    button.dataset.gallerySrc = `${base}/${photoPath(album.slug, number, 'full')}`;
    button.dataset.galleryAlbum = album.slug;
    button.dataset.galleryPhoto = padded;
    button.dataset.galleryAlt = alt;
    button.dataset.galleryCaption = `${album.title} • ${album.day} • Photo ${position} of ${total}`;
    button.setAttribute('aria-label', `Open photo ${position} of ${total}`);
    const image = documentRef.createElement('img');
    image.setAttribute('src', `${base}/${photoPath(album.slug, number, 'thumb')}`);
    image.setAttribute('alt', alt);
    image.setAttribute('loading', position <= 4 ? 'eager' : 'lazy');
    image.setAttribute('decoding', 'async');
    image.addEventListener('error', () => { image.setAttribute('src', button.dataset.gallerySrc); }, { once: true });
    button.append(image, make(documentRef, 'span', '', `${position} / ${total}`));
    return button;
  }
  function drawPhotos(documentRef, grid, album, base) {
    grid.replaceChildren(...album.numbers.map((number, index) => photoButton(documentRef, album, base, number, index + 1)));
  }

  /** The page that shows any album: its heading, who its photos are by, and its photos. */
  function showAlbum(documentRef, page, album, base) {
    const set = (name, text) => { const found = page.querySelector(`[data-album-${name}]`); if (found) found.textContent = text; return found; };
    page.dataset.albumPage = album.slug;
    page.dataset.albumState = 'shown';
    set('eyebrow', [album.competition, album.day].filter(Boolean).join(' • '));
    set('title', album.title).setAttribute('translate', 'no');   // a title is as it was typed
    set('count', `${countText(album.photos)}.`);
    set('note', [album.title, album.day, countText(album.photos)].join(' • '));
    const credit = page.querySelector('[data-album-credit]');
    if (credit) {
      credit.replaceChildren(...(album.credit ? [creditLine(documentRef, album.credit, '')] : []));
      credit.hidden = !album.credit;
    }
    const state = page.querySelector('[data-album-message]');
    if (state) { state.textContent = ''; state.hidden = true; }
    const hero = page.querySelector('.album-hero');
    if (hero) hero.style.backgroundImage = `url("${base}/${photoPath(album.slug, album.cover, 'full')}")`;
    const dialog = documentRef.querySelector('[data-lightbox]');
    if (dialog) dialog.setAttribute('aria-label', 'Expanded match photograph');
    const grid = page.querySelector('[data-album-grid]');
    if (grid) drawPhotos(documentRef, grid, album, base);
    documentRef.title = `${album.title} | CalBlue`;
  }
  /** The page that shows any album, when there is none to show: why. */
  function showNoAlbum(page, state, text) {
    page.dataset.albumState = state;
    // The heading is the page's own word here, and is read in the visitor's language.
    const title = page.querySelector('[data-album-title]');
    if (title) { title.removeAttribute('translate'); title.textContent = state === 'missing' ? 'Album not found' : 'Album not loaded'; }
    const message = page.querySelector('[data-album-message]');
    if (message) { message.textContent = text; message.hidden = false; }
    const grid = page.querySelector('[data-album-grid]');
    if (grid) grid.replaceChildren();
  }

  /**
   * A page of an album of before, whose photos are written 1 to N: when the database holds other
   * numbers (an admin removed a photo), the photos are drawn again from what it holds, and the
   * page's counts follow. Returns whether anything was drawn again.
   */
  function followAlbum(documentRef, page, album, base) {
    const grid = page.querySelector('[data-album-grid]');
    if (!grid) return false;
    const drawn = [...grid.querySelectorAll('[data-gallery-photo]')].map((button) => Number(button.dataset.galleryPhoto));
    if (drawn.length === album.numbers.length && drawn.every((number, index) => number === album.numbers[index])) return false;
    drawPhotos(documentRef, grid, album, base);
    const heading = page.querySelector('.gallery-heading h2');
    if (heading && /^[\d,]+ photos?\.$/.test(heading.textContent.trim())) heading.textContent = `${countText(album.photos)}.`;
    const note = page.querySelector('.album-footer-note span');
    if (note && / • [\d,]+ photos?$/.test(note.textContent.trim())) note.textContent = note.textContent.trim().replace(/[\d,]+ photos?$/, countText(album.photos));
    return true;
  }

  /**
   * Start on the page that is open. `api` is { url, key }: the database's address and the key
   * every visitor uses. Resolves with what was done, { page, state }, and writes the state on
   * the page's root element (data-gallery-albums) for a test to wait for.
   */
  async function start(api, documentRef = root.document) {
    const done = await read(api, documentRef);
    documentRef.documentElement.dataset.galleryAlbums = done.state;
    return done;
  }
  async function read(api, documentRef) {
    const media = root.CALBLUE_MEDIA || {};
    const base = typeof media.baseUrl === 'string' ? media.baseUrl.replace(/\/$/, '') : '';
    const usable = Boolean(api && typeof api.url === 'string' && /^https?:\/\//.test(api.url) && typeof api.key === 'string' && api.key && base);
    const page = documentRef.querySelector('[data-album-page]');
    if (page) {
      // A page that is drawn from the database: the page of one album a photographer added, or
      // the page that shows whichever album its address names (gallery-album.html?album=...).
      const any = page.dataset.albumSource === 'database';
      const slug = page.dataset.albumPage || (any ? new URLSearchParams(root.location.search).get('album') || '' : '');
      if (any && (!line(slug, 80) || !SLUG.test(slug))) {
        showNoAlbum(page, 'missing', 'This album is not in the gallery. It may have been taken down.');
        return { page: 'album', state: 'missing' };
      }
      // Without an answer a page of an album of before stays as it is written; a page that is drawn from the database says so.
      const unanswered = () => {
        if (any) showNoAlbum(page, 'failed', 'The album could not be loaded. Check your connection and reload the page.');
        return { page: 'album', state: any ? 'failed' : 'kept' };
      };
      if (!usable) return unanswered();
      let data;
      try {
        data = await ask(api, 'gallery_album', { p_slug: slug });
      } catch (error) {
        return unanswered();
      }
      const album = data === null ? null : cleanOpened(data);
      if (any) {
        if (data === null) showNoAlbum(page, 'missing', 'This album is not in the gallery. It may have been taken down.');
        else if (!album) showNoAlbum(page, 'failed', 'The album could not be loaded. Check your connection and reload the page.');
        else showAlbum(documentRef, page, album, base);
        return { page: 'album', state: data === null ? 'missing' : album ? 'shown' : 'failed' };
      }
      // A page of an album of before keeps what is written into it unless the database says otherwise.
      return { page: 'album', state: album && followAlbum(documentRef, page, album, base) ? 'followed' : 'kept' };
    }
    if (documentRef.querySelector('.gallery-category')) {
      if (!usable) return { page: 'gallery', state: 'failed' };
      let albums;
      try { albums = cleanList(await ask(api, 'list_gallery_albums', {})); } catch (error) { albums = null; }
      if (!albums) return { page: 'gallery', state: 'failed' };
      return { page: 'gallery', state: 'shown', ...showAdded(documentRef, albums, base) };
    }
    return { page: 'other', state: 'kept' };
  }

  const api = { dayText, photoPath, countText, albumAddress, cleanAlbum, cleanList, cleanOpened, albumCard, sectionOf, showAdded, showAlbum, followAlbum, start };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CalBlueAlbums = Object.freeze(api);
}(typeof window === 'object' ? window : globalThis));
