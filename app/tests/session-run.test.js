import { sessionsRunView, sessionCheckInView } from "../views/session-run.js";
import { sessionsView, sessionDetailView } from "../views/sessions.js";
import { testAsync } from "./runner.js";
import { sessionTestService, sessionTestSummary, sessionTestSettle, sessionTestId, sessionTestError, sessionTestGate,
  SESSION_TEST_ME } from "./sessions.test.js";

// Native DOM tests for the screens that run a session, with an invented in-memory service.
// No Auth, RPC, database or network call.
const RUN_SAM = sessionTestId(911);
const RUN_LEE = sessionTestId(912);
const RUN_KIM = sessionTestId(913);
const RUN_PAT = sessionTestId(914);
const RUN_GUEST = sessionTestId(990);
function runRow(player, name, values = {}) {
  return { player_id: player, display_name: name, jersey_number: null, positions: [], participation: "player",
    status: "registered", attendance: "unknown", late_cancel: false, registered_at: "2030-06-10T18:00:00+00:00",
    billable: true, team_id: null, ...values };
}
// Sam (#7, CM), Lee (a child billed to a parent) and Kim are signed up; Pat is waiting.
export function sessionRunTestService({ session = {}, admin = false, canCheckIn = true, fee = 5, roster } = {}, overrides = {}) {
  const state = {
    session: sessionTestSummary(1, { started: true, sign_up_open: false, capacity: 3, places_taken: 3, waiting: 1, ...session }),
    roster: roster || [runRow(RUN_SAM, "Sam Example", { jersey_number: 7, positions: ["CM"] }),
      runRow(RUN_LEE, "Lee Example"), runRow(RUN_KIM, "Kim Example"),
      runRow(RUN_PAT, "Pat Example", { status: "waitlisted" })],
  };
  const guardians = new Map([[RUN_LEE, "Pat Example"]]);
  const calls = { detail: [], mark: [], addPlayer: [], move: [], removePlayer: [], preview: [], finish: [], toFinish: [] };
  const playing = () => state.roster.filter((row) => row.status === "registered");
  const counts = () => {
    const of = (attendance) => playing().filter((row) => row.attendance === attendance).length;
    return { signed_up: playing().length, present: of("present"), absent: of("absent"), excused: of("excused"),
      unmarked: of("unknown"), waiting: state.roster.filter((row) => row.status === "waitlisted").length };
  };
  // The list is the attendance: whoever is on it played, unless marked absent or excused.
  const played = (row) => ["present", "unknown"].includes(row.attendance);
  const charges = () => {
    const charged = fee > 0 ? playing().filter(played).map((row) => ({
      player_id: row.player_id, display_name: row.display_name, kind: "game_fee", amount: fee, billable: row.billable,
      payer_name: guardians.get(row.player_id) || null, via_guardian: guardians.has(row.player_id),
      unmarked: row.attendance === "unknown" })) : [];
    const notCharged = playing().filter((row) => fee === 0 || !played(row)).map((row) => ({
      player_id: row.player_id, display_name: row.display_name,
      reason: played(row) ? "no_fee" : row.attendance, unmarked: row.attendance === "unknown" }));
    return { session: { ...state.session }, fee, noShowFee: 0, canFinish: state.session.started,
      finished: state.session.status === "locked", charged, notCharged, players: charged.length,
      total: charged.reduce((sum, line) => sum + line.amount, 0) };
  };
  const implementations = {
    detail: async () => ({ session: { ...state.session }, signUps: [], players: [], attendees: [], waitlist: [],
      roster: canCheckIn ? state.roster.map((row) => ({ ...row, positions: [...row.positions] })) : null,
      viewer: { signedIn: true, canCheckIn, isAdmin: admin } }),
    mark: async (_id, players, attendance) => {
      for (const row of state.roster) if (players.includes(row.player_id)) row.attendance = attendance;
      return counts();
    },
    addPlayer: async (_id, player, { team = null, present = false } = {}) => {
      const row = state.roster.find((candidate) => candidate.player_id === player);
      if (playing().length >= state.session.capacity && !(row && row.status === "registered")) state.session.capacity += 1;
      const values = { status: "registered", attendance: present ? "present" : "unknown", team_id: team };
      if (row) Object.assign(row, values);
      else state.roster.push(runRow(player, player === RUN_GUEST ? "Guest G" : "Walk In", { ...values, billable: player !== RUN_GUEST }));
      return { ...counts(), capacity: state.session.capacity, teams: state.session.teams || [] };
    },
    move: async (_id, player, team) => {
      Object.assign(state.roster.find((candidate) => candidate.player_id === player), { status: "registered", team_id: team });
      return { ...counts(), capacity: state.session.capacity, teams: state.session.teams || [] };
    },
    removePlayer: async (_id, player) => {
      state.roster.find((candidate) => candidate.player_id === player).status = "cancelled";
      return { playerId: player, status: "cancelled", waitlistPosition: null, teamId: null, lateCancel: false };
    },
    preview: async () => charges(),
    finish: async (_id, players, total) => {
      if (state.session.status === "locked") return { alreadyFinished: true, players: charges().players, total: charges().total };
      const now = charges();
      if (now.players !== players || now.total !== total) throw sessionTestError("changed");
      for (const row of playing()) if (row.attendance === "unknown") row.attendance = "present";
      state.session.status = "locked";
      return { alreadyFinished: false, players, total };
    },
    toFinish: async () => ({ sessions: [{ ...state.session, counts: counts() }] }),
    ...overrides,
  };
  const service = { calls, state };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}
