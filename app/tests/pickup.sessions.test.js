import { pickupView } from "../views/pickup.js";
import { testAsync } from "./runner.js";
import { pickupTestFill, pickupTestOptions, pickupTestRow, pickupTestService, pickupTestSettle, pickupTestSubmit } from "./pickup.test.js";

// Native DOM tests for the management screen with sessions switched on. Invented service doubles;
// no Auth, RPC, database or network call.
async function withManage(setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = pickupView(main, setup);
  const view = { main, service: setup.service,
    button: (action, id) => main.querySelector(`[data-pickup-action="${action}"]${id ? `[data-pickup-id="${id}"]` : ""}`),
    group: (key) => main.querySelector(`[data-pickup-group="${key}"]`),
    form: () => main.querySelector("[data-pickup-form]"),
    field: (name) => main.querySelector(`[name="${name}"]`),
    status: () => main.querySelector("[data-pickup-status]") };
  try { await pickupTestSettle(); await run(view); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}
const typed = (index, type, overrides = {}) => ({ ...pickupTestRow(index, overrides), game_type: type });

testAsync("[manage sessions] with sessions on, the screen names both types and shows each row's type", async (t) => {
  const service = pickupTestService([typed(1, "pickup"), typed(2, "training", { title: "Invented training" })]);
  await withManage({ service, sessions: true }, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Manage sessions");
    t.equal(view.button("new").textContent, "Create a session");
    t.equal([...view.main.querySelectorAll("[data-pickup-type]")].map((label) => label.textContent).join(), "Pickup,Training");
    t.equal(view.main.querySelectorAll('[data-pickup-action="copy"]').length, 2);
    t.equal(view.main.querySelector("[data-manage-links]"), null, "the links to the other admin pages are an admin's");
    t.equal(view.main.querySelector("[data-pickup-drafts]").getAttribute("href"), "#/manage/drafts");
    t.equal(view.main.querySelector("[data-pickup-drafts]").textContent, "Drafts from the schedule");
  });
});

testAsync("[manage sessions] a session members can see links to its own page, where it is shared; a draft and a cancelled one do not", async (t) => {
  const service = pickupTestService([typed(1, "pickup"), typed(2, "pickup", { status: "published" }),
    typed(3, "training", { status: "reg_closed" }), typed(4, "pickup", { status: "cancelled", cancellation_reason: "Field closed" })]);
  await withManage({ service, sessions: true }, async (view) => {
    const links = [...view.main.querySelectorAll("[data-pickup-session-page]")];
    t.equal(links.map((link) => link.getAttribute("href")).join(),
      `#/sessions/${typed(2, "pickup").id},#/sessions/${typed(3, "training").id}`);
    t.equal(links[0].textContent, "Open the list");
    t.assert(links[0].classList.contains("app-sessions-primary"), "for a session members can see, its list is the first thing to open");
  });
  await withManage({ service: pickupTestService([pickupTestRow(2, { status: "published" })]) }, async (view) => {
    t.equal(view.main.querySelector("[data-pickup-session-page]"), null, "the pickup screen without sessions has no such page");
  });
});

testAsync("[manage sessions] a card has one primary action by state, with editing and copying under More", async (t) => {
  const later = typed(1, "pickup", { title: "Invented later pickup", start_time: "2030-06-22T20:00:00Z", status: "published" });
  const sooner = typed(2, "training", { title: "Invented sooner training", start_time: "2030-06-15T20:00:00Z" });
  const old = typed(3, "pickup", { title: "Invented old pickup", start_time: "2020-06-15T20:00:00Z", status: "locked" });
  const older = typed(4, "friendly", { title: "Invented older game", start_time: "2019-06-15T20:00:00Z", status: "cancelled", cancellation_reason: "Rain" });
  await withManage({ service: pickupTestService([older, later, old, sooner]), sessions: true }, async (view) => {
    // No card of introduction, and the form takes no room until it is opened.
    t.equal(view.main.querySelector(".app-eyebrow"), null);
    t.equal(view.main.querySelector("header.app-state"), null);
    const panel = view.main.querySelector("[data-pickup-editor]");
    t.equal(panel.hidden, true);
    const list = view.main.querySelector("[data-pickup-list]");
    t.assert(Boolean(panel.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING), "the form stands above the list");
    // Only the active group has interactive cards. Upcoming sessions open first.
    const titles = () => [...list.querySelectorAll(".app-pickup-row h3")].map((heading) => heading.textContent).join("|");
    const row = (record) => view.main.querySelector(`[data-pickup-row="${record.id}"]`);
    const first = (record) => [...row(record).querySelectorAll(":scope > .app-pickup-actions > .app-button")]
      .map((control) => control.textContent.trim()).join("|");
    const more = (record) => [...row(record).querySelectorAll("[data-pickup-more] button")].map((control) => control.textContent.trim()).join("|");
    t.equal(view.group("upcoming").getAttribute("aria-pressed"), "true");
    t.equal(titles(), "Invented later pickup");
    t.equal(first(later), "Open the list");
    t.equal(row(later).querySelector("[data-pickup-session-page]").getAttribute("href"), `#/sessions/${later.id}`);
    t.equal(more(later), "Edit details|Close registration|Cancel game|Copy to a new date");
    view.group("past").click();
    t.equal(titles(), "Invented old pickup|Invented older game");
    t.assert(row(older).textContent.includes("Cancellation reason: Rain"));
    t.equal(first(old), "View details");
    t.equal(more(old), "Copy to a new date");
    t.equal(first(older), "View details");
    t.equal(more(older), "Copy to a new date|Delete game");
    t.equal(view.main.querySelectorAll('[data-pickup-action="delete"]').length, 1);
    view.group("drafts").click();
    t.equal(document.activeElement, view.group("drafts"));
    t.equal(titles(), "Invented sooner training");
    t.equal(row(sooner).querySelector("[data-pickup-state]").textContent, "Draft");
    const when = row(sooner).querySelector("[data-pickup-when]").textContent;
    t.assert(/^Sat, Jun 15, 2030 · 1:00 PM (PDT|GMT-7)$/.test(when), when);
    t.assert(row(sooner).textContent.includes("Practice field"));
    t.assert(!row(sooner).textContent.includes("America/Los_Angeles") && !row(sooner).textContent.includes("No saved venue"));
    t.equal(first(sooner), "Review publication");
    t.assert(view.button("publish", sooner.id).classList.contains("app-pickup-primary"));
    t.equal(row(sooner).querySelector("[data-pickup-more]").open, false);
    t.equal(more(sooner), "Edit details|Cancel game|Copy to a new date");
    row(sooner).querySelector("[data-pickup-more] summary").click();
    t.equal(view.service.calls.list.length, 1, "filtering is local");
    // Reload stands after the list, with the page buttons.
    t.equal([...view.main.querySelectorAll('nav[aria-label="Session pages"] button')].map((control) => control.textContent).join("|"),
      "Previous page|Next page|Reload games");
    // Opening a session's details shows the form; closing it takes it away again.
    view.button("open", sooner.id).click();
    t.equal(panel.hidden, false);
    t.equal(document.activeElement, panel);
    view.button("discard").click();
    t.equal(panel.hidden, true);
    view.button("publish", sooner.id).click();
    t.equal(panel.hidden, false, "confirming a publication is shown there too");
  });
});

