import { feesView, attendanceView } from "../views/session-admin.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle, sessionTestId, sessionTestError } from "./sessions.test.js";

// Native DOM tests for the Fees and Attendance screens, with invented in-memory services.
// No Auth, RPC, database or network call.
const TODAY = "2026-11-30";
let feeSequence = 0;
function feeRow(type, amount, from, values = {}) {
  feeSequence += 1;
  return { id: sessionTestId(8000 + feeSequence), name: "Fee", game_type: type, amount, effective_from: from,
    effective_to: null, created_at: `2026-01-01T10:00:${String(feeSequence % 60).padStart(2, "0")}+00:00`, ...values };
}
export function feeTestService(initial = [feeRow("pickup", 5, "2026-01-01")], overrides = {}) {
  const rows = [...initial];
  const calls = { list: [], set: [] };
  const implementations = {
    list: async () => rows.map((row) => ({ ...row })),
    set: async (type, amountText, from) => {
      const amount = Number(String(amountText).trim());
      if (!Number.isFinite(amount) || amount < 0 || String(amountText).trim() === "" || !from) throw sessionTestError("invalid_fee");
      const row = feeRow(type, amount, from);
      rows.push(row);
      return { ...row };
    },
    ...overrides,
  };
  const service = { calls, rows };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}
export function reportTestService(overrides = {}) {
  const calls = { report: [] };
  const implementations = {
    report: async (from, to) => ({ from, to,
      sessions: [
        { id: sessionTestId(1), title: "Invented pickup", game_type: "pickup", game_date: "2026-12-05", status: "locked",
          started: true, signed_up: 16, played: 14, present: 14, absent: 1, excused: 1, unmarked: 0, late_cancels: 2 },
        { id: sessionTestId(2), title: "Invented training", game_type: "training", game_date: "2026-12-06", status: "published",
          started: true, signed_up: 9, played: 8, present: 0, absent: 1, excused: 0, unmarked: 8, late_cancels: 0 },
        { id: sessionTestId(3), title: "Invented game", game_type: "friendly", game_date: "2026-12-12", status: "published",
          started: false, signed_up: 5, played: 0, present: 0, absent: 0, excused: 0, unmarked: 5, late_cancels: 0 }],
      players: [
        { player_id: sessionTestId(911), display_name: "Sam Example", has_account: true, pickup: 9, training: 6, games: 3, absent: 1, excused: 0, late_cancels: 0 },
        { player_id: sessionTestId(912), display_name: "Lee Example", has_account: false, pickup: 4, training: 11, games: 0, absent: 0, excused: 2, late_cancels: 2 }] }),
    ...overrides,
  };
  const service = { calls };
  service.report = (...args) => { calls.report.push(args); return Promise.resolve().then(() => implementations.report(...args)); };
  return service;
}

async function withAdmin(render, setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = render(main, { today: TODAY, ...setup });
  const view = { main, cleanup, service: setup.service,
    type: (type) => main.querySelector(`[data-fee-type="${type}"]`),
    form: (type) => main.querySelector(`[data-fee-form="${type}"]`),
    status: () => main.querySelector("[data-sessions-status]"),
    error: () => main.querySelector("[data-sessions-error]"),
    text: () => main.textContent.replace(/\s+/g, " ").trim() };
  try { await sessionTestSettle(); await run(view); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}
function submit(form) { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }

testAsync("[fees] each session type shows the fee in force, and a type with no entry is free", async (t) => {
  await withAdmin(feesView, { service: feeTestService() }, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Fees");
    t.equal(view.type("pickup").querySelector("[data-fee-current]").textContent,
      "$5.00 for each player who played, since Jan 1, 2026.");
    t.equal(view.type("training").querySelector("[data-fee-current]").textContent, "No fee is set.");
    t.equal(view.form("pickup").elements.namedItem("from").value, TODAY);
    t.equal(view.form("pickup").querySelector("button").textContent, "Set the pickup fee");
    t.assert(view.text().includes("Charges already written never change."), view.text());
    t.equal(view.service.calls.list.length, 1);
  });
});

