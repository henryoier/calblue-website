// Native DOM tests for "Drafts from the schedule", with an invented in-memory management service
// and invented schedule entries. No Auth, RPC, database or network call is made.
import { sessionDraftsView } from "../views/session-drafts.js";
import { draftCleanFixtures } from "../js/drafts.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle, sessionTestError } from "./sessions.test.js";

const DRAFT_TEAM = "c0350000-0000-4000-8000-000000000001";
const draftId = (index) => `c0350000-0000-4000-8000-${String(index).padStart(12, "0")}`;
// Wednesday 12 June 2030, noon in Los Angeles.
const DRAFT_NOW = Date.parse("2030-06-12T19:00:00Z");
function draftRow(index, type, start, values = {}) {
  return { id: draftId(index), team_id: DRAFT_TEAM, venue_id: null, title: `Invented ${type}`, field_label: null,
    timezone: "America/Los_Angeles", gather_time: null, start_time: start, end_time: null, game_date: start.slice(0, 10),
    capacity: null, registration_opens_at: null, registration_closes_at: null, kit_color: null, notes: null, fee_override: null,
    status: "locked", cancellation_reason: null, updated_at: "2030-06-01T10:00:00Z", created_at: "2030-06-01T10:00:00Z",
    game_type: type, teams: [], ...values };
}
// Tuesday training yesterday evening, Thursday pickup with two teams last week.
const draftRows = () => [draftRow(1, "training", "2030-06-12T02:30:00+00:00", { title: "Tuesday training" }),
  draftRow(2, "pickup", "2030-06-07T03:00:00+00:00", { title: "Thursday pickup", capacity: 22,
    teams: [{ id: draftId(801), name: "Black", capacity: 11, taken: 11 }, { id: draftId(802), name: "White", capacity: 11, taken: 9 }] })];
const draftFixtures = () => draftCleanFixtures({ fixtures: [{ id: "77", startsAt: "2030-06-16T17:00:00-07:00", status: "scheduled",
  competition: "Invented League", round: "Sun-3", home: { name: "Invented Rovers" }, away: { name: "CalBlue" },
  venue: { name: "Invented Park", mapUrl: "https://maps.example.invalid/park" } }] }, "NCCSF").fixtures;

export function draftTestService(rows = draftRows(), overrides = {}) {
  let records = [...rows];
  const calls = { options: [], list: [], save: [] };
  const implementations = {
    options: async () => ({ can_override_fee: true, teams: [{ id: DRAFT_TEAM, name: "CalBlue" }], venues: [] }),
    list: async ({ offset = 0 } = {}) => ({ rows: records.slice(offset, offset + 20), hasMore: records.length > offset + 20 }),
    save: async (details, { type, teams }) => {
      const saved = draftRow(900 + records.length, type, details.start_time.replace("Z", "+00:00"), { ...details, status: "draft",
        teams: teams.map((team, index) => ({ id: draftId(850 + index), name: team.name, capacity: team.capacity, taken: 0 })) });
      records = [saved, ...records];
      return saved;
    },
    ...overrides,
  };
  const service = { calls, records: () => records };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}

async function withDrafts(setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const service = setup.service === undefined ? draftTestService() : setup.service;
  const loadFixtures = setup.loadFixtures === undefined ? async () => ({ fixtures: draftFixtures(), failed: [] }) : setup.loadFixtures;
  const cleanup = sessionDraftsView(main, { now: () => DRAFT_NOW, ...setup, service, loadFixtures });
  const view = { main, service,
    lines: () => [...main.querySelectorAll("[data-draft]")],
    text: (element) => element.textContent.replace(/\s+/g, " ").trim(),
    create: () => main.querySelector("[data-drafts-create]"),
    status: () => main.querySelector("[data-sessions-status]"),
    error: () => main.querySelector("[data-sessions-error]") };
  try { await sessionTestSettle(); await run(view); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus({ preventScroll: true });
  }
}

