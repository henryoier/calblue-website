// Member screens for sessions: the list, and one session with sign-up, waitlist and cancel.
// All wording here is new copy.
import { html, mount } from "../js/dom.js";
import { SESSION_LIMITS, sessionId, sessionActionLabel, sessionChoice, sessionClockText, sessionDayText,
  sessionFeeText, sessionPlacesText, sessionProblemText, sessionResultText, sessionStateText,
  sessionTypeLabel } from "../js/sessions.js";

const sessionTitle = (session) => session.title.trim() || "Untitled session";
const sessionHref = (session) => `#/sessions/${session.id}`;
const sessionPlace = (session) => [session.venue?.name.trim() || "Place to be confirmed", session.field_label]
  .filter(Boolean).join(", ");

// One line per identity the viewer acts for: where it stands, and the one thing it can do.
function playerLines(session, players, signUps, { buttons }) {
  return players.map((player) => {
    const choice = sessionChoice(session, player, signUps);
    const text = sessionStateText(choice, player, session);
    if (!text && !choice.action) return null;
    return html`<div class="app-sessions-player">
      ${text ? html`<p>${text}</p>` : null}
      ${buttons && choice.action ? html`<button type="button" class="app-button" data-session-action="${choice.action}"
        data-session-id="${session.id}" data-player-id="${player.id}">${sessionActionLabel(choice.action, player)}</button>` : null}
    </div>`;
  });
}

