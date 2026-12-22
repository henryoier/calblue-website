import { sessionsView, sessionDetailView } from "../views/sessions.js";
import { testAsync } from "./runner.js";
import { TEST_PICTURES } from "./pictures.js";

// Native DOM tests with an invented in-memory service. No Auth, RPC, database or network call.
const sessionTestTick = () => new Promise((resolve) => setTimeout(resolve, 0));
export async function sessionTestSettle() { for (let turn = 0; turn < 4; turn += 1) await sessionTestTick(); }
export function sessionTestGate() {
  let resolve; let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export const sessionTestId = (index) => `c0340000-0000-4000-8000-${String(index).padStart(12, "0")}`;
export const SESSION_TEST_ME = { id: sessionTestId(901), display_name: "Sam Example", is_self: true, can_sign_up: true };
export const SESSION_TEST_CHILD = { id: sessionTestId(902), display_name: "Lee Example", is_self: false, can_sign_up: true, by_name: false };
// Session 1: 7:00 PM on Saturday 15 June 2030 in Los Angeles. Session 2: the next morning.
export function sessionTestSummary(index = 1, overrides = {}) {
  return { id: sessionTestId(index), game_type: "pickup", title: `Invented pickup ${index}`,
    venue: { name: "Invented Park", address: "1 Invented Road", map_url: "https://maps.example.invalid/park" },
    field_label: "Field 2", timezone: "America/Los_Angeles", gather_time: "2030-06-16T01:45:00+00:00",
    start_time: "2030-06-16T02:00:00+00:00", end_time: "2030-06-16T04:00:00+00:00", game_date: "2030-06-15",
    capacity: 16, waitlist_enabled: true, registration_opens_at: null, registration_closes_at: null,
    kit_color: "White and dark", notes: "Bring both shirts", status: "published", cancellation_reason: null,
    fee: 5, places_taken: 12, waiting: 0, sign_up_open: true, started: false, teams: [], ...overrides };
}
export function sessionTestError(code) { const error = new Error(code); error.code = code; return error; }

// Behaves like the real service for one viewer: places fill up, then the waitlist, a cancellation
// gives the place back, a team is joined or changed, and a name is added without an account.
export function sessionTestService({ sessions = [sessionTestSummary()], players = [SESSION_TEST_ME], signedIn = true,
  viewer = {}, attendees = [], waitlist = [] } = {}, overrides = {}) {
  const records = sessions.map((session) => ({ ...session, teams: (session.teams || []).map((team) => ({ ...team })) }));
  const known = players.map((player) => ({ by_name: false, ...player }));
  const signUps = new Map(records.map((session) => [session.id, []]));
  const calls = { list: [], detail: [], signUp: [], cancel: [], signUpByName: [], cancelByName: [] };
  const copy = (session) => ({ ...session, teams: session.teams.map((team) => ({ ...team })) });
  const withMine = (session) => ({ ...copy(session), my_sign_ups: signUps.get(session.id).map((entry) => ({ ...entry })) });
  const find = (id) => {
    const session = records.find((candidate) => candidate.id === id);
    if (!session) throw sessionTestError("not_found");
    return session;
  };
  const answer = (entry) => ({ playerId: entry.player_id, status: entry.status, waitlistPosition: entry.waitlist_position,
    teamId: entry.team_id, lateCancel: false });
  function seat(id, playerId, team) {
    const session = find(id);
    const player = known.find((candidate) => candidate.id === playerId);
    const mine = signUps.get(id);
    const existing = mine.find((candidate) => candidate.player_id === playerId);
    if (existing) {
      if (existing.status === "registered" && team && existing.team_id !== team) {
        const next = session.teams.find((candidate) => candidate.id === team);
        if (next.taken >= next.capacity) throw sessionTestError("team_full");
        const previous = session.teams.find((candidate) => candidate.id === existing.team_id);
        if (previous) previous.taken -= 1;
        next.taken += 1; existing.team_id = team;
      }
      return answer(existing);
    }
    const full = session.capacity !== null && session.places_taken >= session.capacity;
    let placed = null;
    if (!full && session.teams.length) {
      const wanted = team ? session.teams.find((candidate) => candidate.id === team)
        : [...session.teams].sort((left, right) => (right.capacity - right.taken) - (left.capacity - left.taken))[0];
      if (wanted.taken >= wanted.capacity) throw sessionTestError("team_full");
      wanted.taken += 1; placed = wanted.id;
    }
    const entry = { player_id: playerId, display_name: player.display_name, attendance: "unknown", team_id: placed,
      status: full ? "waitlisted" : "registered", waitlist_position: full ? session.waiting + 1 : null };
    if (full) session.waiting += 1; else session.places_taken += 1;
    mine.push(entry);
    return answer(entry);
  }
  function unseat(id, playerId) {
    const session = find(id);
    const mine = signUps.get(id);
    const entry = mine.find((candidate) => candidate.player_id === playerId);
    if (entry.status === "registered") session.places_taken -= 1; else session.waiting -= 1;
    const team = session.teams.find((candidate) => candidate.id === entry.team_id);
    if (team) team.taken -= 1;
    mine.splice(mine.indexOf(entry), 1);
    return { playerId, status: "cancelled", waitlistPosition: null, teamId: null, lateCancel: false };
  }
  const implementations = {
    list: async ({ offset = 0 } = {}) => ({ sessions: records.slice(offset, offset + 20).map(withMine),
      hasMore: records.length > offset + 20, players: known.map((player) => ({ ...player })), signedIn }),
    detail: async (id) => {
      const session = find(id);
      return { session: copy(session), signUps: signUps.get(id).map((entry) => ({ ...entry })),
        players: known.map((player) => ({ ...player })), attendees, waitlist,
        viewer: { signedIn, canCheckIn: false, isAdmin: false, ...viewer } };
    },
    signUp: async (id, playerId, { team = null } = {}) => seat(id, playerId, team),
    cancel: async (id, playerId) => unseat(id, playerId),
    signUpByName: async (id, { player = null, name = "", team = null } = {}) => {
      let playerId = player;
      if (!playerId) {
        playerId = sessionTestId(950 + known.length);
        known.push({ id: playerId, display_name: name.replace(/\s+/g, " ").trim(), is_self: false, can_sign_up: true, by_name: true });
      }
      return seat(id, playerId, team);
    },
    cancelByName: async (id, playerId) => unseat(id, playerId),
    ...overrides,
  };
  const service = { calls, records, signUps, players: known };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}

async function withView(render, setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const service = setup.service === undefined ? sessionTestService() : setup.service;
  const cleanup = render(main, { ...setup, service });
  const view = { main, service, cleanup,
    rows: () => [...main.querySelectorAll("[data-session-row]")],
    action: (action, playerId) => main.querySelector(
      `[data-session-action="${action}"]${playerId ? `[data-player-id="${playerId}"]` : ""}`),
    page: (action) => main.querySelector(`[data-sessions-action="${action}"]`),
    status: () => main.querySelector("[data-sessions-status]"),
    error: () => main.querySelector("[data-sessions-error]"),
    text: () => main.textContent.replace(/\s+/g, " ").trim() };
  try { await sessionTestSettle(); await run(view); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}
const withList = (setup, run) => withView(sessionsView, setup, run);
const withDetail = (setup, run) => withView(sessionDetailView, { session: sessionTestId(1), ...setup }, run);
const rosterTab = (view, name) => view.main.querySelector(`[data-session-tab="${name}"]`);
function typeReason(view, reason = "Personal reasons") {
  const field = view.main.querySelector("[data-session-reason]");
  field.value = reason;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return view.main.querySelector("[data-session-leave]");
}

testAsync("[sessions list] sessions are grouped by month with time, place, places and fee", async (t) => {
  const service = sessionTestService({ sessions: [sessionTestSummary(1),
    sessionTestSummary(2, { game_type: "training", title: "Invented training", fee: 0, capacity: null, places_taken: 3,
      venue: null, field_label: null, start_time: "2030-06-16T16:00:00+00:00", game_date: "2030-06-16" })] });
  await withList({ service }, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Sessions");
    t.equal([...view.main.querySelectorAll(".app-sessions-day")].map((day) => day.textContent).join("|"),
      "Sat, Jun 15, 2030|Sun, Jun 16, 2030");
    t.equal(view.rows().length, 2);
    const first = view.rows()[0].textContent.replace(/\s+/g, " ");
    t.assert(first.includes("Pickup") && first.includes("Invented pickup 1"), first);
    t.equal(view.main.querySelector(".app-sessions-month").textContent, "Jun 2030");
    t.equal(view.rows()[0].querySelector(".app-sessions-tile b").textContent, "15");
    t.assert(/19:00 (PDT|GMT-7)/.test(first), first);
    t.assert(first.includes("Invented Park, Field 2 · $5.00") && first.includes("12 of 16 places taken"), first);
    const second = view.rows()[1].textContent.replace(/\s+/g, " ");
    t.assert(second.includes("Training") && second.includes("Place to be confirmed"), second);
    t.assert(second.includes("3 signed up") && !second.includes("No fee"), second);
    t.assert(!/3 signed up ·/.test(second), "with no fee set the row names no fee");
    t.equal(view.rows()[0].querySelector("h3 a").getAttribute("href"), `#/sessions/${sessionTestId(1)}`);
    t.equal(service.calls.list.length, 1);
    t.equal(service.calls.list[0][0].offset, 0);
    t.equal(view.error().hidden, true);
    t.equal(view.main.querySelector("[data-sessions-list]").getAttribute("aria-busy"), "false");
  });
});

testAsync("[sessions list] the page is its heading and the list: a visitor's row has a Sign up button that opens the session", async (t) => {
  const service = sessionTestService({ players: [], signedIn: false });
  await withList({ service, signInHref: "#/sign-in?returnTo=%23%2Fsessions" }, async (view) => {
    t.equal(view.rows().length, 1);
    // No card of introduction above the list, and no hint: each row says what can be done.
    t.equal(view.main.querySelector(".app-eyebrow"), null);
    t.equal(view.main.querySelector("header.app-state"), null);
    t.equal(view.main.querySelector("header").textContent.replace(/\s+/g, " ").trim(), "Sessions Refresh");
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
    const go = view.rows()[0].querySelector("[data-session-go]");
    t.equal(go.textContent, "Sign up");
    t.equal(go.getAttribute("href"), `#/sessions/${sessionTestId(1)}`);
    t.assert(go.classList.contains("app-button") && go.classList.contains("app-sessions-primary"), "the way to sign up is the filled button");
    t.equal(view.main.querySelector("header [data-sessions-action=reload]"), view.page("reload"));
    const pages = view.main.querySelector('nav[aria-label="Session pages"]');
    t.assert(pages.hidden && view.page("previous").hidden && view.page("next").hidden, "no dead navigation");
    t.assert(view.main.querySelector("[data-sessions-filter]").hidden, "no filtering one type");
  });
});

testAsync("[sessions list] a member's one-tap button is the filled one, and leaving is a quiet one", async (t) => {
  await withList({}, async (view) => {
    const join = view.rows()[0].querySelector('[data-session-action="sign_up"]');
    t.equal(join.textContent, "Sign up");
    t.assert(join.classList.contains("app-sessions-primary"));
    join.click(); await sessionTestSettle();
    const leave = view.rows()[0].querySelector('[data-session-action="cancel"]');
    t.equal(leave.textContent, "Cancel my place");
    t.assert(!leave.classList.contains("app-sessions-primary"));
  });
});

testAsync("[sessions list] an account with no player profile is pointed to My identity", async (t) => {
  await withList({ service: sessionTestService({ players: [] }) }, async (view) => {
    t.assert(view.text().includes("To sign up with your account, first add your player profile in My identity. Or open a session and add your name."), view.text());
    t.equal(view.main.querySelector("[data-sessions-hint] a").getAttribute("href"), "#/identity");
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
  });
});

testAsync("[sessions list] one tap signs the member up and the row then asks before cancelling", async (t) => {
  await withList({}, async (view) => {
    const button = view.action("sign_up");
    t.equal(button.textContent, "Sign up");
    button.click();
    t.assert(view.page("reload").disabled, "controls are disabled while the change is sent");
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.signUp[0].slice(0, 2)), JSON.stringify([sessionTestId(1), SESSION_TEST_ME.id]));
    t.equal(view.service.calls.list.length, 2);
    t.equal(view.status().textContent, "You're in.");
    t.equal(document.activeElement, view.status());
    t.assert(view.rows()[0].textContent.includes("13 of 16 places taken"), view.rows()[0].textContent);
    t.assert(view.rows()[0].textContent.includes("You're in."));
    t.equal(view.action("sign_up"), null);
    t.equal(view.action("cancel").textContent, "Cancel my place");
    view.action("cancel").click();
    t.equal(view.service.calls.cancel.length, 0, "a tap after signing up cannot cancel");
    const keep = view.main.querySelector("[data-session-keep]");
    t.equal(document.activeElement, view.main.querySelector("#session-leave-title"), "the heading has focus before any input");
    t.assert(view.main.querySelector("[data-session-leave]").disabled);
    keep.click();
    t.equal(view.service.calls.cancel.length, 0);
    t.equal(document.activeElement, view.action("cancel"));
    view.action("cancel").click();
    typeReason(view).click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.cancel[0].slice(0, 2)), JSON.stringify([sessionTestId(1), SESSION_TEST_ME.id]));
    t.equal(view.status().textContent, "Your sign-up is cancelled.");
    t.assert(view.rows()[0].textContent.includes("12 of 16 places taken"));
    t.equal(view.action("sign_up").textContent, "Sign up");
  });
});

testAsync("[sessions list] a full session offers the waitlist and reports the position", async (t) => {
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { places_taken: 16, waiting: 1 })] });
  await withList({ service }, async (view) => {
    t.assert(view.rows()[0].textContent.includes("Full, 1 waiting"));
    t.equal(view.action("join_waitlist").textContent, "Join the waitlist");
    view.action("join_waitlist").click();
    await sessionTestSettle();
    t.equal(view.status().textContent,
      "The session is full. You're number 2 on the waitlist, and you move in automatically if a place opens.");
    t.assert(view.rows()[0].textContent.includes("You're number 2 on the waitlist. If a place opens you move in automatically."));
    t.equal(view.action("leave_waitlist").textContent, "Leave the waitlist");
    view.action("leave_waitlist").click();
    t.equal(service.calls.cancel.length, 0);
    t.assert(view.main.querySelector("[data-session-leave]").disabled);
    typeReason(view).click();
    await sessionTestSettle();
    t.equal(service.calls.cancel[0][2].reason, "Personal reasons");
    t.equal(view.status().textContent, "Your sign-up is cancelled.");
    t.assert(view.rows()[0].textContent.includes("Full, 1 waiting"));
  });
});

testAsync("[sessions list] the place the database gives is what the member is told", async (t) => {
  // The list said there was room; by the time of the tap the last place had gone.
  const service = sessionTestService({}, { signUp: async (_id, playerId) => (
    { playerId, status: "waitlisted", waitlistPosition: 1, lateCancel: false }) });
  await withList({ service }, async (view) => {
    view.action("sign_up").click();
    await sessionTestSettle();
    t.assert(view.status().textContent.startsWith("The session is full. You're number 1 on the waitlist"), view.status().textContent);
  });
});

testAsync("[sessions list] a parent chooses who to sign up on the session's page", async (t) => {
  const service = sessionTestService({ players: [SESSION_TEST_ME, SESSION_TEST_CHILD] });
  service.signUps.get(sessionTestId(1)).push({ player_id: SESSION_TEST_CHILD.id, display_name: "Lee Example",
    status: "registered", waitlist_position: null, attendance: "unknown" });
  await withList({ service }, async (view) => {
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
    t.assert(view.rows()[0].textContent.includes("Lee Example is in."), view.rows()[0].textContent);
    t.assert(!view.rows()[0].textContent.includes("You're in."));
    const link = [...view.rows()[0].querySelectorAll("a")].find((anchor) => anchor.textContent === "Choose who to sign up");
    t.equal(link.getAttribute("href"), `#/sessions/${sessionTestId(1)}`);
  });
});

testAsync("[sessions list] reasons replace the button when sign-up is not possible", async (t) => {
  const service = sessionTestService({ sessions: [
    sessionTestSummary(1, { status: "reg_closed", sign_up_open: false }),
    sessionTestSummary(2, { places_taken: 16, waitlist_enabled: false }),
    sessionTestSummary(3, { sign_up_open: false, registration_opens_at: "2030-06-10T16:00:00+00:00" })] });
  await withList({ service }, async (view) => {
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
    t.assert(view.rows()[0].textContent.includes("Sign-up is closed."));
    t.assert(view.rows()[1].textContent.includes("This session is full."));
    t.assert(view.rows()[2].textContent.includes("Sign-up opens Mon, Jun 10, 2030 at 9:00 AM."), view.rows()[2].textContent);
  });
});

testAsync("[sessions list] a refused sign-up is explained and the list is read again", async (t) => {
  const service = sessionTestService({}, { signUp: async () => { throw sessionTestError("closed"); } });
  await withList({ service }, async (view) => {
    view.action("sign_up").click();
    await sessionTestSettle();
    t.equal(view.error().hidden, false);
    t.equal(view.error().textContent, "Sign-up for this session is closed.");
    t.equal(view.status().textContent, "");
    t.equal(document.activeElement, view.error());
    t.equal(service.calls.list.length, 2);
    t.assert(!view.action("sign_up").disabled, "the member can try again");
  });
});

testAsync("[sessions list] an unconfirmed change says that trying again is safe", async (t) => {
  const service = sessionTestService({}, { cancel: async () => { throw sessionTestError("unconfirmed"); } });
  await withList({ service }, async (view) => {
    view.action("sign_up").click();
    await sessionTestSettle();
    view.action("cancel").click();
    typeReason(view).click();
    await sessionTestSettle();
    const problem = view.main.querySelector("#session-leave-error");
    t.assert(problem.textContent.includes("We could not confirm that change.")
      && problem.textContent.includes("Trying again is safe."), problem.textContent);
    t.equal(view.main.querySelector("[data-session-reason]").value, "Personal reasons");
    t.equal(document.activeElement, problem);
    view.main.querySelector("[data-session-keep]").click();
    t.equal(view.action("cancel").textContent, "Cancel my place");
  });
});

testAsync("[sessions list] a list that cannot load says so, and Reload reads it again", async (t) => {
  let fail = true;
  const service = sessionTestService({}, { list: async () => {
    if (fail) throw sessionTestError("load_failed");
    return { sessions: [], hasMore: false, players: [SESSION_TEST_ME], signedIn: true };
  } });
  await withList({ service }, async (view) => {
    t.equal(view.error().textContent, "Sessions could not be loaded. Check your connection and reload.");
    t.equal(view.rows().length, 0);
    t.assert(!view.page("reload").disabled);
    fail = false;
    view.page("reload").click();
    await sessionTestSettle();
    t.equal(view.error().hidden, true);
    t.assert(view.text().includes("No sessions are open for sign-up right now."), view.text());
  });
});

testAsync("[sessions list] pages move twenty sessions at a time", async (t) => {
  const service = sessionTestService({ sessions: Array.from({ length: 23 }, (_, index) => sessionTestSummary(index + 1)) });
  await withList({ service }, async (view) => {
    t.equal(view.rows().length, 20);
    t.assert(view.page("previous").disabled && view.page("previous").hidden);
    t.assert(!view.page("next").disabled && !view.page("next").hidden);
    view.page("next").click();
    await sessionTestSettle();
    t.equal(service.calls.list[1][0].offset, 20);
    t.equal(view.rows().length, 3);
    t.assert(view.page("next").disabled && view.page("next").hidden);
    t.assert(!view.page("previous").disabled && !view.page("previous").hidden);
    view.page("previous").click();
    await sessionTestSettle();
    t.equal(service.calls.list[2][0].offset, 0);
    t.equal(view.rows().length, 20);
  });
});

testAsync("[sessions list] text from the database is shown as text", async (t) => {
  const hostile = '<img src=x onerror="window.__sessionsEscaped = true">';
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { title: hostile,
    venue: { name: hostile, address: null, map_url: null }, field_label: hostile })] });
  await withList({ service }, async (view) => {
    t.equal(view.main.querySelectorAll("img").length, 0);
    t.equal(view.rows()[0].querySelector("h3 a").textContent, hostile);
    t.equal(window.__sessionsEscaped, undefined);
  });
});

testAsync("[sessions list] an answer that arrives after the screen is left changes nothing", async (t) => {
  const pending = sessionTestGate();
  const service = sessionTestService({}, { list: () => pending.promise });
  await withList({ service }, async (view) => {
    view.cleanup();
    pending.resolve({ sessions: [sessionTestSummary(1)], hasMore: false, players: [SESSION_TEST_ME], signedIn: true });
    await sessionTestSettle();
    t.equal(view.rows().length, 0);
    const signal = service.calls.list[0][0].signal;
    t.assert(signal.aborted, "the read is aborted when the screen is left");
  });
});