testAsync("[drafts] what is missing is listed, earliest first, with its time, where it comes from and its teams", async (t) => {
  await withDrafts({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Drafts from the schedule");
    const lines = view.lines().map(view.text);
    t.equal(lines.length, 3);
    t.assert(/^Pickup Thursday pickup Thu, Jun 13, 8:00 PM (PDT|GMT-7) A copy of the one on Thu, Jun 6 · Teams: Black \(11\), White \(11\)$/.test(lines[0]), lines[0]);
    t.assert(/^Game Invented Rovers vs CalBlue Sun, Jun 16, 5:00 PM (PDT|GMT-7) From the NCCSF schedule · Invented League · Invented Park · One sign-up list$/.test(lines[1]), lines[1]);
    t.assert(/^Training Tuesday training Tue, Jun 18, 7:30 PM (PDT|GMT-7) A copy of the one on Tue, Jun 11 · One sign-up list$/.test(lines[2]), lines[2]);
    t.equal(view.main.querySelectorAll("input[data-draft-key]:checked").length, 3, "everything is ticked to start with");
    t.equal(view.create().textContent, "Create 3 drafts");
    t.equal(view.service.calls.save.length, 0, "nothing is created by opening the page");
    t.equal(view.main.querySelector('a[href="#/manage/pickup"]').textContent, "Manage sessions");
  });
});

testAsync("[drafts] the button creates each ticked suggestion as a draft, in order, and says what was done", async (t) => {
  await withDrafts({}, async (view) => {
    const game = view.main.querySelector('input[data-draft-key^="fixture:"]');
    game.checked = false;
    game.dispatchEvent(new Event("change", { bubbles: true }));
    t.equal(view.create().textContent, "Create 2 drafts");
    view.create().click();
    await sessionTestSettle(); await sessionTestSettle();
    const saves = view.service.calls.save;
    t.equal(saves.length, 2);
    t.equal(saves.map(([details, request]) => `${request.type} ${details.start_time} ${request.row}`).join("|"),
      "pickup 2030-06-14T03:00:00Z null|training 2030-06-19T02:30:00Z null");
    t.equal(JSON.stringify(saves[0][1].teams),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: null, name: "White", capacity: 11, outside: false }]));
    t.equal(saves[0][0].capacity, null);
    t.equal(saves[0][0].title, "Thursday pickup");
    t.equal(view.status().textContent, "2 drafts created. Publish each on Manage sessions when sign-up should start.");
    const done = [...view.main.querySelectorAll("[data-drafts-results] li")].map(view.text);
    t.equal(done.length, 2);
    t.assert(/^Created as a draft: Thursday pickup, Thu, Jun 13, 8:00 PM (PDT|GMT-7)$/.test(done[0]), done[0]);
    t.equal(view.main.querySelector("[data-drafts-review]").getAttribute("href"), "#/manage/pickup");
    // What was created now exists, so only the game that was left out is still suggested.
    t.equal(view.lines().length, 1);
    t.assert(view.text(view.lines()[0]).startsWith("Game Invented Rovers vs CalBlue"), view.text(view.lines()[0]));
    t.equal(view.create().textContent, "Create 1 draft");
    t.equal(view.service.records().filter((row) => row.status === "draft").length, 2);
  });
});

testAsync("[drafts] with nothing ticked the button does nothing, and with everything created there is nothing left", async (t) => {
  await withDrafts({}, async (view) => {
    for (const box of view.main.querySelectorAll("input[data-draft-key]")) {
      box.checked = false;
      box.dispatchEvent(new Event("change", { bubbles: true }));
    }
    t.equal(view.create().disabled, true);
    t.equal(view.create().textContent, "Create 0 drafts");
    for (const box of view.main.querySelectorAll("input[data-draft-key]")) {
      box.checked = true;
      box.dispatchEvent(new Event("change", { bubbles: true }));
    }
    view.create().click();
    await sessionTestSettle(); await sessionTestSettle();
    t.equal(view.service.calls.save.length, 3);
    t.equal(view.status().textContent, "3 drafts created. Publish each on Manage sessions when sign-up should start.");
    t.equal(view.main.querySelector("[data-drafts-none]").textContent,
      "Nothing to suggest: the sessions of the next eight days and the coming league games already exist.");
    t.equal(view.create(), null);
  });
});

testAsync("[drafts] a suggestion that is refused is reported, and the others are still created", async (t) => {
  let call = 0;
  const service = draftTestService(draftRows(), { save: async (details) => {
    call += 1;
    if (call === 2) { const error = sessionTestError("invalid_pickup"); error.fields = { venue_id: "Choose an available venue." }; throw error; }
    return draftRow(900 + call, "training", details.start_time.replace("Z", "+00:00"), { ...details, status: "draft" });
  } });
  await withDrafts({ service }, async (view) => {
    view.create().click();
    await sessionTestSettle(); await sessionTestSettle();
    t.equal(service.calls.save.length, 3);
    t.equal(view.error().textContent, "2 of 3 drafts created. See what was not created below.");
    const done = [...view.main.querySelectorAll("[data-drafts-results] li")].map(view.text);
    t.assert(done[1].startsWith("Not created: Invented Rovers vs CalBlue") && done[1].endsWith("Choose an available venue."), done[1]);
    t.assert(done[0].startsWith("Created as a draft") && done[2].startsWith("Created as a draft"), done.join("|"));
  });
});

