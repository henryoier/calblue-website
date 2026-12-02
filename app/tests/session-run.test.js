import { sessionsRunView, sessionCheckInView } from "../views/session-run.js";
import { sessionsView, sessionDetailView } from "../views/sessions.js";
import { testAsync } from "./runner.js";
import { sessionTestService, sessionTestSummary, sessionTestSettle, sessionTestId, sessionTestError,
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
  const calls = { detail: [], mark: [], addPlayer: [], move: [], cancel: [], preview: [], finish: [], toFinish: [] };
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
    cancel: async (_id, player) => {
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

testAsync("[check-in] the roster shows who is signed up, their marks and who is waiting", async (t) => {
  await withCheckIn({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Check-in: Invented pickup 1");
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "Signed up 3 · Played 3 · Absent 0 · Excused 0");
    t.assert(view.main.querySelector("[data-checkin-rule]").textContent.startsWith("The list is the attendance"));
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 3);
    const sam = view.row(RUN_SAM).textContent.replace(/\s+/g, " ");
    t.assert(sam.includes("#7 Sam Example CM: Counts as played"), sam);
    t.equal(view.mark(RUN_SAM, "present").getAttribute("aria-pressed"), "false");
    t.equal(view.main.querySelector("[data-checkin-waiting]").children[0].textContent, "Pat Example");
    t.equal(view.main.querySelector("[data-checkin-seat]"), null, "a captain of a session without teams seats nobody");
    t.equal(view.main.querySelector("#walkin-title"), null, "walk-ins are for admins");
    t.equal(view.action("preview").textContent, "Finish session");
    t.equal(view.service.calls.detail[0][0], sessionTestId(1));
    t.equal(view.main.querySelector('a[href="#/sessions/run"]').textContent, "Sessions to finish");
  });
});

testAsync("[check-in] one tap marks a player, and the same tap again clears the mark", async (t) => {
  await withCheckIn({}, async (view) => {
    view.mark(RUN_SAM, "present").click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.mark[0].slice(0, 3)), JSON.stringify([sessionTestId(1), [RUN_SAM], "present"]));
    t.equal(view.mark(RUN_SAM, "present").getAttribute("aria-pressed"), "true");
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-mark]").textContent, "Present");
    t.equal(view.status().textContent, "Sam Example: present.");
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "Signed up 3 · Played 3 · Absent 0 · Excused 0");
    view.mark(RUN_KIM, "excused").click();
    await sessionTestSettle();
    t.equal(view.row(RUN_KIM).querySelector("[data-checkin-mark]").textContent, "Excused");
    view.mark(RUN_SAM, "present").click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.mark[2].slice(0, 3)), JSON.stringify([sessionTestId(1), [RUN_SAM], "unknown"]));
    t.equal(view.status().textContent, "Sam Example: counts as played.");
    t.equal(view.mark(RUN_SAM, "present").getAttribute("aria-pressed"), "false");
  });
});

testAsync("[check-in] the list is the attendance: only those who did not come are marked", async (t) => {
  await withCheckIn({}, async (view) => {
    t.equal(view.action("all-present"), null, "nobody has to be marked present");
    view.mark(RUN_KIM, "absent").click();
    await sessionTestSettle();
    t.equal(view.row(RUN_KIM).querySelector("[data-checkin-mark]").textContent, "Absent");
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-mark]").textContent, "Counts as played");
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent, "Signed up 3 · Played 2 · Absent 1 · Excused 0");
  });
  await withCheckIn({ service: sessionRunTestService({ session: { started: false } }) }, async (view) => {
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-mark]").textContent, "Not marked", "before kick-off nobody has played");
    t.equal(view.main.querySelector("[data-checkin-counts]").textContent,
      "Signed up 3 · Present 0 · Absent 0 · Excused 0 · Not marked 3");
    view.mark(RUN_SAM, "present").click();
    await sessionTestSettle();
    view.mark(RUN_SAM, "present").click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "Sam Example: not marked.");
  });
});

testAsync("[check-in] an account that may not check in sees no roster", async (t) => {
  await withCheckIn({ service: sessionRunTestService({ canCheckIn: false }) }, async (view) => {
    t.equal(view.error().textContent, "Only admins and this session's captains can check in.");
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 0);
    t.equal(view.main.querySelectorAll("button").length, 0);
  });
});