testAsync("[sessions list] a missing service is reported instead of a blank screen", async (t) => {
  await withList({ service: null }, async (view) => {
    t.equal(view.error().textContent, "Sessions could not be loaded. Check your connection and reload.");
    t.equal(view.error().hidden, false);
    t.equal(view.rows().length, 0);
  });
});

testAsync("[session page] what there is to know stands in a few rows, each piece with its name: when, be there, ends, where, address, kit, fee", async (t) => {
  await withDetail({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Invented pickup 1");
    t.equal(view.service.calls.detail[0][0], sessionTestId(1));
    const text = view.text();
    const facts = view.main.querySelector("[data-session-facts]");
    // Three rows: when, with when to be there and when it ends; where, with the address; the kit, with the fee.
    t.equal([...facts.children].map((row) => `${row.tagName} ${row.dataset.sessionFactRow}: `
      + [...row.querySelectorAll("dt")].map((name) => name.textContent).join(", ")).join(" | "),
    "DL when: When, Be there, Kick-off, Ends | DL where: Where, Address | DL kit: Kit, Fee");
    // Each piece is a name, then its value: eight of them.
    const pieces = [...facts.querySelectorAll(".app-sessions-fact")];
    t.equal(pieces.map((piece) => [...piece.children].map((part) => part.tagName).join("")).join(" "), Array(8).fill("DTDD").join(" "));
    t.equal(pieces.map((piece) => piece.dataset.sessionFact).join(" "), "when gather start end where address kit fee");
    // A row's mark says what its first piece is (a clock, a pin, a shirt), and the address stands under its place:
    // those names are not drawn. The others are.
    const drawn = (name) => getComputedStyle(name).position !== "absolute";
    t.equal([...facts.querySelectorAll("dt")].filter(drawn).map((name) => name.textContent).join(" | "), "Be there | Kick-off | Ends | Fee");
    for (const row of [...facts.children, view.main.querySelector(".app-sessions-notes")]) {
      const icon = row.querySelector("svg");
      t.equal(icon.getAttribute("aria-hidden"), "true");
      t.equal(icon.getBoundingClientRect().width, 18);
    }
    t.equal([...facts.querySelectorAll("dt")].map((name) => name.textContent).join(" | "), "When | Be there | Kick-off | Ends | Where | Address | Kit | Fee");
    const values = [...facts.querySelectorAll("dd")].map((value) => value.textContent.replace(/\s+/g, " ").trim());
    t.equal(values[0], "Sat, Jun 15, 2030");
    t.equal(values[1], "18:45");
    t.assert(/^19:00 (PDT|GMT-7)$/.test(values[2]), values[2]);
    t.equal(values.slice(3).join(" | "), "21:00 | Invented Park, Field 2 Map | 1 Invented Road | White and dark | $5.00");
    t.equal(view.main.querySelector("[data-session-when]").textContent, values[0]);
    // What an organiser typed is never translated: the place, the address and the kit.
    t.equal(facts.querySelector('[data-session-place] [translate="no"]').textContent, "Invented Park, Field 2");
    t.equal(facts.querySelector("[data-session-address]").getAttribute("translate"), "no");
    t.equal(facts.querySelector("[data-session-kit]").getAttribute("translate"), "no");
    t.equal(view.main.querySelector("[data-session-more]"), null, "the pieces no longer run together in one line");
    t.assert(text.includes("Bring both shirts"), text);
    // Then how many have signed up, then who is coming, with the rule. The sign-up is not in the page's flow: it is
    // a sheet, put away until the one button in the bar at the bottom of the screen is pressed.
    const head = view.main.querySelector("[data-session-head]");
    const count = view.main.querySelector("[data-session-count]");
    const act = view.main.querySelector('[aria-labelledby="session-sign-up-title"]');
    const people = view.main.querySelector('[aria-labelledby="session-people-title"]');
    const before = (first, second) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    t.assert(before(head, count) && before(count, people), "what and when, how many, who is coming");
    t.equal(`${act.hidden}|${act.getAttribute("role")}`, "true|dialog", "the sign-up is a sheet, put away");
    t.assert(before(people, view.main.querySelector("[data-session-bar]")) && before(view.main.querySelector("[data-session-bar]"), act));
    t.equal(head.classList.contains("app-state"), false, "the heading is not a card");
    t.assert(people.contains(view.main.querySelector("[data-session-rule]")) && count.contains(view.main.querySelector("[data-session-places]")));
    t.equal(act.querySelector('[data-session-action="sign_up"]').classList.contains("app-sessions-primary"), true, "Sign up is the filled button");
    t.equal(view.main.querySelector("[data-session-rule]").textContent,
      "The list is locked at kick-off: after that nobody can be taken off, and everyone on it counts as having played.");
    t.equal(view.main.querySelector("[data-session-places]").textContent, "12 of 16 places taken");
    const map = view.main.querySelector("[data-session-map]");
    t.equal(map.textContent, "Map");
    t.assert(map.getBoundingClientRect().height >= 44);
    t.equal(map.getAttribute("href"), "https://maps.example.invalid/park");
    t.equal(map.getAttribute("rel"), "noopener noreferrer");
    t.equal(view.main.querySelector('a[href="#/sessions"]').textContent, "All sessions");
  });
});

testAsync("[session page] a free session with no venue says so plainly", async (t) => {
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { fee: 0, venue: null, field_label: null,
    gather_time: null, end_time: null, kit_color: null, notes: null, capacity: null })] });
  await withDetail({ service }, async (view) => {
    const text = view.text();
    // The list has a line only for what the session has: here, when and where.
    const facts = view.main.querySelector("[data-session-facts]");
    t.equal([...facts.querySelectorAll("dt")].map((name) => name.textContent).join(" | "), "When | Kick-off | Where");
    t.equal(facts.querySelector("[data-session-when]").textContent, "Sat, Jun 15, 2030");
    t.assert(/^19:00 (PDT|GMT-7)$/.test(facts.querySelector("[data-session-start]").textContent), text);
    t.equal(view.main.querySelector("[data-session-map]"), null);
    // "Place to be confirmed" is the app's own sentence: it is translated, unlike a place that was typed.
    t.equal(facts.querySelector("[data-session-place]").textContent, "Place to be confirmed");
    t.equal(facts.querySelector('[data-session-place] [translate="no"]'), null);
    t.assert(!text.includes("No fee") && !text.includes("Fee") && !text.includes("Kit") && !text.includes("(map)"), text);
    t.equal(view.main.querySelector("[data-session-address]"), null);
    t.equal(view.main.querySelector("[data-session-places]").textContent, "12 signed up");
    // Two rows, with a date, a kick-off and a place.
    t.equal([...facts.children].map((row) => `${row.dataset.sessionFactRow}:${row.children.length}`).join(" "), "when:2 where:1");
  });
  // A fee with no kit beside it has the row to itself, under its own mark; an opponent has a row.
  const game = sessionTestService({ sessions: [sessionTestSummary(1, { kit_color: null, opponent: "Invented Rovers" })] });
  await withDetail({ service: game }, async (view) => {
    const rows = [...view.main.querySelectorAll("[data-session-fact-row]")];
    t.equal(rows.map((row) => `${row.dataset.sessionFactRow}: ${[...row.querySelectorAll("dt")].map((name) => name.textContent).join(", ")}`).join(" | "),
      "when: When, Be there, Kick-off, Ends | opponent: Opponent | where: Where, Address | fee: Fee");
    t.assert(rows.every((row) => row.querySelectorAll("svg[aria-hidden=true]").length === 1));
  });
});

testAsync("[session page] how many have signed up stands right under what there is to know: a number, the places left, a bar, each team", async (t) => {
  const words = (element) => (element ? element.textContent.replace(/\s+/g, " ").trim() : null);
  const shown = (view) => {
    const card = view.main.querySelector("[data-session-count]");
    const part = (name) => card.querySelector(`[data-session-count-${name}]`);
    const meter = part("meter");
    return { card, line: [part("number"), part("of"), part("left"), part("waiting")].map((piece) => String(words(piece))).join(" · "),
      meter: meter ? `${meter.getAttribute("value")}/${meter.getAttribute("max")}` : null,
      teams: [...card.querySelectorAll("[data-session-count-team]")].map(words).join(" | "),
      said: words(card.querySelector("[data-session-places]")) };
  };
  // A session with a limit, open for sign-up: the number, the limit, what is left, and a bar.
  await withDetail({}, async (view) => {
    const count = shown(view);
    t.equal(count.line, "12 · / 16 signed up · 4 places left · null");
    t.equal(count.meter, "12/16");
    t.equal(count.teams, "", "no teams, no line for them");
    t.equal(count.card.querySelector("[data-session-count-teams]"), null);
    t.equal(count.card.getAttribute("aria-label"), "How many have signed up");
    // What is drawn is for the eye. The sentence that says it is given to a screen reader, and is not drawn.
    t.equal(count.said, "12 of 16 places taken");
    t.equal(count.card.querySelector(".app-sessions-count-line").getAttribute("aria-hidden"), "true");
    t.equal(count.card.querySelector("[data-session-count-meter]").getAttribute("aria-hidden"), "true");
    const said = count.card.querySelector("[data-session-places]").getBoundingClientRect();
    t.assert(said.width <= 1 && said.height <= 1, `the sentence is drawn ${said.width} by ${said.height} px`);
    t.assert(parseFloat(getComputedStyle(count.card.querySelector("[data-session-count-number]")).fontSize) >= 24, "the number is large");
    // It is a card of its own, and not inside the sign-up or the list of names.
    t.equal(count.card.closest('[aria-labelledby="session-sign-up-title"], [aria-labelledby="session-people-title"]'), null);
  });
  for (const [overrides, line, meter, said] of [
    // One place left; none: "Full", and who waits.
    [{ places_taken: 15 }, "15 · / 16 signed up · 1 place left · null", "15/16", "15 of 16 places taken"],
    [{ places_taken: 16, waiting: 2 }, "16 · / 16 signed up · Full · 2 waiting", "16/16", "Full, 2 waiting"],
    // No limit: nothing is left to count, and there is no bar.
    [{ capacity: null }, "12 · signed up · null · null", null, "12 signed up"],
    // Once the sign-up is closed nothing is "left": the number and the limit stay.
    [{ sign_up_open: false, started: true }, "12 · / 16 signed up · null · null", "12/16", "12 of 16 places taken"],
  ]) {
    await withDetail({ service: sessionTestService({ sessions: [sessionTestSummary(1, overrides)] }) }, async (view) => {
      const count = shown(view);
      t.equal(count.line, line);
      t.equal(count.meter, meter, line);
      t.equal(count.said, said, line);
    });
  }
  // With teams, each team and how full it is; a full one says so. A team's name stays as it was typed.
  await withDetail({ service: sessionTestService({ sessions: [withTeams(9, 11)] }) }, async (view) => {
    const count = shown(view);
    t.equal(count.line, "20 · / 22 signed up · 2 places left · null");
    t.equal(count.teams, "Black 9/11 | White 11/11 Full");
    t.assert([...count.card.querySelectorAll(".app-sessions-count-team")].every((name) => name.getAttribute("translate") === "no"));
    t.equal(count.card.querySelector("[data-session-count-teams]").getAttribute("aria-hidden"), null);
    t.equal([...count.card.querySelectorAll("[data-session-count-team]")].map((team) => team.className).join("|"), "|is-full");
  });
  // After a sign-up the number is the new one.
  const service = sessionTestService();
  await withDetail({ service }, async (view) => {
    view.action("sign_up", SESSION_TEST_ME.id).click();
    await sessionTestSettle();
    t.equal(shown(view).line, "13 · / 16 signed up · 3 places left · null");
  });
});

testAsync("[session page] a game that has no kit yet says that it is to be confirmed, until kick-off; a pickup or a training has no such line", async (t) => {
  const names = (view) => [...view.main.querySelectorAll("[data-session-facts] dt")].map((name) => name.textContent).join(" | ");
  const page = (overrides) => ({ service: sessionTestService({ sessions: [sessionTestSummary(1, { kit_color: null, ...overrides })],
    players: [], signedIn: false }) });
  await withDetail(page({ game_type: "friendly", title: "Invented game" }), async (view) => {
    t.equal(names(view), "When | Be there | Kick-off | Ends | Where | Address | Kit | Fee");
    const open = view.main.querySelector("[data-session-kit-open]");
    t.equal(open.textContent, "To be confirmed");
    t.equal(open.getAttribute("translate"), null, "the app's own words are translated, unlike a kit that was typed");
    t.equal(view.main.querySelector("[data-session-kit]"), null);
  });
  // A game that has its kit shows it, as before.
  await withDetail(page({ game_type: "friendly", title: "Invented game", kit_color: "Blue" }), async (view) => {
    t.equal(view.main.querySelector("[data-session-kit]").textContent, "Blue");
    t.equal(view.main.querySelector("[data-session-kit-open]"), null);
  });
  // After kick-off nobody waits to hear what to wear, and a cancelled game is not played.
  for (const overrides of [{ started: true, sign_up_open: false }, { status: "cancelled", cancellation_reason: "Field closed", sign_up_open: false }]) {
    await withDetail(page({ game_type: "friendly", title: "Invented game", ...overrides }), async (view) => {
      t.equal(names(view), "When | Be there | Kick-off | Ends | Where | Address | Fee", JSON.stringify(overrides));
    });
  }
  // A pickup or a training without a kit: no line, as before.
  for (const type of ["pickup", "training"]) {
    await withDetail(page({ game_type: type }), async (view) => {
      t.equal(names(view), "When | Be there | Kick-off | Ends | Where | Address | Fee", type);
    });
  }
});

testAsync("[session page] the list of names is open to everyone and numbered in sign-up order", async (t) => {
  await withDetail({ service: sessionTestService({ players: [], signedIn: false }) }, async (view) => {
    t.assert(view.text().includes("Nobody has signed up yet."), view.text());
    t.assert(!view.text().includes("verified members"), view.text());
  });
  const service = sessionTestService({ players: [], signedIn: false,
    attendees: [{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: null },
      { display_name: "Kim Example", jersey_number: null, participation: "keeper", team_id: null }],
    waitlist: [{ display_name: "Lee Example" }] });
  await withDetail({ service }, async (view) => {
    const lists = view.main.querySelectorAll(".app-sessions-people");
    t.equal(lists.length, 2);
    t.equal(lists[0].tagName, "OL");
    t.equal([...lists[0].children].map((item) => item.textContent.replace(/\s+/g, " ").trim()).join("|"),
      "#7 Sam Example|Kim Example (keeper)");
    t.assert(lists[1].closest("[role=tabpanel]").hidden);
    rosterTab(view, "waiting").click();
    t.assert(!lists[1].closest("[role=tabpanel]").hidden);
    t.equal(lists[1].children[0].textContent, "Lee Example");
    t.assert(view.text().includes("Who's coming (12)") && view.text().includes("Waiting (1)"), view.text());
  });
});

const TEAM_BLACK = sessionTestId(801);
const TEAM_WHITE = sessionTestId(802);
const withTeams = (black = 9, white = 11) => sessionTestSummary(1, { capacity: 22, places_taken: black + white,
  teams: [{ id: TEAM_BLACK, name: "Black", capacity: 11, taken: black }, { id: TEAM_WHITE, name: "White", capacity: 11, taken: white }] });
const sessionAct = (view, selector) => { view.main.querySelector(selector).click(); return sessionTestSettle(); };
const sessionLine = (view, player) => view.main.querySelector(`[data-player-line="${player}"]`).textContent.replace(/\s+/g, " ").trim();
// On a session's page the teams are rows to choose from, and one button under them confirms the choice. This chooses
// a team's row, as a tap on it does: on a player's own line, or in the form for a typed name (`within`).
const sessionChoose = (view, team, within = "[data-player-line]") => {
  const row = view.main.querySelector(`${within} input[data-session-choice][value="${team}"]`);
  row.checked = true;
  row.dispatchEvent(new Event("change", { bubbles: true }));
  return row;
};
// What the form for a typed name offers: each row by what the one button says once that row is chosen.
const nameOffers = (view) => [...view.main.querySelectorAll("[data-session-name-form] input[data-session-choice]")]
  .map((row) => `${row.dataset.sessionChoiceSays}${row.dataset.sessionChoice === "wait" ? " (a line)" : ""}`).join("|");
// The rows of a player's own line, as they read: the team, how full it is, what is left.
const lineRows = (view, player) => [...view.main.querySelectorAll(`[data-player-line="${player}"] label.app-sessions-choice`)]
  .map((row) => row.textContent.replace(/\s+/g, " ").trim()).join("|");

testAsync("[session page] a session with teams offers each team that has room, and joining names the team", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(9, 11)] });
  await withDetail({ service }, async (view) => {
    const offered = [...view.main.querySelectorAll('[data-session-action="join_team"]')].map((button) => button.textContent);
    t.equal(offered.join("|"), "Confirm spot: Black", "the full team is not offered");
    t.equal(view.main.querySelector('[data-session-action="sign_up"]'), null);
    await sessionAct(view, `[data-session-action="join_team"][data-team-id="${TEAM_BLACK}"]`);
    t.equal(service.calls.signUp[0][0], sessionTestId(1));
    t.equal(service.calls.signUp[0][1], SESSION_TEST_ME.id);
    t.equal(service.calls.signUp[0][2].team, TEAM_BLACK);
    t.assert(sessionLine(view, SESSION_TEST_ME.id).startsWith("You're in: Black."), sessionLine(view, SESSION_TEST_ME.id));
    t.equal(view.main.querySelectorAll('[data-session-action="join_team"]').length, 0, "no other team has room");
    t.equal(view.main.querySelector('[data-session-action="cancel"]').textContent, "Cancel my place");
  });
});

testAsync("[session page] a player in a team moves to another team that has room", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(9, 5)] });
  await withDetail({ service }, async (view) => {
    sessionChoose(view, TEAM_BLACK);
    await sessionAct(view, `[data-session-action="join_team"][data-team-id="${TEAM_BLACK}"]`);
    const move = view.main.querySelector(`[data-session-action="join_team"][data-team-id="${TEAM_WHITE}"]`);
    t.equal(move.textContent, "Move to White");
    move.click(); await sessionTestSettle();
    t.equal(service.calls.signUp[1][2].team, TEAM_WHITE);
    t.assert(sessionLine(view, SESSION_TEST_ME.id).startsWith("You're in: White."), sessionLine(view, SESSION_TEST_ME.id));
    t.equal(service.records[0].teams[0].taken, 9, "the place in the first team was given back");
  });
});

testAsync("[session page] a full team is explained and the page shows where things stand", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(9, 5)] },
    { signUp: async () => { throw sessionTestError("team_full"); } });
  await withDetail({ service }, async (view) => {
    sessionChoose(view, TEAM_BLACK);
    await sessionAct(view, `[data-session-action="join_team"][data-team-id="${TEAM_BLACK}"]`);
    t.equal(view.main.querySelector("[data-sessions-error]").textContent, "That team is full. Pick another team.");
    t.equal(service.calls.detail.length, 2);
  });
});

testAsync("[session page] with teams, the names are grouped by team", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(2, 1)], players: [], signedIn: false,
    attendees: [{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: TEAM_BLACK },
      { display_name: "Kim Example", jersey_number: null, participation: "player", team_id: TEAM_WHITE },
      { display_name: "Pat Example", jersey_number: null, participation: "player", team_id: TEAM_BLACK },
      { display_name: "Lee Example", jersey_number: null, participation: "player", team_id: null }] });
  await withDetail({ service }, async (view) => {
    const headings = [...view.main.querySelectorAll("[data-session-team]")].map((heading) => heading.textContent);
    t.equal(headings.join("|"), "Black (2 of 11)|White (1 of 11)|No team yet (1)");
    // Each team is a card of its own: its heading, then its names. The team's name stays as it was typed, how
    // full it is stands at the heading's other end, and the brackets around it are in the text and are not drawn.
    const cards = [...view.main.querySelectorAll(".app-sessions-team[data-session-team-card]")];
    t.equal(view.main.querySelectorAll("[data-session-leaves] [data-session-team-card]").length, 0);
    t.equal(cards.map((card) => [...card.children].map((part) => part.tagName).join("")).join("|"), "H3OL|H3OL|H3OL");
    t.equal(cards.map((card) => card.dataset.sessionTeamCard).join("|"), `${TEAM_BLACK}|${TEAM_WHITE}|`);
    const black = view.main.querySelector(`[data-session-team="${TEAM_BLACK}"]`);
    t.equal(black.querySelector(".app-sessions-team-name").textContent, "Black");
    t.equal(black.querySelector(".app-sessions-team-name").getAttribute("translate"), "no");
    t.equal(black.querySelector(".app-sessions-team-count").textContent, "(2 of 11)");
    t.equal([...black.querySelectorAll(".app-sessions-bracket")].map((bracket) => getComputedStyle(bracket).fontSize).join(" "), "0px 0px");
    t.assert(black.querySelector(".app-sessions-team-count").getBoundingClientRect().left > black.querySelector(".app-sessions-team-name").getBoundingClientRect().right,
      "the count stands after the name, at the other end");
    t.equal(black.querySelector(".app-sessions-team-count").classList.contains("is-full"), false);
    const lists = [...view.main.querySelectorAll(".app-sessions-people")].map((list) => (
      [...list.children].map((item) => item.textContent.replace(/\s+/g, " ").trim()).join(",")));
    t.equal(lists.join("|"), "#7 Sam Example,Pat Example|Kim Example|Lee Example");
    t.equal(view.main.querySelectorAll("[data-session-team-outside]").length, 0, "teams of the club's own carry no note");
  });
});