// Shared by both screens: one status line, one error box, and a guard against stale work.
function screen(mainEl, section, context) {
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

// Runs one sign-up or cancellation, then reloads, and reports what the database answered.
async function change(service, button, players, reload, view, controllers) {
  const action = button.dataset.sessionAction;
  const player = players.find((candidate) => candidate.id === button.dataset.playerId);
  const session = sessionId(button.dataset.sessionId);
  if (!player || !session || !["sign_up", "join_waitlist", "cancel", "leave_waitlist"].includes(action)) return false;
  const controller = new AbortController();
  controllers.write = controller;
  view.say(["cancel", "leave_waitlist"].includes(action) ? "Cancelling…" : "Signing up…");
  let message = "";
  let failed = false;
  try {
    const result = await (["cancel", "leave_waitlist"].includes(action)
      ? service.cancel(session, player.id, { signal: controller.signal })
      : service.signUp(session, player.id, { signal: controller.signal }));
    message = sessionResultText(result, player);
  } catch (error) {
    message = sessionProblemText(error?.code);
    failed = true;
  }
  if (controllers.write === controller) controllers.write = null;
  if (!view.current()) return true;
  // Reload either way: after a refusal the screen must show where things really stand.
  await reload();
  if (view.current() && message) view.say(message, failed, true);
  return true;
}

export function sessionsView(mainEl, { service, context = {}, signInHref = "#/sign-in" } = {}) {
  mount(mainEl, html`
    <section class="app-sessions" aria-labelledby="sessions-title">
      <header class="app-state">
        <p class="app-eyebrow">Play</p><h1 id="sessions-title">Sessions</h1>
        <p>Pickup and training sessions you can sign up for. Times are shown in each session's local time.</p>
        <div data-sessions-hint></div>
        <div data-sessions-due></div>
      </header>
      <div class="app-sessions-actions">
        <button type="button" class="app-button" data-sessions-action="reload">Reload</button>
      </div>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-sessions-list aria-busy="true"></div>
      <nav class="app-sessions-actions" aria-label="Session pages">
        <button type="button" class="app-button" data-sessions-action="previous">Earlier sessions</button>
        <button type="button" class="app-button" data-sessions-action="next">Later sessions</button>
      </nav>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const list = section.querySelector("[data-sessions-list]");
  const hint = section.querySelector("[data-sessions-hint]");
  const due = section.querySelector("[data-sessions-due]");
  const view = screen(mainEl, section, context);
  const controllers = { read: null, write: null };
  const available = ["list", "signUp", "cancel"].every((key) => typeof service?.[key] === "function");
  let data = null;
  let offset = 0;
  let generation = 0;
  let busy = false;

  function controls() {
    const blocked = busy || !available;
    section.querySelector('[data-sessions-action="reload"]').disabled = blocked;
    section.querySelector('[data-sessions-action="previous"]').disabled = blocked || !data || offset === 0;
    section.querySelector('[data-sessions-action="next"]').disabled = blocked || !data || !data.hasMore;
    for (const button of list.querySelectorAll("button")) button.disabled = blocked;
    list.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function render() {
    mount(hint, !data ? null
      : !data.signedIn ? html`<p>You are signed out. <a href="${signInHref}">Sign in</a> to sign up.</p>`
      : data.players.length === 0 ? html`<p>To sign up, first add your player profile in <a href="#/identity">My identity</a>.</p>`
      : null);
    if (!data) { mount(list, null); return; }
    if (data.sessions.length === 0) {
      mount(list, html`<p>${offset === 0 ? "No sessions are open for sign-up right now." : "No more sessions."}</p>`);
      return;
    }
    const days = [];
    for (const session of data.sessions) {
      const day = sessionDayText(session);
      if (!days.length || days[days.length - 1].day !== day) days.push({ day, sessions: [] });
      days[days.length - 1].sessions.push(session);
    }
    // One identity: act straight from the list. Several: say where each stands, choose on the session's page.
    const single = data.players.length === 1;
    mount(list, days.map((group) => html`
      <h2 class="app-sessions-day">${group.day}</h2>
      <ul class="app-sessions-rows">${group.sessions.map((session) => html`
        <li class="app-sessions-row" data-session-row="${session.id}">
          <p class="app-sessions-type">${sessionTypeLabel(session.game_type)}</p>
          <h3><a href="${sessionHref(session)}">${sessionTitle(session)}</a></h3>
          <p>${sessionClockText(session.start_time, session.timezone, true)} · ${sessionPlace(session)}</p>
          <p>${sessionPlacesText(session)} · ${sessionFeeText(session.fee)}</p>
          ${playerLines(session, single ? data.players
            : data.players.filter((player) => session.my_sign_ups.some((signUp) => signUp.player_id === player.id)),
            session.my_sign_ups, { buttons: single })}
          ${data.players.length > 1 ? html`<p><a href="${sessionHref(session)}">Choose who to sign up</a></p>` : null}
        </li>`)}</ul>`));
  }

  // For the people who run sessions: how many are waiting to be finished. Everyone else gets
  // an empty answer from the database, and a failure here never hides the list.
  async function loadDue(ticket, signal) {
    mount(due, null);
    if (typeof service.toFinish !== "function") return;
    try {
      const waiting = (await service.toFinish({ signal })).sessions.length;
      if (ticket !== generation || !view.current() || waiting === 0) return;
      mount(due, html`<p><a href="#/sessions/run">${waiting === 1 ? "1 session is" : `${waiting} sessions are`} waiting to be finished</a></p>`);
    } catch { /* the list still stands */ }
  }

  async function load(nextOffset = offset) {
    if (!view.current() || !available) return;
    const ticket = ++generation;
    controllers.read?.abort();
    const controller = new AbortController();
    controllers.read = controller;
    busy = true; controls();
    view.say("Loading sessions…");
    try {
      const loaded = await service.list({ offset: nextOffset, signal: controller.signal });
      if (ticket !== generation || !view.current()) return;
      data = loaded; offset = nextOffset;
      render();
      view.say("");
      if (loaded.signedIn) void loadDue(ticket, controller.signal);
      else mount(due, null);
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      data = null; render();
      view.say(sessionProblemText(error?.code, true), true);
    } finally {
      if (ticket === generation) { busy = false; if (view.current()) controls(); }
    }
  }

  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || !section.contains(button) || !view.current()) return;
    const page = button.dataset.sessionsAction;
    if (page === "reload") void load(offset);
    else if (page === "previous") void load(Math.max(0, offset - SESSION_LIMITS.page));
    else if (page === "next") void load(offset + SESSION_LIMITS.page);
    else if (button.dataset.sessionAction && data) {
      busy = true; controls();
      void change(service, button, data.players, () => load(offset), view, controllers).then((started) => {
        if (!started && view.current()) { busy = false; controls(); }
      });
    }
  });

  if (!available) view.say(sessionProblemText("load_failed", true), true);
  else void load(0);
  return () => {
    view.dispose();
    generation += 1;
    controllers.read?.abort();
    controllers.write?.abort();
  };
}

export function sessionDetailView(mainEl, { service, context = {}, session: requested, signInHref = "#/sign-in" } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-sessions-detail" aria-labelledby="session-title">
      <p><a href="#/sessions">All sessions</a></p>
      <div data-session-body aria-busy="true"><h1 id="session-title">Session</h1></div>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div class="app-sessions-actions">
        <button type="button" class="app-button" data-sessions-action="reload">Reload</button>
      </div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const body = section.querySelector("[data-session-body]");
  const view = screen(mainEl, section, context);
  const controllers = { read: null, write: null };
  const key = sessionId(requested);
  const available = ["detail", "signUp", "cancel"].every((name) => typeof service?.[name] === "function");
  let data = null;
  let generation = 0;
  let busy = false;

  function controls() {
    for (const button of section.querySelectorAll("button")) button.disabled = busy || !available || !key;
    body.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function times(session) {
    const zone = session.timezone;
    return [
      session.gather_time ? `be there ${sessionClockText(session.gather_time, zone)}` : null,
      `kick-off ${sessionClockText(session.start_time, zone, true)}`,
      session.end_time ? `ends ${sessionClockText(session.end_time, zone)}` : null,
    ].filter(Boolean).join(", ");
  }

  function people() {
    const { session, attendees, waitlist } = data;
    if (attendees === null) {
      return html`<p>${sessionPlacesText(session)}. Names are shown to verified members, and to the people who run the session.</p>`;
    }
    return html`
      ${attendees.length ? html`<ul class="app-sessions-people">${attendees.map((person) => html`
        <li>${person.jersey_number === null ? null : html`<span class="app-sessions-number">#${person.jersey_number}</span> `}${
          person.display_name.trim() || "Unnamed player"}${person.participation === "keeper" ? " (keeper)" : ""}</li>`)}</ul>`
        : html`<p>Nobody has signed up yet.</p>`}
      ${waitlist.length ? html`<h3>Waiting (${waitlist.length})</h3>
        <ol class="app-sessions-people">${waitlist.map((person) => html`<li>${person.display_name.trim() || "Unnamed player"}</li>`)}</ol>` : null}`;
  }

  function render() {
    if (!data) { mount(body, html`<h1 id="session-title">Session</h1>`); return; }
    const { session, players, signUps, viewer } = data;
    const fee = sessionFeeText(session.fee);
    mount(body, html`
      <header class="app-state">
        <p class="app-sessions-type">${sessionTypeLabel(session.game_type)}</p>
        <h1 id="session-title">${sessionTitle(session)}</h1>
        ${session.status === "cancelled" ? html`<p class="app-error" data-session-cancelled>This session is cancelled.${
          session.cancellation_reason ? ` Reason: ${session.cancellation_reason}` : ""}</p>` : null}
        <p>${sessionDayText(session)}: ${times(session)}.</p>
        <p>${sessionPlace(session)}${session.venue?.map_url ? html` (<a href="${session.venue.map_url}" rel="noopener noreferrer">map</a>)` : null}${
          session.venue?.address ? html`<br>${session.venue.address}` : null}</p>
        ${session.kit_color ? html`<p>Kit: ${session.kit_color}</p>` : null}
        ${session.notes ? html`<p class="app-sessions-notes">${session.notes}</p>` : null}
        <p>${session.fee > 0 ? `Fee: ${fee}, charged after the session to those who played.` : "No fee."}</p>
        ${viewer.canCheckIn ? html`<p><a href="#/sessions/${session.id}/check-in" data-session-check-in>Check in and finish this session</a></p>` : null}
      </header>
      <section class="app-state" aria-labelledby="session-sign-up-title">
        <h2 id="session-sign-up-title">Sign-up</h2>
        <p data-session-places>${sessionPlacesText(session)}</p>
        ${!viewer.signedIn ? html`<p>You are signed out. <a href="${signInHref}">Sign in</a> to sign up.</p>`
          : players.length === 0 ? html`<p>To sign up, first add your player profile in <a href="#/identity">My identity</a>.</p>`
          : playerLines(session, players, signUps, { buttons: true })}
      </section>
      <section class="app-state" aria-labelledby="session-people-title">
        <h2 id="session-people-title">Who's coming (${session.places_taken})</h2>
        ${people()}
      </section>`);
  }

  async function load() {
    if (!view.current() || !available || !key) return;
    const ticket = ++generation;
    controllers.read?.abort();
    const controller = new AbortController();
    controllers.read = controller;
    busy = true; controls();
    view.say("Loading session…");
    try {
      const loaded = await service.detail(key, { signal: controller.signal });
      if (ticket !== generation || !view.current()) return;
      data = loaded;
      render();
      view.say("");
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      data = null; render();
      view.say(sessionProblemText(error?.code, true), true);
    } finally {
      if (ticket === generation) { busy = false; if (view.current()) controls(); }
    }
  }

  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || !section.contains(button) || !view.current()) return;
    if (button.dataset.sessionsAction === "reload") void load();
    else if (button.dataset.sessionAction && data) {
      busy = true; controls();
      void change(service, button, data.players, load, view, controllers).then((started) => {
        if (!started && view.current()) { busy = false; controls(); }
      });
    }
  });

  if (!key) { controls(); view.say(sessionProblemText("not_found"), true); }
  else if (!available) view.say(sessionProblemText("load_failed", true), true);
  else void load();
  return () => {
    view.dispose();
    generation += 1;
    controllers.read?.abort();
    controllers.write?.abort();
  };
}
