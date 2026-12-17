// Enhance the same plain links on every public page, including generated albums.
// The language switch is inserted at DOMContentLoaded by i18n/lang.js, before this listener.
document.addEventListener('DOMContentLoaded', () => {
  const header = document.querySelector('[data-header]');
  const toggle = document.querySelector('[data-menu-toggle]');
  const nav = document.querySelector('[data-nav]');
  if (!header || !toggle || !nav) return;

  const heroImage = document.querySelector('.hero-photo img');
  if (heroImage) {
    // The front page can still show club photography if the gallery CDN is down.
    const fallback = () => {
      delete heroImage.dataset.credit;
      if (!heroImage.hidden && heroImage.getAttribute('aria-hidden') !== 'true') {
        heroImage.closest('.hero-photo').querySelector('.hero-credit').hidden = true;
      }
      heroImage.alt = '';
      heroImage.src = 'assets/hero/match-ballwork.jpg';
    };
    if (heroImage.complete && !heroImage.naturalWidth) fallback();
    else heroImage.addEventListener('error', fallback, { once: true });
  }
  const mobile = window.matchMedia('(max-width: 900px)');
  const home = nav.querySelector('[href="#club"]') ? '' : 'index.html';
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const link = (href, text, className = '') => {
    const anchor = element('a', className, text);
    anchor.href = href;
    return anchor;
  };
  const pageLink = (href, text, className = '') => {
    const anchor = nav.querySelector(`[href="${href}"]`) || link(href, text);
    anchor.textContent = text;
    anchor.className = className;
    return anchor;
  };

  // One directory for both menus. Every gallery section has a shortcut; only
  // competitions with a schedule have a third column. Checked against gallery.html.
  const competitions = [
    ['gallery.html#swpl-2026', 'SWPL Pacific Premier League', 'competition-swpl.html'],
    ['gallery.html#nccsf-fall-2026', 'NCCSF Fall League', 'competition-nccsf.html'],
    ['gallery.html#kylin-cup-2026', 'Kylin Cup'],
    ['gallery.html#upsl-california-cup-2026', 'UPSL California Cup'],
    ['gallery.html#nccsf-2026', 'NCCSF Tournament'],
    ['gallery.html#btg-2026', 'Beyond the Game'],
  ];
  const language = nav.querySelector('.lang-switch-menu');
  const signIn = pageLink('app/#/sign-in', 'Sign in', 'nav-account');
  const sessions = link('app/#/sessions', 'Find a session', 'button button-small nav-sessions');
  const join = pageLink(`${home}#join`, 'Ask to join');
  const news = pageLink('news.html', 'Club news', 'nav-row nav-news');
  const players = pageLink('players.html', 'Players', 'nav-row');
  const contact = pageLink(`${home}#contact`, 'Contact', 'nav-row');
  contact.append(element('span', 'nav-hint', 'Friendlies and support'));

  let expanded;
  const collapse = () => {
    if (!expanded) return;
    expanded.button.setAttribute('aria-expanded', 'false');
    expanded.panel.hidden = true;
    expanded = null;
  };
  const group = (id, label, hint, links) => {
    const wrap = element('div', `nav-group nav-${id}`);
    const button = element('button', 'nav-row', label);
    button.type = 'button';
    button.append(element('span', 'nav-hint', hint));
    const panel = element('div', 'nav-links');
    panel.id = `site-nav-${id}`;
    panel.hidden = true;
    panel.append(...links);
    button.setAttribute('aria-controls', panel.id);
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => {
      const opening = panel.hidden;
      collapse();
      if (opening) {
        panel.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        expanded = { button, panel };
      }
    });
    wrap.append(button, panel);
    return wrap;
  };
  const schedule = group('schedule', 'Fixtures & results', 'SWPL / NCCSF', [
    pageLink('competitions.html', 'Competitions'),
    link(`${home}#schedule`, 'Match center'),
    ...competitions.filter(([, , url]) => url).map(([, name, url]) => link(url, name)),
  ]);
  schedule.querySelector('.nav-hint').translate = false;
  const gallery = group('gallery', 'Match galleries', 'By date or competition', [
    pageLink('gallery.html', 'View all galleries'),
    ...competitions.map(([url, name]) => link(url, name)),
  ]);
  const club = group('club', 'Club', 'Teams, history and values', [
    pageLink(`${home}#club`, 'Our club'), pageLink(`${home}#teams`, 'Teams'),
    link(`${home}#values`, 'What drives us'),
  ]);
  const play = element('div', 'nav-play');
  const actions = element('div', 'nav-actions');
  const kicker = element('span', 'nav-kicker', 'PLAY WITH US');
  kicker.translate = false;
  play.append(kicker, element('strong', '', 'What would you like to do?'), actions);
  const member = element('div', 'nav-member');
  member.append(element('strong', '', 'Already a player?'),
    element('p', '', 'Sign in to use your profile for sign-ups.'));
  const signature = element('p', 'nav-signature', 'CALBLUE FC   /   BAY AREA   /   1996');
  signature.translate = false;

  const setOpen = (open) => {
    collapse();
    nav.classList.toggle('open', open);
    nav.inert = mobile.matches && !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
    document.body.classList.toggle('nav-open', open);
    document.querySelectorAll('main, footer, .skip-link').forEach((part) => { part.inert = open; });
    document.dispatchEvent(new CustomEvent('calblue:navigation', { detail: { open } }));
  };
  // Move links rather than duplicating focus targets. DOM order is also tab order.
  const layout = () => {
    setOpen(false);
    news.textContent = mobile.matches ? 'Club news' : 'News';
    gallery.querySelector('button').firstChild.data = mobile.matches ? 'Match galleries' : 'Gallery';
    join.className = mobile.matches ? 'button button-outline' : '';
    if (mobile.matches) {
      actions.append(sessions, join);
      signIn.textContent = 'Sign in or register';
      member.append(signIn);
      nav.replaceChildren(play, schedule, gallery, news, club, players, contact, member, signature);
    } else {
      club.querySelector('.nav-links').append(players, contact, join);
      signIn.textContent = 'Sign in';
      nav.replaceChildren(club, schedule, gallery, news);
      if (language) nav.append(language);
      nav.append(signIn, sessions);
    }
    nav.classList.add('ready');
    nav.scrollTop = 0;
  };
  layout();
  mobile.addEventListener('change', layout);
  toggle.addEventListener('click', () => {
    const opening = !nav.classList.contains('open');
    if (opening) nav.scrollTop = 0;
    setOpen(opening);
  });
  header.addEventListener('click', (event) => {
    if (event.target.closest('a')) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (expanded) {
      expanded.button.focus();
      collapse();
    } else if (nav.classList.contains('open')) {
      setOpen(false);
      toggle.focus();
    }
  });
  const dismiss = (event) => {
    if (expanded && !expanded.button.parentNode.contains(event.target) && !mobile.matches) collapse();
  };
  document.addEventListener('focusin', dismiss);
  document.addEventListener('click', dismiss);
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