testAsync("[manage sessions] admin tools follow the cards, and the roster opens directly without losing the share page", async (t) => {
  const game = typed(1, "pickup", { status: "published" });
  await withManage({ service: pickupTestService([game]), sessions: true, admin: true }, async (view) => {
    const links = view.main.querySelector("[data-manage-links]");
    t.equal(links.querySelector("h2").textContent, "Admin tools");
    t.equal([...links.querySelectorAll("a")].map((link) => `${link.textContent} ${link.getAttribute("href")}`).join("|"),
      "Attendance #/admin/attendance|Fees #/admin/fees|Admins #/admin/admins");
    const card = view.main.querySelector("[data-pickup-row]");
    t.assert(Boolean(card.compareDocumentPosition(links) & Node.DOCUMENT_POSITION_FOLLOWING));
    t.equal(card.querySelector("[data-pickup-roster]").getAttribute("href"), `#/sessions/${game.id}/check-in`);
    t.equal(card.querySelector("[data-pickup-more] [data-pickup-session-page]").getAttribute("href"), `#/sessions/${game.id}`);
  });
  // Where the photographers' pages are on, an admin has one more link; nobody else has any.
  await withManage({ service: pickupTestService([typed(1, "pickup")]), sessions: true, admin: true, photographers: true }, async (view) => {
    t.equal([...view.main.querySelectorAll("[data-manage-links] a")].map((link) => `${link.textContent} ${link.getAttribute("href")}`).join("|"),
      "Attendance #/admin/attendance|Fees #/admin/fees|Admins #/admin/admins|Photographers #/admin/photographers");
  });
  await withManage({ service: pickupTestService([typed(1, "pickup")]), sessions: true, photographers: true }, async (view) => {
    t.equal(view.main.querySelector("[data-manage-links]"), null);
  });
  // Without the session screens the page is the pickup page, whoever opens it.
  await withManage({ service: pickupTestService([pickupTestRow(1)]), admin: true }, async (view) => {
    t.equal(view.main.querySelector("[data-manage-links]"), null);
  });
});

testAsync("[manage sessions] filters are page-local, and paging never hides all results", async (t) => {
  const rows = Array.from({ length: 20 }, (_, index) => typed(index + 1, "pickup"));
  rows.push(typed(21, "training", { status: "published", start_time: "2030-06-25T20:00:00Z" }),
    typed(22, "training", { status: "reg_closed" }));
  await withManage({ service: pickupTestService(rows), sessions: true }, async (view) => {
    t.equal(view.group("drafts").getAttribute("aria-pressed"), "true");
    t.equal(view.main.querySelectorAll("[data-pickup-row]").length, 20);
    view.button("next").click(); await pickupTestSettle();
    t.equal(view.main.querySelector("[data-pickup-page]").textContent, "Page 2 · Filter this page");
    t.equal(view.group("upcoming").getAttribute("aria-pressed"), "true");
    t.equal(view.main.querySelector("[data-pickup-row]").dataset.pickupRow, rows[21].id, "soonest first");
    t.assert(view.button("next").disabled);
    view.button("previous").click(); await pickupTestSettle();
    t.equal(view.group("drafts").getAttribute("aria-pressed"), "true");
    t.equal(view.service.calls.list.map(([request]) => request.offset).join(), "0,20,0");
  });
});

testAsync("[manage sessions] a past-only page opens on past sessions; an empty page says how to start", async (t) => {
  const old = typed(3, "pickup", { title: "Invented old pickup", start_time: "2020-06-15T20:00:00Z", status: "locked" });
  await withManage({ service: pickupTestService([old]), sessions: true }, async (view) => {
    t.equal(view.group("upcoming").disabled, true);
    t.equal(view.group("past").getAttribute("aria-pressed"), "true");
    t.equal(view.button("open", old.id).textContent, "View details");
  });
  await withManage({ service: pickupTestService([]), sessions: true }, async (view) => {
    t.equal(view.main.querySelector("[data-pickup-list]").textContent.trim(), "No sessions on this page. Create a draft to start.");
  });
});

testAsync("[manage sessions] without the switch the screen is the pickup screen, with no type and no copy", async (t) => {
  await withManage({ service: pickupTestService([pickupTestRow(1)]) }, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Manage pickup games");
    t.equal(view.button("new").textContent, "Create pickup");
    t.equal(view.main.querySelector("[data-pickup-type]"), null);
    t.equal(view.button("copy"), null);
    t.equal(view.main.querySelector("[data-pickup-drafts]"), null);
    view.button("new").click();
    t.equal(view.field("game_type"), null);
  });
});

