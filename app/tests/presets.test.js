// Presets on Manage sessions: the block that lists them, and what the management screen does with
// one. Invented sessions, names and ids; every operation is a local double.
import { presetsBlock } from "../views/presets.js";
import { pickupView } from "../views/pickup.js";
import { presetClean } from "../js/presets.js";
import { testAsync } from "./runner.js";
import { pickupTestOptions, pickupTestRow, pickupTestService, pickupTestSettle, pickupTestSubmit } from "./pickup.test.js";

const id = (number) => `c0380000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const TEAM = pickupTestOptions().teams[0].id;
// Monday December 7, 2026, 10:00 in Los Angeles: the Thursday after it is December 10.
const MONDAY = Date.parse("2026-12-07T18:00:00Z");
const failing = (code) => { const error = new Error("raw detail"); error.code = code; return error; };

export function presetTestRow(number = 1, values = {}) {
  return presetClean({ id: id(number), name: "Thursday pickup", game_type: "pickup", team_id: TEAM, venue_id: null,
    title: "Thursday pickup", field_label: "Fair Oaks Park Field 2", timezone: "America/Los_Angeles", weekday: 4,
    start_clock: "19:05", gather_minutes: 20, duration_minutes: 95, opens_minutes: null, closes_minutes: 120, capacity: 22,
    kit_color: "Black or white", notes: null, teams: [{ name: "Black", capacity: 11 }, { name: "White", capacity: 11 }], ...values });
}

/** A double of the preset service: records each call; `fail` names a call and the code it ends with. */
export function presetTestService({ presets = [presetTestRow()], fail = {}, gates = {} } = {}) {
  const calls = { list: [], saveFrom: [], remove: [] };
  const state = { presets: [...presets] };
  const answer = async (name, value) => {
    if (gates[name]) await gates[name];
    if (fail[name]) throw failing(fail[name]);
    return value();
  };
  return { calls, state,
    list: (...args) => { calls.list.push(args); return answer("list", () => state.presets.map((preset) => ({ ...preset }))); },
    saveFrom: (session, name, options = {}) => { calls.saveFrom.push([session, name, options]); return answer("saveFrom", () => {
      const existing = state.presets.find((preset) => preset.name.toLowerCase() === name.toLowerCase());
      if (existing && !options.replace) throw failing("exists");
      const saved = presetTestRow(900 + calls.saveFrom.length, { name });
      state.presets = [...state.presets.filter((preset) => preset !== existing), saved];
      return saved;
    }); },
    remove: (preset) => { calls.remove.push([preset]); return answer("remove", () => {
      state.presets = state.presets.filter((item) => item.id !== preset);
      return { id: preset };
    }); } };
}

async function withBlock(setup, run) {
  const previousFocus = document.activeElement;
  const root = document.createElement("div"); root.className = "app-pickup"; document.body.append(root);
  const presets = setup.presets === undefined ? presetTestService() : setup.presets;
  const started = [];
  const block = presetsBlock(root, { presets, onStart: (draft, preset) => started.push({ draft, preset }), now: () => MONDAY, ...setup.options });
  const view = { root, presets, block, started,
    rows: () => [...root.querySelectorAll("[data-preset]")],
    button: (action, preset) => root.querySelector(`[data-presets="${action}"]${preset ? `[data-preset-id="${preset}"]` : ""}`),
    form: () => root.querySelector("[data-presets-save]"), name: () => root.querySelector("#preset-name"),
    status: () => root.querySelector("[data-presets-status]"),
    text: () => root.textContent.replace(/\s+/g, " ").trim() };
  try { await pickupTestSettle(); await run(view); }
  finally {
    block.dispose(); root.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[presets view] each preset shows its name and what it holds: type, weekday, time, place and teams", async (t) => {
  const presets = presetTestService({ presets: [presetTestRow(1), presetTestRow(2, { name: "Tuesday training", game_type: "training",
    weekday: 2, start_clock: "09:00", field_label: null, teams: [], capacity: 30 }),
  presetTestRow(3, { name: "Saturday game", game_type: "friendly", weekday: 6, start_clock: "12:30", teams: [], capacity: null })] });
  await withBlock({ presets }, async (view) => {
    t.equal(view.root.querySelector("h2").textContent, "Presets");
    // The block is one line until it is opened: its name and how many presets there are.
    const fold = () => view.root.querySelector("[data-presets-fold]");
    t.equal(fold().open, false);
    t.assert(fold().querySelector("summary").contains(view.root.querySelector("h2")));
    t.equal(view.root.querySelector("[data-presets-count]").textContent, String(view.root.querySelectorAll("[data-preset]").length));
    // Opened by the admin, it stays open when it is drawn again; closed, it stays closed.
    fold().querySelector("summary").click();
    fold().open = true;   // what the browser does after the click
    view.root.querySelector('[data-presets="ask"]').click();
    t.equal(fold().open, true, "the question is shown");
    view.root.querySelector('[data-presets="keep"]').click();
    t.equal(fold().open, true, "still open: the admin opened it");
    fold().querySelector("summary").click();
    fold().open = false;
    view.root.querySelector('[data-presets="ask"]').click();
    t.equal(fold().open, true, "it opens by itself when it has something to ask");
    view.root.querySelector('[data-presets="keep"]').click();
    t.equal(fold().open, false, "and closes again, as the admin left it");
    t.assert(view.text().includes("Start a draft from one, and only the date is left to check."), view.text());
    const lines = view.rows().map((row) => row.querySelector(".app-presets-about").textContent.replace(/\s+/g, " ").trim());
    t.equal(lines.join(" | "), "Thursday pickup Pickup Every Thursday 7:05 PM Fair Oaks Park Field 2 Teams: Black 11, White 11"
      + " | Tuesday training Training Every Tuesday 9:00 AM One list, limit 30"
      + " | Saturday game Game Every Saturday 12:30 PM Fair Oaks Park Field 2 One list, no limit");
    for (const row of view.rows()) {
      t.equal(row.querySelector("strong").getAttribute("translate"), "no", "a name that was typed is not translated");
      t.equal([...row.querySelectorAll("button")].map((button) => button.textContent).join("|"), "New draft from this preset|Delete preset");
    }
    t.equal(view.rows()[0].querySelectorAll('[translate="no"]').length, 4, "the name, the field and the two team names");
    t.equal(view.status().textContent, "");
    t.equal(view.presets.calls.list.length, 1);
  });
});

testAsync("[presets view] with no preset, with the list not loading, and for an account that is not an admin", async (t) => {
  await withBlock({ presets: presetTestService({ presets: [] }) }, async (view) => {
    t.equal(view.root.querySelector("[data-presets-none]").textContent, 'No preset yet. Use "Save as a preset" on a session below.');
    t.equal(view.root.querySelectorAll("button").length, 0);
  });
  const failures = { list: "load_failed" };
  const presets = presetTestService({ fail: failures });
  await withBlock({ presets }, async (view) => {
    t.assert(view.text().includes("The presets could not be loaded."), view.text());
    delete failures.list;
    view.button("reload").click();
    await pickupTestSettle();
    t.equal(view.rows().length, 1);
  });
  await withBlock({ presets: presetTestService({ fail: { list: "access_denied" } }) }, async (view) => {
    t.equal(view.root.querySelector("[data-presets-none]").textContent, "Only admins can use presets.");
    t.equal(view.block.saveFrom(pickupTestRow(1)), false, "nothing to save a session into");
    t.equal(view.form(), null);
  });
  await withBlock({ presets: null }, async (view) => { t.equal(view.root.childNodes.length, 0, "without a preset service there is no block"); });
});

testAsync("[presets view] starting a draft hands over the preset's details for the next such weekday", async (t) => {
  await withBlock({}, async (view) => {
    view.button("start", id(1)).click();
    t.equal(view.started.length, 1);
    const { draft, preset } = view.started[0];
    t.equal(preset.name, "Thursday pickup");
    t.equal(`${draft.day} ${draft.start_time} ${draft.gather_time} ${draft.end_time} ${draft.registration_closes_at} ${draft.registration_opens_at}`,
      "2026-12-10 2026-12-11T03:05:00Z 2026-12-11T02:45:00Z 2026-12-11T04:40:00Z 2026-12-11T01:05:00Z null");
    t.equal(draft.teams.map((team) => `${team.id}:${team.name}:${team.capacity}`).join(), "null:Black:11,null:White:11");
    view.block.lock(true);
    t.equal(view.button("start", id(1)).disabled, true, "while something else is open no draft can be started");
    t.equal(view.button("ask", id(1)).disabled, false, "a preset can still be deleted");
    view.button("start", id(1)).click();
    t.equal(view.started.length, 1);
    view.block.lock(false);
    t.equal(view.button("start", id(1)).disabled, false);
  });
  await withBlock({ presets: presetTestService({ presets: [presetTestRow(1, { timezone: "Invented/Nowhere" })] }) }, async (view) => {
    view.button("start", id(1)).click();
    t.equal(view.started.length, 0);
    t.equal(view.status().textContent, "No date could be worked out for this preset. Create the session by hand.");
    t.equal(view.status().getAttribute("role"), "alert");
  });
});

testAsync("[presets view] deleting asks first; Keep changes nothing; Yes, delete removes the preset and says so", async (t) => {
  await withBlock({ presets: presetTestService({ presets: [presetTestRow(1), presetTestRow(2, { name: "Tuesday training" })] }) }, async (view) => {
    view.button("ask", id(2)).click();
    t.equal(view.rows()[1].querySelector("[data-presets-ask]").textContent, "Delete this preset?");
    t.equal([...view.rows()[1].querySelectorAll("button")].map((button) => button.textContent).join("|"), "New draft from this preset|Yes, delete|Keep");
    t.equal(document.activeElement, view.button("keep"), "the safe answer has the focus");
    view.button("keep").click();
    t.equal(view.presets.calls.remove.length, 0);
    view.button("ask", id(2)).click();
    view.button("confirm", id(2)).click();
    await pickupTestSettle();
    t.equal(JSON.stringify(view.presets.calls.remove), JSON.stringify([[id(2)]]));
    t.equal(view.rows().length, 1);
    t.equal(view.status().textContent, 'Preset "Tuesday training" deleted.');
    t.equal(document.activeElement, view.status());
    t.equal(view.presets.calls.list.length, 2, "the list was read again");
  });
  for (const [code, sentence] of [["missing", "That preset was deleted already. The list is reloaded."],
    ["access_denied", "Only admins can use presets."],
    ["unconfirmed", "We could not confirm that change. The list is reloaded; check it before trying again."],
    ["something_else", "The preset could not be deleted. Check your connection and try again."]]) {
    const presets = presetTestService({ fail: { remove: code } });
    await withBlock({ presets }, async (view) => {
      view.button("ask", id(1)).click();
      view.button("confirm", id(1)).click();
      await pickupTestSettle();
      t.equal(view.status().textContent, sentence, code);
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(presets.calls.list.length, 2, "the list is read again after a failure too");
    });
  }
});

testAsync("[presets view] keeping a session under a name: the title is offered, the name is sent, the list is read again", async (t) => {
  await withBlock({ presets: presetTestService({ presets: [] }) }, async (view) => {
    const fold = () => view.root.querySelector("[data-presets-fold]");
    t.equal(fold().open, false, "one line until something asks");
    t.equal(view.block.saveFrom(pickupTestRow(7, { title: "  Invented pickup 7  " })), true);
    t.equal(fold().open, true, "the line opens by itself to ask for the name");
    t.equal(view.form().querySelector("h3").textContent.replace(/\s+/g, " "), "Save as a preset: Invented pickup 7");
    t.equal(view.root.querySelector('label[for="preset-name"]').textContent, "Preset name");
    t.equal(view.name().value, "Invented pickup 7");
    t.equal(view.name().maxLength, 60);
    t.equal(document.activeElement, view.name());
    t.equal(view.form().querySelector('button[type="submit"]').textContent, "Save preset");
    t.assert(view.text().includes("It keeps no date and no fee."), view.text());
    view.name().value = "  Friday pickup ";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(view.presets.calls.saveFrom), JSON.stringify([[pickupTestRow(7).id, "Friday pickup", { replace: false }]]));
    t.equal(view.form(), null, "the form closes");
    t.equal(view.status().textContent, 'Preset "Friday pickup" saved.');
    t.equal(fold().open, true, "and stays open to say so");
    t.equal(view.rows().length, 1);
    t.equal(view.presets.calls.list.length, 2);
  });
  await withBlock({}, async (view) => {
    view.block.saveFrom(pickupTestRow(7, { title: "x".repeat(80) }));
    t.equal(view.name().value.length, 60, "a long title is cut to what a name may hold");
    view.button("cancel-save").click();
    t.equal(view.form(), null);
    t.equal(view.presets.calls.saveFrom.length, 0);
  });
});

testAsync("[presets view] a name that is in use is replaced only after a second, explicit press", async (t) => {
  await withBlock({}, async (view) => {
    view.block.saveFrom(pickupTestRow(7, { title: "Thursday pickup" }));
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(view.status().textContent, 'A preset named "Thursday pickup" exists. Press "Replace the preset" to put this session\'s details in its place, or change the name.');
    t.equal(view.status().getAttribute("role"), "alert");
    t.equal(view.form().querySelector('button[type="submit"]').textContent, "Replace the preset");
    t.equal(view.name().value, "Thursday pickup");
    t.equal(view.presets.calls.list.length, 1, "nothing changed, so the list is not read again");
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(view.presets.calls.saveFrom.map((call) => call[2])), JSON.stringify([{ replace: false }, { replace: true }]));
    t.equal(view.status().textContent, 'Preset "Thursday pickup" saved.');
    t.equal(view.rows().length, 1, "one preset under the name");
  });
  // Changing the name after the refusal makes it an ordinary save again.
  await withBlock({}, async (view) => {
    view.block.saveFrom(pickupTestRow(7, { title: "Thursday pickup" }));
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    view.name().value = "Thursday pickup two";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(view.presets.calls.saveFrom[1].slice(1)), JSON.stringify(["Thursday pickup two", { replace: false }]));
    t.equal(view.rows().length, 2);
  });
});

testAsync("[presets view] a name that is not one is not sent; each refusal of a save has its own sentence", async (t) => {
  await withBlock({}, async (view) => {
    view.block.saveFrom(pickupTestRow(7));
    for (const bad of ["", "   "]) {
      view.name().value = bad;
      pickupTestSubmit(view.form());
      await pickupTestSettle();
      t.equal(view.status().textContent, "Give the preset a name of 1 to 60 characters.");
      t.equal(document.activeElement, view.name());
    }
    t.equal(view.presets.calls.saveFrom.length, 0);
  });
  for (const [code, sentence, reloads] of [["full", "The list holds 40 presets and is full. Delete one first.", true],
    ["invalid", "Give the preset a name of 1 to 60 characters.", false],
    ["access_denied", "Only admins can use presets.", true],
    ["unconfirmed", "We could not confirm that change. The list is reloaded; check it before trying again.", true],
    ["busy", "A change is already in progress. Wait for its result.", false],
    ["something_else", "The preset could not be saved. Check your connection and try again.", false]]) {
    const presets = presetTestService({ presets: [], fail: { saveFrom: code } });
    await withBlock({ presets }, async (view) => {
      view.block.saveFrom(pickupTestRow(7));
      pickupTestSubmit(view.form());
      await pickupTestSettle();
      t.equal(view.status().textContent, sentence, code);
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(presets.calls.list.length, reloads ? 2 : 1, code);
    });
  }
});

testAsync("[presets view] a second press while saving sends nothing more, and a page that is gone is left alone", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const presets = presetTestService({ presets: [], gates: { saveFrom: gate } });
  await withBlock({ presets }, async (view) => {
    view.block.saveFrom(pickupTestRow(7));
    pickupTestSubmit(view.form());
    pickupTestSubmit(view.form());
    t.equal(view.form().querySelector('button[type="submit"]').disabled, true);
    t.equal(view.block.saveFrom(pickupTestRow(8)), false, "another session cannot be started meanwhile");
    release();
    await pickupTestSettle();
    t.equal(presets.calls.saveFrom.length, 1);
    t.equal(view.rows().length, 1);
  });
  let shown = true;
  const other = presetTestService({ presets: [] });
  const save = other.saveFrom;
  other.saveFrom = async (...args) => { shown = false; return save(...args); };
  await withBlock({ presets: other, options: { isCurrent: () => shown } }, async (view) => {
    view.block.saveFrom(pickupTestRow(7));
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(other.calls.list.length, 1, "nothing is read again for a page that is no longer shown");
  });
});

// ---- The management screen with presets --------------------------------------------------------

async function withManage(setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = pickupView(main, setup);
  const view = { main,
    button: (action, row) => main.querySelector(`[data-pickup-action="${action}"]${row ? `[data-pickup-id="${row}"]` : ""}`),
    preset: (action, preset) => main.querySelector(`[data-presets="${action}"]${preset ? `[data-preset-id="${preset}"]` : ""}`),
    form: () => main.querySelector("[data-pickup-form]"), field: (name) => main.querySelector(`[data-pickup-form] [name="${name}"]`),
    error: () => main.querySelector("[data-pickup-error]") };
  try { await pickupTestSettle(); await pickupTestSettle(); await run(view); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}
const typed = (index, type, overrides = {}) => ({ ...pickupTestRow(index, overrides), game_type: type, teams: overrides.teams || [] });

testAsync("[manage sessions] with the preset service the screen lists the presets above the sessions, and each session can be kept as one", async (t) => {
  const presets = presetTestService();
  await withManage({ service: pickupTestService([typed(1, "pickup"), typed(2, "training")]), sessions: true, presets }, async (view) => {
    const block = view.main.querySelector("[data-pickup-presets]");
    t.equal(block.querySelector("h2").textContent, "Presets");
    t.assert(block.compareDocumentPosition(view.main.querySelector("[data-pickup-list]")) & Node.DOCUMENT_POSITION_FOLLOWING, "the presets come before the list");
    t.equal(view.main.querySelectorAll('[data-pickup-action="preset"]').length, 2);
    t.equal(view.button("preset", pickupTestRow(2).id).textContent, "Save as a preset");
    view.button("preset", pickupTestRow(2).id).click();
    t.equal(block.querySelector("#preset-name").value, "Invented pickup 2");
    pickupTestSubmit(block.querySelector("[data-presets-save]"));
    await pickupTestSettle();
    t.equal(JSON.stringify(presets.calls.saveFrom), JSON.stringify([[pickupTestRow(2).id, "Invented pickup 2", { replace: false }]]));
    t.equal(view.form(), null, "keeping a session as a preset opens no session form");
  });
  for (const setup of [{ sessions: true }, { sessions: false, presets: presetTestService() }]) {
    await withManage({ service: pickupTestService([typed(1, "pickup")]), ...setup }, async (view) => {
      t.equal(view.main.querySelector("#presets-title"), null, JSON.stringify(Object.keys(setup)));
      t.equal(view.button("preset"), null);
    });
  }
});

testAsync("[manage sessions] a draft from a preset opens the form filled in, and is saved like any new draft", async (t) => {
  const saves = [];
  const service = pickupTestService([], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(900, request.type, { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  // The preset's kick-off is far ahead whatever the day the test runs on: the draft is for a Thursday at 19:05.
  await withManage({ service, sessions: true, presets: presetTestService() }, async (view) => {
    view.preset("start", id(1)).click();
    t.equal(view.main.querySelector("[data-pickup-editor] h2").textContent, "New draft from a preset");
    const note = view.main.querySelector("[data-pickup-preset-note]").textContent;
    t.assert(/^The details come from the preset "Thursday pickup"\. Kick-off is set for \d{4}-\d{2}-\d{2} 19:05 \(America\/Los_Angeles\): check the date before saving\.$/.test(note), note);
    t.equal(view.main.querySelector("[data-pickup-copy-note]"), null);
    t.equal(view.field("game_type").value, "pickup");
    t.equal(view.field("title").value, "Thursday pickup");
    t.equal(view.field("field_label").value, "Fair Oaks Park Field 2");
    t.equal(view.field("timezone").value, "America/Los_Angeles");
    t.equal(view.field("kit_color").value, "Black or white");
    const start = view.field("start_time").value;
    t.assert(/^\d{4}-\d{2}-\d{2}T19:05$/.test(start), start);
    t.equal(new Date(`${start.slice(0, 10)}T12:00:00Z`).getUTCDay(), 4, "a Thursday");
    t.equal(view.field("gather_time").value, `${start.slice(0, 10)}T18:45`);
    t.equal(view.field("end_time").value, `${start.slice(0, 10)}T20:40`);
    t.equal(view.field("registration_closes_at").value, `${start.slice(0, 10)}T17:05`);
    t.equal(view.field("registration_opens_at").value, "");
    t.equal([...view.main.querySelectorAll("[data-pickup-team]")].map((row) =>
      `${row.dataset.teamId}:${row.querySelector("[data-team-name]").value}:${row.querySelector("[data-team-capacity]").value}`).join(), ":Black:11,:White:11");
    t.equal(view.field("capacity").value, "22");
    t.equal(view.field("capacity").readOnly, true, "with teams the limit is their sum");
    t.equal(view.preset("start", id(1)).disabled, true, "no second draft while this one is open");
    pickupTestSubmit(view.form());
    await pickupTestSettle(); await pickupTestSettle();
    t.equal(saves.length, 1);
    t.equal(saves[0].request.row, null, "a new draft, not an edit");
    t.equal(saves[0].request.type, "pickup");
    t.equal(JSON.stringify(saves[0].request.teams),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: null, name: "White", capacity: 11, outside: false }]));
    t.equal(saves[0].details.title, "Thursday pickup");
    t.equal(view.preset("start", id(1)).disabled, false, "after saving, another draft can be started");
  });
});

testAsync("[manage sessions] a preset whose team this account cannot use starts no draft, and says why", async (t) => {
  const presets = presetTestService({ presets: [presetTestRow(1, { team_id: id(777) })] });
  await withManage({ service: pickupTestService([]), sessions: true, presets }, async (view) => {
    view.preset("start", id(1)).click();
    t.equal(view.form(), null);
    t.equal(view.error().textContent, "This preset's team or venue is not available in the current options, so no draft can start from it. Save the preset again from a current session.");
  });
});