testAsync("[fees] a change that starts later is announced and does not replace today's fee", async (t) => {
  const service = feeTestService([feeRow("pickup", 5, "2026-01-01"), feeRow("pickup", 7, "2027-01-01"),
    feeRow("training", 0, "2027-02-01"), feeRow("pickup", 4, "2025-06-01")]);
  await withAdmin(feesView, { service }, async (view) => {
    t.equal(view.type("pickup").querySelector("[data-fee-current]").textContent,
      "$5.00 for each player who played, since Jan 1, 2026.");
    t.equal(view.type("pickup").querySelector("[data-fee-upcoming]").textContent, "From Jan 1, 2027: $7.00.");
    t.equal(view.type("training").querySelector("[data-fee-upcoming]").textContent, "From Feb 1, 2027: no fee.");
  });
});

testAsync("[fees] setting a fee saves it, says so, and shows it as the fee in force", async (t) => {
  await withAdmin(feesView, { service: feeTestService() }, async (view) => {
    const form = view.form("training");
    form.elements.namedItem("amount").value = "3.50";
    submit(form);
    await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.set[0].slice(0, 3)), JSON.stringify(["training", "3.50", TODAY]));
    t.equal(view.status().textContent, "The training fee is $3.50 from Nov 30, 2026.");
    t.equal(document.activeElement, view.status());
    t.equal(view.type("training").querySelector("[data-fee-current]").textContent,
      "$3.50 for each player who played, since Nov 30, 2026.");
    t.equal(view.service.calls.list.length, 2);
    const pickup = view.form("pickup");
    pickup.elements.namedItem("amount").value = "0";
    pickup.elements.namedItem("from").value = "2027-03-01";
    submit(pickup);
    await sessionTestSettle();
    t.equal(view.status().textContent, "The pickup fee is no fee from Mar 1, 2027.");
    t.equal(view.type("pickup").querySelector("[data-fee-upcoming]").textContent, "From Mar 1, 2027: no fee.");
  });
});

testAsync("[fees] a fee typed wrongly is explained and the form is kept", async (t) => {
  await withAdmin(feesView, { service: feeTestService() }, async (view) => {
    const form = view.form("pickup");
    form.elements.namedItem("amount").value = "five";
    submit(form);
    await sessionTestSettle();
    t.assert(view.error().textContent.startsWith("Type the fee in dollars"), view.error().textContent);
    t.equal(view.form("pickup").elements.namedItem("amount").value, "five");
    t.equal(view.service.calls.list.length, 1, "nothing was reloaded");
    t.assert(!view.form("pickup").querySelector("button").disabled);
  });
});

testAsync("[fees] an unconfirmed save reloads the list, and a refusal says who may set fees", async (t) => {
  const unsure = feeTestService(undefined, { set: async () => { throw sessionTestError("unconfirmed"); } });
  await withAdmin(feesView, { service: unsure }, async (view) => {
    view.form("pickup").elements.namedItem("amount").value = "6";
    submit(view.form("pickup"));
    await sessionTestSettle();
    t.assert(view.error().textContent.startsWith("We could not confirm that the fee was saved."), view.error().textContent);
    t.equal(unsure.calls.list.length, 2);
  });
  const denied = feeTestService(undefined, { set: async () => { throw sessionTestError("access_denied"); } });
  await withAdmin(feesView, { service: denied }, async (view) => {
    view.form("pickup").elements.namedItem("amount").value = "6";
    submit(view.form("pickup"));
    await sessionTestSettle();
    t.equal(view.error().textContent, "Only admins can set fees.");
    t.equal(view.type("pickup").querySelector("[data-fee-current]").textContent,
      "$5.00 for each player who played, since Jan 1, 2026.", "the fee in force is unchanged");
  });
  const unreadable = feeTestService(undefined, { list: async () => { throw sessionTestError("load_failed"); } });
  await withAdmin(feesView, { service: unreadable }, async (view) => {
    t.equal(view.error().textContent, "Fees could not be loaded. Check your connection and reload.");
    t.equal(view.main.querySelectorAll("[data-fee-form]").length, 0);
  });
  await withAdmin(feesView, { service: null }, async (view) => {
    t.equal(view.error().textContent, "Fees could not be loaded. Check your connection and reload.");
  });
});

