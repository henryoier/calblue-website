// The Admins page: who is an admin, and making another signed-up account one.
// All wording here is new copy.
import { html, mount } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { adminSearchPattern, adminShownName } from "../js/admins.js";
import { leagueLinksBlock } from "./league-admin.js";
import { typedSearch } from "./typed-search.js";

function adminProblem(code) {
  switch (code) {
    case "stale_request": return "";
    case "access_denied": return "Only admins can see and change who is an admin.";
    case "invalid_search": return "Type at least two letters of the name or email, or one Chinese character.";
    case "own_role": return "You cannot change your own admin role. Ask another admin.";
    case "changed": return "This account changed since the list was loaded. The list is reloaded; check it and try again.";
    case "busy": return "A change is already in progress. Wait for its result.";
    case "unconfirmed": return "We could not confirm that change. The list is reloaded; check it before trying again.";
    default: return "Accounts could not be loaded. Check your connection and reload.";
  }
}
// The name people know the account's owner by: the one on the sign-up lists.
const adminName = adminShownName;

// `league` is the league service (js/league.js). With it, the page also lists who is linked to
// which league player, and an admin can remove a link (views/league-admin.js).
// `searchDelay` is how long after the last key a search is sent; the tests wait for none.
export function adminsView(mainEl, { service, context = {}, self = null, league = null, searchDelay } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-sessions-admin" aria-labelledby="admins-title">
      <header class="app-state">
        <p class="app-eyebrow">Club</p><h1 id="admins-title">Admins</h1>
        <p>Admins create and publish sessions, run check-in, move and add players, set fees and make other admins.</p>
        <p class="app-muted">Someone has to sign in to the app once before they can be made an admin. After the change
          they press "Refresh my access" at the bottom of any page, or sign out and in again, to get the admin screens.</p>
      </header>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <section class="app-state" aria-labelledby="admins-current"><h2 id="admins-current">Current admins</h2>
        <div data-admins-list aria-busy="true"></div></section>
      <section class="app-state" aria-labelledby="admins-add"><h2 id="admins-add">Make someone an admin</h2>
        <form data-admins-search class="app-sessions-fields">
          <div class="app-sessions-field"><label for="admins-q">Find an account by name or email</label>
            <p id="admins-q-help" class="app-muted">The name is the one the person shows on the sign-up lists, or their Chinese name. Results appear as you type.</p>
            <input id="admins-q" name="q" type="search" autocomplete="off" maxlength="80" aria-describedby="admins-q-help"></div>
          <button type="submit" class="app-button">Search</button>
        </form>
        <div data-admins-found aria-live="polite"></div></section>
      <div data-admins-league></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const list = section.querySelector("[data-admins-list]");
  const foundEl = section.querySelector("[data-admins-found]");
  const notice = createNotice(section.querySelector("[data-sessions-status]"), section.querySelector("[data-sessions-error]"));
  const say = notice.say;
  const available = ["list", "find", "setAdmin"].every((name) => typeof service?.[name] === "function");
  const controllers = new Set();
  let disposed = false;
  let admins = null;
  let found = null;
  let busy = false;
  let generation = 0;
  const current = () => !disposed && !context.signal?.aborted && mainEl.contains(section)
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };
  function controls() {
    // The league links below have their own busy state (views/league-admin.js).
    for (const control of section.querySelectorAll("button, input")) {
      if (!control.closest("[data-admins-league]")) control.disabled = busy || !available;
    }
    list.setAttribute("aria-busy", busy ? "true" : "false");
  }
  const line = (account, action) => html`<li data-admin-account="${account.id}">
    <span>${adminName(account)}${account.alias ? html` <span class="app-admins-alias" lang="zh-Hans" translate="no" data-admin-alias>${account.alias}</span>` : null}${
      adminName(account) !== account.email ? html` <span class="app-muted">${account.email}</span>` : null}</span>
    ${action}</li>`;
  function renderFound() {
    mount(foundEl, found === null ? null : found.length === 0 ? html`<p data-admins-none>No account matches. They need to sign in to the app once first.</p>`
      : html`<ul class="app-sessions-found" data-admins-results>${found.map((account) => line(account, account.admin
        ? html`<span class="app-muted">already an admin</span>`
        : html`<button type="button" class="app-button" data-admin-add="${account.id}">Make ${adminName(account)} an admin</button>`))}</ul>`);
  }
  function render() {
    mount(list, !admins ? null : admins.length === 0 ? html`<p>No account is an admin.</p>`
      : html`<ul class="app-sessions-found">${admins.map((account) => line(account, account.id === self
        ? html`<span class="app-muted" data-admin-self>you</span>`
        : html`<button type="button" class="app-button" data-admin-remove="${account.id}">Remove admin</button>`))}</ul>`);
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
    if (busy || !current() || !available) return;
    dropTyped();
    if (adminSearchPattern(text) === null) {
      // Too short to search for: nothing is asked, and the results for an earlier text go.
      if (found !== null) { found = null; renderFound(); }
      return;
    }
    const ticket = typedTicket;
    const request = new AbortController(); controllers.add(request); typedRequest = request;
    service.find(text, { signal: request.signal }).then((results) => {
      if (ticket !== typedTicket || busy || !current()) return;
      found = results; renderFound();
      say("");
    }, (error) => {
      if (ticket !== typedTicket || busy || !current()) return;
      say(adminProblem(error?.code), true);
    }).finally(() => {
      controllers.delete(request);
      if (typedRequest === request) typedRequest = null;
    });
  }
  const typing = typedSearch(section, "#admins-q", searchTyped, searchDelay === undefined ? {} : { delay: searchDelay });
  async function load(message = "", failed = false) {
    if (!current() || !available) return;
    const ticket = ++generation;
    busy = true; controls();
    if (!message) say("Loading admins…");
    try {
      const loaded = await service.list({ signal: signal() });
      if (ticket !== generation || !current()) return;
      admins = loaded; busy = false; render();
      say(message, failed, Boolean(message));
    } catch (error) {
      if (ticket !== generation || !current()) return;
      admins = null; busy = false; render();
      say(adminProblem(error?.code), true);
    }
  }
  async function change(account, admin) {
    if (busy || !account) return;
    typing.cancel(); dropTyped();
    busy = true; controls();
    say("Saving…");
    let message = "";
    let failed = false;
    try {
      const saved = await service.setAdmin(account.id, admin, { roles: account.roles, self, signal: signal() });
      // By the name the row showed: the saved account row carries no player name.
      const shown = adminName({ ...saved, player: account.player });
      message = admin ? `${shown} is now an admin.` : `${shown} is no longer an admin.`;
    } catch (error) {
      message = adminProblem(error?.code);
      failed = true;
    }
    if (!current()) return;
    found = null; busy = false;
    await load(message, failed);
  }
  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || button.type === "submit" || !current()) return;
    if (button.dataset.adminAdd) void change(found?.find((account) => account.id === button.dataset.adminAdd), true);
    else if (button.dataset.adminRemove) void change(admins?.find((account) => account.id === button.dataset.adminRemove), false);
  });
  section.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !current() || !available) return;
    // Enter or the button: the search runs at once, in place of one that typing started.
    typing.cancel(); dropTyped();
    busy = true; controls();
    say("Searching…");
    service.find(event.target.elements.namedItem("q").value, { signal: signal() }).then((results) => {
      if (!current()) return;
      found = results; busy = false; render();
      say(results.length ? `${results.length} found.` : "No account matches.", false, true);
    }, (error) => {
      if (!current()) return;
      busy = false; controls();
      say(adminProblem(error?.code), true, true);
    });
  });
  if (!available) say(adminProblem("load_failed"), true);
  else void load();
  const leaguePart = league ? leagueLinksBlock(section.querySelector("[data-admins-league]"), { league, isCurrent: current }) : null;
  return () => {
    disposed = true; typing.dispose(); typedTicket += 1; notice.dispose(); generation += 1;
    for (const controller of controllers) controller.abort();
    leaguePart?.dispose();
  };
}
