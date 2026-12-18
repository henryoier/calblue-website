// Screens for the people who run a session: the list of sessions to finish, and a session's roster
// with finishing. Nobody is ticked off: the list is the attendance, and it is locked at kick-off. The database decides who may use them; these screens only ask and show the answer.
// All wording here is new copy.
import { html, mount, raw } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { sessionId, sessionAvatar, sessionAttendanceLabel, sessionClockText, sessionCountsText, sessionDayText, sessionFeeText, sessionWaitLabel,
  sessionGuestName, sessionNamePattern, sessionNotPlayedText, sessionPlayedText, sessionPreviewGroups, sessionProblemText,
  sessionTypeLabel } from "../js/sessions.js?v=20261218a";
import { typedSearch } from "./typed-search.js";

const runTitle = (session) => session.title.trim() || "Untitled session";
const runName = (person) => person.display_name.trim() || "Unnamed player";
const runCharges = (count) => `${count} ${count === 1 ? "charge" : "charges"}`;

function runScreen(mainEl, section, context) {
  let disposed = false;
  const notice = createNotice(section.querySelector("[data-sessions-status]"), section.querySelector("[data-sessions-error]"));
  const routeCurrent = () => !disposed && !context.signal?.aborted
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  return {
    current: () => routeCurrent() && mainEl.contains(section),
    dispose: () => { disposed = true; notice.dispose(); },
    say: notice.say,
  };
}