export function sessionRunTestPeople(overrides = {}) {
  const calls = { find: [], addGuest: [] };
  const implementations = {
    find: async () => [{ id: RUN_SAM, display_name: "Sam Example" }, { id: RUN_PAT, display_name: "Pat Example" }],
    addGuest: async () => ({ id: RUN_GUEST, display_name: "Guest G" }),
    ...overrides,
  };
  const people = { calls };
  for (const name of Object.keys(calls)) people[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return people;
}

async function withRun(render, setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const service = setup.service === undefined ? sessionRunTestService() : setup.service;
  const cleanup = render(main, { session: sessionTestId(1), ...setup, service });
  const view = { main, service, cleanup,
    openFold: (selector) => {
      const fold = main.querySelector(selector);
      if (!fold.open) fold.querySelector("summary").click();
    },
    row: (player) => main.querySelector(`[data-checkin-row="${player}"]`),
    mark: (player, attendance) => main.querySelector(`[data-checkin-mark-as="${attendance}"][data-player-id="${player}"]`),
    action: (action) => main.querySelector(`[data-checkin-action="${action}"]`),
    status: () => main.querySelector("[data-sessions-status]"),
    error: () => main.querySelector("[data-sessions-error]"),
    text: () => main.textContent.replace(/\s+/g, " ").trim() };
  try { await sessionTestSettle(); await run(view); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}
const withCheckIn = (setup, run) => withRun(sessionCheckInView, setup, run);
function submit(form) { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }

testAsync("[check-in] leave notices stay separate from seats and use plain text for the reason", async (t) => {
  const service = sessionRunTestService({ admin: true, session: { started: false } });
  const detail = service.detail;
  let visible = true;
  const reason = "<em>Personal</em> & travel";
  service.detail = async (...args) => ({ ...await detail(...args), players: [{ id: RUN_SAM }], canViewLeaveReasons: visible,
    leaves: [{ display_name: "Alex", reason, team_name: "Navy", cancelled_at: "2030-06-10T18:00:00Z" }] });
  await withCheckIn({ service }, async (view) => {
    const fold = view.main.querySelector("[data-checkin-leaves]");
    t.equal(fold.open, false);
    view.openFold("[data-checkin-leaves]");
    t.equal(fold.querySelector("[data-checkin-leave-reason]").textContent, reason);
    t.equal(fold.querySelector("em"), null);
    t.equal(fold.querySelector("time").dateTime, "2030-06-10T18:00:00Z");
    t.equal(fold.textContent.includes("Navy"), true);
    t.equal(fold.querySelector("[data-checkin-row]"), null);
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-remove]"), null);
    t.equal(!!view.row(RUN_LEE).querySelector("[data-checkin-remove]"), true);
  });
  visible = false;
  await withCheckIn({ service }, async (view) => {
    t.equal(view.main.querySelector("[data-checkin-leaves]"), null);
    t.equal(view.text().includes(reason), false);
  });
});

testAsync("[check-in] the roster shows who is signed up, their marks and who is waiting", async (t) => {
  await withCheckIn({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Roster: Invented pickup 1");
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "On the list 3 · Played 3");
    t.equal(view.main.querySelector("[data-checkin-rule]").textContent,
      "The list was locked at kick-off: nobody can be taken off it now, and everyone on it counts as having played.");
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 3);
    const sam = view.row(RUN_SAM).textContent.replace(/\s+/g, " ").trim();
    t.equal(sam, "#7 Sam Example CM");
    t.equal(view.main.querySelectorAll("[data-checkin-mark-as]").length, 0, "nobody is ticked off: there is nothing to press");
    t.equal(view.main.querySelector("[data-checkin-mark]"), null);
    t.equal(view.main.querySelector("[data-checkin-waiting]").children[0].textContent, "Pat Example");
    t.equal(view.main.querySelector("[data-checkin-seat]"), null, "a captain of a session without teams seats nobody");
    t.equal(view.main.querySelector("#walkin-title"), null, "walk-ins are for admins");
    t.equal(view.action("preview").textContent, "Finish session");
    t.equal(view.service.calls.detail[0][0], sessionTestId(1));
    t.equal(view.main.querySelector('a[href="#/sessions/run"]').textContent, "Sessions to finish");
    // The page starts with its heading, not with a card; the rule and Reload come after the names.
    t.equal(view.main.querySelector("header").classList.contains("app-state"), false);
    const last = view.row(RUN_KIM);
    for (const part of [view.main.querySelector("[data-checkin-rule]"), view.action("reload")]) {
      t.assert(Boolean(last.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING), "after the list");
    }
  });
});

testAsync("[check-in] a player is one line, the name and the team; what can be done opens under it when it is tapped", async (t) => {
  const service = sessionRunTestService({ admin: true, roster: runTeamRoster(),
    session: { started: false, capacity: 4, teams: runTeams() } });
  await withCheckIn({ service, people: sessionRunTestPeople() }, async (view) => {
    const row = view.row(RUN_SAM);
    const manage = row.querySelector("[data-checkin-manage]");
    t.equal(manage.open, false, "closed until the line is tapped");
    t.equal(manage.querySelector("summary").textContent.replace(/\s+/g, " ").trim(), "Sam Example Black");
    t.equal(row.querySelector(".app-checkin-name").textContent.trim(), "Sam Example");
    t.equal(row.querySelector("[data-checkin-team-name]").textContent, "Black");
    const controls = manage.querySelector(".app-checkin-controls");
    t.assert(controls.contains(row.querySelector(`[data-checkin-team="${RUN_SAM}"]`)), "another team is chosen under the line");
    const off = row.querySelector(`[data-checkin-remove="${RUN_SAM}"]`);
    t.assert(controls.contains(off));
    // The button is short; what it does to whom is its name for a screen reader.
    t.equal(off.textContent, "Take off");
    t.equal(off.getAttribute("aria-label"), "Take Sam Example off the list");
    t.equal(view.row(RUN_KIM).querySelector("summary").textContent.replace(/\s+/g, " ").trim(), "Kim Example no account White");
  });
  // A player nothing can be done with is the line alone: a captain's roster of a session without teams.
  await withCheckIn({}, async (view) => {
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-manage]"), null);
    t.equal(view.row(RUN_SAM).querySelector("p[data-checkin-line]").textContent.replace(/\s+/g, " ").trim(), "#7 Sam Example CM");
  });
  // After kick-off an admin still moves a player, and takes nobody off.
  const started = sessionRunTestService({ admin: true, roster: runTeamRoster(), session: { capacity: 4, teams: runTeams() } });
  await withCheckIn({ service: started, people: sessionRunTestPeople() }, async (view) => {
    const manage = view.row(RUN_SAM).querySelector("[data-checkin-manage]");
    t.assert(manage.querySelector(`[data-checkin-team="${RUN_SAM}"]`));
    t.equal(manage.querySelector("[data-checkin-remove]"), null);
  });
});

testAsync("[check-in] with finishing left out, the roster has no Finish section, asks for no preview, and leads back to Manage", async (t) => {
  await withCheckIn({ finish: false }, async (view) => {
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 3);
    t.equal(view.action("preview"), null);
    t.equal(view.main.querySelector("#finish-title"), null);
    t.assert(!view.text().includes("Finish"), view.text());
    t.equal(view.main.querySelector('a[href="#/sessions/run"]'), null);
    t.equal(view.main.querySelector('a[href="#/manage"]').textContent, "Manage sessions");
    t.equal(view.main.querySelector(`a[href="#/sessions/${sessionTestId(1)}"]`).textContent, "Session page");
    t.equal(view.service.calls.preview.length, 0);
  });
  // The screen needs nothing of finishing from its service.
  const bare = sessionRunTestService({ admin: true });
  delete bare.preview; delete bare.finish;
  await withCheckIn({ service: bare, people: sessionRunTestPeople(), finish: false }, async (view) => {
    t.equal(view.error().hidden, true);
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 3);
    t.assert(view.main.querySelector("#walkin-title"), "an admin still adds people");
  });
  // A session that was finished earlier shows its list, and what was charged is not asked for.
  const locked = sessionRunTestService({ session: { status: "locked" } });
  await withCheckIn({ service: locked, finish: false }, async (view) => {
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 3);
    t.equal(view.main.querySelector("[data-checkin-finished]"), null);
    t.equal(locked.calls.preview.length, 0);
  });
  // With finishing, the same finished session shows what was charged, as before.
  const shown = sessionRunTestService({ session: { status: "locked" } });
  await withCheckIn({ service: shown }, async (view) => {
    t.assert(view.main.querySelector("[data-checkin-finished]"));
    t.equal(shown.calls.preview.length, 1);
  });
});