testAsync("[session page] another club's team says so under its name, and the club's own teams say nothing", async (t) => {
  const session = sessionTestSummary(1, { capacity: 22, places_taken: 1,
    teams: [{ id: TEAM_BLACK, name: "Black", capacity: 11, taken: 1, outside: false }, { id: TEAM_WHITE, name: "Visitors", capacity: 11, taken: 0, outside: true }] });
  const service = sessionTestService({ sessions: [session], players: [], signedIn: false,
    attendees: [{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: TEAM_BLACK }] });
  await withDetail({ service }, async (view) => {
    const notes = [...view.main.querySelectorAll("[data-session-team-outside]")];
    t.equal(notes.length, 1);
    t.equal(notes[0].textContent, "Another club's team");
    t.equal(notes[0].dataset.sessionTeamOutside, TEAM_WHITE);
    // It stands right under that team's heading, before the team's names.
    t.equal(notes[0].previousElementSibling, view.main.querySelector(`[data-session-team="${TEAM_WHITE}"]`));
    t.equal([...view.main.querySelectorAll("[data-session-team]")].map((heading) => heading.textContent).join("|"), "Black (1 of 11)|Visitors (0 of 11)",
      "the headings are as they were");
  });
});

testAsync("[session page] a visitor adds a name without an account, and can take it off again", async (t) => {
  const service = sessionTestService({ players: [], signedIn: false });
  await withDetail({ service, signInHref: "#/sign-in?returnTo=here" }, async (view) => {
    const form = () => view.main.querySelector("[data-session-name-form]");
    t.equal(form().querySelector("label").textContent, "Your name");
    t.equal(form().querySelector('button[type="submit"]').textContent, "Add my name");
    t.assert(view.text().includes("No account needed."), view.text());
    t.equal(view.main.querySelector("[data-session-sign-in] a").getAttribute("href"), "#/sign-in?returnTo=here");
    form().elements.namedItem("name").value = "  Guest   One ";
    form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    t.equal(service.calls.signUpByName[0][0], sessionTestId(1));
    t.equal(service.calls.signUpByName[0][1].name, "  Guest   One ");
    t.equal(service.calls.signUpByName[0][1].team, null);
    t.equal(view.main.querySelector("[data-sessions-status]").textContent, "Guest One is in.");
    const guest = service.players[0].id;
    t.assert(sessionLine(view, guest).startsWith("Guest One is in."), sessionLine(view, guest));
    // The phone has its name now: the form is for another person, and folded away until asked for.
    t.equal(form().querySelector("label").textContent, "Name");
    t.equal(form().closest("details").querySelector("summary").textContent, "Add another name");
    t.equal(form().closest("details").open, false);
    t.equal(form().querySelector('button[type="submit"]').classList.contains("app-sessions-primary"), false);
    t.equal(form().elements.namedItem("name").value, "", "the field is empty again");
    const cancel = view.main.querySelector('[data-session-action="cancel"]');
    t.equal(cancel.textContent, "Cancel Guest One's place");
    cancel.click();
    t.equal(service.calls.cancelByName.length, 0);
    typeReason(view, "  Out of town  ").click(); await sessionTestSettle();
    t.equal(service.calls.cancelByName[0][1], guest);
    t.equal(service.calls.cancelByName[0][2].reason, "Out of town");
    t.equal(service.calls.cancel.length, 0, "a name is cancelled with the phone, not with an account");
    t.equal(service.calls.signUp.length, 0);
  });
});

testAsync("[session page] a typed name that is on the list already is asked about once before a second entry is made", async (t) => {
  const listed = [{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: null, chinese_name: "山姆" }];
  const service = sessionTestService({ players: [], signedIn: false, attendees: listed, waitlist: [{ display_name: "Lee Example" }] });
  await withDetail({ service }, async (view) => {
    // The form is in the sheet. It is open, as it is for the person who types: the keyboard can go to what is in it.
    view.main.querySelector("[data-session-sheet-open]").click();
    const form = () => view.main.querySelector("[data-session-name-form]");
    const ask = () => view.main.querySelector("[data-session-same-name]");
    const submit = async (name) => {
      form().elements.namedItem("name").value = name;
      form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await sessionTestSettle();
    };
    t.equal(ask().hidden, true, "nothing is asked until a name is typed");
    // Capitals and spaces make no difference: this is the name the list shows.
    await submit("  sam   EXAMPLE ");
    t.equal(service.calls.signUpByName.length, 0, "nothing is sent yet");
    t.equal(ask().hidden, false);
    t.equal(ask().querySelector("[data-session-same-question]").textContent, "Sam Example is already on this list. Add another person with the same name?");
    t.equal([...ask().querySelectorAll("button")].map((button) => button.textContent).join(" | "), "Add anyway | Go back");
    t.equal(document.activeElement, ask().querySelector("[data-session-same-question]"), "the question is read out");
    // Go back: nothing is added, the name is still in the field, and the keyboard is back in it.
    await sessionAct(view, '[data-session-same="back"]');
    t.equal(service.calls.signUpByName.length, 0);
    t.equal(ask().hidden, true);
    t.equal(ask().textContent, "");
    t.equal(form().elements.namedItem("name").value, "  sam   EXAMPLE ");
    t.equal(document.activeElement, form().elements.namedItem("name"));
    // Another name while the question is open: the question goes, and the name is added.
    await submit("sam example");
    t.equal(ask().hidden, false);
    await submit("Guest One");
    t.equal(service.calls.signUpByName.length, 1);
    t.equal(service.calls.signUpByName[0][1].name, "Guest One");
    t.equal(ask().hidden, true);
  });
  // A name on the waitlist, and a Chinese name, are asked about too. "Add anyway" adds it, once.
  const second = sessionTestService({ players: [], signedIn: false, attendees: listed, waitlist: [{ display_name: "Lee Example" }] });
  await withDetail({ service: second }, async (view) => {
    const form = () => view.main.querySelector("[data-session-name-form]");
    const question = () => view.main.querySelector("[data-session-same-question]")?.textContent || "";
    const submit = async (name) => {
      form().elements.namedItem("name").value = name;
      form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await sessionTestSettle();
    };
    await submit("lee example");
    t.equal(question(), "Lee Example is already on this list. Add another person with the same name?");
    await submit("山姆");
    t.equal(question(), "山姆 is already on this list. Add another person with the same name?");
    t.equal(second.calls.signUpByName.length, 0);
    await sessionAct(view, '[data-session-same="add"]');
    t.equal(second.calls.signUpByName.length, 1, "added once");
    t.equal(second.calls.signUpByName[0][1].name, "山姆");
    t.equal(view.main.querySelector("[data-sessions-status]").textContent, "山姆 is in.");
    t.equal(view.main.querySelector("[data-session-same-name]").hidden, true, "the page was drawn again without the question");
  });
  // In a session with teams the team that was tapped is kept through the question.
  const teams = sessionTestService({ sessions: [withTeams(9, 11)], players: [], signedIn: false,
    attendees: [{ display_name: "Sam Example", jersey_number: null, participation: "player", team_id: TEAM_BLACK }] });
  await withDetail({ service: teams }, async (view) => {
    view.main.querySelector("#session-name").value = "Sam Example";
    await sessionAct(view, `[data-name-team="${TEAM_BLACK}"]`);
    t.equal(teams.calls.signUpByName.length, 0);
    await sessionAct(view, '[data-session-same="add"]');
    t.equal(teams.calls.signUpByName[0][1].team, TEAM_BLACK);
  });
});

testAsync("[session page] in a session with teams a name joins the team that was tapped", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(9, 11)], players: [], signedIn: false });
  await withDetail({ service }, async (view) => {
    const teams = [...view.main.querySelectorAll("[data-name-team]")].map((button) => button.textContent);
    t.equal(teams.join("|"), "Confirm spot: Black");
    view.main.querySelector("#session-name").value = "Guest One";
    await sessionAct(view, `[data-name-team="${TEAM_BLACK}"]`);
    t.equal(service.calls.signUpByName[0][1].team, TEAM_BLACK);
    t.assert(sessionLine(view, service.players[0].id).startsWith("Guest One is in: Black."), sessionLine(view, service.players[0].id));
  });
});

testAsync("[session page] an empty name is refused before anything is sent, and a full session takes names for the waitlist", async (t) => {
  const service = sessionTestService({ players: [], signedIn: false });
  await withDetail({ service }, async (view) => {
    view.main.querySelector("[data-session-name-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    t.equal(view.main.querySelector("[data-sessions-error]").textContent, "Type a name of 1 to 40 characters.");
    t.equal(service.calls.signUpByName.length, 0);
  });
  const full = sessionTestService({ sessions: [sessionTestSummary(1, { places_taken: 16 })], players: [], signedIn: false });
  await withDetail({ service: full }, async (view) => {
    const form = view.main.querySelector("[data-session-name-form]");
    t.equal(form.querySelector('button[type="submit"]').textContent, "Join the waitlist");
    form.elements.namedItem("name").value = "Guest One";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    t.assert(view.main.querySelector("[data-sessions-status]").textContent.startsWith("The session is full. Guest One is number 1 on the waitlist"),
      view.main.querySelector("[data-sessions-status]").textContent);
  });
  const closed = sessionTestService({ sessions: [sessionTestSummary(1, { sign_up_open: false })], players: [], signedIn: false });
  await withDetail({ service: closed }, async (view) => {
    t.equal(view.main.querySelector("[data-session-name-form]"), null, "no names once sign-up is closed");
  });
});

testAsync("[sessions list] a session with teams sends the player to its page to choose a team", async (t) => {
  await withList({ service: sessionTestService({ sessions: [withTeams(9, 5)] }) }, async (view) => {
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
    const choose = [...view.rows()[0].querySelectorAll("a")].find((anchor) => anchor.textContent === "Choose a team");
    t.equal(choose.getAttribute("href"), `#/sessions/${sessionTestId(1)}`);
  });
});

testAsync("[session page] a parent signs up a child and themselves separately", async (t) => {
  const service = sessionTestService({ players: [SESSION_TEST_ME, SESSION_TEST_CHILD] });
  await withDetail({ service }, async (view) => {
    t.equal(view.action("sign_up", SESSION_TEST_ME.id).textContent, "Sign up");
    t.equal(view.action("sign_up", SESSION_TEST_CHILD.id).textContent, "Sign up Lee Example");
    view.action("sign_up", SESSION_TEST_CHILD.id).click();
    await sessionTestSettle();
    t.equal(JSON.stringify(service.calls.signUp[0].slice(0, 2)), JSON.stringify([sessionTestId(1), SESSION_TEST_CHILD.id]));
    t.equal(view.status().textContent, "Lee Example is in.");
    t.equal(service.calls.detail.length, 2);
    t.equal(view.action("cancel", SESSION_TEST_CHILD.id).textContent, "Cancel Lee Example's place");
    t.equal(view.action("sign_up", SESSION_TEST_ME.id).textContent, "Sign up");
    t.equal(view.main.querySelector("[data-session-places]").textContent, "13 of 16 places taken");
  });
});

testAsync("[session page] a child with their own login is told to ask a parent", async (t) => {
  const service = sessionTestService({ players: [{ ...SESSION_TEST_ME, can_sign_up: false }] });
  await withDetail({ service }, async (view) => {
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
    t.assert(view.text().includes("Players under 18 are signed up by a parent or guardian, from the parent's account."), view.text());
  });
});

testAsync("[session page] a signed-out visitor is offered sign-in, with the way back", async (t) => {
  const service = sessionTestService({ players: [], signedIn: false });
  await withDetail({ service, signInHref: "#/sign-in?returnTo=here" }, async (view) => {
    const link = [...view.main.querySelectorAll("a")].find((anchor) => anchor.textContent === "Sign in");
    t.equal(link.getAttribute("href"), "#/sign-in?returnTo=here");
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
  });
});

testAsync("[session page] a cancelled session shows its reason and no sign-up button", async (t) => {
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { status: "cancelled", sign_up_open: false,
    cancellation_reason: "Field closed" })] });
  await withDetail({ service }, async (view) => {
    t.equal(view.main.querySelector("[data-session-cancelled]").textContent, "This session is cancelled. Reason: Field closed");
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
    t.assert(view.text().includes("This session is cancelled."));
  });
});

testAsync("[session page] someone signed up for a session that was then cancelled is not told they are in", async (t) => {
  const team = { id: sessionTestId(801), name: "Black", capacity: 11, taken: 1 };
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { status: "cancelled", sign_up_open: false,
    cancellation_reason: "Field closed", teams: [team] })] });
  service.signUps.get(sessionTestId(1)).push({ player_id: SESSION_TEST_ME.id, display_name: SESSION_TEST_ME.display_name,
    attendance: "unknown", team_id: team.id, status: "registered", waitlist_position: null });
  await withDetail({ service }, async (view) => {
    const line = view.main.querySelector(`[data-player-line="${SESSION_TEST_ME.id}"]`).textContent.replace(/\s+/g, " ").trim();
    t.equal(line, "You had a place. This session is cancelled.");
    t.assert(!view.text().includes("You're in"), view.text());
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
  });
});

testAsync("[sessions list] a cancelled session someone signed up for stays on the list, marked as off", async (t) => {
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { status: "cancelled", sign_up_open: false,
    cancellation_reason: "Field closed" }), sessionTestSummary(2, { fee: 0 })] });
  service.signUps.get(sessionTestId(1)).push({ player_id: SESSION_TEST_ME.id, display_name: SESSION_TEST_ME.display_name,
    attendance: "unknown", team_id: null, status: "registered", waitlist_position: null });
  await withList({ service }, async (view) => {
    const row = view.rows()[0];
    t.equal(row.querySelector("[data-session-cancelled]").textContent, "Cancelled: Field closed");
    const text = row.textContent.replace(/\s+/g, " ");
    t.assert(text.includes("You had a place. This session is cancelled."), text);
    t.assert(!text.includes("places taken") && !text.includes("$5.00"), text);
    t.equal(row.querySelectorAll("[data-session-action]").length, 0, "nothing to sign up for or to cancel");
    t.equal(view.rows()[1].querySelector("[data-session-cancelled]"), null);
    t.equal(view.rows()[1].querySelectorAll("[data-session-action]").length, 1);
  });
});

testAsync("[session page] an address that is not a session id never reaches the service", async (t) => {
  const service = sessionTestService();
  await withDetail({ service, session: "not-an-id" }, async (view) => {
    t.equal(service.calls.detail.length, 0);
    t.equal(view.error().textContent, "This session is not available. It may have been removed.");
    t.assert(view.page("reload").disabled);
  });
});

testAsync("[session page] a session the database does not have is reported, and a refusal is explained", async (t) => {
  await withDetail({ session: sessionTestId(77) }, async (view) => {
    t.equal(view.error().textContent, "This session is not available. It may have been removed.");
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
  });
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { places_taken: 16, waitlist_enabled: true })] },
    { signUp: async () => { throw sessionTestError("full"); } });
  await withDetail({ service }, async (view) => {
    view.action("join_waitlist").click();
    await sessionTestSettle();
    t.equal(view.error().textContent, "This session is full and has no waitlist.");
    t.equal(service.calls.detail.length, 2);
  });
});

testAsync("[sessions list] a session with a field but no saved venue shows the field, not \"to be confirmed\"", async (t) => {
  const service = sessionTestService({ sessions: [
    sessionTestSummary(1, { venue: null, field_label: "Fair Oaks Park Field 2" }),
    sessionTestSummary(2, { venue: null, field_label: "   " }),
    sessionTestSummary(3, { venue: { name: "Invented Park", address: null, map_url: null }, field_label: null })] });
  await withList({ service }, async (view) => {
    const places = view.rows().map((row) => row.querySelector(".app-sessions-location > span"));
    t.equal(places[0].textContent, "Fair Oaks Park Field 2");
    t.equal(places[0].getAttribute("translate"), "no");
    t.equal(places[1].textContent, "Place to be confirmed");
    t.equal(places[1].hasAttribute("translate"), false, "the placeholder is translated separately from the fee");
    t.equal(places[2].textContent, "Invented Park");
  });
  await withDetail({ service }, async (view) => {
    t.assert(view.text().includes("Fair Oaks Park Field 2") && !view.text().includes("to be confirmed"), "the session's page says the same");
  });
});

// ---- A member's first sign-up: the name they type becomes their player profile ----------------

// A double of the app's way to save a member's player profile. Like the database, it leaves the
// account with a player of its own, which the next read of the session returns.
function sessionTestProfiles(service, id = sessionTestId(977)) {
  const create = async (name, options) => {
    create.calls.push([name, options]);
    service.players.push({ id, display_name: name, is_self: true, can_sign_up: true, by_name: false });
    return id;
  };
  create.calls = [];
  return create;
}
const sessionNameForm = (view) => view.main.querySelector("[data-session-name-form]");
const sessionSubmitName = (view, name) => {
  sessionNameForm(view).elements.namedItem("name").value = name;
  sessionNameForm(view).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  return sessionTestSettle();
};

testAsync("[session page] a member with no player profile is asked for a name once, and is signed up with it", async (t) => {
  const service = sessionTestService({ players: [] });
  const createProfile = sessionTestProfiles(service);
  await withDetail({ service, createProfile }, async (view) => {
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "member");
    t.equal(sessionNameForm(view).querySelector("label").textContent, "Your name on the list");
    t.equal(sessionNameForm(view).querySelector('button[type="submit"]').textContent, "Sign up");
    t.assert(view.text().includes("You are asked this once. The name is saved with your account, and from then on one tap signs you up. You can change it in My identity."), view.text());
    t.equal(view.main.querySelector("[data-session-first-time] a").getAttribute("href"), "#/identity");
    t.assert(!view.text().includes("No account needed."), "a member is not offered a name without an account");
    t.assert(!view.text().includes("first add your player profile"), "a member is not sent to My identity first");
    await sessionSubmitName(view, "  Robin   Example ");
    t.equal(createProfile.calls.length, 1);
    t.equal(createProfile.calls[0][0], "Robin Example", "the name is saved as it will be shown");
    t.equal(service.calls.signUp.length, 1);
    t.equal(service.calls.signUp[0][0], sessionTestId(1));
    t.equal(service.calls.signUp[0][1], sessionTestId(977), "signed up as the profile that was just saved");
    t.equal(service.calls.signUpByName.length, 0, "not as a name without an account");
    t.equal(view.status().textContent, "You're in.");
    // From here on the account has its player: one tap, and the form is for other names.
    t.equal(sessionLine(view, sessionTestId(977)), "You're in. Cancel my place");
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "name");
    t.equal(sessionNameForm(view).querySelector("label").textContent, "Name");
    t.equal(sessionNameForm(view).closest("[data-session-another]").querySelector("summary").textContent, "Add another name");
    t.equal(view.main.querySelector("[data-session-first-time]"), null);
  });
});

testAsync("[session page] a first-time member chooses the team in the same form", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(9, 10)], players: [] });
  const createProfile = sessionTestProfiles(service);
  await withDetail({ service, createProfile }, async (view) => {
    t.equal(nameOffers(view), "Confirm spot: Black|Confirm spot: White");
    view.main.querySelector("#session-name").value = "Robin Example";
    sessionChoose(view, TEAM_WHITE, "[data-session-name-form]");
    await sessionAct(view, `[data-name-team="${TEAM_WHITE}"]`);
    t.equal(createProfile.calls[0][0], "Robin Example");
    t.equal(service.calls.signUp[0][1], sessionTestId(977));
    t.equal(service.calls.signUp[0][2].team, TEAM_WHITE);
    t.assert(sessionLine(view, sessionTestId(977)).startsWith("You're in: White."), sessionLine(view, sessionTestId(977)));
  });
});