testAsync("[manage sessions] the form starts with what every session needs; the rest is under More options, open when the session has any of it", async (t) => {
  const bare = typed(1, "pickup", { title: "Invented bare pickup", gather_time: null, end_time: null, kit_color: null });
  const full = typed(2, "training", { title: "Invented full training" });   // it has a gather time, an end and a kit
  const noted = typed(3, "pickup", { title: "Invented noted pickup", gather_time: null, end_time: null, kit_color: null, notes: "Bring both shirts" });
  const gathered = typed(4, "pickup", { title: "Invented gathered pickup", end_time: null, kit_color: null });   // when to be there, and no end
  await withManage({ service: pickupTestService([bare, full, noted, gathered]), sessions: true }, async (view) => {
    const names = (root) => [...root.querySelectorAll("input[name], select[name], textarea[name]")].map((field) => field.name).join(",");
    const more = () => view.main.querySelector("[data-pickup-options]");
    // A new draft: six fields and the teams, with when to be there just before the kick-off. The other eleven are folded away.
    view.button("new").click();
    t.equal(more().open, false);
    t.equal(more().querySelector("summary").textContent, "More options");
    t.equal(names(more()), "opponent,address,team_id,venue_id,timezone,end_time,registration_opens_at,registration_closes_at,kit_color,fee_override,notes");
    t.equal(names(view.form()).split(",").filter((name) => !names(more()).split(",").includes(name)).join(","),
      "game_type,title,field_label,gather_time,start_time,capacity");
    t.equal(view.form().querySelector('label[for="pickup-gather_time"]').textContent, "Gather time (optional)");
    t.equal(view.field("gather_time").value + view.field("end_time").value, "", "neither is filled in for the organiser");
    t.assert(Boolean(view.form().querySelector("[data-pickup-teams]").compareDocumentPosition(more()) & Node.DOCUMENT_POSITION_FOLLOWING),
      "the teams come before what is folded away");
    for (const field of view.form().querySelectorAll("input[name], select[name], textarea[name]")) {
      t.assert(view.form().querySelector(`label[for="${field.id}"]`), `${field.name} has its label`);
    }
    // A problem in a folded field opens the part and puts the keyboard in the field.
    pickupTestFill(view.form(), { end_time: "2030-06-15T12:00" });
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(more().open, true);
    t.equal(document.activeElement, view.field("end_time"));
    t.equal(view.main.querySelector('[data-pickup-field-error="end_time"]').textContent, "End time must be after the start.");
    view.button("discard").click();
    // A session with none of it: folded. A session with an end and a kit: open. One with notes: open.
    view.button("open", bare.id).click();
    t.equal(more().open, false);
    view.button("discard").click();
    // When to be there is not folded away, so a session that has it and no end stays folded, with the time on show.
    view.button("open", gathered.id).click();
    t.equal(more().open, false);
    t.equal(view.field("gather_time").value, "2030-06-15T12:30");
    t.equal(more().contains(view.field("gather_time")), false);
    t.equal(view.field("end_time").value, "");
    view.button("discard").click();
    view.button("open", noted.id).click();
    t.equal(more().open, true);
    t.equal(view.field("notes").value, "Bring both shirts");
    view.button("discard").click();
    view.button("open", full.id).click();
    t.equal(more().open, true);
    t.equal(view.field("kit_color").value, "Blue");
    view.button("discard").click();
    // A copy starts as the session it is copied from.
    view.button("copy", full.id).click();
    t.equal(more().open, true);
  });
  // Without the session screens the form is as it was: every field in one list.
  await withManage({ service: pickupTestService([pickupTestRow(1)]) }, async (view) => {
    view.button("new").click();
    t.equal(view.main.querySelector("[data-pickup-options]"), null);
    t.equal([...view.form().querySelectorAll("input[name], select[name], textarea[name]")].map((field) => field.name).join(","),
      "team_id,venue_id,timezone,title,field_label,gather_time,start_time,end_time,capacity,registration_opens_at,registration_closes_at,kit_color,fee_override,notes");
  });
});

testAsync("[manage sessions] a new draft is saved as the chosen type", async (t) => {
  const saves = [];
  const service = pickupTestService([], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(900, request.type, { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    view.button("new").click();
    t.equal(view.main.querySelector("[data-pickup-editor] h2").textContent, "Create a session draft");
    t.equal([...view.field("game_type").options].map((option) => option.textContent).join(), "Pickup,Training,Game");
    t.equal(view.field("game_type").value, "pickup");
    view.field("game_type").value = "training";
    view.field("title").value = "Invented Sunday training";
    view.field("start_time").value = "2030-06-16T09:00";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves.length, 1);
    t.equal(saves[0].request.type, "training");
    t.equal(saves[0].request.row, null);
    t.equal(saves[0].details.title, "Invented Sunday training");
    t.equal(Object.prototype.hasOwnProperty.call(saves[0].details, "game_type"), false);
  });
});