testAsync("[check-in] the club does not take roll: the roster has nothing to tick, before or after kick-off", async (t) => {
  await withCheckIn({ service: sessionRunTestService({ session: { started: false } }) }, async (view) => {
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "Signed up 3");
    t.equal(view.main.querySelector("[data-checkin-rule]").textContent,
      "The list is the attendance. It is locked at kick-off: after that nobody can be taken off, and everyone on it counts as having played.");
    t.equal(view.main.querySelectorAll("[data-checkin-mark-as]").length, 0);
    t.equal(view.service.calls.mark.length, 0);
  });
  await withCheckIn({}, async (view) => {
    t.equal(view.main.querySelectorAll("[data-checkin-mark-as]").length, 0);
    t.equal(view.action("all-present"), null);
    t.equal(view.service.calls.mark.length, 0);
  });
});

testAsync("[check-in] an absence or an excuse recorded in the database is still shown and counted", async (t) => {
  await withCheckIn({}, async (view) => {
    view.service.state.roster.find((row) => row.player_id === RUN_KIM).attendance = "absent";
    view.service.state.roster.find((row) => row.player_id === RUN_LEE).attendance = "excused";
    view.action("reload").click();
    await sessionTestSettle();
    t.equal(view.row(RUN_KIM).querySelector("[data-checkin-mark]").textContent, "Absent");
    t.equal(view.row(RUN_LEE).querySelector("[data-checkin-mark]").textContent, "Excused");
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-mark]"), null);
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "On the list 3 · Played 1 · Absent 1 · Excused 1");
  });
});

testAsync("[check-in] an account that may not check in sees no roster", async (t) => {
  await withCheckIn({ service: sessionRunTestService({ canCheckIn: false }) }, async (view) => {
    t.equal(view.error().textContent, "Only admins and this session's captains can open the roster.");
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 0);
    t.equal(view.main.querySelectorAll("button").length, 0);
  });
});

testAsync("[check-in] an admin finds a player by name and adds them, and the full session grows by one", async (t) => {
  const people = sessionRunTestPeople();
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people }, async (view) => {
    view.openFold("[data-walkin-fold]");
    const search = view.main.querySelector("[data-walkin-search]");
    search.elements.namedItem("q").value = "Example";
    submit(search);
    await sessionTestSettle();
    t.equal(people.calls.find[0][0], "Example");
    const results = [...view.main.querySelector("[data-walkin-results]").children].map((item) => item.textContent.replace(/\s+/g, " ").trim());
    t.equal(results.join("|"), "Sam Example already signed up|Pat Example Session limit: 3 → 4 Add Pat Example");
    t.equal(view.status().textContent, "2 found.");
    view.main.querySelector(`[data-walkin-add="${RUN_PAT}"]`).click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.addPlayer[0].slice(0, 2)), JSON.stringify([sessionTestId(1), RUN_PAT]));
    t.equal(view.service.calls.addPlayer[0][2].present, false, "nobody is marked present: being on the list is what counts");
    t.equal(view.service.calls.addPlayer[0][2].team, null);
    t.equal(view.status().textContent, "Pat Example is added to the list.");
    t.equal(view.service.state.session.capacity, 4);
    t.equal(view.main.querySelector("#walkin-present"), null);
    t.assert(view.main.querySelector('[aria-labelledby="walkin-title"]').textContent.includes("Someone added after kick-off counts as having played."));
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "On the list 4 · Played 4");
    t.equal(view.main.querySelector("[data-checkin-waiting]"), null);
    t.equal(view.main.querySelector("[data-walkin-results]"), null, "old results are cleared after adding");
  });
});

testAsync("[check-in] a guest is recorded once, then added to the list", async (t) => {
  const people = sessionRunTestPeople();
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people }, async (view) => {
    const guest = view.main.querySelector("[data-walkin-guest]");
    submit(guest);
    await sessionTestSettle();
    t.equal(view.error().textContent, "Type the guest's name.");
    t.equal(people.calls.addGuest.length, 0);
    view.main.querySelector("[data-walkin-guest]").elements.namedItem("name").value = "Guest G";
    submit(view.main.querySelector("[data-walkin-guest]"));
    await sessionTestSettle();
    t.equal(people.calls.addGuest[0][0], "Guest G");
    t.equal(view.service.calls.addPlayer[0][1], RUN_GUEST);
    t.equal(view.status().textContent, "Guest G is added as a guest.");
    t.assert(view.row(RUN_GUEST).textContent.includes("Guest G"));
  });
});

testAsync("[check-in] a guest who was recorded but not added is reported as such", async (t) => {
  const people = sessionRunTestPeople();
  const service = sessionRunTestService({ admin: true }, { addPlayer: async () => { throw sessionTestError("conflict"); } });
  await withCheckIn({ service, people }, async (view) => {
    view.main.querySelector("[data-walkin-guest]").elements.namedItem("name").value = "Guest G";
    submit(view.main.querySelector("[data-walkin-guest]"));
    await sessionTestSettle();
    t.assert(view.error().textContent.startsWith("The guest was recorded but could not be added to this session."), view.error().textContent);
  });
});

testAsync("[check-in] a search needs two letters, and a search that finds nobody says so", async (t) => {
  const people = sessionRunTestPeople({ find: async (text) => {
    if (text.trim().length < 2) throw sessionTestError("invalid_session");
    return [];
  } });
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people }, async (view) => {
    view.main.querySelector("[data-walkin-search]").elements.namedItem("q").value = "x";
    submit(view.main.querySelector("[data-walkin-search]"));
    await sessionTestSettle();
    t.equal(view.error().textContent, "Type at least two letters of the name, or one Chinese character.");
    view.main.querySelector("[data-walkin-search]").elements.namedItem("q").value = "Nobody";
    submit(view.main.querySelector("[data-walkin-search]"));
    await sessionTestSettle();
    t.equal(view.status().textContent, "No player has that name.");
    t.equal(view.main.querySelector("[data-walkin-none]").textContent, "No player has that name.");
  });
});