testAsync("[check-in] an admin finds a player by name and adds them, and the full session grows by one", async (t) => {
  const people = sessionRunTestPeople();
  await withCheckIn({ service: sessionRunTestService({ admin: true }), people }, async (view) => {
    const search = view.main.querySelector("[data-walkin-search]");
    search.elements.namedItem("q").value = "Example";
    submit(search);
    await sessionTestSettle();
    t.equal(people.calls.find[0][0], "Example");
    const results = [...view.main.querySelector("[data-walkin-results]").children].map((item) => item.textContent.replace(/\s+/g, " ").trim());
    t.equal(results.join("|"), "Sam Example already signed up|Pat Example Add Pat Example");
    t.equal(view.status().textContent, "2 found.");
    view.main.querySelector(`[data-walkin-add="${RUN_PAT}"]`).click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.addPlayer[0].slice(0, 2)), JSON.stringify([sessionTestId(1), RUN_PAT]));
    t.equal(view.service.calls.addPlayer[0][2].present, true, "after kick-off the box is ticked");
    t.equal(view.service.calls.addPlayer[0][2].team, null);
    t.equal(view.status().textContent, "Pat Example is added and marked present.");
    t.equal(view.service.state.session.capacity, 4);
    t.equal(view.row(RUN_PAT).querySelector("[data-checkin-mark]").textContent, "Present");
    t.equal(view.main.querySelector("[data-checkin-waiting]"), null);
    t.equal(view.main.querySelector("[data-walkin-results]"), null, "old results are cleared after adding");
  });
});

testAsync("[check-in] a guest is recorded once, then added and marked present", async (t) => {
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
    t.equal(view.status().textContent, "Guest G is added as a guest and marked present.");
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
    t.equal(view.error().textContent, "Type at least two letters of the name.");
    view.main.querySelector("[data-walkin-search]").elements.namedItem("q").value = "Nobody";
    submit(view.main.querySelector("[data-walkin-search]"));
    await sessionTestSettle();
    t.equal(view.status().textContent, "No player has that name.");
    t.equal(view.main.querySelector("[data-walkin-none]").textContent, "No player has that name.");
  });
});

testAsync("[check-in] finishing shows who played first, then writes exactly that", async (t) => {
  await withCheckIn({}, async (view) => {
    t.equal(view.main.querySelector("[data-finish-intro]").textContent,
      "Finishing makes the attendance final and writes the fee for each player who played. You see the list first.");
    view.mark(RUN_KIM, "absent").click();
    await sessionTestSettle();
    view.action("preview").click();
    await sessionTestSettle();
    t.equal(view.service.calls.finish.length, 0, "the preview writes nothing");
    t.equal(view.main.querySelector("[data-finish-played]").textContent, "Played (2)");
    t.equal(view.main.querySelector("[data-finish-not-played]").textContent, "Did not play (1)");
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "To be written: 2 charges, $10.00 in total.");
    const text = view.text();
    t.assert(text.includes("Fee: $5.00 for each player who played."), text);
    t.assert(text.includes("Lee Example: $5.00, billed to Pat Example (parent), not marked: on the list, so counted"), text);
    t.assert(text.includes("Sam Example: $5.00, not marked: on the list, so counted") && text.includes("Kim Example: absent"), text);
    t.assert(text.includes("After this, attendance cannot be changed, and the charges appear on members' bills."), text);
    t.equal(view.action("finish").textContent, "Finalise and write charges");
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.finish[0].slice(0, 3)), JSON.stringify([sessionTestId(1), 2, 10]));
    t.equal(view.status().textContent, "Finished. Attendance is final. Written: 2 charges, $10.00 in total.");
    t.equal(view.main.querySelector("[data-checkin-finished]").textContent, "This session is finished. Attendance is final.");
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "Written: 2 charges, $10.00 in total.");
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-mark]").textContent, "Present", "the unmarked are recorded as present");
    t.assert(!view.text().includes("not marked"), view.text());
    t.equal(view.main.querySelectorAll("[data-checkin-mark-as]").length, 0, "marks can no longer change");
    t.equal(view.action("finish"), null);
  });
});

testAsync("[check-in] one player charged is one charge, and with no fee set finishing only records who played", async (t) => {
  await withCheckIn({}, async (view) => {
    view.mark(RUN_LEE, "absent").click();
    await sessionTestSettle();
    view.mark(RUN_KIM, "excused").click();
    await sessionTestSettle();
    view.action("preview").click();
    await sessionTestSettle();
    t.assert(view.text().includes("Sam Example: $5.00, not marked: on the list, so counted"), view.text());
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
    t.assert(view.text().includes("Sam Example: not marked: on the list, so counted"), view.text());
    t.assert(view.text().includes("After this, attendance cannot be changed."), view.text());
    t.equal(view.action("finish").textContent, "Finalise attendance");
    view.action("finish").click();
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.finish[0].slice(1, 3)), JSON.stringify([0, 0]));
    t.equal(view.status().textContent, "Finished. Attendance is final. No charge was written.");
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-mark]").textContent, "Present");
  });
});