testAsync("[manage sessions] an existing session shows its type as fixed and saves without one", async (t) => {
  const saves = [];
  const service = pickupTestService([typed(1, "training")], { save: async (details, request) => {
    saves.push(request);
    return typed(1, "training", { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    view.button("open", pickupTestRow(1).id).click();
    t.equal(view.main.querySelector("[data-pickup-editor] h2").textContent, "Edit training session");
    t.equal(view.main.querySelector("[data-pickup-type-fixed]").textContent, "Type: Training. The type is fixed once a session is created.");
    t.equal(view.field("game_type"), null);
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves.length, 1);
    t.equal(saves[0].row.id, pickupTestRow(1).id);
    t.equal(saves[0].type, undefined);
  });
});

testAsync("[manage sessions] Copy to a new date starts a new draft one week later, of the same type", async (t) => {
  const saves = [];
  // Kick-off 1:00 PM on Saturday 15 June 2030 in Los Angeles, gathering at 12:30, ending at 3:00.
  const source = typed(1, "training", { title: "Invented weekly training", status: "locked", capacity: 18,
    gather_time: "2030-06-15T19:30:00Z", start_time: "2030-06-15T20:00:00Z", end_time: "2030-06-15T22:00:00Z",
    registration_opens_at: null, registration_closes_at: "2030-06-15T19:00:00Z", notes: "Bring water" });
  const service = pickupTestService([source], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(901, request.type, { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    view.button("copy", source.id).click();
    t.equal(view.main.querySelector("[data-pickup-editor] h2").textContent, "Copy to a new date");
    t.assert(view.main.querySelector("[data-pickup-copy-note]").textContent.includes('copied from "Invented weekly training"'));
    t.assert(view.main.querySelector("[data-pickup-copy-note]").textContent.endsWith("Check the dates before saving."), "no word about teams when there are none");
    t.equal(view.field("game_type").value, "training");
    t.equal(view.field("title").value, "Invented weekly training");
    t.equal(view.field("capacity").value, "18");
    t.equal(view.field("notes").value, "Bring water");
    t.equal(view.field("gather_time").value, "2030-06-22T12:30");
    t.equal(view.field("start_time").value, "2030-06-22T13:00");
    t.equal(view.field("end_time").value, "2030-06-22T15:00");
    t.equal(view.field("registration_closes_at").value, "2030-06-22T12:00");
    t.equal(view.field("registration_opens_at").value, "");
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves.length, 1);
    t.equal(saves[0].request.row, null, "a copy is a new draft, never an edit of the source");
    t.equal(saves[0].request.type, "training");
    t.equal(saves[0].details.start_time, "2030-06-22T20:00:00Z");
    t.equal(saves[0].details.gather_time, "2030-06-22T19:30:00Z");
    t.equal(saves[0].details.registration_closes_at, "2030-06-22T19:00:00Z");
    t.equal(saves[0].details.title, "Invented weekly training");
  });
});

testAsync("[manage sessions] a session's opponent and address are under More options: typed, they are saved; a session that has them opens with them", async (t) => {
  const saves = [];
  const game = typed(1, "friendly", { title: "Invented game", gather_time: null, end_time: null, kit_color: null,
    opponent: "Invented Rovers", address: "12 Invented Road" });
  const service = pickupTestService([game], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(request.row ? 1 : 906, request.type || "friendly", { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    const more = () => view.main.querySelector("[data-pickup-options]");
    // A new draft: the two fields are there, empty, each with its label, and nothing typed sends nothing.
    view.button("new").click();
    t.equal(view.form().querySelector('label[for="pickup-opponent"]').textContent, "Opponent (optional)");
    t.equal(view.form().querySelector('label[for="pickup-address"]').textContent, "Address (optional)");
    t.equal(view.field("opponent").value + view.field("address").value, "");
    t.assert(more().contains(view.field("opponent")) && more().contains(view.field("address")), "both are under More options");
    pickupTestFill(view.form(), { title: "Invented Saturday game", opponent: "  Invented United ", address: "7 Invented Road" });
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves.length, 1);
    t.equal(`${saves[0].details.opponent}|${saves[0].details.address}`, "Invented United|7 Invented Road", "trimmed, and sent with the details");
    await pickupTestSettle();
    // A session that has them: More options is open, and the fields hold them.
    view.button("open", game.id).click();
    t.equal(more().open, true);
    t.equal(`${view.field("opponent").value}|${view.field("address").value}`, "Invented Rovers|12 Invented Road");
    // Emptied and saved: sent as nothing.
    pickupTestFill(view.form(), { opponent: "", address: "" });
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify([saves[1].details.opponent, saves[1].details.address]), "[null,null]");
    await pickupTestSettle();
    // An opponent that is too long is said under its field, and nothing is saved.
    view.button("new").click();
    pickupTestFill(view.form(), { title: "Invented Saturday game", opponent: "x".repeat(101) });
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves.length, 2);
    t.equal(view.main.querySelector('[data-pickup-field-error="opponent"]').textContent, "Use 100 characters or fewer.");
    t.equal(more().open, true, "the part opens for the problem");
  });
  // Without the session screens the form has neither field.
  await withManage({ service: pickupTestService([pickupTestRow(1)]) }, async (view) => {
    view.button("new").click();
    t.equal(view.field("opponent"), null);
    t.equal(view.field("address"), null);
  });
});

const BLACK = "c0330000-0000-4000-8000-000000000801";
const teamRows = (view) => [...view.main.querySelectorAll("[data-pickup-team]")].map((row) => [row.dataset.teamId,
  row.querySelector("[data-team-name]").value, row.querySelector("[data-team-capacity]").value].join("/"));

testAsync("[manage sessions] teams are added in the form and set the session's limit", async (t) => {
  const saves = [];
  const service = pickupTestService([], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(902, request.type, { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    view.button("new").click();
    t.equal(view.main.querySelectorAll("[data-pickup-team]").length, 0, "a new session starts as one plain list");
    t.equal(view.field("capacity").readOnly, false);
    view.button("team-add").click(); view.button("team-add").click();
    t.equal(teamRows(view).join("|"), "/Team 1/11|/Team 2/11");
    t.equal(view.field("capacity").readOnly, true);
    t.equal(view.field("capacity").value, "22");
    const second = view.main.querySelectorAll("[data-pickup-team]")[1];
    second.querySelector("[data-team-name]").value = "White";
    second.querySelector("[data-team-capacity]").value = "9";
    second.querySelector("[data-team-capacity]").dispatchEvent(new Event("change", { bubbles: true }));
    t.equal(view.field("capacity").value, "20");
    view.field("title").value = "Invented Thursday pickup";
    view.field("start_time").value = "2030-06-20T19:45";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves.length, 1);
    t.equal(JSON.stringify(saves[0].request.teams),
      JSON.stringify([{ id: null, name: "Team 1", capacity: 11, outside: false }, { id: null, name: "White", capacity: 9, outside: false }]));
    t.equal(saves[0].details.capacity, null, "the service works the limit out from the teams");
    t.equal(saves[0].request.type, "pickup");
  });
});