testAsync("[check-in] typing a name finds players with no button pressed, and the field keeps the keyboard and its text", async (t) => {
  const both = [{ id: RUN_SAM, display_name: "Sam Example" }, { id: RUN_PAT, display_name: "Pat Example" }];
  const people = sessionRunTestPeople({ find: async (text) => both.filter((person) => person.display_name.toLowerCase().includes(text.trim().toLowerCase())) });
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people, searchDelay: 0 }, async (view) => {
    const field = () => view.main.querySelector("#walkin-q");
    view.openFold("[data-walkin-fold]");
    const type = async (text) => {
      const input = field();
      input.focus();
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await sessionTestSettle();
    };
    t.equal(view.main.querySelector(`#${field().getAttribute("aria-describedby")}`).textContent,
      "The name on the lists, or the Chinese name. Results appear as you type.");
    const typedInto = field();
    await type("Ex");
    t.equal(people.calls.find.length, 1);
    t.equal(people.calls.find[0][0], "Ex");
    t.equal(field(), typedInto, "the page was not drawn again: the field is the one that was typed into");
    t.equal(document.activeElement, typedInto, "the keyboard stays in the field");
    t.equal(typedInto.disabled, false);
    t.equal(typedInto.value, "Ex");
    const found = view.main.querySelector("[data-walkin-found]");
    t.equal(found.getAttribute("aria-live"), "polite", "a screen reader hears the results");
    t.equal([...found.querySelector("[data-walkin-results]").children].map((item) => item.textContent.replace(/\s+/g, " ").trim()).join("|"),
      "Sam Example already signed up|Pat Example Session limit: 3 → 4 Add Pat Example");
    t.equal(view.status().textContent, "", "no message covers the screen's bottom edge while typing");
    // One letter is too little to search for: nothing is asked, nothing is complained about, and the old answer goes.
    await type("E");
    t.equal(people.calls.find.length, 1);
    t.equal(found.children.length, 0);
    t.equal(view.error().hidden, true);
    await type("Zed");
    t.equal(view.main.querySelector("[data-walkin-none]").textContent, "No player has that name.");
    // A player found by typing is added like any other, and the search starts again empty.
    await type("Pat");
    view.main.querySelector(`[data-walkin-add="${RUN_PAT}"]`).click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "Pat Example is added to the list.");
    t.equal(field().value, "");
    t.equal(view.main.querySelector("[data-walkin-results]"), null);
  });
});

testAsync("[check-in] a player is found by the Chinese name, from one character, and that name stands beside the name", async (t) => {
  const everyone = [{ id: RUN_SAM, display_name: "Sam Example", chinese_name: null }, { id: RUN_PAT, display_name: "Pat Example", chinese_name: "帕特" }];
  const people = sessionRunTestPeople({ find: async (text) => everyone.filter((person) =>
    `${person.display_name} ${person.chinese_name || ""}`.toLowerCase().includes(text.trim().toLowerCase())) });
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people, searchDelay: 0 }, async (view) => {
    view.openFold("[data-walkin-fold]");
    const type = async (text) => {
      const input = view.main.querySelector("#walkin-q");
      input.focus();
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await sessionTestSettle();
    };
    await type("帕");
    t.equal(people.calls.find.length, 1, "one Chinese character is searched for");
    t.equal(people.calls.find[0][0], "帕");
    const row = view.main.querySelector("[data-walkin-results] li");
    t.equal(row.textContent.replace(/\s+/g, " ").trim(), "Pat Example 帕特 Session limit: 3 → 4 Add Pat Example");
    const alias = row.querySelector("[data-walkin-alias]");
    t.equal(alias.textContent, "帕特");
    t.equal(`${alias.getAttribute("lang")} ${alias.getAttribute("translate")}`, "zh-Hans no", "a name is in its own language and is never translated");
    // One Latin letter is still too little: nothing is asked, and the results go.
    await type("p");
    t.equal(people.calls.find.length, 1);
    t.equal(view.main.querySelector("[data-walkin-found]").children.length, 0);
    // A player with no Chinese name shows none.
    await type("Sam");
    t.equal(view.main.querySelector("[data-walkin-results] li").textContent.replace(/\s+/g, " ").trim(), "Sam Example already signed up");
    t.equal(view.main.querySelector("[data-walkin-alias]"), null);
  });
});

testAsync("[check-in] after Enter the field keeps the name; an answer that arrives after the page was drawn again is dropped", async (t) => {
  const people = sessionRunTestPeople();
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people, searchDelay: 60000 }, async (view) => {
    view.openFold("[data-walkin-fold]");
    const search = view.main.querySelector("[data-walkin-search]");
    const input = search.elements.namedItem("q");
    input.value = "Example";
    input.dispatchEvent(new Event("input", { bubbles: true }));   // typed, and Enter before the pause is over
    submit(search);
    await sessionTestSettle();
    t.equal(people.calls.find.length, 1, "one search, not two");
    t.equal(view.status().textContent, "2 found.");
    t.equal(view.main.querySelector("#walkin-q").value, "Example", "the name the results are for stays in the field");
  });
  const gate = sessionTestGate();
  const slow = sessionRunTestPeople({ find: () => gate.promise });
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people: slow, searchDelay: 0 }, async (view) => {
    const input = view.main.querySelector("#walkin-q");
    input.value = "Pat";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await sessionTestSettle();
    t.equal(slow.calls.find.length, 1);
    view.action("reload").click();   // the roster is read and drawn again while the answer is on the way
    await sessionTestSettle();
    gate.resolve([{ id: RUN_PAT, display_name: "Pat Example" }]);
    await sessionTestSettle();
    t.equal(view.main.querySelector("[data-walkin-results]"), null, "the late answer is not shown");
    t.equal(view.main.querySelector("#walkin-q").value, "Pat", "the field keeps what was typed");
    t.equal(view.error().hidden, true);
  });
  const quiet = sessionRunTestPeople();
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people: quiet, searchDelay: 0 }, async (view) => {
    const input = view.main.querySelector("#walkin-q");
    input.value = "Pat";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    view.cleanup();
    await sessionTestSettle();
    t.equal(quiet.calls.find.length, 0, "nothing is asked for after the page was left");
  });
});

