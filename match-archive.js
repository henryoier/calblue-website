// Use the same links for the static page, the live photographer feed and searches.
// In particular, never copy a card: an album that is taken down must disappear everywhere.
(() => {
  'use strict';
  const archive = document.querySelector('[data-archive-groups]');
  if (!archive) return;
  const controls = document.querySelector('[data-archive-controls]');
  const directory = document.querySelector('.archive-directory');
  const filters = [...controls.querySelectorAll('[data-archive-filter]')];
  const input = controls.querySelector('[data-archive-search]');
  const status = document.querySelector('[data-archive-count]');
  const empty = document.querySelector('[data-archive-empty]');
  const text = (value) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  const months = 'January February March April May June July August September October November December'.split(' ');
  const pad = (n) => String(n).padStart(2, '0');
  // A card built before this visit may already have been translated. A local date is
  // a calendar day, not an instant to parse in the browser's time zone.
  function calendarDay(label) {
    const en = /^(\w+) (\d{1,2}), (\d{4})/.exec(label);
    const zh = /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(label);
    if (en && months.includes(en[1])) return `${en[3]}-${pad(months.indexOf(en[1]) + 1)}-${pad(en[2])}`;
    return zh ? `${zh[1]}-${pad(zh[2])}-${pad(zh[3])}` : '';
  }
  function dayKeywords(iso) {
    if (!iso) return '';
    const [year, month, day] = iso.split('-');
    return `${iso} ${month}/${day}/${year} ${+month}/${+day} ${+month}月${+day}日 ${months[+month - 1]} ${+day}`;
  }
  let entries = [];
  let chosen = '';
  let exact = '';
  const categories = () => [...archive.querySelectorAll('.gallery-category')];
  const readHash = () => categories().find((section) => `#${section.id}` === location.hash)?.id || '';

  function filter() {
    const terms = text(input.value).split(' ');
    const visible = new Set();
    let count = 0;
    for (const { section, card, group, keywords } of entries) {
      const wanted = exact ? section.id === exact : !chosen || group === chosen;
      card.hidden = !wanted || !terms.every((word) => keywords.includes(word));
      if (!card.hidden) { visible.add(section); count += 1; }
    }
    for (const section of categories()) section.hidden = !visible.has(section);
    for (const button of filters) button.setAttribute('aria-pressed', String(!exact && button.dataset.archiveFilter === chosen));
    archive.classList.toggle('archive-single', Boolean(exact));
    status.textContent = `${count} ${count === 1 ? 'album' : 'albums'}`;
    empty.hidden = count !== 0;
  }

  function index(days = new Map()) {
    entries = [];
    for (const section of categories()) {
      const competition = section.querySelector('.gallery-category-heading h3').textContent.trim();
      const name = section.dataset.galleryCompetitions?.split('|')[0] || '';
      const group = /\bSWPL\b/i.test(name) ? 'swpl' : /\bNCCSF\b/i.test(name) ? 'nccsf' : /\bKylin Cup\b/i.test(name) ? 'kylin-cup' : 'other';
      const tags = { 'swpl-2026': 'SWPL', 'nccsf-fall-2026': 'NCCSF Fall', 'nccsf-2026': 'NCCSF Tournament',
        'kylin-cup-2026': 'Kylin Cup', 'upsl-california-cup-2026': 'UPSL', 'btg-2026': 'BTG' };
      for (const card of section.querySelectorAll('.album-card')) {
        const line = card.querySelector('.album-card-copy > span').textContent.trim();
        const iso = days.get(card.dataset.albumSlug) || calendarDay(line);
        const tag = tags[section.id] || competition;
        card.dataset.competitionLabel = window.CalBlueLang?.t(tag) || tag;
        // The grid flattens the sections, without changing the markup read by the
        // static builder. Stable ties keep both games of a double-header.
        card.style.order = iso ? String(-Number(iso.replace(/-/g, ''))) : '0';
        const title = card.querySelector('h3').textContent;
        const keywords = text([title, name, competition, tag, card.dataset.competitionLabel, line, dayKeywords(iso)].join(' '));
        entries.push({ section, card, group, keywords });
      }
    }
    exact = readHash();
    filter();
  }
  function select(group) {
    if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
    chosen = group;
    exact = '';
    directory.open = false;
    filter();
  }
  function openSection() {
    input.value = '';
    chosen = '';
    exact = readHash();
    directory.open = false;
    filter();
    if (exact) document.getElementById(exact).scrollIntoView({ block: 'start' });
  }
  for (const button of filters) button.addEventListener('click', () => select(button.dataset.archiveFilter));
  input.addEventListener('input', filter);
  document.querySelector('[data-archive-reset]').addEventListener('click', () => {
    input.value = '';
    select('');
    input.focus();
  });
  directory.addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.hash === location.hash) { event.preventDefault(); openSection(); }
  });
  window.addEventListener('hashchange', openSection);
  document.addEventListener('calblue:albums', (event) => index(event.detail));
  index();
  archive.classList.add('archive-ready');
  controls.hidden = false;
  status.hidden = false;
})();