testAsync("[manage sessions] a team without a name is refused in the form, and a removed team is not sent", async (t) => {
  const saves = [];
  const source = typed(1, "pickup", { status: "published", capacity: 22,
    teams: [{ id: BLACK, name: "Black", capacity: 11, taken: 0 }, { id: BLACK.replace(/801$/, "802"), name: "White", capacity: 11, taken: 0 }] });
  const service = pickupTestService([source], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(1, "pickup", { ...details, status: "published", updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    t.equal(view.main.querySelector("[data-pickup-teams-line]").textContent, "Teams: Black 0/11 · White 0/11");
    view.button("open", source.id).click();
    t.equal(teamRows(view).join("|"), `${BLACK}/Black/11|${BLACK.replace(/801$/, "802")}/White/11`);
    view.main.querySelector("[data-team-name]").value = "  ";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves.length, 0);
    t.assert(view.main.querySelector('[data-pickup-field-error="teams"]').textContent.startsWith("Give each team a name"));
    view.main.querySelector("[data-team-name]").value = "Black";
    view.main.querySelectorAll('[data-pickup-action="team-remove"]')[1].click();
    t.equal(view.field("capacity").value, "11");
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(saves[0].request.teams), JSON.stringify([{ id: BLACK, name: "Black", capacity: 11, outside: false }]));
    t.equal(saves[0].request.row.id, source.id);
  });
});

testAsync("[manage sessions] a copy takes the teams' names and limits as new teams, and a game is one of the types", async (t) => {
  const saves = [];
  const source = typed(1, "friendly", { title: "Invented game", status: "locked", capacity: 22,
    start_time: "2030-06-15T20:00:00Z", gather_time: null, end_time: null, registration_opens_at: null, registration_closes_at: null,
    teams: [{ id: BLACK, name: "Black", capacity: 11, taken: 11 }, { id: BLACK.replace(/801$/, "802"), name: "White", capacity: 11, taken: 10 }] });
  const service = pickupTestService([source], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(903, request.type, { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    t.equal(view.main.querySelector("[data-pickup-type]").textContent, "Game");
    view.button("copy", source.id).click();
    t.equal(view.field("game_type").value, "friendly");
    t.equal(teamRows(view).join("|"), "/Black/11|/White/11", "the copies are new teams with no players");
    t.assert(view.main.querySelector("[data-pickup-copy-note]").textContent.endsWith(
      "Each team keeps the limit it has now, including any place an organiser added: check the limits too."), "the organiser is told to check the limits");
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves[0].request.type, "friendly");
    t.equal(JSON.stringify(saves[0].request.teams),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: null, name: "White", capacity: 11, outside: false }]));
  });
});

// Whose a team is (migration 0011): the club's own, or another club's, which collects its own fees.
const teamTicks = (view) => [...view.main.querySelectorAll("[data-pickup-team]")].map((row) => (
  `${row.querySelector("[data-team-name]").value}:${row.querySelector("[data-team-outside]").checked}`)).join("|");

testAsync("[manage sessions] a team can be marked as another club's: a new team is not, and the tick is sent with the team", async (t) => {
  const saves = [];
  const service = pickupTestService([], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(904, request.type, { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    view.button("new").click();
    t.equal(view.main.querySelector("[data-pickup-teams-outside-help]").textContent,
      "Tick “Another club's team” for a team that another club brings and collects the fees for.");
    view.button("team-add").click(); view.button("team-add").click();
    t.equal(teamTicks(view), "Team 1:false|Team 2:false", "a new team is the club's own");
    const second = view.main.querySelectorAll("[data-pickup-team]")[1];
    const tick = second.querySelector("[data-team-outside]");
    t.equal(tick.type, "checkbox");
    t.equal(tick.closest("label").textContent.trim(), "Another club's team", "the words are the box's label");
    second.querySelector("[data-team-name]").value = "Visitors";
    tick.click();
    t.equal(teamTicks(view), "Team 1:false|Visitors:true");
    t.equal(view.field("capacity").value, "22", "the tick does not change the limit");
    view.field("title").value = "Invented Thursday pickup";
    view.field("start_time").value = "2030-06-20T19:45";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(saves.length, 1);
    t.equal(JSON.stringify(saves[0].request.teams),
      JSON.stringify([{ id: null, name: "Team 1", capacity: 11, outside: false }, { id: null, name: "Visitors", capacity: 11, outside: true }]));
  });
});

testAsync("[manage sessions] a session's teams open as they are kept: another club's team is ticked, can be unticked, and a copy keeps the tick", async (t) => {
  const saves = [];
  const visitors = BLACK.replace(/801$/, "803");
  const source = typed(1, "pickup", { status: "published", capacity: 22,
    teams: [{ id: BLACK, name: "Black", capacity: 11, taken: 3, outside: false }, { id: visitors, name: "Visitors", capacity: 11, taken: 2, outside: true }] });
  const service = pickupTestService([source], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(request.row ? 1 : 905, "pickup", { ...details, status: request.row ? "published" : "draft", updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  await withManage({ service, sessions: true }, async (view) => {
    t.equal(view.main.querySelector("[data-pickup-teams-line]").textContent, "Teams: Black 3/11 · Visitors 2/11", "the list of sessions is as it was");
    view.button("open", source.id).click();
    t.equal(teamTicks(view), "Black:false|Visitors:true");
    // Unticked and saved: both teams are sent, each saying which it is, so the database clears the flag.
    view.main.querySelectorAll("[data-team-outside]")[1].click();
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(saves[0].request.teams),
      JSON.stringify([{ id: BLACK, name: "Black", capacity: 11, outside: false }, { id: visitors, name: "Visitors", capacity: 11, outside: false }]));
    await pickupTestSettle();
    // A copy starts with the teams as the session has them, as new teams.
    view.button("copy", source.id).click();
    t.equal(teamTicks(view), "Black:false|Visitors:true");
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(saves[1].request.teams),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: null, name: "Visitors", capacity: 11, outside: true }]));
  });
});