testAsync("[check-in] finishing shows who played first, then writes exactly that", async (t) => {
  await withCheckIn({}, async (view) => {
    t.equal(view.main.querySelector("[data-finish-intro]").textContent,
      "Finishing makes the attendance final and writes the fee for each player who played. You see the list first.");
    // An absence recorded in the database (no screen records one) is left out of those who played.
    view.service.state.roster.find((row) => row.player_id === RUN_KIM).attendance = "absent";
    view.action("reload").click();
    await sessionTestSettle();
    view.action("preview").click();
    await sessionTestSettle();
    t.equal(view.service.calls.finish.length, 0, "the preview writes nothing");
    t.equal(view.main.querySelector("[data-finish-played]").textContent, "Played (2)");
    t.equal(view.main.querySelector("[data-finish-not-played]").textContent, "Did not play (1)");
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "To be written: 2 charges, $10.00 in total.");
    const text = view.text();
    t.assert(text.includes("Fee: $5.00 for each player who played."), text);
    t.assert(text.includes("Lee Example: $5.00, billed to Pat Example (parent)"), text);
    t.assert(text.includes("Sam Example: $5.00") && text.includes("Kim Example: absent") && !text.includes("not marked"), text);
    t.assert(text.includes("After this, attendance cannot be changed, and the charges appear on members' bills."), text);
    t.equal(view.action("finish").textContent, "Finalise and write charges");
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.finish[0].slice(0, 3)), JSON.stringify([sessionTestId(1), 2, 10]));
    t.equal(view.status().textContent, "Finished. Attendance is final. Written: 2 charges, $10.00 in total.");
    t.equal(view.main.querySelector("[data-checkin-finished]").textContent, "This session is finished. Attendance is final.");
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "Written: 2 charges, $10.00 in total.");
    t.equal(view.service.state.roster.find((row) => row.player_id === RUN_SAM).attendance, "present", "everyone on the list is recorded as present");
    t.equal(view.row(RUN_KIM).querySelector("[data-checkin-mark]").textContent, "Absent");
    t.equal(view.action("finish"), null);
  });
});

testAsync("[check-in] one player charged is one charge, and with no fee set finishing only records who played", async (t) => {
  await withCheckIn({}, async (view) => {
    view.service.state.roster.find((row) => row.player_id === RUN_LEE).attendance = "absent";
    view.service.state.roster.find((row) => row.player_id === RUN_KIM).attendance = "excused";
    view.action("reload").click();
    await sessionTestSettle();
    view.action("preview").click();
    await sessionTestSettle();
    t.assert(view.text().includes("Sam Example: $5.00"), view.text());
    t.assert(view.text().includes("Kim Example: excused") && view.text().includes("Lee Example: absent"), view.text());
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "To be written: 1 charge, $5.00 in total.");
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "Finished. Attendance is final. Written: 1 charge, $5.00 in total.");
  });
  await withCheckIn({ service: sessionRunTestService({ fee: 0, session: { fee: 0 } }) }, async (view) => {
    t.equal(view.main.querySelector("[data-finish-intro]").textContent, "Finishing makes the attendance final. You see the list first.");
    view.action("preview").click();
    await sessionTestSettle();
    t.assert(view.text().includes("No fee is set for this session, so nobody is charged."), view.text());
    t.equal(view.main.querySelector("[data-finish-played]").textContent, "Played (3)");
    t.equal(view.main.querySelector("[data-finish-not-played]").textContent, "Did not play (0)");
    t.equal(view.main.querySelector("[data-finish-total]"), null, "no charge, so no total");
    t.equal([...view.main.querySelectorAll('[aria-labelledby="finish-title"] li')].map((item) => item.textContent.trim()).join("|"),
      "Kim Example|Lee Example|Sam Example", "with no fee each line is a name");
    t.assert(view.text().includes("After this, attendance cannot be changed."), view.text());
    t.equal(view.action("finish").textContent, "Finalise attendance");
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.finish[0].slice(1, 3)), JSON.stringify([0, 0]));
    t.equal(view.status().textContent, "Finished. Attendance is final. No charge was written.");
    t.equal(view.service.state.roster.find((row) => row.player_id === RUN_SAM).attendance, "present");
  });
});

testAsync("[check-in] if attendance changed after the preview, nothing is written and the new preview is shown", async (t) => {
  await withCheckIn({}, async (view) => {
    view.action("preview").click();
    await sessionTestSettle();
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "To be written: 3 charges, $15.00 in total.");
    // The list changes in the database after the preview was shown.
    view.service.state.roster.find((row) => row.player_id === RUN_LEE).attendance = "absent";
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(view.service.state.session.status, "published", "the session was not finished");
    t.assert(view.error().textContent.startsWith("Attendance changed after this preview was shown."), view.error().textContent);
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "To be written: 2 charges, $10.00 in total.");
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "Finished. Attendance is final. Written: 2 charges, $10.00 in total.");
  });
});

testAsync("[check-in] the preview can be left, and a second finish reports that nothing was written twice", async (t) => {
  await withCheckIn({}, async (view) => {
    view.action("preview").click();
    await sessionTestSettle();
    t.equal(view.main.querySelector("[data-finish-played]").textContent, "Played (3)");
    view.action("back").click();
    t.equal(view.main.querySelector("[data-finish-played]"), null);
    t.equal(view.action("preview").textContent, "Finish session");
  });
  const service = sessionRunTestService({}, { finish: async () => ({ alreadyFinished: true, players: 2, total: 10 }) });
  await withCheckIn({ service }, async (view) => {
    view.action("preview").click();
    await sessionTestSettle();
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(view.status().textContent,
      "This session was already finished: 2 charges, $10.00 in total. Nothing was written twice.");
  });
});

testAsync("[check-in] before kick-off there is the roster but no finishing, and a cancelled session has neither rule nor finishing", async (t) => {
  await withCheckIn({ service: sessionRunTestService({ session: { started: false } }) }, async (view) => {
    t.equal(view.main.querySelector("[data-finish-early]").textContent, "A session can be finished after kick-off.");
    t.equal(view.action("preview"), null);
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 3);
  });
  await withCheckIn({ service: sessionRunTestService({ session: { status: "cancelled" } }) }, async (view) => {
    t.assert(view.text().includes("This session is cancelled. Nobody played and nobody is charged."), view.text());
    t.equal(view.main.querySelector("[data-checkin-rule]"), null, "nobody played a cancelled session");
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "Signed up 3");
    t.equal(view.action("preview"), null);
  });
});

testAsync("[check-in] a session marked as played keeps its marks and can still be finished", async (t) => {
  const roster = [
    { player_id: RUN_SAM, display_name: "Sam Example", jersey_number: null, positions: [], participation: "player",
      status: "registered", attendance: "present", late_cancel: false, registered_at: "2030-06-10T18:00:00+00:00", billable: true },
    { player_id: RUN_KIM, display_name: "Kim Example", jersey_number: null, positions: [], participation: "player",
      status: "registered", attendance: "unknown", late_cancel: false, registered_at: "2030-06-10T18:01:00+00:00", billable: true }];
  await withCheckIn({ service: sessionRunTestService({ admin: true, session: { status: "completed" }, roster }),
    people: sessionRunTestPeople() }, async (view) => {
    t.assert(view.main.querySelector("[data-checkin-played]").textContent.startsWith("This session is marked as played"));
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "On the list 2 · Played 2");
    t.assert(view.main.querySelector("[data-checkin-rule]").textContent.startsWith("The list was locked at kick-off"));
    t.equal(view.main.querySelector("#walkin-title"), null, "no walk-ins once played");
    t.equal(view.main.querySelector("[data-checkin-finished]"), null, "it is not shown as finished");
    t.equal(view.service.calls.preview.length, 0, "nothing is previewed until asked");
    view.action("preview").click();
    await sessionTestSettle();
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "To be written: 2 charges, $10.00 in total.");
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "Finished. Attendance is final. Written: 2 charges, $10.00 in total.");
    t.equal(view.main.querySelector("[data-checkin-finished]").textContent, "This session is finished. Attendance is final.");
  });
});

