// Run with node, or macOS: osascript -l JavaScript tests/test_homepage_schedule.js
var read;
var URL;
if (typeof require === 'function') {
  read = path => require('fs').readFileSync(path, 'utf8');
  URL = require('url').URL;
} else {
  ObjC.import('Foundation');
  read = path => $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null).js;
  // JavaScriptCore has no browser URL constructor; preserve real URL parsing.
  URL = function (value) {
    const parsed = $.NSURL.URLWithString(value);
    this.protocol = `${parsed.scheme.js}:`;
    this.href = parsed.absoluteString.js;
  };
}
const assert = (condition, message) => { if (!condition) throw new Error(message); };
class Element {
  constructor() {
    this.children = [];
    this.nodes = {};
    this.dataset = {};
    this.attributes = {};
    this.className = '';
    this.textContent = '';
    this.classList = {
      add: (...names) => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(' ').filter(name => !names.includes(name)).join(' '); },
      toggle: (name, force) => {
        if (force) this.classList.add(name);
        else this.classList.remove(name);
      },
    };
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  querySelector(selector) { return this.nodes[selector] || (this.nodes[selector] = new Element()); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; delete this[name]; }
  addEventListener() {}
}
const strip = new Element();
const schedule = new Element();
schedule.dataset = {
  swplSource: 'https://pacific.swplsoccer.com/teams/calblue-fc',
  nccsfSource: 'https://nccsf.org/',
};
schedule.querySelector('[data-team-home]').dataset.side = 'home';
schedule.querySelector('[data-team-away]').dataset.side = 'away';
var document = {
  querySelector: selector => selector === '[data-swpl-schedule]' ? schedule : selector === '[data-match-strip]' ? strip : null,
  createElement: () => new Element(),
  createTextNode: text => Object.assign(new Element(), { textContent: text }),
};
const calblue = { name: 'CalBlue FC' };
const opponent = {
  name: 'Bay Area United',
  logo: 'https://nisa.sportzstudio.com/team_images/1662309840_thumb_a.png',
};
const fixture = (id, date, extra = {}) => ({
  id, date, competition: 'SWPL Abronzino Cup', home: calblue, away: opponent,
  venue: { name: 'Fair Oaks Park Field 3' }, timeLabel: '7:30 PM PT',
  round: 'Group stage', sourceUrl: schedule.dataset.swplSource, ...extra,
});
const feeds = {
  'data/swpl.json': { fixtures: [
    fixture('home-cup', '2099-01-03'),
    fixture('cancelled', '2098-12-30', { status: 'cancelled' }),
    fixture('completed', '2098-12-31', { status: 'completed' }),
    fixture('past', '2020-01-01'),
    fixture('away-cup', '2099-01-02', { home: opponent, away: calblue }),
    fixture('next-cup', '2099-01-01', { home: opponent, away: calblue }),
    fixture('placeholder', '2099-01-05', { eventOnly: true, round: 'Semifinal', away: { name: 'Opponent TBA' } }),
  ] },
  'data/nccsf.json': { fixtures: [
    fixture('nccsf', '2099-01-04', { competition: 'NCCSF League' }),
  ] },
};
// Resolve the actual fetch/render pipeline synchronously in Node and JavaScriptCore.
class Resolved {
  constructor(value) { this.value = value; }
  then(callback) { return new Resolved(callback(this.value)); }
}
var fetch = url => new Resolved({ ok: true, json: () => feeds[url] });
const Promise = {
  allSettled: values => new Resolved(values.map(value => ({ status: 'fulfilled', value: value.value }))),
};
eval(read('swpl-schedule.js'));

assert(schedule.querySelector('[data-match-date]').dateTime === '2099-01-01', 'Select the earliest upcoming fixture across unordered feeds and ignore elapsed, completed and cancelled dates');
assert(schedule.querySelector('[data-next-match]').className.includes('is-cup'), 'Next named Cup fixture retains Cup styling');
assert(schedule.querySelector('[data-team-home]').querySelector('[data-team-name]').textContent === opponent.name, 'Next Cup fixture shows the actual home opponent');
assert(schedule.querySelector('[data-team-home]').querySelector('[data-team-crest]').src === opponent.logo, 'Next Cup fixture retains the official opponent crest');
assert(schedule.querySelector('[data-team-away]').querySelector('[data-team-name]').textContent === calblue.name, 'Next Cup fixture preserves CalBlue away assignment');
assert(schedule.querySelector('[data-match-link]').href === 'competition-swpl.html', 'Next Cup fixture links to the SWPL competition');