testAsync("[drafts] after an answer that never arrived, nothing more is sent", async (t) => {
  const service = draftTestService(draftRows(), { save: async () => { throw sessionTestError("save_unconfirmed"); } });
  await withDrafts({ service }, async (view) => {
    view.create().click();
    await sessionTestSettle(); await sessionTestSettle();
    t.equal(service.calls.save.length, 1, "the second and third were not sent");
    t.equal(view.error().textContent, "0 of 3 drafts created. See what was not created below.");
    const done = [...view.main.querySelectorAll("[data-drafts-results] li")].map(view.text);
    t.equal(done.length, 1);
    t.assert(done[0].endsWith("We could not confirm that it was created. Check Manage sessions before trying again."), done[0]);
    t.equal(service.calls.list.length, 2, "the list was read again");
  });
});

testAsync("[drafts] a schedule that cannot be read is named, and the weekly sessions are still suggested", async (t) => {
  await withDrafts({ loadFixtures: async () => ({ fixtures: [], failed: ["SWPL"] }) }, async (view) => {
    t.equal(view.main.querySelector("[data-drafts-unread]").textContent, "The SWPL schedule could not be read, so its games are not suggested.");
    t.equal(view.lines().length, 2);
  });
  await withDrafts({ loadFixtures: async () => { throw new Error("offline"); } }, async (view) => {
    t.equal(view.main.querySelector("[data-drafts-unread]").textContent, "The league schedule could not be read, so its games are not suggested.");
    t.equal(view.lines().length, 2);
  });
  await withDrafts({ loadFixtures: null }, async (view) => {
    t.equal(view.main.querySelector("[data-drafts-unread]"), null);
    t.equal(view.lines().length, 2);
  });
});

testAsync("[drafts] every page of the newest sessions is read, up to three", async (t) => {
  const many = Array.from({ length: 70 }, (_, index) => draftRow(100 + index, "pickup", "2030-01-01T03:00:00+00:00", { status: "cancelled" }));
  const service = draftTestService([...many, ...draftRows()]);
  await withDrafts({ service }, async (view) => {
    t.equal(service.calls.list.map(([request]) => request.offset).join(), "0,20,40");
    t.equal(view.lines().length, 1, "sessions beyond the newest sixty are not seen, so only the game is suggested");
  });
});

testAsync("[drafts] an account that may not create sessions is told so, and a missing service is explained", async (t) => {
  const denied = draftTestService([], { options: async () => { throw sessionTestError("access_denied"); } });
  await withDrafts({ service: denied }, async (view) => {
    t.equal(view.error().textContent, "Only admins and team organisers can create sessions.");
    t.equal(view.create(), null);
    t.equal(denied.calls.list.length, 0);
  });
  await withDrafts({ service: null }, async (view) => {
    t.equal(view.error().textContent, "The sessions could not be loaded. Check your connection and reload.");
  });
});

testAsync("[drafts] Reload works the list out again and forgets the last result", async (t) => {
  await withDrafts({}, async (view) => {
    view.create().click();
    await sessionTestSettle(); await sessionTestSettle();
    t.assert(view.main.querySelector("[data-drafts-results]"), "the result is shown");
    view.main.querySelector('[data-drafts-action="reload"]').click();
    await sessionTestSettle();
    t.equal(view.main.querySelector("[data-drafts-results]"), null);
    t.equal(view.service.calls.options.length, 3);
  });
});

testAsync("[drafts] titles from the database and from a schedule are shown as text", async (t) => {
  const hostile = '<img src=x onerror="window.__draftsEscaped = true">';
  const fixtures = draftCleanFixtures({ fixtures: [{ id: "x", startsAt: "2030-06-16T17:00:00-07:00",
    home: { name: hostile }, away: { name: "CalBlue" } }] }, "NCCSF").fixtures;
  const service = draftTestService([draftRow(1, "training", "2030-06-12T02:30:00+00:00", { title: hostile })]);
  await withDrafts({ service, loadFixtures: async () => ({ fixtures, failed: [] }) }, async (view) => {
    t.equal(view.lines().length, 2);
    t.equal(view.main.querySelectorAll("img").length, 0);
    t.assert(view.main.textContent.includes(hostile));
    t.equal(window.__draftsEscaped, undefined);
  });
});
