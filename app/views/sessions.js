// Screens for everyone: the list of sessions, and one session with its sign-up list. A session is
// a training session, a pickup or a game. People sign up with their account, or add a name
// without one; a session may have teams to join.
// All wording here is new copy.
import { html, mount } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { avatarTemplate, avatarFallback } from "./avatar.js";
import { leaguePicker } from "./league-picker.js";
import { sessionShare } from "./session-share.js";
import { shareHost, shareText, shareTitle } from "../js/share.js";
import { SESSION_LIMITS, sessionId, sessionActionLabel, sessionCalendar, sessionChoice, sessionClockText, sessionDayText,
  sessionFeeText, sessionListName, sessionNameOnList, sessionNamesAllowed, sessionPlacesText, sessionProblemText, sessionReasonText,
  sessionResultText, sessionSafeUrl,
  sessionWaitLabel, sessionWaitLines, sessionWaitTeams, sessionWaitText,
  sessionStateText, sessionTeamsFor, sessionTextParts, sessionTypeLabel } from "../js/sessions.js?v=20261218a";

const sessionTitle = (session) => session.title.trim() || "Untitled session";
const sessionHref = (session) => `#/sessions/${session.id}`;
// The saved venue and the field. A field label alone is a place too: the club has few saved venues.
const sessionPlace = (session) => [session.venue?.name.trim(), session.field_label?.trim()]
  .filter(Boolean).join(", ") || "Place to be confirmed";

const teamsOf = (session) => session.teams || [];
const teamOf = (session, id) => teamsOf(session).find((team) => team.id === id) || null;
const roomIn = (team) => team.taken < team.capacity;

// One small line icon per fact. These are decorative; every fact has a real dt.
const marks = {
  when: "M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M12 7v5l4 2",
  opponent: "M3 5l4 14 4-14m10 1c-7-4-10 4-4 6s3 10-4 6",
  where: "M12 22S4 14 4 10a8 8 0 1 1 16 0c0 4-8 12-8 12ZM12 7a3 3 0 1 0 0 6 3 3 0 1 0 0-6",
  kit: "M8 3a4 4 0 0 0 8 0l6 3-2 5-3-1v11H7V10l-3 1-2-5Z",
  fee: "M12 2v20m5-16c-10-4-13 5-5 6s5 10-5 6",
  notes: "M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3",
};
const mark = (key) => html`<svg class="app-sessions-icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false"
  fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${marks[key]}"/></svg>`;

const clock = (session, value = session.start_time, zone = true) => sessionClockText(value, session.timezone, zone, true);
const guest = { by_name: true, can_sign_up: true, is_self: true };

// Describe the form we can actually offer. A free CalBlue place does not help a guest.
// Before per-team queues a full *session* could still offer its one shared waitlist.
function guestOffer(session, accountLists, teamWaiting) {
  const allowed = sessionNamesAllowed(session, { accountLists });
  const teams = sessionTeamsFor(session, guest, { accountLists });
  const action = sessionChoice(session, guest, []).action;
  const free = teams.filter(roomIn);
  const canWait = action === "join_waitlist" || (teamWaiting && sessionWaitLines(session, teams).length > 0);
  const seats = free.reduce((sum, team) => sum + team.capacity - team.taken, 0);
  const left = session.capacity === null ? seats : Math.min(seats, Math.max(0, session.capacity - session.places_taken));
  const outside = accountLists && allowed;
  const label = !allowed ? "Sign in required" : outside ? "Outside teams: no login needed" : "No login needed";
  const places = !outside ? "" : left === 1 ? "1 outside spot left" : left ? `${left} outside spots left`
    : canWait ? "Outside teams: waitlist only" : "Outside teams full";
  const available = Boolean(allowed && action && (!teams.length || left || canWait));
  const cta = !available ? "View details" : canWait && !left ? "Join the waitlist" : teams.length ? "Choose a team" : "Sign up";
  return { allowed, available, label, places, cta };
}

// The same grouping feeds both the public roster and the choice rows. Use ids, not labels:
// two outside teams can have the same name, and own-team waiters can refer to either team.
function waiting(session, waitlist) {
  const groups = new Map();
  for (const entry of waitlist) {
    const line = sessionWaitTeams(session, entry.team_id || null);
    const key = !line.length ? "" : line[0].outside ? line[0].id : "own";
    if (!groups.has(key)) groups.set(key, { key, label: line.map((team) => team.name.trim() || "Team").join(" / "), entries: [] });
    groups.get(key).entries.push(entry);
  }
  const order = ["own", ...teamsOf(session).filter((team) => team.outside).map((team) => team.id), ""];
  return order.filter((key) => groups.has(key)).map((key) => groups.get(key));
}

const placesLeft = (team) => (team.capacity - team.taken === 1 ? "1 place left" : `${team.capacity - team.taken} places left`);
function teamChoices(session, queues, group, legend, free, lines, joinSays, waitSays) {
  const option = (id, label, kind, says, count, badge, queued = null) => html`<label class="app-sessions-choice${kind === "wait" ? " is-full" : ""}">
    <input type="radio" name="session-team-${group}" value="${id}" data-session-choice="${kind}" data-session-choice-says="${says}">
    <span class="app-sessions-choice-info"><span class="app-sessions-choice-name" translate="no">${label}</span> <span class="app-sessions-choice-count">${count}${
      queued === null ? null : html` <span data-session-queue-count>${queued} waiting</span>`}</span></span> <span class="app-sessions-choice-about">${badge}</span></label>`;
  return html`<fieldset class="app-sessions-choices" data-session-choices="${group}">
    <legend>${legend}</legend>
    ${free.map((open) => option(open.id, open.name, "join", joinSays(open), `${open.taken}/${open.capacity}`, placesLeft(open)))}
    ${lines.map((line) => {
      const teams = sessionWaitTeams(session, line.team_id);
      const key = teams[0].outside ? line.team_id : "own";
      const queued = queues.find((queue) => queue.key === key)?.entries.length || 0;
      const taken = teams.reduce((n, team) => n + team.taken, 0);
      const capacity = teams.reduce((n, team) => n + team.capacity, 0);
      return option(line.team_id, line.label, "wait", waitSays(line), `${taken}/${capacity}`, "Full: wait for a place", queued);
    })}
  </fieldset>
  <p class="app-sessions-choice-note" data-session-choice-note role="status" aria-live="polite"></p>`;
}

// One line per identity the viewer acts for (their account's players and the names added from
// this phone): where it stands, and what it can do. `teams` offers a session's teams to join or
// to change to, which the session's own page does; the list links to that page instead.
// `blocked`: the signed-in person's own profile is not finished, so their own line has no button
// that signs them up (what takes them off a list stays).
// `accountLists`: the club's own lists are for registered players. A name without an account is
// then offered another club's teams only, and no sign-up where a session has none.
// `teamWaiting`: a full team has its own waitlist (migration 0024). A team with no place is then
// offered as a line to wait in, and a waiter is told which line they stand in.
function playerLines(session, players, signUps, { buttons, teams = false, blocked = false, accountLists = false, teamWaiting = false, queues = [] }) {
  return players.map((player) => {
    // The teams this player may join, and whether a name without an account has any here.
    const joinable = sessionTeamsFor(session, player, { accountLists });
    const named = accountLists && player.by_name === true;
    const choice = sessionChoice(session, player, signUps);
    const mine = signUps.find((signUp) => signUp.player_id === player.id) || null;
    const team = mine ? teamOf(session, mine.team_id) : null;
    const name = player.display_name.trim() || "This player";
    // The line a waiter stands in: a team's, or the club's own teams'. "" for the session's one line.
    const line = choice.state === "waiting" && session.status !== "cancelled" && !session.started
      ? sessionWaitLabel(session, mine.waiting_team_id) : "";
    const text = choice.state === "in" && team && session.status !== "cancelled"
      ? (player.is_self ? `You're in: ${team.name}.` : `${name} is in: ${team.name}.`) + (session.started ? " The list is locked." : "")
      : line ? sessionWaitText(player, choice.position, line)
      : sessionStateText(choice, player, session);
    // Their own sign-up waits for a finished profile: the button is not drawn (leaving a list is).
    const signing = Boolean(choice.action) && !["cancel", "leave_waitlist"].includes(choice.action);
    // With teams a sign-up picks a team. Where a full team has its own waitlist, so does waiting:
    // a full session is then a session whose teams are all full.
    const pick = teamsOf(session).length > 0
      && (choice.action === "sign_up" || (teamWaiting && choice.action === "join_waitlist"));
    const free = joinable.filter(roomIn);
    const lines = teamWaiting && pick ? sessionWaitLines(session, joinable) : [];
    // A name without an account signs up only where another club has a team, and for a place in
    // such a team, or in its line: with none, or with nothing to offer, no button is drawn for it.
    const refused = named && signing && (!joinable.length || (pick && !free.length && !lines.length));
    const stopped = (blocked && player.is_self && signing) || refused;
    if (!text && (!choice.action || stopped)) return null;
    const others = buttons && teams && choice.state === "in" && choice.action && session.sign_up_open
      ? joinable.filter((other) => other.id !== mine.team_id && roomIn(other)) : [];
    // A waiter is offered the teams that have a place now: joining one ends the wait.
    const seats = buttons && teams && teamWaiting && choice.state === "waiting" && choice.action && session.sign_up_open ? free : [];
    // Signing up is what these pages are for: its button is the filled one. Leaving, and changing
    // to another team, are quiet ones.
    const button = (action, label, teamId = "", main = !["cancel", "leave_waitlist"].includes(action)) => html`<button type="button"
      class="app-button${main ? " app-sessions-primary" : ""}"
      data-session-action="${action}" data-session-id="${session.id}" data-player-id="${player.id}"
      data-team-id="${teamId}">${label}</button>`;
    const join = (open, main = true) => button("join_team", player.is_self ? `Join ${open.name}` : `Add ${name} to ${open.name}`, open.id, main);
    // On a session's page the teams are a choice, and one button confirms it (teamChoices).
    const choices = () => html`${teamChoices(session, queues, player.id, player.is_self ? "Choose a team" : `Choose a team for ${name}`, free, lines,
        (open) => (player.is_self ? `Confirm spot: ${open.name}` : `Confirm spot for ${name}: ${open.name}`),
        (waited) => (player.is_self ? `Confirm waitlist: ${waited.label}` : `Confirm waitlist for ${name}: ${waited.label}`))}
      <button type="button" class="app-button app-sessions-primary" data-session-action="join_team" data-session-confirm data-session-needs-choice
        data-session-id="${session.id}" data-player-id="${player.id}" data-team-id="">Choose a team first</button>`;
    return html`<div class="app-sessions-player" data-player-line="${player.id}">
      ${text ? html`<p>${text}</p>` : null}
      ${!buttons || !choice.action || stopped ? null
        : !pick ? button(choice.action, sessionActionLabel(choice.action, player))
        : teams ? choices()
        : html`<a class="app-button app-sessions-primary" href="${sessionHref(session)}">Choose a team</a>`}
      ${others.map((other) => button("join_team", `Move to ${other.name}`, other.id, false))}
      ${seats.map((open) => join(open, false))}
    </div>`;
  });
}

