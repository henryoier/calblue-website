// The Photographers page, for admins: who asked to be a photographer, who is one, and making
// another signed-up account one.
// All wording here is new copy.
import { html, mount } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { adminSearchPattern } from "../js/admins.js";
import { photographerDayText, photographerShownName } from "../js/photographers.js";
import { typedSearch } from "./typed-search.js";

function photographersProblem(code) {
  switch (code) {
    case "stale_request": return "";
    case "access_denied": return "Only admins can see and change who is a photographer.";
    case "invalid_search": return "Type at least two letters of the name or email, or one Chinese character.";
    case "conflict": return "This changed since the list was loaded. The list is reloaded; check it and try again.";
    case "busy": return "A change is already in progress. Wait for its result.";
    case "unconfirmed": return "We could not confirm that change. The list is reloaded; check it before trying again.";
    default: return "Photographers could not be loaded. Check your connection and reload.";
  }
}
const shown = photographerShownName;

// `accounts` is the admins' account search (js/admins.js): the same search as on the Admins page.
// `searchDelay` is how long after the last key a search is sent; the tests wait for none.
export function photographersView(mainEl, { service, accounts = null, context = {}, searchDelay } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-sessions-admin" aria-labelledby="photographers-title">
      <header class="app-state">
        <p class="app-eyebrow">Club</p><h1 id="photographers-title">Photographers</h1>
        <p>Photographers add photos to the club's galleries. A member asks on the Photos page and an admin answers here, or an admin makes someone a photographer directly.</p>
        <p class="app-muted">It counts at once. To see Photos in their menu, the person presses "Refresh my access" at the bottom of any page, or signs out and in again.</p>
      </header>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <section class="app-state" aria-labelledby="photographers-requests"><h2 id="photographers-requests">Requests</h2>
        <div data-photographers-requests aria-busy="true"></div></section>
      <section class="app-state" aria-labelledby="photographers-current"><h2 id="photographers-current">Current photographers</h2>
        <div data-photographers-list aria-busy="true"></div></section>
      <section class="app-state" aria-labelledby="photographers-add"><h2 id="photographers-add">Make someone a photographer</h2>
        <form data-photographers-search class="app-sessions-fields">
          <div class="app-sessions-field"><label for="photographers-q">Find an account by name or email</label>
            <p id="photographers-q-help" class="app-muted">The name is the one the person shows on the sign-up lists, or their Chinese name. Results appear as you type.</p>
            <input id="photographers-q" name="q" type="search" autocomplete="off" maxlength="80" aria-describedby="photographers-q-help"></div>
          <button type="submit" class="app-button">Search</button>
        </form>
        <div data-photographers-found aria-live="polite"></div></section>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const requestsEl = section.querySelector("[data-photographers-requests]");
  const list = section.querySelector("[data-photographers-list]");
  const foundEl = section.querySelector("[data-photographers-found]");
  const notice = createNotice(section.querySelector("[data-sessions-status]"), section.querySelector("[data-sessions-error]"));
  const say = notice.say;
  const available = ["list", "set", "decline"].every((name) => typeof service?.[name] === "function");
  const searchable = typeof accounts?.find === "function";
  const controllers = new Set();
  let disposed = false;
  let loaded = null;     // { requests, photographers } as last read
  let found = null;      // the accounts the search found, or null before a search
  let busy = false;
  let generation = 0;
  const current = () => !disposed && !context.signal?.aborted && mainEl.contains(section)
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };
  function controls() {
    for (const control of section.querySelectorAll("button, input")) {
      control.disabled = busy || !available || (!searchable && Boolean(control.closest("[data-photographers-search]")));
    }
    for (const part of [requestsEl, list]) part.setAttribute("aria-busy", busy ? "true" : "false");
  }
  // A person's line: the name they are known by, their Chinese name, their email, and what else is said of them.
  const who = (person) => html`<span>${shown(person)}${person.alias
    ? html` <span class="app-admins-alias" lang="zh-Hans" translate="no" data-photographer-alias>${person.alias}</span>` : null}${
    shown(person) !== person.email ? html` <span class="app-muted">${person.email}</span>` : null}</span>`;
  function renderFound() {
    const holders = new Set((loaded?.photographers || []).map((person) => person.id));
    const waiting = new Set((loaded?.requests || []).map((person) => person.id));
    mount(foundEl, found === null ? null : found.length === 0 ? html`<p data-photographers-none>No account matches. They need to sign in to the app once first.</p>`
      : html`<ul class="app-sessions-found" data-photographers-results>${found.map((account) => html`<li data-photographer-account="${account.id}">
        ${who(account)}
        ${holders.has(account.id) ? html`<span class="app-muted">already a photographer</span>`
          : html`<button type="button" class="app-button" data-photographer-add="${account.id}">Make ${shown(account)} a photographer</button>${
            waiting.has(account.id) ? html` <span class="app-muted">has asked</span>` : null}`}</li>`)}</ul>`);
  }
  function render() {
    mount(requestsEl, !loaded ? null : loaded.requests.length === 0 ? html`<p data-photographers-no-requests>No request is waiting.</p>`
      : html`<ul class="app-sessions-found">${loaded.requests.map((person) => html`<li data-photographer-request="${person.id}">
        ${who(person)}
        <span class="app-muted" data-photographer-asked>Asked on ${photographerDayText(person.requestedAt)}</span>
        ${person.note ? html`<span data-photographer-note translate="no">${person.note}</span>` : null}
        <span class="app-pickup-actions">
          <button type="button" class="app-button app-pickup-primary" data-photographer-approve="${person.id}">Approve</button>
          <button type="button" class="app-button" data-photographer-decline="${person.id}">Decline</button></span></li>`)}</ul>`);
    mount(list, !loaded ? null : loaded.photographers.length === 0 ? html`<p data-photographers-nobody>Nobody is a photographer yet.</p>`
      : html`<ul class="app-sessions-found">${loaded.photographers.map((person) => html`<li data-photographer-holder="${person.id}">
        ${who(person)}
        ${person.since ? html`<span class="app-muted" data-photographer-since>Since ${photographerDayText(person.since)}</span>` : null}
        <button type="button" class="app-button" data-photographer-remove="${person.id}">Remove photographer</button></li>`)}</ul>`);
    renderFound();
    controls();
  }
  // A search run by typing. The field stays usable, so this never sets `busy` and draws the
  // results alone. A newer search replaces an older one, and an answer that arrives after
  // something else began is dropped.
  let typedTicket = 0;
  let typedRequest = null;
  function dropTyped() {
    typedTicket += 1;
    if (typedRequest) { typedRequest.abort(); controllers.delete(typedRequest); typedRequest = null; }
  }
  function searchTyped(text) {
    if (busy || !current() || !available || !searchable) return;
    dropTyped();
    if (adminSearchPattern(text) === null) {
      // Too short to search for: nothing is asked, and the results for an earlier text go.
      if (found !== null) { found = null; renderFound(); }
      return;
    }
    const ticket = typedTicket;
    const request = new AbortController(); controllers.add(request); typedRequest = request;
    accounts.find(text, { signal: request.signal }).then((results) => {
      if (ticket !== typedTicket || busy || !current()) return;
      found = results; renderFound();
      say("");
    }, (error) => {
      if (ticket !== typedTicket || busy || !current()) return;
      say(photographersProblem(error?.code), true);
    }).finally(() => {
      controllers.delete(request);
      if (typedRequest === request) typedRequest = null;
    });
  }
  const typing = typedSearch(section, "#photographers-q", searchTyped, searchDelay === undefined ? {} : { delay: searchDelay });
  async function load(message = "", failed = false) {
    if (!current() || !available) return;
    const ticket = ++generation;
    busy = true; controls();
    if (!message) say("Loading photographers…");
    try {
      const answer = await service.list({ signal: signal() });
      if (ticket !== generation || !current()) return;
      loaded = answer; busy = false; render();
      say(message, failed, Boolean(message));
    } catch (error) {
      if (ticket !== generation || !current()) return;
      loaded = null; busy = false; render();
      say(photographersProblem(error?.code), true);
    }
  }
  // One change: `person` as the page showed them, `run` the call, `done` what to say when it is confirmed.
  async function change(person, run, done) {
    if (busy || !person) return;
    typing.cancel(); dropTyped();
    busy = true; controls();
    say("Saving…");
    let message = "";
    let failed = false;
    try {
      await run(person.id);
      message = done(shown(person));
    } catch (error) {
      message = photographersProblem(error?.code);
      failed = true;
    }
    if (!current()) return;
    found = null; busy = false;
    await load(message, failed);
  }
  const among = (people, id) => (people || []).find((person) => person.id === id);
  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || button.type === "submit" || !current()) return;
    const give = (id) => service.set(id, true, { signal: signal() });
    if (button.dataset.photographerApprove) {
      void change(among(loaded?.requests, button.dataset.photographerApprove), give, (name) => `${name} is now a photographer.`);
    } else if (button.dataset.photographerDecline) {
      void change(among(loaded?.requests, button.dataset.photographerDecline), (id) => service.decline(id, { signal: signal() }),
        (name) => `The request of ${name} was declined.`);
    } else if (button.dataset.photographerRemove) {
      void change(among(loaded?.photographers, button.dataset.photographerRemove), (id) => service.set(id, false, { signal: signal() }),
        (name) => `${name} is no longer a photographer.`);
    } else if (button.dataset.photographerAdd) {
      void change(among(found, button.dataset.photographerAdd), give, (name) => `${name} is now a photographer.`);
    }
  });
  section.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !current() || !available || !searchable) return;
    // Enter or the button: the search runs at once, in place of one that typing started.
    typing.cancel(); dropTyped();
    busy = true; controls();
    say("Searching…");
    accounts.find(event.target.elements.namedItem("q").value, { signal: signal() }).then((results) => {
      if (!current()) return;
      found = results; busy = false; render();
      say(results.length ? `${results.length} found.` : "No account matches.", false, true);
    }, (error) => {
      if (!current()) return;
      busy = false; controls();
      say(photographersProblem(error?.code), true, true);
    });
  });
  if (!available) { controls(); say(photographersProblem("load_failed"), true); }
  else void load();
  return () => {
    disposed = true; typing.dispose(); typedTicket += 1; notice.dispose(); generation += 1;
    for (const controller of controllers) controller.abort();
  };
}
