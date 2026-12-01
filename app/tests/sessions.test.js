import { sessionsView, sessionDetailView } from "../views/sessions.js";
import { testAsync } from "./runner.js";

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
export const SESSION_TEST_CHILD = { id: sessionTestId(902), display_name: "Lee Example", is_self: false, can_sign_up: true };
// Session 1: 7:00 PM on Saturday 15 June 2030 in Los Angeles. Session 2: the next morning.
export function sessionTestSummary(index = 1, overrides = {}) {
  return { id: sessionTestId(index), game_type: "pickup", title: `Invented pickup ${index}`,
    venue: { name: "Invented Park", address: "1 Invented Road", map_url: "https://maps.example.invalid/park" },
    field_label: "Field 2", timezone: "America/Los_Angeles", gather_time: "2030-06-16T01:45:00+00:00",
    start_time: "2030-06-16T02:00:00+00:00", end_time: "2030-06-16T04:00:00+00:00", game_date: "2030-06-15",
    capacity: 16, waitlist_enabled: true, registration_opens_at: null, registration_closes_at: null,
    kit_color: "White and dark", notes: "Bring both shirts", status: "published", cancellation_reason: null,
    fee: 5, places_taken: 12, waiting: 0, sign_up_open: true, started: false, ...overrides };
}
export function sessionTestError(code) { const error = new Error(code); error.code = code; return error; }

// Behaves like the real service for one viewer: places fill up, then the waitlist, and a
// cancellation gives the place back.
export function sessionTestService({ sessions = [sessionTestSummary()], players = [SESSION_TEST_ME], signedIn = true,
  viewer = {}, attendees = null, waitlist = null } = {}, overrides = {}) {
  const records = sessions.map((session) => ({ ...session }));
  const signUps = new Map(records.map((session) => [session.id, []]));
  const calls = { list: [], detail: [], signUp: [], cancel: [] };
  const withMine = (session) => ({ ...session, my_sign_ups: signUps.get(session.id).map((entry) => ({ ...entry })) });
  const find = (id) => {
    const session = records.find((candidate) => candidate.id === id);
    if (!session) throw sessionTestError("not_found");
    return session;
  };
  const implementations = {
    list: async ({ offset = 0 } = {}) => ({ sessions: records.slice(offset, offset + 20).map(withMine),
      hasMore: records.length > offset + 20, players: players.map((player) => ({ ...player })), signedIn }),
    detail: async (id) => {
      const session = find(id);
      return { session: { ...session }, signUps: signUps.get(id).map((entry) => ({ ...entry })),
        players: players.map((player) => ({ ...player })), attendees, waitlist,
        viewer: { signedIn, namesVisible: attendees !== null, canCheckIn: false, isAdmin: false, ...viewer } };
    },
    signUp: async (id, playerId) => {
      const session = find(id);
      const player = players.find((candidate) => candidate.id === playerId);
      const full = session.capacity !== null && session.places_taken >= session.capacity;
      const entry = { player_id: playerId, display_name: player.display_name, attendance: "unknown",
        status: full ? "waitlisted" : "registered", waitlist_position: full ? session.waiting + 1 : null };
      if (full) session.waiting += 1; else session.places_taken += 1;
      signUps.get(id).push(entry);
      return { playerId, status: entry.status, waitlistPosition: entry.waitlist_position, lateCancel: false };
    },
    cancel: async (id, playerId) => {
      const session = find(id);
      const mine = signUps.get(id);
      const entry = mine.find((candidate) => candidate.player_id === playerId);
      if (entry.status === "registered") session.places_taken -= 1; else session.waiting -= 1;
      mine.splice(mine.indexOf(entry), 1);
      return { playerId, status: "cancelled", waitlistPosition: null, lateCancel: false };
    },
    ...overrides,
  };
  const service = { calls, records, signUps };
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

testAsync("[sessions list] sessions are grouped by day with time, place, places and fee", async (t) => {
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
    t.assert(/7:00 PM (PDT|GMT-7) · Invented Park, Field 2/.test(first), first);
    t.assert(first.includes("12 of 16 places taken · $5.00"), first);
    const second = view.rows()[1].textContent.replace(/\s+/g, " ");
    t.assert(second.includes("Training") && second.includes("Place to be confirmed"), second);
    t.assert(second.includes("3 signed up · No fee"), second);
    t.equal(view.rows()[0].querySelector("h3 a").getAttribute("href"), `#/sessions/${sessionTestId(1)}`);
    t.equal(service.calls.list.length, 1);
    t.equal(service.calls.list[0][0].offset, 0);
    t.equal(view.error().hidden, true);
    t.equal(view.main.querySelector("[data-sessions-list]").getAttribute("aria-busy"), "false");
  });
});

