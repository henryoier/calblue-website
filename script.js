const header = document.querySelector('[data-header]');
const toggle = document.querySelector('[data-menu-toggle]');
const nav = document.querySelector('[data-nav]');
const mobileNavigation = window.matchMedia('(max-width: 900px)');

if (nav) {
  const galleryLink = nav.querySelector('a[href$="gallery.html"]');
  if (galleryLink) {
    const wrapper = document.createElement('div');
    const menu = document.createElement('div');
    wrapper.className = 'nav-competitions nav-gallery';
    menu.className = 'nav-competition-menu nav-gallery-menu';
    menu.setAttribute('aria-label', 'Latest gallery competitions');
    galleryLink.setAttribute('aria-haspopup', 'true');
    galleryLink.parentNode.insertBefore(wrapper, galleryLink);
    wrapper.append(galleryLink, menu);

    const galleryCategories = [
      ['gallery.html#swpl-2026', 'League · 2026', 'SWPL Pacific Premier League'],
      ['gallery.html#kylin-cup-2026', 'Tournament · 2026', 'Kylin Cup'],
      ['gallery.html#btg-2026', 'League · 2026', 'Beyond the Game'],
      ['gallery.html#nccsf-2026', 'Tournament · 2026', 'NCCSF Tournament'],
      ['gallery.html#upsl-california-cup-2026', 'Tournament · 2026', 'UPSL California Cup'],
    ];

    [
      ...galleryCategories.slice(0, 5),
      ['gallery.html', 'Complete archive', 'View all galleries'],
    ].forEach(([href, context, competition]) => {
      const link = document.createElement('a');
      const contextLabel = document.createElement('span');
      const competitionLabel = document.createElement('strong');
      link.href = href;
      contextLabel.textContent = context;
      competitionLabel.textContent = competition;
      link.append(contextLabel, competitionLabel);
      menu.append(link);
    });
  }

  const competitionsLink = nav.querySelector('a[href$="competitions.html"]');
  if (competitionsLink) {
    const wrapper = document.createElement('div');
    const menu = document.createElement('div');
    wrapper.className = 'nav-competitions';
    menu.className = 'nav-competition-menu';
    menu.setAttribute('aria-label', 'Current competitions');
    competitionsLink.setAttribute('aria-haspopup', 'true');
    competitionsLink.parentNode.insertBefore(wrapper, competitionsLink);
    wrapper.append(competitionsLink, menu);

    [
      ['competition-swpl.html', '2026 · Current season', 'SWPL Pacific Premier League'],
      ['competition-nccsf.html', '2026 · Fall season', 'NCCSF Fall League'],
    ].forEach(([href, season, league]) => {
      const link = document.createElement('a');
      const seasonLabel = document.createElement('span');
      const leagueLabel = document.createElement('strong');
      link.href = href;
      seasonLabel.textContent = season;
      leagueLabel.textContent = league;
      link.append(seasonLabel, leagueLabel);
      menu.append(link);
    });
  }
}

if (header) {
  const updateHeader = () => header.classList.toggle('scrolled', window.scrollY > 24);
  updateHeader();
  window.addEventListener('scroll', updateHeader, { passive: true });
}

if (toggle && nav) {
  const setNavigationState = (open, restoreFocus = false) => {
    const shouldOpen = mobileNavigation.matches && open;
    nav.classList.toggle('open', shouldOpen);
    nav.inert = mobileNavigation.matches && !shouldOpen;
    toggle.setAttribute('aria-expanded', String(shouldOpen));
    toggle.setAttribute('aria-label', shouldOpen ? 'Close navigation' : 'Open navigation');
    document.body.classList.toggle('nav-open', shouldOpen);
    document.dispatchEvent(new CustomEvent('calblue:navigation', { detail: { open: shouldOpen } }));
    if (restoreFocus) toggle.focus();
  };

  setNavigationState(false);

  toggle.addEventListener('click', () => {
    setNavigationState(!nav.classList.contains('open'));
  });

  nav.addEventListener('click', (event) => {
    if (event.target.closest('a')) setNavigationState(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav.classList.contains('open')) setNavigationState(false, true);
  });

  mobileNavigation.addEventListener('change', () => setNavigationState(false));
}