testAsync("[check-in] refusals are explained, and the roster is read again", async (t) => {
  const service = sessionRunTestService({ admin: true }, { addPlayer: async () => { throw sessionTestError("conflict"); } });
  await withCheckIn({ service, people: sessionRunTestPeople() }, async (view) => {
    view.openFold("[data-walkin-fold]");
    const search = view.main.querySelector("[data-walkin-search]");
    search.elements.namedItem("q").value = "Example";
    submit(search);
    await sessionTestSettle();
    view.main.querySelector(`[data-walkin-add="${RUN_PAT}"]`).click();
    await sessionTestSettle();
    t.equal(view.error().textContent, "This sign-up can no longer be changed here. Reload to see where it stands.");
    t.equal(service.calls.detail.length, 2);
    t.assert(!view.action("reload").disabled);
  });
  await withCheckIn({ session: "not-an-id" }, async (view) => {
    t.equal(view.service.calls.detail.length, 0);
    t.equal(view.error().textContent, "This session is not available. It may have been removed.");
  });
});

testAsync("[run list] sessions past kick-off are listed with their counts and a way in", async (t) => {
  await withRun(sessionsRunView, {}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Sessions to finish");
    const row = view.main.querySelector("[data-run-row]");
    t.assert(row.textContent.includes("Invented pickup 1"));
    t.assert(row.textContent.includes("On the list 3 · Played 3"), row.textContent);
    t.equal(row.querySelector("a").getAttribute("href"), `#/sessions/${sessionTestId(1)}/check-in`);
    t.equal(row.querySelector("a").textContent, "Open the roster");
    t.equal(view.service.calls.toFinish.length, 1);
  });
  const empty = sessionRunTestService({}, { toFinish: async () => ({ sessions: [] }) });
  await withRun(sessionsRunView, { service: empty }, async (view) => {
    t.assert(view.text().includes("Nothing to finish."), view.text());
  });
  const failing = sessionRunTestService({}, { toFinish: async () => { throw sessionTestError("access_denied"); } });
  await withRun(sessionsRunView, { service: failing }, async (view) => {
    t.equal(view.error().hidden, false);
    t.equal(view.main.querySelectorAll("[data-run-row]").length, 0);
  });
});

testAsync("[sessions list] where sessions are finished one by one, people who run sessions are told how many wait to be finished", async (t) => {
  const mount = async (service, check, options = { finishing: true }) => {
    const main = document.createElement("main"); document.body.append(main);
    const cleanup = sessionsView(main, { service, ...options });
    try { await sessionTestSettle(); check(main); } finally { cleanup(); main.remove(); }
  };
  const due = (count) => {
    const service = sessionTestService();
    service.dueCalls = 0;
    service.toFinish = async () => { service.dueCalls += 1; return { sessions: Array.from({ length: count }, () => ({})) }; };
    return service;
  };
  const one = due(1);
  await mount(one, (main) => {
    const link = main.querySelector("[data-sessions-due] a");
    t.equal(link.textContent, "1 session is waiting to be finished");
    t.equal(link.getAttribute("href"), "#/sessions/run");
  });
  await mount(due(3), (main) => t.equal(main.querySelector("[data-sessions-due] a").textContent, "3 sessions are waiting to be finished"));
  await mount(due(0), (main) => t.equal(main.querySelector("[data-sessions-due]").textContent, ""));
  const failing = sessionTestService();
  failing.toFinish = async () => { throw sessionTestError("load_failed"); };
  await mount(failing, (main) => {
    t.equal(main.querySelector("[data-sessions-due]").textContent, "");
    t.equal(main.querySelectorAll("[data-session-row]").length, 1, "the list still stands");
    t.equal(main.querySelector("[data-sessions-error]").hidden, true);
  });
  const signedOut = sessionTestService({ players: [], signedIn: false });
  signedOut.dueCalls = 0;
  signedOut.toFinish = async () => { signedOut.dueCalls += 1; return { sessions: [] }; };
  await mount(signedOut, () => t.equal(signedOut.dueCalls, 0, "signed-out visitors are not asked"));
  // Where sessions are not finished one by one, which is how the app ships: no line, whatever the database
  // would answer, and the database is not asked. The page the line leads to is not there then.
  for (const options of [{}, { finishing: false }, { finishing: "yes" }, { finishing: 1 }]) {
    const waiting = due(1);
    await mount(waiting, (main) => {
      t.equal(main.querySelector("[data-sessions-due]").textContent, "", JSON.stringify(options));
      t.equal(main.querySelector('a[href="#/sessions/run"]'), null, JSON.stringify(options));
      t.equal(waiting.dueCalls, 0, `${JSON.stringify(options)}: nothing is asked`);
      t.equal(main.querySelectorAll("[data-session-row]").length, 1, "the list is as it was");
    }, options);
  }
});

testAsync("[session page] the people who run a session get a link to its check-in", async (t) => {
  const mount = async (service, check) => {
    const main = document.createElement("main"); document.body.append(main);
    const cleanup = sessionDetailView(main, { service, session: sessionTestId(1) });
    try { await sessionTestSettle(); check(main); } finally { cleanup(); main.remove(); }
  };
  await mount(sessionTestService({ players: [SESSION_TEST_ME], viewer: { canCheckIn: true } }), (main) => {
    t.equal(main.querySelector("[data-session-check-in]").getAttribute("href"), `#/sessions/${sessionTestId(1)}/check-in`);
  });
  await mount(sessionTestService(), (main) => t.equal(main.querySelector("[data-session-check-in]"), null));
});


const RUN_BLACK = sessionTestId(801);
const RUN_WHITE = sessionTestId(802);
const runTeams = () => [{ id: RUN_BLACK, name: "Black", capacity: 2, taken: 2 }, { id: RUN_WHITE, name: "White", capacity: 2, taken: 1 }];
const runTeamRoster = () => [
  { player_id: RUN_SAM, display_name: "Sam Example", jersey_number: null, positions: [], participation: "player", status: "registered",
    attendance: "unknown", late_cancel: false, registered_at: "2030-06-10T18:00:00+00:00", billable: true, team_id: RUN_BLACK },
  { player_id: RUN_LEE, display_name: "Lee Example", jersey_number: null, positions: [], participation: "player", status: "registered",
    attendance: "unknown", late_cancel: false, registered_at: "2030-06-10T18:01:00+00:00", billable: true, team_id: RUN_BLACK },
  { player_id: RUN_KIM, display_name: "Kim Example", jersey_number: null, positions: [], participation: "player", status: "registered",
    attendance: "unknown", late_cancel: false, registered_at: "2030-06-10T18:02:00+00:00", billable: false, team_id: RUN_WHITE },
  { player_id: RUN_PAT, display_name: "Pat Example", jersey_number: null, positions: [], participation: "player", status: "waitlisted",
    attendance: "unknown", late_cancel: false, registered_at: "2030-06-10T18:03:00+00:00", billable: true, team_id: null }];