testAsync("[sessions list] a signed-out visitor sees sessions and a sign-in link, and no buttons", async (t) => {
  const service = sessionTestService({ players: [], signedIn: false });
  await withList({ service, signInHref: "#/sign-in?returnTo=%23%2Fsessions" }, async (view) => {
    t.equal(view.rows().length, 1);
    t.assert(view.text().includes("You are signed out. Sign in to sign up."), view.text());
    t.equal(view.main.querySelector("[data-sessions-hint] a").getAttribute("href"), "#/sign-in?returnTo=%23%2Fsessions");
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
  });
});

testAsync("[sessions list] an account with no player profile is pointed to My identity", async (t) => {
  await withList({ service: sessionTestService({ players: [] }) }, async (view) => {
    t.assert(view.text().includes("To sign up, first add your player profile in My identity."), view.text());
    t.equal(view.main.querySelector("[data-sessions-hint] a").getAttribute("href"), "#/identity");
    t.equal(view.main.querySelectorAll("[data-session-action]").length, 0);
  });
});

testAsync("[sessions list] one tap signs the member up and the row then offers to cancel", async (t) => {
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
    await sessionTestSettle();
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
    await sessionTestSettle();
    t.assert(view.error().textContent.includes("We could not confirm that change.")
      && view.error().textContent.includes("Trying again is safe."), view.error().textContent);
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
    t.assert(view.page("previous").disabled);
    t.assert(!view.page("next").disabled);
    view.page("next").click();
    await sessionTestSettle();
    t.equal(service.calls.list[1][0].offset, 20);
    t.equal(view.rows().length, 3);
    t.assert(view.page("next").disabled);
    t.assert(!view.page("previous").disabled);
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

testAsync("[session page] the session's details, times, map link and fee are shown", async (t) => {
  await withDetail({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Invented pickup 1");
    t.equal(view.service.calls.detail[0][0], sessionTestId(1));
    const text = view.text();
    t.assert(/Sat, Jun 15, 2030: be there 6:45 PM, kick-off 7:00 PM (PDT|GMT-7), ends 9:00 PM\./.test(text), text);
    t.assert(text.includes("Invented Park, Field 2 (map)") && text.includes("1 Invented Road"), text);
    t.assert(text.includes("Kit: White and dark") && text.includes("Bring both shirts"), text);
    t.assert(text.includes("Fee: $5.00, charged after the session to those who played."), text);
    t.equal(view.main.querySelector("[data-session-places]").textContent, "12 of 16 places taken");
    const map = [...view.main.querySelectorAll("a")].find((anchor) => anchor.textContent === "map");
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
    t.assert(/Sat, Jun 15, 2030: kick-off 7:00 PM (PDT|GMT-7)\./.test(text), text);
    t.assert(text.includes("Place to be confirmed") && text.includes("No fee."), text);
    t.assert(!text.includes("Kit:") && !text.includes("(map)"), text);
    t.equal(view.main.querySelector("[data-session-places]").textContent, "12 signed up");
  });
});

testAsync("[session page] names stay hidden unless the service returned them", async (t) => {
  await withDetail({}, async (view) => {
    t.assert(view.text().includes("12 of 16 places taken. Names are shown to verified members, and to the people who run the session."), view.text());
    t.equal(view.main.querySelectorAll(".app-sessions-people").length, 0);
  });
  const service = sessionTestService({
    attendees: [{ display_name: "Sam Example", jersey_number: 7, participation: "player" },
      { display_name: "Kim Example", jersey_number: null, participation: "keeper" }],
    waitlist: [{ display_name: "Lee Example" }] });
  await withDetail({ service }, async (view) => {
    const lists = view.main.querySelectorAll(".app-sessions-people");
    t.equal(lists.length, 2);
    t.equal([...lists[0].children].map((item) => item.textContent.replace(/\s+/g, " ").trim()).join("|"),
      "#7 Sam Example|Kim Example (keeper)");
    t.equal(lists[1].tagName, "OL");
    t.equal(lists[1].children[0].textContent, "Lee Example");
    t.assert(view.text().includes("Who's coming (12)") && view.text().includes("Waiting (1)"), view.text());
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