testAsync("[session page] a first-time member's name is checked before anything is saved", async (t) => {
  const service = sessionTestService({ players: [] });
  const createProfile = sessionTestProfiles(service);
  await withDetail({ service, createProfile }, async (view) => {
    for (const name of ["", "   ", "x".repeat(41)]) {
      await sessionSubmitName(view, name);
      t.equal(view.error().textContent, "Type a name of 1 to 40 characters.");
    }
    t.equal(createProfile.calls.length, 0);
    t.equal(service.calls.signUp.length, 0);
  });
});

testAsync("[session page] when a first-time member's name cannot be saved, nobody is signed up", async (t) => {
  const said = { load_failed: "Your name could not be saved. Check your connection and try again.",
    identity_unavailable: "Your name could not be saved. Reload and try again.",
    save_unconfirmed: "We could not confirm that your name was saved. Reload and check before trying again.",
    identity_exists: "Your account already has a player profile. Use the button above." };
  for (const [code, message] of Object.entries(said)) {
    const service = sessionTestService({ players: [] });
    await withDetail({ service, createProfile: async () => { throw sessionTestError(code); } }, async (view) => {
      await sessionSubmitName(view, "Robin Example");
      t.equal(view.error().textContent, message, code);
      t.equal(view.error().hidden, false);
      t.equal(service.calls.signUp.length, 0, code);
      t.equal(service.calls.signUpByName.length, 0, code);
      t.equal(sessionNameForm(view).dataset.sessionNameForm, "member", "the form is still there to try again");
    });
  }
});

testAsync("[session page] a name that was saved stays when the sign-up is refused, and one tap is offered next", async (t) => {
  const service = sessionTestService({ players: [] }, { signUp: async () => { throw sessionTestError("closed"); } });
  const createProfile = sessionTestProfiles(service);
  await withDetail({ service, createProfile }, async (view) => {
    await sessionSubmitName(view, "Robin Example");
    t.equal(createProfile.calls.length, 1);
    t.equal(view.error().textContent, "Sign-up for this session is closed.");
    const again = view.action("sign_up", sessionTestId(977));
    t.equal(again.textContent, "Sign up", "the profile exists now: its own button");
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "name");
    again.click(); await sessionTestSettle();
    t.equal(createProfile.calls.length, 1, "the name is not asked for or saved a second time");
  });
});

testAsync("[session page] a first-time member is offered the one name this phone already uses, unless it is on the list", async (t) => {
  const guest = { id: sessionTestId(951), display_name: "Guest One", is_self: false, can_sign_up: true, by_name: true };
  const fresh = sessionTestService({ players: [guest] });
  await withDetail({ service: fresh, createProfile: sessionTestProfiles(fresh) }, async (view) => {
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "member");
    t.equal(sessionNameForm(view).elements.namedItem("name").value, "Guest One");
  });
  const listed = sessionTestService({ players: [guest] });
  await listed.signUpByName(sessionTestId(1), { player: guest.id });
  await withDetail({ service: listed, createProfile: sessionTestProfiles(listed) }, async (view) => {
    t.equal(sessionNameForm(view).elements.namedItem("name").value, "", "that name is on this list already");
  });
  const two = sessionTestService({ players: [guest, { ...guest, id: sessionTestId(952), display_name: "Guest Two" }] });
  await withDetail({ service: two, createProfile: sessionTestProfiles(two) }, async (view) => {
    t.equal(sessionNameForm(view).elements.namedItem("name").value, "", "with two names the phone cannot tell whose it is");
  });
});

testAsync("[session page] an account that has its player, a visitor, and an app without profiles see what they saw before", async (t) => {
  // An account with its player profile: the button, and the form for other names.
  const member = sessionTestService();
  await withDetail({ service: member, createProfile: sessionTestProfiles(member) }, async (view) => {
    t.equal(view.action("sign_up", SESSION_TEST_ME.id).textContent, "Sign up");
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "name");
    t.equal(sessionNameForm(view).querySelector("label").textContent, "Name");
    t.assert(Boolean(sessionNameForm(view).closest("details[data-session-another]")), "the form for other names is folded away");
  });
  // A visitor: a name without an account, and the sign-in link.
  const visitor = sessionTestService({ players: [], signedIn: false });
  await withDetail({ service: visitor, createProfile: sessionTestProfiles(visitor) }, async (view) => {
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "name");
    t.equal(sessionNameForm(view).querySelector("label").textContent, "Your name");
    t.equal(sessionNameForm(view).closest("details"), null, "a visitor's own name is asked for in the open");
    t.equal(sessionNameForm(view).querySelector('button[type="submit"]').classList.contains("app-sessions-primary"), true);
    t.assert(view.text().includes("No account needed."), view.text());
    t.assert(view.main.querySelector("[data-session-sign-in]"), "the sign-in link");
  });
  // Signed in, no player, and no way to save one here: My identity, as before.
  await withDetail({ service: sessionTestService({ players: [] }) }, async (view) => {
    t.assert(view.text().includes("To sign up with your account, first add your player profile in My identity."), view.text());
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "name");
  });
});

testAsync("[sessions list] a member with no player profile has a Sign up button that opens the session, where the name is asked for", async (t) => {
  await withList({ service: sessionTestService({ players: [] }), createProfile: async () => sessionTestId(977) }, async (view) => {
    t.equal(view.main.querySelector("[data-sessions-hint]").textContent.trim(), "", "nothing to read first");
    t.equal(view.main.querySelector("[data-sessions-hint] a"), null, "no detour through My identity");
    const go = view.rows()[0].querySelector("[data-session-go]");
    t.equal(go.textContent, "Sign up");
    t.equal(go.getAttribute("href"), `#/sessions/${sessionTestId(1)}`);
  });
});

// ---- Avatars on the list of who is coming -------------------------------------------------------

testAsync("[session page] each name on the list has a round avatar with two characters of the name", async (t) => {
  const service = sessionTestService({ players: [], signedIn: false, sessions: [withTeams(2, 1)],
    attendees: [{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: TEAM_BLACK },
      { display_name: "Kim Example", jersey_number: null, participation: "keeper", team_id: TEAM_WHITE },
      { display_name: "Lee Example", jersey_number: null, participation: "player", team_id: TEAM_BLACK }],
    waitlist: [{ display_name: "Pat Example" }] });
  await withDetail({ service }, async (view) => {
    const faces = [...view.main.querySelectorAll(".app-sessions-faces li")];
    t.equal(faces.length, 4, "three on the list and one waiting");
    const avatars = faces.map((face) => face.querySelector(".app-avatar"));
    t.equal(avatars.map((avatar) => avatar.dataset.initials).join("|"), "SE|LE|KE|PE", "by team: Black, then White, then the waitlist");
    for (const avatar of avatars) {
      if (avatar === avatars[3]) rosterTab(view, "waiting").click();
      t.equal(avatar.getAttribute("aria-hidden"), "true", "the avatar repeats the name, so a screen reader skips it");
      t.equal(avatar.textContent, "", "the characters are drawn by the stylesheet, not written into the page");
      t.assert(/^app-avatar app-avatar-[0-7]$/.test(avatar.className), avatar.className);
      const style = getComputedStyle(avatar);
      t.equal(style.borderRadius, "50%");
      t.equal(style.width, style.height);
      t.equal(getComputedStyle(avatar, "::before").content, `"${avatar.dataset.initials}"`);
    }
    // What the list says is what it said before the avatars.
    const text = faces.map((face) => face.textContent.replace(/\s+/g, " ").trim());
    t.equal(text.join("|"), "#7 Sam Example|Lee Example|Kim Example (keeper)|Pat Example");
  });
});

testAsync("[session page] a player's own picture is their avatar, and their Chinese name stands under the name", async (t) => {
  const picture = TEST_PICTURES.A;
  const service = sessionTestService({ players: [], signedIn: false,
    attendees: [{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: null, photo_url: picture, chinese_name: "山姆" },
      { display_name: "Kim Example", jersey_number: null, participation: "keeper", team_id: null, chinese_name: '<b>金</b>' },
      { display_name: "Lee Example", jersey_number: null, participation: "player", team_id: null }],
    waitlist: [{ display_name: "Pat Example", photo_url: picture, chinese_name: "小明" }] });
  await withDetail({ service }, async (view) => {
    const faces = [...view.main.querySelectorAll(".app-sessions-faces li")];
    t.equal(faces.length, 4);
    // The picture is the avatar's image, over the characters.
    t.equal(faces[0].querySelector(".app-avatar img").getAttribute("src"), picture);
    t.equal(faces[0].querySelector(".app-avatar").dataset.initials, "SE", "the characters stay under the picture");
    t.equal(faces[1].querySelector(".app-avatar img"), null);
    t.equal(faces[3].querySelector(".app-avatar img").getAttribute("src"), picture, "on the waitlist too");
    // The Chinese name is its own piece under the name, marked as Chinese, and left alone by the language switch.
    const aliases = faces.map((face) => face.querySelector("[data-session-alias]"));
    t.equal(aliases.map((alias) => (alias ? alias.textContent : null)).join("|"), "山姆|<b>金</b>||小明");
    t.equal(faces[1].querySelector("b"), null, "what a player typed stays text");
    for (const alias of aliases.filter(Boolean)) {
      t.equal(alias.getAttribute("lang"), "zh-Hans");
      t.equal(alias.getAttribute("translate"), "no");
      t.equal(alias.previousElementSibling.className, "app-sessions-face-name", "after the name");
    }
    // An item's text begins with what it said before, and a name with no Chinese name is as it was.
    const text = faces.map((face) => face.textContent.replace(/\s+/g, " ").trim());
    t.equal(text.join("|"), "#7 Sam Example 山姆|Kim Example (keeper) <b>金</b>|Lee Example|Pat Example 小明");
    t.equal(faces.map((face) => face.querySelector(".app-sessions-face-name").textContent.replace(/\s+/g, " ").trim()).join("|"),
      "#7 Sam Example|Kim Example (keeper)|Lee Example|Pat Example");
  });
});

testAsync("[session page] the same name has the same avatar wherever it stands, and a typed name stays text", async (t) => {
  const odd = "<img src=x onerror=alert(1)>";
  const service = sessionTestService({ players: [], signedIn: false,
    attendees: [{ display_name: "Sam Example", jersey_number: null, participation: "player", team_id: null },
      { display_name: odd, jersey_number: null, participation: "player", team_id: null }],
    waitlist: [{ display_name: "Sam Example" }] });
  await withDetail({ service }, async (view) => {
    const avatars = [...view.main.querySelectorAll(".app-sessions-faces .app-avatar")];
    t.equal(avatars[0].className, avatars[2].className);
    t.equal(avatars[0].dataset.initials, avatars[2].dataset.initials);
    t.equal(view.main.querySelectorAll(".app-sessions-faces img").length, 0, "nothing typed into a name becomes an element");
    t.assert(view.text().includes(odd), "the typed name is shown as it was typed");
  });
});

testAsync("[session page] the faces stand six to a row on a phone, so a team of eleven is two rows", async (t) => {
  // How many faces stand in each row, from the top one down.
  const rows = (view) => {
    const tops = [...view.main.querySelectorAll(".app-sessions-faces li")].map((face) => Math.round(face.getBoundingClientRect().top));
    return [...new Set(tops)].map((top) => tops.filter((other) => other === top).length);
  };
  const attendees = Array.from({ length: 22 }, (_, index) => ({ display_name: `Invented Player ${index + 1}`,
    jersey_number: index === 0 ? 7 : null, participation: "player", team_id: null }));
  await withDetail({ service: sessionTestService({ players: [], signedIn: false, attendees }) }, async (view) => {
    t.equal(view.main.querySelectorAll(".app-sessions-faces li").length, 22);
    // From a narrow phone to the widest: six to a row. Nothing runs off the page.
    for (const width of [320, 360, 375, 390, 393, 412, 430]) {
      view.main.style.width = `${width}px`;
      t.assert(view.main.scrollWidth <= width, `at ${width}px the list is ${view.main.scrollWidth}px wide`);
      t.equal(rows(view)[0], 6, `faces in the first row at ${width}px`);
    }
    // On a wide screen, as many as fit.
    view.main.style.width = "700px";
    t.assert(rows(view)[0] >= 10, `faces in the first row at 700px: ${rows(view)[0]}`);
    view.main.style.width = "390px";
    t.equal(rows(view).join(" "), "6 6 6 4");
    // A shirt number is a badge on the avatar, out of the name's line; the names carry no numbers of their own.
    const first = view.main.querySelector(".app-sessions-faces li");
    t.equal(first.querySelector(".app-sessions-number").textContent, "#7");
    t.equal(getComputedStyle(first.querySelector(".app-sessions-number")).position, "absolute");
    t.equal(getComputedStyle(first.querySelector(".app-sessions-face-name"), "::before").content, "none", "no “1.” before a name");
    // A long name is two lines at most, inside its cell.
    const name = first.querySelector(".app-sessions-face-name").getBoundingClientRect();
    const cell = first.getBoundingClientRect();
    t.assert(name.width <= cell.width + 1 && name.height <= 2.6 * parseFloat(getComputedStyle(first).fontSize), `${name.width} by ${name.height}`);
  });
  // A team of eleven is two rows at each of those widths.
  const eleven = Array.from({ length: 11 }, (_, index) => ({ display_name: `Invented Player ${index + 1}`,
    jersey_number: null, participation: "player", team_id: TEAM_BLACK }));
  await withDetail({ service: sessionTestService({ players: [], signedIn: false, sessions: [withTeams(11, 0)], attendees: eleven }) }, async (view) => {
    for (const width of [320, 360, 375, 390, 393, 412, 430]) {
      view.main.style.width = `${width}px`;
      t.equal(rows(view).join(" "), "6 5", `rows of eleven at ${width}px`);
    }
    // And the team is full: its count says so by its colour.
    t.equal(view.main.querySelector(`[data-session-team="${TEAM_BLACK}"] .app-sessions-team-count`).classList.contains("is-full"), true);
  });
});

testAsync("[session page] wide teams fit more players and keep a short row aligned when resized", async (t) => {
  const names = (team_id, count) => Array.from({ length: count }, (_, i) => ({
    display_name: `Invented Player ${i + 1}`, jersey_number: i + 1, participation: "player", team_id }));
  const attendees = [...names(TEAM_BLACK, 11), ...names(TEAM_WHITE, 3)];
  const service = sessionTestService({ sessions: [withTeams(11, 3)], players: [], signedIn: false, attendees });
  await withDetail({ service }, async ({ main }) => {
    const cells = (id) => [...main.querySelectorAll(`[data-session-team-card="${id}"] [data-session-face]`)]
      .map((face) => face.getBoundingClientRect());
    // Resize the same roster, not the viewport: a narrow panel on a desktop must work too.
    for (const width of [1120, 768, 390, 1120]) {
      main.style.width = `${width}px`;
      const full = cells(TEAM_BLACK);
      const short = cells(TEAM_WHITE);
      const across = full.filter((cell) => cell.top === full[0].top).length;
      if (width === 768) t.assert(across > 6 && across < 11, `tablet fits ${across} players`);
      else t.equal(across, width === 390 ? 6 : 11, `players across at ${width}px`);
      t.equal(short.length, 3);
      short.forEach((cell, i) => {
        t.equal(cell.left, full[i].left, `aligned column ${i + 1} at ${width}px`);
        t.equal(cell.width, full[i].width, "a short team does not stretch to fill the row");
      });
      t.assert(main.scrollWidth <= width, `no horizontal scroll at ${width}px`);
    }
  });
});

// ---- Signing up asks for a finished player profile (the club's rule of 2026-12-09) ----------------

// What the app hands the pages: where My identity is, and what the account's profile lacks.
// `state` is the answer, a function that makes it, or an error to fail with.
function sessionProfile(state, href = "#/identity?finish=1&returnTo=%23%2Fsessions") {
  const profile = { href, reads: 0,
    state: async () => { profile.reads += 1; if (state instanceof Error) throw state; return typeof state === "function" ? state() : state; } };
  return profile;
}
const sessionProfileNotice = (view) => view.main.querySelector("[data-session-profile-needed]");
const SESSION_PROFILE_FIVE = ["display_name", "avatar", "date_of_birth", "phone", "preferred_number"];

testAsync("[session page] an account whose profile lacks something gets what is missing and the way to My identity, in the place of its sign-up button", async (t) => {
  const profile = sessionProfile({ id: SESSION_TEST_ME.id, missing: ["date_of_birth", "phone"], leaguePhoto: false, photo: null });
  await withDetail({ profile }, async (view) => {
    t.equal(view.action("sign_up", SESSION_TEST_ME.id), null, "a button that would be refused is not drawn");
    const notice = sessionProfileNotice(view);
    t.equal(notice.querySelector("p").textContent, "To sign up, finish your player profile first. It still needs:");
    t.equal([...notice.querySelectorAll("li")].map((item) => `${item.dataset.sessionProfileMissing}=${item.textContent}`).join(" | "),
      "date_of_birth=Your date of birth | phone=A phone number");
    const go = notice.querySelector("[data-session-profile-go]");
    t.equal(go.textContent, "Complete my profile");
    t.equal(go.getAttribute("href"), profile.href);
    t.assert(notice.closest('[aria-labelledby="session-sign-up-title"]'), "it stands in the Sign-up part");
    t.equal(profile.reads, 1, "read once, before the page is drawn");
    t.equal(view.service.calls.signUp.length, 0);
    // A typed name is for someone else: its form is folded away, as for any account that has its player.
    t.assert(Boolean(sessionNameForm(view).closest("details[data-session-another]")), "the form for other names is folded away");
  });
  // A session with teams: no team can be joined either.
  await withDetail({ service: sessionTestService({ sessions: [withTeams(2, 1)] }), profile }, async (view) => {
    t.equal(view.main.querySelectorAll('[data-session-action="join_team"]').length, 0);
    t.assert(Boolean(sessionProfileNotice(view)));
  });
  // Someone else the account signs up keeps their button: the profile asked for is the person's own.
  await withDetail({ service: sessionTestService({ players: [SESSION_TEST_ME, SESSION_TEST_CHILD] }), profile }, async (view) => {
    t.equal(view.action("sign_up", SESSION_TEST_ME.id), null);
    t.assert(Boolean(view.action("sign_up", SESSION_TEST_CHILD.id)), "the child's button stays");
  });
});

testAsync("[session page] an account with no player profile is sent to create one: the profile is not made on this page", async (t) => {
  const profile = sessionProfile({ id: null, missing: SESSION_PROFILE_FIVE, leaguePhoto: false, photo: null });
  await withDetail({ service: sessionTestService({ players: [] }), profile }, async (view) => {
    const notice = sessionProfileNotice(view);
    t.equal(notice.querySelector("p").textContent, "To sign up, create your player profile first.");
    t.equal(notice.querySelector("ul"), null, "nothing is listed for a profile that does not exist");
    t.equal(notice.querySelector("[data-session-profile-go]").textContent, "Create my profile");
    t.equal(notice.querySelector("[data-session-profile-go]").getAttribute("href"), profile.href);
    t.assert(!view.text().includes("first add your player profile in My identity"), "said once, in one way");
    t.equal(view.main.querySelector('[data-session-name-form="member"]'), null, "no form that makes the profile from a name alone");
    t.equal(view.main.querySelector("[data-session-league]"), null);
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "name");
    t.assert(Boolean(sessionNameForm(view).closest("details[data-session-another]")), "a typed name is for someone else, and folded away");
  });
});

testAsync("[session page] a finished profile, a visitor, a read that fails and an odd answer are stopped by nothing", async (t) => {
  // Nothing missing: the one-tap button, and the sign-up goes through.
  const whole = sessionProfile({ id: SESSION_TEST_ME.id, missing: [], leaguePhoto: false, photo: null });
  await withDetail({ profile: whole }, async (view) => {
    t.equal(sessionProfileNotice(view), null);
    view.action("sign_up", SESSION_TEST_ME.id).click();
    await sessionTestSettle();
    t.equal(view.service.calls.signUp.length, 1);
  });
  // What the profile lacks could not be read: nobody is stopped by a failure.
  const failing = sessionProfile(new Error("offline"));
  await withDetail({ profile: failing }, async (view) => {
    t.equal(failing.reads, 1);
    t.equal(sessionProfileNotice(view), null);
    t.assert(Boolean(view.action("sign_up", SESSION_TEST_ME.id)));
  });
  // A visitor has no profile to finish: nothing is read, and their own name is asked for in the open.
  const visitor = sessionProfile({ id: null, missing: SESSION_PROFILE_FIVE });
  await withDetail({ service: sessionTestService({ players: [], signedIn: false }), profile: visitor }, async (view) => {
    t.equal(visitor.reads, 0);
    t.equal(sessionProfileNotice(view), null);
    t.equal(sessionNameForm(view).closest("details"), null);
    t.equal(sessionNameForm(view).querySelector("label").textContent, "Your name");
  });
  // An answer that is not a list of the five things lists nothing and stops nobody.
  for (const odd of [null, {}, { id: SESSION_TEST_ME.id, missing: "phone" }, { id: 7, missing: ["medical_notes", "<img src=x onerror=alert(1)>"] }]) {
    await withDetail({ profile: sessionProfile(odd) }, async (view) => {
      t.equal(sessionProfileNotice(view), null, JSON.stringify(odd));
      t.assert(Boolean(view.action("sign_up", SESSION_TEST_ME.id)), JSON.stringify(odd));
    });
  }
  // Without a way to My identity nothing is said either.
  await withDetail({ profile: { state: async () => ({ id: SESSION_TEST_ME.id, missing: ["phone"] }) } }, async (view) => {
    t.equal(sessionProfileNotice(view), null);
  });
});