testAsync("[manage sessions] at 360px a team's row fits, and its tick is a full touch target", async (t) => {
  await withManage({ service: pickupTestService([]), sessions: true }, async (view) => {
    view.main.style.width = "360px";
    view.button("new").click(); view.button("team-add").click();
    t.assert(view.main.scrollWidth <= 360, `the form overflowed: ${view.main.scrollWidth}px`);
    const label = view.main.querySelector("[data-team-outside]").closest("label");
    t.assert(label.getBoundingClientRect().height >= 44, `the tick's label is ${label.getBoundingClientRect().height}px high`);
    t.assert(label.getBoundingClientRect().right <= view.main.getBoundingClientRect().right + 0.5, "the label stays inside the page");
    const box = view.main.querySelector("[data-team-outside]").getBoundingClientRect();
    t.assert(box.width >= 18 && box.height >= 18, `the box is ${box.width} by ${box.height}`);
  });
});

testAsync("[manage sessions] a cancelled session is deleted after a confirmation step that says nobody will see it and that it is kept", async (t) => {
  const kept = typed(1, "training", { title: "Invented training", status: "published" });
  const gone = typed(2, "pickup", { title: "Invented pickup 2", status: "cancelled", cancellation_reason: "Field closed" });
  const service = pickupTestService([kept, gone]);
  await withManage({ service, sessions: true }, async (view) => {
    const panel = view.main.querySelector("[data-pickup-editor]");
    const titles = () => [...view.main.querySelectorAll(".app-pickup-row h3")].map((heading) => heading.textContent).sort().join("|");
    t.equal(titles(), "Invented training");
    t.equal(view.button("delete", kept.id), null, "a session that is not cancelled has no Delete button");
    view.group("past").click();
    t.equal(titles(), "Invented pickup 2");
    view.main.querySelector("[data-pickup-more] summary").click();
    const control = view.button("delete", gone.id);
    t.equal(control.textContent, "Delete game");
    t.equal(control.closest("[data-pickup-more]") !== null, true, "under More");
    control.click();
    // The step: which session, what deleting does, and two buttons. No reason is asked for.
    t.equal(panel.hidden, false);
    t.equal(panel.querySelector("h2").textContent, "Delete game: Invented pickup 2");
    t.assert(panel.textContent.includes("After this nobody sees the game: it is on no list and its page does not open. The game and its sign-up list are kept as archived. No screen brings it back."),
      panel.textContent);
    t.equal([...panel.querySelectorAll("form fieldset button")].map((button) => button.textContent.trim()).join("|"),
      "Confirm deletion|Go back without changing the game");
    t.equal(panel.querySelector("[data-pickup-recovery]").hidden, true, "the reload is not offered until something is uncertain");
    t.equal(panel.querySelector('[name="reason"]'), null);
    t.equal(service.calls.remove.length, 0, "nothing is deleted by opening the step");
    // Going back deletes nothing.
    view.button("discard").click();
    t.equal(panel.hidden, true);
    t.equal(service.calls.remove.length, 0);
    t.equal(view.status().textContent, "Closed without changing the game.");
    // Confirming deletes that session, and the list is read again without it.
    view.button("delete", gone.id).click();
    const lists = service.calls.list.length;
    pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
    t.equal(view.status().textContent, "Deleting the game…");
    await pickupTestSettle();
    t.equal(service.calls.remove.length, 1);
    t.equal(service.calls.remove[0][0].id, gone.id);
    t.equal(service.calls.remove[0][0].updated_at, gone.updated_at, "with the version the list showed");
    t.equal(service.calls.transition.length + service.calls.save.length, 0);
    t.equal(service.calls.list.length, lists + 1);
    t.equal(view.status().textContent, "Game deleted.");
    t.equal(titles(), "Invented training");
    t.equal(panel.hidden, true);
  });
});

testAsync("[manage sessions] a deletion that is refused or not confirmed deletes nothing on the page and offers to reload", async (t) => {
  const gone = typed(2, "pickup", { title: "Invented pickup 2", status: "cancelled", cancellation_reason: "Field closed" });
  for (const [code, sentence] of [
    ["pickup_conflict", "This game changed after you opened it. Reload and review its current details before trying again."],
    ["save_unconfirmed", "We could not confirm whether the change was saved. Reload and check the game before retrying. For a new draft, look for it in the list to avoid creating a duplicate."],
  ]) {
    const service = pickupTestService([gone], { remove: async () => { throw Object.assign(new Error(code), { code }); } });
    await withManage({ service, sessions: true }, async (view) => {
      const panel = view.main.querySelector("[data-pickup-editor]");
      view.button("delete", gone.id).click();
      pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
      await pickupTestSettle();
      t.equal(service.calls.remove.length, 1, code);
      t.equal(view.main.querySelector("[data-pickup-error]").textContent, sentence, code);
      t.equal(panel.querySelector("[data-pickup-recovery]").hidden, false, "the reload is offered");
      t.equal(view.main.querySelectorAll(".app-pickup-row").length, 1, "the session is still on the page");
      // A second press sends nothing more.
      pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
      await pickupTestSettle();
      t.equal(service.calls.remove.length, 1);
    });
  }
  // With the session screens off, the old list has no such button, and the step cannot be opened.
  await withManage({ service: pickupTestService([gone]) }, async (view) => {
    t.equal(view.button("delete"), null);
  });
});