testAsync("[check-in] if attendance changed after the preview, nothing is written and the new preview is shown", async (t) => {
  await withCheckIn({}, async (view) => {
    view.mark(RUN_SAM, "present").click();
    await sessionTestSettle();
    view.action("preview").click();
    await sessionTestSettle();
    t.equal(view.main.querySelector("[data-finish-total]").textContent, "To be written: 3 charges, $15.00 in total.");
    // Someone else marks Lee absent on another phone.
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

testAsync("[check-in] before kick-off there is check-in but no finishing, and a cancelled session has neither", async (t) => {
  await withCheckIn({ service: sessionRunTestService({ session: { started: false } }) }, async (view) => {
    t.equal(view.main.querySelector("[data-finish-early]").textContent, "A session can be finished after kick-off.");
    t.equal(view.action("preview"), null);
    t.assert(view.mark(RUN_SAM, "present"), "attendance can be marked before kick-off");
  });
  await withCheckIn({ service: sessionRunTestService({ session: { status: "cancelled" } }) }, async (view) => {
    t.assert(view.text().includes("This session is cancelled. Nobody played and nobody is charged."), view.text());
    t.equal(view.row(RUN_SAM).querySelector("[data-checkin-mark]").textContent, "Not marked", "nobody played a cancelled session");
    t.equal(view.main.querySelectorAll("[data-checkin-mark-as]").length, 0);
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
    t.equal(view.main.querySelectorAll("[data-checkin-mark-as]").length, 0, "marks cannot change");
    t.equal(view.row(RUN_KIM).querySelector("[data-checkin-mark]").textContent, "Counts as played");
    t.equal(view.main.querySelector("[data-checkin-rule]"), null, "the rule is explained where marks can still change");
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
  const service = sessionRunTestService({}, { mark: async () => { throw sessionTestError("conflict"); } });
  await withCheckIn({ service }, async (view) => {
    view.mark(RUN_SAM, "present").click();
    await sessionTestSettle();
    t.equal(view.error().textContent, "This sign-up can no longer be changed here. Reload to see where it stands.");
    t.equal(service.calls.detail.length, 2);
    t.assert(!view.mark(RUN_SAM, "present").disabled);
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
    t.assert(row.textContent.includes("Signed up 3 · Played 3 · Absent 0 · Excused 0"), row.textContent);
    t.equal(row.querySelector("a").getAttribute("href"), `#/sessions/${sessionTestId(1)}/check-in`);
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

testAsync("[sessions list] people who run sessions are told how many wait to be finished", async (t) => {
  const mount = async (service, check) => {
    const main = document.createElement("main"); document.body.append(main);
    const cleanup = sessionsView(main, { service });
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

testAsync("[check-in] before kick-off an organiser moves players between teams and seats a waiting player", async (t) => {
  const service = sessionRunTestService({ admin: true, roster: runTeamRoster(),
    session: { started: false, capacity: 4, teams: runTeams() } });
  await withCheckIn({ service, people: sessionRunTestPeople() }, async (view) => {
    const select = view.main.querySelector(`[data-checkin-team="${RUN_SAM}"]`);
    t.equal(select.value, RUN_BLACK);
    t.equal([...select.options].map((option) => option.textContent).join("|"), "Black (2 of 2)|White (1 of 2)");
    select.value = RUN_WHITE;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await sessionTestSettle();
    t.equal(JSON.stringify(service.calls.move[0].slice(0, 3)), JSON.stringify([sessionTestId(1), RUN_SAM, RUN_WHITE]));
    t.equal(view.status().textContent, "Sam Example is in White.");
    t.assert(view.row(RUN_KIM).textContent.includes("no account"), view.row(RUN_KIM).textContent);
    view.main.querySelector(`[data-waiting-team="${RUN_PAT}"]`).value = RUN_BLACK;
    view.main.querySelector(`[data-checkin-seat="${RUN_PAT}"]`).click();
    await sessionTestSettle();
    t.equal(JSON.stringify(service.calls.move[1].slice(0, 3)), JSON.stringify([sessionTestId(1), RUN_PAT, RUN_BLACK]));
    t.equal(view.status().textContent, "Pat Example has a place in Black.");
    t.equal(view.main.querySelector("[data-checkin-waiting]"), null);
  });
});

testAsync("[check-in] before kick-off an admin adds a name to a team without marking it present, and takes a name off", async (t) => {
  const people = sessionRunTestPeople({ find: async () => [{ id: sessionTestId(915), display_name: "New Example" }] });
  const service = sessionRunTestService({ admin: true, roster: runTeamRoster(),
    session: { started: false, capacity: 4, teams: runTeams() } });
  await withCheckIn({ service, people }, async (view) => {
    t.equal(view.main.querySelector("#walkin-title").textContent, "Add someone to the list");
    t.equal(view.main.querySelector("#walkin-present").checked, false, "before kick-off nobody is marked present by default");
    view.main.querySelector("#walkin-team").value = RUN_WHITE;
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
    t.equal(JSON.stringify(service.calls.cancel[0].slice(0, 2)), JSON.stringify([sessionTestId(1), RUN_LEE]));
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
    t.equal(view.main.querySelector("[data-checkin-remove]"), null);
    t.equal(view.main.querySelector("#walkin-present").checked, true);
  });
});
