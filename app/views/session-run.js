// Screens for the people who run a session: the list of sessions to finish, and check-in with
// finishing. The database decides who may use them; these screens only ask and show the answer.
// All wording here is new copy.
import { html, mount, raw } from "../js/dom.js";
import { sessionId, sessionAttendanceLabel, sessionChargeText, sessionClockText, sessionDayText, sessionFeeText,
  sessionGuestName, sessionNotChargedText, sessionProblemText, sessionTypeLabel } from "../js/sessions.js";

const runTitle = (session) => session.title.trim() || "Untitled session";
const runName = (person) => person.display_name.trim() || "Unnamed player";
const runCounts = (counts) => `Signed up ${counts.signed_up} · Present ${counts.present} · Absent ${counts.absent} · `
  + `Excused ${counts.excused} · Not marked ${counts.unmarked}`;

function runScreen(mainEl, section, context) {
  let disposed = false;
  const status = section.querySelector("[data-sessions-status]");
  const failure = section.querySelector("[data-sessions-error]");
  const routeCurrent = () => !disposed && !context.signal?.aborted
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  return {
    current: () => routeCurrent() && mainEl.contains(section),
    dispose: () => { disposed = true; },
    say(message = "", error = false, focus = false) {
      status.textContent = error ? "" : message;
      failure.textContent = error ? message : "";
      failure.hidden = !error;
      if (focus && message) (error ? failure : status).focus();
    },
  };
}