/** Sessions past kick-off that this account may check in and finish. */
export function sessionsRunView(mainEl, { service, context = {} } = {}) {
  mount(mainEl, html`
    <section class="app-sessions" aria-labelledby="run-title">
      <header class="app-state">
        <p class="app-eyebrow">Run a session</p><h1 id="run-title">Sessions to finish</h1>
        <p>Sessions appear here after kick-off, for admins and for a session's captains. A session's list is
          locked at kick-off, and everyone on it counts as having played. Finishing a session makes that final.</p>
      </header>
      <div class="app-sessions-actions">
        <button type="button" class="app-button" data-sessions-action="reload">Reload</button>
        <a href="#/sessions">All sessions</a>
      </div>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-run-list aria-busy="true"></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const list = section.querySelector("[data-run-list]");
  const reload = section.querySelector('[data-sessions-action="reload"]');
  const view = runScreen(mainEl, section, context);
  const available = typeof service?.toFinish === "function";
  let controller = null;
  let generation = 0;

  async function load() {
    if (!view.current() || !available) return;
    const ticket = ++generation;
    controller?.abort();
    controller = new AbortController();
    reload.disabled = true; list.setAttribute("aria-busy", "true");
    view.say("Loading sessions…");
    try {
      const due = await service.toFinish({ signal: controller.signal });
      if (ticket !== generation || !view.current()) return;
      mount(list, due.sessions.length ? html`<ul class="app-sessions-rows">${due.sessions.map((session) => html`
        <li class="app-sessions-row" data-run-row="${session.id}">
          <p class="app-sessions-type">${sessionTypeLabel(session.game_type)}</p>
          <h2>${runTitle(session)}</h2>
          <p>${sessionDayText(session)}, kick-off ${sessionClockText(session.start_time, session.timezone, true)}</p>
          <p>${sessionCountsText(session.counts, true)}</p>
          <p><a href="#/sessions/${session.id}/check-in">Open the roster</a></p>
        </li>`)}</ul>` : html`<p>Nothing to finish.</p>`);
      view.say("");
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      mount(list, null);
      view.say(sessionProblemText(error?.code, true), true);
    } finally {
      if (ticket === generation && view.current()) { reload.disabled = false; list.setAttribute("aria-busy", "false"); }
    }
  }

  reload.addEventListener("click", () => { if (view.current()) void load(); });
  if (!available) view.say(sessionProblemText("load_failed", true), true);
  else void load();
  return () => { view.dispose(); generation += 1; controller?.abort(); };
}

/**
 * One session's roster for the people who run it, then finishing it.
 * `searchDelay` is how long after the last key a search is sent; the tests wait for none.
 * `finish` false leaves finishing out: no Finish section and no link to the sessions to finish
 * (the first version counts attendance by the quarter; app/config.js, SESSION_FINISH_ENABLED).
 */
export function sessionCheckInView(mainEl, { service, people = null, context = {}, session: requested, searchDelay, finish: finishing = true } = {}) {
  const key = sessionId(requested);
  const withFinish = finishing === true;
  mount(mainEl, html`
    <section class="app-sessions app-sessions-checkin" aria-labelledby="checkin-title">
      <p class="app-sessions-back">${withFinish ? html`<a href="#/sessions/run">Sessions to finish</a>` : html`<a href="#/manage">Manage sessions</a>`}${
        key ? html` <a href="#/sessions/${key}">Session page</a>` : null}</p>
      <div data-checkin-body aria-busy="true"><h1 id="checkin-title">Roster</h1></div>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const body = section.querySelector("[data-checkin-body]");
  const view = runScreen(mainEl, section, context);
  const available = ["detail", "addPlayer", ...(withFinish ? ["preview", "finish"] : [])].every((name) => typeof service?.[name] === "function");
  const canFind = typeof people?.find === "function" && typeof people?.addGuest === "function";
  const canMove = typeof service?.move === "function";
  // The staff correction is never a shortcut for the organiser's own players or phone names.
  const canRemove = (row) => typeof service?.removePlayer === "function" && data.viewer.isAdmin && open()
    && !data.session.started && row?.attendance === "unknown" && row.status === "registered"
    && !data.players.some((player) => player.id === row.player_id);
  const controllers = new Set();
  let data = null;
  let preview = null;      // shown after "Finish session", or for a finished session
  let found = null;        // search results for a walk-in
  let wanted = "";         // the name those results are for: the search field keeps it when the page is drawn again
  let rosterQuery = "";   // local, never submitted to the people service
  let rosterTeam = "all";
  let generation = 0;
  let busy = false;

  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };
  const playing = () => data.roster.filter((row) => row.status === "registered" && ["player", "keeper"].includes(row.participation));
  const counts = () => {
    const rows = playing();
    const of = (attendance) => rows.filter((row) => row.attendance === attendance).length;
    return { signed_up: rows.length, present: of("present"), absent: of("absent"), excused: of("excused"), unmarked: of("unknown") };
  };
  // Marks can change until the session is marked as played. A session marked as played but not
  // yet finished ("completed") keeps its marks and can still be finished. "locked" is finished.
  const open = () => ["published", "reg_closed"].includes(data.session.status);
  const teams = () => data.session.teams || [];
  const teamName = (id) => teams().find((team) => team.id === id)?.name || "";
  const teamOptions = (chosen, none) => html`${none ? html`<option value="">${none}</option>` : null}${
    teams().map((team) => html`<option value="${team.id}"${team.id === chosen ? raw(" selected") : null}>${team.name} (${team.taken} of ${team.capacity})</option>`)}`;
  const finished = () => data.session.status === "locked";
  // The list is the attendance: once a session has started, whoever is on it and not marked played.
  const counted = () => data.session.started && data.session.status !== "cancelled";

  // Preview the same limits as add_session_player / move_session_player and session_sync_limits
  // (0006). A transfer doesn't add a player, but the old team's limit never shrinks. Automatic
  // placement prefers the most free seats, then fewer players, then the original team order.
  function impact(teamId, moving = false) {
    const { capacity, places_taken: taken } = data.session;
    const available = (team) => team.capacity - team.taken;
    const target = teamId ? teams().find((team) => team.id === teamId)
      : [...teams()].sort((a, b) => available(b) - available(a) || a.taken - b.taken)[0];
    const growth = target ? Math.max(0, 1 - available(target)) : 0;
    const seats = taken + (moving ? 0 : 1);
    const next = target ? Math.max(seats, teams().reduce((sum, team) => sum + team.capacity, growth)) : seats;
    const changes = [];
    if (growth) changes.push(`${target.name} limit: ${target.capacity} → ${target.capacity + growth}`);
    if (capacity != null && next > capacity) changes.push(`Session limit: ${capacity} → ${next}`);
    return changes.join(" · ");
  }

  function updateChoice(select) {
    const moving = select.hasAttribute("data-checkin-team");
    const row = select.closest("li");
    const changed = !moving || (select.value && select.value !== select.dataset.current);
    if (moving) row.querySelector("[data-checkin-move]").hidden = !changed;
    row.querySelector("[data-checkin-impact]").textContent = changed ? impact(select.value, moving) : "";
  }

  function updateWalkInImpact() {
    const note = impact(body.querySelector("#walkin-team")?.value);
    for (const place of body.querySelectorAll("[data-walkin-impact]")) place.textContent = note;
  }

  function controls() {
    for (const control of body.querySelectorAll("button, input, select")) control.disabled = busy;
    body.setAttribute("aria-busy", busy ? "true" : "false");
  }

  /**
   * One player of the roster: a line with the name and, in a session with teams, the team.
   * What can be done with the player (another team, off the list) opens under the line when it
   * is tapped, so that a list of forty names is forty lines. A player nothing can be done with
   * is the line alone.
   */
  function playerRow(row) {
    const move = teams().length > 0 && open() && canMove;
    const remove = canRemove(row);
    const line = html`<span class="app-checkin-initials" aria-hidden="true" data-initials="${sessionAvatar(runName(row)).text}"></span><span class="app-checkin-name">${
      row.jersey_number === null ? null : html`<span class="app-sessions-number">#${row.jersey_number}</span> `}<span translate="no">${runName(row)}</span>${
      row.positions.length ? html` <span class="app-muted">${row.positions.join(", ")}</span>` : null}${
      // No screen marks anyone; a mark made in the database is still shown.
      ["absent", "excused"].includes(row.attendance)
        ? html`: <strong data-checkin-mark>${sessionAttendanceLabel(row.attendance)}</strong>` : null}${
      row.billable ? null : html` <span class="app-muted">no account</span>`}</span>${
      // A team's name is what an organiser typed: it is never translated.
      !teams().length ? null : teamName(row.team_id)
        ? html` <span class="app-muted app-checkin-team" data-checkin-team-name translate="no">${teamName(row.team_id)}</span>`
        : html` <span class="app-muted app-checkin-team" data-checkin-team-name>No team yet</span>`}`;
    return html`
      <li class="app-sessions-row app-checkin-row" data-checkin-row="${row.player_id}">
        ${move || remove ? html`<details class="app-checkin-manage" data-checkin-manage>
          <summary data-checkin-line>${line}</summary>
          <div class="app-checkin-controls">
            ${move ? html`<label>Team
              <select data-checkin-team="${row.player_id}" data-current="${row.team_id || ""}">${teamOptions(row.team_id, row.team_id ? null : "No team yet")}</select></label>
              <span id="move-${row.player_id}" class="app-checkin-impact" data-checkin-impact role="status"></span>
              <button type="button" class="app-button" data-checkin-move="${row.player_id}" aria-describedby="move-${row.player_id}" hidden>Confirm move</button>` : null}
            ${remove ? html`<button type="button" class="app-button" data-checkin-remove="${row.player_id}"
              aria-label="Take ${runName(row)} off the list">Take off</button>` : null}
          </div>
        </details>` : html`<p class="app-checkin-line" data-checkin-line>${line}</p>`}
      </li>`;
  }

  function leaveSection() {
    if (!data.viewer.canCheckIn || !data.canViewLeaveReasons || !data.leaves?.length) return null;
    return html`<details class="app-checkin-queue" data-checkin-leaves>
      <summary><strong><span>Leave notices</span> · ${data.leaves.length}</strong><span aria-hidden="true">⌄</span></summary>
      <p class="app-muted">Players in this session can see these reasons.</p>
      <ol>${data.leaves.map((row) => html`<li>
        <strong translate="no">${runName(row)}</strong>
        ${row.team_name ? html` · <span>Previous team</span>: <span translate="no">${row.team_name}</span>` : null}
        ${row.cancelled_at ? html` · <time datetime="${row.cancelled_at}">${sessionDayText({ start_time: row.cancelled_at,
          timezone: data.session.timezone })}, ${sessionClockText(row.cancelled_at, data.session.timezone)}</time>` : null}
        <div translate="no" data-checkin-leave-reason>${row.reason}</div>
      </li>`)}</ol>
    </details>`;
  }

  function waitingSection() {
    // The server supplies registration order. Neither team selection nor a roster search
    // changes it. A club's own teams may share a line; outside teams do not.
    const waiting = data.roster.filter((row) => row.status === "waitlisted");
    if (!waiting.length) return null;
    const { capacity, places_taken: taken } = data.session;
    const full = capacity != null && taken >= capacity;
    const seat = open() && (teams().length ? canMove : data.viewer.isAdmin);
    const first = waiting[0];
    const line = sessionWaitLabel(data.session, first.waiting_team_id);
    const next = waiting[1];
    const secondLine = next && sessionWaitLabel(data.session, next.waiting_team_id);
    return html`<details class="app-checkin-queue" data-checkin-queue data-full="${String(full)}">
      <summary>
        <strong>${waiting.length} waiting</strong>
        <span class="app-checkin-queue-action"><span>View waitlist</span><span>Hide waitlist</span></span>
        <span class="app-checkin-first" translate="no">${line ? `${line} · ` : ""}${runName(first)}${next
          ? `, ${secondLine && secondLine !== line ? `${secondLine} · ` : ""}${runName(next)}` : ""}</span>
        ${seat && full ? html`<span class="app-checkin-impact">Full. Adding a player raises the limit from ${capacity} to ${taken + 1}.</span>` : null}
      </summary>
      <ol data-checkin-waiting>${waiting.map((row) => {
        const label = sessionWaitLabel(data.session, row.waiting_team_id);
        return html`<li><span translate="no">${runName(row)}</span>${label
          ? html` <span class="app-muted" data-checkin-waiting-for="${row.player_id}">waiting for ${label}</span>` : null}${seat
          ? html`<div class="app-checkin-controls">
            ${teams().length ? html`<select data-waiting-team="${row.player_id}" aria-label="Team for ${runName(row)}">${teamOptions(row.waiting_team_id || null, null)}</select>` : null}
            <span id="seat-${row.player_id}" class="app-checkin-impact" data-checkin-impact role="status">${impact(row.waiting_team_id || teams()[0]?.id)}</span>
            <button type="button" class="app-button" data-checkin-seat="${row.player_id}" aria-describedby="seat-${row.player_id}">Give ${runName(row)} a place</button>
          </div>` : null}</li>`;
      })}</ol>
    </details>`;
  }

  // Keep all player rows in their original order. Filtering in place retains keyboard focus,
  // expanded controls and pending team choices, and never touches the queue or the directory.
  function filterRoster() {
    const query = rosterQuery.trim().toLowerCase();
    const outside = new Set(teams().filter((team) => team.outside).map((team) => team.id));
    const rows = playing();
    let shown = 0;
    body.querySelectorAll("[data-checkin-row]").forEach((element, index) => {
      const row = rows[index];
      const match = rosterTeam === "all" || rosterTeam === row.team_id || (rosterTeam === "outside" && outside.has(row.team_id));
      element.hidden = !match || !runName(row).toLowerCase().includes(query);
      if (!element.hidden) shown += 1;
    });
    for (const button of body.querySelectorAll("[data-roster-team]")) {
      button.setAttribute("aria-pressed", String(button.dataset.rosterTeam === rosterTeam));
    }
    const result = body.querySelector("[data-roster-result]");
    result.textContent = !rows.length ? "Nobody is signed up." : !shown ? "No matches on this roster." : `${shown} shown`;
    result.classList.toggle("app-visually-hidden", shown === rows.length && !query && rosterTeam === "all" && shown > 0);
  }

  function rosterSection() {
    const rows = playing();
    const outside = teams().filter((team) => team.outside);
    const filters = [{ id: "all", name: "All", count: rows.length },
      ...teams().map((team) => ({ id: team.id, name: team.name, count: team.taken, named: true }))];
    if (outside.length) filters.push({ id: "outside", name: "Outside teams", count: outside.reduce((sum, team) => sum + team.taken, 0) });
    if (!filters.some((filter) => filter.id === rosterTeam)) rosterTeam = "all";
    return html`
      <section class="app-checkin-roster" aria-labelledby="checkin-list-title">
        <h2 id="checkin-list-title" class="app-visually-hidden">Signed up (${rows.length})</h2>
        <label class="app-visually-hidden" for="roster-q">Search this roster by name</label>
        <input id="roster-q" type="search" placeholder="Search this roster by name" autocomplete="off" value="${rosterQuery}" aria-controls="checkin-players">
        ${teams().length ? html`<div class="app-checkin-filters" role="group" aria-label="Filter by team">
          ${filters.map((filter) => html`<button type="button" data-roster-team="${filter.id}" aria-controls="checkin-players">
            <span translate="${filter.named ? "no" : "yes"}">${filter.name}</span> <span>${filter.count}</span></button>`)}
        </div>` : null}
        <p role="status" data-roster-result></p>
        <ul id="checkin-players" class="app-sessions-rows app-checkin-rows">${rows.map(playerRow)}</ul>
      </section>`;
  }

  function rosterFooter() {
    return html`<div class="app-checkin-footer">
        ${data.session.status === "cancelled" ? null : html`<p class="app-muted" data-checkin-rule>${counted()
          ? "The list was locked at kick-off: nobody can be taken off it now, and everyone on it counts as having played."
          : "The list is the attendance. It is locked at kick-off: after that nobody can be taken off, and everyone on it counts as having played."}</p>`}
        <button type="button" class="app-button" data-checkin-action="reload">Reload</button>
      </div>`;
  }

  // What a search found, drawn on its own: a search run by typing puts it on the page without
  // drawing the field again.
  function walkInResults() {
    if (found === null) return null;
    if (found.length === 0) return html`<p data-walkin-none>No player has that name.</p>`;
    const taken = new Set(playing().map((row) => row.player_id));
    return html`<ul class="app-sessions-found" data-walkin-results>${found.map((person) => html`<li>${runName(person)}${
      person.chinese_name ? html` <span class="app-admins-alias" lang="zh-Hans" translate="no" data-walkin-alias>${person.chinese_name}</span>` : null}
      ${taken.has(person.id) ? html`<span class="app-muted">already signed up</span>`
        : html`<span class="app-checkin-impact" data-walkin-impact id="add-${person.id}"></span>
          <button type="button" class="app-button" data-walkin-add="${person.id}" aria-describedby="add-${person.id}">Add ${runName(person)}</button>`}</li>`)}</ul>`;
  }

  function walkInSection() {
    if (!data.viewer.isAdmin || !canFind || !open()) return null;
    return html`
      <details class="app-checkin-add" data-walkin-fold aria-labelledby="walkin-title">
        <summary id="walkin-title">Add someone to the list</summary>
        <p>They get a place. If the session is full, its limit goes up by one, so nobody loses a place.${
          data.session.started ? " Someone added after kick-off counts as having played." : ""}</p>
        ${teams().length ? html`<p><label>Team <select id="walkin-team">${teamOptions(null, "The team with the most room")}</select></label></p>` : null}
        <form data-walkin-search class="app-sessions-fields">
          <div class="app-sessions-field"><label for="walkin-q">Find a player by name</label>
            <p id="walkin-q-help" class="app-muted">The name on the lists, or the Chinese name. Results appear as you type.</p>
            <input id="walkin-q" name="q" type="search" autocomplete="off" maxlength="80" value="${wanted}"
              aria-describedby="walkin-q-help"></div>
          <button type="submit" class="app-button">Search</button>
        </form>
        <div data-walkin-found aria-live="polite">${walkInResults()}</div>
        <form data-walkin-guest class="app-sessions-fields">
          <div class="app-sessions-field"><label for="walkin-guest">Or add a guest who has no account</label>
            <input id="walkin-guest" name="name" type="text" autocomplete="off" maxlength="120"></div>
          <span class="app-checkin-impact" data-walkin-impact id="guest-impact" role="status"></span>
          <button type="submit" class="app-button" aria-describedby="guest-impact">Add guest</button>
        </form>
        <p class="app-muted">A guest's fee is recorded under their name but reaches nobody's bill. Collect it in person.</p>
      </details>`;
  }

  function finishSection() {
    const { session } = data;
    if (session.status === "cancelled") {
      return html`<section class="app-state"><h2>Finish session</h2><p>This session is cancelled. Nobody played and nobody is charged.</p></section>`;
    }
    const groups = preview ? sessionPreviewGroups(preview) : null;
    const lines = preview ? html`
      <p data-finish-fee>${preview.fee > 0 ? `Fee: ${sessionFeeText(preview.fee)} for each player who played.`
        : "No fee is set for this session, so nobody is charged."}</p>
      <h3 data-finish-played>Played (${groups.played.length})</h3>
      ${groups.played.length ? html`<ul class="app-sessions-people">${groups.played.map((line) => html`
        <li>${runName(line)}${sessionPlayedText(line) ? `: ${sessionPlayedText(line)}` : ""}</li>`)}</ul>` : html`<p>Nobody.</p>`}
      <h3 data-finish-not-played>Did not play (${groups.notPlayed.length})</h3>
      ${groups.notPlayed.length ? html`<ul class="app-sessions-people">${groups.notPlayed.map((line) => html`
        <li>${runName(line)}: ${sessionNotPlayedText(line)}</li>`)}</ul>` : html`<p>Nobody.</p>`}
      ${preview.players ? html`<p data-finish-total>${preview.finished ? "Written" : "To be written"}: ${
        runCharges(preview.players)}, ${sessionFeeText(preview.total)} in total.</p>` : null}` : null;
    if (finished()) {
      return html`<section class="app-state" aria-labelledby="finish-title">
        <h2 id="finish-title">Finished</h2>
        <p data-checkin-finished>This session is finished. Attendance is final.</p>${lines}</section>`;
    }
    return html`<section class="app-state" aria-labelledby="finish-title">
      <h2 id="finish-title">Finish session</h2>
      ${open() ? null : html`<p data-checkin-played>This session is marked as played. It still has to be finished.</p>`}
      ${!session.started ? html`<p data-finish-early>A session can be finished after kick-off.</p>`
        : !preview ? html`<p data-finish-intro>${session.fee > 0
            ? "Finishing makes the attendance final and writes the fee for each player who played. You see the list first."
            : "Finishing makes the attendance final. You see the list first."}</p>
          <button type="button" class="app-button" data-checkin-action="preview">Finish session</button>`
        : html`${lines}
          <p><strong>${preview.players ? "After this, attendance cannot be changed, and the charges appear on members' bills."
            : "After this, attendance cannot be changed."}</strong></p>
          <div class="app-sessions-actions">
            <button type="button" class="app-button" data-checkin-action="finish">${
              preview.players ? "Finalise and write charges" : "Finalise attendance"}</button>
            <button type="button" class="app-button" data-checkin-action="back">Back to the roster</button>
          </div>`}
    </section>`;
  }

  function render() {
    if (!data) { mount(body, html`<h1 id="checkin-title">Roster</h1>`); return; }
    const { session } = data;
    const queueOpen = body.querySelector("[data-checkin-queue]")?.open;
    const leavesOpen = body.querySelector("[data-checkin-leaves]")?.open;
    const addOpen = body.querySelector("[data-walkin-fold]")?.open;
    mount(body, html`
      <header class="app-sessions-head">
        <h1 id="checkin-title">Roster: ${runTitle(session)}</h1>
        <p class="app-muted" data-checkin-counts>${sessionCountsText(counts(), counted())}</p>
        <p class="app-muted"><span>${sessionTypeLabel(session.game_type)}</span> · <span>${sessionDayText(session)}, kick-off ${sessionClockText(session.start_time, session.timezone, true)}</span></p>
      </header>
      ${waitingSection()}${leaveSection()}${rosterSection()}${walkInSection()}${rosterFooter()}${withFinish ? finishSection() : null}`);
    if (leavesOpen) body.querySelector("[data-checkin-leaves]")?.setAttribute("open", "");
    if (queueOpen) body.querySelector("[data-checkin-queue]")?.setAttribute("open", "");
    if (addOpen) body.querySelector("[data-walkin-fold]")?.setAttribute("open", "");
    filterRoster(); updateWalkInImpact(); controls();
  }

  // Reads the roster again; for a finished session also what was charged.
  async function load(message = "", failed = false) {
    if (!view.current() || !available || !key) return;
    const ticket = ++generation;
    busy = true; controls();
    if (!message) view.say("Loading the roster…");
    try {
      const loaded = await service.detail(key, { signal: signal() });
      if (ticket !== generation || !view.current()) return;
      if (!loaded.viewer.canCheckIn) {
        data = null; preview = null; render();
        view.say("Only admins and this session's captains can open the roster.", true);
        return;
      }
      // What was charged is read for a finished session, where finishing is part of the screen.
      const done = withFinish && loaded.session.status === "locked";
      const charges = done ? await service.preview(key, { signal: signal() }) : null;
      if (ticket !== generation || !view.current()) return;
      data = loaded;
      if (done) preview = charges;
      render();
      view.say(message, failed, Boolean(message));
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      data = null; preview = null; render();
      view.say(sessionProblemText(error?.code, true), true);
    } finally {
      if (ticket === generation) { busy = false; if (view.current()) controls(); }
    }
  }

  // Runs one change, then reads the roster again and says what happened.
  async function act(run, words, { keepPreview = false } = {}) {
    if (busy || !data) return;
    busy = true; controls();
    view.say("Saving…");
    let message = "";
    let failed = false;
    try { message = words(await run()); } catch (error) {
      message = sessionProblemText(error?.code);
      failed = true;
    }
    if (!view.current()) return;
    if (!keepPreview) preview = null;
    await load(message, failed);
  }

  async function showPreview(message = "", failed = false) {
    if (busy || !data) return;
    busy = true; controls();
    if (!message) view.say("Working out who played…");
    try {
      const shown = await service.preview(key, { signal: signal() });
      if (!view.current()) return;
      preview = shown;
      busy = false; render();
      view.say(message, failed, Boolean(message));
      if (!message) section.querySelector("#finish-title")?.scrollIntoView?.({ block: "start" });
    } catch (error) {
      if (!view.current()) return;
      busy = false; controls();
      view.say(sessionProblemText(error?.code, true), true, true);
    }
  }

  async function finish() {
    if (busy || !data || !preview) return;
    busy = true; controls();
    view.say("Finishing…");
    try {
      const done = await service.finish(key, preview.players, preview.total, { signal: signal() });
      if (!view.current()) return;
      busy = false;
      const written = done.players ? `${runCharges(done.players)}, ${sessionFeeText(done.total)} in total` : "";
      await load(done.alreadyFinished
        ? (written ? `This session was already finished: ${written}. Nothing was written twice.`
          : "This session was already finished. Nothing changed.")
        : (written ? `Finished. Attendance is final. Written: ${written}.` : "Finished. Attendance is final. No charge was written."));
    } catch (error) {
      if (!view.current()) return;
      busy = false;
      // Attendance changed since the preview: show the new one, and why finishing stopped.
      if (error?.code === "changed") await showPreview(sessionProblemText("changed"), true);
      else { preview = null; await load(sessionProblemText(error?.code), true); }
    }
  }

  // A search run by typing. The field stays usable, so this never sets `busy` and draws the
  // results alone. A newer search replaces an older one, and an answer that arrives after
  // something else began, or after the page was drawn again, is dropped.
  let typedTicket = 0;
  let typedRequest = null;
  function dropTyped() {
    typedTicket += 1;
    if (typedRequest) { typedRequest.abort(); controllers.delete(typedRequest); typedRequest = null; }
  }
  function showFound() {
    const place = section.querySelector("[data-walkin-found]");
    if (place) { mount(place, walkInResults()); updateWalkInImpact(); }
  }
  function searchTyped(text, field) {
    if (busy || !data || !view.current() || !canFind) return;
    dropTyped();
    wanted = text;
    if (sessionNamePattern(text) === null) {
      // Too short to search for: nothing is asked, and the results for an earlier text go.
      if (found !== null) { found = null; showFound(); }
      return;
    }
    const ticket = typedTicket;
    const request = new AbortController(); controllers.add(request); typedRequest = request;
    const mine = () => ticket === typedTicket && !busy && view.current() && field.isConnected;
    people.find(text, { signal: request.signal }).then((results) => {
      if (!mine()) return;
      found = results; showFound();
      view.say("");
    }, (error) => {
      if (!mine()) return;
      view.say(sessionProblemText(error?.code, true), true);
    }).finally(() => {
      controllers.delete(request);
      if (typedRequest === request) typedRequest = null;
    });
  }
  const typing = typedSearch(section, "#walkin-q", searchTyped, searchDelay === undefined ? {} : { delay: searchDelay });

  section.addEventListener("input", (event) => {
    if (event.target.id !== "roster-q" || busy || !data || !view.current()) return;
    rosterQuery = event.target.value;
    filterRoster();
  });

  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || button.type === "submit" || !section.contains(button) || !view.current() || !data) return;
    if (button.dataset.rosterTeam) {
      rosterTeam = button.dataset.rosterTeam;
      filterRoster(); return;
    }
    if (button.dataset.checkinMove) {
      const moved = sessionId(button.dataset.checkinMove);
      const team = sessionId(button.closest("li").querySelector("[data-checkin-team]").value);
      const row = playing().find((candidate) => candidate.player_id === moved);
      if (!canMove || !open() || !team || !row || row.team_id === team) return;
      void act(() => service.move(key, moved, team, { signal: signal() }), () => `${runName(row)} is in ${teamName(team)}.`);
      return;
    }
    const player = sessionId(button.dataset.playerId || button.dataset.walkinAdd);
    if (button.dataset.walkinAdd && player) {
      const person = found?.find((candidate) => candidate.id === player);
      const how = adding();
      typing.cancel(); dropTyped();
      found = null; wanted = "";
      void act(() => service.addPlayer(key, player, { ...how, signal: signal() }),
        () => `${person ? runName(person) : "The player"} is added to the list.`);
    } else if (button.dataset.checkinSeat && sessionId(button.dataset.checkinSeat)) {
      // A waiting player gets a place: in the chosen team, or simply a place when there are no teams.
      const waitingId = sessionId(button.dataset.checkinSeat);
      const row = data.roster.find((candidate) => candidate.player_id === waitingId);
      const team = sessionId(section.querySelector(`[data-waiting-team="${waitingId}"]`)?.value);
      void act(() => (team ? service.move(key, waitingId, team, { signal: signal() })
        : service.addPlayer(key, waitingId, { present: false, signal: signal() })),
      () => `${row ? runName(row) : "The player"} has a place${team ? ` in ${teamName(team)}` : ""}.`);
    } else if (button.dataset.checkinRemove && sessionId(button.dataset.checkinRemove)) {
      const removedId = sessionId(button.dataset.checkinRemove);
      const row = data.roster.find((candidate) => candidate.player_id === removedId);
      if (!canRemove(row)) return;
      void act(() => service.removePlayer(key, removedId, { signal: signal() }),
        () => `${row ? runName(row) : "The player"} is off the list.`);
    } else if (button.dataset.checkinAction === "reload") { if (!finished()) preview = null; void load(); }
    else if (button.dataset.checkinAction === "preview") void showPreview();
    else if (button.dataset.checkinAction === "back") { preview = null; render(); view.say(""); }
    else if (button.dataset.checkinAction === "finish") void finish();
  });

  // How a person is added: into which team. Nobody is marked present; being on the list is what counts.
  function adding() {
    return { present: false,
      team: sessionId(section.querySelector("#walkin-team")?.value) };
  }

  section.addEventListener("change", (event) => {
    if (busy || !data || !view.current()) return;
    if (event.target.matches("[data-checkin-team], [data-waiting-team]")) updateChoice(event.target);
    else if (event.target.id === "walkin-team") updateWalkInImpact();
  });

  section.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !data || !view.current() || !canFind) return;
    const form = event.target;
    if (form.matches("[data-walkin-search]")) {
      const text = form.elements.namedItem("q").value;
      // Enter or the button: the search runs at once, in place of one that typing started.
      typing.cancel(); dropTyped();
      wanted = text;
      busy = true; controls();
      view.say("Searching…");
      people.find(text, { signal: signal() }).then((results) => {
        if (!view.current()) return;
        // Only update the directory results. Redrawing the roster here would silently
        // reset the destination team (and its capacity warning) just before Add.
        found = results; busy = false; showFound(); controls();
        view.say(results.length ? `${results.length} found.` : "No player has that name.", false, true);
      }, (error) => {
        if (!view.current()) return;
        busy = false; controls();
        view.say(error?.code === "invalid_session" ? "Type at least two letters of the name, or one Chinese character."
          : sessionProblemText(error?.code, true), true, true);
      });
    } else if (form.matches("[data-walkin-guest]")) {
      const text = form.elements.namedItem("name").value;
      if (!sessionGuestName(text)) { view.say("Type the guest's name.", true, true); return; }
      const how = adding();
      void act(async () => {
        const guest = await people.addGuest(text, { signal: signal() });
        try { await service.addPlayer(key, guest.id, { ...how, signal: signal() }); } catch {
          // The guest now exists. Say so, or the admin would record the same person twice.
          const error = new Error("guest_not_added"); error.code = "guest_not_added"; throw error;
        }
        return guest;
      }, (guest) => `${runName(guest)} is added as a guest.`);
    }
  });

  if (!key) view.say(sessionProblemText("not_found"), true);
  else if (!available) view.say(sessionProblemText("load_failed", true), true);
  else void load();
  return () => {
    typing.dispose(); typedTicket += 1;
    view.dispose();
    generation += 1;
    for (const controller of controllers) controller.abort();
  };
}