testAsync("[attendance] the report opens on the club's current quarter with both tables", async (t) => {
  const service = reportTestService();
  await withAdmin(attendanceView, { service }, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Attendance");
    t.equal(JSON.stringify(service.calls.report[0].slice(0, 2)), JSON.stringify(["2026-10-01", "2026-12-31"]));
    t.equal(view.main.querySelector("[data-report-summary]").textContent,
      "Oct 1, 2026 to Dec 31, 2026: 3 sessions, 2 not finished yet.");
    t.assert(view.main.querySelector("header").textContent.includes("The club does not take roll"));
    const heads = (table) => [...view.main.querySelectorAll(`[data-report-${table}] thead th`)].map((cell) => cell.textContent).join(",");
    t.equal(view.main.querySelector("header").classList.contains("app-state"), false, "the heading is not a card");
    t.equal(heads("players"), "Player,Amount due,Total played,Pickup,Training,Games,Absent,Excused,Late cancels");
    t.equal(heads("sessions"), "Date,Session,Signed up,Played,Absent,Excused");
    // The sessions of these dates are a second table, folded away until it is asked for.
    const bySession = view.main.querySelector("[data-report-by-session]");
    t.equal(bySession.open, false);
    t.equal(bySession.querySelector("summary").textContent, "By session (3)");
    t.assert(bySession.contains(view.main.querySelector("[data-report-sessions]")) && bySession.contains(view.main.querySelector('[data-report-download="sessions"]')));
    const players = [...view.main.querySelectorAll("[data-report-players] tbody tr")].map((row) => (
      [...row.children].map((cell) => cell.textContent.trim()).join(",")));
    // No fee list was given to the screen: the price fields are empty, so what is owed is not known yet.
    t.equal(players.join("|"), "Sam Example,—,18,9,6,3,1,0,0|Lee Example (no account),—,15,4,11,0,0,2,2");
    t.equal(view.main.querySelectorAll("[data-report-no-account]").length, 1);
    const sessions = [...view.main.querySelectorAll("[data-report-sessions] tbody tr")].map((row) => (
      [...row.children].map((cell) => cell.textContent.replace(/\s+/g, " ").trim()).join(",")));
    // The unmarked of a started session played; those of a session that has not started have not.
    t.equal(sessions.join("|"), "Dec 5, 2026,Invented pickup (pickup),16,14,1,1|"
      + "Dec 6, 2026,Invented training (training, not finished),9,8,1,0|Dec 12, 2026,Invented game (game, not started),5,0,0,0");
  });
});

testAsync("[attendance] the club does not take roll: with no absence or excuse on record the tables have no such columns", async (t) => {
  const service = reportTestService({ report: async (from, to) => ({ from, to,
    sessions: [{ id: sessionTestId(1), title: "Invented pickup", game_type: "pickup", game_date: "2026-12-05", status: "published",
      started: true, signed_up: 12, played: 12, present: 0, absent: 0, excused: 0, unmarked: 12, late_cancels: 1 }],
    players: [{ player_id: sessionTestId(911), display_name: "Sam Example", has_account: true, pickup: 1, training: 0, games: 0,
      absent: 0, excused: 0, late_cancels: 1 }] }) });
  await withAdmin(attendanceView, { service }, async (view) => {
    const heads = (table) => [...view.main.querySelectorAll(`[data-report-${table}] thead th`)].map((cell) => cell.textContent).join(",");
    const rows = (table) => [...view.main.querySelectorAll(`[data-report-${table}] tbody tr`)].map((row) => (
      [...row.children].map((cell) => cell.textContent.replace(/\s+/g, " ").trim()).join(","))).join("|");
    t.equal(heads("players"), "Player,Amount due,Total played,Pickup,Training,Games,Late cancels");
    t.equal(rows("players"), "Sam Example,—,1,1,0,0,1");
    t.equal(heads("sessions"), "Date,Session,Signed up,Played");
    t.equal(rows("sessions"), "Dec 5, 2026,Invented pickup (pickup, not finished),12,12");
  });
});

