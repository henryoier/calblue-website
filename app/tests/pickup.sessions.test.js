import { pickupView } from "../views/pickup.js";
import { pickupSessionDataTests } from "./pickup.sessions.data.test.js";
import * as pickup from "../js/pickup.js";
import { testAsync } from "./runner.js";
import { pickupTestRow, pickupTestService, pickupTestSettle, pickupTestSubmit } from "./pickup.test.js";

pickupSessionDataTests(pickup, { testAsync });

// Native DOM tests for the management screen with sessions switched on. Invented service doubles;
// no Auth, RPC, database or network call.
async function withManage(setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = pickupView(main, setup);
  const view = { main, service: setup.service,
    button: (action, id) => main.querySelector(`[data-pickup-action="${action}"]${id ? `[data-pickup-id="${id}"]` : ""}`),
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
    t.assert(view.main.textContent.includes("Pickup and training sessions are managed here."));
  });
});

testAsync("[manage sessions] without the switch the screen is the pickup screen, with no type and no copy", async (t) => {
  await withManage({ service: pickupTestService([pickupTestRow(1)]) }, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Manage pickup games");
    t.equal(view.button("new").textContent, "Create pickup");
    t.equal(view.main.querySelector("[data-pickup-type]"), null);
    t.equal(view.button("copy"), null);
    view.button("new").click();
    t.equal(view.field("game_type"), null);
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
    t.equal([...view.field("game_type").options].map((option) => option.textContent).join(), "Pickup,Training");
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