const rows = schedule.querySelector('[data-fixture-list]').children;
assert(rows.length === 4, 'Upcoming list excludes the next-match card and elapsed fixture');
const copy = row => row.children[1].children[1];
assert(copy(rows[0]).children[0].textContent === `Away vs ${opponent.name}`, 'Named away Cup fixture shows its opponent instead of a generic Cup placeholder');
assert(copy(rows[1]).children[0].textContent === `Home vs ${opponent.name}`, 'Named home Cup fixture shows its opponent instead of a generic Cup placeholder');
for (const row of rows.slice(0, 2)) {
  assert(row.className.includes('is-cup'), 'Named Cup row retains Cup styling');
  assert(row.children[1].href === 'competition-swpl.html', 'Named Cup row links to the SWPL competition');
  assert(row.children[1].children[0].children[0].src === opponent.logo, 'Named Cup row uses the official opponent crest');
  assert(copy(row).children[1].textContent.includes('Group stage'), 'Named Cup row retains its stage in metadata');
}
assert(rows[2].className.includes('is-nccsf'), 'Mixed upcoming list preserves NCCSF styling');
assert(copy(rows[3]).children[0].textContent === 'Abronzino Cup · Semifinal', 'Event-only Cup dates keep the generic stage label');
assert(rows[3].children[1].children[0].textContent === '?', 'Undecided Cup opponent keeps a question-mark crest');
const line = key => strip.querySelector(`[data-strip-${key}]`).textContent;
assert(strip.dataset.matchStrip === 'next' && strip.href === 'competition-swpl.html', 'Strip opens the same competition');
assert(line('home') === opponent.name && line('away') === calblue.name, 'Strip respects home/away');
assert(strip.querySelector('[data-strip-date]').dateTime === '2099-01-01', 'Strip uses the card date');

feeds['data/swpl.json'].fixtures = [fixture('unrelated', '2099-01-01', { home: opponent, away: opponent }),
  fixture('invalid', '2099-02-30'), fixture('played', '2099-01-02', { status: 'played' })];
feeds['data/nccsf.json'].fixtures = [fixture('tba', '2099-03-01', { competition: 'NCCSF Fall League', timeLabel: 'TBA PT' })];
eval(read('swpl-schedule.js'));
assert(strip.href === 'competition-nccsf.html' && line('time') === 'Time TBA', 'TBA and league are explicit');
assert(line('digits') === '03.01' && line('venue') === 'Fair Oaks Park Field 3', 'Shows date and field');

const result = (date, home, away) => fixture('result', date, { status: 'completed', score: { home, away } });
feeds['data/nccsf.json'].fixtures = [];
feeds['data/nccsf.json'].results = [result('2020-02-01', 0, 2), result('2020-01-01', 3, 4)]
  .map(match => ({ ...match, competition: 'NCCSF Fall League' }));
feeds['data/swpl.json'].results = [result('2099-04-01', 2, 1), result('2020-03-01', -1, 2), result('2020-01-20', 2, 2)];
eval(read('swpl-schedule.js'));
assert(strip.dataset.matchStrip === 'result' && line('label') === 'Latest result', 'Show a result, not a negative countdown');
assert(line('score') === '0 – 2' && line('score') === schedule.querySelector('[data-match-divider]').textContent, 'Latest valid score in both views');
assert(strip.href === 'competition-nccsf.html' && line('time') === 'Full time', 'Results use their own competition');

feeds['data/nccsf.json'].results = [];
feeds['data/swpl.json'].results = [];
eval(read('swpl-schedule.js'));
assert(strip.dataset.matchStrip === 'pending' && strip.href === 'competitions.html', 'Empty strip still links to schedules');
assert(strip.querySelector('.strip-teams').hidden && !line('home') && !line('score') && !line('venue'), 'No stale opponent, result or venue');
assert(schedule.querySelector('[data-team-away]').querySelector('[data-team-name]').textContent === 'Opponent TBA', 'Card clears stale opponent too');
console.log('Homepage strip, Cup fixture and result rendering checks passed');