// What a player profile can lack of the five things every registered player is asked for
// (js/identity.js, IDENTITY_REQUIRED), as these pages say it.
const PROFILE_MISSING = { display_name: "Your name", avatar: "A picture", date_of_birth: "Your date of birth",
  phone: "A phone number", preferred_number: "Your shirt number" };

// Where a finished profile is asked for before signing up: what the signed-in account's player
// profile still lacks, as { id, missing }, or null when nothing is missing. `profile` is
// { state({ signal }), href }, from the app. A read that fails blocks nobody: the answer is null.
async function profileNeeds(profile, signal) {
  if (typeof profile?.state !== "function" || typeof profile.href !== "string") return null;
  try {
    const state = await profile.state({ signal });
    const missing = Array.isArray(state?.missing)
      ? state.missing.filter((name) => Object.prototype.hasOwnProperty.call(PROFILE_MISSING, name)) : [];
    return missing.length ? { id: typeof state.id === "string" && state.id ? state.id : null, missing } : null;
  } catch { return null; }
}

// What stands in the place of the sign-up button for such an account: what is missing, and the way to My identity.
function profileNotice(needs, href) {
  return html`<div class="app-sessions-ask app-sessions-profile" data-session-profile-needed>
    ${needs.id ? html`<p>To sign up, finish your player profile first. It still needs:</p>
      <ul>${needs.missing.map((name) => html`<li data-session-profile-missing="${name}">${PROFILE_MISSING[name]}</li>`)}</ul>`
      : html`<p>To sign up, create your player profile first.</p>`}
    <p><a class="app-button app-sessions-primary" href="${href}" data-session-profile-go>${needs.id ? "Complete my profile" : "Create my profile"}</a></p>
  </div>`;
}

// Shared by both screens: one status line, one error box, and a guard against stale work.
function screen(mainEl, section, context) {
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

const withdrawal = (action) => action === "cancel" || action === "leave_waitlist";
const REASON_LIMIT = 120;

// The only member cancellation path, shared by the list and the session. The native modal
// keeps the rest of the document inert, including the sign-up sheet and any team choices.
function openLeave(section, button, session, players, signUps, service, view, controllers, reload) {
  const player = players.find((candidate) => candidate.id === button.dataset.playerId);
  const action = button.dataset.sessionAction;
  if (!session || !player || session.id !== button.dataset.sessionId || !withdrawal(action)
      || sessionChoice(session, player, signUps).action !== action) return;
  const wait = action === "leave_waitlist";
  const entry = signUps.find((item) => item.player_id === player.id);
  const team = wait ? sessionWaitLabel(session, entry.waiting_team_id) : teamOf(session, entry.team_id)?.name;
  const dialog = section.ownerDocument.createElement("dialog");
  dialog.className = "app-sessions-sheet app-sessions-leave-dialog";
  dialog.setAttribute("data-session-leave-dialog", "");
  dialog.setAttribute("aria-labelledby", "session-leave-title");
  dialog.setAttribute("aria-describedby", "session-leave-who session-leave-scope");
  mount(dialog, html`<header class="app-sessions-sheet-head">
    <div><h2 id="session-leave-title" tabindex="-1" autofocus>${wait ? "Leave the waitlist" : "Withdraw from this session"}</h2>
      <p class="app-sessions-sheet-what"><span translate="no">${sessionTitle(session)}</span> · <span>${sessionDayText(session)}</span> · <span translate="no">${clock(session)}</span></p></div>
    <button type="button" class="app-button" data-session-leave-close><span class="app-visually-hidden">Close</span></button></header>
    <p id="session-leave-who">${avatarTemplate(player.display_name)} <strong translate="no">${player.display_name}</strong>
      ${team ? html`<span translate="no">${team}</span>` : null}<span>${wait ? "On the waitlist" : "Registered"}</span>
      ${player.is_self ? html`<span class="app-sessions-badge">My sign-up</span>` : null}</p>
    <label for="session-leave-reason">Reason for leaving <span>Required</span></label>
    <p id="session-leave-scope"><strong>All registered, waitlisted and withdrawn players in this session and its organisers can see your reason.</strong>
      <span>You can write “Personal reasons” instead of sharing details.</span></p>
    <textarea id="session-leave-reason" data-session-reason rows="3" required autocomplete="off"
      aria-describedby="session-leave-scope session-leave-length session-leave-error"></textarea>
    <p id="session-leave-length" translate="no">0 / ${REASON_LIMIT}</p>
    <p id="session-leave-error" class="app-error" role="alert" tabindex="-1" hidden></p>
    <p class="app-sessions-leave-effect">${wait ? "You will lose your position in the queue."
      : session.waitlist_enabled ? "The spot will be released immediately. Waiting players move up in order."
      : "The spot will be released immediately."}</p>
    ${!wait && session.registration_closes_at ? html`<p class="app-muted">Leaving after the sign-up deadline counts as a late cancellation.</p>` : null}
    <div class="app-sessions-leave-actions">
      <button type="button" class="app-button" data-session-keep>${wait ? "Stay on the waitlist" : "Keep my sign-up"}</button>
      <button type="button" class="app-button app-sessions-primary" data-session-leave disabled>${wait ? "Confirm leaving the waitlist" : "Confirm withdrawal"}</button>
    </div>`);
  const field = dialog.querySelector("[data-session-reason]");
  const confirm = dialog.querySelector("[data-session-leave]");
  const error = dialog.querySelector("#session-leave-error");
  const length = dialog.querySelector("#session-leave-length");
  const viewport = section.ownerDocument.defaultView?.visualViewport;
  const fit = () => fitViewport(dialog, viewport);
  const finish = (restore = true) => {
    viewport?.removeEventListener("resize", fit);
    viewport?.removeEventListener("scroll", fit);
    controllers.leave = null;
    dialog.close();
    dialog.remove();
    if (restore && view.current()) button.focus({ preventScroll: true });
  };
  function dismiss() { if (!controllers.write) finish(); }
  // Count Unicode characters, not UTF-16 units. Native maxlength also counts the outer
  // whitespace and can silently truncate a pasted reason before the person checks it.
  function validate() {
    const reason = sessionReasonText(field.value);
    const size = [...reason].length;
    length.textContent = `${size} / ${REASON_LIMIT}`;
    confirm.disabled = !size || size > REASON_LIMIT || Boolean(controllers.write);
    field.setAttribute("aria-invalid", String(size > REASON_LIMIT));
    error.hidden = size <= REASON_LIMIT;
    error.textContent = error.hidden ? "" : "Enter a reason of 1 to 120 characters.";
    return confirm.disabled ? "" : reason;
  }
  async function submit() {
    if (!view.current() || !dialog.open || controllers.write) return;
    const reason = validate();
    if (!reason) return;
    const controller = new AbortController();
    controllers.write = controller;
    field.readOnly = true;
    for (const control of dialog.querySelectorAll("button")) control.disabled = true;
    confirm.textContent = "Cancelling…";
    let result;
    try {
      const options = { signal: controller.signal, reason };
      result = await (player.by_name ? service.cancelByName(session.id, player.id, options)
        : service.cancel(session.id, player.id, options));
    } catch (problem) {
      if (!view.current() || !dialog.open) return;
      // Keep the draft local to this player and this dialog. A retry still requires confirmation.
      field.readOnly = false;
      for (const control of dialog.querySelectorAll("button")) control.disabled = false;
      confirm.textContent = wait ? "Confirm leaving the waitlist" : "Confirm withdrawal";
      error.textContent = sessionProblemText(problem?.code);
      error.hidden = false;
      error.focus();
      return;
    } finally { controllers.write = null; }
    if (!view.current()) return;
    finish(false);
    await reload();
    if (view.current() && !section.querySelector("[data-sessions-error]").textContent) {
      view.say(sessionResultText(result, player, session), false, true);
    }
  }
  field.addEventListener("input", validate);
  confirm.addEventListener("click", submit);
  dialog.querySelector("[data-session-keep]").addEventListener("click", dismiss);
  dialog.querySelector("[data-session-leave-close]").addEventListener("click", dismiss);
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); dismiss(); });
  dialog.addEventListener("keydown", (event) => {
    event.stopPropagation(); // Escape must not also close the sign-up sheet underneath.
    if (event.key === "Escape") { event.preventDefault(); dismiss(); }
  });
  dialog.addEventListener("click", (event) => {
    event.stopPropagation();
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dismiss();
  });
  view.say("");
  controllers.leave = finish;
  section.append(dialog);
  dialog.showModal();
  dialog.querySelector("#session-leave-title").focus({ preventScroll: true });
  viewport?.addEventListener("resize", fit);
  viewport?.addEventListener("scroll", fit);
  fit();
}