testAsync("[session page] someone already on the list keeps their place and can leave it, whatever their profile lacks", async (t) => {
  const service = sessionTestService();
  await withDetail({ service }, async (view) => { view.action("sign_up", SESSION_TEST_ME.id).click(); await sessionTestSettle(); });
  await withDetail({ service, profile: sessionProfile({ id: SESSION_TEST_ME.id, missing: ["phone"] }) }, async (view) => {
    t.equal(sessionProfileNotice(view), null, "they are on the list: nothing is asked of them here");
    t.assert(sessionLine(view, SESSION_TEST_ME.id).includes("You're in"), sessionLine(view, SESSION_TEST_ME.id));
    t.assert(Boolean(view.action("cancel", SESSION_TEST_ME.id)), "leaving the list is still offered");
    sessionBar(view).button.click();
    view.action("cancel", SESSION_TEST_ME.id).click();
    typeReason(view).click();
    await sessionTestSettle();
    t.equal(service.calls.cancel.length, 1);
    t.assert(Boolean(sessionProfileNotice(view)), "off the list again, signing up asks for the profile");
    t.equal(view.action("sign_up", SESSION_TEST_ME.id), null);
  });
});

testAsync("[session page] at 360px the request for a profile fits, and its link is a full touch target", async (t) => {
  const profile = sessionProfile({ id: SESSION_TEST_ME.id, missing: ["avatar", "date_of_birth", "phone", "preferred_number"] });
  await withDetail({ profile }, async (view) => {
    view.main.style.width = "360px";
    t.assert(view.main.scrollWidth <= 360, `the page overflowed: ${view.main.scrollWidth}px`);
    t.equal(sessionProfileNotice(view).querySelectorAll("li").length, 4);
    const link = sessionProfileNotice(view).querySelector("a");
    t.assert(parseFloat(getComputedStyle(link).minHeight) >= 44, "the link is a full touch target");
    t.equal(getComputedStyle(link).color, "rgb(255, 255, 255)", "white words on the filled button");
    t.assert(getComputedStyle(link).backgroundColor !== "rgb(255, 255, 255)", "on a filled ground");
  });
});

testAsync("[sessions list] an account whose profile lacks something is told so once, above the list, and its rows have no sign-up button", async (t) => {
  const profile = sessionProfile({ id: SESSION_TEST_ME.id, missing: ["avatar"], leaguePhoto: false, photo: null });
  await withList({ profile }, async (view) => {
    t.assert(view.rows().length > 0, "the sessions are listed all the same");
    const notice = view.main.querySelector("[data-sessions-hint] [data-session-profile-needed]");
    t.equal([...notice.querySelectorAll("li")].map((item) => item.textContent).join(), "A picture");
    t.equal(notice.querySelector("[data-session-profile-go]").getAttribute("href"), profile.href);
    t.equal(view.main.querySelectorAll("[data-session-profile-needed]").length, 1, "said once, not on every row");
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
    t.equal(profile.reads, 1);
  });
  // No profile at all: sent to create one, and no row offers to sign up.
  await withList({ service: sessionTestService({ players: [] }), profile: sessionProfile({ id: null, missing: SESSION_PROFILE_FIVE }) }, async (view) => {
    t.equal(view.main.querySelector("[data-session-profile-go]").textContent, "Create my profile");
    t.equal(view.main.querySelector("[data-session-go]"), null);
    t.assert(!view.text().includes("first add your player profile in My identity"), view.text());
  });
  // A finished profile: one tap, as before.
  await withList({ profile: sessionProfile({ id: SESSION_TEST_ME.id, missing: [] }) }, async (view) => {
    t.equal(view.main.querySelector("[data-session-profile-needed]"), null);
    t.equal(view.action("sign_up").textContent, "Sign up");
  });
  // A visitor is asked for nothing: each open session has its way in.
  const visitor = sessionProfile({ id: null, missing: SESSION_PROFILE_FIVE });
  await withList({ service: sessionTestService({ players: [], signedIn: false }), profile: visitor }, async (view) => {
    t.equal(visitor.reads, 0);
    t.equal(view.main.querySelector("[data-session-profile-needed]"), null);
    t.assert(Boolean(view.rows()[0].querySelector("[data-session-go]")));
  });
  // A read that fails stops nobody.
  await withList({ profile: sessionProfile(new Error("offline")) }, async (view) => {
    t.equal(view.main.querySelector("[data-session-profile-needed]"), null);
    t.assert(Boolean(view.action("sign_up")));
  });
});

// The club's own lists are for registered players (the admins' rules of 2026-12-09): whoever
// collects the money keeps the list. A name without an account is for another club's team.
const LISTS = { accountLists: true, signInHref: "#/sign-in?returnTo=here", registerHref: "#/sign-in?returnTo=here&tab=register" };
const TEAM_VISITORS = sessionTestId(803);
const withVisitors = (black = 9, visitors = 5, extra = {}) => sessionTestSummary(1, { capacity: 22, places_taken: black + visitors,
  teams: [{ id: TEAM_BLACK, name: "Black", capacity: 11, taken: black, outside: false },
    { id: TEAM_VISITORS, name: "Visitors", capacity: 11, taken: visitors, outside: true }], ...extra });
const GUEST_ONE = { id: sessionTestId(960), display_name: "Guest One", is_self: false, can_sign_up: true, by_name: true };
const words = (element) => element.textContent.replace(/\s+/g, " ").trim();
// What a player's line offers: each row of its choice of a team, by what the one button says once that row is chosen;
// then the line's own buttons and links. The button that confirms a choice is the rows' own, and is not listed again.
const lineButtons = (view, player) => {
  const line = view.main.querySelector(`[data-player-line="${player}"]`);
  return [...line.querySelectorAll("input[data-session-choice]")].map((row) => row.dataset.sessionChoiceSays)
    .concat([...line.querySelectorAll("button:not([data-session-confirm]), a.app-button")].map((button) => button.textContent.trim())).join("|");
};

testAsync("[session page] a list of the club's own is for registered players: a visitor gets no name form, and the two ways to an account", async (t) => {
  const training = () => sessionTestService({ sessions: [sessionTestSummary(1, { game_type: "training", title: "Invented training" })], players: [], signedIn: false });
  await withDetail({ service: training(), ...LISTS }, async (view) => {
    t.equal(sessionNameForm(view), null, "no form for a typed name");
    const told = view.main.querySelector("[data-session-account-needed]");
    t.equal(words(told), "This list is for registered players. Sign in or create an account to sign up.");
    t.equal([...told.querySelectorAll("a")].map((link) => link.getAttribute("href")).join("|"),
      "#/sign-in?returnTo=here|#/sign-in?returnTo=here&tab=register", "to sign in, and to the Register tab; both lead back");
    t.equal(view.main.querySelector("[data-session-sign-in]"), null, "said once");
    t.equal(view.main.querySelector("[data-session-names-full]"), null);
  });
  // Without a way to create an account on the sign-in page, one link.
  await withDetail({ service: training(), accountLists: true, signInHref: "#/sign-in?returnTo=here" }, async (view) => {
    t.equal(words(view.main.querySelector("[data-session-account-needed]")), "This list is for registered players. Sign in to sign up.");
    t.equal(view.main.querySelector("[data-session-register]"), null);
  });
  // A pickup whose teams are all the club's own is such a list too, and so is a full one with a waitlist.
  for (const session of [withTeams(9, 5), withTeams(11, 11)]) {
    await withDetail({ service: sessionTestService({ sessions: [session], players: [], signedIn: false }), ...LISTS }, async (view) => {
      t.equal(sessionNameForm(view), null);
      t.assert(Boolean(view.main.querySelector("[data-session-account-needed]")), "the page says who the list is for");
    });
  }
  // With the rule off the page is as it was: the form, and the old line about an account.
  await withDetail({ service: training(), signInHref: "#/sign-in?returnTo=here" }, async (view) => {
    t.assert(Boolean(sessionNameForm(view)), "a typed name joins any list");
    t.equal(words(view.main.querySelector("[data-session-sign-in]")), "Sign in");
    t.equal(view.main.querySelector("[data-session-account-needed]"), null);
  });
});

testAsync("[session page] where another club has a team, a name without an account joins that team and no other", async (t) => {
  const service = sessionTestService({ sessions: [withVisitors(9, 5)], players: [], signedIn: false });
  await withDetail({ service, ...LISTS }, async (view) => {
    t.equal([...view.main.querySelectorAll("[data-name-team]")].map((button) => `${button.dataset.nameTeam}:${button.textContent}`).join("|"),
      `${TEAM_VISITORS}:Confirm spot: Visitors`, "the form offers another club's team only");
    t.equal(view.main.querySelector("[data-session-names-note]").textContent,
      "Use this browser on this device to manage the name. Organisers can also remove it.");
    t.equal(words(view.main.querySelector("[data-session-sign-in]")),
      "CalBlue's own teams are for registered players. Sign in or create an account to join one.");
    t.equal([...view.main.querySelectorAll("[data-session-sign-in] a")].map((link) => link.getAttribute("href")).join("|"),
      "#/sign-in?returnTo=here|#/sign-in?returnTo=here&tab=register");
    t.equal(view.main.querySelector("[data-session-account-needed]"), null);
    sessionNameForm(view).elements.namedItem("name").value = "Guest One";
    await sessionAct(view, `[data-name-team="${TEAM_VISITORS}"]`);
    t.equal(service.calls.signUpByName.length, 1);
    t.equal(service.calls.signUpByName[0][1].team, TEAM_VISITORS);
    // The name's own line: where it stands, and how to take it off. No way to move it to the club's team.
    const guest = service.players.find((player) => player.by_name);
    t.equal(sessionLine(view, guest.id).startsWith("Guest One is in: Visitors."), true, sessionLine(view, guest.id));
    t.equal(lineButtons(view, guest.id), "Cancel Guest One's place");
  });
});

testAsync("[session page] other clubs' teams with no place left: no name form, and the page says so; a full session's waitlist is still open to a name", async (t) => {
  // Visitors is full; Black, the club's own, has room: nothing to offer a typed name.
  await withDetail({ service: sessionTestService({ sessions: [withVisitors(9, 11)], players: [], signedIn: false }), ...LISTS }, async (view) => {
    t.equal(sessionNameForm(view), null);
    t.equal(view.main.querySelector("[data-session-eligibility] [data-session-outside]").textContent, "Outside teams full");
    t.assert(Boolean(view.main.querySelector("[data-session-sign-in]")), "and the way to the club's own teams");
  });
  // The whole session is full, with a waitlist: a name may wait, for a place in another club's team.
  const full = sessionTestService({ sessions: [withVisitors(11, 11)], players: [], signedIn: false });
  await withDetail({ service: full, ...LISTS }, async (view) => {
    t.assert(Boolean(sessionNameForm(view)));
    t.equal(sessionNameForm(view).querySelector('button[type="submit"]').textContent, "Join the waitlist");
    t.equal(view.main.querySelectorAll("[data-name-team]").length, 0);
    t.equal(view.main.querySelector("[data-session-names-full]"), null);
  });
  // An account is told nothing of this: it signs up with its own lines.
  await withDetail({ service: sessionTestService({ sessions: [withVisitors(9, 11)] }), ...LISTS }, async (view) => {
    t.equal(view.main.querySelector("[data-session-names-full]"), null);
    t.equal(view.main.querySelector("[data-session-sign-in]"), null);
    t.equal(view.main.querySelector("[data-session-account-needed]"), null);
  });
});

testAsync("[session page] a name this phone remembers: no sign-up on a list of the club's own, and only another club's team where there is one", async (t) => {
  const remembered = (session) => sessionTestService({ sessions: [session], players: [GUEST_ONE], signedIn: false });
  await withDetail({ service: remembered(sessionTestSummary(1, { game_type: "training", title: "Invented training" })), ...LISTS }, async (view) => {
    t.equal(view.main.querySelector(`[data-player-line="${GUEST_ONE.id}"]`), null, "a line with nothing to say and no button is not drawn");
    t.equal(view.action("sign_up", GUEST_ONE.id), null);
  });
  await withDetail({ service: remembered(withVisitors(9, 5)), ...LISTS }, async (view) => {
    t.equal(lineButtons(view, GUEST_ONE.id), "Confirm spot for Guest One: Visitors");
  });
  // Another club's team is full and the club's own has room: no button for the name.
  await withDetail({ service: remembered(withVisitors(9, 11)), ...LISTS }, async (view) => {
    t.equal(view.main.querySelector(`[data-player-line="${GUEST_ONE.id}"]`), null);
  });
  // A full session with a waitlist: the name may wait where another club has a team, and not elsewhere.
  await withDetail({ service: remembered(withVisitors(11, 11)), ...LISTS }, async (view) => {
    t.equal(lineButtons(view, GUEST_ONE.id), "Add Guest One to the waitlist");
  });
  await withDetail({ service: remembered(withTeams(11, 11)), ...LISTS }, async (view) => {
    t.equal(view.main.querySelector(`[data-player-line="${GUEST_ONE.id}"]`), null);
  });
  // A name that is on a list of the club's own already stays, and can be taken off.
  const kept = remembered(sessionTestSummary(1, { game_type: "training", title: "Invented training" }));
  kept.signUps.get(sessionTestId(1)).push({ player_id: GUEST_ONE.id, display_name: GUEST_ONE.display_name, status: "registered",
    waitlist_position: null, team_id: null, attendance: "unknown" });
  await withDetail({ service: kept, ...LISTS }, async (view) => {
    t.equal(sessionLine(view, GUEST_ONE.id).startsWith("Guest One is in."), true, sessionLine(view, GUEST_ONE.id));
    t.equal(lineButtons(view, GUEST_ONE.id), "Cancel Guest One's place");
  });
  // With the rule off, both teams, as before.
  await withDetail({ service: remembered(withVisitors(9, 5)) }, async (view) => {
    t.equal(lineButtons(view, GUEST_ONE.id), "Confirm spot for Guest One: Black|Confirm spot for Guest One: Visitors");
  });
});

testAsync("[session page] an account joins any team, and its form for other names offers another club's team only", async (t) => {
  const done = sessionProfile({ id: SESSION_TEST_ME.id, missing: [], leaguePhoto: false, photo: null });
  await withDetail({ service: sessionTestService({ sessions: [withVisitors(9, 5)] }), ...LISTS, profile: done }, async (view) => {
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Confirm spot: Black|Confirm spot: Visitors", "an account joins the club's own team or another club's");
    const fold = view.main.querySelector("details[data-session-another]");
    t.equal(fold.querySelector("summary").textContent, "Add another name");
    t.equal([...fold.querySelectorAll("[data-name-team]")].map((button) => button.textContent).join("|"), "Confirm spot: Visitors");
    t.assert(Boolean(fold.querySelector("[data-session-names-note]")));
  });
  // On a list of the club's own there is nobody to add by name.
  await withDetail({ service: sessionTestService({ sessions: [withTeams(9, 5)] }), ...LISTS, profile: done }, async (view) => {
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Confirm spot: Black|Confirm spot: White");
    t.equal(view.main.querySelector("details[data-session-another]"), null);
    t.equal(sessionNameForm(view), null);
  });
});

testAsync("[session page] a session that is not open for sign-up keeps its old line for a visitor", async (t) => {
  const closed = sessionTestService({ sessions: [sessionTestSummary(1, { sign_up_open: false })], players: [], signedIn: false });
  await withDetail({ service: closed, ...LISTS }, async (view) => {
    t.equal(sessionNameForm(view), null);
    t.equal(words(view.main.querySelector("[data-session-sign-in]")), "Have an account? Sign in to sign up with it.");
    t.equal(view.main.querySelector("[data-session-account-needed]"), null);
  });
  // A session whose teams are all other clubs' has no list of the club's own to speak of.
  const visiting = sessionTestSummary(1, { capacity: 11, places_taken: 3, teams: [{ id: TEAM_VISITORS, name: "Visitors", capacity: 11, taken: 3, outside: true }] });
  await withDetail({ service: sessionTestService({ sessions: [visiting], players: [], signedIn: false }), ...LISTS }, async (view) => {
    t.equal([...view.main.querySelectorAll("[data-name-team]")].map((button) => button.textContent).join("|"), "Confirm spot: Visitors");
    t.equal(words(view.main.querySelector("[data-session-sign-in]")), "Sign in or create an account");
  });
});

testAsync("[session page] at 360px the sentence about registered players fits, and its links can be tapped", async (t) => {
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { game_type: "training", title: "Invented training" })], players: [], signedIn: false });
  await withDetail({ service, ...LISTS }, async (view) => {
    view.main.style.width = "360px";
    t.assert(view.main.scrollWidth <= 360, `the page overflowed: ${view.main.scrollWidth}px`);
    // The sentence is in the sign-up's sheet, which a visitor opens to sign up. The sheet is as wide as the screen:
    // here it is held to a phone's 360 px, as the page is.
    view.main.querySelector("[data-session-sheet-open]").click();
    const sheet = view.main.querySelector("[data-session-sheet]");
    sheet.style.maxWidth = "360px";
    t.assert(Math.round(sheet.getBoundingClientRect().width) === 360 && sheet.scrollWidth <= 360, `the sheet is ${sheet.getBoundingClientRect().width}px wide and holds ${sheet.scrollWidth}px`);
    const told = view.main.querySelector("[data-session-account-needed]");
    t.assert(told.getBoundingClientRect().width > 0 && told.getBoundingClientRect().width <= 360, "the sentence stays inside the sheet");
    for (const link of told.querySelectorAll("a")) t.assert(link.getBoundingClientRect().height > 0 && link.getBoundingClientRect().width > 0, link.textContent);
  });
});

testAsync("[sessions list] a name this phone remembers has no one-tap sign-up on a list of the club's own", async (t) => {
  const sessions = () => [sessionTestSummary(1, { game_type: "training", title: "Invented training" }),
    { ...withVisitors(9, 5), id: sessionTestId(2), title: "Invented pickup 2", start_time: "2030-06-16T16:00:00+00:00", game_date: "2030-06-16" }];
  await withList({ service: sessionTestService({ sessions: sessions(), players: [GUEST_ONE], signedIn: false }), accountLists: true }, async (view) => {
    const [training, pickup] = view.rows();
    t.equal(training.querySelector("[data-session-action]"), null, "no button that signs the name up for the training");
    t.equal(training.querySelector(`[data-player-line="${GUEST_ONE.id}"]`), null);
    t.equal(pickup.querySelector(`[data-player-line="${GUEST_ONE.id}"] a.app-button`).textContent, "Choose a team", "where another club has a team, the page is the way");
  });
  // With the rule off, one tap signs the name up for the training.
  await withList({ service: sessionTestService({ sessions: sessions(), players: [GUEST_ONE], signedIn: false }) }, async (view) => {
    t.equal(view.rows()[0].querySelector('[data-session-action="sign_up"]').textContent, "Sign up Guest One");
  });
});