// A game's kit colour (2026-12-12: a game drafted from the schedule was published without one, and
// its page said nothing about what to wear).
testAsync("[manage sessions] a game's kit color is asked with the first fields; for a pickup or a training it stays under More options", async (t) => {
  const game = typed(1, "friendly", { title: "Invented game", gather_time: null, end_time: null, kit_color: null });
  const kitted = typed(2, "friendly", { title: "Invented kitted game", gather_time: null, end_time: null });   // its kit is Blue
  const training = typed(3, "training", { title: "Invented training", gather_time: null, end_time: null });   // its kit is Blue
  await withManage({ service: pickupTestService([game, kitted, training]), sessions: true }, async (view) => {
    const more = () => view.main.querySelector("[data-pickup-options]");
    const names = (root) => [...root.querySelectorAll("input[name], select[name], textarea[name]")].map((field) => field.name).join(",");
    const first = () => names(view.form()).split(",").filter((name) => !names(more()).split(",").includes(name)).join(",");
    // A game: the kit is the last of the first fields, and is not folded away.
    view.button("open", game.id).click();
    t.equal(first(), "title,field_label,gather_time,start_time,capacity,kit_color");
    t.equal(more().contains(view.field("kit_color")), false);
    t.equal(more().open, false);
    t.equal(view.form().querySelector('label[for="pickup-kit_color"]').textContent, "Kit color (optional)");
    view.button("discard").click();
    // A game that has its kit shows it there. More options stays folded: nothing under it is set.
    view.button("open", kitted.id).click();
    t.equal(view.field("kit_color").value, "Blue");
    t.equal(more().contains(view.field("kit_color")), false);
    t.equal(more().open, false);
    view.button("discard").click();
    // A training that has a kit: under More options, which is open for it, as before.
    view.button("open", training.id).click();
    t.equal(more().contains(view.field("kit_color")), true);
    t.equal(more().open, true);
    view.button("discard").click();
    // A new draft: the type chosen on the form decides, and what was typed moves with the field.
    view.button("new").click();
    t.equal(more().contains(view.field("kit_color")), true);
    view.field("kit_color").value = "White";
    view.field("game_type").value = "friendly";
    view.field("game_type").dispatchEvent(new Event("change", { bubbles: true }));
    t.equal(first(), "game_type,title,field_label,gather_time,start_time,capacity,kit_color");
    t.equal(view.field("kit_color").value, "White");
    view.field("game_type").value = "training";
    view.field("game_type").dispatchEvent(new Event("change", { bubbles: true }));
    t.equal(names(more()), "opponent,address,team_id,venue_id,timezone,end_time,registration_opens_at,registration_closes_at,kit_color,fee_override,notes");
    t.equal(view.field("kit_color").value, "White");
    view.button("discard").click();
    // A copy of a game starts as a game.
    view.button("copy", kitted.id).click();
    t.equal(view.field("game_type").value, "friendly");
    t.equal(more().contains(view.field("kit_color")), false);
  });
});

testAsync("[manage sessions] publishing a game that has no kit color asks for it in the same step, and saves it with the publication", async (t) => {
  const game = typed(1, "friendly", { title: "Invented game", kit_color: null });
  const service = pickupTestService([game]);
  await withManage({ service, sessions: true }, async (view) => {
    const panel = view.main.querySelector("[data-pickup-editor]");
    const step = () => panel.querySelector("[data-pickup-transition]");
    view.button("publish", game.id).click();
    t.equal(panel.querySelector("h2").textContent, "Publish game: Invented game");
    const field = step().querySelector('[name="kit_color"]');
    t.assert(field && field.matches("[data-pickup-publish-kit]"), "the step has a field for the kit");
    t.equal(step().querySelector('label[for="pickup-publish-kit"]').textContent, "Kit color");
    t.equal(panel.querySelector("#pickup-publish-kit-help").textContent, "This game has no kit color yet, and players ask what to wear. Type it here to publish the game with it. Left empty, the game's page says that the kit is to be confirmed.");
    t.assert(!panel.querySelector("p").textContent.includes("Kit:"), "there is no kit to show yet");
    t.equal(service.calls.save.length + service.calls.transition.length, 0, "nothing is sent by opening the step");
    field.value = "  Blue  ";
    pickupTestSubmit(step());
    await pickupTestSettle();
    // The kit is saved first, with every other detail as it was; the game as it was saved is then published.
    t.equal(service.calls.save.length, 1);
    const [details, request] = service.calls.save[0];
    t.equal(details.kit_color, "Blue");
    t.equal(Object.keys(details).sort().join(),
      "capacity,end_time,field_label,gather_time,kit_color,notes,registration_closes_at,registration_opens_at,start_time,team_id,timezone,title,venue_id");
    for (const name of ["title", "field_label", "gather_time", "start_time", "end_time", "capacity", "team_id", "venue_id", "timezone", "notes"]) {
      t.equal(details[name], game[name], name);
    }
    t.equal(request.row.id, game.id);
    t.equal(request.row.updated_at, game.updated_at, "with the version the list showed");
    t.equal(request.teams, undefined, "no teams are sent: the game keeps the ones it has");
    t.equal(service.calls.transition.length, 1);
    t.equal(service.calls.transition[0][1], "publish");
    t.equal(service.calls.transition[0][0].kit_color, "Blue");
    t.equal(service.calls.transition[0][0].updated_at, "2030-06-01T11:00:00.123457Z", "the game as the save left it");
    t.equal(view.status().textContent, "Game published. Its kit color was saved.");
    t.equal(panel.hidden, true);
    t.equal(view.main.querySelector(`[data-pickup-row="${game.id}"] [data-pickup-state]`).textContent, "Published");
  });
  // A saved venue decides the time zone that is sent, as in the form: here the game still carries the zone its venue had.
  const park = { ...pickupTestOptions().venues[0], name: "Invented Park", timezone: "America/Los_Angeles" };
  const away = typed(1, "friendly", { title: "Invented game", kit_color: null, venue_id: park.id, timezone: "America/Vancouver" });
  const far = pickupTestService([away], { options: async () => pickupTestOptions({ venues: [park] }) });
  await withManage({ service: far, sessions: true }, async (view) => {
    const panel = view.main.querySelector("[data-pickup-editor]");
    view.button("publish", away.id).click();
    panel.querySelector('[name="kit_color"]').value = "Blue";
    pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
    await pickupTestSettle();
    t.equal(far.calls.save[0][0].timezone, "America/Los_Angeles");
    t.equal(far.calls.save[0][0].start_time, away.start_time, "the instants are sent as they are");
    t.equal(far.calls.transition.length, 1);
  });
});