// Phones can shrink and pan the visual viewport without resizing the layout viewport
// when the keyboard appears. Keep both sheets scrollable above that lower edge.
function fitViewport(sheet, viewport) {
  if (!viewport || !sheet) return;
  const doc = sheet.ownerDocument;
  const bottom = Math.max(0, doc.defaultView.innerHeight - viewport.height - viewport.offsetTop);
  sheet.style.bottom = `${bottom}px`;
  sheet.style.setProperty("--sheet-height", `${viewport.height}px`);
  const active = doc.activeElement;
  if (!sheet.contains(active)) return;
  const bounds = sheet.getBoundingClientRect();
  const field = active.getBoundingClientRect();
  if (field.bottom > bounds.bottom || field.top < bounds.top) active.scrollIntoView({ block: "nearest", behavior: "instant" });
}

// Only joins and team changes are allowed here. An old cancellation button can never
// dispatch a reason-free write through this handler.
async function change(service, button, players, reload, view, controllers, sessionOf = () => null) {
  const action = button.dataset.sessionAction;
  const player = players.find((candidate) => candidate.id === button.dataset.playerId);
  const session = sessionId(button.dataset.sessionId);
  if (!player || !session || !["sign_up", "join_waitlist", "join_team"].includes(action)) return false;
  const team = sessionId(button.dataset.teamId);
  const controller = new AbortController();
  controllers.write = controller;
  view.say("Signing up…");
  let message = "";
  let failed = false;
  let result;
  try {
    result = await (player.by_name ? service.signUpByName(session, { player: player.id, team, signal: controller.signal })
      : service.signUp(session, player.id, { team, signal: controller.signal }));
    message = sessionResultText(result, player, sessionOf(session));
  } catch (error) {
    message = sessionProblemText(error?.code);
    failed = true;
  }
  if (controllers.write === controller) controllers.write = null;
  if (!view.current()) return true;
  // Reload either way: after a refusal the screen must show where things really stand.
  await reload(failed ? null : result.status);
  if (view.current() && message) view.say(message, failed, true);
  return true;
}

