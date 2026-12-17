(() => {
  const schedule = document.querySelector('[data-swpl-schedule]');
  if (!schedule) return;

  const nccsfSourceUrl = schedule.dataset.nccsfSource;
  const status = schedule.querySelector('[data-swpl-status-text]');
  const strip = document.querySelector('[data-match-strip]');
  const heading = schedule.querySelector('[data-match-heading]');
  const divider = schedule.querySelector('[data-match-divider]');
  const card = schedule.querySelector('[data-next-match]');
  const dateElement = schedule.querySelector('[data-match-date]');
  const venueElement = schedule.querySelector('[data-match-venue]');
  const countdownElement = schedule.querySelector('[data-match-countdown]');
  const competitionElement = schedule.querySelector('[data-match-competition]');
  const timeElement = schedule.querySelector('[data-match-time]');
  const detailsLink = schedule.querySelector('[data-match-link]');
  const fixturePanel = schedule.querySelector('[data-upcoming-fixtures]');
  const fixtureList = schedule.querySelector('[data-fixture-list]');
  const fixtureToggle = schedule.querySelector('[data-fixture-toggle]');
  const checkedElement = schedule.querySelector('[data-swpl-checked]');
  const matchdayPoster = document.querySelector('[data-matchday-poster]');
  let upcomingExpanded = false;
  let upcomingSchedule = [];

  const pacificDateParts = (value = new Date()) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(value);
    return Object.fromEntries(parts.map(({ type, value: partValue }) => [type, partValue]));
  };

  const dayDifference = (date) => {
    const today = pacificDateParts();
    const target = date.split('-').map(Number);
    const todayUtc = Date.UTC(Number(today.year), Number(today.month) - 1, Number(today.day));
    const targetUtc = Date.UTC(target[0], target[1] - 1, target[2]);
    return Math.round((targetUtc - todayUtc) / 86400000);
  };

  // Match-day poster: follows the next fixture that has posters in data/matchday-posters.json.
  // Every fixture ships two designs; one is chosen at random per visit (?poster=1|2 forces a design for review).
  const slugify = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const posterEntryFor = (manifest, fixture) => {
    if (!manifest || typeof manifest !== 'object' || !manifest.fixtures || fixture.eventOnly) return null;
    const entry = manifest.fixtures[`${fixture.date}-${slugify(opponentFor(fixture).name)}`];
    return entry && Array.isArray(entry.posters) && entry.posters.length ? entry : null;
  };
  const choosePoster = (posters) => {
    const match = typeof location !== 'undefined' && location.search ? /[?&]poster=(\d+)/.exec(location.search) : null;
    const forced = match ? Number(match[1]) : NaN;
    if (Number.isInteger(forced) && forced >= 1 && forced <= posters.length) return posters[forced - 1];
    return posters[Math.floor(Math.random() * posters.length)];
  };
  const hideMatchdayPoster = () => { if (matchdayPoster) matchdayPoster.hidden = true; };
  const renderMatchdayPoster = (fixture, entry) => {
    if (!matchdayPoster) return;
    const poster = choosePoster(entry.posters);
    const opponent = opponentFor(fixture);
    const home = isCalBlue(fixture.home.name);
    const days = dayDifference(fixture.date);
    const longDate = formatDate(fixture, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    const kickoff = fixture.timeLabel && !/tba/i.test(fixture.timeLabel) ? fixture.timeLabel : 'Kickoff TBA';

    const image = matchdayPoster.querySelector('[data-poster-image]');
    image.src = poster.src;
    image.alt = `Match-day poster for ${home ? `CalBlue FC versus ${opponent.name}` : `${opponent.name} versus CalBlue FC`} on ${longDate}, ${kickoff}, ${fixture.venue.name}`;
    if (poster.width && poster.height) { image.width = poster.width; image.height = poster.height; }
    matchdayPoster.querySelectorAll('[data-poster-link]').forEach((link) => {
      link.href = poster.src;
      if (link.getAttribute('aria-label')) link.setAttribute('aria-label', `Open the full-size ${image.alt.replace(/^Match-day poster for /, 'match-day poster: ')}`);
    });
    matchdayPoster.dataset.posterStyle = poster.style || '';

    const countdown = matchdayPoster.querySelector('[data-matchday-countdown]');
    countdown.textContent = days === 0 ? 'Match day' : days === 1 ? 'Tomorrow' : `${days} days to kickoff`;
    matchdayPoster.querySelector('[data-poster-competition]').textContent = fixture.competition;
    const matchup = matchdayPoster.querySelector('[data-poster-matchup]');
    const vs = document.createElement('span'); vs.textContent = 'vs';
    matchup.replaceChildren(
      document.createTextNode(home ? 'CalBlue FC ' : `${opponent.name} `),
      vs,
      document.createTextNode(home ? ` ${opponent.name}` : ' CalBlue FC'),
    );
    matchdayPoster.querySelector('[data-poster-date]').textContent = formatDate(fixture, { weekday: 'long', month: 'long', day: 'numeric' });
    matchdayPoster.querySelector('[data-poster-kickoff]').textContent = kickoff;
    matchdayPoster.querySelector('[data-poster-venue]').textContent = fixture.venue.name;
    matchdayPoster.querySelector('[data-poster-note]').textContent = home
      ? 'Home match. Save the poster, share it, and come loud.'
      : 'Away day. Save the poster, share it, and travel loud.';
    matchdayPoster.hidden = false;
  };

  // The feed's date is already a Pacific calendar date, just as in the HTML builder.
  const formatDate = (fixture, options) => {
    const instant = new Date(`${fixture.date}T12:00:00-08:00`);
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      ...options,
    }).format(instant);
  };

  const safeHttpsUrl = (value) => {
    if (typeof value !== 'string' || !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value)
        || /[\s\x00-\x1f\x7f\\]/.test(value)) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.port !== '0' ? url.href : null;
    } catch {
      return null;
    }
  };

  const isCalBlue = (name) => ['calblue', 'calbluefc'].includes(
    name.toLowerCase().replace(/[^a-z0-9]/g, ''),
  );

  const teamLogo = (team) => isCalBlue(team.name) ? 'assets/calblue-logo-web.jpg' : safeHttpsUrl(team.logo);

  const setTeam = (side, team) => {
    const name = side.querySelector('[data-team-name]');
    const role = side.querySelector('[data-team-role]');
    const image = side.querySelector('[data-team-crest]');
    const placeholder = side.querySelector('[data-team-placeholder]');
    const logo = teamLogo(team);

    name.textContent = team.name;
    role.textContent = side.dataset.side === 'home' ? 'Home' : 'Away';
    side.classList.toggle('opponent', !isCalBlue(team.name));
    if (logo) {
      image.onerror = () => {
        image.hidden = true;
        placeholder.hidden = false;
        placeholder.textContent = team.name.slice(0, 1).toUpperCase() || '?';
      };
      image.src = logo;
      image.alt = `${team.name} crest`;
      image.hidden = false;
      placeholder.hidden = true;
    } else {
      image.onerror = null;
      image.removeAttribute('src');
      image.hidden = true;
      placeholder.hidden = false;
      placeholder.textContent = /tba|unknown|undecided/i.test(team.name)
        ? '?'
        : team.name.slice(0, 1).toUpperCase() || '?';
    }
  };

  const opponentFor = (fixture) => (
    isCalBlue(fixture.home.name) ? fixture.away : fixture.home
  );

  const createFixtureCrest = (team) => {
    const crest = document.createElement('span');
    const logo = safeHttpsUrl(team.logo);
    crest.className = 'fixture-row-crest';
    if (!logo) {
      crest.textContent = /tba|unknown|undecided/i.test(team.name)
        ? '?'
        : team.name.slice(0, 1).toUpperCase() || '?';
      return crest;
    }
    const image = document.createElement('img');
    image.src = logo;
    image.alt = `${team.name} crest`;
    image.loading = 'lazy';
    image.addEventListener('error', () => {
      crest.replaceChildren(document.createTextNode('?'));
    });
    crest.append(image);
    return crest;
  };

  const fixtureSummary = (fixture) => {
    if (fixture.eventOnly) {
      return `Abronzino Cup · ${fixture.round || 'Fixture TBA'}`;
    }
    const opponent = isCalBlue(fixture.home.name) ? fixture.away.name : fixture.home.name;
    const side = isCalBlue(fixture.home.name) ? 'Home' : 'Away';
    return `${side} vs ${opponent}`;
  };

  const competitionDestination = (fixture) => /nccsf/i.test(fixture.competition)
    ? { href: 'competition-nccsf.html', label: 'NCCSF' }
    : { href: 'competition-swpl.html', label: 'SWPL' };

  const fixtureKind = (fixture) => {
    const competition = String(fixture.competition || '').toLowerCase();
    if (competition.includes('abronzino')) return 'cup';
    if (competition.includes('nccsf')) return 'nccsf';
    return 'swpl';
  };

  const renderUpcoming = (fixtures) => {
    upcomingSchedule = fixtures;
    fixtureList.replaceChildren();
    const remaining = fixtures.slice(1);
    const visible = upcomingExpanded ? remaining : remaining.slice(0, 4);
    visible.forEach((fixture) => {
      const item = document.createElement('li');
      const date = document.createElement('time');
      const details = document.createElement('a');
      const copy = document.createElement('div');
      const opponent = document.createElement('strong');
      const meta = document.createElement('span');

      item.classList.add(`is-${fixtureKind(fixture)}`);

      date.dateTime = fixture.startsAt || fixture.date;
      date.textContent = formatDate(fixture, { month: 'short', day: 'numeric' });
      opponent.textContent = fixtureSummary(fixture);
      const destination = competitionDestination(fixture);
      details.className = 'fixture-row-link';
      details.href = destination.href;
      details.setAttribute('aria-label', `${fixtureSummary(fixture)} — view ${destination.label} schedule`);
      meta.textContent = `${fixture.competition}${fixture.round ? ` · ${fixture.round}` : ''} · ${fixture.timeLabel} · ${fixture.venue.name} · View schedule →`;
      copy.append(opponent, meta);
      details.append(createFixtureCrest(opponentFor(fixture)), copy);
      item.append(date, details);
      fixtureList.append(item);
    });
    if (fixtureToggle) {
      fixtureToggle.hidden = remaining.length <= 4;
      fixtureToggle.textContent = upcomingExpanded
        ? 'Show next five'
        : `View all ${fixtures.length} dates`;
      fixtureToggle.setAttribute('aria-expanded', String(upcomingExpanded));
    }
    fixturePanel.hidden = fixtures.length < 2;
  };

  fixtureToggle?.addEventListener('click', () => {
    upcomingExpanded = !upcomingExpanded;
    renderUpcoming(upcomingSchedule);
  });

  const scoreline = ({ score }) => `${score.home} – ${score.away}`;

  // The generated images can finish before this deferred script, and the feeds
  // may never load. Wire up both slots now, independently of the refresh.
  const stripCrest = (side) => strip?.querySelector(`[data-strip-crest="${side}"]`);
  for (const side of ['home', 'away']) {
    const image = stripCrest(side)?.querySelector('img');
    if (!image) continue;
    image.onerror = () => { image.hidden = true; };
    if (image.complete && !image.naturalWidth) image.hidden = true;
  }

  const setStripTeam = (side, team) => {
    const name = team?.name || '';
    strip.querySelector(`[data-strip-${side}]`).textContent = name;
    const crest = stripCrest(side);
    if (!crest) return;
    crest.dataset.initial = /tba|unknown|undecided/i.test(name) ? '?' : (Array.from(name.trim())[0] || '').toUpperCase();
    const image = crest.querySelector('img');
    const logo = team && teamLogo(team);
    if (!logo) {
      image.hidden = true;
      image.removeAttribute('src');
    } else if (image.getAttribute('src') !== logo) {
      // Don't restart a request (or reveal a failed image) for the same team.
      image.src = logo;
      image.hidden = false;
    }
  };

  // Both views use the very same match, in league (home/away) order. The
  // strip's own hooks never shadow the card selectors or the poster's IDs.
  const renderStrip = (match) => {
    if (!strip) return;
    const result = match?.status === 'completed';
    const destination = match && competitionDestination(match);
    const field = (name) => strip.querySelector(`[data-strip-${name}]`);
    strip.dataset.matchStrip = result ? 'result' : match ? 'next' : 'pending';
    strip.href = destination?.href || 'competitions.html';
    field('label').textContent = result ? 'Latest result' : match ? 'Next match' : 'Schedule pending';
    strip.querySelector('.match-strip-action').textContent = result ? 'View results' : 'View schedule';
    strip.querySelector('.strip-teams').hidden = !match;
    strip.querySelector('.strip-meta').hidden = !match;
    field('league').hidden = !match;
    setStripTeam('home', match?.home);
    setStripTeam('away', match?.away);
    // The two populated states share the same date, venue and team fields.
    if (!match) {
      field('date').removeAttribute('datetime');
      for (const key of ['league', 'score', 'digits', 'month', 'day', 'time', 'venue']) {
        field(key).textContent = '';
      }
      return;
    }
    field('league').textContent = destination.label;
    field('score').textContent = result ? scoreline(match) : 'vs';
    field('date').dateTime = match.startsAt || match.date;
    field('digits').textContent = match.date.slice(5).replace('-', '.');
    field('month').textContent = formatDate(match, { month: 'short', day: 'numeric' });
    field('day').textContent = formatDate(match, { weekday: 'long' });
    const time = match.timeLabel || 'TBA';
    field('time').textContent = result ? 'Full time' : /tba/i.test(time) ? 'Time TBA' : time;
    field('venue').textContent = match.venue.name;
  };

  const renderMatch = (fixture) => {
    const result = fixture.status === 'completed';
    const days = dayDifference(fixture.date);
    const countdown = result ? 'Full time' : days === 0 ? 'Match day' : days === 1 ? 'Tomorrow' : `In ${days} days`;
    heading.textContent = result ? 'Latest result' : 'Next up.';
    divider.textContent = result ? scoreline(fixture) : 'VS';
    const kind = fixtureKind(fixture);

    card.classList.remove('match-card-empty');
    card.classList.remove('is-swpl', 'is-nccsf', 'is-cup');
    card.classList.add(`is-${kind}`);
    countdownElement.textContent = countdown;
    countdownElement.classList.toggle('is-match-day', !result && days === 0);
    dateElement.dateTime = fixture.startsAt || fixture.date;
    dateElement.textContent = formatDate(fixture, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
    venueElement.textContent = fixture.venue.name;
    competitionElement.textContent = fixture.competition || 'CalBlue fixture';
    timeElement.textContent = fixture.timeLabel || 'TBA';
    const destination = competitionDestination(fixture);
    detailsLink.href = destination.href;
    detailsLink.textContent = `View ${destination.label} schedule →`;
    setTeam(schedule.querySelector('[data-team-home]'), fixture.home);
    setTeam(schedule.querySelector('[data-team-away]'), fixture.away);
  };

  const renderEmpty = () => {
    card.classList.remove('is-swpl', 'is-nccsf', 'is-cup');
    card.classList.add('match-card-empty');
    heading.textContent = 'Schedule pending';
    divider.textContent = 'VS';
    setTeam(schedule.querySelector('[data-team-home]'), { name: 'CalBlue FC' });
    setTeam(schedule.querySelector('[data-team-away]'), { name: 'Opponent TBA' });
    countdownElement.classList.remove('is-match-day');
    countdownElement.textContent = 'Awaiting fixtures';
    dateElement.removeAttribute('datetime');
    dateElement.textContent = 'Schedule pending';
    venueElement.textContent = 'No upcoming CalBlue fixture is published yet';
    competitionElement.textContent = 'CalBlue fixtures';
    timeElement.textContent = 'TBA';
    detailsLink.href = 'competitions.html';
    detailsLink.textContent = 'View schedule →';
    fixturePanel.hidden = true;
  };

  const feeds = [
    { name: 'SWPL', dataUrl: 'data/swpl.json' },
    { name: 'NCCSF', dataUrl: 'data/nccsf.json' },
  ];
  const loadFeed = (feed) => fetch(feed.dataUrl, { cache: 'no-cache' })
    .then((response) => {
      if (!response.ok) throw new Error(`${feed.name} schedule request failed (${response.status})`);
      return response.json();
    })
    .then((data) => {
      if (!Array.isArray(data?.fixtures)) throw new Error(`Invalid ${feed.name} schedule`);
      return { ...feed, data };
    });

  const loadPosters = () => fetch('data/matchday-posters.json', { cache: 'no-cache' })
    .then((response) => (response.ok ? response.json() : null));

  Promise.allSettled([...feeds.map(loadFeed), loadPosters()]).then((allResults) => {
    const results = allResults.slice(0, feeds.length);
    const posterResult = allResults[feeds.length];
    const posterManifest = posterResult && posterResult.status === 'fulfilled' ? posterResult.value : null;
    const loaded = results
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value);
    const failed = feeds.filter((feed) => !loaded.some((item) => item.name === feed.name));
    const matches = (resultsOnly) => {
      const rows = loaded.flatMap(({ data }) => {
        const entries = resultsOnly ? data.results : data.fixtures;
        return Array.isArray(entries) ? entries : [];
      });
      const order = (match) => match.startsAt || `${match.date}T23:59:59`;
      return rows.filter((match) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(match?.date)) return false;
        const day = Date.parse(`${match.date}T00:00:00Z`);
        if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== match.date) return false;
        if (!['home', 'away', 'venue'].every((key) => typeof match[key]?.name === 'string' && match[key].name.trim())) return false;
        if (!isCalBlue(match.home.name) && !isCalBlue(match.away.name)) return false;
        if (resultsOnly) {
          return match.status === 'completed' && dayDifference(match.date) <= 0
            && ['home', 'away'].every((side) => Number.isInteger(match.score?.[side]) && match.score[side] >= 0);
        }
        return !['completed', 'cancelled', 'played'].includes(match.status) && dayDifference(match.date) >= 0;
      }).sort((a, b) => resultsOnly ? order(b).localeCompare(order(a)) : order(a).localeCompare(order(b)));
    };
    const fixtures = matches(false);

    const previewFixtures = loaded.reduce((total, { data }) => (
      total + Number(data.diagnostics?.editorialOverrides || 0)
    ), 0);
    if (loaded.length === feeds.length) {
      status.textContent = previewFixtures
        ? 'Official feeds + SWPL preview schedule'
        : fixtures.length
          ? 'Synced from official SWPL + NCCSF'
          : 'Watching official SWPL + NCCSF';
    } else if (loaded.length) {
      status.textContent = `Synced from official ${loaded.map(({ name }) => name).join(' + ')}`;
    } else {
      status.textContent = 'Official schedules temporarily unavailable';
    }

    // A network outage is not an empty schedule. Keep the generated views
    // together if neither feed could be refreshed.
    if (!loaded.length) return;
    const featured = fixtures[0] || matches(true)[0];
    renderStrip(featured);
    if (featured) renderMatch(featured);
    else renderEmpty();
    renderUpcoming(fixtures);

    const posterFixture = fixtures.find((fixture) => posterEntryFor(posterManifest, fixture));
    if (posterFixture) renderMatchdayPoster(posterFixture, posterEntryFor(posterManifest, posterFixture));
    else hideMatchdayPoster();

    const checkedTimes = loaded
      .map(({ data }) => Date.parse(data.checkedAt))
      .filter(Number.isFinite);
    if (checkedTimes.length) {
      const checked = new Date(Math.min(...checkedTimes));
      const suffix = failed.length ? ` · ${failed.map(({ name }) => name).join(' + ')} unavailable` : '';
      checkedElement.textContent = `Schedules checked ${new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      }).format(checked)}${suffix}`;
    } else {
      checkedElement.textContent = `Use the official ${nccsfSourceUrl ? 'NCCSF or ' : ''}SWPL link for the latest update.`;
    }
  });
})();