testAsync("[session page] a game's opponent has a line of its own, and an address typed for the session stands in the place of the venue's", async (t) => {
  const names = (view) => [...view.main.querySelectorAll("[data-session-facts] dt")].map((name) => name.textContent).join(" | ");
  const game = sessionTestSummary(1, { game_type: "friendly", title: "Invented game", opponent: "Invented Rovers", address: "12 Invented Road" });
  await withDetail({ service: sessionTestService({ sessions: [game], players: [], signedIn: false }) }, async (view) => {
    t.equal(names(view), "When | Be there | Kick-off | Ends | Opponent | Where | Address | Kit | Fee");
    const opponent = view.main.querySelector("[data-session-opponent]");
    t.equal(opponent.textContent, "Invented Rovers");
    t.equal(opponent.getAttribute("translate"), "no", "what an organiser typed is never translated");
    const address = view.main.querySelector("[data-session-address]");
    t.equal(address.textContent, "12 Invented Road", "the typed address, not the saved venue's");
    t.equal(address.getAttribute("translate"), "no");
    t.equal(view.main.querySelectorAll("[data-session-address]").length, 1, "one address");
  });
  // A typed address on a session with no saved venue; and neither: the saved venue's address, as before.
  const bare = sessionTestSummary(1, { venue: null, address: "7 Invented Road" });
  await withDetail({ service: sessionTestService({ sessions: [bare], players: [], signedIn: false }) }, async (view) => {
    t.equal(view.main.querySelector("[data-session-address]").textContent, "7 Invented Road");
    const map = view.main.querySelector("[data-session-map]");
    t.equal(map.getAttribute("href"), "https://www.google.com/maps/search/?api=1&query=7%20Invented%20Road");
    t.equal(map.getAttribute("rel"), "noopener noreferrer");
    t.equal(view.main.querySelector("[data-session-opponent]"), null, "no opponent, no line");
  });
  await withDetail({ service: sessionTestService({ sessions: [sessionTestSummary(1)], players: [], signedIn: false }) }, async (view) => {
    t.equal(names(view), "When | Be there | Kick-off | Ends | Where | Address | Kit | Fee");
    t.equal(view.main.querySelector("[data-session-address]").textContent, "1 Invented Road");
  });
});

testAsync("[session page] a web address typed as the address or in the notes is a link that can be tapped; everything else stays text", async (t) => {
  const map = "https://maps.example.invalid/abc123";
  // A map link pasted as the session's address, and the same link in its notes.
  const linked = sessionTestSummary(1, { game_type: "friendly", title: "Invented game", address: map, notes: `Bring both shirts. ${map}` });
  await withDetail({ service: sessionTestService({ sessions: [linked], players: [], signedIn: false }) }, async (view) => {
    const address = view.main.querySelector("[data-session-address]");
    t.equal(address.textContent, map, "the address reads as it was typed");
    const link = address.querySelector("a");
    t.equal(link.getAttribute("href"), map);
    t.equal(link.textContent, map);
    t.equal(link.getAttribute("rel"), "noopener noreferrer");
    t.equal(link.getAttribute("translate"), "no", "a web address is never translated");
    t.equal(link.getAttribute("target"), null, "it opens the way the map link beside the place does");
    const notes = view.main.querySelector(".app-sessions-notes");
    t.equal(notes.textContent, `Bring both shirts. ${map}`, "the notes read as they were typed");
    t.equal([...notes.querySelectorAll("a")].map((item) => `${item.getAttribute("href")} ${item.getAttribute("translate")}`).join(), `${map} no`);
    t.equal(view.main.querySelectorAll("[data-session-link]").length, 2);
  });
  // Words around an address stay words, and what ends the sentence is outside the link.
  const mixed = sessionTestSummary(1, { address: `Gate B (${map}), <b>north</b> side` });
  await withDetail({ service: sessionTestService({ sessions: [mixed], players: [], signedIn: false }) }, async (view) => {
    const address = view.main.querySelector("[data-session-address]");
    t.equal(address.textContent, `Gate B (${map}), <b>north</b> side`);
    t.equal([...address.querySelectorAll("a")].map((item) => item.getAttribute("href")).join(), map);
    t.equal(address.querySelector("b"), null, "markup that was typed is shown as text");
    t.equal(address.childNodes.length, 3, "text, the link, text");
  });
  // An address in words, and things that only look like a link, are text as before.
  for (const text of ["12 Invented Road", "javascript:alert(1)", "maps.example.invalid/abc", "https://localhost/a"]) {
    const plain = sessionTestSummary(1, { address: text, notes: null });
    await withDetail({ service: sessionTestService({ sessions: [plain], players: [], signedIn: false }) }, async (view) => {
      t.equal(view.main.querySelector("[data-session-address]").textContent, text);
      t.equal(view.main.querySelector("[data-session-link]"), null, text);
      t.equal(view.main.querySelector(".app-sessions-notes"), null, "no notes, no paragraph");
    });
  }
});

// A full team has its own waitlist (migration 0024, the owner's ask of 2026-12-12): a team with no
// place is a line to wait in. Each other club's team has its own; the club's own teams share one.
const WAITING = { ...LISTS, teamWaiting: true };
const TEAM_REDS = sessionTestId(804);
// Black and White are the club's own; Visitors and Reds are other clubs'. Eleven places each.
const fourTeams = (black, white, visitors, reds, extra = {}) => sessionTestSummary(1, { capacity: 44, places_taken: black + white + visitors + reds,
  teams: [{ id: TEAM_BLACK, name: "Black", capacity: 11, taken: black, outside: false },
    { id: TEAM_WHITE, name: "White", capacity: 11, taken: white, outside: false },
    { id: TEAM_VISITORS, name: "Visitors", capacity: 11, taken: visitors, outside: true },
    { id: TEAM_REDS, name: "Reds", capacity: 11, taken: reds, outside: true }], ...extra });
const waitAnswer = (number) => async (_id, playerOrName, { team } = {}) => ({ playerId: typeof playerOrName === "string" ? playerOrName : sessionTestId(961),
  status: "waitlisted", waitlistPosition: number, teamId: null, lateCancel: false, waitingTeamId: team ?? playerOrName?.team });
const waiter = (service, values) => service.signUps.get(sessionTestId(1)).push({ player_id: SESSION_TEST_ME.id, display_name: "Sam Example",
  attendance: "unknown", team_id: null, status: "waitlisted", waitlist_position: 2, ...values });

testAsync("[session page] a full team of another club is a line to wait in: a name is offered the teams with a place, and the lines of the full ones", async (t) => {
  // Visitors is full; Reds has a place, and so have the club's own teams.
  const service = sessionTestService({ sessions: [fourTeams(9, 5, 11, 4)], players: [], signedIn: false }, { signUpByName: waitAnswer(3) });
  await withDetail({ service, ...WAITING }, async (view) => {
    t.equal(nameOffers(view), "Confirm spot: Reds|Confirm waitlist: Visitors (a line)");
    t.equal([...sessionNameForm(view).querySelectorAll("label.app-sessions-choice")].map(words).join("|"),
      "Reds 4/11 7 places left|Visitors 11/11 0 waiting Full: wait for a place", "a team with a place says how full it is; a full one, that it is a line");
    // One button under the rows. It waits for a row to be chosen, and then says what that row is.
    const confirm = sessionNameForm(view).querySelector("[data-session-confirm]");
    t.equal(`${confirm.textContent}|${confirm.disabled}|${confirm.dataset.nameTeam}`, "Choose a team first|true|");
    t.equal(view.main.querySelector("[data-name-wait]"), null);
    sessionChoose(view, TEAM_VISITORS, "[data-session-name-form]");
    t.equal(`${confirm.textContent}|${confirm.disabled}|${confirm.dataset.nameTeam}|${confirm.dataset.nameWait}`,
      `Confirm waitlist: Visitors|false|${TEAM_VISITORS}|${TEAM_VISITORS}`);
    t.equal(view.main.querySelector("[data-session-wait-note]").textContent, "A team that is full has its own waitlist. CalBlue's own teams share one.");
    sessionNameForm(view).elements.namedItem("name").value = "Guest One";
    await sessionAct(view, "[data-name-wait]");
    t.equal(service.calls.signUpByName.length, 1);
    t.equal(service.calls.signUpByName[0][1].team, TEAM_VISITORS, "waiting is asked for as joining the team is");
    t.equal(view.status().textContent, "No place in Visitors right now. Guest One is number 3 on the waitlist, and moves in automatically if a place opens there.");
  });
  // Both of the other clubs' teams are full while the club's own have room: the page offers the two lines
  // where it used to say that the teams are full.
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(9, 5, 11, 11)], players: [], signedIn: false }), ...WAITING }, async (view) => {
    t.equal(nameOffers(view), "Confirm waitlist: Visitors (a line)|Confirm waitlist: Reds (a line)");
    t.equal([...sessionNameForm(view).querySelectorAll("input[data-session-choice]")].map((row) => row.dataset.sessionChoice).join("|"), "wait|wait",
      "with no place for a name anywhere, both rows are lines to wait in");
    t.equal(view.main.querySelector("[data-session-names-full]"), null);
    t.assert(Boolean(view.main.querySelector("[data-session-sign-in]")), "and still the way to the club's own teams");
  });
  // Every place of the session taken: the same two lines, and no plain "Join the waitlist".
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(11, 11, 11, 11)], players: [], signedIn: false }), ...WAITING }, async (view) => {
    t.equal(nameOffers(view), "Confirm waitlist: Visitors (a line)|Confirm waitlist: Reds (a line)");
    t.equal(sessionNameForm(view).querySelector('button[type="submit"]'), null);
  });
  // One line on offer: Enter in the field asks for it.
  const single = sessionTestService({ sessions: [withVisitors(9, 11)], players: [], signedIn: false }, { signUpByName: waitAnswer(1) });
  await withDetail({ service: single, ...WAITING }, async (view) => {
    t.equal(nameOffers(view), "Confirm waitlist: Visitors (a line)");
    t.equal(view.main.querySelector("[data-session-wait-note]").textContent, "A team that is full has its own waitlist.");
    sessionSubmitName(view, "Guest One");
    await sessionTestSettle();
    t.equal(single.calls.signUpByName[0][1].team, TEAM_VISITORS);
  });
  // A session that keeps no waitlist has no line: nothing to offer a name, as before.
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(9, 5, 11, 11, { waitlist_enabled: false })], players: [], signedIn: false }),
    ...WAITING }, async (view) => {
    t.equal(sessionNameForm(view), null);
    t.equal(view.main.querySelector("[data-session-eligibility] [data-session-outside]").textContent, "Outside teams full");
    t.equal(view.main.querySelector("[data-session-wait-note]"), null);
  });
});

testAsync("[session page] an account waits for the club's own teams as one line, and only when neither has a place", async (t) => {
  // Black is full and White has a place: an account joins White; the full team of another club is a line.
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(11, 5, 11, 4)] }), ...WAITING }, async (view) => {
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Confirm spot: White|Confirm spot: Reds|Confirm waitlist: Visitors");
    t.equal(lineRows(view, SESSION_TEST_ME.id), "White 5/11 6 places left|Reds 4/11 7 places left|Visitors 11/11 0 waiting Full: wait for a place");
  });
  // Both of the club's own are full: one line for the two, named by both, and asked for by the first.
  const service = sessionTestService({ sessions: [fourTeams(11, 11, 11, 4)] }, { signUp: waitAnswer(2) });
  await withDetail({ service, ...WAITING }, async (view) => {
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Confirm spot: Reds|Confirm waitlist: Black / White|Confirm waitlist: Visitors");
    t.equal(view.main.querySelector("[data-session-wait]"), null, "no line is asked for before its row is chosen");
    sessionChoose(view, TEAM_BLACK);
    t.equal(view.main.querySelector(`[data-session-wait="${TEAM_BLACK}"]`).dataset.teamId, TEAM_BLACK);
    await sessionAct(view, `[data-session-wait="${TEAM_BLACK}"]`);
    t.equal(service.calls.signUp.length, 1);
    t.equal(service.calls.signUp[0][2].team, TEAM_BLACK);
    t.equal(view.status().textContent, "No place in Black / White right now. You're number 2 on the waitlist, and you move in automatically if a place opens there.");
  });
  // Every place taken: the three lines, each a filled button, and no plain "Join the waitlist".
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(11, 11, 11, 11)] }), ...WAITING }, async (view) => {
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Confirm waitlist: Black / White|Confirm waitlist: Visitors|Confirm waitlist: Reds");
    t.equal(view.action("join_waitlist"), null);
    t.equal([...view.main.querySelectorAll(`[data-player-line="${SESSION_TEST_ME.id}"] input[data-session-choice]`)]
      .map((row) => row.dataset.sessionChoice).join("|"), "wait|wait|wait");
  });
  // A pickup of the club's own teams alone: one line when both are full, and no note about other clubs.
  await withDetail({ service: sessionTestService({ sessions: [withTeams(11, 11)] }), ...WAITING }, async (view) => {
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Confirm waitlist: Black / White");
    t.equal(view.main.querySelector("[data-session-wait-note]"), null);
  });
  // On the list a session with teams sends the player to its page to choose, also when it is full.
  await withList({ service: sessionTestService({ sessions: [fourTeams(11, 11, 11, 11)] }), ...WAITING }, async (view) => {
    t.equal(view.action("join_waitlist"), null);
    t.equal(view.rows()[0].querySelector("a.app-button").textContent, "Choose a team");
  });
});

testAsync("[session page] a waiter is told which line they stand in, and is offered the teams that have a place", async (t) => {
  const visitors = sessionTestService({ sessions: [fourTeams(11, 11, 11, 4, { waiting: 3 })] });
  waiter(visitors, { waiting_team_id: TEAM_VISITORS });
  await withDetail({ service: visitors, ...WAITING }, async (view) => {
    t.equal(sessionLine(view, SESSION_TEST_ME.id).startsWith("You're number 2 on the waitlist for Visitors. If a place opens you move in automatically."), true,
      sessionLine(view, SESSION_TEST_ME.id));
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Leave the waitlist|Join Reds");
    t.equal(view.main.querySelector(`[data-player-line="${SESSION_TEST_ME.id}"] [data-team-id="${TEAM_REDS}"]`).classList.contains("app-sessions-primary"), false,
      "joining another team is a quiet button beside leaving");
  });
  // The list says it too.
  await withList({ service: visitors, ...WAITING }, async (view) => {
    t.assert(words(view.rows()[0]).includes("You're number 2 on the waitlist for Visitors."), words(view.rows()[0]));
  });
  // In the line of the club's own teams: named by both.
  const own = sessionTestService({ sessions: [fourTeams(11, 11, 11, 11, { waiting: 3 })] });
  waiter(own, { waiting_team_id: TEAM_WHITE });
  await withDetail({ service: own, ...WAITING }, async (view) => {
    t.equal(sessionLine(view, SESSION_TEST_ME.id).startsWith("You're number 2 on the waitlist for Black / White. If a place opens you move in automatically."), true,
      sessionLine(view, SESSION_TEST_ME.id));
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Leave the waitlist");
  });
  // A waiter without a team (a sign-up from before the migration): the sentence it was.
  const plain = sessionTestService({ sessions: [fourTeams(11, 11, 11, 11, { waiting: 3 })] });
  waiter(plain, {});
  await withDetail({ service: plain, ...WAITING }, async (view) => {
    t.equal(sessionLine(view, SESSION_TEST_ME.id).startsWith("You're number 2 on the waitlist. If a place opens you move in automatically."), true,
      sessionLine(view, SESSION_TEST_ME.id));
  });
  // A name this phone remembers may wait for another club's full team, and for no team of the club's own.
  const named = sessionTestService({ sessions: [fourTeams(11, 11, 11, 4)], players: [GUEST_ONE], signedIn: false });
  await withDetail({ service: named, ...WAITING }, async (view) => {
    t.equal(lineButtons(view, GUEST_ONE.id), "Confirm spot for Guest One: Reds|Confirm waitlist for Guest One: Visitors");
  });
});

testAsync("[sessions list] filtering affects this page only and resets on the next page", async (t) => {
  const sessions = Array.from({ length: 21 }, (_, i) => sessionTestSummary(i + 1, { game_type: i === 4 ? "training" : "pickup" }));
  const service = sessionTestService({ sessions });
  await withList({ service }, async (view) => {
    const filter = view.main.querySelector("[data-sessions-filter]");
    const button = (type) => filter.querySelector(`[data-sessions-type="${type}"]`);
    t.assert(!filter.hidden && filter.textContent.includes("this page only"));
    t.equal(button("friendly"), null);
    button("training").click();
    t.equal(view.rows().length, 1);
    t.equal(view.rows()[0].dataset.sessionRow, sessions[4].id);
    t.equal(button("training").getAttribute("aria-pressed"), "true");
    t.equal(document.activeElement, button("training"));
    t.equal(service.calls.list.length, 1);
    view.action("sign_up").click(); await sessionTestSettle();
    t.equal(service.calls.signUp[0][0], sessions[4].id);
    t.equal(view.rows().length, 1, "same-page reload retains the filter");
    button("").click();
    t.equal(view.rows().length, 20);
    button("training").click();
    view.page("next").click(); await sessionTestSettle();
    t.equal(view.rows()[0].dataset.sessionRow, sessions[20].id);
    t.assert(filter.hidden && view.page("next").hidden && !view.page("previous").hidden);
    view.page("previous").click(); await sessionTestSettle();
    t.equal(button("").getAttribute("aria-pressed"), "true");
    t.equal(view.rows().length, 20);
  });
});

testAsync("[sessions list] the date tile and time cross a year in the venue zone, not UTC", async (t) => {
  const sessions = [sessionTestSummary(1, { start_time: "2031-01-01T07:30:00Z" }),
    sessionTestSummary(2, { start_time: "2031-01-01T08:00:00Z" })];
  await withList({ service: sessionTestService({ sessions }) }, async (view) => {
    t.equal([...view.main.querySelectorAll(".app-sessions-month")].map(words).join("|"), "Dec 2030|Jan 2031");
    t.equal(view.rows().map((row) => words(row.querySelector(".app-sessions-tile b"))).join("|"), "31|1");
    t.equal(view.rows().map((row) => words(row.querySelector(".app-sessions-top time")).slice(0, 5)).join("|"), "23:30|00:00");
  });
});

testAsync("[sessions list] visitors see only actionable outside places, independently of total attendance", async (t) => {
  const sessions = [fourTeams(9, 7, 11, 8), fourTeams(9, 7, 11, 11), fourTeams(9, 7, 11, 11, { waitlist_enabled: false }),
    sessionTestSummary(4, { game_type: "friendly" }), sessionTestSummary(5, { sign_up_open: false })]
    .map((session, i) => ({ ...session, id: sessionTestId(i + 1) }));
  const service = sessionTestService({ sessions, signedIn: false, players: [] });
  await withList({ service, ...WAITING }, async (view) => {
    const [mixed, queue, full, club, closed] = view.rows();
    t.equal(words(mixed.querySelector("[data-session-access]")), "Outside teams: no login needed");
    t.assert(words(mixed).includes("35 of 44 places taken"));
    t.equal(words(mixed.querySelector("[data-session-outside]")), "3 outside spots left");
    t.equal(words(queue.querySelector("[data-session-outside]")), "Outside teams: waitlist only");
    t.equal(words(full.querySelector("[data-session-outside]")), "Outside teams full");
    t.equal(words(club.querySelector("[data-session-access]")), "Sign in required");
    t.equal(club.querySelector("[data-session-outside]"), null);
    t.equal(closed.querySelector("[data-session-access], [data-session-go]"), null);
    t.equal([mixed, queue, full, club].map((row) => words(row.querySelector("[data-session-go]"))).join("|"),
      "Choose a team|Join the waitlist|View details|View details");
    t.equal(view.main.querySelector("[data-session-action]"), null);
    view.main.style.width = "320px";
    t.assert(view.main.scrollWidth <= 320);
  });
});

testAsync("[session page] a count moves focus to that team and a tap reveals the full name without a route change", async (t) => {
  const name = "Invented Player With A Very Long Name";
  const attendees = [{ display_name: name, chinese_name: "很长很长的名字", team_id: TEAM_WHITE, jersey_number: 12 }];
  const service = sessionTestService({ sessions: [withTeams(0, 1)], attendees });
  await withDetail({ service }, async (view) => {
    view.main.style.width = "320px";
    const before = location.hash;
    const jump = view.main.querySelector(`[data-session-jump="${TEAM_WHITE}"]`);
    t.assert(jump.getBoundingClientRect().height >= 44 && !jump.closest('[aria-hidden="true"]'));
    jump.click();
    const heading = view.main.querySelector(`[data-session-team="${TEAM_WHITE}"]`);
    t.equal(document.activeElement, heading);
    t.equal(jump.getAttribute("aria-controls"), heading.id);
    t.equal(location.hash, before);
    const face = view.main.querySelector("[data-session-face]");
    const label = face.querySelector(".app-sessions-face-name");
    const reduced = label.getBoundingClientRect().height;
    face.click();
    t.equal(face.getAttribute("aria-expanded"), "true");
    t.assert(label.textContent.includes(name) && label.getBoundingClientRect().height > reduced);
    t.assert(label.scrollHeight <= label.clientHeight + 1);
    t.assert(view.main.scrollWidth <= 320);
    face.click();
    t.equal(label.getBoundingClientRect().height, reduced);
    t.equal(service.calls.signUp.length + service.calls.cancel.length, 0);
  });
});