/** Sessions past kick-off that this account may check in and finish. */
export function sessionsRunView(mainEl, { service, context = {} } = {}) {
  mount(mainEl, html`
    <section class="app-sessions" aria-labelledby="run-title">
      <header class="app-state">
        <p class="app-eyebrow">Run a session</p><h1 id="run-title">Sessions to finish</h1>
        <p>Sessions appear here after kick-off, for admins and for a session's captains. Finishing a session
          records who played and writes the fee for each of them.</p>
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
          <p>${runCounts(session.counts)}</p>
          <p><a href="#/sessions/${session.id}/check-in">Check in and finish</a></p>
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

/** Check-in for one session, then finishing it. */
export function sessionCheckInView(mainEl, { service, people = null, context = {}, session: requested } = {}) {
  const key = sessionId(requested);
  mount(mainEl, html`
    <section class="app-sessions app-sessions-checkin" aria-labelledby="checkin-title">
      <p><a href="#/sessions/run">Sessions to finish</a>${key ? html` · <a href="#/sessions/${key}">Session page</a>` : null}</p>
      <div data-checkin-body aria-busy="true"><h1 id="checkin-title">Check-in</h1></div>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const body = section.querySelector("[data-checkin-body]");
  const view = runScreen(mainEl, section, context);
  const available = ["detail", "mark", "addPlayer", "preview", "finish"].every((name) => typeof service?.[name] === "function");
  const canFind = typeof people?.find === "function" && typeof people?.addGuest === "function";
  const canMove = typeof service?.move === "function";
  const canRemove = typeof service?.cancel === "function";
  const controllers = new Set();
  let data = null;
  let preview = null;      // shown after "Finish session", or for a finished session
  let found = null;        // search results for a walk-in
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

  function controls() {
    for (const control of body.querySelectorAll("button, input, select")) control.disabled = busy;
    body.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function rosterSection() {
    const rows = playing();
    const waiting = data.roster.filter((row) => row.status === "waitlisted");
    return html`
      <section class="app-state" aria-labelledby="checkin-list-title">
        <h2 id="checkin-list-title">Signed up (${rows.length})</h2>
        <div class="app-sessions-actions">
          ${open() && rows.some((row) => row.attendance !== "present")
            ? html`<button type="button" class="app-button" data-checkin-action="all-present">Mark everyone present</button>` : null}
          <button type="button" class="app-button" data-checkin-action="reload">Reload</button>
        </div>
        ${rows.length ? html`<ul class="app-sessions-rows">${rows.map((row) => html`
          <li class="app-sessions-row" data-checkin-row="${row.player_id}">
            <p>${row.jersey_number === null ? null : html`<span class="app-sessions-number">#${row.jersey_number}</span> `}${runName(row)}${
              row.positions.length ? html` <span class="app-muted">${row.positions.join(", ")}</span>` : null}:
              <strong data-checkin-mark>${sessionAttendanceLabel(row.attendance)}</strong>${
              row.billable ? null : html` <span class="app-muted">no account</span>`}</p>
            ${open() ? html`<div class="app-sessions-actions" role="group" aria-label="Attendance for ${runName(row)}">
              ${["present", "absent", "excused"].map((attendance) => html`<button type="button" class="app-button"
                data-checkin-mark-as="${attendance}" data-player-id="${row.player_id}"
                aria-pressed="${row.attendance === attendance ? "true" : "false"}">${sessionAttendanceLabel(attendance)}</button>`)}
            </div>` : null}
            ${teams().length ? (open() && canMove ? html`<p><label>Team
              <select data-checkin-team="${row.player_id}">${teamOptions(row.team_id, row.team_id ? null : "No team yet")}</select></label></p>`
              : html`<p class="app-muted" data-checkin-team-name>Team: ${teamName(row.team_id) || "none"}</p>`) : null}
            ${open() && !data.session.started && data.viewer.isAdmin && canRemove && row.attendance === "unknown"
              ? html`<p><button type="button" class="app-button" data-checkin-remove="${row.player_id}">Take ${runName(row)} off the list</button></p>` : null}
          </li>`)}</ul>` : html`<p>Nobody is signed up.</p>`}
        ${waiting.length ? html`<h3>Waiting (${waiting.length})</h3>
          <ol class="app-sessions-found" data-checkin-waiting>${waiting.map((row) => html`<li><span>${runName(row)}</span>${
            !open() || !(teams().length ? canMove : data.viewer.isAdmin) ? null : html`${
              teams().length ? html`<select data-waiting-team="${row.player_id}" aria-label="Team for ${runName(row)}">${teamOptions(null, null)}</select>` : null
            }<button type="button" class="app-button" data-checkin-seat="${row.player_id}">Give ${runName(row)} a place</button>`}</li>`)}</ol>
          ${open() ? html`<p class="app-muted">Giving a waiting player a place in a full session raises its limit by one.</p>` : null}` : null}
      </section>`;
  }

  function walkInSection() {
    if (!data.viewer.isAdmin || !canFind || !open()) return null;
    const taken = new Set(playing().map((row) => row.player_id));
    return html`
      <section class="app-state" aria-labelledby="walkin-title">
        <h2 id="walkin-title">Add someone to the list</h2>
        <p>They get a place. If the session is full, its limit goes up by one, so nobody loses a place.</p>
        <p><label><input type="checkbox" id="walkin-present"${data.session.started ? raw(" checked") : null}> They are here now: mark them present</label></p>
        ${teams().length ? html`<p><label>Team <select id="walkin-team">${teamOptions(null, "The team with the most room")}</select></label></p>` : null}
        <form data-walkin-search class="app-sessions-fields">
          <div class="app-sessions-field"><label for="walkin-q">Find a player by name</label>
            <input id="walkin-q" name="q" type="search" autocomplete="off" maxlength="80"></div>
          <button type="submit" class="app-button">Search</button>
        </form>
        ${found === null ? null : found.length === 0 ? html`<p data-walkin-none>No player has that name.</p>`
          : html`<ul class="app-sessions-found" data-walkin-results>${found.map((person) => html`<li>${runName(person)}
            ${taken.has(person.id) ? html`<span class="app-muted">already signed up</span>`
              : html`<button type="button" class="app-button" data-walkin-add="${person.id}">Add ${runName(person)}</button>`}</li>`)}</ul>`}
        <form data-walkin-guest class="app-sessions-fields">
          <div class="app-sessions-field"><label for="walkin-guest">Or add a guest who has no account</label>
            <input id="walkin-guest" name="name" type="text" autocomplete="off" maxlength="120"></div>
          <button type="submit" class="app-button">Add guest</button>
        </form>
        <p class="app-muted">A guest's fee is recorded under their name but reaches nobody's bill. Collect it in person.</p>
      </section>`;
  }

  function finishSection() {
    const { session } = data;
    if (session.status === "cancelled") {
      return html`<section class="app-state"><h2>Finish session</h2><p>This session is cancelled. Nobody is charged.</p></section>`;
    }
    const lines = preview ? html`
      <p>${preview.fee > 0 ? `Fee: ${sessionFeeText(preview.fee)} for each player who played.` : "This session has no fee."}</p>
      <h3 data-finish-charged>${preview.finished ? "Charged" : "Will be charged"} (${preview.players})${
        preview.players ? `: ${sessionFeeText(preview.total)} in total` : ""}</h3>
      ${preview.charged.length ? html`<ul class="app-sessions-people">${preview.charged.map((line) => html`
        <li>${runName(line)}: ${sessionChargeText(line)}</li>`)}</ul>` : html`<p>Nobody.</p>`}
      <h3 data-finish-not-charged>Not charged (${preview.notCharged.length})</h3>
      ${preview.notCharged.length ? html`<ul class="app-sessions-people">${preview.notCharged.map((line) => html`
        <li>${runName(line)}: ${sessionNotChargedText(line.reason)}</li>`)}</ul>` : html`<p>Nobody.</p>`}` : null;
    if (finished()) {
      return html`<section class="app-state" aria-labelledby="finish-title">
        <h2 id="finish-title">Finished</h2>
        <p data-checkin-finished>This session is finished. Attendance is final.</p>${lines}</section>`;
    }
    return html`<section class="app-state" aria-labelledby="finish-title">
      <h2 id="finish-title">Finish session</h2>
      ${open() ? null : html`<p data-checkin-played>This session is marked as played, so attendance can no longer be changed here. It still has to be finished for its charges to be written.</p>`}
      ${!session.started ? html`<p data-finish-early>A session can be finished after kick-off.</p>`
        : !preview ? html`<p>Finishing records who played and writes the fee for each of them. You see who will be charged first.</p>
          <button type="button" class="app-button" data-checkin-action="preview">Finish session</button>`
        : html`${lines}
          <p><strong>After this, attendance cannot be changed, and the charges appear on members' bills.</strong></p>
          <div class="app-sessions-actions">
            <button type="button" class="app-button" data-checkin-action="finish">Finalise and write charges</button>
            <button type="button" class="app-button" data-checkin-action="back">Back to check-in</button>
          </div>`}
    </section>`;
  }

  function render() {
    if (!data) { mount(body, html`<h1 id="checkin-title">Check-in</h1>`); return; }
    const { session } = data;
    mount(body, html`
      <header class="app-state">
        <p class="app-sessions-type">${sessionTypeLabel(session.game_type)}</p>
        <h1 id="checkin-title">Check-in: ${runTitle(session)}</h1>
        <p>${sessionDayText(session)}, kick-off ${sessionClockText(session.start_time, session.timezone, true)}</p>
        <p data-checkin-counts>${runCounts(counts())}</p>
      </header>
      ${rosterSection()}${walkInSection()}${finishSection()}`);
    controls();
  }

  // Reads the roster again; for a finished session also what was charged.
  async function load(message = "", failed = false) {
    if (!view.current() || !available || !key) return;
    const ticket = ++generation;
    busy = true; controls();
    if (!message) view.say("Loading check-in…");
    try {
      const loaded = await service.detail(key, { signal: signal() });
      if (ticket !== generation || !view.current()) return;
      if (!loaded.viewer.canCheckIn) {
        data = null; preview = null; render();
        view.say("Only admins and this session's captains can check in.", true);
        return;
      }
      const done = loaded.session.status === "locked";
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
    if (!message) view.say("Working out the charges…");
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
      await load(done.alreadyFinished
        ? `This session was already finished: ${done.players} charges, ${sessionFeeText(done.total)} in total. Nothing was written twice.`
        : `Finished. ${done.players} ${done.players === 1 ? "charge" : "charges"} written, ${sessionFeeText(done.total)} in total.`);
    } catch (error) {
      if (!view.current()) return;
      busy = false;
      // Attendance changed since the preview: show the new one, and why finishing stopped.
      if (error?.code === "changed") await showPreview(sessionProblemText("changed"), true);
      else { preview = null; await load(sessionProblemText(error?.code), true); }
    }
  }

  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || button.type === "submit" || !section.contains(button) || !view.current() || !data) return;
    const player = sessionId(button.dataset.playerId || button.dataset.walkinAdd);
    if (button.dataset.checkinMarkAs && player) {
      // Pressing the mark a player already has clears it.
      const row = data.roster.find((candidate) => candidate.player_id === player);
      const attendance = row?.attendance === button.dataset.checkinMarkAs ? "unknown" : button.dataset.checkinMarkAs;
      void act(() => service.mark(key, [player], attendance, { signal: signal() }),
        () => `${runName(row)}: ${sessionAttendanceLabel(attendance).toLowerCase()}.`);
    } else if (button.dataset.checkinAction === "all-present") {
      const rest = playing().filter((row) => row.attendance !== "present").map((row) => row.player_id);
      if (rest.length) void act(() => service.mark(key, rest, "present", { signal: signal() }), () => "Everyone is marked present.");
    } else if (button.dataset.walkinAdd && player) {
      const person = found?.find((candidate) => candidate.id === player);
      const how = adding();
      found = null;
      void act(() => service.addPlayer(key, player, { ...how, signal: signal() }),
        () => `${person ? runName(person) : "The player"} is added${how.present ? " and marked present" : " to the list"}.`);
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
      void act(() => service.cancel(key, removedId, { signal: signal() }),
        () => `${row ? runName(row) : "The player"} is off the list.`);
    } else if (button.dataset.checkinAction === "reload") { if (!finished()) preview = null; void load(); }
    else if (button.dataset.checkinAction === "preview") void showPreview();
    else if (button.dataset.checkinAction === "back") { preview = null; render(); view.say(""); }
    else if (button.dataset.checkinAction === "finish") void finish();
  });

  // How a person is added: marked present or not, and into which team.
  function adding() {
    return { present: section.querySelector("#walkin-present")?.checked === true,
      team: sessionId(section.querySelector("#walkin-team")?.value) };
  }

  section.addEventListener("change", (event) => {
    const select = event.target.closest("select[data-checkin-team]");
    if (!select || busy || !data || !view.current()) return;
    const moved = sessionId(select.dataset.checkinTeam);
    const team = sessionId(select.value);
    const row = data.roster.find((candidate) => candidate.player_id === moved);
    if (!moved || !team || !row || row.team_id === team) return;
    void act(() => service.move(key, moved, team, { signal: signal() }), () => `${runName(row)} is in ${teamName(team)}.`);
  });

  section.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !data || !view.current() || !canFind) return;
    const form = event.target;
    if (form.matches("[data-walkin-search]")) {
      const text = form.elements.namedItem("q").value;
      busy = true; controls();
      view.say("Searching…");
      people.find(text, { signal: signal() }).then((results) => {
        if (!view.current()) return;
        found = results; busy = false; render();
        view.say(results.length ? `${results.length} found.` : "No player has that name.", false, true);
      }, (error) => {
        if (!view.current()) return;
        busy = false; controls();
        view.say(error?.code === "invalid_session" ? "Type at least two letters of the name."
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
      }, (guest) => `${runName(guest)} is added as a guest${how.present ? " and marked present" : ""}.`);
    }
  });

  if (!key) view.say(sessionProblemText("not_found"), true);
  else if (!available) view.say(sessionProblemText("load_failed", true), true);
  else void load();
  return () => {
    view.dispose();
    generation += 1;
    for (const controller of controllers) controller.abort();
  };
}