testAsync("[attendance] sessions played in another club's team have a column of their own and are in no amount due", async (t) => {
  const fees = feeTestService([feeRow("pickup", 8, "2026-01-01")]);
  const service = reportTestService({ report: async (from, to) => ({ from, to,
    sessions: [{ id: sessionTestId(1), title: "Invented pickup", game_type: "pickup", game_date: "2026-12-05", status: "published",
      started: true, signed_up: 5, played: 5, present: 0, absent: 0, excused: 0, unmarked: 5, late_cancels: 0, outside: 3 }],
    players: [
      { player_id: sessionTestId(911), display_name: "Sam Example", has_account: true, pickup: 2, training: 0, games: 0, absent: 0, excused: 0, late_cancels: 0, outside: 1 },
      { player_id: sessionTestId(912), display_name: "Guest One", has_account: false, pickup: 0, training: 0, games: 0, absent: 0, excused: 0, late_cancels: 0, outside: 2 }] }) });
  await withAdmin(attendanceView, { service, fees, finishing: false }, async (view) => {
    await sessionTestSettle();
    const heads = (table) => [...view.main.querySelectorAll(`[data-report-${table}] thead th`)].map((cell) => cell.textContent).join(",");
    const rows = (table) => [...view.main.querySelectorAll(`[data-report-${table}] tbody tr`)].map((row) => (
      [...row.children].map((cell) => cell.textContent.replace(/\s+/g, " ").trim()).join(","))).join("|");
    t.equal(heads("players"), "Player,Amount due,Total played,Pickup,Training,Games,Other clubs' teams,Late cancels");
    // Sam: two of the club's own at $8, and one in another club's team that adds nothing. The guest owes nothing.
    t.equal(rows("players"), "Sam Example,$16.00,3,2,0,0,1,0|Guest One (no account),$0.00,2,0,0,0,2,0");
    t.equal([...view.main.querySelectorAll("[data-report-sum] > *")].map((cell) => cell.textContent.trim()).join(","), "Total,$16.00,5,2,0,0,3,0");
    t.equal(view.main.querySelector("[data-report-outside-note]").textContent,
      "Sessions played in another club's team are counted under “Other clubs' teams” and are in no amount due: that club collects for them.");
    t.equal(heads("sessions"), "Date,Session,Signed up,Played,Other clubs' teams");
    t.equal(rows("sessions"), "Dec 5, 2026,Invented pickup (pickup),5,5,3");
  });
  // With nobody in another club's team, the page has neither the column nor the sentence.
  await withAdmin(attendanceView, { service: reportTestService() }, async (view) => {
    t.equal(view.main.querySelector("[data-report-outside-head]"), null);
    t.equal(view.main.querySelector("[data-report-outside-note]"), null);
    t.equal(view.main.querySelector("[data-report-outside]"), null);
  });
});

testAsync("[attendance] other dates are read on Show, and both tables download as CSV", async (t) => {
  const service = reportTestService();
  const saved = [];
  await withAdmin(attendanceView, { service, save: (name, text) => saved.push([name, text]) }, async (view) => {
    const form = view.main.querySelector("[data-report-form]");
    form.elements.namedItem("from").value = "2026-07-01";
    form.elements.namedItem("to").value = "2026-09-30";
    submit(form);
    await sessionTestSettle();
    t.equal(JSON.stringify(service.calls.report[1].slice(0, 2)), JSON.stringify(["2026-07-01", "2026-09-30"]));
    view.main.querySelector('[data-report-download="players"]').click();
    view.main.querySelector('[data-report-download="sessions"]').click();
    t.equal(saved.length, 2);
    t.equal(saved[0][0], "calblue-attendance-players-2026-07-01-to-2026-09-30.csv");
    t.assert(saved[0][1].startsWith("Player,Account,Total played,Pickup sessions,Training sessions,Games,Absent,Excused,Late cancellations,Other clubs' teams,Amount due\r\nSam Example,yes,18,9,6,3,1,0,0,0,\r\n"), saved[0][1]);
    t.equal(saved[1][0], "calblue-attendance-sessions-2026-07-01-to-2026-09-30.csv");
    t.assert(saved[1][1].includes("2026-12-05,Invented pickup,Pickup,Finished,16,14,1,1,2,0"), saved[1][1]);
    t.assert(saved[1][1].includes("2026-12-06,Invented training,Training,Not finished,9,8,1,0,0,0"), saved[1][1]);
    t.equal(view.status().textContent, "The sessions table was downloaded.");
  });
});