testAsync("[session page] the guest sees both account paths before typing, can change a choice, then explicitly wait", async (t) => {
  const service = sessionTestService({ sessions: [fourTeams(9, 7, 11, 8, { waiting: 2 })], players: [], signedIn: false,
    waitlist: [{ display_name: "Guest One", team_id: TEAM_VISITORS }, { display_name: "Guest Two", team_id: TEAM_VISITORS }] },
    { signUpByName: waitAnswer(3) });
  await withDetail({ service, ...WAITING }, async (view) => {
    const { sheet, button } = sessionBar(view);
    button.click();
    sheet.style.maxWidth = "320px";
    sheet.style.maxHeight = "250px";
    const form = sessionNameForm(view);
    const input = form.elements.namedItem("name");
    const info = sheet.querySelector("[data-session-eligibility]");
    t.assert(words(info).includes("3 outside spots left"));
    t.assert(info.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING);
    t.equal(info.querySelectorAll("a").length, 2);
    t.equal(info.querySelector("[data-session-register]").getAttribute("href"), LISTS.registerHref);
    input.focus(); input.value = "Guest Three"; input.dispatchEvent(new Event("input", { bubbles: true }));
    const pick = (team) => form.querySelector(`input[value="${team}"]`).closest("label").click();
    const confirm = form.querySelector("[data-session-confirm]");
    const note = form.querySelector("[data-session-choice-note]");
    t.equal(words(form.querySelector("[data-session-queue-count]")), "2 waiting");
    pick(TEAM_VISITORS);
    t.assert(words(note).includes("do not have a spot"));
    pick(TEAM_REDS);
    t.equal(words(confirm), "Confirm spot: Reds");
    t.assert(!confirm.hasAttribute("data-name-wait") && !words(note).includes("Waitlist"));
    pick(TEAM_VISITORS);
    t.equal(words(confirm), "Confirm waitlist: Visitors");
    t.equal(service.calls.signUpByName.length, 0);
    t.assert(sheet.scrollHeight > sheet.clientHeight && sheet.scrollWidth <= sheet.clientWidth);
    confirm.focus();
    sheet.scrollTop += confirm.getBoundingClientRect().bottom - sheet.getBoundingClientRect().bottom + 8;
    t.assert(confirm.getBoundingClientRect().bottom <= sheet.getBoundingClientRect().bottom + 1);
    confirm.click(); await sessionTestSettle();
    t.equal(service.calls.signUpByName.length, 1);
    t.equal(service.calls.signUpByName[0][1].team, TEAM_VISITORS);
    t.assert(view.status().textContent.includes("number 3 on the waitlist"));
    t.assert(sessionBar(view).sheet.hidden);
  });
});

testAsync("[session page] long team names stay inside the sheet and waiting is not a place", async (t) => {
  const session = fourTeams(9, 7, 11, 11);
  session.teams[2].name = "Visitors".repeat(7);
  const service = sessionTestService({ sessions: [session], signedIn: false, players: [] });
  await withDetail({ service, ...WAITING }, async (view) => {
    const { button, sheet } = sessionBar(view);
    t.equal(sessionBar(view).line, "open: Choose a waitlist");
    t.equal(words(view.main.querySelector("[data-session-count-left]")), "6 spots left in total");
    t.equal(words(view.main.querySelector("[data-session-count] [data-session-outside]")), "Outside teams: waitlist only");
    button.click();
    sheet.style.maxWidth = "320px";
    const choices = sheet.querySelectorAll("[data-session-choice]");
    t.equal(choices.length, 2);
    choices[0].click();
    const confirm = sheet.querySelector("[data-session-confirm]");
    t.equal(confirm.textContent, `Confirm waitlist: ${session.teams[2].name}`);
    t.assert(sheet.scrollWidth <= sheet.clientWidth, "long team and confirmation labels wrap");
    t.assert(confirm.scrollHeight <= confirm.clientHeight + 1, "no clipping on the button");
    sheet.querySelector("[data-session-sheet-close]").click();
    t.equal(service.calls.signUpByName.length + service.calls.cancelByName.length, 0);
  });
});

testAsync("[session page] the waiters are listed by the line they stand in", async (t) => {
  const waitlist = [{ display_name: "Guest Three", team_id: TEAM_VISITORS }, { display_name: "Kim Example", team_id: TEAM_WHITE },
    { display_name: "Guest Four", team_id: TEAM_VISITORS }, { display_name: "Lee Example" }, { display_name: "Pat Example", team_id: TEAM_BLACK }];
  const heads = (view) => [...view.main.querySelectorAll("[data-session-waiting-head]")].map((head) => head.textContent).join("|");
  const names = (view, key) => [...view.main.querySelectorAll(`[data-session-waiting="${key}"] li`)].map(words).join(",");
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(11, 11, 11, 11, { waiting: 5 })], waitlist }), ...WAITING }, async (view) => {
    rosterTab(view, "waiting").click();
    t.assert(view.main.querySelector("[data-session-waiting]").getBoundingClientRect().height > 0);
    // The club's own line first, then each other club's team that has waiters, then whoever waits for no team.
    t.equal(heads(view), "Waiting for Black / White (2)|Waiting for Visitors (2)|Waiting (1)");
    t.equal(names(view, "own"), "Kim Example,Pat Example");
    t.equal(names(view, TEAM_VISITORS), "Guest Three,Guest Four");
    t.equal(names(view, ""), "Lee Example");
    const { button, sheet } = sessionBar(view);
    button.click();
    const line = sheet.querySelector(`[data-player-line="${SESSION_TEST_ME.id}"]`);
    const choices = [...line.querySelectorAll("label.app-sessions-choice")];
    t.equal(choices.map(words).join("|"), "Black / White 22/22 2 waiting Full: wait for a place|Visitors 11/11 2 waiting Full: wait for a place|Reds 11/11 0 waiting Full: wait for a place");
    choices[0].click();
    const confirm = line.querySelector("[data-session-confirm]");
    t.equal(words(confirm), "Confirm waitlist: Black / White");
    t.equal(confirm.dataset.teamId, TEAM_BLACK);
    t.equal(view.service.calls.signUp.length, 0, "even the shared queue requires confirmation");
    const last = sheet.querySelector("[data-session-another] summary");
    last.focus();
    last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    t.equal(document.activeElement, sheet.querySelector("[data-session-sheet-close]"));
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    t.assert(sheet.hidden && document.activeElement === button);
  });
  // Waiters without a team alone: one list under one heading, as before. A session without teams is such a session.
  const plain = [{ display_name: "Kim Example" }, { display_name: "Lee Example" }];
  for (const session of [fourTeams(11, 11, 11, 11, { waiting: 2 }), sessionTestSummary(1, { capacity: 12, waiting: 2 })]) {
    await withDetail({ service: sessionTestService({ sessions: [session], waitlist: plain }), ...WAITING }, async (view) => {
      rosterTab(view, "waiting").click();
      t.equal(heads(view), "Waiting (2)");
      t.equal(view.main.querySelectorAll("[data-session-waiting]").length, 1);
      t.equal(names(view, ""), "Kim Example,Lee Example");
    });
  }
});

testAsync("[session page] without the switch a full team is no line: the page is as it was", async (t) => {
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(11, 11, 11, 4)] }), ...LISTS }, async (view) => {
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Confirm spot: Reds");
    t.equal(view.main.querySelector("[data-session-wait]"), null);
    t.equal(view.main.querySelector("[data-session-wait-note]"), null);
  });
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(11, 11, 11, 11)] }), ...LISTS }, async (view) => {
    t.equal(lineButtons(view, SESSION_TEST_ME.id), "Join the waitlist");
  });
  await withDetail({ service: sessionTestService({ sessions: [fourTeams(9, 5, 11, 11)], players: [], signedIn: false }), ...LISTS }, async (view) => {
    t.equal(sessionNameForm(view), null);
    t.equal(view.main.querySelector("[data-session-eligibility] [data-session-outside]").textContent, "Outside teams full");
  });
});

// ---- One button, in a bar at the bottom of the screen; the sign-up is a sheet (the owner's ask of 2026-12-15) ----
const sessionBar = (view) => {
  const bar = view.main.querySelector("[data-session-bar]");
  const button = bar ? bar.querySelector("[data-session-bar-main]") : null;
  const part = (name) => (button && button.querySelector(`[data-session-bar-${name}]`) ? words(button.querySelector(`[data-session-bar-${name}]`)) : "");
  return { bar, button, sheet: view.main.querySelector("[data-session-sheet]"), backdrop: view.main.querySelector("[data-session-sheet-backdrop]"),
    line: button ? `${button.dataset.sessionBarState}: ${part("says")}${part("more") ? ` / ${part("more")}` : ""}` : null };
};
const signedUp = (service, player, values = {}) => service.signUps.get(sessionTestId(1)).push({ player_id: player.id, display_name: player.display_name,
  attendance: "unknown", team_id: null, status: "registered", waitlist_position: null, ...values });

testAsync("[sessions list] all session types require a trimmed reason and a separate confirmation", async (t) => {
  for (const game_type of ["training", "friendly", "pickup"]) {
    const service = sessionTestService({ sessions: [sessionTestSummary(1, { game_type })] });
    signedUp(service, SESSION_TEST_ME);
    await withList({ service }, async (view) => {
      view.action("cancel").click();
      const dialog = view.main.querySelector("[data-session-leave-dialog]");
      const field = dialog.querySelector("[data-session-reason]");
      const scope = dialog.querySelector("#session-leave-scope");
      t.assert(dialog.open && field.required && field.getAttribute("aria-describedby").includes(scope.id));
      t.assert(scope.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING);
      t.assert(words(scope).includes("registered, waitlisted and withdrawn players in this session and its organisers"));
      t.assert(words(scope).includes("Personal reasons"));
      t.assert(typeReason(view, " \t\n　").disabled && typeReason(view, "a".repeat(121)).disabled);
      t.equal(field.getAttribute("aria-invalid"), "true");
      t.assert(typeReason(view, " \u200b\u0085\u200c\u200d\u2060 ").disabled, "invisible characters are not a reason");
      const confirm = typeReason(view, "a");
      t.assert(!confirm.disabled);
      field.value = " "; // Re-check at submission, not just after an input event.
      confirm.click();
      t.equal(service.calls.cancel.length, 0);
      const reason = "🙂".repeat(120);
      t.assert(!typeReason(view, ` ${reason}\n`).disabled);
      t.equal(words(dialog.querySelector("#session-leave-length")), "120 / 120");
      confirm.click(); confirm.click();
      await sessionTestSettle();
      t.equal(service.calls.cancel.length, 1);
      t.equal(service.calls.cancel[0][2].reason, reason);
      t.assert(service.calls.cancel[0][2].signal instanceof AbortSignal);
      t.assert(!dialog.isConnected && view.action("sign_up"));
    });
  }
});

testAsync("[session page] a guardian can keep the place, move teams, or confirm a withdrawal for the right player", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(9, 7)], players: [SESSION_TEST_ME, SESSION_TEST_CHILD] });
  signedUp(service, SESSION_TEST_CHILD, { team_id: TEAM_BLACK });
  await withDetail({ service, ...LISTS }, async (view) => {
    const { button, sheet } = sessionBar(view);
    button.click();
    const trigger = view.action("cancel", SESSION_TEST_CHILD.id);
    trigger.click();
    const dialog = view.main.querySelector("[data-session-leave-dialog]");
    t.assert(words(dialog).includes("Lee Example Black") && !words(dialog).includes("My sign-up"));
    dialog.style.maxWidth = "320px";
    t.assert(dialog.scrollWidth <= dialog.clientWidth, "the dialog fits on a phone");
    typeReason(view);
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    t.equal(document.activeElement, trigger);
    t.assert(!sheet.hidden && !dialog.isConnected);
    trigger.click();
    t.equal(view.main.querySelector("[data-session-reason]").value, "", "a dismissed draft is gone");
    view.main.querySelector("[data-session-leave-close]").click();
    t.equal(service.calls.cancel.length, 0);
    sheet.querySelector(`[data-player-line="${SESSION_TEST_CHILD.id}"] [data-team-id="${TEAM_WHITE}"]`).click();
    await sessionTestSettle();
    t.equal(service.calls.signUp[0][2].team, TEAM_WHITE);
    t.equal(service.calls.cancel.length, 0, "a team change is not a withdrawal");
    sessionBar(view).button.click();
    view.action("cancel", SESSION_TEST_CHILD.id).click();
    typeReason(view, " Schedule conflict ").click();
    await sessionTestSettle();
    t.equal(service.calls.cancel[0][1], SESSION_TEST_CHILD.id);
    t.equal(service.calls.cancel[0][2].reason, "Schedule conflict");
    t.equal(rosterTab(view, "leave").getAttribute("aria-selected"), "true");
    t.assert(sessionBar(view).sheet.hidden);
  });
});

testAsync("[session page] an outside name needs a reason even to leave its queue, then can wait again", async (t) => {
  const session = fourTeams(11, 11, 11, 11, { waiting: 1, registration_closes_at: "2030-06-16T01:00:00Z" });
  const service = sessionTestService({ sessions: [session], signedIn: false, players: [GUEST_ONE] });
  signedUp(service, GUEST_ONE, { status: "waitlisted", waitlist_position: 1, waiting_team_id: TEAM_VISITORS });
  await withDetail({ service, ...WAITING }, async (view) => {
    sessionBar(view).button.click();
    view.action("leave_waitlist", GUEST_ONE.id).click();
    t.assert(words(view.main.querySelector("#session-leave-who")).includes("Guest One Visitors"));
    t.assert(!words(view.main.querySelector("[data-session-leave-dialog]")).includes("late cancellation"));
    t.assert(typeReason(view, " ").disabled);
    t.equal(service.calls.cancelByName.length, 0);
    typeReason(view).click(); await sessionTestSettle();
    t.equal(service.calls.cancelByName[0][1], GUEST_ONE.id);
    t.equal(service.calls.cancelByName[0][2].reason, "Personal reasons");
    t.equal(service.calls.cancel.length, 0);
    t.equal(sessionBar(view).line, "open: Choose a waitlist");
    t.equal(lineButtons(view, GUEST_ONE.id), "Confirm waitlist for Guest One: Visitors|Confirm waitlist for Guest One: Reds");
  });
});

testAsync("[session page] a link alone never puts reasons, times or teams in the DOM, even with unexpected data", async (t) => {
  const entry = { display_name: "Sam Example", chinese_name: "山姆", player_id: SESSION_TEST_ME.id,
    reason: "Hidden reason", team_name: "Hidden team", cancelled_at: "2030-06-16T01:32:00Z", photo_url: TEST_PICTURES.A };
  for (const grant of [false, undefined, "true"]) {
    const service = sessionTestService({ signedIn: false, players: [] });
    const detail = service.detail;
    service.detail = async (...args) => ({ ...await detail(...args), leaves: [entry], canViewLeaveReasons: grant });
    await withDetail({ service }, async (view) => {
      t.assert(!view.main.outerHTML.includes(entry.reason) && !view.main.outerHTML.includes(entry.cancelled_at));
      const panel = view.main.querySelector("[data-session-leaves]");
      t.assert(panel.hidden);
      rosterTab(view, "leave").click();
      t.assert(!panel.hidden && words(panel).includes("Sam Example 山姆"));
      t.assert(words(panel).includes("Only registered, waitlisted and withdrawn players"));
      t.equal(panel.querySelector(".app-avatar img").getAttribute("src"), TEST_PICTURES.A);
      t.equal(panel.querySelector("[data-leave-reason], time, [data-session-leave-mine]"), null);
      t.assert(!view.main.outerHTML.includes(entry.team_name) && !view.main.outerHTML.includes(entry.player_id));
    });
  }
});

testAsync("[session page] the leave tab shows escaped reasons with local times, never claiming an unrelated staff-visible id", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(2, 1)], viewer: { canCheckIn: true }, players: [SESSION_TEST_ME, SESSION_TEST_CHILD] });
  const detail = service.detail;
  const hostile = '<img src=x onerror=alert(1)>\n<script>not code</script>';
  const leaves = [
    { player_id: sessionTestId(999), display_name: "Sam Example", reason: hostile, cancelled_at: "2030-06-16T01:32:00Z" },
    { player_id: null, display_name: "Sam Example", reason: null, cancelled_at: null },
    { player_id: SESSION_TEST_CHILD.id, display_name: "Lee Example", reason: "Sign up", cancelled_at: null },
  ];
  service.detail = async (...args) => ({ ...await detail(...args), leaves, canViewLeaveReasons: true });
  await withDetail({ service }, async (view) => {
    view.main.style.width = "320px";
    const registered = rosterTab(view, "registered");
    const leave = rosterTab(view, "leave");
    const panel = view.main.querySelector("[data-session-leaves]");
    const jumps = view.main.querySelector("[data-session-count-teams]");
    t.equal([...view.main.querySelectorAll("[data-session-tab]")].map(words).join("|"), "Registered 3|Waitlist 0|Withdrawn 3");
    t.equal(registered.getAttribute("aria-selected"), "true");
    registered.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    t.assert(panel.hidden === false && jumps.hidden && document.activeElement === leave && leave.tabIndex === 0);
    t.equal(leave.getAttribute("aria-controls"), panel.id);
    const rows = panel.querySelectorAll("li");
    t.equal(rows.length, 3);
    t.equal(rows[0].querySelector("time").textContent, "18:32");
    t.equal(rows[0].querySelector("[data-leave-reason]").textContent, hostile);
    t.equal(rows[1].querySelector("time, [data-leave-reason]"), null);
    t.equal(rows[2].querySelector("[data-leave-reason]").getAttribute("translate"), "no");
    t.equal(panel.querySelectorAll("[data-session-leave-mine]").length, 1);
    t.equal(words(rows[2].querySelector("[data-session-leave-mine]")), "Managed by you");
    t.equal(panel.querySelector("img, script"), null);
    t.assert(!words(panel).includes("You've withdrawn.") && view.main.scrollWidth <= 320);
    leave.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    t.assert(!jumps.hidden && panel.hidden);
    jumps.querySelector("button").click();
    t.equal(document.activeElement, view.main.querySelector("[data-session-team]"));
  });
});

testAsync("[session page] only a successful withdrawal selects leave; rejoining follows the current waitlist", async (t) => {
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { places_taken: 16, registration_closes_at: "2030-06-16T01:00:00Z" })] });
  signedUp(service, SESSION_TEST_ME);
  const detail = service.detail;
  const cancel = service.cancel;
  let failed = true;
  service.cancel = async (...args) => {
    if (failed) { failed = false; throw sessionTestError("busy"); }
    const result = await cancel(...args);
    service.records[0].places_taken = 16; // Another player took the released spot.
    return { ...result, lateCancel: true };
  };
  service.detail = async (...args) => {
    const answer = await detail(...args);
    return { ...answer, canViewLeaveReasons: true, leaves: answer.signUps.length ? []
      : [{ display_name: SESSION_TEST_ME.display_name, player_id: SESSION_TEST_ME.id, reason: "Personal reasons", cancelled_at: null }] };
  };
  await withDetail({ service, ...LISTS }, async (view) => {
    sessionBar(view).button.click();
    view.action("cancel").click();
    t.assert(words(view.main.querySelector("[data-session-leave-dialog]")).includes("late cancellation"));
    const confirm = typeReason(view);
    confirm.click(); await sessionTestSettle();
    t.assert(!confirm.disabled && view.main.querySelector("[data-session-reason]").value === "Personal reasons");
    t.equal(rosterTab(view, "registered").getAttribute("aria-selected"), "true");
    t.equal(service.signUps.get(sessionTestId(1)).length, 1);
    confirm.click(); await sessionTestSettle();
    t.equal(rosterTab(view, "leave").getAttribute("aria-selected"), "true");
    t.equal(words(view.main.querySelector("[data-session-leave-mine]")), "You've withdrawn.");
    t.assert(view.status().textContent.includes("recorded as a late cancellation."));
    t.equal(sessionBar(view).line, "open: Join the waitlist / You've withdrawn.");
    sessionBar(view).button.click(); await sessionTestSettle();
    t.equal(service.calls.signUp.length, 1);
    t.equal(service.signUps.get(sessionTestId(1))[0].status, "waitlisted");
    t.equal(view.main.querySelector("[data-session-leave-mine]"), null);
    t.equal(rosterTab(view, "waiting").getAttribute("aria-selected"), "true");
  });
});