testAsync("[manage sessions] publishing without a kit typed is as before; a kit that is refused publishes nothing; other sessions are not asked", async (t) => {
  const game = typed(1, "friendly", { title: "Invented game", kit_color: null });
  const kitted = typed(2, "friendly", { title: "Invented kitted game" });   // its kit is Blue
  const pickup = typed(3, "pickup", { title: "Invented pickup 3", kit_color: null });
  const training = typed(4, "training", { title: "Invented training" });   // its kit is Blue
  const refusal = (fields) => async () => { throw Object.assign(new Error("invalid_pickup"), { code: "invalid_pickup", fields }); };
  // Left empty: one call, the publication.
  const plain = pickupTestService([game]);
  await withManage({ service: plain, sessions: true }, async (view) => {
    const panel = view.main.querySelector("[data-pickup-editor]");
    view.button("publish", game.id).click();
    pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
    await pickupTestSettle();
    t.equal(plain.calls.save.length, 0);
    t.equal(plain.calls.transition.length, 1);
    t.equal(view.status().textContent, "Game published.");
  });
  // A session that has a kit shows it in the step and is not asked; a pickup without one is not asked either.
  await withManage({ service: pickupTestService([kitted, pickup, training]), sessions: true }, async (view) => {
    const panel = view.main.querySelector("[data-pickup-editor]");
    for (const [row, shown] of [[kitted, true], [pickup, false], [training, true]]) {
      view.button("publish", row.id).click();
      t.equal(panel.querySelector('[name="kit_color"]'), null, row.title);
      t.equal(panel.querySelector("p").textContent.endsWith("Kit: Blue"), shown, row.title);
      t.equal(panel.textContent.includes("Kit"), shown, row.title);
      view.button("discard").click();
    }
  });
  // Without the session screens the step is as it was.
  await withManage({ service: pickupTestService([pickupTestRow(1)]) }, async (view) => {
    view.button("publish").click();
    t.equal(view.main.querySelector("[data-pickup-editor]").textContent.includes("Kit"), false);
  });
  // A kit the service refuses: its problem stands under the field, and nothing is published.
  const refused = pickupTestService([game], { save: refusal({ kit_color: "Use 100 characters or fewer." }) });
  await withManage({ service: refused, sessions: true }, async (view) => {
    const panel = view.main.querySelector("[data-pickup-editor]");
    view.button("publish", game.id).click();
    panel.querySelector('[name="kit_color"]').value = "B".repeat(101);
    pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
    await pickupTestSettle();
    t.equal(refused.calls.save.length, 1);
    t.equal(refused.calls.transition.length, 0, "nothing is published");
    t.equal(panel.hidden, false, "the step stays open for a correction");
    t.equal(panel.querySelector('[data-pickup-field-error="kit_color"]').textContent, "Use 100 characters or fewer.");
    t.equal(panel.querySelector('[name="kit_color"]').getAttribute("aria-invalid"), "true");
    t.equal(view.main.querySelector("[data-pickup-error]").textContent, "Check the highlighted game details before continuing.");
    t.equal(view.main.querySelector(`[data-pickup-row="${game.id}"] [data-pickup-state]`).textContent, "Draft");
  });
  // A refusal that names another detail is said under the one field this step has.
  const other = pickupTestService([game], { save: refusal({ team_id: "Choose a team you can manage." }) });
  await withManage({ service: other, sessions: true }, async (view) => {
    const panel = view.main.querySelector("[data-pickup-editor]");
    view.button("publish", game.id).click();
    panel.querySelector('[name="kit_color"]').value = "Blue";
    pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
    await pickupTestSettle();
    t.equal(other.calls.transition.length, 0);
    t.equal(panel.querySelector('[data-pickup-field-error="kit_color"]').textContent, "The kit color was not saved, and the game was not published: check this game under Edit details, and add its kit there.");
  });
  // The kit was saved and the publication is not confirmed: the reload is offered, and a second press sends nothing.
  const lost = pickupTestService([game], { transition: async () => { throw Object.assign(new Error("save_unconfirmed"), { code: "save_unconfirmed" }); } });
  await withManage({ service: lost, sessions: true }, async (view) => {
    const panel = view.main.querySelector("[data-pickup-editor]");
    view.button("publish", game.id).click();
    panel.querySelector('[name="kit_color"]').value = "Blue";
    pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
    await pickupTestSettle();
    t.equal(lost.calls.save.length, 1);
    t.equal(lost.calls.transition.length, 1);
    t.equal(panel.querySelector("[data-pickup-recovery]").hidden, false, "the reload is offered");
    pickupTestSubmit(panel.querySelector("[data-pickup-transition]"));
    await pickupTestSettle();
    t.equal(lost.calls.save.length + lost.calls.transition.length, 2);
  });
});