testAsync("[attendance] what each player owes: the prices start from the fee list, and typing a price changes the amounts in place", async (t) => {
  const fees = feeTestService([feeRow("pickup", 8, "2026-01-01"), feeRow("training", 5, "2026-01-01"), feeRow("pickup", 10, "2027-01-01")]);
  const saved = [];
  await withAdmin(attendanceView, { service: reportTestService(), fees, save: (name, text) => saved.push([name, text]) }, async (view) => {
    const price = (type) => view.main.querySelector(`[data-report-price="${type}"]`);
    const type = (field, value) => { field.value = value; field.dispatchEvent(new Event("input", { bubbles: true })); };
    const amounts = () => [...view.main.querySelectorAll("[data-report-amount]")].map((cell) => cell.textContent).join("|");
    const total = () => view.main.querySelector("[data-report-amount-total]").textContent;
    t.equal(view.main.querySelector("[data-report-prices] legend").textContent, "Price for one session");
    // The fee in force on the last day shown. A fee that starts later is not used, and games have none.
    t.equal(["pickup", "training", "friendly"].map((name) => (
      `${view.main.querySelector(`label[for="${price(name).id}"]`).textContent}=${price(name).value}`)).join("|"), "Pickup=8.00|Training=5.00|Game=");
    t.equal(fees.calls.list.length, 1);
    // Sam played 9 pickups, 6 trainings and 3 games; games have no price yet, so what Sam owes is not known.
    // Lee played 4 pickups and 11 trainings: 4 x 8 + 11 x 5.
    t.equal(amounts(), "—|$87.00");
    t.equal([...view.main.querySelectorAll("[data-report-sum] > *")].map((cell) => cell.textContent.trim()).join(","), "Total,—,33,13,17,3,1,2,2");
    // What is owed stands beside the name: on a phone it is on the screen without scrolling the table sideways.
    t.equal(view.main.querySelector("[data-report-players] tbody tr").children[1], view.main.querySelector("[data-report-amount]"));
    // A price for games: Sam owes 9 x 8 + 6 x 5 + 3 x 10. The field being typed in is not drawn again.
    const game = price("friendly");
    game.focus(); type(game, "10");
    t.equal(amounts(), "$132.00|$87.00");
    t.equal(total(), "$219.00");
    t.equal(price("friendly"), game);
    t.equal(document.activeElement, game);
    t.equal(game.getAttribute("aria-invalid"), "false");
    // Something that is not a price is marked, and counts as no price.
    type(game, "ten");
    t.equal(game.getAttribute("aria-invalid"), "true");
    t.equal(amounts(), "—|$87.00");
    t.equal(total(), "—");
    type(game, "$10.5");
    t.equal(game.getAttribute("aria-invalid"), "false");
    t.equal(amounts(), "$133.50|$87.00");
    // Pressing Enter in a price field does not leave the page.
    const sent = new Event("submit", { bubbles: true, cancelable: true });
    view.main.querySelector("[data-report-prices]").dispatchEvent(sent);
    t.equal(sent.defaultPrevented, true);
    t.equal(view.service.calls.report.length, 1, "and reads nothing again");
    // The download has what each player owes.
    view.main.querySelector('[data-report-download="players"]').click();
    t.assert(saved[0][1].includes("Sam Example,yes,18,9,6,3,1,0,0,0,133.50\r\nLee Example,no,15,4,11,0,0,2,2,0,87.00\r\n"), saved[0][1]);
    // Other dates: a price that was typed is kept, the others start from the fee list again, which is read once.
    type(price("pickup"), "12");
    const dates = view.main.querySelector("[data-report-form]");
    dates.elements.namedItem("from").value = "2027-01-01"; dates.elements.namedItem("to").value = "2027-03-31";
    submit(dates); await sessionTestSettle();
    t.equal(["pickup", "training", "friendly"].map((name) => price(name).value).join("|"), "12|5.00|$10.5");
    t.equal(fees.calls.list.length, 1);
    t.equal(amounts(), "$169.50|$103.00");
  });
});

testAsync("[attendance] other dates take the fee in force on their last day; a fee list that cannot be read leaves the prices empty", async (t) => {
  const fees = feeTestService([feeRow("pickup", 8, "2026-01-01"), feeRow("pickup", 10, "2027-01-01"), feeRow("training", 0, "2026-01-01")]);
  await withAdmin(attendanceView, { service: reportTestService(), fees }, async (view) => {
    const values = () => ["pickup", "training", "friendly"].map((name) => view.main.querySelector(`[data-report-price="${name}"]`).value).join("|");
    t.equal(values(), "8.00|0.00|", "a fee of nothing is a price: training is free");
    const dates = view.main.querySelector("[data-report-form]");
    dates.elements.namedItem("from").value = "2027-01-01"; dates.elements.namedItem("to").value = "2027-03-31";
    submit(dates); await sessionTestSettle();
    t.equal(values(), "10.00|0.00|");
  });
  const unreadable = feeTestService(undefined, { list: async () => { throw sessionTestError("load_failed"); } });
  await withAdmin(attendanceView, { service: reportTestService(), fees: unreadable }, async (view) => {
    t.equal(view.error().hidden, true, "the attendance is shown all the same");
    t.equal(view.main.querySelectorAll("[data-report-players] tbody tr").length, 2);
    t.equal([...view.main.querySelectorAll("[data-report-price]")].map((field) => field.value).join("|"), "||");
    t.equal(view.main.querySelector("[data-report-amount-total]").textContent, "—");
  });
});