testAsync("[session page] one button stands in a bar at the bottom of the screen, and opens the sign-up as a sheet", async (t) => {
  // An account that signs up two people: there is something to choose, so the button opens the sheet.
  await withDetail({ service: sessionTestService({ players: [SESSION_TEST_ME, SESSION_TEST_CHILD] }) }, async (view) => {
    const { bar, button, sheet, backdrop } = sessionBar(view);
    const page = view.main.querySelector("section.app-sessions-detail");
    // The bar is fixed to the bottom of the screen, wherever the page is scrolled to.
    t.equal(getComputedStyle(bar).position, "fixed");
    t.assert(Math.abs(bar.getBoundingClientRect().bottom - window.innerHeight) <= 1,
      `the bar ends ${bar.getBoundingClientRect().bottom} px down a screen of ${window.innerHeight} px`);
    t.equal(sessionBar(view).line, "open: Sign up");
    t.equal(button.classList.contains("app-sessions-primary"), true, "signing up is the filled button");
    t.equal(`${button.getAttribute("aria-haspopup")}|${button.getAttribute("aria-expanded")}`, "dialog|false");
    t.assert(button.getBoundingClientRect().height >= 44, "a full touch target");
    t.equal(page.classList.contains("app-sessions-has-bar"), true);
    t.assert(parseFloat(getComputedStyle(page).paddingBottom) >= bar.getBoundingClientRect().height, "the page ends clear of the bar");
    // The sign-up is put away: it takes no room, and nothing of it is drawn.
    t.equal(`${sheet.hidden}|${backdrop.hidden}`, "true|true");
    t.equal(sheet.getBoundingClientRect().height + backdrop.getBoundingClientRect().height, 0);
    t.equal(`${sheet.getAttribute("role")}|${sheet.getAttribute("aria-modal")}|${sheet.getAttribute("aria-labelledby")}`, "dialog|true|session-sign-up-title");
    // Pressed: the sheet rises from the bottom of the screen over a dimmed page, and the keyboard is on its heading.
    button.click();
    t.equal(`${sheet.hidden}|${backdrop.hidden}|${button.getAttribute("aria-expanded")}`, "false|false|true");
    t.equal(getComputedStyle(sheet).position, "fixed");
    const box = sheet.getBoundingClientRect();
    t.assert(Math.abs(box.bottom - window.innerHeight) <= 1 && box.height > 100 && box.top >= 0, JSON.stringify(box));
    t.equal(`${getComputedStyle(backdrop).position}|${Math.round(backdrop.getBoundingClientRect().height)}`, `fixed|${window.innerHeight}`);
    t.equal(document.activeElement, sheet.querySelector("#session-sign-up-title"));
    t.equal(page.classList.contains("app-sessions-sheet-open"), true);
    // The page's own parts behind the sheet take no keyboard and no touch while it is open: what there is to know,
    // the count, the names and the bar. The sheet and the dimmed page in front of them do.
    const parts = () => [...view.main.querySelector("[data-session-body]").children].map((part) => `${part.tagName}:${part.inert === true}`).join(" ");
    t.equal(parts(), "HEADER:true SECTION:true SECTION:true DIV:true DIV:false SECTION:false");
    // It says first which session this is, then offers what the page used to offer.
    const what = words(sheet.querySelector("[data-session-sheet-what]"));
    t.assert(/^Sign-up Invented pickup 1 Sat, Jun 15, 2030 · 19:00 (PDT|GMT-7) Invented Park, Field 2$/.test(what), what);
    t.equal(sheet.querySelector('[data-session-sheet-where] [translate="no"]').textContent, "Invented Park, Field 2", "the place stays as it was typed");
    t.equal([...sheet.querySelectorAll('[data-session-action="sign_up"]')].map((own) => own.textContent).join("|"), "Sign up|Sign up Lee Example");
    t.equal(bar.querySelector("[data-session-action]"), null, "the bar's button opens, and signs nobody up");
    // Close puts it away, and the keyboard is back on the button.
    t.equal(sheet.querySelector("[data-session-sheet-close]").textContent, "Close");
    sheet.querySelector("[data-session-sheet-close]").click();
    t.equal(`${sheet.hidden}|${backdrop.hidden}|${button.getAttribute("aria-expanded")}`, "true|true|false");
    t.equal(document.activeElement, button);
    t.equal(page.classList.contains("app-sessions-sheet-open"), false);
    t.equal(parts(), "HEADER:false SECTION:false SECTION:false DIV:false DIV:false SECTION:false");
    // So does a tap beside it, on the dimmed page; and so does the Escape key.
    button.click();
    backdrop.click();
    t.equal(sheet.hidden, true, "a tap beside the sheet");
    button.click();
    t.equal(sheet.hidden, false);
    sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    t.equal(sheet.hidden, true, "Escape");
    t.equal(view.service.calls.signUp.length, 0, "opening and closing signs nobody up");
  });
  // Nothing to choose: a session without teams, for the account's own player, on a list that takes no typed names
  // (as the app ships). The button signs up at once, with one tap, as it did when it stood in the page; nothing opens.
  const service = sessionTestService();
  await withDetail({ service, ...LISTS }, async (view) => {
    const { bar, button, sheet } = sessionBar(view);
    t.equal(sessionBar(view).line, "open: Sign up");
    t.equal(`${button.hasAttribute("data-session-sheet-open")}|${button.getAttribute("aria-haspopup")}|${button.dataset.sessionAction}|${button.dataset.playerId}`,
      `false|null|sign_up|${SESSION_TEST_ME.id}`);
    t.equal(bar.querySelectorAll("button").length, 1);
    button.click();
    await sessionTestSettle();
    t.equal(service.calls.signUp.length, 1);
    t.equal(`${service.calls.signUp[0][0]}|${service.calls.signUp[0][1]}`, `${sessionTestId(1)}|${SESSION_TEST_ME.id}`);
    t.equal(sheet.isConnected ? sheet.hidden : true, true, "the sheet was never opened");
    t.equal(view.status().textContent, "You're in.");
    // From then on the button says where they stand, and opens the sheet: to cancel is in it.
    const after = sessionBar(view);
    t.equal(after.line, "in: You're in. / Open to cancel");
    t.equal(`${after.button.hasAttribute("data-session-sheet-open")}|${after.button.dataset.sessionAction}`, "true|undefined");
    after.button.click();
    t.equal(after.sheet.hidden, false);
    t.equal(after.sheet.querySelector('[data-session-action="cancel"]').textContent, "Cancel my place");
  });
  // So for the waitlist of a full session.
  await withDetail({ service: sessionTestService({ sessions: [sessionTestSummary(1, { places_taken: 16 })] }), ...LISTS }, async (view) => {
    t.equal(`${sessionBar(view).line}|${sessionBar(view).button.dataset.sessionAction}`, "open: Join the waitlist|join_waitlist");
  });
  // With anything more in the sheet, the button opens it: a team to choose (also where one team alone has a place),
  // a second person to sign up, a form for a typed name, a profile to finish, a sentence about who the list is for.
  const lacking = sessionProfile({ id: SESSION_TEST_ME.id, missing: ["phone"], leaguePhoto: false, photo: null });
  for (const [why, setup, says] of [
    ["teams", { service: sessionTestService({ sessions: [withTeams(9, 5)] }), ...LISTS }, "Choose a team"],
    ["one team with a place", { service: sessionTestService({ sessions: [withTeams(9, 11)] }), ...LISTS }, "Choose a team"],
    ["two people", { service: sessionTestService({ players: [SESSION_TEST_ME, SESSION_TEST_CHILD] }), ...LISTS }, "Sign up"],
    ["a form for a typed name", { service: sessionTestService() }, "Sign up"],
    ["a visitor", { service: sessionTestService({ players: [], signedIn: false }), ...LISTS }, "Sign in to join"],
    ["a profile to finish", { service: sessionTestService(), ...LISTS, profile: lacking }, "Complete my profile"],
    // A name this phone remembers cannot join a list of the club's own: the button does not speak of it.
    ["a remembered name on the club's own list", { service: sessionTestService({ players: [GUEST_ONE], signedIn: false }), ...LISTS }, "Sign in to join"]]) {
    await withDetail(setup, async (view) => {
      const { button } = sessionBar(view);
      t.equal(`${button.hasAttribute("data-session-sheet-open")}|${button.dataset.sessionAction}|${sessionBar(view).line}`, `true|undefined|open: ${says}`, why);
    });
  }
  // A session with no place has the same sheet's first lines, with the app's own words for the place.
  await withDetail({ service: sessionTestService({ sessions: [sessionTestSummary(1, { venue: null, field_label: null })] }) }, async (view) => {
    t.equal(words(view.main.querySelector("[data-session-sheet-where]")), "Place to be confirmed");
    t.equal(view.main.querySelector('[data-session-sheet-where] [translate="no"]'), null);
  });
});

testAsync("[session page] the bar's button says where the viewer stands, or what they can do", async (t) => {
  // Not signed up: what the button does. Signed up: where they stand, and that it can be changed.
  const service = sessionTestService();
  await withDetail({ service }, async (view) => {
    t.equal(sessionBar(view).line, "open: Sign up");
    view.action("sign_up", SESSION_TEST_ME.id).click();
    await sessionTestSettle();
    t.equal(sessionBar(view).line, "in: You're in. / Open to cancel");
    t.equal(sessionBar(view).button.classList.contains("app-sessions-primary"), false, "no longer the filled button");
    sessionBar(view).button.click();
    view.action("cancel", SESSION_TEST_ME.id).click();
    typeReason(view).click();
    await sessionTestSettle();
    t.equal(sessionBar(view).line, "open: Sign up");
  });
  // In a team: the team is named.
  await withDetail({ service: sessionTestService({ sessions: [withTeams(9, 11)] }) }, async (view) => {
    t.equal(sessionBar(view).line, "open: Choose a team");
    await sessionAct(view, `[data-session-action="join_team"][data-team-id="${TEAM_BLACK}"]`);
    t.equal(sessionBar(view).line, "in: You're in: Black. / Change or cancel");
  });
  // A full session that keeps a waitlist; then the place in the line.
  await withDetail({ service: sessionTestService({ sessions: [sessionTestSummary(1, { places_taken: 16 })] }) }, async (view) => {
    t.equal(sessionBar(view).line, "open: Join the waitlist");
    view.action("join_waitlist", SESSION_TEST_ME.id).click();
    await sessionTestSettle();
    t.equal(sessionBar(view).line, "waiting: Waiting: number 1 / Open to cancel");
  });
  // After kick-off the list is locked.
  const started = sessionTestService({ sessions: [sessionTestSummary(1, { started: true, sign_up_open: false })] });
  signedUp(started, SESSION_TEST_ME);
  await withDetail({ service: started }, async (view) => {
    t.equal(sessionBar(view).line, "in: You're in. / The list is locked.");
  });
  // Nothing to do: the button says why, and is not the filled one.
  for (const [overrides, line] of [[{ sign_up_open: false }, "none: Sign-up is closed."],
    [{ started: true, sign_up_open: false }, "none: This session has started."],
    [{ status: "cancelled", sign_up_open: false }, "none: This session is cancelled."],
    [{ places_taken: 16, waitlist_enabled: false }, "none: This session is full."]]) {
    await withDetail({ service: sessionTestService({ sessions: [sessionTestSummary(1, overrides)] }) }, async (view) => {
      t.equal(sessionBar(view).line, line);
      t.equal(sessionBar(view).button.classList.contains("app-sessions-primary"), false, line);
    });
  }
  // A visitor: the button is the way in.
  await withDetail({ service: sessionTestService({ players: [], signedIn: false }) }, async (view) => {
    t.equal(sessionBar(view).line, "open: Sign up");
  });
  // The one name a phone remembers: the button speaks of it.
  await withDetail({ service: sessionTestService({ players: [GUEST_ONE], signedIn: false }) }, async (view) => {
    t.equal(sessionBar(view).line, "open: Sign up Guest One");
    view.action("sign_up", GUEST_ONE.id).click();
    await sessionTestSettle();
    t.equal(sessionBar(view).line, "in: Guest One is in. / Open to cancel");
  });
  // A phone with several names of its own: how many of them are on the list.
  const second = { ...GUEST_ONE, id: sessionTestId(963), display_name: "Guest Two" };
  await withDetail({ service: sessionTestService({ players: [GUEST_ONE, second], signedIn: false }) }, async (view) => {
    t.equal(sessionBar(view).line, "open: Sign up");
    view.action("sign_up", GUEST_ONE.id).click();
    await sessionTestSettle();
    t.equal(sessionBar(view).line, "in: 1 of your names is in. / Open to cancel");
    view.action("sign_up", second.id).click();
    await sessionTestSettle();
    t.equal(sessionBar(view).line, "in: 2 of your names are in. / Open to cancel");
  });
});

testAsync("[session page] a team is chosen from rows that say how full each is, and one button under them confirms it", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(10, 5)], players: [SESSION_TEST_ME, SESSION_TEST_CHILD] });
  await withDetail({ service }, async (view) => {
    const line = view.main.querySelector(`[data-player-line="${SESSION_TEST_ME.id}"]`);
    t.equal(words(line.querySelector("legend")), "Choose a team");
    t.equal(lineRows(view, SESSION_TEST_ME.id), "Black 10/11 1 place left|White 5/11 6 places left");
    const rows = [...line.querySelectorAll("input[data-session-choice]")];
    t.equal(rows.map((row) => `${row.type}:${row.name}:${row.checked}`).join("|"),
      `radio:session-team-${SESSION_TEST_ME.id}:false|radio:session-team-${SESSION_TEST_ME.id}:false`, "one choice, and nothing chosen yet");
    t.assert([...line.querySelectorAll(".app-sessions-choice-name")].every((name) => name.getAttribute("translate") === "no"), "a team's name stays as it was typed");
    t.assert(rows.every((row) => row.closest("label").getBoundingClientRect().height === 0), "the rows are in the sheet, which is put away");
    // The button waits for the choice: until then it cannot be pressed.
    const confirm = line.querySelector("[data-session-confirm]");
    t.equal(`${confirm.textContent}|${confirm.disabled}|${confirm.dataset.teamId}`, "Choose a team first|true|");
    t.equal(line.querySelectorAll("button").length, 1, "one button");
    t.equal(confirm.classList.contains("app-sessions-primary"), true);
    // A tap on a row signs nobody up; the button then says what the row is.
    sessionChoose(view, TEAM_WHITE);
    t.equal(`${confirm.textContent}|${confirm.disabled}|${confirm.dataset.teamId}`, `Confirm spot: White|false|${TEAM_WHITE}`);
    t.equal(service.calls.signUp.length, 0, "choosing is not signing up");
    sessionChoose(view, TEAM_BLACK);
    t.equal(`${confirm.textContent}|${confirm.dataset.teamId}`, `Confirm spot: Black|${TEAM_BLACK}`, "the choice can be changed");
    // Someone else the account signs up has a choice of their own, in their name.
    const other = view.main.querySelector(`[data-player-line="${SESSION_TEST_CHILD.id}"]`);
    t.equal(words(other.querySelector("legend")), "Choose a team for Lee Example");
    t.equal(lineButtons(view, SESSION_TEST_CHILD.id), "Confirm spot for Lee Example: Black|Confirm spot for Lee Example: White");
    t.equal(other.querySelector("[data-session-confirm]").disabled, true, "each line's button waits for its own rows");
    confirm.click(); await sessionTestSettle();
    t.equal(service.calls.signUp.length, 1);
    t.equal(`${service.calls.signUp[0][1]}|${service.calls.signUp[0][2].team}`, `${SESSION_TEST_ME.id}|${TEAM_BLACK}`);
    t.equal(view.status().textContent, "You're in.");
    // Black is now full: the other line is offered what is left, and that one row is chosen already.
    t.equal(lineRows(view, SESSION_TEST_CHILD.id), "White 5/11 6 places left");
  });
  // One team to choose: it is chosen already, and the button says so.
  await withDetail({ service: sessionTestService({ sessions: [withTeams(9, 11)] }) }, async (view) => {
    const line = view.main.querySelector(`[data-player-line="${SESSION_TEST_ME.id}"]`);
    t.equal(lineRows(view, SESSION_TEST_ME.id), "Black 9/11 2 places left");
    t.equal(line.querySelector("input[data-session-choice]").checked, true);
    const confirm = line.querySelector("[data-session-confirm]");
    t.equal(`${confirm.textContent}|${confirm.disabled}|${confirm.dataset.teamId}`, `Confirm spot: Black|false|${TEAM_BLACK}`);
  });
  // A session without teams has no rows: one tap in the sheet signs up, as before.
  await withDetail({}, async (view) => {
    t.equal(view.main.querySelectorAll("[data-session-choices], [data-session-confirm]").length, 0);
    t.equal(view.action("sign_up", SESSION_TEST_ME.id).textContent, "Sign up");
  });
});

testAsync("[session page] a typed name chooses its team from the same rows; Enter before a choice goes to the rows", async (t) => {
  const service = sessionTestService({ sessions: [withTeams(9, 5)], players: [], signedIn: false });
  await withDetail({ service }, async (view) => {
    sessionBar(view).button.click();
    const form = sessionNameForm(view);
    t.equal(nameOffers(view), "Confirm spot: Black|Confirm spot: White");
    t.equal([...form.querySelectorAll("label.app-sessions-choice")].map(words).join("|"), "Black 9/11 2 places left|White 5/11 6 places left");
    t.equal(words(form.querySelector("legend")), "Choose a team");
    const confirm = form.querySelector("[data-session-confirm]");
    t.equal(`${confirm.textContent}|${confirm.disabled}|${confirm.type}|${confirm.dataset.nameTeam}`, "Choose a team first|true|button|");
    t.equal(form.querySelectorAll("button").length, 1, "one button");
    // Enter in the field with no team chosen adds nothing: the keyboard goes to the first row.
    await sessionSubmitName(view, "Guest One");
    t.equal(service.calls.signUpByName.length, 0);
    t.equal(document.activeElement, form.querySelector("input[data-session-choice]"));
    t.equal(sessionBar(view).sheet.hidden, false);
    // With a team chosen, Enter adds the name to it, and so does the button.
    sessionChoose(view, TEAM_WHITE, "[data-session-name-form]");
    t.equal(`${confirm.textContent}|${confirm.disabled}|${confirm.dataset.nameTeam}`, `Confirm spot: White|false|${TEAM_WHITE}`);
    await sessionSubmitName(view, "Guest One");
    t.equal(service.calls.signUpByName.length, 1);
    t.equal(`${service.calls.signUpByName[0][1].name}|${service.calls.signUpByName[0][1].team}`, `Guest One|${TEAM_WHITE}`);
    t.equal(view.status().textContent, "Guest One is in.");
    t.equal(sessionBar(view).sheet.hidden, true, "the sheet is put away once the name is on the list");
  });
});

testAsync("[session page] the sheet is put away when the change went through, and stays on a refusal, with the message clear of it", async (t) => {
  const two = () => sessionTestService({ players: [SESSION_TEST_ME, SESSION_TEST_CHILD] });
  await withDetail({ service: two() }, async (view) => {
    sessionBar(view).button.click();
    t.equal(sessionBar(view).sheet.hidden, false);
    view.main.querySelector(`[data-session-sheet] [data-session-action="sign_up"][data-player-id="${SESSION_TEST_ME.id}"]`).click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "You're in.");
    const { bar, button, sheet, backdrop } = sessionBar(view);
    t.equal(`${sheet.hidden}|${backdrop.hidden}|${button.getAttribute("aria-expanded")}`, "true|true|false", "what happened is read on the page");
    t.equal(document.activeElement, view.status(), "the keyboard is on the message");
    // The message is a bar of its own, above the button's bar.
    t.assert(view.status().getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 1,
      `the message ends ${view.status().getBoundingClientRect().bottom} px down, the bar starts ${bar.getBoundingClientRect().top} px down`);
    t.equal(view.main.querySelector("[data-session-count-number]").textContent, "13", "and the page is the new one");
  });
  const refused = sessionTestService({ players: [SESSION_TEST_ME, SESSION_TEST_CHILD] }, { signUp: async () => { throw sessionTestError("full"); } });
  await withDetail({ service: refused }, async (view) => {
    sessionBar(view).button.click();
    view.main.querySelector(`[data-session-sheet] [data-session-action="sign_up"][data-player-id="${SESSION_TEST_ME.id}"]`).click();
    await sessionTestSettle();
    const problem = view.main.querySelector("[data-sessions-error]");
    t.equal(problem.textContent, "This session is full and has no waitlist.");
    const { sheet, button } = sessionBar(view);
    t.equal(`${sheet.hidden}|${button.getAttribute("aria-expanded")}`, "false|true", "the sheet is still there, with what is true now");
    t.equal(document.activeElement, problem);
    // The message is at the top of the screen, where the sheet does not reach.
    t.assert(problem.getBoundingClientRect().top < 40 && problem.getBoundingClientRect().height > 0, JSON.stringify(problem.getBoundingClientRect()));
    // A tap takes the message away, and the sheet stays.
    problem.click();
    t.equal(`${problem.hidden}|${sessionBar(view).sheet.hidden}`, "true|false");
  });
});

// For the suites in other files that draw a session's page (sessions.league.test.js).
export { withDetail as sessionTestWithDetail, sessionTestProfiles, sessionNameForm, sessionSubmitName, sessionLine };
