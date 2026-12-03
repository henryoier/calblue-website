// Drafts from the schedule: suggested sessions, created as drafts with one button.
// All wording here is new copy.
import { html, mount } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { draftSuggestions } from "../js/drafts.js";
import { sessionClockText, sessionDayText, sessionTypeLabel } from "../js/sessions.js";

const DRAFT_PAGES = 3;   // management pages read to know what exists: the 60 newest sessions

function draftProblem(error) {
  switch (error?.code) {
    case "stale_request": return "";
    case "access_denied": return "Only admins and team organisers can create sessions.";
    case "invalid_pickup": return error.fields?._form || Object.values(error.fields || {})[0]
      || "Its details were refused. Create it by hand on Manage sessions.";
    case "pickup_conflict": return "Something changed while it was being created. Reload and try again.";
    case "save_unconfirmed": return "We could not confirm that it was created. Check Manage sessions before trying again.";
    default: return "The sessions could not be loaded. Check your connection and reload.";
  }
}
const when = (suggestion, now) => {
  const session = { start_time: suggestion.details.start_time, timezone: suggestion.details.timezone };
  return `${sessionDayText(session, now)}, ${sessionClockText(session.start_time, session.timezone, true)}`;
};

export function sessionDraftsView(mainEl, { service, loadFixtures = null, context = {}, now = () => Date.now() } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-sessions-admin" aria-labelledby="drafts-title">
      <p><a href="#/manage/pickup">Manage sessions</a></p>
      <header class="app-state">
        <p class="app-eyebrow">Organise</p><h1 id="drafts-title">Drafts from the schedule</h1>
        <p>Sessions that are coming up and do not exist yet: the weekly training and pickup, as copies of the latest ones,
          and the league games listed on the club's site.</p>
        <p class="app-muted">Nothing is created until you press the button. Each one is created as a draft: nobody sees it
          or signs up for it until you publish it on Manage sessions.</p>
      </header>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-drafts-body aria-busy="true"></div>
      <div class="app-sessions-actions">
        <button type="button" class="app-button" data-drafts-action="reload">Reload</button>
      </div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const body = section.querySelector("[data-drafts-body]");
  const notice = createNotice(section.querySelector("[data-sessions-status]"), section.querySelector("[data-sessions-error]"));
  const available = ["options", "list", "save"].every((name) => typeof service?.[name] === "function");
  const controllers = new Set();
  let disposed = false;
  let busy = false;
  let generation = 0;
  let suggestions = null;
  let unread = [];        // schedules that could not be read
  let results = [];       // what the last press of the button did
  const current = () => !disposed && !context.signal?.aborted && mainEl.contains(section)
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };
  const chosen = () => [...body.querySelectorAll("input[data-draft-key]")].filter((box) => box.checked).map((box) => box.dataset.draftKey);

  function controls() {
    for (const control of section.querySelectorAll("button, input")) control.disabled = busy || !available;
    body.setAttribute("aria-busy", busy ? "true" : "false");
    const create = body.querySelector("[data-drafts-create]");
    if (!create) return;
    const count = chosen().length;
    create.textContent = count === 1 ? "Create 1 draft" : `Create ${count} drafts`;
    if (count === 0) create.disabled = true;
  }

  function line(suggestion) {
    const teams = suggestion.teams.length
      ? `Teams: ${suggestion.teams.map((team) => `${team.name} (${team.capacity})`).join(", ")}` : "One sign-up list";
    const from = suggestion.kind === "weekly"
      ? `A copy of the one on ${sessionDayText(suggestion.from, now())}`
      : [`From the ${suggestion.from.source} schedule`, suggestion.from.competition, suggestion.from.venue].filter(Boolean).join(" · ");
    return html`<li class="app-sessions-row" data-draft="${suggestion.key}">
      <label><input type="checkbox" data-draft-key="${suggestion.key}" checked>
        <span class="app-sessions-type">${sessionTypeLabel(suggestion.type)}</span>
        <strong>${suggestion.title.trim() || "Untitled session"}</strong></label>
      <p data-draft-when>${when(suggestion, now())}</p>
      <p class="app-muted" data-draft-from>${from} · ${teams}</p>
    </li>`;
  }

  function render() {
    mount(body, suggestions === null ? null : html`
      ${unread.map((label) => html`<p class="app-muted" data-drafts-unread>The ${label} schedule could not be read, so its games are not suggested.</p>`)}
      ${results.length ? html`<section class="app-state" aria-labelledby="drafts-done"><h2 id="drafts-done">Done</h2>
        <ul data-drafts-results>${results.map((result) => html`<li>${result.created ? "Created as a draft" : "Not created"}: ${
          result.title}, ${result.when}${result.problem ? `. ${result.problem}` : ""}</li>`)}</ul>
        <p><a href="#/manage/pickup" data-drafts-review>Review and publish on Manage sessions</a></p></section>` : null}
      ${suggestions.length ? html`<section class="app-state" aria-labelledby="drafts-suggested"><h2 id="drafts-suggested">Suggested</h2>
        <ul class="app-sessions-rows">${suggestions.map(line)}</ul>
        <div class="app-sessions-actions"><button type="button" class="app-button" data-drafts-create></button></div></section>`
        : html`<p data-drafts-none>Nothing to suggest: the sessions of the next eight days and the coming league games already exist.</p>`}`);
    controls();
  }

  async function load(message = "", failed = false) {
    if (!current() || !available) return;
    const ticket = ++generation;
    busy = true; controls();
    if (!message) notice.say("Working out what is missing…");
    try {
      const options = await service.options({ signal: signal() });
      const rows = [];
      for (let page = 0; page < DRAFT_PAGES; page += 1) {
        const listed = await service.list({ offset: rows.length, signal: signal() });
        rows.push(...listed.rows);
        if (!listed.hasMore) break;
      }
      // A schedule that cannot be read never hides the weekly sessions.
      let schedule = { fixtures: [], failed: [] };
      if (typeof loadFixtures === "function") {
        try { schedule = await loadFixtures({ signal: signal() }); } catch { schedule = { fixtures: [], failed: ["league"] }; }
      }
      if (ticket !== generation || !current()) return;
      unread = schedule.failed;
      suggestions = draftSuggestions({ rows, fixtures: schedule.fixtures, options, now: now() });
      busy = false; render();
      notice.say(message, failed, Boolean(message));
    } catch (error) {
      if (ticket !== generation || !current()) return;
      suggestions = null; busy = false; render();
      notice.say(draftProblem(error), true);
    }
  }

  async function create() {
    const wanted = new Set(chosen());
    const list = (suggestions || []).filter((suggestion) => wanted.has(suggestion.key));
    if (busy || !list.length) return;
    busy = true; controls();
    const done = [];
    for (const [index, suggestion] of list.entries()) {
      notice.say(`Creating draft ${index + 1} of ${list.length}…`);
      const result = { title: suggestion.title.trim() || "Untitled session", when: when(suggestion, now()), created: false, problem: "" };
      done.push(result);
      try {
        await service.save(suggestion.details, { row: null, type: suggestion.type, teams: suggestion.teams, signal: signal() });
        result.created = true;
      } catch (error) {
        if (!current()) return;
        result.problem = draftProblem(error);
        // After an answer that never arrived, nothing more is sent until the list has been read again.
        if (error?.code === "save_unconfirmed" || error?.code === "stale_request") break;
      }
      if (!current()) return;
    }
    results = done;
    const made = done.filter((result) => result.created).length;
    const missed = list.length - made;
    busy = false;
    await load(missed ? `${made} of ${list.length} drafts created. See what was not created below.`
      : made === 1 ? "1 draft created. Publish it on Manage sessions when sign-up should start."
        : `${made} drafts created. Publish each on Manage sessions when sign-up should start.`, missed > 0);
  }

  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || !current()) return;
    if (button.dataset.draftsAction === "reload") { results = []; void load(); }
    else if (button.hasAttribute("data-drafts-create")) void create();
  });
  section.addEventListener("change", (event) => { if (event.target.matches("input[data-draft-key]")) controls(); });

  if (!available) notice.say(draftProblem(null), true);
  else void load();
  return () => { disposed = true; notice.dispose(); generation += 1; for (const controller of controllers) controller.abort(); };
}