// `createProfile` is given when a signed-in member's first sign-up can make their player profile
// (see sessionDetailView). The list then says so, where it used to send them to My identity first.
// `profile` is given where signing up asks for a finished player profile (the club's rule of
// 2026-12-09): { state({ signal }), href }. An account whose profile lacks something is told so
// above the list, and its rows have no sign-up button.
// `accountLists`: the club's own lists are for registered players (app/config.js). A name this
// phone remembers is then offered a sign-up only where another club has a team.
export function sessionsView(mainEl, { service, context = {}, signInHref = "#/sign-in", createProfile = null, profile = null,
  accountLists = false, teamWaiting = false, finishing = false } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-sessions-index" aria-labelledby="sessions-title">
      <header class="app-sessions-head">
        <div class="app-sessions-heading"><h1 id="sessions-title">Sessions</h1>
          <button type="button" data-sessions-action="reload">Refresh</button></div>
        <div data-sessions-hint></div>
        <div data-sessions-due></div>
      </header>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-sessions-filter hidden></div>
      <div data-sessions-list aria-busy="true"></div>
      <nav class="app-sessions-actions" aria-label="Session pages" hidden>
        <button type="button" class="app-button" data-sessions-action="previous" hidden>Earlier sessions</button>
        <button type="button" class="app-button" data-sessions-action="next" hidden>Later sessions</button>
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
  let needs = null;   // what the signed-in account's profile lacks, where that stops a sign-up
  let offset = 0;
  let generation = 0;
  let busy = false;

  const filter = section.querySelector("[data-sessions-filter]");
  const previous = section.querySelector('[data-sessions-action="previous"]');
  const next = section.querySelector('[data-sessions-action="next"]');
  let type = "";

  function controls() {
    const blocked = busy || !available;
    previous.hidden = offset === 0;
    next.hidden = !data?.hasMore;
    previous.parentElement.hidden = previous.hidden && next.hidden;
    for (const button of section.querySelectorAll("button")) button.disabled = blocked || button.hidden;
    list.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function card(session, date) {
    const single = data.players.length === 1;
    const cancelled = session.status === "cancelled";
    const visitor = !data.signedIn;
    const offer = visitor && session.sign_up_open && !cancelled ? guestOffer(session, accountLists, teamWaiting) : null;
    const signed = data.players.filter((player) => session.my_sign_ups.some((entry) => entry.player_id === player.id));
    const prompt = offer?.cta || (teamsOf(session).length ? "Choose a team" : "Sign up");
    const details = offer && !offer.available;
    const first = !data.players.length || (visitor && !signed.length && details);
    const place = sessionPlace(session);
    return html`<li class="app-sessions-row" data-session-row="${session.id}">
      <time class="app-sessions-tile" datetime="${session.start_time}">
        <span class="app-visually-hidden app-sessions-day">${sessionDayText(session)}</span>
        <b aria-hidden="true">${date.day}</b><span aria-hidden="true">${date.weekday}</span>
      </time>
      <div class="app-sessions-info">
        <div class="app-sessions-top"><time datetime="${session.start_time}" translate="no">${clock(session)}</time>
          <span class="app-sessions-type">${sessionTypeLabel(session.game_type)}</span>
          ${offer ? html`<span class="app-sessions-badge${details ? " is-limited" : ""}" data-session-access>${offer.label}</span>` : null}</div>
        <h3><a href="${sessionHref(session)}" translate="no">${sessionTitle(session)}</a></h3>
        <p class="app-sessions-location">${place === "Place to be confirmed" ? html`<span>${place}</span>` : html`<span translate="no">${place}</span>`}${
          !cancelled && session.fee > 0 ? html` · <span>${sessionFeeText(session.fee)}</span>` : null}</p>
        <div class="app-sessions-row-bottom">
          ${cancelled ? html`<p class="app-error" data-session-cancelled>Cancelled${session.cancellation_reason ? `: ${session.cancellation_reason}` : ""}</p>`
            : html`<div class="app-sessions-availability"><span>${sessionPlacesText(session)}</span>${offer?.places
              ? html` <span class="app-sessions-outside" data-session-outside>${offer.places}</span>` : null}</div>`}
          ${playerLines(session, single ? data.players : signed, session.my_sign_ups,
            { buttons: single, blocked: Boolean(needs), accountLists, teamWaiting })}
          ${!cancelled && first && session.sign_up_open && !needs
            ? html`<a class="app-button${details ? "" : " app-sessions-primary"}" href="${sessionHref(session)}" data-session-go>${prompt}</a>`
            : data.players.length > 1 && !cancelled ? html`<a class="app-button" href="${sessionHref(session)}">Choose who to sign up</a>` : null}
        </div>
      </div>
    </li>`;
  }

  function render() {
    // The list needs no introduction: each row that can be signed up for has its button. Only an
    // account that can neither sign up with one tap nor make its profile here is told where to go.
    mount(hint, data && needs ? profileNotice(needs, profile.href)
      : data && data.players.length === 0 && data.signedIn && typeof createProfile !== "function"
        ? html`<p>To sign up with your account, first add your player profile in <a href="#/identity">My identity</a>. Or open a session and add your name.</p>`
        : null);
    // This is deliberately a filter over the one page the service returned, never over unseen rows.
    const types = ["pickup", "training", "friendly"].filter((kind) => data?.sessions.some((row) => row.game_type === kind));
    filter.hidden = types.length < 2;
    if (filter.hidden || !types.includes(type)) type = "";
    mount(filter, filter.hidden ? null : html`<div role="group" aria-label="Session type">
      ${["", ...types].map((kind) => html`<button type="button" data-sessions-type="${kind}" aria-pressed="${type === kind}">${kind ? sessionTypeLabel(kind) : "All"}</button>`)}
    </div>${offset || data.hasMore ? html`<p class="app-muted">Filters apply to this page only.</p>` : null}`);
    if (!data) { mount(list, null); return; }
    if (data.sessions.length === 0) {
      mount(list, html`<p>${offset === 0 ? "No sessions are open for sign-up right now." : "No more sessions."}</p>`);
      return;
    }
    const months = [];
    for (const session of data.sessions) {
      if (type && type !== session.game_type) continue;
      const date = sessionCalendar(session);
      if (!months.length || months[months.length - 1].month !== date.month) months.push({ month: date.month, rows: [] });
      months[months.length - 1].rows.push(card(session, date));
    }
    mount(list, months.map((group) => html`<h2 class="app-sessions-month">${group.month}</h2>
      <ul class="app-sessions-rows">${group.rows}</ul>`));
  }

  // For the people who run sessions: how many are waiting to be finished. Everyone else gets
  // an empty answer from the database, and a failure here never hides the list.
  // Only where sessions are finished one by one (`finishing`; SESSION_FINISH_ENABLED in
  // app/config.js). Where they are not, no session is ever finished: the line would stand on
  // the list for good, and lead to a page that is not there. (The owner's report of 2026-12-14:
  // "1 session is waiting to be finished", which could not be opened.) Nothing is asked then.
  async function loadDue(ticket, signal) {
    mount(due, null);
    if (finishing !== true || typeof service.toFinish !== "function") return;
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
      // Read before the list is drawn, so that a button that would be refused is never shown.
      const lacking = loaded.signedIn ? await profileNeeds(profile, controller.signal) : null;
      if (ticket !== generation || !view.current()) return;
      if (offset !== nextOffset) type = "";
      data = loaded; offset = nextOffset; needs = lacking;
      render();
      view.say("");
      if (loaded.signedIn) void loadDue(ticket, controller.signal);
      else mount(due, null);
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      data = null; needs = null; render();
      view.say(sessionProblemText(error?.code, true), true);
    } finally {
      if (ticket === generation) { busy = false; if (view.current()) controls(); }
    }
  }

  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || busy || controllers.leave || button.disabled || button.hidden || !section.contains(button) || !view.current()) return;
    if (button.hasAttribute("data-sessions-type")) {
      type = button.dataset.sessionsType;
      render();
      filter.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
      return;
    }
    if (withdrawal(button.dataset.sessionAction) && data) {
      const session = data.sessions.find((listed) => listed.id === button.dataset.sessionId);
      openLeave(section, button, session, data.players, session?.my_sign_ups, service, view, controllers, () => load(offset));
      return;
    }
    const page = button.dataset.sessionsAction;
    if (page === "reload") void load(offset);
    else if (page === "previous") void load(Math.max(0, offset - SESSION_LIMITS.page));
    else if (page === "next") void load(offset + SESSION_LIMITS.page);
    else if (button.dataset.sessionAction && data) {
      busy = true; controls();
      void change(service, button, data.players, () => load(offset), view, controllers,
        (id) => data.sessions.find((listed) => listed.id === id) || null).then((started) => {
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
    controllers.leave?.(false);
  };
}

// What to say when a member's first sign-up stopped at saving their name (the identity service's failures).
// When the league player a member picked could not be linked. The sign-up itself went through.
const LEAGUE_PROBLEM = "Your league photo could not be added. You can add it later in My identity.";

const PROFILE_PROBLEMS = {
  invalid_identity: "Type a name of 1 to 40 characters.",
  identity_exists: "Your account already has a player profile. Use the button above.",
  identity_unavailable: "Your name could not be saved. Reload and try again.",
  load_failed: "Your name could not be saved. Check your connection and try again.",
  save_unconfirmed: "We could not confirm that your name was saved. Reload and check before trying again.",
};

// `createProfile(name, { signal })` saves the signed-in member's player profile and resolves to its
// id. With it, a member who has no profile yet is asked for a name once, here, and signed up with it.
// `league` is the league service (js/league.js). With it, that member can pick themselves from the
// NCCSF league's players instead of typing, and their league photo is linked to the new profile.
// `share` is what the Share button needs from the browser (js/app.js, shareTools): address(hash),
// translate(text), clipboard, legacyCopy(), send(data), setTitle(text), setCard(card), and for the
// picture picture(details), sendPicture(dataUrl) and download. Without it the page has no Share
// button and leaves the page's title and card alone.
// `profile` is given where signing up asks for a finished player profile: { state({ signal }), href }.
// An account whose profile lacks something gets, in place of its sign-up button, what is missing
// and the way to My identity. (The app then gives no `createProfile`: the profile is made there.)
export function sessionDetailView(mainEl, { service, context = {}, session: requested, signInHref = "#/sign-in",
  createProfile = null, league = null, share = null, profile = null, accountLists = false, registerHref = "",
  teamWaiting = false } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-sessions-detail" aria-labelledby="session-title">
      <p class="app-sessions-back"><a href="#/sessions">All sessions</a><a href="#/identity" data-session-identity hidden>My identity</a></p>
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
  const stopPhotos = avatarFallback(section);
  const leagueOn = typeof league?.link === "function";
  let data = null;
  let needs = null;   // what the signed-in account's profile lacks, where that stops a sign-up
  let generation = 0;
  let busy = false;
  // The league picker keeps what it shows while the page around it is drawn again.
  let leagueRoot = null;
  let picker = null;
  let leaguePick = null;
  let leagueNote = "";
  // A name typed for someone without an account that is on this list already: the page asks
  // before it adds a second one. What was asked about is kept here until it is answered.
  let sameName = null;
  // The Share part keeps what it shows, too.
  let shareRoot = null;
  let sharePart = null;
  // The sign-up is a sheet that the one button of the page opens. It stays open while the page is
  // drawn again, so that a refusal leaves it there with what is true now; a change that went
  // through closes it, and what happened is then read on the page.
  let sheetOpen = false;

  // When the session is, as one piece of text: "Sat, Jun 15, 7:00 PM PDT".
  const whenText = (session) => `${sessionDayText(session)}, ${sessionClockText(session.start_time, session.timezone, true)}`;
  const shareWords = () => {
    if (!data || typeof share?.address !== "function") return "";
    const { session } = data;
    const address = share.address(sessionHref(session));
    return !address ? "" : shareText({ title: sessionTitle(session), when: whenText(session), place: sessionPlace(session), address,
      type: session.game_type }, typeof share.translate === "function" ? share.translate : undefined);
  };

  // What the picture says. Canvas text is not page text, so the app's own words are put into the
  // page's language here; what an organiser typed stays as written.
  const pictureDetails = () => {
    const { session } = data;
    const say = typeof share.translate === "function" ? share.translate : (words) => words;
    const address = share.address(sessionHref(session));
    return { kind: say(sessionTypeLabel(session.game_type)), title: sessionTitle(session), when: say(whenText(session)),
      place: say(sessionPlace(session)), address, caption: say("Scan the code to sign up"), site: shareHost(address) };
  };

  function placeShare() {
    const slot = body.querySelector("[data-session-share]");
    if (!slot) return;
    if (!sharePart) {
      shareRoot = mainEl.ownerDocument.createElement("div");
      sharePart = sessionShare(shareRoot, { text: shareWords, isCurrent: view.current,
        picture: typeof share.picture === "function" ? () => (data ? share.picture(pictureDetails()) : null) : null,
        sendPicture: share.sendPicture || null, download: share.download !== false,
        link: () => (data ? { title: shareTitle({ title: sessionTitle(data.session), when: whenText(data.session) }),
          url: share.address(sessionHref(data.session)) } : null),
        clipboard: share.clipboard || null, legacyCopy: share.legacyCopy || null, send: share.send || null });
    }
    slot.append(shareRoot);
    sharePart.refresh();
  }

  function controls() {
    // The button that confirms a team cannot be pressed before a team is chosen.
    for (const button of section.querySelectorAll("button")) {
      button.disabled = busy || !available || !key || button.hasAttribute("data-session-needs-choice");
    }
    body.setAttribute("aria-busy", busy ? "true" : "false");
  }

  const viewport = mainEl.ownerDocument.defaultView?.visualViewport;
  function fitSheet() {
    if (sheetOpen && !controllers.leave) fitViewport(body.querySelector("[data-session-sheet]"), viewport);
  }
  viewport?.addEventListener("resize", fitSheet);
  viewport?.addEventListener("scroll", fitSheet);

  // Opening moves focus to the heading, closing restores it to the opener without scrolling.
  function placeSheet(focus = false) {
    const sheet = body.querySelector("[data-session-sheet]");
    const opener = body.querySelector("[data-session-sheet-open]");
    if (!sheet) sheetOpen = false;
    // The page says so itself: the stylesheet keeps its end clear of the bar, and shows a message clear of the sheet.
    section.classList.toggle("app-sessions-has-bar", Boolean(body.querySelector("[data-session-bar]")));
    section.classList.toggle("app-sessions-sheet-open", sheetOpen);
    if (!sheet) return;
    sheet.hidden = !sheetOpen;
    const backdrop = body.querySelector("[data-session-sheet-backdrop]");
    if (backdrop) backdrop.hidden = !sheetOpen;
    // While the sheet is open, the page's own parts behind it take no keyboard and no touch.
    for (const part of body.children) {
      if (part !== sheet && part !== backdrop) part.inert = sheetOpen;
    }
    if (opener) opener.setAttribute("aria-expanded", sheetOpen ? "true" : "false");
    if (sheetOpen) {
      fitSheet();
      sheet.scrollTop = 0;
    }
    if (focus) (sheetOpen ? sheet.querySelector("#session-sign-up-title") : opener)?.focus({ preventScroll: true });
  }
  function openSheet() {
    if (!data || sheetOpen) return;
    sheetOpen = true;
    placeSheet(true);
  }
  function closeSheet(focus = true) {
    if (!sheetOpen) return;
    sheetOpen = false;
    closeSame();
    placeSheet(focus);
  }
  // A change that went through is said with the keyboard's focus on it: the sheet is closed first.
  // A refusal leaves the sheet open, and is shown above it.
  const said = view.say;
  view.say = (message = "", failed = false, focus = false) => {
    if (message && focus && !failed) closeSheet(false);
    said(message, failed, focus);
  };

  // Where the sheet would hold one thing to press and nothing to choose, the page's one button does
  // it at once: a session without teams signs the account's own player up with one tap, as it did
  // when that button stood in the page (and so for the one name a phone remembers, and for the
  // waitlist of a full session). Anything more is in the sheet, which the button then opens: a team
  // to choose, a second person, a form for a name, a profile to finish.
  function placeBar() {
    const main = body.querySelector("[data-session-bar-main]");
    const sheet = body.querySelector("[data-session-sheet]");
    if (!main || !sheet || main.dataset.sessionBarState !== "open") return;
    const held = [...sheet.querySelectorAll("[data-player-line] button, [data-player-line] a.app-button, [data-session-name-form], [data-session-profile-needed]")];
    const only = held.length === 1 && held[0].matches('button[data-session-action="sign_up"], button[data-session-action="join_waitlist"]') ? held[0] : null;
    if (!only) return;
    for (const name of ["data-session-sheet-open", "aria-haspopup", "aria-expanded"]) main.removeAttribute(name);
    for (const name of ["sessionAction", "sessionId", "playerId", "teamId"]) main.dataset[name] = only.dataset[name];
  }

  // A team is chosen: the button that confirms it says so, carries the team, and can be pressed.
  // On a player's line the button signs that player up; in the form it adds the typed name.
  function choose(input) {
    const confirm = input.closest("[data-player-line], [data-session-name-form]")?.querySelector("[data-session-confirm]");
    if (!confirm) return;
    const waits = input.dataset.sessionChoice === "wait";
    if ("nameTeam" in confirm.dataset) {
      confirm.dataset.nameTeam = input.value;
      if (waits) confirm.dataset.nameWait = input.value; else delete confirm.dataset.nameWait;
    } else {
      confirm.dataset.teamId = input.value;
      if (waits) confirm.dataset.sessionWait = input.value; else delete confirm.dataset.sessionWait;
    }
    const note = confirm.parentElement.querySelector("[data-session-choice-note]");
    note.classList.toggle("is-waiting", waits);
    note.textContent = waits ? "Waitlist only. You do not have a spot yet. If one opens, the next player in line moves in automatically."
      : "A spot is available. Confirm to join the team.";
    confirm.textContent = input.dataset.sessionChoiceSays;
    confirm.removeAttribute("data-session-needs-choice");
    confirm.disabled = busy || !available || !key;
  }
  // Where there is one team to choose, it is chosen already.
  function placeChoices() {
    for (const group of body.querySelectorAll("[data-session-choices]")) {
      const options = group.querySelectorAll("input[data-session-choice]");
      if (options.length === 1) { options[0].checked = true; choose(options[0]); }
    }
  }

  function placePicker() {
    const slot = body.querySelector("[data-session-league]");
    if (!slot) return;
    if (!picker) {
      leagueRoot = mainEl.ownerDocument.createElement("div");
      picker = leaguePicker(leagueRoot, { league, isCurrent: view.current,
        onPick(player) {
          leaguePick = player;
          const input = section.querySelector("#session-name");
          if (input && player) input.value = player.name.slice(0, 40);
        } });
    }
    slot.append(leagueRoot);
  }

  // What there is to know about a session, in a few rows, each with a mark in front of it (drawn by
  // the page): date, arrival, kick-off and end; who the game is
  // against; where, with the address under it; the kit, with the fee beside it. A piece is there
  // only for what the session has. Each piece keeps its name: the first of a row is named by the
  // row's mark and the address stands under its place, so their names are not drawn, and are read
  // by a screen reader. (The admins' feedback of 2026-12-08 asked for the pieces apart, each with
  // its name; the owner's of 2026-12-15, for a shorter page with all of it kept: the names of who
  // is coming were more than a screen down.)
  // What an organiser typed (the place, the address, the kit) is never translated.
  // What an organiser typed, with the web addresses in it as links (js/sessions.js: sessionTextParts).
  // A map link pasted as the address, or in the notes, can then be tapped. An address is never translated.
  const typed = (value) => sessionTextParts(value).map((part) => (part.href
    ? html`<a href="${part.href}" rel="noopener noreferrer" translate="no" data-session-link>${part.text}</a>` : part.text));

  function facts(session) {
    const address = session.address || session.venue?.address;
    // Never turn arbitrary link-like text into a destination. A pasted map link is already
    // validated by sessionTextParts; for a street address offer a search only on a tap.
    const parts = sessionTextParts(address);
    const pasted = parts.length === 1 && parts[0].href;
    const search = address?.trim() && !/[:<>]/.test(address) && !parts.some((part) => part.href)
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address.trim())}` : null;
    const map = pasted || sessionSafeUrl(session.venue?.map_url) || search;
    const place = [session.venue?.name.trim(), session.field_label?.trim()].filter(Boolean).join(", ");
    const piece = (key, name, value) => html`<div class="app-sessions-fact" data-session-fact="${key}"><dt>${name}</dt>${value}</div>`;
    const kit = session.kit_color ? piece("kit", "Kit", html`<dd data-session-kit translate="no">${mark("kit")}${session.kit_color}</dd>`)
      // A game is played in a kit. Until its organiser has said which, the page says that it is
      // open: with no line at all, players took it that the page had left it out (2026-12-12).
      : session.game_type === "friendly" && !session.started && ["published", "reg_closed"].includes(session.status)
        ? piece("kit", "Kit", html`<dd data-session-kit-open>${mark("kit")}To be confirmed</dd>`) : null;
    const rows = [
      ["when", [
        piece("when", "When", html`<dd data-session-when>${mark("when")}${sessionDayText(session)}</dd>`),
        session.gather_time ? piece("gather", "Be there", html`<dd data-session-gather translate="no">${clock(session, session.gather_time, false)}</dd>`) : null,
        piece("start", "Kick-off", html`<dd data-session-start translate="no">${clock(session)}</dd>`),
        session.end_time ? piece("end", "Ends", html`<dd data-session-end translate="no">${clock(session, session.end_time, false)}</dd>`) : null]],
      ["opponent", [session.opponent
        ? piece("opponent", "Opponent", html`<dd data-session-opponent translate="no">${mark("opponent")}${session.opponent}</dd>`) : null]],
      ["where", [
        piece("where", "Where", html`<dd data-session-place>${mark("where")}${place ? html`<span translate="no">${place}</span>` : "Place to be confirmed"}${
          map ? html` <a class="app-button" data-session-map href="${map}" rel="noopener noreferrer">Map</a>` : null}</dd>`),
        address ? piece("address", "Address", html`<dd data-session-address translate="no">${typed(address)}</dd>`) : null]],
      // The fee stands beside the kit; where a session has no kit to speak of, it has the row to itself.
      [kit ? "kit" : "fee", [kit,
        session.fee > 0 ? piece("fee", "Fee", html`<dd data-session-fee>${kit ? null : mark("fee")}${sessionFeeText(session.fee)}</dd>`) : null]],
    ].map(([name, pieces]) => [name, pieces.filter(Boolean)]).filter(([, pieces]) => pieces.length > 0);
    return html`<div class="app-sessions-facts" data-session-facts>${rows.map(([name, pieces]) => html`
      <dl class="app-sessions-fact-row" data-session-fact-row="${name}">${pieces}</dl>`)}</div>`;
  }

  // Only an explicit grant permits rendering withdrawal details, even in a hidden panel.
  // Staff can receive other players' ids. A name or an id alone is not evidence of ownership.
  const leaves = () => Array.isArray(data.leaves) ? data.leaves : [];
  const managed = (entry) => data.players.find((player) => player.id === entry.player_id
    && !data.signUps.some((active) => active.player_id === player.id));
  const hasLeft = (player) => player && data.canViewLeaveReasons === true
    && leaves().some((entry) => entry.player_id === player.id && managed(entry));
  let selected = "registered";
  function selectRoster(name, focus = false) {
    const tabs = [...body.querySelectorAll("[data-session-tab]")];
    if (!tabs.some((tab) => tab.dataset.sessionTab === name)) return;
    selected = name;
    for (const tab of tabs) {
      const active = tab.dataset.sessionTab === selected;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      body.querySelector(`#${tab.getAttribute("aria-controls")}`).hidden = !active;
      if (active && focus) tab.focus({ preventScroll: true });
    }
    const jumps = body.querySelector("[data-session-count-teams]");
    if (jumps) jumps.hidden = selected !== "registered";
  }

  function leaveList(numbered) {
    const allowed = data.canViewLeaveReasons === true;
    const entries = leaves();
    const row = (entry) => {
      const player = managed(entry);
      const time = entry.cancelled_at && clock(data.session, entry.cancelled_at, false);
      return html`<li>${avatarTemplate(entry.display_name, entry.photo_url)}<div>
        <p><strong translate="no">${entry.display_name}</strong>
          ${entry.chinese_name ? html`<span lang="zh-Hans" translate="no">${entry.chinese_name}</span>` : null}
          ${player ? html`<span data-session-leave-mine>${player.is_self ? "You've withdrawn." : "Managed by you"}</span>` : null}
          ${time ? html`<time datetime="${entry.cancelled_at}" translate="no">${time}</time>` : null}</p>
        ${entry.reason ? html`<p data-leave-reason dir="auto" translate="no">${entry.reason}</p>` : null}
      </div></li>`;
    };
    return html`<div class="app-sessions-team app-sessions-leaves">
      <h3><span class="app-sessions-team-name">Leave notices</span></h3>
      <p class="app-sessions-leave-scope">${allowed ? "Players in this session can see these reasons."
        : "Only registered, waitlisted and withdrawn players in this session and its organisers can see the reasons."}</p>
      ${!entries.length ? html`<p class="app-muted">Nobody has withdrawn.</p>` : !allowed ? numbered(entries)
        : html`<ul class="app-sessions-leave-rows">${entries.map(row)}</ul>`}
      ${allowed && entries.some(managed) ? html`<p class="app-muted">Your previous spot or waitlist position is not reserved.</p>` : null}
    </div>`;
  }

  // The bar at the bottom of the screen: Share, and the page's one button. The button says where the
  // viewer stands, or what they can do, and opens the sign-up. The viewer is the account's own
  // player, else the one name this phone has added; with neither, the button speaks of the session.
  // (The owner's ask of 2026-12-15, after the club's WeChat mini program: one button at the bottom.)
  function bar(offer) {
    const { session, players, signUps } = data;
    // The one name a phone remembers is spoken of where it may sign up (a list of the club's own takes no typed
    // names, where that rule is on), and where it is on the list already.
    const one = players.length === 1 ? players[0] : null;
    const me = players.find((player) => player.is_self)
      || (one && (sessionNamesAllowed(session, { accountLists }) || signUps.some((signUp) => signUp.player_id === one.id)) ? one : null);
    const who = me || { id: "", display_name: "", is_self: true, can_sign_up: true };
    const choice = sessionChoice(session, who, me ? signUps : []);
    const mine = me ? signUps.find((signUp) => signUp.player_id === me.id) || null : null;
    const team = mine ? teamOf(session, mine.team_id) : null;
    const name = who.display_name.trim() || "This player";
    // What the button opens for someone who is on a list: with teams, the way to another team too.
    const change = teamsOf(session).length ? "Change or cancel" : "Open to cancel";
    // A phone that has added several names, with no account: how many of them are on the list.
    const theirs = me ? [] : signUps.filter((signUp) => players.some((player) => player.id === signUp.player_id));
    const listed = theirs.filter((signUp) => signUp.status === "registered").length;
    let state = "none";
    let says = "";
    let more = "";
    if (theirs.length && session.status !== "cancelled" && !(session.started && !listed)) {
      state = listed ? "in" : "waiting";
      says = listed ? (listed === 1 ? "1 of your names is in." : `${listed} of your names are in.`)
        : theirs.length === 1 ? "1 of your names is waiting." : `${theirs.length} of your names are waiting.`;
      more = session.started ? "The list is locked." : change;
    } else if (choice.state === "in" && session.status !== "cancelled") {
      state = "in";
      says = team ? (who.is_self ? `You're in: ${team.name}.` : `${name} is in: ${team.name}.`) : (who.is_self ? "You're in." : `${name} is in.`);
      more = choice.action ? change : session.started ? "The list is locked." : "";
    } else if (choice.state === "waiting" && session.status !== "cancelled" && !session.started) {
      state = "waiting";
      says = `Waiting: number ${choice.position}`;
      more = choice.action ? change : "";
    } else if (choice.action) {
      state = "open";
      if (offer && !offer.allowed) says = "Sign in to join";
      else if (offer && !offer.available) says = "View details";
      else if (needs && who.is_self) says = needs.id ? "Complete my profile" : "Create my profile";
      else if (teamsOf(session).length && (choice.action === "sign_up" || teamWaiting)) {
        const joinable = sessionTeamsFor(session, offer ? guest : who, { accountLists });
        says = !joinable.some(roomIn) && sessionWaitLines(session, joinable).length ? "Choose a waitlist" : "Choose a team";
      } else if (choice.action === "sign_up" && hasLeft(me)) says = "Sign up again";
      else says = sessionActionLabel(choice.action, who);
      if (hasLeft(me) && me.is_self) more = "You've withdrawn.";
    } else {
      says = sessionStateText(choice, who, session) || "Sign-up";
    }
    return html`<div class="app-sessions-bar" data-session-bar>
      ${share && session.status !== "cancelled" && shareWords() ? html`<div data-session-share></div>` : null}
      <button type="button" class="app-button app-sessions-bar-main${state === "open" ? " app-sessions-primary" : ""}" data-session-bar-main
        data-session-sheet-open data-session-bar-state="${state}" aria-haspopup="dialog" aria-expanded="false"><span class="app-sessions-bar-says" data-session-bar-says>${
        says}</span>${more ? html`<span class="app-sessions-bar-more" data-session-bar-more>${more}</span>` : null}</button>
    </div>`;
  }

  // What the sheet says first: which session this is, when, and where.
  function summary(session) {
    const place = [session.venue?.name.trim(), session.field_label?.trim()].filter(Boolean).join(", ");
    return html`<header class="app-sessions-sheet-head">
      <div data-session-sheet-what><h2 id="session-sign-up-title" tabindex="-1"><span class="app-visually-hidden">Sign-up</span> <span translate="no">${sessionTitle(session)}</span></h2>
        <p class="app-sessions-sheet-what"><span data-session-sheet-when><span>${sessionDayText(session)}</span> · <span translate="no">${clock(session)}</span></span> <span
          data-session-sheet-where>${place ? html`<span translate="no">${place}</span>` : "Place to be confirmed"}</span></p></div>
      <button type="button" class="app-button" data-session-sheet-close><span class="app-visually-hidden">Close</span></button>
    </header>`;
  }

  // How many have signed up, right under what there is to know: the first thing a phone shows after
  // it, where the count used to stand below the sign-up, with the names. A large number, how many
  // places are left while the sign-up is open, how many wait, a bar, and each team with how full it
  // is. What is drawn is for the eye; the sentence that says it (sessionPlacesText) is kept for a
  // screen reader, and is not drawn. (The owner's feedback of 2026-12-15: "on a phone, see at once
  // how many have signed up".)
  function count(session, offer) {
    const taken = session.places_taken;
    const capacity = session.capacity;
    const full = capacity !== null && taken >= capacity;
    const left = capacity === null ? "" : full ? "Full" : !session.sign_up_open ? ""
      : offer?.places ? (capacity - taken === 1 ? "1 spot left in total" : `${capacity - taken} spots left in total`)
      : capacity - taken === 1 ? "1 place left" : `${capacity - taken} places left`;
    return html`<section class="app-sessions-count" data-session-count aria-label="How many have signed up">
      <p class="app-sessions-count-line" aria-hidden="true"><strong
        class="app-sessions-count-number" data-session-count-number>${taken}</strong> <span
        class="app-sessions-count-of" data-session-count-of>${capacity === null ? "signed up" : `/ ${capacity} signed up`}</span>${
        left ? html` <span class="app-sessions-count-left${full ? " is-full" : ""}" data-session-count-left>${left}</span>` : null}${
        session.waiting > 0 ? html` <span class="app-sessions-count-waiting" data-session-count-waiting>${session.waiting} waiting</span>` : null}</p>
      ${capacity === null ? null
        : html`<progress class="app-sessions-meter" data-session-count-meter value="${Math.min(taken, capacity)}" max="${capacity}" aria-hidden="true"></progress>`}
      ${offer?.places ? html`<p class="app-sessions-outside" data-session-outside>${offer.places}</p>` : null}
      <div class="app-sessions-tabs" role="tablist" aria-label="Player lists">
        ${[["registered", `Registered ${taken}`], ["waiting", `Waitlist ${session.waiting}`], ["leave", `Withdrawn ${leaves().length}`]].map(([name, label]) => html`
          <button type="button" role="tab" id="session-tab-${name}" data-session-tab="${name}" aria-controls="session-panel-${name}">${label}</button>`)}
      </div>
      ${teamsOf(session).length ? html`<ul class="app-sessions-count-teams" data-session-count-teams>${teamsOf(session).map((team) => html`
        <li class="${roomIn(team) ? "" : "is-full"}" data-session-count-team="${team.id}"><button type="button" data-session-jump="${team.id}"
          aria-controls="session-team-${team.id}"><span class="app-sessions-count-team" translate="no">${team.name}</span> <b>${
          team.taken}/${team.capacity}${roomIn(team) ? null : html` <span class="app-visually-hidden">Full</span>`}</b></button></li>`)}</ul>` : null}
      <p class="app-visually-hidden" data-session-places>${sessionPlacesText(session)}</p>
    </section>`;
  }

  // The list is in sign-up order. Each name has a round avatar over it: the player's own picture,
  // else the league's photo of them when they linked one, else two characters of the name on a
  // colour. The characters are drawn by the stylesheet, so they are not page text. A shirt number
  // is drawn as a small badge on the avatar; a player's Chinese name stands under the name.
  // Each team shows six faces per row, so eleven players take two rows. The name unfolds in place.
  function people(queues) {
    const { session, attendees } = data;
    const person = (entry) => {
      // No white space between the avatar and the name: an item's text begins with the name. A
      // Chinese name follows it after one space, so that the item reads as two words when copied.
      return html`<li><button type="button" data-session-face aria-expanded="false">${avatarTemplate(entry.display_name, entry.photo_url)}<span
        class="app-sessions-face-name">${entry.jersey_number == null ? null
          : html`<span class="app-sessions-number">#${entry.jersey_number}</span> `}${
          entry.display_name.trim() ? html`<span translate="no">${entry.display_name.trim()}</span>` : "Unnamed player"}${entry.participation === "keeper" ? html` <span>(keeper)</span>` : null}</span>${
        entry.chinese_name ? html` <span class="app-sessions-face-alias" lang="zh-Hans" translate="no" data-session-alias>${entry.chinese_name}</span>` : null}</button></li>`;
    };
    const numbered = (entries) => html`<ol class="app-sessions-people app-sessions-faces">${entries.map(person)}</ol>`;
    const teams = teamsOf(session);
    const loose = attendees.filter((entry) => !teamOf(session, entry.team_id));
    // A team's heading reads "Black (9 of 11)", as it did. Its name is what an organiser typed, and
    // stays as written; the brackets are not drawn, and the count stands at the card's other end.
    const heading = (team, members) => html`<h3 id="session-team-${team.id}" tabindex="-1" data-session-team="${team.id}"><span class="app-sessions-team-name" translate="no">${
      team.name}</span> <span class="app-sessions-team-count${members.length >= team.capacity ? " is-full" : ""}"><span
      class="app-sessions-bracket">(</span>${members.length} of ${team.capacity}<span class="app-sessions-bracket">)</span></span></h3>`;
    return html`<div role="tabpanel" id="session-panel-registered" aria-labelledby="session-tab-registered" tabindex="0">
      <h3 class="app-visually-hidden">Who's coming (${session.places_taken})</h3>
      ${!teams.length ? html`<div class="app-sessions-team" data-session-list>${
          attendees.length ? numbered(attendees) : html`<p>Nobody has signed up yet.</p>`}</div>`
        : teams.map((team) => {
          const members = attendees.filter((entry) => entry.team_id === team.id);
          return html`<div class="app-sessions-team" data-session-team-card="${team.id}">${heading(team, members)}
            ${team.outside ? html`<p class="app-sessions-team-note" data-session-team-outside="${team.id}">Another club's team</p>` : null}
            ${members.length ? numbered(members) : html`<p class="app-muted">Nobody yet.</p>`}</div>`;
        })}
      ${teams.length && loose.length ? html`<div class="app-sessions-team" data-session-team-card=""><h3
        data-session-team="">No team yet (${loose.length})</h3>${numbered(loose)}</div>` : null}
    </div>
    <div role="tabpanel" id="session-panel-waiting" aria-labelledby="session-tab-waiting" tabindex="0" hidden>
      ${!queues.length ? html`<p class="app-muted">Nobody is waiting.</p>` : queues.map((group) => html`<div class="app-sessions-team app-sessions-team-waiting"><h3 data-session-waiting-head="${group.key}">${
          group.label ? `Waiting for ${group.label} (${group.entries.length})` : `Waiting (${group.entries.length})`}</h3>
        <ol class="app-sessions-people app-sessions-faces" data-session-waiting="${group.key}">${group.entries.map(person)}</ol></div>`)}
    </div>
    <div role="tabpanel" id="session-panel-leave" aria-labelledby="session-tab-leave" tabindex="0" data-session-leaves hidden>${leaveList(numbered)}</div>`;
  }

  // A signed-in member whose account has no player profile yet. Their first sign-up asks for a name
  // and saves it as the profile; from then on they sign up with one tap.
  const firstTime = () => Boolean(data) && data.viewer.signedIn && typeof createProfile === "function"
    && !data.players.some((player) => player.is_self);

  // One form, two uses. For a first-time member it makes their profile and signs them up. For
  // everyone else it adds a name without an account: the first name on a phone is the person's own.
  function nameForm(queues) {
    const { session, players, signUps } = data;
    const member = firstTime();
    if ((!member && typeof service.signUpByName !== "function") || !session.sign_up_open) return null;
    const full = session.capacity !== null && session.places_taken >= session.capacity;
    if (full && !session.waitlist_enabled) return null;
    // Where the club's own lists are for registered players, a typed name is for another club's
    // team: the form is there only where the session has one, and offers only such teams. With
    // none of them free, there is nothing to offer (the page says so under the lines).
    const named = accountLists && !member;
    if (named && !sessionNamesAllowed(session, { accountLists })) return null;
    const offered = named ? sessionTeamsFor(session, { by_name: true }, { accountLists }) : teamsOf(session);
    const open = full ? [] : offered.filter(roomIn);
    // Where a full team has its own waitlist (migration 0024): a line for each team with no place.
    const lines = teamWaiting ? sessionWaitLines(session, offered) : [];
    if (named && !full && !open.length && !lines.length) return null;
    // Where a finished profile is asked for, a signed-in account signs up as itself, with its
    // profile: the form for typed names is then for other people, and folded away.
    const first = players.length === 0 && !(profile && data.viewer.signedIn);
    // The name picked from the league is offered; else the one name this phone already uses, unless
    // that name is on this list already.
    const known = member && leaguePick ? leaguePick.name.slice(0, 40)
      : member && players.length === 1 && !signUps.some((signUp) => signUp.player_id === players[0].id)
        ? players[0].display_name.trim() : "";
    // For whoever has no name on this page yet, this form is the way in: its buttons are the filled
    // ones. For someone who has, it adds another person, and is folded away until it is asked for.
    const own = member || first;
    const filled = own ? " app-sessions-primary" : "";
    const form = html`<form data-session-name-form="${member ? "member" : "name"}" class="app-sessions-fields" autocomplete="off" novalidate>
      <div class="app-sessions-field"><label for="session-name">${member ? "Your name on the list" : first ? "Your name" : "Name"}</label>
        <input id="session-name" name="name" type="text" maxlength="40" value="${known}"></div>
      ${lines.length || open.length
        // With teams to join or lines to wait in, the team is chosen as on a player's own line, and one button confirms it.
        ? html`${teamChoices(session, queues, "name", named ? "Choose an outside team" : "Choose a team", open, lines,
          (team) => `Confirm spot: ${team.name}`, (line) => `Confirm waitlist: ${line.label}`)}
          ${!member ? html`<p class="app-muted" data-session-names-note>Use this browser on this device to manage the name. Organisers can also remove it.</p>` : null}
          <button type="button" class="app-button${filled}" data-name-team="" data-session-confirm data-session-needs-choice>Choose a team first</button>`
        : full ? html`<button type="submit" class="app-button${filled}">Join the waitlist</button>`
        : html`<button type="submit" class="app-button${filled}">${member ? "Sign up" : first ? "Add my name" : "Add this name"}</button>`}
      <div class="app-sessions-ask" data-session-same-name role="group" aria-label="The same name" hidden></div>
      ${member
        ? html`<p class="app-muted" data-session-first-time>You are asked this once. The name is saved with your account, and from then on one tap signs you up. You can change it in <a href="#/identity">My identity</a>.</p>
          ${leagueOn ? html`<div data-session-league></div>` : null}`
        : lines.length || open.length ? null : named
          ? html`<p class="app-muted" data-session-names-note>No account needed for another club's team. This phone remembers the name, so only this phone and the organisers can take it off the list.</p>`
          : html`<p class="app-muted">No account needed. This phone remembers the name, so only this phone and the organisers can take it off the list.</p>`}
    </form>`;
    return own ? form
      : html`<details class="app-sessions-more" data-session-another><summary>Add another name</summary>${form}</details>`;
  }

  // Say who can join before the first action or form, including on a returning guest's phone.
  function whoFor(offer) {
    const { session, viewer } = data;
    if (viewer.signedIn) return null;
    // Both paths return to this session.
    const ways = html`<a href="${signInHref}">Sign in</a>${registerHref ? html` or <a href="${registerHref}" data-session-register>create an account</a>` : null}`;
    if (!offer) return html`<p data-session-sign-in>Have an account? <a href="${signInHref}">Sign in</a> to sign up with it.</p>`;
    if (!offer.allowed) {
      return html`<p class="app-sessions-eligibility" data-session-account-needed>This list is for registered players. ${ways} to sign up.</p>`;
    }
    const mixed = accountLists && teamsOf(session).some((team) => !team.outside);
    return html`<div class="app-sessions-eligibility" data-session-eligibility>
      <strong>${offer.label}</strong>${offer.places ? html` <span data-session-outside>${offer.places}</span>` : null}
      ${mixed ? html`<p data-session-sign-in>CalBlue's own teams are for registered players. ${ways} to join one.</p>`
        : html`<p data-session-sign-in>${ways}</p>`}
    </div>`;
  }

  // Where a full team has its own waitlist, the page says so once a team of another club is full:
  // with other teams still open, "waiting" would otherwise read as the session being full.
  function waitNote() {
    const { session } = data;
    const teams = teamsOf(session);
    if (!teamWaiting || !session.sign_up_open || session.waitlist_enabled !== true
        || !teams.some((team) => team.outside) || teams.every(roomIn)) return null;
    return html`<p class="app-muted" data-session-wait-note>${teams.filter((team) => !team.outside).length > 1
      ? "A team that is full has its own waitlist. CalBlue's own teams share one."
      : "A team that is full has its own waitlist."}</p>`;
  }

  // The question before a second entry of one name. It stands in the form, under its buttons.
  function askSame(listed, name, team) {
    const slot = body.querySelector("[data-session-same-name]");
    if (!slot) return false;
    sameName = { name, team };
    mount(slot, html`<p data-session-same-question tabindex="-1">${`${listed} is already on this list. Add another person with the same name?`}</p>
      <div class="app-sessions-ask-buttons">
        <button type="button" class="app-button" data-session-same="add">Add anyway</button>
        <button type="button" class="app-button" data-session-same="back">Go back</button>
      </div>`);
    slot.hidden = false;
    view.say("");
    slot.querySelector("[data-session-same-question]").focus();
    return true;
  }

  function closeSame() {
    sameName = null;
    const slot = body.querySelector("[data-session-same-name]");
    if (slot) { mount(slot, html``); slot.hidden = true; }
  }

  async function addName(name, team, sure = false) {
    if (busy || controllers.leave || !data) return;
    const shown = sessionListName(name);
    if (!shown) { closeSame(); view.say(sessionProblemText("invalid_name"), true, true); return; }
    const member = firstTime();
    // Two entries of one name are told apart by nobody, and at the end of the season their
    // attendance is counted as two people's. So a typed name that is on the list already is asked
    // about once. (The admins' feedback of 2026-12-08: "why are there two of him on the list?")
    const listed = member || sure ? null : sessionNameOnList(shown, [...data.attendees, ...data.waitlist]);
    if (listed && askSame(listed, name, team)) return;
    closeSame();
    busy = true; controls();
    const controller = new AbortController();
    controllers.write = controller;
    view.say(member ? "Signing up…" : "Adding the name…");
    let message = "";
    let failed = false;
    try {
      if (member) {
        // Two steps. If the second fails the profile stays, and the page then offers the one-tap button.
        const player = await createProfile(shown, { signal: controller.signal });
        // In between: the league player they picked. A link that fails never stops the sign-up.
        const wanted = leagueOn ? leaguePick : null;
        leagueNote = "";
        if (wanted) {
          try { await league.link(wanted.ref, wanted.extension, { signal: controller.signal }); }
          catch { leagueNote = LEAGUE_PROBLEM; }
          leaguePick = null;
          picker?.reset();
        }
        const result = await service.signUp(key, player, { team, signal: controller.signal });
        message = sessionResultText(result, { display_name: shown, is_self: true }, data.session);
      } else {
        const result = await service.signUpByName(key, { name, team, signal: controller.signal });
        message = sessionResultText(result, { display_name: shown, is_self: false }, data.session);
      }
    } catch (error) {
      message = (member && PROFILE_PROBLEMS[error?.code]) || sessionProblemText(error?.code);
      failed = true;
    }
    if (controllers.write === controller) controllers.write = null;
    if (!view.current()) return;
    busy = false;
    await load();
    if (view.current() && message) view.say(message, failed, true);
  }

  function render() {
    section.querySelector("[data-session-identity]").hidden = !data?.viewer.signedIn;
    sameName = null;   // the page is drawn again: a question that was open is gone with its form
    if (!data) { mount(body, html`<h1 id="session-title">Session</h1>`); placeSheet(); return; }
    const { session, players, signUps, viewer } = data;
    const queues = waiting(session, data.waitlist);
    const offer = !viewer.signedIn && session.sign_up_open ? guestOffer(session, accountLists, teamWaiting) : null;
    // The page in the order people read it: what, then when and where in a few rows, then how many
    // have signed up, then who is coming. The one button is in a bar at the bottom of the screen,
    // beside Share, wherever the page is scrolled to; it opens the sign-up as a sheet. (The owner's
    // requests of 2026-12-08, when the button and the list were a screen down, and of 2026-12-15:
    // the names were still far down, under a button for each team.)
    mount(body, html`
      <header class="app-sessions-head" data-session-head>
        <p class="app-sessions-type">${sessionTypeLabel(session.game_type)}</p>
        <h1 id="session-title">${sessionTitle(session)}</h1>
        ${session.status === "cancelled" ? html`<p class="app-error" data-session-cancelled>This session is cancelled.${
          session.cancellation_reason ? ` Reason: ${session.cancellation_reason}` : ""}</p>` : null}
        ${facts(session)}
        ${session.notes ? html`<p class="app-sessions-notes" translate="no">${mark("notes")}${typed(session.notes)}</p>` : null}
        ${viewer.canCheckIn ? html`<p><a href="#/sessions/${session.id}/check-in" data-session-check-in>Run this session: the roster and teams</a></p>` : null}
      </header>
      ${count(session, offer)}
      <section class="app-sessions-roster" aria-labelledby="session-people-title">
        <h2 class="app-visually-hidden" id="session-people-title">Player lists</h2>
        ${people(queues)}
        ${["published", "reg_closed"].includes(session.status) && !session.started
          ? html`<p class="app-muted" data-session-rule>The list is locked at kick-off: after that nobody can be taken off, and everyone on it counts as having played.</p>` : null}
      </section>
      ${bar(offer)}
      <div class="app-sessions-sheet-backdrop" data-session-sheet-backdrop hidden></div>
      <section class="app-sessions-sheet app-sessions-act" data-session-sheet role="dialog" aria-modal="true" aria-labelledby="session-sign-up-title" hidden>
        ${summary(session)}
        ${whoFor(offer)}
        ${playerLines(session, players, signUps, { buttons: true, teams: true, blocked: Boolean(needs), accountLists, teamWaiting, queues })}
        ${needs ? (session.sign_up_open && !signUps.some((signUp) => players.some((player) => player.is_self && player.id === signUp.player_id))
            ? profileNotice(needs, profile.href) : null)
          : viewer.signedIn && !firstTime() && !players.some((player) => !player.by_name)
            ? html`<p>To sign up with your account, first add your player profile in <a href="#/identity">My identity</a>.</p>` : null}
        ${nameForm(queues)}
        ${leagueNote ? html`<p class="app-muted" data-session-league-note>${leagueNote}</p>` : null}
        ${waitNote()}
      </section>`);
    selectRoster(selected);
    placePicker();
    placeShare();
    placeChoices();
    placeBar();
    placeSheet();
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
      // Read before the page is drawn, so that a button that would be refused is never shown.
      const lacking = loaded.viewer?.signedIn ? await profileNeeds(profile, controller.signal) : null;
      if (ticket !== generation || !view.current()) return;
      data = loaded; needs = lacking;
      render();
      // The page's title and its card say which session this is: a phone's share menu reads them
      // from the open page. The card is not page text, so its wording is put into the page's language here.
      if (typeof share?.setTitle === "function") {
        share.setTitle(shareTitle({ title: sessionTitle(loaded.session), when: whenText(loaded.session) }));
      }
      if (typeof share?.setCard === "function") {
        const say = typeof share.translate === "function" ? share.translate : (words) => words;
        share.setCard({ title: sessionTitle(loaded.session),
          description: [say(whenText(loaded.session)), say(sessionPlace(loaded.session))].join(" · ") });
      }
      view.say("");
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      data = null; render();
      if (typeof share?.setCard === "function") share.setCard(null);
      view.say(sessionProblemText(error?.code, true), true);
    } finally {
      if (ticket === generation) { busy = false; if (view.current()) controls(); }
    }
  }

  section.addEventListener("click", (event) => {
    if (controllers.leave || busy) return;
    // A tap beside the sheet, on the dimmed page, puts it away.
    if (event.target.closest?.("[data-session-sheet-backdrop]") && view.current()) { closeSheet(); return; }
    const button = event.target.closest("button");
    if (!button || button.disabled || !section.contains(button) || !view.current()) return;
    if (button.hasAttribute("data-session-tab")) {
      selectRoster(button.dataset.sessionTab, true);
    } else if (button.hasAttribute("data-session-jump")) {
      selectRoster("registered");
      const target = mainEl.ownerDocument.getElementById(button.getAttribute("aria-controls"));
      if (target && body.contains(target)) {
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "start", behavior: "instant" });
      }
    } else if (button.hasAttribute("data-session-face")) {
      button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true"));
    } else if (button.dataset.sessionsAction === "reload") void load();
    else if (button.hasAttribute("data-session-sheet-open")) openSheet();
    else if (button.hasAttribute("data-session-sheet-close")) closeSheet();
    else if (button.dataset.sessionSame === "add" && sameName && data) {
      void addName(sameName.name, sameName.team, true);
    } else if (button.dataset.sessionSame === "back") {
      closeSame();
      section.querySelector("#session-name")?.focus();
    } else if (button.dataset.nameTeam && data) {
      void addName(section.querySelector("#session-name")?.value || "", sessionId(button.dataset.nameTeam));
    } else if (withdrawal(button.dataset.sessionAction) && data) {
      openLeave(section, button, data.session, data.players, data.signUps, service, view, controllers, async () => {
        closeSheet(false);
        selected = "leave";
        await load();
        if (view.current()) body.querySelector('[data-session-tab="leave"]')?.scrollIntoView({ block: "nearest" });
      });
    } else if (button.dataset.sessionAction && data) {
      busy = true; controls();
      const refresh = (status) => {
        if (status && selected === "leave") selected = status === "waitlisted" ? "waiting" : "registered";
        return load();
      };
      void change(service, button, data.players, refresh, view, controllers, () => data.session).then((started) => {
        if (!started && view.current()) { busy = false; controls(); }
      });
    }
  });
  section.addEventListener("input", (event) => {
    if (sameName && event.target.id === "session-name") closeSame();
  });
  section.addEventListener("change", (event) => {
    const input = event.target.closest?.("input[data-session-choice]");
    if (input && input.checked && section.contains(input) && view.current()) {
      closeSame();
      choose(input);
    }
  });
  section.addEventListener("keydown", (event) => {
    if (!view.current() || controllers.leave) return;
    if (event.target.matches("[data-session-tab]") && !busy) {
      const tabs = [...body.querySelectorAll("[data-session-tab]")];
      const index = tabs.indexOf(event.target);
      const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
        Home: 0, End: tabs.length - 1 }[event.key];
      if (tabs[next]) { event.preventDefault(); selectRoster(tabs[next].dataset.sessionTab, true); }
      return;
    }
    if (!sheetOpen) return;
    if (event.key === "Escape") { event.preventDefault(); closeSheet(); return; }
    if (event.key !== "Tab") return;
    const sheet = body.querySelector("[data-session-sheet]");
    const targets = [...sheet.querySelectorAll("button:enabled, a[href], input:enabled, select:enabled, summary")]
      .filter((el) => !el.closest("[inert], [hidden], details:not([open]) > :not(summary)") && el.getClientRects().length);
    const first = targets[0];
    const last = targets[targets.length - 1];
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && (event.target === first || event.target.id === "session-sign-up-title")) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
  });
  section.addEventListener("submit", (event) => {
    if (!event.target.matches("[data-session-name-form]")) return;
    event.preventDefault();
    // Enter in the field. Where a team is to be chosen and none is yet, the choice is what is missing:
    // the keyboard goes to its first row. Else the name is added, to the team that is chosen.
    const confirm = event.target.querySelector("[data-session-confirm]");
    if (confirm?.hasAttribute("data-session-needs-choice")) {
      event.target.querySelector("input[data-session-choice]")?.focus();
      return;
    }
    if (view.current() && data) {
      void addName(event.target.elements.namedItem("name").value, confirm ? sessionId(confirm.dataset.nameTeam) : null);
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
    controllers.leave?.(false);
    viewport?.removeEventListener("resize", fitSheet);
    viewport?.removeEventListener("scroll", fitSheet);
    stopPhotos();
    picker?.dispose();
    sharePart?.dispose();
    // The page that follows is not this session: the card says again what the app says about itself.
    if (typeof share?.setCard === "function") share.setCard(null);
  };
}
