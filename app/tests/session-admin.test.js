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
    t.equal(heads("players"), "Player,Total played,Pickup,Training,Games,Absent,Excused,Late cancels");
    t.equal(heads("sessions"), "Date,Session,Signed up,Played,Absent,Excused");
    const players = [...view.main.querySelectorAll("[data-report-players] tbody tr")].map((row) => (
      [...row.children].map((cell) => cell.textContent.trim()).join(",")));
    t.equal(players.join("|"), "Sam Example,18,9,6,3,1,0,0|Lee Example (no account),15,4,11,0,0,2,2");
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
    t.equal(heads("players"), "Player,Total played,Pickup,Training,Games,Late cancels");
    t.equal(rows("players"), "Sam Example,1,1,0,0,1");
    t.equal(heads("sessions"), "Date,Session,Signed up,Played");
    t.equal(rows("sessions"), "Dec 5, 2026,Invented pickup (pickup, not finished),12,12");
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
    t.assert(saved[0][1].startsWith("Player,Account,Total played,Pickup sessions,Training sessions,Games,Absent,Excused,Late cancellations\r\nSam Example,yes,18,9,6,3,1,0,0\r\n"), saved[0][1]);
    t.equal(saved[1][0], "calblue-attendance-sessions-2026-07-01-to-2026-09-30.csv");
    t.assert(saved[1][1].includes("2026-12-05,Invented pickup,Pickup,Finished,16,14,1,1,2"), saved[1][1]);
    t.assert(saved[1][1].includes("2026-12-06,Invented training,Training,Not finished,9,8,1,0,0"), saved[1][1]);
    t.equal(view.status().textContent, "The sessions table was downloaded.");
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