document.addEventListener('DOMContentLoaded', () => {
  const heroImage = document.querySelector('.hero-photo img');
  if (heroImage) {
    // The front page can still show club photography if the gallery CDN is down.
    const fallback = () => {
      heroImage.closest('.hero-photo').querySelector('.hero-credit').hidden = true;
      heroImage.alt = '';
      heroImage.src = 'assets/hero/match-ballwork.jpg';
    };
    if (heroImage.complete && !heroImage.naturalWidth) fallback();
    else heroImage.addEventListener('error', fallback, { once: true });
  }
}, { once: true });

const year = document.querySelector('[data-year]');
if (year) year.textContent = new Date().getFullYear();

const lightbox = document.querySelector('[data-lightbox]');
if (lightbox) {
  const lightboxImage = lightbox.querySelector('img');
  const lightboxCaption = lightbox.querySelector('[data-lightbox-caption]');
  // The photos that are on the page at this moment: an album's page may draw its photos after
  // this script ran, or draw them again (gallery-albums.js).
  const currentItems = () => [...document.querySelectorAll('[data-gallery-item]')];
  const galleryItems = currentItems();
  const previousButton = lightbox.querySelector('[data-lightbox-prev]');
  const nextButton = lightbox.querySelector('[data-lightbox-next]');
  // Where the photos are served from, read when it is needed.
  const mediaBase = () => ((window.CALBLUE_MEDIA || {}).baseUrl || '').replace(/\/$/, '');
  const mediaBaseUrl = mediaBase();
  let activeIndex = 0;

  if (mediaBaseUrl) {
    galleryItems.forEach((item) => {
      const image = item.querySelector('img');
      const fallbackSource = item.dataset.gallerySrc;

      if (!image || !fallbackSource || !item.dataset.galleryAlbum || !item.dataset.galleryPhoto) return;

      image.addEventListener('error', () => {
        image.src = fallbackSource;
      }, { once: true });
      image.src = `${mediaBaseUrl}/gallery/${item.dataset.galleryAlbum}/thumb/${item.dataset.galleryPhoto}.jpg`;
    });
  }

  const showImage = (index) => {
    const items = currentItems();
    if (!items.length) return false;
    activeIndex = (index + items.length) % items.length;
    const item = items[activeIndex];
    const fallbackSource = item.dataset.gallerySrc;
    const base = mediaBase();
    const remoteSource = base && item.dataset.galleryAlbum && item.dataset.galleryPhoto
      ? `${base}/gallery/${item.dataset.galleryAlbum}/full/${item.dataset.galleryPhoto}.jpg`
      : fallbackSource;

    lightboxImage.onerror = null;
    if (remoteSource !== fallbackSource) {
      lightboxImage.onerror = () => {
        lightboxImage.onerror = null;
        lightboxImage.src = fallbackSource;
      };
    }
    lightboxImage.src = remoteSource;
    lightboxImage.alt = item.dataset.galleryAlt;
    lightboxCaption.textContent = item.dataset.galleryCaption;
    return true;
  };

  // One listener for the page, so that a photo drawn later opens like one that was there at first.
  document.addEventListener('click', (event) => {
    const item = event.target instanceof Element ? event.target.closest('[data-gallery-item]') : null;
    if (!item) return;
    if (showImage(currentItems().indexOf(item)) && !lightbox.open) lightbox.showModal();
  });

  lightbox.querySelector('[data-lightbox-close]').addEventListener('click', () => lightbox.close());
  previousButton?.addEventListener('click', () => showImage(activeIndex - 1));
  nextButton?.addEventListener('click', () => showImage(activeIndex + 1));
  lightbox.addEventListener('click', (event) => {
    if (event.target === lightbox) lightbox.close();
  });
  lightbox.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') showImage(activeIndex - 1);
    if (event.key === 'ArrowRight') showImage(activeIndex + 1);
  });
}