testAsync("[attendance] where sessions are not finished one by one, the page says nothing of finishing", async (t) => {
  const saved = [];
  await withAdmin(attendanceView, { service: reportTestService(), finishing: false, save: (name, text) => saved.push([name, text]) }, async (view) => {
    t.equal(view.main.querySelector("[data-report-summary]").textContent, "Oct 1, 2026 to Dec 31, 2026: 3 sessions.");
    const sessions = [...view.main.querySelectorAll("[data-report-sessions] tbody tr")].map((row) => (
      [...row.children].map((cell) => cell.textContent.replace(/\s+/g, " ").trim()).join(",")));
    // A session that has kicked off has been played; only one still to come is marked.
    t.equal(sessions.join("|"), "Dec 5, 2026,Invented pickup (pickup),16,14,1,1|"
      + "Dec 6, 2026,Invented training (training),9,8,1,0|Dec 12, 2026,Invented game (game, not started),5,0,0,0");
    t.assert(!view.text().includes("finished"), view.text());
    view.main.querySelector('[data-report-download="sessions"]').click();
    t.assert(saved[0][1].includes("2026-12-05,Invented pickup,Pickup,Played,16,14,1,1,2"), saved[0][1]);
    t.assert(saved[0][1].includes("2026-12-06,Invented training,Training,Played,9,8,1,0,0"), saved[0][1]);
    t.assert(saved[0][1].includes("2026-12-12,Invented game,Game,Not started,5,0,0,0,0"), saved[0][1]);
  });
});

testAsync("[attendance] empty dates, a bad range and a refusal are each explained", async (t) => {
  const empty = reportTestService({ report: async (from, to) => ({ from, to, sessions: [], players: [] }) });
  await withAdmin(attendanceView, { service: empty }, async (view) => {
    t.equal(view.main.querySelector("[data-report-summary]").textContent, "Oct 1, 2026 to Dec 31, 2026: 0 sessions.");
    t.assert(view.text().includes("Nobody attended or missed a session in these dates.") && view.text().includes("No sessions in these dates."), view.text());
    const form = view.main.querySelector("[data-report-form]");
    form.elements.namedItem("to").value = "";
    submit(form);
    await sessionTestSettle();
    t.equal(view.error().textContent, "Choose a start date and an end date, at most a year apart.");
    t.equal(empty.calls.report.length, 1);
  });
  const reversed = reportTestService({ report: async () => { throw sessionTestError("invalid_range"); } });
  await withAdmin(attendanceView, { service: reversed }, async (view) => {
    t.equal(view.error().textContent, "Choose a start date and an end date, at most a year apart.");
    t.equal(view.main.querySelector("[data-report-summary]"), null);
  });
  const denied = reportTestService({ report: async () => { throw sessionTestError("access_denied"); } });
  await withAdmin(attendanceView, { service: denied }, async (view) => {
    t.equal(view.error().textContent, "Only admins can read attendance.");
  });
  const failing = reportTestService({ report: async () => { throw sessionTestError("load_failed"); } });
  await withAdmin(attendanceView, { service: failing }, async (view) => {
    t.equal(view.error().textContent, "Attendance could not be loaded. Check your connection and reload.");
    t.assert(!view.main.querySelector("[data-report-form] button").disabled, "the admin can try again");
  });
});

testAsync("[attendance] names from the database are shown as text", async (t) => {
  const hostile = '<img src=x onerror="window.__reportEscaped = true">';
  const service = reportTestService({ report: async (from, to) => ({ from, to, sessions: [],
    players: [{ player_id: sessionTestId(911), display_name: hostile, has_account: true, pickup: 1, training: 0, games: 0, absent: 0, excused: 0, late_cancels: 0 }] }) });
  await withAdmin(attendanceView, { service }, async (view) => {
    t.equal(view.main.querySelectorAll("img").length, 0);
    t.equal(view.main.querySelector("[data-report-players] tbody th").textContent.trim(), hostile);
    t.equal(window.__reportEscaped, undefined);
  });
});