testAsync("[check-in] the queue stays first and in order while local name and team filters combine", async (t) => {
  const teams = runTeams(); teams[1].outside = true;
  const roster = runTeamRoster();
  roster[2].display_name = "小林";
  roster[3].waiting_team_id = RUN_WHITE;
  roster.push(runRow(sessionTestId(915), "New Example", { status: "waitlisted", waiting_team_id: RUN_BLACK }));
  const service = sessionRunTestService({ admin: true, roster, session: { capacity: 4, teams, waiting: 2 } });
  const people = sessionRunTestPeople();
  await withCheckIn({ service, people, searchDelay: 0 }, async (view) => {
    view.main.style.width = "360px";
    const queue = view.main.querySelector("[data-checkin-queue]");
    t.assert(Boolean(queue.compareDocumentPosition(view.row(RUN_SAM)) & Node.DOCUMENT_POSITION_FOLLOWING));
    t.equal(queue.open, false);
    t.equal(queue.dataset.full, "false");
    t.assert(queue.querySelector("summary").textContent.includes("White · Pat Example"));
    view.openFold("[data-checkin-queue]");
    const input = view.main.querySelector("#roster-q");
    const type = (name) => {
      input.focus(); input.value = name; input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const filter = (team) => view.main.querySelector(`[data-roster-team="${team}"]`).click();
    const visible = () => [...view.main.querySelectorAll("[data-checkin-row]:not([hidden])")].map((row) => row.dataset.checkinRow).join();
    type(" sAM ");
    t.equal(visible(), RUN_SAM);
    t.equal(document.activeElement, input);
    filter("outside");
    t.equal(visible(), "");
    t.equal(view.main.querySelector("[data-roster-result]").textContent, "No matches on this roster.");
    type("林"); t.equal(visible(), RUN_KIM);
    type(""); t.equal(visible(), RUN_KIM);
    filter(RUN_BLACK); t.equal(visible(), `${RUN_SAM},${RUN_LEE}`);
    filter("all"); t.equal(visible(), `${RUN_SAM},${RUN_LEE},${RUN_KIM}`);
    await sessionTestSettle();
    t.equal(view.main.querySelector("#roster-q"), input);
    t.equal(view.main.querySelector("[data-walkin-fold]").open, false);
    t.equal(people.calls.find.length + people.calls.addGuest.length + service.calls.addPlayer.length + service.calls.move.length, 0);
    t.equal([...queue.querySelectorAll("[data-checkin-seat]")].map((button) => button.dataset.checkinSeat).join(), `${RUN_PAT},${sessionTestId(915)}`);
    t.assert(view.main.scrollWidth <= 360, `roster overflowed: ${view.main.scrollWidth}`);
  });
});

testAsync("[check-in] a full destination raises the limits even with room elsewhere; preview before every manual action", async (t) => {
  const service = sessionRunTestService({ admin: true, roster: runTeamRoster(), session: { capacity: 4, teams: runTeams() } });
  const people = sessionRunTestPeople();
  await withCheckIn({ service, people }, async (view) => {
    const select = (field, team) => { field.value = team; field.dispatchEvent(new Event("change", { bubbles: true })); };
    const warning = "Black limit: 2 → 3 · Session limit: 4 → 5";
    const kim = view.row(RUN_KIM);
    kim.querySelector("summary").click();
    select(kim.querySelector("select"), RUN_BLACK);
    t.equal(kim.querySelector("[data-checkin-impact]").textContent, warning);
    t.equal(kim.querySelector("[data-checkin-move]").hidden, false);
    select(kim.querySelector("select"), RUN_WHITE);
    t.equal(kim.querySelector("[data-checkin-move]").hidden, true);
    t.equal(kim.querySelector("[data-checkin-impact]").textContent, "");
    view.openFold("[data-checkin-queue]");
    const waiting = view.main.querySelector("[data-checkin-waiting]");
    t.equal(waiting.querySelector("[data-checkin-impact]").textContent, warning);
    select(waiting.querySelector("select"), RUN_WHITE);
    t.equal(waiting.querySelector("[data-checkin-impact]").textContent, "");
    view.openFold("[data-walkin-fold]");
    const team = view.main.querySelector("#walkin-team");
    t.equal(view.main.querySelector("#guest-impact").textContent, "", "automatic placement finds a free spot");
    select(team, RUN_BLACK);
    view.main.querySelector("#walkin-q").value = "Pat";
    submit(view.main.querySelector("[data-walkin-search]")); await sessionTestSettle();
    t.equal(view.main.querySelector("#walkin-team").value, RUN_BLACK, "Enter retains the destination");
    t.equal(view.main.querySelector("#guest-impact").textContent, warning);
    t.equal(view.main.querySelector("[data-walkin-results] [data-walkin-impact]").textContent, warning);
    select(team, RUN_WHITE);
    t.assert([...view.main.querySelectorAll("[data-walkin-impact]")].every((note) => !note.textContent));
    t.equal(service.calls.move.length + service.calls.addPlayer.length + people.calls.addGuest.length, 0);
  });
});

testAsync("[check-in] a full plain list highlights the queue; no queue panel or warnings on an unlimited empty list", async (t) => {
  const people = sessionRunTestPeople();
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people }, async (view) => {
    const queue = view.main.querySelector("[data-checkin-queue]");
    t.equal(queue.dataset.full, "true");
    t.equal(queue.querySelector("summary .app-checkin-impact").textContent, "Full. Adding a player raises the limit from 3 to 4.");
    view.openFold("[data-checkin-queue]");
    t.equal(queue.querySelector("[data-checkin-impact]").textContent, "Session limit: 3 → 4");
    t.equal(view.main.querySelector("#guest-impact").textContent, "Session limit: 3 → 4");
    t.equal(view.service.calls.addPlayer.length, 0);
    queue.querySelector("[data-checkin-seat]").click(); await sessionTestSettle();
    t.equal(view.service.calls.addPlayer[0][1], RUN_PAT);
    t.equal(view.main.querySelector("[data-checkin-queue]"), null);
  });
  const service = sessionRunTestService({ admin: true, session: { capacity: null, places_taken: 0, waiting: 0 }, roster: [] });
  await withCheckIn({ service, people }, async (view) => {
    t.equal(view.main.querySelector("[data-checkin-queue]"), null);
    t.equal(view.main.querySelector("#guest-impact").textContent, "");
  });
});

testAsync("[check-in] before kick-off an organiser moves players between teams and seats a waiting player", async (t) => {
  const service = sessionRunTestService({ admin: true, roster: runTeamRoster(),
    session: { started: false, capacity: 4, teams: runTeams() } });
  await withCheckIn({ service, people: sessionRunTestPeople() }, async (view) => {
    const select = view.main.querySelector(`[data-checkin-team="${RUN_SAM}"]`);
    t.equal(select.value, RUN_BLACK);
    t.equal([...select.options].map((option) => option.textContent).join("|"), "Black (2 of 2)|White (1 of 2)");
    view.openFold("[data-checkin-manage]");
    select.value = RUN_WHITE;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    t.equal(service.calls.move.length, 0, "selection alone never moves a player");
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-impact]").textContent, "", "White has space");
    view.row(RUN_SAM).querySelector("[data-checkin-move]").click();
    await sessionTestSettle();
    t.equal(JSON.stringify(service.calls.move[0].slice(0, 3)), JSON.stringify([sessionTestId(1), RUN_SAM, RUN_WHITE]));
    t.equal(view.status().textContent, "Sam Example is in White.");
    t.assert(view.row(RUN_KIM).textContent.includes("no account"), view.row(RUN_KIM).textContent);
    view.openFold("[data-checkin-queue]");
    const target = view.main.querySelector(`[data-waiting-team="${RUN_PAT}"]`);
    target.value = RUN_BLACK;
    target.dispatchEvent(new Event("change", { bubbles: true }));
    view.main.querySelector(`[data-checkin-seat="${RUN_PAT}"]`).click();
    await sessionTestSettle();
    t.equal(JSON.stringify(service.calls.move[1].slice(0, 3)), JSON.stringify([sessionTestId(1), RUN_PAT, RUN_BLACK]));
    t.equal(view.status().textContent, "Pat Example has a place in Black.");
    t.equal(view.main.querySelector("[data-checkin-waiting]"), null);
  });
});

testAsync("[check-in] a waiter who waits for a team is listed with that team, which is where an organiser seats them unless another is picked", async (t) => {
  // White is another club's team here, and Pat waits for it.
  const teams = () => [{ id: RUN_BLACK, name: "Black", capacity: 2, taken: 2, outside: false }, { id: RUN_WHITE, name: "White", capacity: 2, taken: 2, outside: true }];
  const roster = (team) => runTeamRoster().map((row) => (row.player_id === RUN_PAT && team ? { ...row, waiting_team_id: team } : row));
  const service = sessionRunTestService({ admin: true, roster: roster(RUN_WHITE), session: { started: false, capacity: 4, teams: teams() } });
  await withCheckIn({ service, people: sessionRunTestPeople() }, async (view) => {
    t.equal(view.main.querySelector(`[data-checkin-waiting-for="${RUN_PAT}"]`).textContent, "waiting for White");
    t.equal(view.main.querySelector(`[data-waiting-team="${RUN_PAT}"]`).value, RUN_WHITE, "the team to seat them in starts at the one they wait for");
    view.main.querySelector(`[data-checkin-seat="${RUN_PAT}"]`).click();
    await sessionTestSettle();
    t.equal(JSON.stringify(service.calls.move[0].slice(0, 3)), JSON.stringify([sessionTestId(1), RUN_PAT, RUN_WHITE]));
  });
  // The club's own teams are one line: named by both.
  await withCheckIn({ service: sessionRunTestService({ admin: true, roster: roster(RUN_BLACK), session: { started: false, capacity: 4, teams: runTeams() } }),
    people: sessionRunTestPeople() }, async (view) => {
    t.equal(view.main.querySelector(`[data-checkin-waiting-for="${RUN_PAT}"]`).textContent, "waiting for Black / White");
  });
  // A waiter without a team is listed as before, and the team to seat them in starts at the first.
  await withCheckIn({ service: sessionRunTestService({ admin: true, roster: roster(null), session: { started: false, capacity: 4, teams: runTeams() } }),
    people: sessionRunTestPeople() }, async (view) => {
    t.equal(view.main.querySelector("[data-checkin-waiting-for]"), null);
    t.equal(view.main.querySelector(`[data-waiting-team="${RUN_PAT}"]`).value, RUN_BLACK);
  });
});

testAsync("[check-in] before kick-off an admin adds a name to a team without marking it present, and takes a name off", async (t) => {
  const people = sessionRunTestPeople({ find: async () => [{ id: sessionTestId(915), display_name: "New Example" }] });
  const service = sessionRunTestService({ admin: true, roster: runTeamRoster(),
    session: { started: false, capacity: 4, teams: runTeams() } });
  await withCheckIn({ service, people }, async (view) => {
    t.equal(view.main.querySelector("#walkin-title").textContent, "Add someone to the list");
    t.equal(view.main.querySelector("#walkin-present"), null);
    view.main.querySelector("#walkin-team").value = RUN_WHITE;
    view.openFold("[data-walkin-fold]");
    const search = view.main.querySelector("[data-walkin-search]");
    search.elements.namedItem("q").value = "New";
    search.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    view.main.querySelector("#walkin-team").value = RUN_WHITE;
    view.main.querySelector(`[data-walkin-add="${sessionTestId(915)}"]`).click();
    await sessionTestSettle();
    t.equal(service.calls.addPlayer[0][2].present, false);
    t.equal(service.calls.addPlayer[0][2].team, RUN_WHITE);
    t.equal(view.status().textContent, "New Example is added to the list.");
    view.main.querySelector(`[data-checkin-remove="${RUN_LEE}"]`).click();
    await sessionTestSettle();
    t.equal(JSON.stringify(service.calls.removePlayer[0].slice(0, 2)), JSON.stringify([sessionTestId(1), RUN_LEE]));
    t.equal(view.status().textContent, "Lee Example is off the list.");
    t.equal(view.row(RUN_LEE), null);
  });
});

testAsync("[check-in] a captain moves players but adds and removes nobody; after kick-off nobody is taken off", async (t) => {
  const service = sessionRunTestService({ admin: false, roster: runTeamRoster(),
    session: { started: false, capacity: 4, teams: runTeams() } });
  await withCheckIn({ service }, async (view) => {
    t.assert(view.main.querySelector(`[data-checkin-team="${RUN_SAM}"]`), "a captain can move a player");
    t.equal(view.main.querySelector("[data-checkin-remove]"), null);
    t.equal(view.main.querySelector("#walkin-title"), null);
  });
  const started = sessionRunTestService({ admin: true, roster: runTeamRoster(), session: { capacity: 4, teams: runTeams() } });
  await withCheckIn({ service: started, people: sessionRunTestPeople() }, async (view) => {
    t.equal(view.main.querySelector("[data-checkin-remove]"), null, "the list is locked at kick-off");
    t.assert(view.main.querySelector("#walkin-title"), "an admin can still add someone who played");
  });
});
